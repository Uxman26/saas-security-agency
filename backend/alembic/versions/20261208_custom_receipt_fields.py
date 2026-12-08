"""Custom receipts: VAT, status, part payments, due date, bank account, own number.

Adds whatever column the CustomReceipt model has that the table lacks, so the
model stays the source of truth (startup's migrate_db does the same).

Revision ID: 20261208_custom_receipt_fields
Revises: 20261206_email_triggers
Create Date: 2026-12-08
"""

from alembic import op
import sqlalchemy as sa


revision = "20261208_custom_receipt_fields"
down_revision = "20261206_email_triggers"
branch_labels = None
depends_on = None


def upgrade() -> None:
    from app.models import CustomReceipt  # noqa: WPS433

    bind = op.get_bind()
    insp = sa.inspect(bind)
    if not insp.has_table("custom_receipts"):
        return
    have = {c["name"] for c in insp.get_columns("custom_receipts")}
    for col in CustomReceipt.__table__.columns:
        if col.name not in have:
            op.add_column("custom_receipts", sa.Column(col.name, col.type, nullable=True))


def downgrade() -> None:
    pass
