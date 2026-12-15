"""Add action_taken and reviewer_signature_data to incidents and accident_reports.

Revision ID: 20261214_report_review_sig
Revises: 20261210_smtp_cc_email
Create Date: 2026-12-14
"""

from alembic import op
import sqlalchemy as sa


revision = "20261214_report_review_sig"
down_revision = "20261210_smtp_cc_email"
branch_labels = None
depends_on = None


_COLUMNS = (
    ("incidents", sa.Column("action_taken", sa.Text(), nullable=True)),
    ("incidents", sa.Column("reviewer_signature_data", sa.Text(), nullable=True)),
    ("accident_reports", sa.Column("action_taken", sa.Text(), nullable=True)),
    ("accident_reports", sa.Column("reviewer_signature_data", sa.Text(), nullable=True)),
)


def upgrade() -> None:
    bind = op.get_bind()
    for table, column in _COLUMNS:
        inspector = sa.inspect(bind)
        if not inspector.has_table(table):
            raise RuntimeError(f"Required table {table!r} is missing")
        existing = {item["name"] for item in inspector.get_columns(table)}
        if column.name not in existing:
            op.add_column(table, column)


def downgrade() -> None:
    bind = op.get_bind()
    for table, column in reversed(_COLUMNS):
        inspector = sa.inspect(bind)
        if inspector.has_table(table):
            existing = {item["name"] for item in inspector.get_columns(table)}
            if column.name in existing:
                op.drop_column(table, column.name)
