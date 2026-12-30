"""Occurrence sheet two-stage workflow and per-party "informed at" times.

Adds submitted_at / reviewed_at / reviewed_by_user_id to occurrence_sheets and
informed_{manager,company,client}_time to occurrence_entries. No backfill: sheets filed
before the workflow existed keep NULL and are treated as already submitted.

Revision ID: 20261214_occ_workflow
Revises: 20261214_occ_review_sig
Create Date: 2026-12-14
"""

from alembic import op
import sqlalchemy as sa


revision = "20261214_occ_workflow"
down_revision = "20261214_occ_review_sig"
branch_labels = None
depends_on = None

_COLUMNS = (
    ("occurrence_sheets", lambda: sa.Column("submitted_at", sa.DateTime(timezone=True), nullable=True)),
    ("occurrence_sheets", lambda: sa.Column("reviewed_at", sa.DateTime(timezone=True), nullable=True)),
    (
        "occurrence_sheets",
        lambda: sa.Column("reviewed_by_user_id", sa.Integer(), sa.ForeignKey("users.id"), nullable=True),
    ),
    ("occurrence_entries", lambda: sa.Column("informed_manager_time", sa.String(10), nullable=True)),
    ("occurrence_entries", lambda: sa.Column("informed_company_time", sa.String(10), nullable=True)),
    ("occurrence_entries", lambda: sa.Column("informed_client_time", sa.String(10), nullable=True)),
)


def upgrade() -> None:
    bind = op.get_bind()
    for table, make in _COLUMNS:
        inspector = sa.inspect(bind)
        if not inspector.has_table(table):
            raise RuntimeError(f"Required table {table!r} is missing")
        column = make()
        if column.name not in {c["name"] for c in inspector.get_columns(table)}:
            op.add_column(table, column)


def downgrade() -> None:
    bind = op.get_bind()
    for table, make in reversed(_COLUMNS):
        inspector = sa.inspect(bind)
        name = make().name
        if inspector.has_table(table) and name in {c["name"] for c in inspector.get_columns(table)}:
            op.drop_column(table, name)
