from __future__ import annotations

import json
from sqlalchemy.orm import Session
from app.models import Role, User, Company
from app.rbac_matrix import (
    default_matrix_admin,
    default_matrix_client_portal,
    default_matrix_staff_portal,
    MODULE_KEYS,
    wrap_matrix,
)


def _seed_rows():
    return [
        ("Admin", "admin", True, wrap_matrix(default_matrix_admin())),
        ("Client", "client", True, wrap_matrix(default_matrix_client_portal())),
        ("Staff", "staff", True, wrap_matrix(default_matrix_staff_portal())),
    ]


def prune_legacy_roles(db: Session, company_id: int) -> None:
    admin = get_role_by_slug(db, company_id, "admin")
    if not admin:
        ensure_roles_for_company(db, company_id)
        admin = get_role_by_slug(db, company_id, "admin")
    if not admin:
        return
    legacy = (
        db.query(Role)
        .filter(
            Role.company_id == company_id,
            Role.is_system.is_(True),
            Role.slug.notin_(["admin", "client", "staff"]),
        )
        .all()
    )
    for role in legacy:
        assigned = db.query(User.id).filter(User.role_id == role.id).first()
        if assigned:
            # Preserve existing users' access without keeping another fixed role.
            role.is_system = False
        else:
            db.delete(role)
    db.flush()


def ensure_roles_for_company(db: Session, company_id: int) -> None:
    from app.services.module_service import (
        ensure_app_modules,
        expand_coarse_matrix_to_app_modules,
        default_admin_app_matrix,
        list_active_modules,
        sync_role_permissions_from_matrix,
    )

    from app.models import RoleModuleAction

    ensure_app_modules(db)
    modules = list_active_modules(db)
    for name, slug, is_sys, pj in _seed_rows():
        if get_role_by_slug(db, company_id, slug):
            continue
        db.add(
            Role(
                company_id=company_id,
                name=name,
                slug=slug,
                is_system=is_sys,
                permissions_json=pj,
            )
        )
    db.flush()
    for role in db.query(Role).filter(Role.company_id == company_id).all():
        if role.slug == "admin":
            sync_role_permissions_from_matrix(db, role, default_admin_app_matrix(modules))
            continue
        # Only seed a role that has no granular rows yet — a brand new one, or one
        # migrating off the legacy coarse storage. Re-running the seed over a role an
        # admin has since edited would round-trip its grants through the four-column
        # permissions_json and *widen* them: rota.publish collapses to edit=true, and
        # expanding that back out re-grants the rota.edit the admin had switched off.
        # This function runs whenever a site, client or staff login is created, so that
        # would quietly undo permission changes days after they were made.
        if db.query(RoleModuleAction.id).filter(RoleModuleAction.role_id == role.id).first():
            if role.slug == "staff":
                _grant_staff_task_access(db, role)
                _grant_staff_occurrence_access(db, role)
            _grant_ops_occurrence_access(db, role)
            continue
        coarse = matrix_from_permissions_json(role.permissions_json)
        sync_role_permissions_from_matrix(db, role, expand_coarse_matrix_to_app_modules(coarse, modules))
        if role.slug == "staff":
            _grant_staff_task_access(db, role)
            _grant_staff_occurrence_access(db, role)
        _grant_ops_occurrence_access(db, role)
    db.flush()


def _matrix_cell(raw: str | None, key: str) -> dict | None:
    if not raw:
        return None
    try:
        data = json.loads(raw)
    except json.JSONDecodeError:
        return None
    matrix = data.get("matrix") if isinstance(data, dict) else None
    if not isinstance(matrix, dict):
        return None
    cell = matrix.get(key)
    return cell if isinstance(cell, dict) else None


def _tasks_matrix_cell(raw: str | None) -> dict | None:
    return _matrix_cell(raw, "tasks")


def _grant_module_actions(
    db: Session,
    role: Role,
    *,
    module_key: str,
    actions: tuple[str, ...],
    matrix_key: str,
    matrix_cell: dict,
) -> None:
    from app.models import AppModule, RoleModuleAction

    module = db.query(AppModule).filter(AppModule.key == module_key).first()
    if not module:
        return
    rows = {
        row.action_key: row
        for row in db.query(RoleModuleAction)
        .filter(RoleModuleAction.role_id == role.id, RoleModuleAction.module_id == module.id)
        .all()
    }
    changed = False
    for key in actions:
        row = rows.get(key)
        if row is None:
            db.add(RoleModuleAction(role_id=role.id, module_id=module.id, action_key=key, allowed=True))
            changed = True
        elif not row.allowed:
            row.allowed = True
            changed = True
    if not changed:
        return
    try:
        data = json.loads(role.permissions_json or "{}")
    except json.JSONDecodeError:
        data = {}
    if not isinstance(data, dict):
        data = {}
    matrix = data.get("matrix") if isinstance(data.get("matrix"), dict) else {}
    existing = matrix.get(matrix_key) if isinstance(matrix.get(matrix_key), dict) else {}
    matrix[matrix_key] = {**existing, **matrix_cell}
    data["matrix"] = matrix
    role.permissions_json = json.dumps(data, sort_keys=True)


def _grant_staff_occurrence_access(db: Session, role: Role) -> None:
    """Staff may maintain their own occurrence sheets (incl. remove entry via edit)."""
    cell = _matrix_cell(role.permissions_json, "occurrence_sheets")
    if cell is not None and cell.get("view") is False and cell.get("edit") is False:
        return
    _grant_module_actions(
        db,
        role,
        module_key="occurrence_sheets",
        actions=("view", "create", "edit", "pdf_download", "blank_form"),
        matrix_key="occurrence_sheets",
        matrix_cell={
            "view": True,
            "create": True,
            "edit": True,
            "delete": False,
            "pdf_download": True,
            "blank_form": True,
            "status_change": False,
        },
    )


def _grant_ops_occurrence_access(db: Session, role: Role) -> None:
    """Controllers / supervisors / managers can edit occurrence entries."""
    slug = (role.slug or "").lower()
    name = (role.name or "").lower()
    tokens = ("controller", "supervisor", "manager")
    if not any(t in slug or t in name for t in tokens):
        return
    cell = _matrix_cell(role.permissions_json, "occurrence_sheets")
    if cell is not None and cell.get("edit") is False and cell.get("view") is False:
        return
    _grant_module_actions(
        db,
        role,
        module_key="occurrence_sheets",
        actions=("view", "create", "edit", "pdf_download", "blank_form"),
        matrix_key="occurrence_sheets",
        matrix_cell={
            "view": True,
            "create": True,
            "edit": True,
            "delete": False,
            "pdf_download": True,
            "blank_form": True,
        },
    )


def _grant_staff_task_access(db: Session, role: Role) -> None:
    from app.models import AppModule, RoleModuleAction

    cell = _tasks_matrix_cell(role.permissions_json)
    if cell is not None and cell.get("view") is False:
        return
    module = db.query(AppModule).filter(AppModule.key == "tasks").first()
    if not module:
        return
    rows = {
        row.action_key: row
        for row in db.query(RoleModuleAction)
        .filter(RoleModuleAction.role_id == role.id, RoleModuleAction.module_id == module.id)
        .all()
    }
    custom = any(rows.get(key) and rows[key].allowed for key in ("create", "edit", "delete", "assign"))
    both_off = all(rows.get(key) is None or not rows[key].allowed for key in ("view", "complete"))
    may_fill = not custom and (cell is None or (cell.get("view") is True and both_off))
    changed = False
    for key in ("view", "complete"):
        row = rows.get(key)
        if row is None:
            db.add(RoleModuleAction(role_id=role.id, module_id=module.id, action_key=key, allowed=True))
            changed = True
        elif not row.allowed and may_fill:
            row.allowed = True
            changed = True
    if changed and cell is None:
        try:
            data = json.loads(role.permissions_json or "{}")
        except json.JSONDecodeError:
            data = {}
        if not isinstance(data, dict):
            data = {}
        matrix = data.get("matrix") if isinstance(data.get("matrix"), dict) else {}
        matrix["tasks"] = {"view": True, "create": False, "edit": False, "delete": False}
        data["matrix"] = matrix
        role.permissions_json = json.dumps(data, sort_keys=True)


def ensure_roles_for_all_companies(db: Session) -> None:
    for row in db.query(Company.id).all():
        ensure_roles_for_company(db, row[0])
    db.flush()


def get_role_by_slug(db: Session, company_id: int, slug: str) -> Role | None:
    return db.query(Role).filter(Role.company_id == company_id, Role.slug == slug).first()


def backfill_user_roles(db: Session) -> None:
    ensure_roles_for_all_companies(db)
    for u in db.query(User).filter(User.company_id.isnot(None), User.role_id.is_(None)).all():
        slug = (u.role or "company_admin").lower().strip()
        if slug == "company_admin":
            slug = "admin"
        elif slug == "super_admin":
            continue
        r = get_role_by_slug(db, u.company_id, slug)
        if not r:
            r = get_role_by_slug(db, u.company_id, "admin")
        if r:
            u.role_id = r.id
            u.role = r.slug
    db.flush()
    for co in db.query(Company.id).all():
        prune_legacy_roles(db, co[0])
    db.commit()


def empty_matrix() -> dict:
    return {k: {"view": False, "create": False, "edit": False, "delete": False} for k in MODULE_KEYS}


def matrix_from_permissions_json(raw: str | None) -> dict:
    if not raw:
        return empty_matrix()
    try:
        d = json.loads(raw)
    except json.JSONDecodeError:
        return empty_matrix()
    if not isinstance(d, dict):
        return empty_matrix()
    if "matrix" in d and isinstance(d["matrix"], dict):
        m = d["matrix"]
        base = empty_matrix()
        for k in MODULE_KEYS:
            if k in m and isinstance(m[k], dict):
                base[k] = {
                    "view": bool(m[k].get("view")),
                    "create": bool(m[k].get("create")),
                    "edit": bool(m[k].get("edit")),
                    "delete": bool(m[k].get("delete")),
                }
        return base
    return empty_matrix()


def permissions_is_matrix(raw: str | None) -> bool:
    if not raw:
        return False
    try:
        d = json.loads(raw)
    except json.JSONDecodeError:
        return False
    return isinstance(d, dict) and "matrix" in d


def set_permissions_matrix(role: Role, matrix: dict, db: Session | None = None) -> None:
    from sqlalchemy.orm import object_session

    from app.services.module_service import sync_role_permissions_from_matrix

    role.permissions_json = wrap_matrix(matrix)
    session = db or object_session(role)
    if session is not None and role.id:
        sync_role_permissions_from_matrix(session, role, matrix)

