import sqlite3
import os
from app.config import settings

def get_db_path():
    url = settings.database_url
    if url.startswith("sqlite:///"):
        path = url.replace("sqlite:///", "").split("?")[0]
        if not os.path.isabs(path):
            path = os.path.abspath(path)
        return path
    return None

def column_exists(cursor, table, col):
    cursor.execute(f"PRAGMA table_info({table})")
    return any(r[1] == col for r in cursor.fetchall())

def column_is_nullable(cursor, table, col):
    cursor.execute(f"PRAGMA table_info({table})")
    for r in cursor.fetchall():
        if r[1] == col:
            return not r[3]
    return None


def table_exists(cursor, table):
    cursor.execute("SELECT name FROM sqlite_master WHERE type='table' AND name=?", (table,))
    return cursor.fetchone() is not None

def _ensure_user_theme_preference():
    try:
        from sqlalchemy import inspect, text
        from app.database import engine

        insp = inspect(engine)
        if not insp.has_table("users"):
            return
        cols = {c["name"] for c in insp.get_columns("users")}
        if "theme_preference" in cols:
            return
        with engine.begin() as conn:
            conn.execute(text("ALTER TABLE users ADD COLUMN theme_preference VARCHAR"))
    except Exception:
        pass


def _ensure_user_notification_sound_muted():
    try:
        from sqlalchemy import inspect, text
        from app.database import engine

        insp = inspect(engine)
        if not insp.has_table("users"):
            return
        cols = {c["name"] for c in insp.get_columns("users")}
        if "notification_sound_muted" in cols:
            return
        with engine.begin() as conn:
            conn.execute(text("ALTER TABLE users ADD COLUMN notification_sound_muted BOOLEAN DEFAULT 0"))
    except Exception:
        pass


def _ensure_timezone_columns():
    """users.timezone / companies.timezone: IANA names, NULL until a device reports one.

    Deliberately no backfill: existing accounts are not silently assigned a region.
    """
    try:
        from sqlalchemy import inspect, text
        from app.database import engine

        insp = inspect(engine)
        for table in ("users", "companies"):
            if not insp.has_table(table):
                continue
            cols = {c["name"] for c in insp.get_columns(table)}
            if "timezone" not in cols:
                with engine.begin() as conn:
                    conn.execute(text(f"ALTER TABLE {table} ADD COLUMN timezone VARCHAR(64)"))
    except Exception:
        import logging

        logging.getLogger(__name__).exception("timezone column migration failed")


def _migrate_legacy_day_shift_type():
    """Rewrite stored shift_type 'day' → morning/afternoon/evening/night from start time."""
    try:
        from sqlalchemy import inspect, text
        from app.database import engine
        from app.services.rota_service import normalize_shift_type

        insp = inspect(engine)
        if not insp.has_table("assignments"):
            return
        with engine.begin() as conn:
            rows = conn.execute(
                text(
                    "SELECT id, shift_start FROM assignments "
                    "WHERE lower(coalesce(shift_type, '')) = 'day'"
                )
            ).fetchall()
            for row in rows:
                conn.execute(
                    text("UPDATE assignments SET shift_type = :st WHERE id = :id"),
                    {"st": normalize_shift_type("day", row[1]), "id": row[0]},
                )
            if insp.has_table("site_rates"):
                conn.execute(
                    text(
                        "UPDATE site_rates SET shift_type = 'morning' "
                        "WHERE lower(coalesce(shift_type, '')) = 'day'"
                    )
                )
    except Exception:
        pass


def run():
    import logging

    log = logging.getLogger(__name__)
    try:
        _run_migrations()
    except Exception:
        # Entrypoint / API boot must never die solely because a migration step failed.
        log.exception("migrate_db.run failed")


def _ensure_user_company_memberships():
    try:
        from app.database import SessionLocal, engine
        from app.models import UserCompanyMembership
        from app.services.membership_service import ensure_memberships_table

        UserCompanyMembership.__table__.create(bind=engine, checkfirst=True)
        db = SessionLocal()
        try:
            ensure_memberships_table(db)
        finally:
            db.close()
    except Exception:
        import logging

        logging.getLogger(__name__).exception("user_company_memberships migration failed")


def _ensure_company_login_ids():
    try:
        from app.database import SessionLocal
        from app.services.company_login_id_service import backfill_company_login_ids
        from app.services.admin_billing_notify_service import ensure_templates, DEFAULT_TEMPLATES
        from app.models import NotificationTemplate

        db = SessionLocal()
        try:
            backfill_company_login_ids(db)
            ensure_templates(db)
            welcome = db.query(NotificationTemplate).filter(NotificationTemplate.key == "welcome_onboarding").first()
            default_body = next((t["body"] for t in DEFAULT_TEMPLATES if t["key"] == "welcome_onboarding"), "")
            if welcome is not None and "{{company_login_id}}" not in (welcome.body or ""):
                if (welcome.body or "").strip() == "" or "{{login_url}}" in (welcome.body or ""):
                    if "{{company_login_id}}" in default_body:
                        welcome.body = default_body
                    else:
                        welcome.body = (welcome.body or "") + (
                            "\n\nYour Company ID is {{company_login_id}}. "
                            "Enter it with your email and password when you sign in at {{login_url}}."
                        )
                    db.commit()
        finally:
            db.close()
    except Exception:
        import logging

        logging.getLogger(__name__).exception("company login_id migration failed")


def _ensure_unique_attendance():
    try:
        from sqlalchemy import inspect, text
        from app.database import engine

        insp = inspect(engine)
        if not insp.has_table("attendance"):
            return
        indexes = insp.get_indexes("attendance")
        uniques = {ix.get("name") for ix in indexes if ix.get("unique")}
        try:
            uniques |= {c.get("name") for c in insp.get_unique_constraints("attendance")}
        except Exception:
            pass
        pair_unique = any(
            set(ix.get("column_names") or []) == {"assignment_id", "guard_id"} and ix.get("unique")
            for ix in indexes
        )
        with engine.begin() as conn:
            dups = conn.execute(
                text(
                    "SELECT assignment_id, guard_id FROM attendance "
                    "GROUP BY assignment_id, guard_id HAVING COUNT(*) > 1"
                )
            ).fetchall()
            for assignment_id, guard_id in dups:
                rows = conn.execute(
                    text(
                        "SELECT id, booked_at, booked_off_at, note, status FROM attendance "
                        "WHERE assignment_id = :a AND guard_id = :g ORDER BY id ASC"
                    ),
                    {"a": assignment_id, "g": guard_id},
                ).fetchall()
                if len(rows) < 2:
                    continue
                keep_id, booked_at, booked_off, note, status = rows[0]
                notes = [note] if note else []
                for rid, ba, bo, n, st in rows[1:]:
                    if booked_at is None and ba is not None:
                        booked_at = ba
                    if booked_off is None and bo is not None:
                        booked_off = bo
                    if n:
                        notes.append(n)
                    if (status or "").strip().lower() in {"", "on_time"} and st:
                        status = st
                conn.execute(
                    text(
                        "UPDATE attendance SET booked_at = :ba, booked_off_at = :bo, "
                        "note = :n, status = :s WHERE id = :id"
                    ),
                    {
                        "ba": booked_at,
                        "bo": booked_off,
                        "n": "\n".join(notes) if notes else None,
                        "s": status,
                        "id": keep_id,
                    },
                )
                for rid, *_ in rows[1:]:
                    conn.execute(text("DELETE FROM attendance WHERE id = :id"), {"id": rid})
            if "uq_attendance_assignment_guard" not in uniques and not pair_unique:
                conn.execute(
                    text(
                        "CREATE UNIQUE INDEX IF NOT EXISTS uq_attendance_assignment_guard "
                        "ON attendance(assignment_id, guard_id)"
                    )
                )
    except Exception:
        import logging

        logging.getLogger(__name__).exception("unique attendance migration failed")


def _ensure_notification_cleared_at():
    try:
        from sqlalchemy import inspect, text
        from app.database import engine

        insp = inspect(engine)
        if not insp.has_table("app_notifications"):
            return
        cols = {c["name"] for c in insp.get_columns("app_notifications")}
        if "cleared_at" in cols:
            return
        with engine.begin() as conn:
            dialect = engine.dialect.name
            coltype = "TIMESTAMP WITH TIME ZONE" if dialect == "postgresql" else "DATETIME"
            conn.execute(text(f"ALTER TABLE app_notifications ADD COLUMN cleared_at {coltype}"))
    except Exception:
        import logging

        logging.getLogger(__name__).exception("app_notifications.cleared_at migration failed")


def _ensure_notification_push_columns():
    """Delivery tracking for mobile push (``push_sent_at`` / ``push_attempts``).

    Existing rows are backfilled as already delivered so the retry sweep never replays
    historical notifications.
    """
    try:
        from sqlalchemy import inspect, text
        from app.database import engine

        insp = inspect(engine)
        if not insp.has_table("app_notifications"):
            return
        cols = {c["name"] for c in insp.get_columns("app_notifications")}
        dialect = engine.dialect.name
        coltype = "TIMESTAMP WITH TIME ZONE" if dialect == "postgresql" else "DATETIME"
        with engine.begin() as conn:
            if "push_sent_at" not in cols:
                conn.execute(text(f"ALTER TABLE app_notifications ADD COLUMN push_sent_at {coltype}"))
                conn.execute(
                    text("UPDATE app_notifications SET push_sent_at = COALESCE(created_at, CURRENT_TIMESTAMP)")
                )
            if "push_attempts" not in cols:
                conn.execute(
                    text("ALTER TABLE app_notifications ADD COLUMN push_attempts INTEGER NOT NULL DEFAULT 0")
                )
    except Exception:
        import logging

        logging.getLogger(__name__).exception("app_notifications push columns migration failed")


def _restore_scheduled_assignment_times():
    """Put scheduled start/end back on assignments that late/OT/early-finish overwrote."""
    try:
        from app.database import SessionLocal
        from app.models import Assignment, ShiftEarlyFinishLog, ShiftLateLog, ShiftOvertimeLog

        db = SessionLocal()
        try:
            changed = False
            for log in db.query(ShiftLateLog).all():
                a = db.query(Assignment).filter(Assignment.id == log.assignment_id).first()
                if not a or not log.scheduled_start:
                    continue
                if a.shift_start == log.actual_start and a.shift_start != log.scheduled_start:
                    a.shift_start = log.scheduled_start
                    changed = True
            for log in db.query(ShiftOvertimeLog).all():
                a = db.query(Assignment).filter(Assignment.id == log.assignment_id).first()
                if not a or not log.scheduled_end:
                    continue
                if a.shift_end == log.new_end and a.shift_end != log.scheduled_end:
                    a.shift_end = log.scheduled_end
                    changed = True
            for log in db.query(ShiftEarlyFinishLog).all():
                a = db.query(Assignment).filter(Assignment.id == log.assignment_id).first()
                if not a or not log.scheduled_end:
                    continue
                if a.shift_end == log.actual_end and a.shift_end != log.scheduled_end:
                    a.shift_end = log.scheduled_end
                    changed = True
            if changed:
                db.commit()
        finally:
            db.close()
    except Exception:
        import logging

        logging.getLogger(__name__).exception("restore scheduled assignment times failed")


def _ensure_payroll_status_column():
    """Payroll records move pending -> approved -> processed before they are paid."""
    try:
        from sqlalchemy import inspect, text
        from app.database import engine

        insp = inspect(engine)
        if not insp.has_table("payroll"):
            return
        cols = {c["name"] for c in insp.get_columns("payroll")}
        if "status" in cols:
            return
        str_type = "VARCHAR(20)" if engine.dialect.name == "postgresql" else "TEXT"
        with engine.begin() as conn:
            conn.execute(text(f"ALTER TABLE payroll ADD COLUMN status {str_type} DEFAULT 'pending'"))
            conn.execute(text("UPDATE payroll SET status = 'pending' WHERE status IS NULL"))
    except Exception:
        import logging

        logging.getLogger(__name__).exception("payroll.status migration failed")


def _ensure_invoice_currency_columns():
    """Invoice + recurring-invoice currency (default GBP, no FX).

    Must run after table creation. The SQLite alters list also mentions these columns, but
    ``recurring_invoices`` is created later in ``_run_migrations`` without ``currency``, so the
    early ALTER is skipped and list/create endpoints 500 with "no such column: currency".
    """
    try:
        from sqlalchemy import inspect, text
        from app.database import engine

        insp = inspect(engine)
        dialect = engine.dialect.name
        str_type = "VARCHAR(8)" if dialect == "postgresql" else "TEXT"
        for table in ("invoices", "recurring_invoices"):
            if not insp.has_table(table):
                continue
            cols = {c["name"] for c in insp.get_columns(table)}
            if "currency" in cols:
                with engine.begin() as conn:
                    conn.execute(
                        text(f"UPDATE {table} SET currency = 'GBP' WHERE currency IS NULL OR trim(currency) = ''")
                    )
                continue
            with engine.begin() as conn:
                conn.execute(text(f"ALTER TABLE {table} ADD COLUMN currency {str_type} DEFAULT 'GBP'"))
                conn.execute(text(f"UPDATE {table} SET currency = 'GBP' WHERE currency IS NULL"))
    except Exception:
        import logging

        logging.getLogger(__name__).exception("invoice currency columns migration failed")


def _ensure_invoice_month_columns():
    """invoices.billing_month and recurring_invoices.billing_month_offset."""
    try:
        from sqlalchemy import inspect, text
        from app.database import engine

        insp = inspect(engine)
        for table, col, ddl in (
            ("invoices", "billing_month", "DATE"),
            ("recurring_invoices", "billing_month_offset", "INTEGER NOT NULL DEFAULT 0"),
        ):
            if not insp.has_table(table) or col in {c["name"] for c in insp.get_columns(table)}:
                continue
            with engine.begin() as conn:
                conn.execute(text(f"ALTER TABLE {table} ADD COLUMN {col} {ddl}"))
        if insp.has_table("invoices"):
            with engine.begin() as conn:
                conn.execute(text("CREATE INDEX IF NOT EXISTS ix_invoices_billing_month ON invoices (billing_month)"))
    except Exception:
        import logging

        logging.getLogger(__name__).exception("invoice month migration failed")


def _ensure_invoice_period_auto_column():
    """invoices.period_auto: the period was filled in by the server, not typed by the user."""
    try:
        from sqlalchemy import inspect, text
        from app.database import engine

        insp = inspect(engine)
        if not insp.has_table("invoices"):
            return
        if "period_auto" in {c["name"] for c in insp.get_columns("invoices")}:
            return
        with engine.begin() as conn:
            conn.execute(text("ALTER TABLE invoices ADD COLUMN period_auto BOOLEAN"))
    except Exception:
        import logging

        logging.getLogger(__name__).exception("invoices.period_auto migration failed")


def _ensure_client_status_and_contractor_links():
    """clients.status, invoices.billed_contractor_id, expenses.contractor_id / client_id."""
    try:
        from sqlalchemy import inspect, text
        from app.database import engine

        insp = inspect(engine)
        uuid_type = "UUID" if engine.dialect.name == "postgresql" else "CHAR(32)"
        for table, col, typedef in (
            ("clients", "status", "VARCHAR"),
            ("invoices", "billed_contractor_id", f"{uuid_type} REFERENCES contractors(id)"),
            ("expenses", "contractor_id", f"{uuid_type} REFERENCES contractors(id)"),
            ("expenses", "client_id", "INTEGER REFERENCES clients(id)"),
        ):
            if not insp.has_table(table) or col in {c["name"] for c in insp.get_columns(table)}:
                continue
            with engine.begin() as conn:
                conn.execute(text(f"ALTER TABLE {table} ADD COLUMN {col} {typedef}"))
                if table != "clients":
                    conn.execute(text(f"CREATE INDEX IF NOT EXISTS ix_{table}_{col} ON {table} ({col})"))
    except Exception:
        import logging

        logging.getLogger(__name__).exception("client status / contractor link columns migration failed")


def _ensure_client_general_columns():
    """General customer details on clients: type, mobile, website, VAT / company no., terms, notes."""
    try:
        from sqlalchemy import inspect, text
        from app.database import engine

        insp = inspect(engine)
        if not insp.has_table("clients"):
            return
        cols = {c["name"] for c in insp.get_columns("clients")}
        for col, col_type in (
            ("customer_type", "VARCHAR"),
            ("mobile", "VARCHAR"),
            ("website", "VARCHAR"),
            ("vat_number", "VARCHAR"),
            ("company_number", "VARCHAR"),
            ("payment_terms_days", "INTEGER"),
            ("notes", "TEXT"),
            ("reference", "VARCHAR"),
            ("color", "VARCHAR"),
        ):
            if col not in cols:
                with engine.begin() as conn:
                    conn.execute(text(f"ALTER TABLE clients ADD COLUMN {col} {col_type}"))
    except Exception:
        import logging

        logging.getLogger(__name__).exception("clients general columns migration failed")


def _ensure_contractor_general_columns():
    """Client-style general details on contractors (contact, billing, terms, contract, colour, notes)."""
    try:
        from sqlalchemy import inspect, text
        from app.database import engine

        insp = inspect(engine)
        if not insp.has_table("contractors"):
            return
        cols = {c["name"] for c in insp.get_columns("contractors")}
        text_cols = (
            "contact_person", "mobile", "website", "reference", "vat_number", "company_number",
            "billing_name", "billing_address", "billing_address_line_2", "billing_town_city",
            "billing_county", "billing_postcode", "billing_country", "color",
        )
        wanted = [(c, "VARCHAR") for c in text_cols] + [
            ("payment_terms_days", "INTEGER"),
            ("contract_start_date", "DATE"),
            ("contract_end_date", "DATE"),
            ("notes", "TEXT"),
        ]
        for col, col_type in wanted:
            if col not in cols:
                with engine.begin() as conn:
                    conn.execute(text(f"ALTER TABLE contractors ADD COLUMN {col} {col_type}"))
    except Exception:
        import logging

        logging.getLogger(__name__).exception("contractors general columns migration failed")


def _ensure_invoice_cc_and_line_flags():
    """clients/sites.invoice_cc_emails; invoice_lines.show_staff, break_minutes and position."""
    try:
        from sqlalchemy import inspect, text
        from app.database import engine

        insp = inspect(engine)
        for table, col, col_type in (
            ("clients", "invoice_cc_emails", "VARCHAR"),
            ("sites", "invoice_cc_emails", "VARCHAR"),
            # NULL = hidden: existing (rota) lines stop showing staff names.
            ("invoice_lines", "show_staff", "BOOLEAN"),
            ("invoice_lines", "break_minutes", "INTEGER"),
            # NULL = not arranged by hand: existing invoices keep their layout until saved.
            ("invoice_lines", "position", "INTEGER"),
        ):
            if not insp.has_table(table):
                continue
            cols = {c["name"] for c in insp.get_columns(table)}
            if col in cols:
                continue
            with engine.begin() as conn:
                conn.execute(text(f"ALTER TABLE {table} ADD COLUMN {col} {col_type}"))
    except Exception:
        import logging

        logging.getLogger(__name__).exception("invoice cc / line flags migration failed")


def _ensure_invoice_number_and_town_columns():
    """invoices.invoice_number (manual number, optional) and clients/sites.town."""
    try:
        from sqlalchemy import inspect, text
        from app.database import engine

        insp = inspect(engine)
        for table, col in (
            ("invoices", "invoice_number"),
            ("invoices", "billed_site_id"),
            ("clients", "town"),
            ("sites", "town"),
            ("sites", "invoice_address"),
            ("sites", "billing_name"),
            ("clients", "billing_name"),
            ("clients", "billing_address"),
        ):
            if not insp.has_table(table):
                continue
            cols = {c["name"] for c in insp.get_columns(table)}
            if col in cols:
                continue
            with engine.begin() as conn:
                col_type = "INTEGER REFERENCES sites(id)" if col == "billed_site_id" else "VARCHAR"
                conn.execute(text(f"ALTER TABLE {table} ADD COLUMN {col} {col_type}"))
                if table == "invoices":
                    conn.execute(text(f"CREATE INDEX IF NOT EXISTS ix_invoices_{col} ON invoices ({col})"))
    except Exception:
        import logging

        logging.getLogger(__name__).exception("invoice number / town columns migration failed")


def _ensure_town_city_columns():
    """town_city on sites / clients / contractors (same name as guards.town_city).

    Runs on Postgres too (the SQLite block further down never does). Any town already
    entered in the earlier clients/sites.town column is copied across so none is lost.
    """
    try:
        from sqlalchemy import inspect, text
        from app.database import engine

        insp = inspect(engine)
        for table in ("sites", "clients", "contractors", "main_contractors", "sub_contractors"):
            if not insp.has_table(table):
                continue
            cols = {c["name"] for c in insp.get_columns(table)}
            with engine.begin() as conn:
                if "town_city" not in cols:
                    conn.execute(text(f"ALTER TABLE {table} ADD COLUMN town_city VARCHAR"))
                if "town" in cols:
                    conn.execute(
                        text(
                            f"UPDATE {table} SET town_city = town "
                            "WHERE (town_city IS NULL OR town_city = '') "
                            "AND town IS NOT NULL AND town <> ''"
                        )
                    )
    except Exception:
        import logging

        logging.getLogger(__name__).exception("town_city columns migration failed")


def _ensure_address_block_columns():
    """county, and a structured registered/billing address, on clients and sites.

    Addresses print as name, street, town, county, postcode, one per line; the billing
    address used to be a single free-text box with no county.
    """
    try:
        from sqlalchemy import inspect, text
        from app.database import engine

        insp = inspect(engine)
        for table in ("clients", "sites"):
            if not insp.has_table(table):
                continue
            cols = {c["name"] for c in insp.get_columns(table)}
            with engine.begin() as conn:
                for col in ("county", "billing_town_city", "billing_county", "billing_postcode"):
                    if col not in cols:
                        conn.execute(text(f"ALTER TABLE {table} ADD COLUMN {col} VARCHAR"))
    except Exception:
        import logging

        logging.getLogger(__name__).exception("address block columns migration failed")


# Every address in the system: first line, second line, town/city, county, postcode, country.
_STANDARD_ADDRESS_COLUMNS = {
    "companies": ("address_line_2", "town_city", "county", "country"),
    "contractors": ("address_line_2", "county", "country"),
    "guards": ("country", "emergency_country"),
    "emergency_contacts": ("country",),
    "clients": ("address_line_2", "country", "billing_address_line_2", "billing_country"),
    "sites": ("address_line_2", "country", "billing_address_line_2", "billing_country"),
    "vendors": ("address_line_2", "town_city", "county", "postcode", "country"),
    "leads": ("address_line_2", "county", "country"),
}
# Street boxes that used to take several lines:
# (table, street column, line-2 column, town column, postcode column).
_STREET_SPLITS = (
    ("companies", "address", "address_line_2", "town_city", "postcode"),
    ("contractors", "address", "address_line_2", "town_city", "postcode"),
    ("clients", "address", "address_line_2", "town_city", "postcode"),
    ("clients", "billing_address", "billing_address_line_2", "billing_town_city", "billing_postcode"),
    ("sites", "address", "address_line_2", "town_city", "postcode"),
    ("sites", "invoice_address", "billing_address_line_2", "billing_town_city", "billing_postcode"),
    ("vendors", "address", "address_line_2", "town_city", "postcode"),
    ("leads", "address", "address_line_2", "city", "postcode"),
)

_UK_POSTCODE_RE = r"^[A-Z]{1,2}[0-9][A-Z0-9]? ?[0-9][A-Z]{2}$"


def _split_street_lines(raw, line2, town, postcode):
    """A multi-line street box -> (line1, line2, town, postcode).

    Phone-number and email lines are dropped (they belong in the contact fields). A last
    line that is a UK postcode fills an empty postcode, and the line before it an empty
    town. Line 1 is the first line; any others join line 2.
    """
    import re

    lines = [ln.strip().rstrip(",") for ln in (raw or "").replace("\r", "").split("\n")]
    lines = [
        ln for ln in lines
        if ln and "@" not in ln and not re.fullmatch(r"[+()0-9 \-]{7,}", ln)
    ]
    town = (town or "").strip()
    postcode = (postcode or "").strip()
    if lines and not postcode and re.fullmatch(_UK_POSTCODE_RE, lines[-1].upper()):
        postcode = lines.pop().upper()
    if len(lines) >= 2 and not town:
        town = lines.pop()
    first = lines[0] if lines else ""
    rest = [ln for ln in lines[1:] if ln.lower() != town.lower()]
    new2 = ", ".join(p for p in ((line2 or "").strip(), ", ".join(rest)) if p)
    return first, new2, town or None, postcode or None
# Old third address line, folded into the second: (table, line 2, line 3).
_LINE3_FOLDS = (
    ("guards", "address_line_2", "address_line_3"),
    ("guards", "emergency_address_line_2", "emergency_address_line_3"),
    ("emergency_contacts", "address_line_2", "address_line_3"),
)


def _ensure_standard_address_columns():
    """Add the standard address columns, then move old data into them.

    A multi-line street box keeps its first line as line 1 and the rest becomes line 2;
    a third address line is appended to line 2. Both only touch rows that still need it.
    """
    try:
        from sqlalchemy import inspect, text
        from app.database import engine

        insp = inspect(engine)
        present = {}
        for table, cols in _STANDARD_ADDRESS_COLUMNS.items():
            if not insp.has_table(table):
                continue
            have = {c["name"] for c in insp.get_columns(table)}
            with engine.begin() as conn:
                for col in cols:
                    if col not in have:
                        conn.execute(text(f"ALTER TABLE {table} ADD COLUMN {col} VARCHAR"))
            present[table] = {c["name"] for c in inspect(engine).get_columns(table)}

        with engine.begin() as conn:
            for table, street, line2, town, pc in _STREET_SPLITS:
                cols = present.get(table, set())
                if not {street, line2, town, pc} <= cols:
                    continue
                rows = conn.execute(
                    text(
                        f"SELECT id, {street}, {line2}, {town}, {pc} FROM {table} "
                        f"WHERE {street} LIKE :nl"
                    ),
                    {"nl": "%\n%"},
                ).fetchall()
                for rid, raw, cur2, cur_town, cur_pc in rows:
                    first, new2, new_town, new_pc = _split_street_lines(raw, cur2, cur_town, cur_pc)
                    conn.execute(
                        text(
                            f"UPDATE {table} SET {street} = :a, {line2} = :b, {town} = :t, {pc} = :p "
                            f"WHERE id = :id"
                        ),
                        {"a": first, "b": new2 or None, "t": new_town, "p": new_pc, "id": rid},
                    )
            for table, line2, line3 in _LINE3_FOLDS:
                cols = present.get(table, set())
                if line2 not in cols or line3 not in cols:
                    continue
                rows = conn.execute(
                    text(f"SELECT id, {line2}, {line3} FROM {table} WHERE {line3} IS NOT NULL AND {line3} <> ''")
                ).fetchall()
                for rid, cur2, cur3 in rows:
                    new2 = ", ".join(p for p in ((cur2 or "").strip(), (cur3 or "").strip()) if p)
                    conn.execute(
                        text(f"UPDATE {table} SET {line2} = :b, {line3} = NULL WHERE id = :id"),
                        {"b": new2, "id": rid},
                    )
    except Exception:
        import logging

        logging.getLogger(__name__).exception("standard address columns migration failed")


def _ensure_invoice_sent_at_column():
    """invoices.sent_at: the overdue clock (90 days) starts when an invoice is sent.

    Backfills invoices already past draft from the first "status_changed -> sent" audit
    row, else the invoice date, else the creation time. Drafts stay NULL.
    """
    try:
        from sqlalchemy import inspect, text
        from app.database import engine

        insp = inspect(engine)
        if not insp.has_table("invoices"):
            return
        cols = {c["name"] for c in insp.get_columns("invoices")}
        if "sent_at" in cols:
            return
        pg = engine.dialect.name == "postgresql"
        col_type = "TIMESTAMP WITH TIME ZONE" if pg else "TEXT"
        with engine.begin() as conn:
            conn.execute(text(f"ALTER TABLE invoices ADD COLUMN sent_at {col_type}"))
            if not pg:
                return
            conn.execute(
                text(
                    """
                    UPDATE invoices i SET sent_at = COALESCE(
                        (SELECT MIN(a.created_at) FROM audit_logs a
                          WHERE a.entity_type = 'invoice' AND a.entity_id = i.id
                            AND a.action = 'status_changed' AND a.meta LIKE '%"to": "sent"%'),
                        i.invoice_date::timestamptz,
                        i.created_at
                    )
                    WHERE i.status NOT IN ('draft', 'cancelled') AND i.sent_at IS NULL
                    """
                )
            )
    except Exception:
        import logging

        logging.getLogger(__name__).exception("invoices.sent_at migration failed")


def _ensure_clock_in_location_columns():
    try:
        from sqlalchemy import inspect, text
        from app.database import engine

        insp = inspect(engine)
        if not insp.has_table("attendance"):
            return
        cols = {c["name"] for c in insp.get_columns("attendance")}
        dialect = engine.dialect.name
        str_type = "VARCHAR(255)" if dialect == "postgresql" else "TEXT"
        float_type = "DOUBLE PRECISION" if dialect == "postgresql" else "REAL"
        with engine.begin() as conn:
            if "location_name" not in cols:
                conn.execute(text(f"ALTER TABLE attendance ADD COLUMN location_name {str_type}"))
            if "latitude" not in cols:
                conn.execute(text(f"ALTER TABLE attendance ADD COLUMN latitude {float_type}"))
            if "longitude" not in cols:
                conn.execute(text(f"ALTER TABLE attendance ADD COLUMN longitude {float_type}"))
            if "accuracy_m" not in cols:
                conn.execute(text(f"ALTER TABLE attendance ADD COLUMN accuracy_m {float_type}"))
        if insp.has_table("assignments"):
            a_cols = {c["name"] for c in insp.get_columns("assignments")}
            if "created_by_user_id" not in a_cols:
                with engine.begin() as conn:
                    conn.execute(text("ALTER TABLE assignments ADD COLUMN created_by_user_id INTEGER"))
            if "pay_type" not in a_cols:
                with engine.begin() as conn:
                    conn.execute(text(f"ALTER TABLE assignments ADD COLUMN pay_type {str_type}"))
    except Exception:
        import logging

        logging.getLogger(__name__).exception("clock-in location columns migration failed")


def _ensure_payment_and_early_finish_columns():
    """Payment account/memo and the agreed hours on an early-finished shift."""
    try:
        from sqlalchemy import inspect, text
        from app.database import engine

        insp = inspect(engine)
        float_type = "DOUBLE PRECISION" if engine.dialect.name == "postgresql" else "REAL"
        wanted = {
            "payments": [
                ("account_id", "INTEGER REFERENCES accounts(id)"),
                ("memo", "TEXT"),
                ("reviewed_at", "TIMESTAMP WITH TIME ZONE" if engine.dialect.name == "postgresql" else "TEXT"),
                ("reviewed_by_user_id", "INTEGER REFERENCES users(id)"),
            ],
            "assignments": [
                ("early_payable_hours", float_type),
                ("early_chargeable_hours", float_type),
            ],
            "expenses": [("paid_on", "DATE")],
        }
        for table, columns in wanted.items():
            if not insp.has_table(table):
                continue
            existing = {c["name"] for c in insp.get_columns(table)}
            for name, typedef in columns:
                if name not in existing:
                    with engine.begin() as conn:
                        conn.execute(text(f"ALTER TABLE {table} ADD COLUMN {name} {typedef}"))
    except Exception:
        import logging

        logging.getLogger(__name__).exception("payment / early finish columns migration failed")


def _backfill_assignment_shift_types():
    try:
        from sqlalchemy import inspect, text
        from app.database import engine
        from app.services.rota_service import infer_shift_type_from_start, parse_shift_minutes

        insp = inspect(engine)
        if not insp.has_table("assignments"):
            return
        with engine.begin() as conn:
            rows = conn.execute(
                text(
                    "SELECT id, shift_start, shift_end, shift_type FROM assignments "
                    "WHERE lower(coalesce(shift_type, 'morning')) = 'morning'"
                )
            ).fetchall()
            for row in rows:
                start = row[1]
                end = row[2]
                start_m = parse_shift_minutes(start)
                end_m = parse_shift_minutes(end)
                if start_m is not None and end_m is not None and end_m <= start_m:
                    st = "night"
                else:
                    st = infer_shift_type_from_start(start)
                if st == "morning":
                    continue
                conn.execute(
                    text("UPDATE assignments SET shift_type = :st WHERE id = :id"),
                    {"st": st, "id": row[0]},
                )
    except Exception:
        import logging

        logging.getLogger(__name__).exception("assignment shift_type backfill failed")


def _ensure_company_smtp_cc_email():
    """companies.smtp_cc_email: the company's own address, copied on invoice emails."""
    try:
        from sqlalchemy import inspect, text
        from app.database import engine

        insp = inspect(engine)
        if not insp.has_table("companies"):
            return
        cols = {c["name"] for c in insp.get_columns("companies")}
        if "smtp_cc_email" not in cols:
            str_type = "VARCHAR(254)" if engine.dialect.name == "postgresql" else "TEXT"
            with engine.begin() as conn:
                conn.execute(text(f"ALTER TABLE companies ADD COLUMN smtp_cc_email {str_type}"))
    except Exception:
        import logging

        logging.getLogger(__name__).exception("companies.smtp_cc_email migration failed")


def _ensure_clock_location_columns():
    """Site clock-in QR, company geofence rule, how each clock event was accepted, and why a shift was cancelled."""
    try:
        from sqlalchemy import inspect, text
        from app.database import engine

        insp = inspect(engine)
        is_pg = engine.dialect.name == "postgresql"
        num = "DOUBLE PRECISION" if is_pg else "REAL"
        short = "VARCHAR(16)" if is_pg else "TEXT"
        wanted = {
            "companies": [("geofence_mode", "VARCHAR(32) NOT NULL DEFAULT 'onsite'")],
            "sites": [("clock_qr_token", "VARCHAR(64)")],
            "attendance": [
                ("clock_in_method", short),
                ("clock_out_method", short),
                ("clock_in_distance_m", num),
                ("clock_out_distance_m", num),
                ("cancel_reason", "VARCHAR(32)"),
            ],
        }
        for table, columns in wanted.items():
            if not insp.has_table(table):
                continue
            have = {c["name"] for c in insp.get_columns(table)}
            with engine.begin() as conn:
                for name, ddl in columns:
                    if name not in have:
                        conn.execute(text(f"ALTER TABLE {table} ADD COLUMN {name} {ddl}"))
                if table == "sites":
                    conn.execute(
                        text("CREATE UNIQUE INDEX IF NOT EXISTS ix_sites_clock_qr_token ON sites (clock_qr_token)")
                    )
    except Exception:
        import logging

        logging.getLogger(__name__).exception("clock location migration failed")


def _ensure_company_sent_copy_settings():
    """companies.imap_* / smtp_save_to_sent: file a copy of each sent email in the Sent folder."""
    try:
        from sqlalchemy import inspect, text
        from app.database import engine

        insp = inspect(engine)
        if not insp.has_table("companies"):
            return
        cols = {c["name"] for c in insp.get_columns("companies")}
        str_type = "VARCHAR(255)" if engine.dialect.name == "postgresql" else "TEXT"
        true_lit = "TRUE" if engine.dialect.name == "postgresql" else "1"
        wanted = [
            ("imap_server", str_type),
            ("imap_port", "INTEGER"),
            ("imap_sent_folder", str_type),
            ("smtp_save_to_sent", f"BOOLEAN NOT NULL DEFAULT {true_lit}"),
        ]
        with engine.begin() as conn:
            for name, ddl in wanted:
                if name not in cols:
                    conn.execute(text(f"ALTER TABLE companies ADD COLUMN {name} {ddl}"))
    except Exception:
        import logging

        logging.getLogger(__name__).exception("companies sent-copy settings migration failed")


def _ensure_report_review_columns():
    """Reviewer sign-off columns on occurrence sheets, incidents and accident reports.

    The form_alters list further down only runs on SQLite, so on Postgres these were never
    added and every /occurrence-sheets and /incidents request failed (2026-12-15).
    """
    try:
        from sqlalchemy import inspect, text
        from app.database import engine

        pg = engine.dialect.name == "postgresql"
        ts_type = "TIMESTAMP WITH TIME ZONE" if pg else "TIMESTAMP"
        float_type = "DOUBLE PRECISION" if pg else "REAL"
        wanted = (
            ("incidents", "action_taken", "TEXT"),
            ("incidents", "reviewer_signature_data", "TEXT"),
            ("incidents", "police_time_informed", "VARCHAR(10)"),
            ("incidents", "ambulance_time_informed", "VARCHAR(10)"),
            ("incidents", "fire_brigade_time_informed", "VARCHAR(10)"),
            ("accident_reports", "action_taken", "TEXT"),
            ("accident_reports", "reviewer_signature_data", "TEXT"),
            # GPS captured at filing — SQLite-only alters never ran on Postgres, so every
            # /accident-reports list SELECT failed once the ORM mapped these columns.
            ("accident_reports", "latitude", float_type),
            ("accident_reports", "longitude", float_type),
            ("accident_reports", "accuracy", float_type),
            ("incidents", "submitted_at", ts_type),
            ("incidents", "reviewed_at", ts_type),
            ("incidents", "reviewed_by_user_id", "INTEGER REFERENCES users(id)"),
            ("accident_reports", "submitted_at", ts_type),
            ("accident_reports", "reviewed_at", ts_type),
            ("accident_reports", "reviewed_by_user_id", "INTEGER REFERENCES users(id)"),
            ("occurrence_sheets", "reviewer_signature_data", "TEXT"),
            ("occurrence_sheets", "submitted_at", ts_type),
            ("occurrence_sheets", "reviewed_at", ts_type),
            ("occurrence_sheets", "reviewed_by_user_id", "INTEGER REFERENCES users(id)"),
            ("occurrence_entries", "informed_manager_time", "VARCHAR(10)"),
            ("occurrence_entries", "informed_company_time", "VARCHAR(10)"),
            ("occurrence_entries", "informed_client_time", "VARCHAR(10)"),
        )
        insp = inspect(engine)
        tables = set(insp.get_table_names())
        existing = {
            t: {c["name"] for c in insp.get_columns(t)} for t in {w[0] for w in wanted} & tables
        }
        with engine.begin() as conn:
            for table, col, spec in wanted:
                if table in existing and col not in existing[table]:
                    conn.execute(text(f"ALTER TABLE {table} ADD COLUMN {col} {spec}"))
            # Photo attachments for accident reports (create_all covers new installs;
            # this covers Postgres tenants that already had accident_reports).
            if "accident_attachments" not in tables:
                if pg:
                    conn.execute(
                        text(
                            """
                            CREATE TABLE accident_attachments (
                                id SERIAL PRIMARY KEY,
                                accident_report_id INTEGER NOT NULL
                                    REFERENCES accident_reports(id),
                                file_path VARCHAR NOT NULL,
                                mime_type VARCHAR,
                                created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
                            )
                            """
                        )
                    )
                    conn.execute(
                        text(
                            "CREATE INDEX IF NOT EXISTS ix_accident_attachments_report "
                            "ON accident_attachments(accident_report_id)"
                        )
                    )
                else:
                    conn.execute(
                        text(
                            """
                            CREATE TABLE accident_attachments (
                                id INTEGER PRIMARY KEY AUTOINCREMENT,
                                accident_report_id INTEGER NOT NULL
                                    REFERENCES accident_reports(id),
                                file_path TEXT NOT NULL,
                                mime_type TEXT,
                                created_at TEXT DEFAULT CURRENT_TIMESTAMP
                            )
                            """
                        )
                    )
    except Exception:
        import logging

        logging.getLogger(__name__).exception("report review column migration failed")


def _ensure_occurrence_sheet_revision():
    """occurrence_sheets.revision (the revision a manager signs). The history table is
    created from the model metadata."""
    try:
        from sqlalchemy import inspect, text
        from app.database import engine

        insp = inspect(engine)
        if not insp.has_table("occurrence_sheets"):
            return
        cols = {c["name"] for c in insp.get_columns("occurrence_sheets")}
        if "revision" not in cols:
            with engine.begin() as conn:
                conn.execute(text("ALTER TABLE occurrence_sheets ADD COLUMN revision INTEGER NOT NULL DEFAULT 1"))
    except Exception:
        import logging

        logging.getLogger(__name__).exception("occurrence_sheets.revision migration failed")


def _ensure_company_workforce_size():
    """Headcount band collected on Google signup (works on SQLite and Postgres)."""
    try:
        from sqlalchemy import inspect, text
        from app.database import engine

        insp = inspect(engine)
        if not insp.has_table("companies"):
            return
        cols = {c["name"] for c in insp.get_columns("companies")}
        if "workforce_size" not in cols:
            str_type = "VARCHAR(40)" if engine.dialect.name == "postgresql" else "TEXT"
            with engine.begin() as conn:
                conn.execute(text(f"ALTER TABLE companies ADD COLUMN workforce_size {str_type}"))
    except Exception:
        import logging

        logging.getLogger(__name__).exception("companies.workforce_size migration failed")


def _ensure_invoice_line_site_nullable():
    """Let an invoice line outlive its site (permanent site delete detaches the line)."""
    try:
        from sqlalchemy import inspect, text
        from app.database import engine

        if engine.dialect.name != "postgresql":
            return
        insp = inspect(engine)
        if not insp.has_table("invoice_lines"):
            return
        col = next((c for c in insp.get_columns("invoice_lines") if c["name"] == "site_id"), None)
        if col is None or col.get("nullable"):
            return
        with engine.begin() as conn:
            conn.execute(text("ALTER TABLE invoice_lines ALTER COLUMN site_id DROP NOT NULL"))
    except Exception:
        pass


def _ensure_upcoming_booking_place_optional():
    """Client and site on an upcoming booking became optional (2026-12-18)."""
    try:
        from sqlalchemy import inspect, text
        from app.database import engine

        if engine.dialect.name != "postgresql":
            return
        insp = inspect(engine)
        if not insp.has_table("upcoming_bookings"):
            return
        cols = {c["name"]: c for c in insp.get_columns("upcoming_bookings")}
        for name in ("client_id", "site_id"):
            col = cols.get(name)
            if col is None or col.get("nullable"):
                continue
            with engine.begin() as conn:
                conn.execute(text(f"ALTER TABLE upcoming_bookings ALTER COLUMN {name} DROP NOT NULL"))
    except Exception:
        pass


# Columns added to custom_receipts after the table first shipped (2026-12-05).
_CUSTOM_RECEIPT_COLUMNS: tuple[tuple[str, str, str], ...] = (
    ("tax_rate", "DOUBLE PRECISION DEFAULT 0", "REAL DEFAULT 0"),
    ("status", "VARCHAR(20) DEFAULT 'paid'", "TEXT DEFAULT 'paid'"),
    ("amount_paid", "DOUBLE PRECISION", "REAL"),
    ("due_date", "DATE", "DATE"),
    ("reminder_sent_at", "TIMESTAMP WITH TIME ZONE", "DATETIME"),
    ("bank_choice", "VARCHAR(32)", "TEXT"),
    ("bank_json", "TEXT", "TEXT"),
    ("custom_number", "VARCHAR(50)", "TEXT"),
)


def _ensure_custom_receipt_columns():
    """Postgres-safe: add any custom_receipts column the model has and the table lacks."""
    try:
        from sqlalchemy import inspect, text
        from app.database import engine

        insp = inspect(engine)
        if not insp.has_table("custom_receipts"):
            return
        cols = {c["name"] for c in insp.get_columns("custom_receipts")}
        pg = engine.dialect.name == "postgresql"
        with engine.begin() as conn:
            for name, pg_type, lite_type in _CUSTOM_RECEIPT_COLUMNS:
                if name not in cols:
                    conn.execute(text(f"ALTER TABLE custom_receipts ADD COLUMN {name} {pg_type if pg else lite_type}"))
    except Exception:
        import logging

        logging.getLogger(__name__).exception("custom_receipts column migration failed")


def _sync_module_catalogue():
    """Bring app_modules, role grants and stored sidebars in line with MODULE_SEED.

    The SQLite path does this inside its RBAC backfill; Postgres returns before that
    block, so it runs here. Every step is idempotent and safe on each startup.
    """
    import logging

    log = logging.getLogger(__name__)
    try:
        from app.database import SessionLocal
        from app.services.module_service import ensure_app_modules, backfill_role_module_permissions
        from app.services.receipt_service import grant_new_sidebar_paths

        db = SessionLocal()
        try:
            ensure_app_modules(db)
            db.commit()
            backfill_role_module_permissions(db)
            added = grant_new_sidebar_paths(db)
            db.commit()
            if added:
                log.info("Granted new sidebar modules: %s", ", ".join(added))
        finally:
            db.close()
    except Exception:
        log.exception("module catalogue sync failed")


def _ensure_staff_ids():
    """guards.staff_id, the ledger of issued IDs, and an ID for everyone who has none."""
    import logging

    log = logging.getLogger(__name__)
    try:
        from sqlalchemy import inspect, text
        from app.database import SessionLocal, engine
        from app.models import IssuedStaffId
        from app.services.staff_id_service import backfill_staff_ids

        insp = inspect(engine)
        if not insp.has_table("guards"):
            return
        IssuedStaffId.__table__.create(bind=engine, checkfirst=True)
        with engine.begin() as conn:
            if "staff_id" not in {c["name"] for c in insp.get_columns("guards")}:
                conn.execute(text("ALTER TABLE guards ADD COLUMN staff_id VARCHAR(16)"))
            conn.execute(text("CREATE UNIQUE INDEX IF NOT EXISTS ix_guards_staff_id ON guards (staff_id)"))
        db = SessionLocal()
        try:
            assigned = backfill_staff_ids(db)
            if assigned:
                log.info("Assigned Staff IDs to %s staff records", assigned)
        finally:
            db.close()
    except Exception:
        log.exception("staff id migration failed")


def _run_migrations():
    # First: later steps load Guard rows, which needs the column to exist.
    _ensure_staff_ids()
    _ensure_user_theme_preference()
    _ensure_invoice_line_site_nullable()
    _ensure_upcoming_booking_place_optional()
    _ensure_user_notification_sound_muted()
    _ensure_timezone_columns()
    _ensure_notification_cleared_at()
    _ensure_notification_push_columns()
    _ensure_user_company_memberships()
    _migrate_legacy_day_shift_type()
    _backfill_assignment_shift_types()
    _ensure_clock_in_location_columns()
    _ensure_payment_and_early_finish_columns()
    _ensure_payroll_status_column()
    _ensure_unique_attendance()
    _restore_scheduled_assignment_times()
    # Early pass for DBs that already have the tables (covers Postgres, where the
    # SQLite-only alters below never run). A second pass runs after table creates.
    _ensure_invoice_currency_columns()
    _ensure_invoice_sent_at_column()
    _ensure_invoice_number_and_town_columns()
    _ensure_invoice_period_auto_column()
    _ensure_invoice_month_columns()
    _ensure_invoice_cc_and_line_flags()
    _ensure_client_general_columns()
    _ensure_client_status_and_contractor_links()
    _ensure_contractor_general_columns()
    _ensure_town_city_columns()
    _ensure_address_block_columns()
    _ensure_standard_address_columns()
    _ensure_company_workforce_size()
    _ensure_company_smtp_cc_email()
    _ensure_clock_location_columns()
    _ensure_company_sent_copy_settings()
    _ensure_report_review_columns()
    _ensure_occurrence_sheet_revision()
    _ensure_custom_receipt_columns()
    path = get_db_path()
    if not path:
        # Non-SQLite: remaining migrations are SQLite-specific DDL. Currency ensure above
        # is the critical path for invoice / recurring-invoice list endpoints.
        # The module catalogue still has to sync, or a module added to MODULE_SEED never
        # gets its app_modules row and stays out of the sidebar and the role matrix
        # (Receipts / Custom Receipts, 2026-12).
        _sync_module_catalogue()
        return
    parent = os.path.dirname(path)
    if parent:
        os.makedirs(parent, exist_ok=True)
    conn = sqlite3.connect(path)
    cur = conn.cursor()
    if table_exists(cur, "companies") and not table_exists(cur, "main_contractors"):
        try:
            cur.execute(
                """CREATE TABLE main_contractors (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                company_id INTEGER NOT NULL REFERENCES companies(id),
                name TEXT NOT NULL,
                contact_person TEXT,
                phone TEXT,
                email TEXT,
                address TEXT,
                registration_number TEXT,
                contract_start_date TEXT,
                contract_end_date TEXT,
                status TEXT DEFAULT 'active',
                created_at TEXT DEFAULT CURRENT_TIMESTAMP,
                updated_at TEXT
            )"""
            )
        except sqlite3.OperationalError:
            pass
    alters = [
        ("users", "role", "TEXT DEFAULT 'company_admin'"),
        ("users", "company_id", "INTEGER REFERENCES companies(id)"),
        ("users", "updated_at", "TEXT"),
        ("companies", "subscription_tier", "TEXT DEFAULT 'basic'"),
        ("companies", "stripe_customer_id", "TEXT"),
        ("companies", "updated_at", "TEXT"),
        ("guards", "sia_number", "TEXT"),
        ("guards", "sia_expiry_date", "TEXT"),
        ("guards", "visa_status", "TEXT"),
        ("guards", "visa_expiry_date", "TEXT"),
        ("guards", "share_code", "TEXT"),
        ("guards", "share_code_expiry_date", "TEXT"),
        ("guards", "rtw_status", "TEXT"),
        ("guards", "employment_history", "TEXT"),
        ("guards", "updated_at", "TEXT"),
        ("clients", "updated_at", "TEXT"),
        ("sites", "client_id", "INTEGER REFERENCES clients(id)"),
        ("sites", "default_hourly_rate", "REAL"),
        ("sites", "updated_at", "TEXT"),
        ("assignments", "break_minutes", "INTEGER DEFAULT 0"),
        ("assignments", "shift_type", "TEXT DEFAULT 'morning'"),
        ("assignments", "shift_rate", "REAL"),
        ("assignments", "created_by_user_id", "INTEGER"),
        ("assignments", "updated_at", "TEXT"),
        ("attendance", "location_name", "TEXT"),
        ("attendance", "latitude", "REAL"),
        ("attendance", "longitude", "REAL"),
        ("attendance", "accuracy_m", "REAL"),
        ("sub_contractors", "updated_at", "TEXT"),
        ("guards", "dbs_status", "TEXT"),
        ("guards", "weekly_contracted_hours", "REAL DEFAULT 40"),
        ("guards", "main_contractor_id", "INTEGER REFERENCES main_contractors(id)"),
        ("guards", "sub_contractor_id", "INTEGER REFERENCES sub_contractors(id)"),
        ("sites", "main_contractor_id", "INTEGER REFERENCES main_contractors(id)"),
        ("sites", "sub_contractor_id", "INTEGER REFERENCES sub_contractors(id)"),
        ("sites", "color", "TEXT DEFAULT '#3b82f6'"),
        ("sub_contractors", "main_contractor_id", "INTEGER REFERENCES main_contractors(id)"),
        ("sub_contractors", "registration_number", "TEXT"),
        ("sub_contractors", "contract_start_date", "TEXT"),
        ("sub_contractors", "contract_end_date", "TEXT"),
        ("sub_contractors", "status", "TEXT DEFAULT 'active'"),
        ("companies", "logo_path", "TEXT"),
        ("companies", "account_name", "TEXT"),
        ("companies", "bank_name", "TEXT"),
        ("companies", "sort_code", "TEXT"),
        ("companies", "account_number", "TEXT"),
        ("companies", "iban", "TEXT"),
        ("companies", "swift_code", "TEXT"),
        ("companies", "email", "TEXT"),
        ("companies", "phone", "TEXT"),
        ("companies", "address", "TEXT"),
        ("companies", "contract_expiry_alert_sent_date", "TEXT"),
        ("invoices", "due_date", "TEXT"),
        ("invoices", "notes", "TEXT"),
        ("invoices", "subtotal", "REAL DEFAULT 0"),
        ("invoices", "tax_rate", "REAL DEFAULT 0"),
        ("invoices", "tax_amount", "REAL DEFAULT 0"),
        ("invoices", "currency", "TEXT DEFAULT 'GBP'"),
        ("recurring_invoices", "currency", "TEXT DEFAULT 'GBP'"),
        # Tenant lifecycle: archived companies keep their data but cannot sign in.
        ("companies", "archived_at", "TEXT"),
        ("companies", "archived_by_user_id", "INTEGER"),
        # Session rows must match the ORM: a partial legacy user_sessions table (missing
        # idle_timeout_minutes / last_seen_at) makes successful logins 500 while wrong
        # passwords still return 401 — because only the success path INSERTs a session.
        ("user_sessions", "last_seen_at", "TEXT"),
        ("user_sessions", "idle_timeout_minutes", "INTEGER NOT NULL DEFAULT 30"),
        ("user_sessions", "revoked_at", "TEXT"),
        ("user_sessions", "ip_address", "TEXT"),
        ("user_sessions", "user_agent", "TEXT"),
        # Impersonation. A session carrying impersonator_user_id IS an impersonated
        # session; parent_jti points at the super admin's own still-live session, which is
        # what "exit" returns to and what is re-checked on every request.
        ("user_sessions", "impersonator_user_id", "INTEGER REFERENCES users(id)"),
        ("user_sessions", "parent_jti", "TEXT"),
        ("user_sessions", "impersonation_mode", "TEXT"),
        ("user_sessions", "impersonation_reason", "TEXT"),
        ("user_sessions", "company_id", "INTEGER REFERENCES companies(id)"),
        ("companies", "login_id", "TEXT"),
        ("companies", "workforce_size", "TEXT"),
        # Audit rows record the real actor as well as the acting user, so an action taken
        # while impersonating is never attributed to the customer.
        ("audit_logs", "actor_user_id", "INTEGER"),
        ("audit_logs", "impersonated", "INTEGER NOT NULL DEFAULT 0"),
        ("audit_logs", "ip_address", "TEXT"),
        # Soft delete ("archive") for the records that carry history: the row survives so
        # past shifts, invoices and payroll still name it, but it leaves every list until
        # it is restored or permanently deleted.
        ("guards", "deleted_at", "TEXT"),
        ("guards", "deleted_by_user_id", "INTEGER REFERENCES users(id)"),
        ("clients", "deleted_at", "TEXT"),
        ("clients", "deleted_by_user_id", "INTEGER REFERENCES users(id)"),
        ("sites", "deleted_at", "TEXT"),
        ("sites", "deleted_by_user_id", "INTEGER REFERENCES users(id)"),
        # Recycle Bin: every record type the bin covers carries the same two columns, so
        # deleting one stamps it instead of destroying it and it can be restored.
        ("job_titles", "deleted_at", "TEXT"),
        ("job_titles", "deleted_by_user_id", "INTEGER REFERENCES users(id)"),
        ("contractors", "deleted_at", "TEXT"),
        ("contractors", "deleted_by_user_id", "INTEGER REFERENCES users(id)"),
        ("guard_documents", "deleted_at", "TEXT"),
        ("guard_documents", "deleted_by_user_id", "INTEGER REFERENCES users(id)"),
        ("teams", "deleted_at", "TEXT"),
        ("teams", "deleted_by_user_id", "INTEGER REFERENCES users(id)"),
        ("absence_records", "deleted_at", "TEXT"),
        ("absence_records", "deleted_by_user_id", "INTEGER REFERENCES users(id)"),
        ("special_days", "deleted_at", "TEXT"),
        ("special_days", "deleted_by_user_id", "INTEGER REFERENCES users(id)"),
        ("rota_plans", "deleted_at", "TEXT"),
        ("rota_plans", "deleted_by_user_id", "INTEGER REFERENCES users(id)"),
        ("allowances", "deleted_at", "TEXT"),
        ("allowances", "deleted_by_user_id", "INTEGER REFERENCES users(id)"),
        ("payroll", "deleted_at", "TEXT"),
        ("payroll", "deleted_by_user_id", "INTEGER REFERENCES users(id)"),
        ("invoices", "deleted_at", "TEXT"),
        ("invoices", "deleted_by_user_id", "INTEGER REFERENCES users(id)"),
        ("payments", "deleted_at", "TEXT"),
        ("payments", "deleted_by_user_id", "INTEGER REFERENCES users(id)"),
        ("main_contractors", "deleted_at", "TEXT"),
        ("main_contractors", "deleted_by_user_id", "INTEGER REFERENCES users(id)"),
        ("sub_contractors", "deleted_at", "TEXT"),
        ("sub_contractors", "deleted_by_user_id", "INTEGER REFERENCES users(id)"),
        ("expenses", "deleted_at", "TEXT"),
        ("expenses", "deleted_by_user_id", "INTEGER REFERENCES users(id)"),
        ("leads", "deleted_at", "TEXT"),
        ("leads", "deleted_by_user_id", "INTEGER REFERENCES users(id)"),
        ("patrol_routes", "deleted_at", "TEXT"),
        ("patrol_routes", "deleted_by_user_id", "INTEGER REFERENCES users(id)"),
        ("incidents", "deleted_at", "TEXT"),
        ("incidents", "deleted_by_user_id", "INTEGER REFERENCES users(id)"),
        ("accident_reports", "deleted_at", "TEXT"),
        ("accident_reports", "deleted_by_user_id", "INTEGER REFERENCES users(id)"),
        ("tasks", "deleted_at", "TEXT"),
        ("tasks", "deleted_by_user_id", "INTEGER REFERENCES users(id)"),
        ("occurrence_sheets", "deleted_at", "TEXT"),
        ("occurrence_sheets", "deleted_by_user_id", "INTEGER REFERENCES users(id)"),
        ("lone_worker_policies", "deleted_at", "TEXT"),
        ("lone_worker_policies", "deleted_by_user_id", "INTEGER REFERENCES users(id)"),
        # HR module: the Employee Profile tabs (Personal, Employment, Termination) and
        # the document metadata the Documents screens show.
        ("guards", "personal_email", "TEXT"),
        ("guards", "home_phone", "TEXT"),
        ("guards", "work_extension", "TEXT"),
        ("guards", "covid_vaccinated", "TEXT"),
        ("guards", "medical_notes", "TEXT"),
        ("guards", "contract_type", "TEXT"),
        ("guards", "working_location", "TEXT"),
        ("guards", "reports_to", "TEXT"),
        ("guards", "probation_required", "INTEGER DEFAULT 0"),
        ("guards", "notice_period", "TEXT"),
        ("guards", "salary_amount", "REAL"),
        ("guards", "salary_rate", "TEXT"),
        ("guards", "salary_frequency", "TEXT"),
        ("guards", "employment_pay_type", "TEXT"),
        ("guards", "pay_method", "TEXT"),
        ("guards", "hourly_rate", "REAL"),
        ("guards", "per_job_rate", "REAL"),
        ("guards", "payroll_number", "TEXT"),
        ("guards", "pension_scheme", "TEXT"),
        ("guards", "pension_contribution", "TEXT"),
        ("guards", "external_reference", "TEXT"),
        ("guards", "employee_notes", "TEXT"),
        ("guards", "sickness_entitlement_hrs", "INTEGER"),
        ("guards", "sickness_entitlement_mins", "INTEGER"),
        ("guards", "termination_date", "TEXT"),
        ("guards", "termination_reason", "TEXT"),
        ("guards", "termination_notes", "TEXT"),
        ("guard_documents", "folder", "TEXT"),
        ("guard_documents", "file_size", "INTEGER"),
        ("guard_documents", "mime_type", "TEXT"),
        ("guard_documents", "uploaded_by_user_id", "INTEGER REFERENCES users(id)"),
        ("guard_documents", "follow_up_date", "TEXT"),
        ("guard_documents", "visible_to_employee", "INTEGER NOT NULL DEFAULT 1"),
        ("guard_documents", "requires_acceptance", "INTEGER NOT NULL DEFAULT 0"),
    ]
    for table, col, spec in alters:
        if table_exists(cur, table) and not column_exists(cur, table, col):
            try:
                cur.execute(f"ALTER TABLE {table} ADD COLUMN {col} {spec}")
            except sqlite3.OperationalError:
                pass
    if not table_exists(cur, "user_sessions"):
        try:
            cur.execute(
                """CREATE TABLE user_sessions (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                user_id INTEGER NOT NULL REFERENCES users(id),
                jti TEXT NOT NULL UNIQUE,
                created_at TEXT DEFAULT CURRENT_TIMESTAMP,
                last_seen_at TEXT DEFAULT CURRENT_TIMESTAMP,
                expires_at TEXT NOT NULL,
                idle_timeout_minutes INTEGER NOT NULL DEFAULT 30,
                revoked_at TEXT,
                ip_address TEXT,
                user_agent TEXT,
                impersonator_user_id INTEGER REFERENCES users(id),
                parent_jti TEXT,
                impersonation_mode TEXT,
                impersonation_reason TEXT
            )"""
            )
            cur.execute("CREATE INDEX IF NOT EXISTS ix_user_sessions_user_id ON user_sessions(user_id)")
            cur.execute("CREATE INDEX IF NOT EXISTS ix_user_sessions_jti ON user_sessions(jti)")
        except sqlite3.OperationalError:
            pass
    if table_exists(cur, "companies") and not table_exists(cur, "special_days"):
        try:
            cur.execute(
                """CREATE TABLE special_days (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                company_id INTEGER NOT NULL REFERENCES companies(id),
                date TEXT NOT NULL,
                label TEXT NOT NULL,
                UNIQUE(company_id, date)
            )"""
            )
        except sqlite3.OperationalError:
            pass
    if table_exists(cur, "clients") and not column_exists(cur, "clients", "double_rate_special_days"):
        try:
            cur.execute("ALTER TABLE clients ADD COLUMN double_rate_special_days INTEGER NOT NULL DEFAULT 0")
        except sqlite3.OperationalError:
            pass
    for col, spec in [
        ("contract_start_date", "TEXT"),
        ("contract_end_date", "TEXT"),
        ("contract_expiry_alert_sent_date", "TEXT"),
    ]:
        if table_exists(cur, "clients") and not column_exists(cur, "clients", col):
            try:
                cur.execute(f"ALTER TABLE clients ADD COLUMN {col} {spec}")
            except sqlite3.OperationalError:
                pass
    if table_exists(cur, "clients") and not table_exists(cur, "client_contract_renewals"):
        try:
            cur.execute(
                """CREATE TABLE client_contract_renewals (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                company_id INTEGER NOT NULL REFERENCES companies(id),
                client_id INTEGER NOT NULL REFERENCES clients(id),
                previous_end_date TEXT,
                new_end_date TEXT NOT NULL,
                note TEXT,
                user_id INTEGER REFERENCES users(id),
                created_at TEXT DEFAULT CURRENT_TIMESTAMP
            )"""
            )
        except sqlite3.OperationalError:
            pass
    if table_exists(cur, "invoices") and column_exists(cur, "invoices", "subtotal"):
        try:
            cur.execute(
                "UPDATE invoices SET subtotal = total WHERE (subtotal IS NULL OR subtotal = 0) AND total IS NOT NULL AND total != 0"
            )
        except sqlite3.OperationalError:
            pass
    if table_exists(cur, "companies") and not table_exists(cur, "audit_logs"):
        try:
            cur.execute(
                """CREATE TABLE audit_logs (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                company_id INTEGER REFERENCES companies(id),
                user_id INTEGER REFERENCES users(id),
                action TEXT NOT NULL,
                entity_type TEXT NOT NULL,
                entity_id INTEGER,
                meta TEXT,
                created_at TEXT DEFAULT CURRENT_TIMESTAMP
            )"""
            )
        except sqlite3.OperationalError:
            pass
    if table_exists(cur, "sub_contractors") and column_exists(cur, "sub_contractors", "registration_number") and column_exists(cur, "sub_contractors", "license_number"):
        try:
            cur.execute(
                "UPDATE sub_contractors SET registration_number = license_number WHERE (registration_number IS NULL OR registration_number = '') AND license_number IS NOT NULL"
            )
        except sqlite3.OperationalError:
            pass
    if table_exists(cur, "companies") and not table_exists(cur, "roles"):
        try:
            cur.execute(
                """CREATE TABLE roles (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                company_id INTEGER NOT NULL REFERENCES companies(id),
                name TEXT NOT NULL,
                slug TEXT NOT NULL,
                is_system INTEGER NOT NULL DEFAULT 0,
                permissions_json TEXT NOT NULL DEFAULT '{}',
                UNIQUE(company_id, slug)
            )"""
            )
        except sqlite3.OperationalError:
            pass
    if table_exists(cur, "users") and not column_exists(cur, "users", "role_id"):
        try:
            cur.execute("ALTER TABLE users ADD COLUMN role_id INTEGER REFERENCES roles(id)")
        except sqlite3.OperationalError:
            pass
    if table_exists(cur, "companies") and not table_exists(cur, "contractors"):
        try:
            cur.execute(
                """CREATE TABLE contractors (
                id TEXT PRIMARY KEY NOT NULL,
                company_id INTEGER NOT NULL REFERENCES companies(id),
                name TEXT NOT NULL,
                type TEXT NOT NULL,
                contact_email TEXT,
                contact_phone TEXT,
                address TEXT,
                is_active INTEGER NOT NULL DEFAULT 1,
                created_at TEXT DEFAULT CURRENT_TIMESTAMP,
                updated_at TEXT
            )"""
            )
        except sqlite3.OperationalError:
            pass
    if table_exists(cur, "contractors") and not table_exists(cur, "contractor_assignments"):
        try:
            cur.execute(
                """CREATE TABLE contractor_assignments (
                id TEXT PRIMARY KEY NOT NULL,
                company_id INTEGER NOT NULL REFERENCES companies(id),
                main_contractor_id TEXT NOT NULL REFERENCES contractors(id),
                sub_contractor_id TEXT NOT NULL REFERENCES contractors(id),
                site_id INTEGER REFERENCES sites(id),
                start_date TEXT,
                end_date TEXT,
                notes TEXT,
                created_at TEXT DEFAULT CURRENT_TIMESTAMP,
                UNIQUE(company_id, main_contractor_id, sub_contractor_id, site_id)
            )"""
            )
        except sqlite3.OperationalError:
            pass
    if table_exists(cur, "guards") and not column_exists(cur, "guards", "contractor_id"):
        try:
            cur.execute("ALTER TABLE guards ADD COLUMN contractor_id TEXT REFERENCES contractors(id)")
        except sqlite3.OperationalError:
            pass
    if table_exists(cur, "sites") and not column_exists(cur, "sites", "contractor_id"):
        try:
            cur.execute("ALTER TABLE sites ADD COLUMN contractor_id TEXT REFERENCES contractors(id)")
        except sqlite3.OperationalError:
            pass
    guard_profile_cols = [
        ("title", "TEXT"), ("first_name", "TEXT"), ("middle_name", "TEXT"), ("last_name", "TEXT"),
        ("gender", "TEXT"), ("ethnicity", "TEXT"), ("date_of_birth", "TEXT"),
        ("work_phone", "TEXT"), ("job_title", "TEXT"),
        ("employment_start_date", "TEXT"), ("probation_end_date", "TEXT"),
        ("address_line_1", "TEXT"), ("address_line_2", "TEXT"), ("address_line_3", "TEXT"),
        ("town_city", "TEXT"), ("county", "TEXT"), ("postcode", "TEXT"),
        ("emergency_first_name", "TEXT"), ("emergency_last_name", "TEXT"),
        ("emergency_mobile", "TEXT"), ("emergency_home_phone", "TEXT"), ("emergency_work_phone", "TEXT"),
        ("emergency_relationship", "TEXT"),
        ("emergency_address_line_1", "TEXT"), ("emergency_address_line_2", "TEXT"),
        ("emergency_address_line_3", "TEXT"), ("emergency_town_city", "TEXT"),
        ("emergency_county", "TEXT"), ("emergency_postcode", "TEXT"),
        ("bank_account_name", "TEXT"), ("bank_name", "TEXT"), ("bank_branch", "TEXT"),
        ("bank_account_number", "TEXT"), ("bank_sort_code", "TEXT"),
        ("tax_code", "TEXT"), ("ni_number", "TEXT"),
        ("passport_number", "TEXT"), ("passport_country", "TEXT"), ("passport_expiry_date", "TEXT"),
        ("driving_licence_country", "TEXT"), ("driving_licence_class", "TEXT"),
        ("driving_licence_expiry_date", "TEXT"),
        ("holiday_jurisdiction", "TEXT"), ("employee_type", "TEXT"), ("working_time_pattern", "TEXT"),
        ("company_full_time_week_hrs", "INTEGER"), ("company_full_time_week_mins", "INTEGER"),
        ("entitlement_unit", "TEXT"),
        ("contracted_week_hrs", "INTEGER"), ("contracted_week_mins", "INTEGER"),
        ("average_day_hrs", "INTEGER"), ("average_day_mins", "INTEGER"),
        ("annual_leave_equivalent_hrs", "INTEGER"), ("annual_leave_equivalent_mins", "INTEGER"),
        ("leave_year_start_day", "INTEGER"), ("leave_year_start_month", "INTEGER"),
        ("leave_entitlement_hrs", "INTEGER"), ("leave_entitlement_mins", "INTEGER"),
        ("leave_allowance_hrs", "INTEGER"), ("leave_allowance_mins", "INTEGER"),
        ("service_area", "TEXT"), ("nearby_areas", "TEXT"), ("has_car", "INTEGER DEFAULT 0"),
        ("available_days", "TEXT"), ("availability_timing", "TEXT"), ("pay_frequency", "TEXT DEFAULT 'weekly'"),
    ]
    if table_exists(cur, "guards"):
        for col, spec in guard_profile_cols:
            if not column_exists(cur, "guards", col):
                try:
                    cur.execute(f"ALTER TABLE guards ADD COLUMN {col} {spec}")
                except sqlite3.OperationalError:
                    pass
    if not table_exists(cur, "rota_plans"):
        try:
            cur.execute(
                """CREATE TABLE rota_plans (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                company_id INTEGER NOT NULL REFERENCES companies(id),
                name TEXT NOT NULL,
                start_date TEXT NOT NULL,
                end_date TEXT NOT NULL,
                day_count INTEGER NOT NULL,
                view_mode TEXT DEFAULT 'table',
                budget REAL DEFAULT 0,
                status TEXT DEFAULT 'draft',
                planner_data TEXT,
                published_at TEXT,
                created_at TEXT DEFAULT CURRENT_TIMESTAMP,
                updated_at TEXT
            )"""
            )
        except sqlite3.OperationalError:
            pass
    if table_exists(cur, "assignments") and not column_exists(cur, "assignments", "rota_plan_id"):
        try:
            cur.execute("ALTER TABLE assignments ADD COLUMN rota_plan_id INTEGER REFERENCES rota_plans(id)")
        except sqlite3.OperationalError:
            pass
    if table_exists(cur, "companies") and not column_exists(cur, "companies", "subscription_status"):
        try:
            cur.execute("ALTER TABLE companies ADD COLUMN subscription_status TEXT DEFAULT 'pending'")
            cur.execute("UPDATE companies SET subscription_status = 'active' WHERE subscription_status IS NULL OR subscription_status = 'pending'")
        except sqlite3.OperationalError:
            pass
    for col, spec in [
        ("subscription_start", "TEXT"),
        ("subscription_end", "TEXT"),
        ("billing_cycle", "TEXT DEFAULT 'monthly'"),
        ("max_users", "INTEGER"),
        ("enabled_modules_json", "TEXT"),
        ("twilio_account_sid", "TEXT"),
        ("twilio_auth_token", "TEXT"),
        ("twilio_phone_number", "TEXT"),
        ("sms_templates_json", "TEXT"),
        ("email_triggers_json", "TEXT"),
    ]:
        if table_exists(cur, "companies") and not column_exists(cur, "companies", col):
            try:
                cur.execute(f"ALTER TABLE companies ADD COLUMN {col} {spec}")
            except sqlite3.OperationalError:
                pass
    if table_exists(cur, "users") and not column_exists(cur, "users", "sidebar_modules_json"):
        try:
            cur.execute("ALTER TABLE users ADD COLUMN sidebar_modules_json TEXT")
        except sqlite3.OperationalError:
            pass
    if table_exists(cur, "users") and not column_exists(cur, "users", "client_id"):
        try:
            cur.execute("ALTER TABLE users ADD COLUMN client_id INTEGER REFERENCES clients(id)")
        except sqlite3.OperationalError:
            pass
    if table_exists(cur, "users") and not column_exists(cur, "users", "guard_id"):
        try:
            cur.execute("ALTER TABLE users ADD COLUMN guard_id INTEGER REFERENCES guards(id)")
        except sqlite3.OperationalError:
            pass
    # Pins a portal login to specific sites. Deliberately left empty for every existing
    # login, which portal_access reads as "all sites of my client" — the behaviour before
    # this table existed, so no live login changes scope on deploy.
    if table_exists(cur, "users") and not table_exists(cur, "user_sites"):
        try:
            cur.execute(
                """CREATE TABLE user_sites (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                user_id INTEGER NOT NULL REFERENCES users(id),
                site_id INTEGER NOT NULL REFERENCES sites(id),
                company_id INTEGER NOT NULL REFERENCES companies(id),
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                UNIQUE(user_id, site_id)
            )"""
            )
        except sqlite3.OperationalError:
            pass
    if table_exists(cur, "users") and not column_exists(cur, "users", "email_verified"):
        try:
            cur.execute("ALTER TABLE users ADD COLUMN email_verified INTEGER DEFAULT 0")
            cur.execute("UPDATE users SET email_verified = 1")
        except sqlite3.OperationalError:
            pass
    if table_exists(cur, "users") and not column_exists(cur, "users", "auth_provider"):
        try:
            cur.execute("ALTER TABLE users ADD COLUMN auth_provider TEXT DEFAULT 'local'")
            cur.execute("UPDATE users SET auth_provider = 'local' WHERE auth_provider IS NULL")
        except sqlite3.OperationalError:
            pass
    if table_exists(cur, "users") and not column_exists(cur, "users", "oauth_subject"):
        try:
            cur.execute("ALTER TABLE users ADD COLUMN oauth_subject TEXT")
        except sqlite3.OperationalError:
            pass
    for col, ddl in (
        ("failed_login_count", "INTEGER DEFAULT 0"),
        ("lockout_until", "TEXT"),
        ("post_lockout_watch", "INTEGER DEFAULT 0"),
        ("must_reset_password", "INTEGER DEFAULT 0"),
        ("theme_preference", "TEXT"),
        ("notification_sound_muted", "INTEGER DEFAULT 0"),
    ):
        if table_exists(cur, "users") and not column_exists(cur, "users", col):
            try:
                cur.execute(f"ALTER TABLE users ADD COLUMN {col} {ddl}")
            except sqlite3.OperationalError:
                pass
    if table_exists(cur, "password_reset_requests"):
        for col, ddl in (
            ("token_jti", "TEXT"),
            ("used_at", "TEXT"),
            ("expires_at", "TEXT"),
        ):
            if not column_exists(cur, "password_reset_requests", col):
                try:
                    cur.execute(f"ALTER TABLE password_reset_requests ADD COLUMN {col} {ddl}")
                except sqlite3.OperationalError:
                    pass
    if not table_exists(cur, "staff_requests"):
        try:
            cur.execute(
                """CREATE TABLE staff_requests (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                company_id INTEGER NOT NULL REFERENCES companies(id),
                client_id INTEGER NOT NULL REFERENCES clients(id),
                site_id INTEGER NOT NULL REFERENCES sites(id),
                requested_by_user_id INTEGER NOT NULL REFERENCES users(id),
                shift_date TEXT NOT NULL,
                shift_start TEXT NOT NULL,
                shift_end TEXT NOT NULL,
                break_minutes INTEGER DEFAULT 30,
                staff_count INTEGER DEFAULT 1,
                client_notes TEXT,
                status TEXT DEFAULT 'pending',
                reviewer_user_id INTEGER REFERENCES users(id),
                reviewer_comment TEXT,
                reviewed_at TEXT,
                rota_plan_id INTEGER REFERENCES rota_plans(id),
                created_at TEXT DEFAULT CURRENT_TIMESTAMP,
                updated_at TEXT
            )"""
            )
        except sqlite3.OperationalError:
            pass
    if table_exists(cur, "companies") and not table_exists(cur, "subscription_receipts"):
        try:
            cur.execute(
                """CREATE TABLE subscription_receipts (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                ref_id TEXT NOT NULL UNIQUE,
                company_id INTEGER NOT NULL REFERENCES companies(id),
                user_id INTEGER NOT NULL REFERENCES users(id),
                subscription_tier TEXT NOT NULL,
                amount REAL NOT NULL,
                period_days INTEGER DEFAULT 30,
                status TEXT DEFAULT 'pending',
                period_start TEXT,
                period_end TEXT,
                paid_at TEXT,
                created_at TEXT DEFAULT CURRENT_TIMESTAMP
            )"""
            )
        except sqlite3.OperationalError:
            pass
    if table_exists(cur, "companies") and not table_exists(cur, "expenses"):
        try:
            cur.execute(
                """CREATE TABLE expenses (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                company_id INTEGER NOT NULL REFERENCES companies(id),
                expense_date TEXT NOT NULL,
                category TEXT NOT NULL,
                vendor_name TEXT,
                reference_number TEXT,
                description TEXT,
                amount_ex_vat REAL NOT NULL DEFAULT 0,
                vat_amount REAL NOT NULL DEFAULT 0,
                total_amount REAL NOT NULL DEFAULT 0,
                vat_exempt INTEGER NOT NULL DEFAULT 0,
                payment_method TEXT,
                payment_status TEXT DEFAULT 'pending',
                document_path TEXT,
                document_mime TEXT,
                created_at TEXT DEFAULT CURRENT_TIMESTAMP,
                updated_at TEXT
            )"""
            )
        except sqlite3.OperationalError:
            pass
    if table_exists(cur, "companies") and not table_exists(cur, "subscription_invoices"):
        try:
            cur.execute(
                """CREATE TABLE subscription_invoices (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                invoice_number TEXT NOT NULL UNIQUE,
                company_id INTEGER NOT NULL REFERENCES companies(id),
                subscription_tier TEXT NOT NULL,
                billing_cycle TEXT DEFAULT 'monthly',
                period_start TEXT,
                period_end TEXT,
                due_date TEXT NOT NULL,
                amount_ex_vat REAL NOT NULL,
                vat_amount REAL NOT NULL,
                total_amount REAL NOT NULL,
                amount_paid REAL DEFAULT 0,
                status TEXT DEFAULT 'unpaid',
                email_sent INTEGER DEFAULT 0,
                sent_at TEXT,
                paid_at TEXT,
                created_at TEXT DEFAULT CURRENT_TIMESTAMP
            )"""
            )
        except sqlite3.OperationalError:
            pass
    if not table_exists(cur, "login_logs"):
        try:
            cur.execute(
                """CREATE TABLE login_logs (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                user_id INTEGER REFERENCES users(id),
                email TEXT,
                full_name TEXT,
                company_id INTEGER REFERENCES companies(id),
                login_at TEXT DEFAULT CURRENT_TIMESTAMP,
                ip_address TEXT,
                user_agent TEXT,
                status TEXT NOT NULL
            )"""
            )
        except sqlite3.OperationalError:
            pass
    if not table_exists(cur, "sms_logs"):
        try:
            cur.execute(
                """CREATE TABLE sms_logs (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                company_id INTEGER NOT NULL REFERENCES companies(id),
                recipient TEXT NOT NULL,
                body TEXT NOT NULL,
                template_key TEXT,
                status TEXT DEFAULT 'sent',
                error_message TEXT,
                twilio_sid TEXT,
                sent_at TEXT DEFAULT CURRENT_TIMESTAMP
            )"""
            )
        except sqlite3.OperationalError:
            pass
    if not table_exists(cur, "shift_overtime_logs"):
        try:
            cur.execute(
                """CREATE TABLE shift_overtime_logs (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                company_id INTEGER NOT NULL REFERENCES companies(id),
                assignment_id INTEGER REFERENCES assignments(id),
                guard_id INTEGER NOT NULL REFERENCES guards(id),
                site_id INTEGER REFERENCES sites(id),
                shift_date TEXT NOT NULL,
                shift_start TEXT,
                scheduled_end TEXT NOT NULL,
                new_end TEXT NOT NULL,
                reason TEXT NOT NULL,
                recorded_by INTEGER REFERENCES users(id),
                created_at TEXT DEFAULT CURRENT_TIMESTAMP
            )"""
            )
        except sqlite3.OperationalError:
            pass
    if not table_exists(cur, "shift_early_finish_logs"):
        try:
            cur.execute(
                """CREATE TABLE shift_early_finish_logs (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                company_id INTEGER NOT NULL REFERENCES companies(id),
                assignment_id INTEGER REFERENCES assignments(id),
                guard_id INTEGER NOT NULL REFERENCES guards(id),
                site_id INTEGER REFERENCES sites(id),
                shift_date TEXT NOT NULL,
                shift_start TEXT,
                scheduled_end TEXT NOT NULL,
                actual_end TEXT NOT NULL,
                reason TEXT NOT NULL,
                recorded_by INTEGER REFERENCES users(id),
                created_at TEXT DEFAULT CURRENT_TIMESTAMP
            )"""
            )
        except sqlite3.OperationalError:
            pass
    if not table_exists(cur, "shift_late_logs"):
        try:
            cur.execute(
                """CREATE TABLE shift_late_logs (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                company_id INTEGER NOT NULL REFERENCES companies(id),
                assignment_id INTEGER REFERENCES assignments(id),
                guard_id INTEGER NOT NULL REFERENCES guards(id),
                site_id INTEGER REFERENCES sites(id),
                shift_date TEXT NOT NULL,
                scheduled_start TEXT NOT NULL,
                actual_start TEXT NOT NULL,
                late_minutes INTEGER NOT NULL,
                note TEXT,
                recorded_by INTEGER REFERENCES users(id),
                created_at TEXT DEFAULT CURRENT_TIMESTAMP
            )"""
            )
        except sqlite3.OperationalError:
            pass
    if not table_exists(cur, "leads"):
        try:
            cur.execute(
                """CREATE TABLE leads (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                company_id INTEGER NOT NULL REFERENCES companies(id),
                title TEXT NOT NULL,
                organization TEXT,
                contact_name TEXT,
                designation TEXT,
                email TEXT,
                email_secondary TEXT,
                phone TEXT,
                phone_secondary TEXT,
                address TEXT,
                city TEXT,
                postcode TEXT,
                comments TEXT,
                source TEXT,
                status TEXT NOT NULL DEFAULT 'new',
                priority TEXT DEFAULT 'moderate',
                estimated_value REAL DEFAULT 0,
                assigned_user_id INTEGER REFERENCES users(id),
                created_by INTEGER REFERENCES users(id),
                converted INTEGER DEFAULT 0,
                converted_at TEXT,
                converted_to_type TEXT,
                converted_to_id INTEGER,
                next_follow_up_at TEXT,
                meeting_at TEXT,
                created_at TEXT DEFAULT CURRENT_TIMESTAMP,
                updated_at TEXT DEFAULT CURRENT_TIMESTAMP
            )"""
            )
        except sqlite3.OperationalError:
            pass
    for t in [
        ("lead_custom_statuses", """CREATE TABLE lead_custom_statuses (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            company_id INTEGER NOT NULL REFERENCES companies(id),
            name TEXT NOT NULL,
            sort_order INTEGER DEFAULT 0,
            created_at TEXT DEFAULT CURRENT_TIMESTAMP,
            UNIQUE(company_id, name)
        )"""),
        ("lead_status_history", """CREATE TABLE lead_status_history (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            lead_id INTEGER NOT NULL REFERENCES leads(id),
            from_status TEXT,
            to_status TEXT NOT NULL,
            user_id INTEGER REFERENCES users(id),
            note TEXT,
            created_at TEXT DEFAULT CURRENT_TIMESTAMP
        )"""),
        ("lead_notes", """CREATE TABLE lead_notes (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            lead_id INTEGER NOT NULL REFERENCES leads(id),
            user_id INTEGER REFERENCES users(id),
            body TEXT NOT NULL,
            created_at TEXT DEFAULT CURRENT_TIMESTAMP
        )"""),
        ("lead_follow_ups", """CREATE TABLE lead_follow_ups (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            lead_id INTEGER NOT NULL REFERENCES leads(id),
            company_id INTEGER NOT NULL REFERENCES companies(id),
            activity_type TEXT NOT NULL,
            title TEXT,
            due_at TEXT NOT NULL,
            completed_at TEXT,
            assigned_user_id INTEGER REFERENCES users(id),
            notes TEXT,
            created_by INTEGER REFERENCES users(id),
            created_at TEXT DEFAULT CURRENT_TIMESTAMP
        )"""),
        ("lead_communications", """CREATE TABLE lead_communications (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            lead_id INTEGER NOT NULL REFERENCES leads(id),
            company_id INTEGER NOT NULL REFERENCES companies(id),
            channel TEXT NOT NULL,
            subject TEXT,
            body TEXT,
            attachment_path TEXT,
            user_id INTEGER REFERENCES users(id),
            created_at TEXT DEFAULT CURRENT_TIMESTAMP
        )"""),
        ("lead_conversions", """CREATE TABLE lead_conversions (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            lead_id INTEGER NOT NULL REFERENCES leads(id),
            company_id INTEGER NOT NULL REFERENCES companies(id),
            target_type TEXT NOT NULL,
            target_id INTEGER NOT NULL,
            user_id INTEGER REFERENCES users(id),
            note TEXT,
            created_at TEXT DEFAULT CURRENT_TIMESTAMP
        )"""),
        ("lead_documents", """CREATE TABLE lead_documents (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            lead_id INTEGER NOT NULL REFERENCES leads(id),
            company_id INTEGER NOT NULL REFERENCES companies(id),
            file_name TEXT NOT NULL,
            file_path TEXT NOT NULL,
            uploaded_by INTEGER REFERENCES users(id),
            created_at TEXT DEFAULT CURRENT_TIMESTAMP
        )"""),
        ("lead_quotations", """CREATE TABLE lead_quotations (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            lead_id INTEGER NOT NULL REFERENCES leads(id),
            company_id INTEGER NOT NULL REFERENCES companies(id),
            title TEXT NOT NULL,
            amount REAL DEFAULT 0,
            status TEXT DEFAULT 'draft',
            notes TEXT,
            created_by INTEGER REFERENCES users(id),
            created_at TEXT DEFAULT CURRENT_TIMESTAMP
        )"""),
        ("lead_filter_presets", """CREATE TABLE lead_filter_presets (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            company_id INTEGER NOT NULL REFERENCES companies(id),
            user_id INTEGER NOT NULL REFERENCES users(id),
            name TEXT NOT NULL,
            filters_json TEXT NOT NULL,
            created_at TEXT DEFAULT CURRENT_TIMESTAMP
        )"""),
        ("app_notifications", """CREATE TABLE app_notifications (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            company_id INTEGER NOT NULL REFERENCES companies(id),
            user_id INTEGER NOT NULL REFERENCES users(id),
            kind TEXT NOT NULL,
            title TEXT NOT NULL,
            body TEXT,
            entity_type TEXT,
            entity_id INTEGER,
            read_at TEXT,
            created_at TEXT DEFAULT CURRENT_TIMESTAMP
        )"""),
        ("push_subscriptions", """CREATE TABLE push_subscriptions (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            user_id INTEGER NOT NULL REFERENCES users(id),
            company_id INTEGER NOT NULL REFERENCES companies(id),
            endpoint TEXT NOT NULL,
            p256dh TEXT NOT NULL,
            auth TEXT NOT NULL,
            created_at TEXT DEFAULT CURRENT_TIMESTAMP
        )"""),
        ("sales_opportunities", """CREATE TABLE sales_opportunities (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            company_id INTEGER NOT NULL REFERENCES companies(id),
            lead_id INTEGER REFERENCES leads(id),
            client_id INTEGER REFERENCES clients(id),
            title TEXT NOT NULL,
            value REAL DEFAULT 0,
            status TEXT DEFAULT 'open',
            notes TEXT,
            created_by INTEGER REFERENCES users(id),
            created_at TEXT DEFAULT CURRENT_TIMESTAMP
        )"""),
        ("sales_projects", """CREATE TABLE sales_projects (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            company_id INTEGER NOT NULL REFERENCES companies(id),
            lead_id INTEGER REFERENCES leads(id),
            client_id INTEGER REFERENCES clients(id),
            title TEXT NOT NULL,
            value REAL DEFAULT 0,
            status TEXT DEFAULT 'planned',
            start_date TEXT,
            end_date TEXT,
            created_by INTEGER REFERENCES users(id),
            created_at TEXT DEFAULT CURRENT_TIMESTAMP
        )"""),
        ("sales_contracts", """CREATE TABLE sales_contracts (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            company_id INTEGER NOT NULL REFERENCES companies(id),
            lead_id INTEGER REFERENCES leads(id),
            client_id INTEGER REFERENCES clients(id),
            title TEXT NOT NULL,
            value REAL DEFAULT 0,
            status TEXT DEFAULT 'draft',
            start_date TEXT,
            end_date TEXT,
            created_by INTEGER REFERENCES users(id),
            created_at TEXT DEFAULT CURRENT_TIMESTAMP
        )"""),
    ]:
        if not table_exists(cur, t[0]):
            try:
                cur.execute(t[1])
            except sqlite3.OperationalError:
                pass
    for table, col, spec in [
        ("sites", "postcode", "TEXT"),
        ("sites", "contact_email", "TEXT"),
        ("sites", "contract_start_date", "TEXT"),
        ("sites", "contract_end_date", "TEXT"),
        ("sites", "staff_hourly_rate", "REAL"),
        ("sites", "site_type", "INTEGER NOT NULL DEFAULT 1"),
        ("sites", "reference", "TEXT"),
        ("clients", "postcode", "TEXT"),
        ("contractors", "postcode", "TEXT"),
        ("main_contractors", "postcode", "TEXT"),
        ("sub_contractors", "postcode", "TEXT"),
        ("companies", "postcode", "TEXT"),
        ("companies", "registration_number", "TEXT"),
        ("companies", "vat_number", "TEXT"),
        ("companies", "email_templates_json", "TEXT"),
        ("companies", "smtp_server", "TEXT"),
        ("companies", "smtp_port", "INTEGER DEFAULT 587"),
        ("companies", "smtp_username", "TEXT"),
        ("companies", "smtp_password", "TEXT"),
        ("expenses", "vat_exempt", "INTEGER NOT NULL DEFAULT 0"),
        ("email_logs", "template_key", "TEXT"),
        ("guard_documents", "file_name", "TEXT"),
        ("leads", "organization", "TEXT"),
        ("leads", "designation", "TEXT"),
        ("leads", "email_secondary", "TEXT"),
        ("leads", "phone_secondary", "TEXT"),
        ("leads", "postcode", "TEXT"),
        ("leads", "comments", "TEXT"),
        ("leads", "meeting_at", "TEXT"),
        ("companies", "stripe_subscription_id", "TEXT"),
        ("companies", "stripe_connect_account_id", "TEXT"),
        ("subscription_receipts", "stripe_checkout_session_id", "TEXT"),
        ("subscription_receipts", "stripe_subscription_id", "TEXT"),
        ("companies", "website", "TEXT"),
        ("companies", "smtp_from", "TEXT"),
        ("companies", "smtp_from_name", "TEXT"),
        ("attendance", "note", "TEXT"),
        ("attendance", "updated_by_user_id", "INTEGER"),
        ("attendance", "paid_hours", "REAL"),
        ("attendance", "client_hours", "REAL"),
        ("guards", "photo_path", "TEXT"),
        ("subscription_receipts", "billing_cycle", "TEXT DEFAULT 'monthly'"),
    ]:
        if table_exists(cur, table) and not column_exists(cur, table, col):
            try:
                cur.execute(f"ALTER TABLE {table} ADD COLUMN {col} {spec}")
            except sqlite3.OperationalError:
                pass
    for ddl in [
        """CREATE TABLE IF NOT EXISTS platform_settings (
            key TEXT PRIMARY KEY,
            value TEXT,
            updated_at TEXT DEFAULT CURRENT_TIMESTAMP
        )""",
        """CREATE TABLE IF NOT EXISTS stripe_plan_prices (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            tier TEXT NOT NULL,
            billing_cycle TEXT NOT NULL,
            stripe_product_id TEXT,
            stripe_price_id TEXT UNIQUE,
            unit_amount INTEGER,
            currency TEXT DEFAULT 'gbp',
            created_at TEXT DEFAULT CURRENT_TIMESTAMP,
            UNIQUE(tier, billing_cycle)
        )""",
        """CREATE TABLE IF NOT EXISTS company_subscriptions (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            company_id INTEGER NOT NULL REFERENCES companies(id),
            user_id INTEGER NOT NULL REFERENCES users(id),
            stripe_customer_id TEXT,
            stripe_subscription_id TEXT UNIQUE,
            stripe_price_id TEXT,
            plan_tier TEXT NOT NULL,
            billing_cycle TEXT DEFAULT 'monthly',
            status TEXT DEFAULT 'active',
            current_period_start TEXT,
            current_period_end TEXT,
            cancel_at_period_end INTEGER DEFAULT 0,
            canceled_at TEXT,
            created_at TEXT DEFAULT CURRENT_TIMESTAMP
        )""",
        """CREATE TABLE IF NOT EXISTS billing_receipts (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            company_id INTEGER NOT NULL REFERENCES companies(id),
            user_id INTEGER NOT NULL REFERENCES users(id),
            subscription_id INTEGER REFERENCES company_subscriptions(id),
            stripe_invoice_id TEXT UNIQUE,
            receipt_number TEXT UNIQUE,
            amount REAL NOT NULL,
            amount_refunded REAL DEFAULT 0,
            currency TEXT DEFAULT 'gbp',
            plan_name TEXT,
            billing_cycle TEXT,
            payment_method_last4 TEXT,
            invoice_url TEXT,
            next_renewal_date TEXT,
            paid_at TEXT,
            created_at TEXT DEFAULT CURRENT_TIMESTAMP
        )""",
    ]:
        try:
            cur.execute(ddl)
        except sqlite3.OperationalError:
            pass
    if not table_exists(cur, "email_logs"):
        try:
            cur.execute(
                """CREATE TABLE email_logs (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                company_id INTEGER NOT NULL REFERENCES companies(id),
                recipient TEXT NOT NULL,
                subject TEXT,
                status TEXT DEFAULT 'sent',
                sent_at TEXT DEFAULT CURRENT_TIMESTAMP
            )"""
            )
        except sqlite3.OperationalError:
            pass
    if not table_exists(cur, "api_usage_logs"):
        try:
            cur.execute(
                """CREATE TABLE api_usage_logs (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                company_id INTEGER NOT NULL REFERENCES companies(id),
                path TEXT,
                method TEXT DEFAULT 'GET',
                logged_at TEXT DEFAULT CURRENT_TIMESTAMP
            )"""
            )
        except sqlite3.OperationalError:
            pass
    for table, col, typedef in [
        ("sites", "latitude", "REAL"),
        ("sites", "longitude", "REAL"),
    ]:
        if table_exists(cur, table) and not column_exists(cur, table, col):
            try:
                cur.execute(f"ALTER TABLE {table} ADD COLUMN {col} {typedef}")
            except sqlite3.OperationalError:
                pass
    # Tables for patrol + incidents
    if not table_exists(cur, "patrol_routes"):
        try:
            cur.execute(
                """CREATE TABLE patrol_routes (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                company_id INTEGER NOT NULL REFERENCES companies(id),
                site_id INTEGER NOT NULL REFERENCES sites(id),
                name TEXT NOT NULL,
                frequency_minutes INTEGER NOT NULL DEFAULT 60,
                start_time TEXT NOT NULL DEFAULT '22:00',
                end_time TEXT NOT NULL DEFAULT '06:00',
                status TEXT DEFAULT 'active',
                created_at TEXT DEFAULT CURRENT_TIMESTAMP,
                updated_at TEXT
            )"""
            )
        except sqlite3.OperationalError:
            pass
    if not table_exists(cur, "patrol_checkpoints"):
        try:
            cur.execute(
                """CREATE TABLE patrol_checkpoints (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                company_id INTEGER NOT NULL REFERENCES companies(id),
                site_id INTEGER NOT NULL REFERENCES sites(id),
                route_id INTEGER NOT NULL REFERENCES patrol_routes(id),
                code TEXT NOT NULL,
                name TEXT NOT NULL,
                floor TEXT,
                description TEXT,
                qr_token TEXT NOT NULL UNIQUE,
                latitude REAL NOT NULL,
                longitude REAL NOT NULL,
                radius_m REAL DEFAULT 20,
                sort_order INTEGER DEFAULT 0,
                status TEXT DEFAULT 'active',
                created_at TEXT DEFAULT CURRENT_TIMESTAMP,
                updated_at TEXT
            )"""
            )
        except sqlite3.OperationalError:
            pass
    if not table_exists(cur, "patrol_sessions"):
        try:
            cur.execute(
                """CREATE TABLE patrol_sessions (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                company_id INTEGER NOT NULL REFERENCES companies(id),
                guard_id INTEGER NOT NULL REFERENCES guards(id),
                route_id INTEGER NOT NULL REFERENCES patrol_routes(id),
                assignment_id INTEGER REFERENCES assignments(id),
                started_at TEXT DEFAULT CURRENT_TIMESTAMP,
                ended_at TEXT,
                status TEXT DEFAULT 'active',
                created_at TEXT DEFAULT CURRENT_TIMESTAMP
            )"""
            )
        except sqlite3.OperationalError:
            pass
    if not table_exists(cur, "patrol_logs"):
        try:
            cur.execute(
                """CREATE TABLE patrol_logs (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                company_id INTEGER NOT NULL REFERENCES companies(id),
                guard_id INTEGER NOT NULL REFERENCES guards(id),
                checkpoint_id INTEGER NOT NULL REFERENCES patrol_checkpoints(id),
                route_id INTEGER NOT NULL REFERENCES patrol_routes(id),
                session_id INTEGER REFERENCES patrol_sessions(id),
                assignment_id INTEGER REFERENCES assignments(id),
                scan_time TEXT DEFAULT CURRENT_TIMESTAMP,
                latitude REAL,
                longitude REAL,
                accuracy REAL,
                device_id TEXT,
                photo_path TEXT,
                distance_m REAL,
                status TEXT DEFAULT 'completed',
                notes TEXT,
                created_at TEXT DEFAULT CURRENT_TIMESTAMP
            )"""
            )
        except sqlite3.OperationalError:
            pass
    if not table_exists(cur, "patrol_alerts"):
        try:
            cur.execute(
                """CREATE TABLE patrol_alerts (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                company_id INTEGER NOT NULL REFERENCES companies(id),
                route_id INTEGER NOT NULL REFERENCES patrol_routes(id),
                checkpoint_id INTEGER REFERENCES patrol_checkpoints(id),
                session_id INTEGER REFERENCES patrol_sessions(id),
                guard_id INTEGER REFERENCES guards(id),
                alert_type TEXT DEFAULT 'missed_checkpoint',
                message TEXT,
                window_start TEXT,
                window_end TEXT,
                notified_at TEXT,
                created_at TEXT DEFAULT CURRENT_TIMESTAMP
            )"""
            )
        except sqlite3.OperationalError:
            pass
    # Hourly patrol scheduling: reminder/grace on routes + occurrence slots
    for col, spec in (
        ("reminder_minutes", "INTEGER NOT NULL DEFAULT 10"),
        ("grace_minutes", "INTEGER NOT NULL DEFAULT 15"),
    ):
        try:
            cur.execute(f"ALTER TABLE patrol_routes ADD COLUMN {col} {spec}")
        except sqlite3.OperationalError:
            pass
    if not table_exists(cur, "patrol_occurrences"):
        try:
            cur.execute(
                """CREATE TABLE patrol_occurrences (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                company_id INTEGER NOT NULL REFERENCES companies(id),
                site_id INTEGER NOT NULL REFERENCES sites(id),
                route_id INTEGER NOT NULL REFERENCES patrol_routes(id),
                checkpoint_id INTEGER NOT NULL REFERENCES patrol_checkpoints(id),
                guard_id INTEGER NOT NULL REFERENCES guards(id),
                session_id INTEGER REFERENCES patrol_sessions(id),
                assignment_id INTEGER REFERENCES assignments(id),
                scheduled_at TEXT NOT NULL,
                status TEXT NOT NULL DEFAULT 'scheduled',
                reminder_sent_at TEXT,
                completed_at TEXT,
                late_minutes REAL,
                log_id INTEGER REFERENCES patrol_logs(id),
                created_at TEXT DEFAULT CURRENT_TIMESTAMP,
                updated_at TEXT
            )"""
            )
        except sqlite3.OperationalError:
            pass
    try:
        cur.execute("ALTER TABLE patrol_logs ADD COLUMN occurrence_id INTEGER REFERENCES patrol_occurrences(id)")
    except sqlite3.OperationalError:
        pass
    try:
        cur.execute("ALTER TABLE patrol_alerts ADD COLUMN occurrence_id INTEGER REFERENCES patrol_occurrences(id)")
    except sqlite3.OperationalError:
        pass
    if not table_exists(cur, "incidents"):
        try:
            cur.execute(
                """CREATE TABLE incidents (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                company_id INTEGER NOT NULL REFERENCES companies(id),
                client_id INTEGER REFERENCES clients(id),
                site_id INTEGER REFERENCES sites(id),
                reported_by_user_id INTEGER NOT NULL REFERENCES users(id),
                guard_id INTEGER REFERENCES guards(id),
                assignment_id INTEGER REFERENCES assignments(id),
                notes TEXT NOT NULL,
                latitude REAL,
                longitude REAL,
                accuracy REAL,
                occurred_at TEXT NOT NULL,
                status TEXT DEFAULT 'open',
                created_at TEXT DEFAULT CURRENT_TIMESTAMP,
                updated_at TEXT
            )"""
            )
        except sqlite3.OperationalError:
            pass
    if not table_exists(cur, "incident_attachments"):
        try:
            cur.execute(
                """CREATE TABLE incident_attachments (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                incident_id INTEGER NOT NULL REFERENCES incidents(id),
                file_path TEXT NOT NULL,
                mime_type TEXT,
                created_at TEXT DEFAULT CURRENT_TIMESTAMP
            )"""
            )
        except sqlite3.OperationalError:
            pass
    if not table_exists(cur, "accident_attachments"):
        try:
            cur.execute(
                """CREATE TABLE accident_attachments (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                accident_report_id INTEGER NOT NULL REFERENCES accident_reports(id),
                file_path TEXT NOT NULL,
                mime_type TEXT,
                created_at TEXT DEFAULT CURRENT_TIMESTAMP
            )"""
            )
        except sqlite3.OperationalError:
            pass
    for col, typ in (
        ("latitude", "REAL"),
        ("longitude", "REAL"),
        ("accuracy", "REAL"),
    ):
        try:
            cur.execute(f"ALTER TABLE accident_reports ADD COLUMN {col} {typ}")
        except sqlite3.OperationalError:
            pass
    if not table_exists(cur, "app_modules"):
        try:
            cur.execute(
                """CREATE TABLE app_modules (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                key TEXT NOT NULL UNIQUE,
                name TEXT NOT NULL,
                icon TEXT NOT NULL DEFAULT 'LayoutDashboard',
                sidebar_path TEXT NOT NULL,
                sidebar_order INTEGER DEFAULT 0,
                section_key TEXT DEFAULT 'sectionOperations',
                is_active INTEGER DEFAULT 1,
                created_at TEXT DEFAULT CURRENT_TIMESTAMP
            )"""
            )
        except sqlite3.OperationalError:
            pass
    if not table_exists(cur, "role_module_permissions"):
        try:
            cur.execute(
                """CREATE TABLE role_module_permissions (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                role_id INTEGER NOT NULL REFERENCES roles(id),
                module_id INTEGER NOT NULL REFERENCES app_modules(id),
                can_view INTEGER DEFAULT 0,
                can_create INTEGER DEFAULT 0,
                can_edit INTEGER DEFAULT 0,
                can_delete INTEGER DEFAULT 0,
                UNIQUE(role_id, module_id)
            )"""
            )
        except sqlite3.OperationalError:
            pass
    if not table_exists(cur, "role_module_actions"):
        try:
            cur.execute(
                """CREATE TABLE role_module_actions (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                role_id INTEGER NOT NULL REFERENCES roles(id),
                module_id INTEGER NOT NULL REFERENCES app_modules(id),
                action_key TEXT NOT NULL,
                allowed INTEGER DEFAULT 0,
                UNIQUE(role_id, module_id, action_key)
            )"""
            )
            cur.execute(
                "CREATE INDEX IF NOT EXISTS ix_role_module_actions_role_id "
                "ON role_module_actions(role_id)"
            )
        except sqlite3.OperationalError:
            pass
    # --- Indexes -------------------------------------------------------------------
    # Only primary keys were indexed, so every lookup by company_id, guard_id, site_id
    # or date was a full table scan. Harmless at today's row counts, quadratic as the
    # tenant grows — api_usage_logs already has 133k rows and scanned in ~76ms.
    # All are covering the filters the services actually issue; see the query in
    # each referenced service for the column order.
    for statement in (
        # Written on every authenticated request, read by usage reports filtered on
        # company + date range.
        "CREATE INDEX IF NOT EXISTS ix_api_usage_company_logged ON api_usage_logs(company_id, logged_at)",
        # Rota / assignment lookups: by plan on publish, by guard or site on the grid.
        "CREATE INDEX IF NOT EXISTS ix_assignments_rota_plan ON assignments(rota_plan_id)",
        "CREATE INDEX IF NOT EXISTS ix_assignments_rota_plan_date ON assignments(rota_plan_id, date)",
        "CREATE INDEX IF NOT EXISTS ix_assignments_guard_date ON assignments(guard_id, date)",
        "CREATE INDEX IF NOT EXISTS ix_assignments_site_date ON assignments(site_id, date)",
        "CREATE INDEX IF NOT EXISTS ix_assignments_date ON assignments(date)",
        "CREATE INDEX IF NOT EXISTS ix_guard_rates_guard ON guard_rates(guard_id)",
        "CREATE INDEX IF NOT EXISTS ix_attendance_assignment ON attendance(assignment_id)",
        "CREATE INDEX IF NOT EXISTS ix_attendance_guard ON attendance(guard_id)",
        "CREATE UNIQUE INDEX IF NOT EXISTS uq_attendance_assignment_guard ON attendance(assignment_id, guard_id)",
        # Shift adjustment logs, joined per shift on the rota grid and in reports.
        "CREATE INDEX IF NOT EXISTS ix_overtime_company_date ON shift_overtime_logs(company_id, shift_date)",
        "CREATE INDEX IF NOT EXISTS ix_overtime_assignment ON shift_overtime_logs(assignment_id)",
        "CREATE INDEX IF NOT EXISTS ix_early_finish_company_date ON shift_early_finish_logs(company_id, shift_date)",
        "CREATE INDEX IF NOT EXISTS ix_early_finish_assignment ON shift_early_finish_logs(assignment_id)",
        "CREATE INDEX IF NOT EXISTS ix_late_company_date ON shift_late_logs(company_id, shift_date)",
        "CREATE INDEX IF NOT EXISTS ix_late_assignment ON shift_late_logs(assignment_id)",
        # Tenant-scoped list endpoints.
        "CREATE INDEX IF NOT EXISTS ix_guards_company ON guards(company_id)",
        "CREATE INDEX IF NOT EXISTS ix_sites_company ON sites(company_id)",
        "CREATE INDEX IF NOT EXISTS ix_rota_plans_company ON rota_plans(company_id)",
        "CREATE INDEX IF NOT EXISTS ix_invoices_company ON invoices(company_id)",
        "CREATE INDEX IF NOT EXISTS ix_invoice_lines_invoice ON invoice_lines(invoice_id)",
        "CREATE INDEX IF NOT EXISTS ix_payments_company ON payments(company_id)",
        "CREATE INDEX IF NOT EXISTS ix_payments_invoice ON payments(invoice_id)",
        "CREATE INDEX IF NOT EXISTS ix_expenses_company ON expenses(company_id)",
        "CREATE INDEX IF NOT EXISTS ix_leads_company ON leads(company_id)",
        "CREATE INDEX IF NOT EXISTS ix_incidents_company_created ON incidents(company_id, created_at)",
        "CREATE INDEX IF NOT EXISTS ix_patrol_logs_company_created ON patrol_logs(company_id, created_at)",
        "CREATE INDEX IF NOT EXISTS ix_patrol_occ_company_sched ON patrol_occurrences(company_id, scheduled_at)",
        "CREATE INDEX IF NOT EXISTS ix_patrol_occ_status ON patrol_occurrences(status)",
        "CREATE INDEX IF NOT EXISTS ix_patrol_occ_cp_guard_sched ON patrol_occurrences(checkpoint_id, guard_id, scheduled_at)",
        "CREATE UNIQUE INDEX IF NOT EXISTS uq_patrol_occ_cp_guard_sched ON patrol_occurrences(checkpoint_id, guard_id, scheduled_at)",
        "CREATE INDEX IF NOT EXISTS ix_guard_documents_guard ON guard_documents(guard_id)",
        "CREATE INDEX IF NOT EXISTS ix_login_logs_company ON login_logs(company_id)",
        # Shift history is always read as "this company, this date window", then narrowed.
        "CREATE INDEX IF NOT EXISTS ix_shift_audit_company_created ON shift_audit_logs(company_id, created_at)",
        "CREATE INDEX IF NOT EXISTS ix_shift_audit_guard ON shift_audit_logs(guard_id)",
        "CREATE INDEX IF NOT EXISTS ix_shift_audit_site ON shift_audit_logs(site_id)",
        "CREATE INDEX IF NOT EXISTS ix_shift_audit_plan ON shift_audit_logs(rota_plan_id)",
        # Lone worker: the sweep scans active sessions and open incidents every minute,
        # and the audit report reads "this company, this date window".
        "CREATE INDEX IF NOT EXISTS ix_lw_sessions_status ON lone_worker_sessions(status)",
        "CREATE INDEX IF NOT EXISTS ix_lw_sessions_company_started ON lone_worker_sessions(company_id, started_at)",
        "CREATE INDEX IF NOT EXISTS ix_lw_checks_session_status ON lone_worker_checks(session_id, status)",
        "CREATE INDEX IF NOT EXISTS ix_lw_checks_due ON lone_worker_checks(due_at)",
        "CREATE INDEX IF NOT EXISTS ix_lw_incidents_status ON lone_worker_incidents(status)",
        "CREATE INDEX IF NOT EXISTS ix_lw_incidents_company_opened ON lone_worker_incidents(company_id, opened_at)",
        "CREATE INDEX IF NOT EXISTS ix_lw_events_company_created ON lone_worker_events(company_id, created_at)",
        "CREATE INDEX IF NOT EXISTS ix_lw_events_session ON lone_worker_events(session_id)",
        "CREATE INDEX IF NOT EXISTS ix_lw_events_incident ON lone_worker_events(incident_id)",
        "CREATE INDEX IF NOT EXISTS ix_email_logs_company ON email_logs(company_id)",
        "CREATE INDEX IF NOT EXISTS ix_sms_logs_company ON sms_logs(company_id)",
        # Permission resolution runs on every guarded request.
        "CREATE INDEX IF NOT EXISTS ix_role_module_perms_role ON role_module_permissions(role_id)",
        "CREATE INDEX IF NOT EXISTS ix_users_company ON users(company_id)",
        "CREATE INDEX IF NOT EXISTS ix_users_role ON users(role_id)",
        # Portal site pins are resolved on every scoped portal query.
        "CREATE INDEX IF NOT EXISTS ix_user_sites_user ON user_sites(user_id)",
        "CREATE INDEX IF NOT EXISTS ix_user_sites_site ON user_sites(site_id)",
        "CREATE INDEX IF NOT EXISTS ix_user_sites_company ON user_sites(company_id)",
    ):
        try:
            cur.execute(statement)
        except (sqlite3.OperationalError, sqlite3.IntegrityError):
            pass

    # --- Incident categories + emergency services called ------------------------------
    # Added with the Incident Reports Summary. Existing rows default to "other" so the
    # matrix still totals correctly against the raw incident count.
    if table_exists(cur, "incidents"):
        for col, ddl in (
            ("category", "TEXT DEFAULT 'other'"),
            ("police_called", "BOOLEAN DEFAULT 0"),
            ("ambulance_called", "BOOLEAN DEFAULT 0"),
            ("fire_brigade_called", "BOOLEAN DEFAULT 0"),
        ):
            if not column_exists(cur, "incidents", col):
                cur.execute(f"ALTER TABLE incidents ADD COLUMN {col} {ddl}")
        cur.execute("UPDATE incidents SET category = 'other' WHERE category IS NULL OR category = ''")
        try:
            cur.execute("CREATE INDEX IF NOT EXISTS ix_incidents_category ON incidents(category)")
        except sqlite3.OperationalError:
            pass

    # --- Accident report log (digital X-FORM-077) -------------------------------------
    if not table_exists(cur, "accident_reports"):
        cur.execute(
            """CREATE TABLE accident_reports (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            company_id INTEGER NOT NULL REFERENCES companies(id),
            site_id INTEGER REFERENCES sites(id),
            client_id INTEGER REFERENCES clients(id),
            guard_id INTEGER REFERENCES guards(id),
            created_by_user_id INTEGER NOT NULL REFERENCES users(id),
            reference TEXT,
            report_date DATE NOT NULL,
            supervisor_name TEXT NOT NULL,
            sia_number TEXT,
            accident_type TEXT,
            accident_time TEXT,
            accident_location TEXT,
            persons_involved TEXT,
            police_informed BOOLEAN DEFAULT 0,
            police_time_informed TEXT,
            police_time_attended TEXT,
            police_time_left TEXT,
            fire_informed BOOLEAN DEFAULT 0,
            fire_time_informed TEXT,
            fire_time_attended TEXT,
            fire_time_left TEXT,
            ambulance_informed BOOLEAN DEFAULT 0,
            ambulance_time_informed TEXT,
            ambulance_time_attended TEXT,
            ambulance_time_left TEXT,
            comments TEXT,
            status TEXT DEFAULT 'open',
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        )"""
        )
        for statement in (
            "CREATE INDEX IF NOT EXISTS ix_accident_reports_company ON accident_reports(company_id)",
            "CREATE INDEX IF NOT EXISTS ix_accident_reports_site ON accident_reports(site_id)",
            "CREATE INDEX IF NOT EXISTS ix_accident_reports_ref ON accident_reports(reference)",
        ):
            cur.execute(statement)

    # --- Tasks (staff to-do list) -----------------------------------------------------
    if not table_exists(cur, "tasks"):
        cur.execute(
            """CREATE TABLE tasks (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            company_id INTEGER NOT NULL REFERENCES companies(id),
            guard_id INTEGER REFERENCES guards(id),
            site_id INTEGER REFERENCES sites(id),
            created_by_user_id INTEGER NOT NULL REFERENCES users(id),
            completed_by_user_id INTEGER REFERENCES users(id),
            title TEXT NOT NULL,
            description TEXT,
            priority TEXT DEFAULT 'normal',
            status TEXT DEFAULT 'todo',
            due_date DATE,
            completed_at TIMESTAMP,
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        )"""
        )
        for statement in (
            "CREATE INDEX IF NOT EXISTS ix_tasks_company ON tasks(company_id)",
            "CREATE INDEX IF NOT EXISTS ix_tasks_guard ON tasks(guard_id)",
            "CREATE INDEX IF NOT EXISTS ix_tasks_status ON tasks(status)",
            "CREATE INDEX IF NOT EXISTS ix_tasks_due ON tasks(due_date)",
        ):
            cur.execute(statement)

    # --- Daily occurrences sheet ------------------------------------------------------
    if not table_exists(cur, "occurrence_sheets"):
        cur.execute(
            """CREATE TABLE occurrence_sheets (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            company_id INTEGER NOT NULL REFERENCES companies(id),
            site_id INTEGER REFERENCES sites(id),
            client_id INTEGER REFERENCES clients(id),
            guard_id INTEGER REFERENCES guards(id),
            created_by_user_id INTEGER NOT NULL REFERENCES users(id),
            reference TEXT,
            sheet_date DATE NOT NULL,
            officer_names TEXT,
            shift_start TEXT,
            shift_end TEXT,
            signature_name TEXT,
            status TEXT DEFAULT 'open',
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        )"""
        )
        for statement in (
            "CREATE INDEX IF NOT EXISTS ix_occ_sheets_company ON occurrence_sheets(company_id)",
            "CREATE INDEX IF NOT EXISTS ix_occ_sheets_site ON occurrence_sheets(site_id)",
            "CREATE INDEX IF NOT EXISTS ix_occ_sheets_date ON occurrence_sheets(sheet_date)",
        ):
            cur.execute(statement)
    if not table_exists(cur, "occurrence_entries"):
        cur.execute(
            """CREATE TABLE occurrence_entries (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            sheet_id INTEGER NOT NULL REFERENCES occurrence_sheets(id),
            serial_no INTEGER NOT NULL DEFAULT 1,
            start_time TEXT,
            finish_time TEXT,
            occurrence TEXT,
            action_taken TEXT
        )"""
        )
        cur.execute("CREATE INDEX IF NOT EXISTS ix_occ_entries_sheet ON occurrence_entries(sheet_id)")

    # Invoice lines say which day they bill and what they are for. Without these an
    # allowance line reads as a shift with no guard, no hours and no rate — which is
    # exactly how an unexplainable bill gets sent to a client.
    if table_exists(cur, "invoice_lines"):
        for col, ddl in (("shift_date", "DATE"), ("description", "VARCHAR")):
            if not column_exists(cur, "invoice_lines", col):
                try:
                    cur.execute(f"ALTER TABLE invoice_lines ADD COLUMN {col} {ddl}")
                except sqlite3.OperationalError:
                    pass

    # A site need not belong to a client, and an invoice may now be raised straight
    # against one. SQLite cannot drop a NOT NULL in place, so the table is rebuilt by the
    # documented procedure: build the replacement, copy every row, swap the names, put the
    # indexes back. Guarded on the flag so it runs once and is a no-op thereafter.
    _invoice_cols = {
        "id", "company_id", "client_id", "period_start", "period_end", "due_date", "notes",
        "subtotal", "tax_rate", "tax_amount", "total", "status", "pdf_path", "created_at",
        "updated_at",
    }
    if table_exists(cur, "invoices") and column_is_nullable(cur, "invoices", "client_id") is False:
        cur.execute("PRAGMA table_info(invoices)")
        _live_cols = {r[1] for r in cur.fetchall()}
        if _live_cols != _invoice_cols:
            # The replacement table is written out in full below, so a column this code
            # does not know about would be dropped along with its data. Refuse instead.
            import logging

            logging.getLogger(__name__).warning(
                "Skipping invoices.client_id migration: unexpected columns %s",
                sorted(_live_cols ^ _invoice_cols),
            )
        else:
            try:
                conn.commit()
                cur.execute("PRAGMA foreign_keys=OFF")
                cur.execute("DROP TABLE IF EXISTS invoices_rebuild")
                cur.execute(
                    """CREATE TABLE invoices_rebuild (
                    id INTEGER NOT NULL,
                    company_id INTEGER NOT NULL,
                    client_id INTEGER,
                    period_start DATE NOT NULL,
                    period_end DATE NOT NULL,
                    due_date DATE,
                    notes TEXT,
                    subtotal FLOAT,
                    tax_rate FLOAT,
                    tax_amount FLOAT,
                    total FLOAT,
                    status VARCHAR,
                    pdf_path VARCHAR,
                    created_at DATETIME DEFAULT (CURRENT_TIMESTAMP),
                    updated_at DATETIME DEFAULT (CURRENT_TIMESTAMP),
                    PRIMARY KEY (id),
                    FOREIGN KEY(company_id) REFERENCES companies (id),
                    FOREIGN KEY(client_id) REFERENCES clients (id)
                )"""
                )
                cur.execute(
                    """INSERT INTO invoices_rebuild (
                        id, company_id, client_id, period_start, period_end, due_date, notes,
                        subtotal, tax_rate, tax_amount, total, status, pdf_path, created_at, updated_at
                    )
                    SELECT id, company_id, client_id, period_start, period_end, due_date, notes,
                        subtotal, tax_rate, tax_amount, total, status, pdf_path, created_at, updated_at
                    FROM invoices"""
                )
                cur.execute("DROP TABLE invoices")
                cur.execute("ALTER TABLE invoices_rebuild RENAME TO invoices")
                cur.execute("CREATE INDEX IF NOT EXISTS ix_invoices_id ON invoices (id)")
                cur.execute("CREATE INDEX IF NOT EXISTS ix_invoices_company ON invoices(company_id)")
                conn.commit()
                cur.execute("PRAGMA foreign_key_check(invoices)")
                bad = cur.fetchall()
                if bad:
                    import logging

                    logging.getLogger(__name__).warning("invoices rebuild left FK issues: %s", bad[:5])
            except Exception as e:
                conn.rollback()
                import logging

                logging.getLogger(__name__).warning("invoices.client_id nullable migration failed: %s", e)
            finally:
                cur.execute("PRAGMA foreign_keys=ON")

    for table, col, spec in (
        ("companies", "account_status", "TEXT DEFAULT 'active'"),
        ("companies", "locked_at", "TEXT"),
        ("companies", "locked_reason", "TEXT"),
        ("companies", "archived_by_user_id", "INTEGER REFERENCES users(id)"),
        ("users", "mfa_enabled", "INTEGER DEFAULT 0"),
        ("users", "mfa_secret", "TEXT"),
        ("users", "mfa_backup_codes_json", "TEXT"),
    ):
        if table_exists(cur, table) and not column_exists(cur, table, col):
            try:
                cur.execute(f"ALTER TABLE {table} ADD COLUMN {col} {spec}")
            except sqlite3.OperationalError:
                pass

    platform_tables = {
        "support_tickets": """CREATE TABLE support_tickets (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            ticket_number TEXT UNIQUE NOT NULL,
            company_id INTEGER REFERENCES companies(id),
            created_by_user_id INTEGER REFERENCES users(id),
            assigned_to_user_id INTEGER REFERENCES users(id),
            subject TEXT NOT NULL,
            category TEXT DEFAULT 'general',
            priority TEXT DEFAULT 'medium',
            status TEXT DEFAULT 'open',
            sla_due_at TEXT,
            sla_breached INTEGER DEFAULT 0,
            escalated_at TEXT,
            resolved_at TEXT,
            closed_at TEXT,
            created_at TEXT DEFAULT CURRENT_TIMESTAMP,
            updated_at TEXT DEFAULT CURRENT_TIMESTAMP
        )""",
        "support_ticket_messages": """CREATE TABLE support_ticket_messages (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            ticket_id INTEGER NOT NULL REFERENCES support_tickets(id),
            author_user_id INTEGER REFERENCES users(id),
            body TEXT NOT NULL,
            is_internal INTEGER DEFAULT 0,
            created_at TEXT DEFAULT CURRENT_TIMESTAMP
        )""",
        "support_ticket_attachments": """CREATE TABLE support_ticket_attachments (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            ticket_id INTEGER NOT NULL REFERENCES support_tickets(id),
            message_id INTEGER REFERENCES support_ticket_messages(id),
            file_name TEXT NOT NULL,
            file_path TEXT NOT NULL,
            content_type TEXT,
            size_bytes INTEGER,
            uploaded_by_user_id INTEGER REFERENCES users(id),
            created_at TEXT DEFAULT CURRENT_TIMESTAMP
        )""",
        "feedback_submissions": """CREATE TABLE feedback_submissions (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            reference TEXT UNIQUE NOT NULL,
            company_id INTEGER NOT NULL REFERENCES companies(id),
            created_by_user_id INTEGER NOT NULL REFERENCES users(id),
            category TEXT NOT NULL,
            subject TEXT NOT NULL,
            description TEXT NOT NULL,
            status TEXT DEFAULT 'open',
            diagnostic_json TEXT,
            closed_at TEXT,
            closed_by_user_id INTEGER REFERENCES users(id),
            deleted_at TEXT,
            deleted_by_user_id INTEGER REFERENCES users(id),
            created_at TEXT DEFAULT CURRENT_TIMESTAMP,
            updated_at TEXT DEFAULT CURRENT_TIMESTAMP
        )""",
        "feedback_messages": """CREATE TABLE feedback_messages (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            submission_id INTEGER NOT NULL REFERENCES feedback_submissions(id),
            author_user_id INTEGER NOT NULL REFERENCES users(id),
            body TEXT NOT NULL,
            is_staff INTEGER DEFAULT 0,
            created_at TEXT DEFAULT CURRENT_TIMESTAMP
        )""",
        "feedback_attachments": """CREATE TABLE feedback_attachments (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            submission_id INTEGER NOT NULL REFERENCES feedback_submissions(id),
            message_id INTEGER REFERENCES feedback_messages(id),
            file_name TEXT NOT NULL,
            file_path TEXT NOT NULL,
            content_type TEXT,
            size_bytes INTEGER,
            uploaded_by_user_id INTEGER REFERENCES users(id),
            created_at TEXT DEFAULT CURRENT_TIMESTAMP
        )""",
        "temporary_access_sessions": """CREATE TABLE temporary_access_sessions (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            company_id INTEGER NOT NULL REFERENCES companies(id),
            granted_by_user_id INTEGER NOT NULL REFERENCES users(id),
            reason TEXT NOT NULL,
            token TEXT UNIQUE NOT NULL,
            starts_at TEXT DEFAULT CURRENT_TIMESTAMP,
            expires_at TEXT NOT NULL,
            revoked_at TEXT,
            created_at TEXT DEFAULT CURRENT_TIMESTAMP
        )""",
        "error_logs": """CREATE TABLE error_logs (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            company_id INTEGER REFERENCES companies(id),
            source TEXT DEFAULT 'application',
            module TEXT,
            severity TEXT DEFAULT 'error',
            status TEXT DEFAULT 'open',
            error_code TEXT,
            message TEXT NOT NULL,
            stack_trace TEXT,
            request_id TEXT,
            path TEXT,
            method TEXT,
            occurrence_count INTEGER DEFAULT 1,
            first_seen_at TEXT DEFAULT CURRENT_TIMESTAMP,
            last_seen_at TEXT DEFAULT CURRENT_TIMESTAMP,
            resolved_at TEXT,
            resolved_by_user_id INTEGER REFERENCES users(id),
            fingerprint TEXT,
            meta_json TEXT
        )""",
        "security_events": """CREATE TABLE security_events (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            company_id INTEGER REFERENCES companies(id),
            user_id INTEGER REFERENCES users(id),
            event_type TEXT NOT NULL,
            severity TEXT DEFAULT 'info',
            message TEXT,
            ip_address TEXT,
            user_agent TEXT,
            meta_json TEXT,
            created_at TEXT DEFAULT CURRENT_TIMESTAMP
        )""",
        "feature_flags": """CREATE TABLE feature_flags (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            key TEXT UNIQUE NOT NULL,
            name TEXT NOT NULL,
            description TEXT,
            enabled INTEGER DEFAULT 0,
            created_at TEXT DEFAULT CURRENT_TIMESTAMP,
            updated_at TEXT DEFAULT CURRENT_TIMESTAMP
        )""",
        "tenant_features": """CREATE TABLE tenant_features (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            company_id INTEGER NOT NULL REFERENCES companies(id),
            feature_key TEXT NOT NULL,
            enabled INTEGER DEFAULT 1,
            limit_value INTEGER,
            config_json TEXT,
            updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
            UNIQUE(company_id, feature_key)
        )""",
        "subscription_changes": """CREATE TABLE subscription_changes (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            company_id INTEGER NOT NULL REFERENCES companies(id),
            actor_user_id INTEGER REFERENCES users(id),
            change_type TEXT NOT NULL,
            from_tier TEXT,
            to_tier TEXT,
            from_status TEXT,
            to_status TEXT,
            from_cycle TEXT,
            to_cycle TEXT,
            note TEXT,
            created_at TEXT DEFAULT CURRENT_TIMESTAMP
        )""",
        "refund_policies": """CREATE TABLE refund_policies (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            code TEXT UNIQUE NOT NULL,
            name TEXT NOT NULL,
            description TEXT,
            scenario_type TEXT NOT NULL,
            calculation_type TEXT NOT NULL DEFAULT 'full',
            percentage REAL,
            fixed_amount REAL,
            requires_approval INTEGER DEFAULT 1,
            auto_approve_below REAL,
            max_refund_percent REAL,
            max_refund_amount REAL,
            min_days_after_payment INTEGER DEFAULT 0,
            max_days_after_payment INTEGER,
            eligible_payment_statuses_json TEXT,
            allow_stripe INTEGER DEFAULT 1,
            allow_credit INTEGER DEFAULT 1,
            allow_manual INTEGER DEFAULT 1,
            default_refund_method TEXT DEFAULT 'stripe',
            is_active INTEGER DEFAULT 1,
            priority INTEGER DEFAULT 100,
            updated_by_user_id INTEGER REFERENCES users(id),
            created_at TEXT DEFAULT CURRENT_TIMESTAMP,
            updated_at TEXT DEFAULT CURRENT_TIMESTAMP
        )""",
        "payment_refunds": """CREATE TABLE payment_refunds (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            company_id INTEGER NOT NULL REFERENCES companies(id),
            subscription_invoice_id INTEGER REFERENCES subscription_invoices(id),
            billing_receipt_id INTEGER REFERENCES billing_receipts(id),
            subscription_receipt_id INTEGER REFERENCES subscription_receipts(id),
            policy_id INTEGER REFERENCES refund_policies(id),
            amount REAL NOT NULL,
            currency TEXT DEFAULT 'gbp',
            reason TEXT,
            status TEXT DEFAULT 'completed',
            actor_user_id INTEGER REFERENCES users(id),
            scenario_type TEXT,
            calculation_type TEXT,
            payment_source TEXT DEFAULT 'subscription_invoice',
            requested_amount REAL,
            calculated_amount REAL,
            approved_amount REAL,
            processed_amount REAL,
            original_paid_amount REAL,
            previously_refunded_amount REAL,
            remaining_refundable REAL,
            refund_method TEXT DEFAULT 'manual',
            stripe_refund_id TEXT UNIQUE,
            stripe_invoice_id TEXT,
            stripe_charge_id TEXT,
            credit_applied INTEGER DEFAULT 0,
            credit_amount REAL DEFAULT 0,
            requires_approval INTEGER DEFAULT 1,
            requested_by_user_id INTEGER REFERENCES users(id),
            approved_by_user_id INTEGER REFERENCES users(id),
            approved_at TEXT,
            rejected_by_user_id INTEGER REFERENCES users(id),
            rejected_at TEXT,
            rejection_reason TEXT,
            processed_by_user_id INTEGER REFERENCES users(id),
            processed_at TEXT,
            cancelled_by_user_id INTEGER REFERENCES users(id),
            cancelled_at TEXT,
            override_used INTEGER DEFAULT 0,
            override_reason TEXT,
            idempotency_key TEXT UNIQUE,
            error_message TEXT,
            notes TEXT,
            metadata_json TEXT,
            created_at TEXT DEFAULT CURRENT_TIMESTAMP,
            updated_at TEXT DEFAULT CURRENT_TIMESTAMP
        )""",
        "refund_events": """CREATE TABLE refund_events (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            refund_id INTEGER NOT NULL REFERENCES payment_refunds(id),
            actor_user_id INTEGER REFERENCES users(id),
            action TEXT NOT NULL,
            from_status TEXT,
            to_status TEXT,
            amount REAL,
            note TEXT,
            detail_json TEXT,
            created_at TEXT DEFAULT CURRENT_TIMESTAMP
        )""",
        "notification_templates": """CREATE TABLE notification_templates (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            key TEXT UNIQUE NOT NULL,
            name TEXT NOT NULL,
            channel TEXT DEFAULT 'email',
            subject TEXT,
            body TEXT NOT NULL,
            is_active INTEGER DEFAULT 1,
            updated_at TEXT DEFAULT CURRENT_TIMESTAMP
        )""",
        "platform_notifications": """CREATE TABLE platform_notifications (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            company_id INTEGER REFERENCES companies(id),
            user_id INTEGER REFERENCES users(id),
            template_key TEXT,
            channel TEXT DEFAULT 'email',
            subject TEXT,
            body TEXT,
            status TEXT DEFAULT 'queued',
            error_message TEXT,
            sent_by_user_id INTEGER REFERENCES users(id),
            sent_at TEXT,
            created_at TEXT DEFAULT CURRENT_TIMESTAMP
        )""",
        "background_jobs": """CREATE TABLE background_jobs (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            job_name TEXT NOT NULL,
            queue TEXT DEFAULT 'default',
            status TEXT DEFAULT 'queued',
            company_id INTEGER REFERENCES companies(id),
            payload_json TEXT,
            result_json TEXT,
            error_message TEXT,
            attempts INTEGER DEFAULT 0,
            max_attempts INTEGER DEFAULT 3,
            started_at TEXT,
            finished_at TEXT,
            created_at TEXT DEFAULT CURRENT_TIMESTAMP
        )""",
        "webhook_logs": """CREATE TABLE webhook_logs (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            company_id INTEGER REFERENCES companies(id),
            provider TEXT,
            event_id TEXT UNIQUE,
            event_type TEXT,
            status TEXT DEFAULT 'received',
            http_status INTEGER,
            request_body TEXT,
            response_body TEXT,
            error_message TEXT,
            attempts INTEGER DEFAULT 1,
            created_at TEXT DEFAULT CURRENT_TIMESTAMP
        )""",
        "platform_roles": """CREATE TABLE platform_roles (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            slug TEXT UNIQUE NOT NULL,
            name TEXT NOT NULL,
            description TEXT,
            is_system INTEGER DEFAULT 0,
            created_at TEXT DEFAULT CURRENT_TIMESTAMP
        )""",
        "platform_permissions": """CREATE TABLE platform_permissions (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            module TEXT NOT NULL,
            action TEXT NOT NULL,
            code TEXT UNIQUE NOT NULL,
            description TEXT,
            is_sensitive INTEGER DEFAULT 0
        )""",
        "platform_role_permissions": """CREATE TABLE platform_role_permissions (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            role_id INTEGER NOT NULL REFERENCES platform_roles(id),
            permission_id INTEGER NOT NULL REFERENCES platform_permissions(id),
            UNIQUE(role_id, permission_id)
        )""",
        "platform_admin_roles": """CREATE TABLE platform_admin_roles (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            user_id INTEGER NOT NULL REFERENCES users(id),
            role_id INTEGER NOT NULL REFERENCES platform_roles(id),
            assigned_at TEXT DEFAULT CURRENT_TIMESTAMP,
            UNIQUE(user_id, role_id)
        )""",
        "password_reset_requests": """CREATE TABLE password_reset_requests (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            user_id INTEGER NOT NULL REFERENCES users(id),
            requested_by_user_id INTEGER REFERENCES users(id),
            channel TEXT DEFAULT 'email',
            status TEXT DEFAULT 'sent',
            token_jti TEXT UNIQUE,
            ip_address TEXT,
            used_at TEXT,
            expires_at TEXT,
            created_at TEXT DEFAULT CURRENT_TIMESTAMP
        )""",
        "system_configurations": """CREATE TABLE system_configurations (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            key TEXT UNIQUE NOT NULL,
            value_json TEXT,
            category TEXT DEFAULT 'general',
            is_sensitive INTEGER DEFAULT 0,
            updated_by_user_id INTEGER REFERENCES users(id),
            updated_at TEXT DEFAULT CURRENT_TIMESTAMP
        )""",
        "trial_periods": """CREATE TABLE trial_periods (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            company_id INTEGER NOT NULL REFERENCES companies(id),
            user_id INTEGER REFERENCES users(id),
            plan_tier TEXT NOT NULL,
            status TEXT DEFAULT 'active',
            source TEXT DEFAULT 'admin',
            duration_days INTEGER NOT NULL,
            started_at TEXT NOT NULL,
            original_ends_at TEXT NOT NULL,
            ends_at TEXT NOT NULL,
            granted_by_user_id INTEGER REFERENCES users(id),
            converted_at TEXT,
            expired_at TEXT,
            stripe_subscription_id TEXT,
            notes TEXT,
            reminder_sent_json TEXT,
            created_at TEXT DEFAULT CURRENT_TIMESTAMP
        )""",
        "trial_extensions": """CREATE TABLE trial_extensions (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            trial_id INTEGER NOT NULL REFERENCES trial_periods(id),
            extended_by_user_id INTEGER NOT NULL REFERENCES users(id),
            previous_ends_at TEXT NOT NULL,
            new_ends_at TEXT NOT NULL,
            extension_days INTEGER NOT NULL,
            reason TEXT NOT NULL,
            created_at TEXT DEFAULT CURRENT_TIMESTAMP
        )""",
    }
    for name, ddl in platform_tables.items():
        if not table_exists(cur, name):
            try:
                cur.execute(ddl)
            except sqlite3.OperationalError:
                pass

    if table_exists(cur, "billing_receipts") and not column_exists(cur, "billing_receipts", "amount_refunded"):
        try:
            cur.execute("ALTER TABLE billing_receipts ADD COLUMN amount_refunded REAL DEFAULT 0")
        except sqlite3.OperationalError:
            pass

    if table_exists(cur, "companies") and not column_exists(cur, "companies", "account_credit_balance"):
        try:
            cur.execute("ALTER TABLE companies ADD COLUMN account_credit_balance REAL DEFAULT 0")
        except sqlite3.OperationalError:
            pass

    for col, spec in (
        ("stripe_payment_method_id", "TEXT"),
        ("card_verified_at", "TEXT"),
    ):
        if table_exists(cur, "companies") and not column_exists(cur, "companies", col):
            try:
                cur.execute(f"ALTER TABLE companies ADD COLUMN {col} {spec}")
            except sqlite3.OperationalError:
                pass

    refund_cols = [
        ("billing_receipt_id", "INTEGER REFERENCES billing_receipts(id)"),
        ("subscription_receipt_id", "INTEGER REFERENCES subscription_receipts(id)"),
        ("policy_id", "INTEGER REFERENCES refund_policies(id)"),
        ("scenario_type", "TEXT"),
        ("calculation_type", "TEXT"),
        ("payment_source", "TEXT DEFAULT 'subscription_invoice'"),
        ("requested_amount", "REAL"),
        ("calculated_amount", "REAL"),
        ("approved_amount", "REAL"),
        ("processed_amount", "REAL"),
        ("original_paid_amount", "REAL"),
        ("previously_refunded_amount", "REAL"),
        ("remaining_refundable", "REAL"),
        ("refund_method", "TEXT DEFAULT 'manual'"),
        ("stripe_refund_id", "TEXT"),
        ("stripe_invoice_id", "TEXT"),
        ("stripe_charge_id", "TEXT"),
        ("credit_applied", "INTEGER DEFAULT 0"),
        ("credit_amount", "REAL DEFAULT 0"),
        ("requires_approval", "INTEGER DEFAULT 1"),
        ("requested_by_user_id", "INTEGER REFERENCES users(id)"),
        ("approved_by_user_id", "INTEGER REFERENCES users(id)"),
        ("approved_at", "TEXT"),
        ("rejected_by_user_id", "INTEGER REFERENCES users(id)"),
        ("rejected_at", "TEXT"),
        ("rejection_reason", "TEXT"),
        ("processed_by_user_id", "INTEGER REFERENCES users(id)"),
        ("processed_at", "TEXT"),
        ("cancelled_by_user_id", "INTEGER REFERENCES users(id)"),
        ("cancelled_at", "TEXT"),
        ("override_used", "INTEGER DEFAULT 0"),
        ("override_reason", "TEXT"),
        ("idempotency_key", "TEXT"),
        ("error_message", "TEXT"),
        ("notes", "TEXT"),
        ("metadata_json", "TEXT"),
        ("updated_at", "TEXT"),
    ]
    if table_exists(cur, "payment_refunds"):
        for col, spec in refund_cols:
            if not column_exists(cur, "payment_refunds", col):
                try:
                    cur.execute(f"ALTER TABLE payment_refunds ADD COLUMN {col} {spec}")
                except sqlite3.OperationalError:
                    pass

    if table_exists(cur, "webhook_logs") and not column_exists(cur, "webhook_logs", "event_id"):
        try:
            cur.execute("ALTER TABLE webhook_logs ADD COLUMN event_id TEXT")
        except sqlite3.OperationalError:
            pass
        try:
            cur.execute("CREATE UNIQUE INDEX IF NOT EXISTS ix_webhook_logs_event_id ON webhook_logs(event_id)")
        except sqlite3.OperationalError:
            pass

    if not table_exists(cur, "client_bank_accounts"):
        try:
            cur.execute(
                """CREATE TABLE client_bank_accounts (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    company_id INTEGER NOT NULL REFERENCES companies(id),
                    client_id INTEGER NOT NULL REFERENCES clients(id),
                    label TEXT NOT NULL DEFAULT 'Primary',
                    account_name TEXT,
                    bank_name TEXT,
                    sort_code TEXT,
                    account_number TEXT,
                    iban TEXT,
                    swift_code TEXT,
                    is_default INTEGER DEFAULT 0,
                    created_at TEXT DEFAULT CURRENT_TIMESTAMP,
                    updated_at TEXT DEFAULT CURRENT_TIMESTAMP
                )"""
            )
        except sqlite3.OperationalError:
            pass

    if not table_exists(cur, "company_bank_accounts"):
        try:
            cur.execute(
                """CREATE TABLE company_bank_accounts (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    company_id INTEGER NOT NULL REFERENCES companies(id),
                    label TEXT NOT NULL DEFAULT 'Primary',
                    account_name TEXT,
                    bank_name TEXT,
                    sort_code TEXT,
                    account_number TEXT,
                    iban TEXT,
                    swift_code TEXT,
                    is_default INTEGER DEFAULT 0,
                    created_at TEXT DEFAULT CURRENT_TIMESTAMP,
                    updated_at TEXT DEFAULT CURRENT_TIMESTAMP
                )"""
            )
        except sqlite3.OperationalError:
            pass

    if not table_exists(cur, "credit_notes"):
        try:
            cur.execute(
                """CREATE TABLE credit_notes (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    deleted_at TEXT,
                    deleted_by_user_id INTEGER REFERENCES users(id),
                    company_id INTEGER NOT NULL REFERENCES companies(id),
                    invoice_id INTEGER NOT NULL REFERENCES invoices(id),
                    client_id INTEGER REFERENCES clients(id),
                    site_id INTEGER REFERENCES sites(id),
                    number TEXT NOT NULL,
                    credit_date TEXT NOT NULL,
                    reason TEXT,
                    description TEXT,
                    subtotal REAL DEFAULT 0,
                    tax_rate REAL DEFAULT 0,
                    tax_amount REAL DEFAULT 0,
                    total REAL DEFAULT 0,
                    status TEXT DEFAULT 'issued',
                    created_at TEXT DEFAULT CURRENT_TIMESTAMP,
                    updated_at TEXT DEFAULT CURRENT_TIMESTAMP
                )"""
            )
            cur.execute("CREATE INDEX IF NOT EXISTS ix_credit_notes_company_id ON credit_notes(company_id)")
            cur.execute("CREATE INDEX IF NOT EXISTS ix_credit_notes_invoice_id ON credit_notes(invoice_id)")
            cur.execute("CREATE INDEX IF NOT EXISTS ix_credit_notes_status ON credit_notes(status)")
            cur.execute("CREATE INDEX IF NOT EXISTS ix_credit_notes_number ON credit_notes(number)")
        except sqlite3.OperationalError:
            pass

    for col, spec in (
        ("client_bank_account_id", "INTEGER REFERENCES client_bank_accounts(id)"),
        ("invoice_date", "TEXT"),
        ("po_number", "TEXT"),
        ("rota_review", "TEXT"),
        ("payee_account_name", "TEXT"),
        ("payee_bank_name", "TEXT"),
        ("payee_sort_code", "TEXT"),
        ("payee_account_number", "TEXT"),
        ("payee_iban", "TEXT"),
        ("payee_swift_code", "TEXT"),
        ("column_headers_json", "TEXT"),
    ):
        if table_exists(cur, "invoices") and not column_exists(cur, "invoices", col):
            try:
                cur.execute(f"ALTER TABLE invoices ADD COLUMN {col} {spec}")
            except sqlite3.OperationalError:
                pass

    for col, spec in (
        ("shift_start", "TEXT"),
        ("shift_end", "TEXT"),
        ("service_detail", "TEXT"),
        ("quantity", "REAL DEFAULT 1"),
    ):
        if table_exists(cur, "invoice_lines") and not column_exists(cur, "invoice_lines", col):
            try:
                cur.execute(f"ALTER TABLE invoice_lines ADD COLUMN {col} {spec}")
            except sqlite3.OperationalError:
                pass

    for name, ddl in (
        (
            "vendors",
            """CREATE TABLE IF NOT EXISTS vendors (
                id INTEGER PRIMARY KEY,
                deleted_at TEXT,
                deleted_by_user_id INTEGER REFERENCES users(id),
                company_id INTEGER NOT NULL REFERENCES companies(id),
                name TEXT NOT NULL,
                email TEXT,
                phone TEXT,
                address TEXT,
                notes TEXT,
                status TEXT DEFAULT 'active',
                created_at TEXT DEFAULT CURRENT_TIMESTAMP,
                updated_at TEXT DEFAULT CURRENT_TIMESTAMP
            )""",
        ),
        (
            "fixed_expenses",
            """CREATE TABLE IF NOT EXISTS fixed_expenses (
                id INTEGER PRIMARY KEY,
                company_id INTEGER NOT NULL REFERENCES companies(id),
                vendor_id INTEGER REFERENCES vendors(id),
                category TEXT NOT NULL,
                description TEXT NOT NULL,
                amount REAL NOT NULL DEFAULT 0,
                vat_rate REAL DEFAULT 20,
                day_of_month INTEGER DEFAULT 1,
                start_date TEXT NOT NULL,
                end_date TEXT,
                next_run TEXT,
                account_code TEXT,
                status TEXT DEFAULT 'active',
                created_at TEXT DEFAULT CURRENT_TIMESTAMP
            )""",
        ),
        (
            "recurring_invoices",
            """CREATE TABLE IF NOT EXISTS recurring_invoices (
                id INTEGER PRIMARY KEY,
                company_id INTEGER NOT NULL REFERENCES companies(id),
                client_id INTEGER REFERENCES clients(id),
                site_id INTEGER REFERENCES sites(id),
                frequency TEXT DEFAULT 'monthly',
                day_of_month INTEGER DEFAULT 1,
                start_date TEXT NOT NULL,
                end_date TEXT,
                next_run TEXT,
                tax_rate REAL DEFAULT 20,
                currency TEXT DEFAULT 'GBP',
                notes TEXT,
                template_json TEXT,
                status TEXT DEFAULT 'active',
                last_invoice_id INTEGER REFERENCES invoices(id),
                created_at TEXT DEFAULT CURRENT_TIMESTAMP
            )""",
        ),
        (
            "accounts",
            """CREATE TABLE IF NOT EXISTS accounts (
                id INTEGER PRIMARY KEY,
                company_id INTEGER NOT NULL REFERENCES companies(id),
                code TEXT NOT NULL,
                name TEXT NOT NULL,
                account_type TEXT NOT NULL,
                parent_id INTEGER REFERENCES accounts(id),
                level INTEGER DEFAULT 1,
                is_system INTEGER DEFAULT 0,
                status TEXT DEFAULT 'active',
                created_at TEXT DEFAULT CURRENT_TIMESTAMP
            )""",
        ),
        (
            "journal_entries",
            """CREATE TABLE IF NOT EXISTS journal_entries (
                id INTEGER PRIMARY KEY,
                company_id INTEGER NOT NULL REFERENCES companies(id),
                entry_date TEXT NOT NULL,
                reference TEXT,
                memo TEXT,
                source_type TEXT,
                source_id INTEGER,
                created_at TEXT DEFAULT CURRENT_TIMESTAMP
            )""",
        ),
        (
            "journal_lines",
            """CREATE TABLE IF NOT EXISTS journal_lines (
                id INTEGER PRIMARY KEY,
                entry_id INTEGER NOT NULL REFERENCES journal_entries(id),
                account_id INTEGER NOT NULL REFERENCES accounts(id),
                debit REAL DEFAULT 0,
                credit REAL DEFAULT 0
            )""",
        ),
    ):
        try:
            cur.execute(ddl)
        except sqlite3.OperationalError:
            pass
        if name in ("vendors", "fixed_expenses", "recurring_invoices", "accounts", "journal_entries"):
            try:
                cur.execute(f"CREATE INDEX IF NOT EXISTS ix_{name}_company_id ON {name}(company_id)")
            except sqlite3.OperationalError:
                pass

    for idx_sql in (
        "CREATE UNIQUE INDEX IF NOT EXISTS uq_accounts_company_code ON accounts(company_id, code)",
        "CREATE INDEX IF NOT EXISTS ix_accounts_company_level ON accounts(company_id, level)",
        "CREATE INDEX IF NOT EXISTS ix_journal_entries_company_date ON journal_entries(company_id, entry_date)",
        "CREATE INDEX IF NOT EXISTS ix_journal_entries_company_source ON journal_entries(company_id, source_type, source_id)",
    ):
        try:
            cur.execute(idx_sql)
        except sqlite3.OperationalError:
            pass

    if table_exists(cur, "expenses") and not column_exists(cur, "expenses", "vendor_id"):
        try:
            cur.execute("ALTER TABLE expenses ADD COLUMN vendor_id INTEGER REFERENCES vendors(id)")
        except sqlite3.OperationalError:
            pass

    if not table_exists(cur, "mobile_device_tokens"):
        try:
            cur.execute(
                """CREATE TABLE mobile_device_tokens (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    company_id INTEGER NOT NULL REFERENCES companies(id),
                    user_id INTEGER NOT NULL REFERENCES users(id),
                    fcm_token TEXT NOT NULL,
                    platform TEXT NOT NULL DEFAULT 'android',
                    device_id TEXT,
                    created_at TEXT DEFAULT CURRENT_TIMESTAMP,
                    updated_at TEXT DEFAULT CURRENT_TIMESTAMP
                )"""
            )
            cur.execute(
                "CREATE INDEX IF NOT EXISTS ix_mobile_device_tokens_company_id ON mobile_device_tokens(company_id)"
            )
            cur.execute(
                "CREATE INDEX IF NOT EXISTS ix_mobile_device_tokens_user_id ON mobile_device_tokens(user_id)"
            )
            cur.execute(
                "CREATE INDEX IF NOT EXISTS ix_mobile_device_tokens_device_id ON mobile_device_tokens(device_id)"
            )
        except sqlite3.OperationalError:
            pass

    if not table_exists(cur, "mobile_announcements"):
        try:
            cur.execute(
                """CREATE TABLE mobile_announcements (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    company_id INTEGER REFERENCES companies(id),
                    title TEXT NOT NULL,
                    message TEXT,
                    media_type TEXT DEFAULT 'message',
                    image_url TEXT,
                    video_url TEXT,
                    cta_label TEXT DEFAULT 'Got it',
                    dismissible INTEGER DEFAULT 1,
                    priority INTEGER DEFAULT 0,
                    starts_at TEXT,
                    ends_at TEXT,
                    status TEXT DEFAULT 'active',
                    created_at TEXT DEFAULT CURRENT_TIMESTAMP
                )"""
            )
            cur.execute(
                "CREATE INDEX IF NOT EXISTS ix_mobile_announcements_company_id ON mobile_announcements(company_id)"
            )
        except sqlite3.OperationalError:
            pass

    if table_exists(cur, "sites") and not column_exists(cur, "sites", "geofence_radius_m"):
        try:
            cur.execute("ALTER TABLE sites ADD COLUMN geofence_radius_m REAL")
        except sqlite3.OperationalError:
            pass

    # Town/City on address entities — same field name as staff (guards.town_city).
    for _town_table in ("sites", "clients", "contractors", "main_contractors", "sub_contractors"):
        if table_exists(cur, _town_table) and not column_exists(cur, _town_table, "town_city"):
            try:
                cur.execute(f"ALTER TABLE {_town_table} ADD COLUMN town_city TEXT")
            except sqlite3.OperationalError:
                pass

    if not table_exists(cur, "portal_message_threads"):
        try:
            cur.execute(
                """CREATE TABLE portal_message_threads (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    company_id INTEGER NOT NULL REFERENCES companies(id),
                    user_a_id INTEGER NOT NULL REFERENCES users(id),
                    user_b_id INTEGER NOT NULL REFERENCES users(id),
                    last_message TEXT,
                    updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
                    created_at TEXT DEFAULT CURRENT_TIMESTAMP
                )"""
            )
            cur.execute(
                "CREATE UNIQUE INDEX IF NOT EXISTS uq_portal_msg_thread_pair ON portal_message_threads(company_id, user_a_id, user_b_id)"
            )
            cur.execute(
                "CREATE INDEX IF NOT EXISTS ix_portal_message_threads_company_id ON portal_message_threads(company_id)"
            )
        except sqlite3.OperationalError:
            pass

    if not table_exists(cur, "portal_messages"):
        try:
            cur.execute(
                """CREATE TABLE portal_messages (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    company_id INTEGER NOT NULL REFERENCES companies(id),
                    thread_id INTEGER NOT NULL REFERENCES portal_message_threads(id),
                    sender_user_id INTEGER NOT NULL REFERENCES users(id),
                    body TEXT NOT NULL DEFAULT '',
                    client_message_id TEXT,
                    created_at TEXT DEFAULT CURRENT_TIMESTAMP,
                    read_at TEXT
                )"""
            )
            cur.execute(
                "CREATE INDEX IF NOT EXISTS ix_portal_messages_thread_id ON portal_messages(thread_id)"
            )
            cur.execute(
                "CREATE INDEX IF NOT EXISTS ix_portal_messages_company_id ON portal_messages(company_id)"
            )
        except sqlite3.OperationalError:
            pass

    # Super Admin server monitoring: request timing + metric snapshots.
    if table_exists(cur, "api_usage_logs"):
        for col, spec in (
            ("status_code", "INTEGER"),
            ("duration_ms", "INTEGER"),
        ):
            if not column_exists(cur, "api_usage_logs", col):
                try:
                    cur.execute(f"ALTER TABLE api_usage_logs ADD COLUMN {col} {spec}")
                except Exception:
                    pass
        try:
            cur.execute(
                "CREATE INDEX IF NOT EXISTS ix_api_usage_status ON api_usage_logs(status_code)"
            )
        except Exception:
            pass
    if not table_exists(cur, "server_metric_snapshots"):
        try:
            cur.execute(
                """CREATE TABLE server_metric_snapshots (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                captured_at TEXT DEFAULT CURRENT_TIMESTAMP,
                cpu_percent REAL,
                ram_percent REAL,
                ram_used_mb REAL,
                disk_percent REAL,
                disk_used_gb REAL,
                load_1 REAL,
                load_5 REAL,
                load_15 REAL,
                process_rss_mb REAL,
                api_rps REAL,
                api_error_rate REAL,
                payload_json TEXT
            )"""
            )
            cur.execute(
                "CREATE INDEX IF NOT EXISTS ix_server_metric_snapshots_captured "
                "ON server_metric_snapshots(captured_at)"
            )
        except Exception:
            pass

    if table_exists(cur, "live_chat_conversations") and not column_exists(cur, "live_chat_conversations", "visitor_token"):
        try:
            cur.execute("ALTER TABLE live_chat_conversations ADD COLUMN visitor_token TEXT")
        except sqlite3.OperationalError:
            pass
        try:
            cur.execute("CREATE INDEX IF NOT EXISTS ix_live_chat_conversations_visitor_token ON live_chat_conversations(visitor_token)")
        except sqlite3.OperationalError:
            pass

    if table_exists(cur, "companies"):
        try:
            cur.execute("CREATE UNIQUE INDEX IF NOT EXISTS uq_companies_login_id ON companies(login_id)")
        except sqlite3.OperationalError:
            pass
        try:
            cur.execute("CREATE INDEX IF NOT EXISTS ix_user_sessions_company_id ON user_sessions(company_id)")
        except sqlite3.OperationalError:
            pass

    conn.commit()
    conn.close()
    # Recurring invoices are created above; ensure currency exists even on DBs that
    # already had the table before the column was added to the CREATE DDL.
    _ensure_invoice_currency_columns()
    _ensure_company_login_ids()
    try:
        from app.database import SessionLocal
        from app.services.role_service import backfill_user_roles
        from app.services.module_service import ensure_app_modules, backfill_role_module_permissions
        from app.models import Role
        from app.rbac_matrix import default_matrix_client_portal, default_matrix_staff_portal, default_matrix_supervisor, wrap_matrix
        from app.services import admin_platform_ext_service

        db = SessionLocal()
        try:
            ensure_app_modules(db)
            db.commit()
            admin_platform_ext_service.ensure_platform_rbac(db)
            from app.services import refund_service

            refund_service.ensure_default_policies(db)
            backfill_user_roles(db)
            backfill_role_module_permissions(db)
            # Newly shipped sidebar modules must reach logins whose stored allow-list
            # predates them, or the module is invisible however the role is set.
            from app.services.receipt_service import grant_new_sidebar_paths

            added = grant_new_sidebar_paths(db)
            if added:
                import logging

                logging.getLogger(__name__).info("Granted new sidebar modules: %s", ", ".join(added))
            for role in db.query(Role).all():
                if role.slug == "client":
                    role.permissions_json = wrap_matrix(default_matrix_client_portal())
                elif role.slug == "staff":
                    role.permissions_json = wrap_matrix(default_matrix_staff_portal())
                elif role.slug == "supervisor":
                    from app.services.role_service import matrix_from_permissions_json

                    m = matrix_from_permissions_json(role.permissions_json) or default_matrix_supervisor()
                    m["staff_requests"] = {"view": True, "create": False, "edit": True, "delete": False}
                    m["patrol"] = {"view": True, "create": True, "edit": True, "delete": False}
                    m["incidents"] = {"view": True, "create": True, "edit": True, "delete": False}
                    m["lone_worker"] = {"view": True, "create": True, "edit": True, "delete": False}
                    role.permissions_json = wrap_matrix(m)
            db.commit()
            backfill_role_module_permissions(db)
        finally:
            db.close()
    except Exception as e:
        import logging

        logging.getLogger(__name__).warning("RBAC backfill failed: %s", e)

    try:
        path2 = get_db_path()
        if path2:
            c2 = sqlite3.connect(path2)
            try:
                cur2 = c2.cursor()
                if table_exists(cur2, "occurrence_sheets"):
                    cur2.execute(
                        "UPDATE occurrence_sheets SET status = 'reported' WHERE status = 'submitted'"
                    )
                    c2.commit()
            finally:
                c2.close()
    except Exception as e:
        import logging

        logging.getLogger(__name__).warning("occurrence status migration failed: %s", e)

    try:
        from app.database import SessionLocal
        from app.services import admin_platform_ext_service, gdpr_service

        db = SessionLocal()
        try:
            policy = gdpr_service.get_retention_policy(db)
            policy["email_logs_days"] = 30
            admin_platform_ext_service.set_config(
                db, "data_retention", policy, category="compliance"
            )
        finally:
            db.close()
    except Exception as e:
        import logging

        logging.getLogger(__name__).warning("email retention policy update failed: %s", e)


    # Daily Occurrence / Incident / Accident signature fields + site assignment instructions.
    try:
        path_forms = get_db_path()
        if path_forms:
            c_forms = sqlite3.connect(path_forms)
            try:
                cur_forms = c_forms.cursor()
                form_alters = [
                    ("occurrence_sheets", "checked_by", "TEXT"),
                    ("occurrence_sheets", "signature_data", "TEXT"),
                    ("occurrence_entries", "informed_manager", "INTEGER NOT NULL DEFAULT 0"),
                    ("occurrence_entries", "informed_company", "INTEGER NOT NULL DEFAULT 0"),
                    ("occurrence_entries", "informed_client", "INTEGER NOT NULL DEFAULT 0"),
                    ("incidents", "checked_by", "TEXT"),
                    ("incidents", "signature_name", "TEXT"),
                    ("incidents", "signature_data", "TEXT"),
                    ("accident_reports", "checked_by", "TEXT"),
                    ("accident_reports", "signature_name", "TEXT"),
                    ("accident_reports", "signature_data", "TEXT"),
                    ("incidents", "action_taken", "TEXT"),
                    ("incidents", "reviewer_signature_data", "TEXT"),
                    ("incidents", "police_time_informed", "VARCHAR(10)"),
                    ("incidents", "ambulance_time_informed", "VARCHAR(10)"),
                    ("incidents", "fire_brigade_time_informed", "VARCHAR(10)"),
                    ("accident_reports", "action_taken", "TEXT"),
                    ("accident_reports", "reviewer_signature_data", "TEXT"),
                    ("incidents", "submitted_at", "TIMESTAMP"),
                    ("incidents", "reviewed_at", "TIMESTAMP"),
                    ("incidents", "reviewed_by_user_id", "INTEGER REFERENCES users(id)"),
                    ("accident_reports", "submitted_at", "TIMESTAMP"),
                    ("accident_reports", "reviewed_at", "TIMESTAMP"),
                    ("accident_reports", "reviewed_by_user_id", "INTEGER REFERENCES users(id)"),
                    ("occurrence_sheets", "reviewer_signature_data", "TEXT"),
                    ("occurrence_sheets", "submitted_at", "TIMESTAMP"),
                    ("occurrence_sheets", "reviewed_at", "TIMESTAMP"),
                    ("occurrence_sheets", "reviewed_by_user_id", "INTEGER REFERENCES users(id)"),
                    ("occurrence_entries", "informed_manager_time", "VARCHAR(10)"),
                    ("occurrence_entries", "informed_company_time", "VARCHAR(10)"),
                    ("occurrence_entries", "informed_client_time", "VARCHAR(10)"),
                    ("sites", "assignment_instructions", "TEXT"),
                ]
                for table, col, spec in form_alters:
                    if table_exists(cur_forms, table) and not column_exists(cur_forms, table, col):
                        try:
                            cur_forms.execute(f"ALTER TABLE {table} ADD COLUMN {col} {spec}")
                        except sqlite3.OperationalError:
                            pass
                if not table_exists(cur_forms, "site_instruction_acks"):
                    cur_forms.execute(
                        """CREATE TABLE site_instruction_acks (
                        id INTEGER PRIMARY KEY AUTOINCREMENT,
                        site_id INTEGER NOT NULL REFERENCES sites(id),
                        user_id INTEGER NOT NULL REFERENCES users(id),
                        guard_id INTEGER REFERENCES guards(id),
                        instructions_hash TEXT,
                        acknowledged_at TEXT DEFAULT CURRENT_TIMESTAMP
                        )"""
                    )
                    cur_forms.execute(
                        "CREATE INDEX IF NOT EXISTS ix_site_instruction_acks_site ON site_instruction_acks(site_id)"
                    )
                    cur_forms.execute(
                        "CREATE INDEX IF NOT EXISTS ix_site_instruction_acks_user ON site_instruction_acks(user_id)"
                    )
                if table_exists(cur_forms, "site_instruction_acks"):
                    # One acknowledgement row per staff member per instructions version.
                    cur_forms.execute(
                        """CREATE UNIQUE INDEX IF NOT EXISTS uq_site_instruction_ack_user_hash
                        ON site_instruction_acks(site_id, user_id, instructions_hash)"""
                    )
                c_forms.commit()
            finally:
                c_forms.close()
    except Exception as e:
        import logging

        logging.getLogger(__name__).warning("form fields / site instructions migration failed: %s", e)


if __name__ == "__main__":
    run()
