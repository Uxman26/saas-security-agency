"""Occurrence sheet revisions: occurrence_sheets.revision + occurrence_sheet_revisions.

The report stays editable after the staff member submits it for the manager, so each change
now keeps the state it replaces, and the manager signs a specific revision.

Revision ID: 20261214_occ_revisions
Revises: 20261214_sent_copy
Create Date: 2026-12-14
"""

from alembic import op
import sqlalchemy as sa


revision = "20261214_occ_revisions"
down_revision = "20261214_sent_copy"
branch_labels = None
depends_on = None


def upgrade() -> None:
    bind = op.get_bind()
    inspector = sa.inspect(bind)
    if not inspector.has_table("occurrence_sheets"):
        raise RuntimeError("Required table 'occurrence_sheets' is missing")
    cols = {c["name"] for c in inspector.get_columns("occurrence_sheets")}
    if "revision" not in cols:
        op.add_column(
            "occurrence_sheets",
            sa.Column("revision", sa.Integer(), nullable=False, server_default="1"),
        )
    if not inspector.has_table("occurrence_sheet_revisions"):
        op.create_table(
            "occurrence_sheet_revisions",
            sa.Column("id", sa.Integer(), primary_key=True),
            sa.Column("sheet_id", sa.Integer(), sa.ForeignKey("occurrence_sheets.id", ondelete="CASCADE"), nullable=False),
            sa.Column("company_id", sa.Integer(), sa.ForeignKey("companies.id"), nullable=False),
            sa.Column("revision", sa.Integer(), nullable=False),
            sa.Column("action", sa.String(), nullable=False),
            sa.Column("user_id", sa.Integer(), sa.ForeignKey("users.id"), nullable=True),
            sa.Column("snapshot_json", sa.Text(), nullable=False),
            sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now()),
        )
        op.create_index("ix_occurrence_sheet_revisions_sheet_id", "occurrence_sheet_revisions", ["sheet_id"])
        op.create_index("ix_occurrence_sheet_revisions_company_id", "occurrence_sheet_revisions", ["company_id"])


def downgrade() -> None:
    inspector = sa.inspect(op.get_bind())
    if inspector.has_table("occurrence_sheet_revisions"):
        op.drop_table("occurrence_sheet_revisions")
    cols = {c["name"] for c in inspector.get_columns("occurrence_sheets")}
    if "revision" in cols:
        op.drop_column("occurrence_sheets", "revision")
