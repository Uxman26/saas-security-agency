"""Add companies.email_triggers_json (per-email on/off switches).

Revision ID: 20261206_email_triggers
Revises: 20261205_custom_receipts
Create Date: 2026-12-06
"""

from alembic import op
import sqlalchemy as sa


revision = "20261206_email_triggers"
down_revision = "20261205_custom_receipts"
branch_labels = None
depends_on = None


def upgrade() -> None:
    inspector = sa.inspect(op.get_bind())
    columns = {c["name"] for c in inspector.get_columns("companies")}
    if "email_triggers_json" not in columns:
        op.add_column("companies", sa.Column("email_triggers_json", sa.Text(), nullable=True))


def downgrade() -> None:
    inspector = sa.inspect(op.get_bind())
    columns = {c["name"] for c in inspector.get_columns("companies")}
    if "email_triggers_json" in columns:
        op.drop_column("companies", "email_triggers_json")
