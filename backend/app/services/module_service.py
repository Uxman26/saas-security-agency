"""Database-driven app modules and role × module permission matrix.

Two distinct concerns live here:

* ``AppModule`` / ``RoleModulePermission`` — the RBAC registry that decides which
  screens and actions a role may use.
* ``TENANT_MODULES`` plan flags — paid-feature toggles (WhatsApp, email…) derived
  from the company's subscription tier. These are orthogonal to RBAC: RBAC says
  "may this role use Email settings", the plan flag says "does this company's
  plan include email at all".
"""

from __future__ import annotations

import json
from typing import Any

from sqlalchemy.orm import Session

from app.models import AppModule, Role, RoleModuleAction, RoleModulePermission
from app.module_actions import (
    LEGACY_ACTIONS,
    action_keys_for_module,
    actions_for_module,
    parent_chain,
)
from app.rbac_matrix import matrix_to_codes, wrap_matrix

# Seed: key, name, icon (lucide), sidebar_path, order, section_key
#
# A module with an empty sidebar_path is permission-only: it grants a capability inside
# another screen instead of being a page, so it is never shown in the sidebar and never
# takes part in URL guarding.
MODULE_SEED: tuple[tuple[str, str, str, str, int, str], ...] = (
    ("dashboard", "Dashboard", "LayoutDashboard", "/dashboard", 1, "sectionOverview"),
    # People — who works for the company and the paperwork that follows them.
    ("guards", "Staff", "Users", "/guards", 10, "sectionHr"),
    ("contractors", "Contractors", "UserCog", "/contractors", 11, "sectionHr"),
    # Permission-only (empty sidebar_path): the Contractors directory covers main and sub
    # in one screen, so a second nav entry pointing at the same data only confused people.
    # The row stays so its view/create/edit/delete rights keep gating the legacy
    # /sub-contractors endpoints and the sub-contractor rows inside the directory.
    ("sub_contractors", "Sub-contractors", "UserCog", "", 12, "sectionHr"),
    ("attendance", "Attendance", "Clock", "/attendance", 13, "sectionHr"),
    # Permission-only (empty sidebar_path) since 2026-12-09: Attendance already shows who
    # was absent / no-show, so a separate Absence nav entry was redundant. Absence records
    # are still booked and listed on the employee profile's Absence tab (and /absence by
    # URL); the row stays so its view/create/edit/delete rights keep gating /absence API.
    ("absence", "Absence", "CalendarOff", "", 14, "sectionHr"),
    # Holidays is the company-wide leave planner: allowances, embargoes, accrual, TOIL.
    ("holidays", "Holidays", "Plane", "/holidays", 15, "sectionHr"),
    ("staff_requests", "Staff requests", "ClipboardList", "/requests", 16, "sectionHr"),
    ("documents", "Documents & Forms", "FolderOpen", "/documents", 17, "sectionHr"),
    # Scheduling — planning who works when.
    ("rota", "Rotas & Shifts", "Calendar", "/rota", 20, "sectionScheduling"),
    ("upcoming_bookings", "Upcoming Bookings", "CalendarPlus", "/upcoming-bookings", 21, "sectionScheduling"),
    ("rota_payable", "Rota — Payable amounts", "PoundSterling", "", 21, "sectionScheduling"),
    ("assignments", "Assignments", "ClipboardList", "/assignments", 22, "sectionScheduling"),
    ("special_days", "Special days", "Calendar", "/settings/special-days", 23, "sectionScheduling"),
    # Field operations — what happens on the ground once the rota is out.
    ("sites", "Sites", "MapPin", "/sites", 30, "sectionField"),
    ("patrol", "Patrol", "MapPinned", "/patrol", 31, "sectionField"),
    ("lone_worker", "Lone worker", "ShieldAlert", "/lone-worker", 32, "sectionField"),
    ("my_portal", "My workspace", "UserCircle", "/my-portal", 33, "sectionField"),
    ("tasks", "Tasks", "ListChecks", "/tasks", 34, "sectionField"),
    # Safety & compliance — the records a regulator or insurer asks for.
    ("incidents", "Incidents", "AlertTriangle", "/incidents", 40, "sectionSafety"),
    ("accident_reports", "Accident reports", "ClipboardCheck", "/accident-reports", 41, "sectionSafety"),
    ("occurrence_sheets", "Occurrence sheets", "NotebookPen", "/occurrence-sheets", 42, "sectionSafety"),
    ("roles", "Roles & permissions", "Shield", "/settings/roles", 79, "sectionSettings"),
    # Clients & sales.
    ("clients", "Clients / Customers", "Building2", "/clients", 50, "sectionSales"),
    ("client_portal", "Portal", "Building2", "/client-portal", 51, "sectionSales"),
    ("leads", "Leads", "Target", "/leads", 52, "sectionSales"),
    # Finance is three menu sections: paying people and costs, billing customers, the books.
    ("payroll", "Payroll", "PoundSterling", "/payroll", 60, "sectionPayroll"),
    ("allowances", "Allowances", "Gift", "/allowances", 61, "sectionPayroll"),
    ("expenses", "Expenses", "Receipt", "/expenses", 62, "sectionPayroll"),
    # Fixed expenses are a kind of expense, so they follow Expenses directly.
    ("fixed_expenses", "Fixed Expenses", "CalendarClock", "/fixed-expenses", 63, "sectionPayroll"),
    ("invoices", "Invoices", "FileText", "/invoices", 64, "sectionInvoicing"),
    # Recurring sits under Invoices: it is the schedule that raises them.
    ("recurring_invoices", "Recurring Invoices", "Repeat", "/recurring-invoices", 65, "sectionInvoicing"),
    ("custom_invoices", "Custom Invoice", "FilePlus", "/custom-invoices", 66, "sectionInvoicing"),
    ("receipts", "Receipts", "ReceiptText", "/receipts", 67, "sectionInvoicing"),
    ("custom_receipts", "Custom Receipts", "FilePlus", "/custom-receipts", 68, "sectionInvoicing"),
    ("payments", "Transactions", "CreditCard", "/payments", 69, "sectionAccounts"),
    ("statements", "Statements", "ScrollText", "/statements", 70, "sectionAccounts"),
    ("vendors", "Vendors", "Store", "/vendors", 71, "sectionAccounts"),
    ("chart_of_accounts", "Chart of Accounts", "BookOpen", "/accounts", 72, "sectionAccounts"),
    ("reports", "Reports", "ClipboardList", "/reports", 80, "sectionReports"),
    ("company", "Company", "Building2", "/settings/company", 80, "sectionSettings"),
    ("billing", "Billing", "CreditCard", "/settings/billing", 81, "sectionSettings"),
    ("sms", "SMS", "MessageSquare", "/settings/sms", 82, "sectionSettings"),
    ("email_settings", "Email", "Mail", "/settings/email", 83, "sectionSettings"),
    # Everything deleted anywhere in the app lands here. Its own view right is what opens
    # the bin; what a role can actually see, restore or destroy inside it is still decided
    # per record type by that type's own module rights.
    ("recycle_bin", "Recycle Bin", "Trash2", "/settings/recycle-bin", 84, "sectionSettings"),
    ("feedback", "Suggestions & Complaints", "MessageSquare", "/settings/feedback", 85, "sectionSettings"),
)

# The coarse actions mirrored onto role_module_permissions for the legacy PERM_* bridge.
# The full per-module action set lives in app.module_actions.
ACTIONS = LEGACY_ACTIONS

# --- Subscription plan feature flags -------------------------------------------------
# Stored per company in Company.enabled_modules_json. Unknown/absent keys default to
# enabled so an older row never silently loses a feature.

# Every key the super-admin "Tenant modules" panel offers. A key missing here is
# dropped by parse_modules/dump_modules, so its checkbox saves a 200 and reads back
# unticked forever — which is what "leads" did while the frontend was already gating
# the Leads nav entry, the notifications provider and the list view on it.
TENANT_MODULES = (
    "expenses",
    "whatsapp",
    "email",
    "mobile_apps",
    "leads",
    "lead_capture",
    "landing_pages",
    "barcode_generator",
    "client_portal",
    "api_access",
)

# Defaults are per key, not blanket True: a company predating an app must not wake up
# owning it just because the key was added to the tuple above.
DEFAULT_MODULES = {
    "expenses": True,
    "whatsapp": True,
    "email": True,
    "mobile_apps": True,
    "leads": True,
    "lead_capture": False,
    "landing_pages": False,
    "barcode_generator": False,
    "client_portal": True,
    "api_access": False,
}

PATH_MODULE_MAP = {
    "/expenses": "expenses",
    "/leads": "leads",
    "/settings/sms": "whatsapp",
    "/settings/email": "email",
    "/client-portal": "client_portal",
}


def parse_modules(raw: str | None) -> dict[str, bool]:
    if not raw:
        return dict(DEFAULT_MODULES)
    try:
        d = json.loads(raw)
    except json.JSONDecodeError:
        return dict(DEFAULT_MODULES)
    if not isinstance(d, dict):
        return dict(DEFAULT_MODULES)
    out = dict(DEFAULT_MODULES)
    for k in TENANT_MODULES:
        if k in d:
            out[k] = bool(d[k])
    return out


def dump_modules(modules: dict[str, bool] | None) -> str:
    base = dict(DEFAULT_MODULES)
    if modules:
        for k in TENANT_MODULES:
            if k in modules:
                base[k] = bool(modules[k])
    return json.dumps(base)


def is_module_enabled(company, module: str) -> bool:
    mods = parse_modules(getattr(company, "enabled_modules_json", None))
    return mods.get(module, True)


def modules_from_plan(tier: str) -> dict[str, bool]:
    """The tenant module flags a plan dictates, keyed by enabled_modules_json key.

    Driven by the package feature catalogue rather than a hardcoded pair, so granting
    a new app (lead capture, landing pages, the barcode generator) on a package is all
    it takes for tenants on that package to get it.
    """
    from app.feature_catalog import FEATURE_TO_MODULE
    from app.plan_config import limits_for_tier

    feats = limits_for_tier(tier).get("features", {})
    out: dict[str, bool] = {}
    for feature_key, module_key in FEATURE_TO_MODULE.items():
        if module_key not in TENANT_MODULES:
            continue
        out[module_key] = bool(feats.get(feature_key, DEFAULT_MODULES.get(module_key, False)))
    return out


def apply_plan_module_flags(company, tier: str) -> None:
    from app.plan_config import normalize_tier

    plan_mods = modules_from_plan(normalize_tier(tier))
    mods = parse_modules(getattr(company, "enabled_modules_json", None))
    mods.update(plan_mods)
    company.enabled_modules_json = dump_modules(mods)


def path_allowed_by_modules(company, path: str) -> bool:
    mod = PATH_MODULE_MAP.get(path)
    if not mod:
        return True
    return is_module_enabled(company, mod)


# --- RBAC module registry ------------------------------------------------------------


def module_action_code(module_key: str, action: str) -> str:
    return f"{module_key}.{action}"


def ensure_app_modules(db: Session) -> None:
    for key, name, icon, path, order, section in MODULE_SEED:
        row = db.query(AppModule).filter(AppModule.key == key).first()
        if row:
            row.name = name
            row.icon = icon
            row.sidebar_path = path
            row.sidebar_order = order
            row.section_key = section
            row.is_active = True
        else:
            db.add(
                AppModule(
                    key=key,
                    name=name,
                    icon=icon,
                    sidebar_path=path,
                    sidebar_order=order,
                    section_key=section,
                    is_active=True,
                )
            )
    db.flush()


def list_active_modules(db: Session) -> list[AppModule]:
    return (
        db.query(AppModule)
        .filter(AppModule.is_active.is_(True))
        .order_by(AppModule.sidebar_order, AppModule.name)
        .all()
    )


def list_all_modules(db: Session) -> list[AppModule]:
    return db.query(AppModule).order_by(AppModule.sidebar_order, AppModule.name).all()


def expand_cell_to_actions(module_key: str, cell: dict[str, Any]) -> dict[str, bool]:
    """Resolve a permission cell to the module's full action set.

    A cell straight from the UI already carries every action key. A cell from legacy
    storage carries only view/create/edit/delete, so each special action inherits the
    nearest ancestor present in the cell — that is what stops a role from silently
    losing ``rota.publish`` when it already held ``rota.edit``.
    """
    out: dict[str, bool] = {}
    for key in action_keys_for_module(module_key):
        if key in cell:
            out[key] = bool(cell[key])
            continue
        value = False
        for ancestor in parent_chain(module_key, key):
            if ancestor in cell:
                value = bool(cell[ancestor])
                break
        out[key] = value
    return out


def collapse_actions_to_legacy(module_key: str, actions: dict[str, bool]) -> dict[str, bool]:
    """Fold a granular cell back onto view/create/edit/delete.

    A coarse flag is set when *any* action rolling up to it is granted, not just the
    literal CRUD key. Modules such as ``staff_requests`` have no ``edit`` action of
    their own, yet approve/reject descend from it and must still yield the legacy
    ``PERM_STAFF_REQ_REVIEW`` code that ``app.module_perms`` expands.
    """
    out = {a: False for a in LEGACY_ACTIONS}
    for key, granted in actions.items():
        if not granted:
            continue
        if key in out:
            out[key] = True
        for ancestor in parent_chain(module_key, key):
            if ancestor in out:
                out[ancestor] = True
    return out


def empty_matrix_for_modules(modules: list[AppModule]) -> dict[str, Any]:
    return {m.key: {a: False for a in action_keys_for_module(m.key)} for m in modules}


def matrix_from_role_permissions(db: Session, role: Role) -> dict[str, Any]:
    modules = list_active_modules(db)
    matrix = empty_matrix_for_modules(modules)
    if not role.id:
        return matrix
    module_by_id = {m.id: m for m in modules}
    granular = (
        db.query(RoleModuleAction)
        .filter(RoleModuleAction.role_id == role.id)
        .all()
    )
    if granular:
        stored: dict[str, dict[str, bool]] = {}
        for row in granular:
            mod = module_by_id.get(row.module_id)
            if mod:
                stored.setdefault(mod.key, {})[row.action_key] = bool(row.allowed)
        for key, cell in stored.items():
            if key in matrix:
                # Expand rather than assign: a module gaining a new action after these
                # rows were written still resolves it from its parent.
                matrix[key] = expand_cell_to_actions(key, cell)
        return matrix
    rows = (
        db.query(RoleModulePermission)
        .join(AppModule)
        .filter(RoleModulePermission.role_id == role.id, AppModule.is_active.is_(True))
        .all()
    )
    if not rows:
        from app.services.role_service import matrix_from_permissions_json

        legacy = matrix_from_permissions_json(role.permissions_json)
        for m in modules:
            if m.key in legacy:
                matrix[m.key] = expand_cell_to_actions(m.key, legacy[m.key])
        return matrix
    for rmp in rows:
        k = rmp.module.key
        if k in matrix:
            matrix[k] = expand_cell_to_actions(
                k,
                {
                    "view": bool(rmp.can_view),
                    "create": bool(rmp.can_create),
                    "edit": bool(rmp.can_edit),
                    "delete": bool(rmp.can_delete),
                },
            )
    return matrix


def sync_role_permissions_from_matrix(db: Session, role: Role, matrix: dict[str, Any]) -> None:
    modules = list_active_modules(db)
    module_by_key = {m.key: m for m in modules}
    existing = {
        rmp.module_id: rmp
        for rmp in db.query(RoleModulePermission).filter(RoleModulePermission.role_id == role.id).all()
    }
    existing_actions = {
        (row.module_id, row.action_key): row
        for row in db.query(RoleModuleAction).filter(RoleModuleAction.role_id == role.id).all()
    }
    resolved: dict[str, dict[str, bool]] = {}
    for m in modules:
        cell = matrix.get(m.key) or {}
        actions = expand_cell_to_actions(m.key, cell)
        resolved[m.key] = actions
        for action_key, granted in actions.items():
            row = existing_actions.get((m.id, action_key))
            if not row:
                row = RoleModuleAction(role_id=role.id, module_id=m.id, action_key=action_key)
                db.add(row)
            row.allowed = granted
        legacy = collapse_actions_to_legacy(m.key, actions)
        rmp = existing.get(m.id)
        if not rmp:
            rmp = RoleModulePermission(role_id=role.id, module_id=m.id)
            db.add(rmp)
        rmp.can_view = legacy["view"]
        rmp.can_create = legacy["create"]
        rmp.can_edit = legacy["edit"]
        rmp.can_delete = legacy["delete"]
    # permissions_json stays deliberately coarse: every legacy reader
    # (rbac_matrix.matrix_to_codes, role_service.matrix_from_permissions_json) assumes
    # four keys per cell. RoleModuleAction is the source of truth for granular grants.
    filtered = {
        k: collapse_actions_to_legacy(k, resolved[k]) for k in module_by_key if k in resolved
    }
    role.permissions_json = wrap_matrix(filtered)
    db.flush()


def module_permission_codes_for_role(db: Session, role_id: int) -> frozenset[str]:
    codes: set[str] = set()
    granular = (
        db.query(RoleModuleAction)
        .join(AppModule)
        .filter(
            RoleModuleAction.role_id == role_id,
            RoleModuleAction.allowed.is_(True),
            AppModule.is_active.is_(True),
        )
        .all()
    )
    if granular:
        for row in granular:
            codes.update(_expand_action_codes(row.module.key, row.action_key))
        return frozenset(codes)
    rows = (
        db.query(RoleModulePermission)
        .join(AppModule)
        .filter(RoleModulePermission.role_id == role_id, AppModule.is_active.is_(True))
        .all()
    )
    for rmp in rows:
        codes.update(_expand_app_permission_codes(rmp.module.key, rmp))
    return frozenset(codes)


def _expand_action_codes(app_key: str, action_key: str) -> set[str]:
    """One granted action -> its own code plus the legacy codes it implies.

    A special action also emits the codes of the coarse action it descends from, so a
    role granted only ``invoices.send`` still satisfies any legacy ``inv.write`` check
    that the send path runs through.
    """
    from app.module_perms import legacy_codes_for_module_action

    codes: set[str] = {module_action_code(app_key, action_key)}
    codes.update(legacy_codes_for_module_action(app_key, action_key))
    for ancestor in parent_chain(app_key, action_key):
        codes.update(legacy_codes_for_module_action(app_key, ancestor))
    return codes


def _expand_app_permission_codes(app_key: str, rmp: RoleModulePermission) -> set[str]:
    """Module action codes + legacy API permission codes, from the coarse row."""
    granted = {
        "view": bool(rmp.can_view),
        "create": bool(rmp.can_create),
        "edit": bool(rmp.can_edit),
        "delete": bool(rmp.can_delete),
    }
    codes: set[str] = set()
    for action_key, on in expand_cell_to_actions(app_key, granted).items():
        if on:
            codes.update(_expand_action_codes(app_key, action_key))
    return codes


def all_module_action_codes(db: Session) -> frozenset[str]:
    modules = list_active_modules(db)
    codes: set[str] = set()
    for m in modules:
        for a in action_keys_for_module(m.key):
            codes.add(module_action_code(m.key, a))
    return frozenset(codes)


def module_access_for_role(db: Session, role_id: int | None, bypass: bool) -> list[dict[str, Any]]:
    modules = list_active_modules(db)

    def entry(m: AppModule, actions: dict[str, bool]) -> dict[str, Any]:
        legacy = collapse_actions_to_legacy(m.key, actions)
        return {
            "key": m.key,
            "name": m.name,
            "icon": m.icon,
            "sidebar_path": m.sidebar_path,
            "sidebar_order": m.sidebar_order,
            "section_key": m.section_key,
            "can_view": legacy["view"],
            "can_create": legacy["create"],
            "can_edit": legacy["edit"],
            "can_delete": legacy["delete"],
            "actions": actions,
        }

    if bypass:
        return [
            entry(m, {a: True for a in action_keys_for_module(m.key)}) for m in modules
        ]
    actions_by_module: dict[int, dict[str, bool]] = {}
    coarse_by_module: dict[int, RoleModulePermission] = {}
    if role_id:
        for row in (
            db.query(RoleModuleAction).filter(RoleModuleAction.role_id == role_id).all()
        ):
            actions_by_module.setdefault(row.module_id, {})[row.action_key] = bool(row.allowed)
        for rmp in (
            db.query(RoleModulePermission)
            .filter(RoleModulePermission.role_id == role_id)
            .all()
        ):
            coarse_by_module[rmp.module_id] = rmp
    out: list[dict[str, Any]] = []
    for m in modules:
        stored = actions_by_module.get(m.id)
        if stored is None:
            rmp = coarse_by_module.get(m.id)
            stored = {
                "view": bool(rmp and rmp.can_view),
                "create": bool(rmp and rmp.can_create),
                "edit": bool(rmp and rmp.can_edit),
                "delete": bool(rmp and rmp.can_delete),
            }
        item = entry(m, expand_cell_to_actions(m.key, stored))
        # users_* rights live on this module but do not set roles.view. The sidebar
        # keys off can_view, so without this the Users screen stays hidden after an
        # admin grants Add users. The stored view action itself is left unchanged.
        if m.key == "roles" and not item["can_view"]:
            item["can_view"] = any(item["actions"].get(action) for action in (
                "users_view", "users_create", "users_edit", "users_delete",
                "users_reset_password", "users_assign_role",
            ))
        out.append(item)
    return out


def expand_coarse_matrix_to_app_modules(coarse: dict[str, Any], modules: list[AppModule]) -> dict[str, Any]:
    """Map legacy rbac_matrix module keys onto fine-grained app_modules rows."""
    full = empty_matrix_for_modules(modules)
    keys = {m.key: m for m in modules}

    def set_cell(app_key: str, cell: dict[str, Any]) -> None:
        if app_key in full:
            full[app_key] = {
                "view": bool(cell.get("view")),
                "create": bool(cell.get("create")),
                "edit": bool(cell.get("edit")),
                "delete": bool(cell.get("delete")),
            }

    for mod_key, cell in coarse.items():
        if mod_key in keys:
            set_cell(mod_key, cell)
        elif mod_key == "settings":
            for k in ("roles", "company", "billing", "special_days", "sms", "email_settings", "documents", "recycle_bin", "feedback"):
                set_cell(k, cell)
            if cell.get("view"):
                set_cell("attendance", {"view": True, "create": False, "edit": False, "delete": False})
        elif mod_key == "portal":
            set_cell("my_portal", cell)
        elif mod_key == "rota":
            for k in ("rota", "assignments", "attendance"):
                set_cell(k, cell)
        elif mod_key == "invoices":
            for k in (
                "invoices",
                "payments",
                "payroll",
                "expenses",
                "statements",
                "custom_invoices",
                "receipts",
                "custom_receipts",
                "vendors",
                "fixed_expenses",
                "recurring_invoices",
                "chart_of_accounts",
                "allowances",
            ):
                set_cell(k, cell)
        elif mod_key == "contractors":
            set_cell("contractors", cell)
        elif mod_key == "staff_requests":
            set_cell("staff_requests", cell)
            set_cell("client_portal", {"view": cell.get("view"), "create": cell.get("create"), "edit": False, "delete": False})
        elif mod_key == "contractor_registry" or mod_key == "contractor_links":
            set_cell("contractors", cell)

    return full


def default_admin_app_matrix(modules: list[AppModule]) -> dict[str, Any]:
    return {m.key: {a: True for a in action_keys_for_module(m.key)} for m in modules}


def coarse_unmappable_module_keys(modules: list[AppModule]) -> set[str]:
    """Modules the legacy coarse matrix cannot express.

    Derived rather than hard-coded: expand an all-true coarse matrix and see which app
    modules it never reaches. Capability modules such as ``rota_payable`` land here, as do
    fine-grained modules with no legacy counterpart.
    """
    from app.rbac_matrix import MODULE_KEYS

    all_true = {k: {a: True for a in ACTIONS} for k in MODULE_KEYS}
    expanded = expand_coarse_matrix_to_app_modules(all_true, modules)
    return {m.key for m in modules if not any(expanded.get(m.key, {}).values())}


def stored_cells_for_keys(db: Session, role_id: int | None, keys: set[str]) -> dict[str, Any]:
    """Currently saved matrix cells for the given module keys."""
    if not role_id or not keys:
        return {}
    out: dict[str, Any] = {}
    granular = (
        db.query(RoleModuleAction)
        .join(AppModule)
        .filter(RoleModuleAction.role_id == role_id)
        .all()
    )
    for row in granular:
        if row.module.key in keys:
            out.setdefault(row.module.key, {})[row.action_key] = bool(row.allowed)
    rows = (
        db.query(RoleModulePermission)
        .join(AppModule)
        .filter(RoleModulePermission.role_id == role_id)
        .all()
    )
    for rmp in rows:
        if rmp.module.key in keys and rmp.module.key not in out:
            out[rmp.module.key] = {
                "view": bool(rmp.can_view),
                "create": bool(rmp.can_create),
                "edit": bool(rmp.can_edit),
                "delete": bool(rmp.can_delete),
            }
    return out


def role_action_allowed(db: Session, user, module_key: str, action_key: str) -> bool:
    """Whether this user's role grants one catalogue action.

    The authoritative answer for anything in app.module_actions. It reuses
    matrix_from_role_permissions, so the same cascade the Roles & Permissions screen
    renders is the one the API enforces: stored action rows first, then the coarse
    role_module_permissions row, then legacy permissions_json — each expanded through
    the parent chain so a role written before an action existed still resolves it.
    """
    role = db.query(Role).filter(Role.id == user.role_id).first()
    if not role or role.company_id != user.company_id:
        # Mirrors permissions_for_user_db: a role from another tenant grants nothing.
        return False
    cell = matrix_from_role_permissions(db, role).get(module_key)
    if not cell:
        return False
    return bool(cell.get(action_key, False))


def has_explicit_action(db: Session, role_id: int, module_key: str, action_key: str) -> bool:
    """Whether the role has a stored decision for this exact action.

    When it does, that decision is final — an admin who unticks ``rota.publish`` while
    leaving ``rota.edit`` on must not have publish handed back by parent inheritance.
    Inheritance only fills the gap for actions the role has no row for yet.
    """
    return (
        db.query(RoleModuleAction.id)
        .join(AppModule)
        .filter(
            RoleModuleAction.role_id == role_id,
            RoleModuleAction.action_key == action_key,
            AppModule.key == module_key,
        )
        .first()
        is not None
    )


def stored_action_cells(db: Session, role_id: int | None) -> dict[str, dict[str, bool]]:
    """Every granular action row already saved for a role, keyed by module."""
    if not role_id:
        return {}
    out: dict[str, dict[str, bool]] = {}
    for row in (
        db.query(RoleModuleAction)
        .join(AppModule)
        .filter(RoleModuleAction.role_id == role_id)
        .all()
    ):
        out.setdefault(row.module.key, {})[row.action_key] = bool(row.allowed)
    return out


def backfill_role_module_permissions(db: Session) -> None:
    """Populate role_module_permissions/role_module_actions for all roles.

    This runs on every startup, and the coarse matrix it rebuilds from cannot represent
    every app module. Grants for those modules are carried over from the rows already
    saved, otherwise anything an admin ticked there would be wiped on the next restart.

    Granular rows outrank the rebuild entirely. Once a role has saved actions, this pass
    only *adds* keys the catalogue has gained since — inheriting each from its parent —
    and never overwrites an explicit choice. Without that, unticking ``rota.publish``
    while leaving ``rota.edit`` on would be undone by the next restart.
    """
    ensure_app_modules(db)
    roles = db.query(Role).all()
    modules = list_active_modules(db)
    preserve_keys = coarse_unmappable_module_keys(modules)
    from app.services.role_service import matrix_from_permissions_json

    for role in roles:
        if role.slug == "admin":
            full = default_admin_app_matrix(modules)
        else:
            coarse = matrix_from_permissions_json(role.permissions_json)
            full = expand_coarse_matrix_to_app_modules(coarse, modules)
            preserved = stored_cells_for_keys(db, role.id, preserve_keys)
            full.update(preserved)
            # Holidays shipped after Absence and shows the same leave: a role gets
            # Absence's access the first time, then keeps whatever is saved for it.
            if "holidays" in preserve_keys and "holidays" not in preserved and "absence" in full:
                absence_cell = full["absence"]
                full["holidays"] = {a: bool(absence_cell.get(a)) for a in ("view", "create", "edit", "delete")}
            saved = stored_action_cells(db, role.id)
            for key, cell in saved.items():
                if key in full:
                    # Derived values first, explicit saved rows on top.
                    merged = dict(full[key])
                    merged.update(cell)
                    full[key] = merged
            # Upcoming Bookings shipped after Rotas and feeds them: a role starts with its
            # rota access, then keeps whatever is saved for it.
            if "upcoming_bookings" in full and "upcoming_bookings" not in preserved:
                rota_cell = full.get("rota") or {}
                full["upcoming_bookings"] = {a: bool(rota_cell.get(a)) for a in ("view", "create", "edit", "delete")}
        sync_role_permissions_from_matrix(db, role, full)
    db.commit()
