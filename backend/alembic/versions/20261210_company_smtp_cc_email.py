"""Add companies.smtp_cc_email (the company's own address, copied on invoice emails).

Revision ID: 20261210_smtp_cc_email
Revises: 20261208_custom_receipt_fields
Create Date: 2026-12-10
"""

from alembic import op
import sqlalchemy as sa


revision = "20261210_smtp_cc_email"
down_revision = "20261208_custom_receipt_fields"
branch_labels = None
depends_on = None


def upgrade() -> None:
    inspector = sa.inspect(op.get_bind())
    columns = {c["name"] for c in inspector.get_columns("companies")}
    if "smtp_cc_email" not in columns:
        op.add_column("companies", sa.Column("smtp_cc_email", sa.String(length=254), nullable=True))


def downgrade() -> None:
    inspector = sa.inspect(op.get_bind())
    columns = {c["name"] for c in inspector.get_columns("companies")}
    if "smtp_cc_email" in columns:
        op.drop_column("companies", "smtp_cc_email")
