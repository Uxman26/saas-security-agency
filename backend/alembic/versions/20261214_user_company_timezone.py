"""Add users.timezone and companies.timezone (IANA names, NULL until reported).

No backfill: accounts are not silently assigned a region. Devices report their own zone.

Revision ID: 20261214_user_company_tz
Revises: 20261214_report_review_sig
Create Date: 2026-12-14
"""

from alembic import op
import sqlalchemy as sa


revision = "20261214_user_company_tz"
down_revision = "20261214_report_review_sig"
branch_labels = None
depends_on = None

_TABLES = ("users", "companies")


def upgrade() -> None:
    bind = op.get_bind()
    for table in _TABLES:
        inspector = sa.inspect(bind)
        if not inspector.has_table(table):
            raise RuntimeError(f"Required table {table!r} is missing")
        existing = {c["name"] for c in inspector.get_columns(table)}
        if "timezone" not in existing:
            op.add_column(table, sa.Column("timezone", sa.String(length=64), nullable=True))


def downgrade() -> None:
    bind = op.get_bind()
    for table in reversed(_TABLES):
        inspector = sa.inspect(bind)
        if inspector.has_table(table):
            existing = {c["name"] for c in inspector.get_columns(table)}
            if "timezone" in existing:
                op.drop_column(table, "timezone")
