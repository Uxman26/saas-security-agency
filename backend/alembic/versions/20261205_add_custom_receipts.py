"""Add custom_receipts (hand-made payment receipts).

Revision ID: 20261205_custom_receipts
Revises: 20261128_document_centre
Create Date: 2026-12-05
"""

from alembic import op
import sqlalchemy as sa


revision = "20261205_custom_receipts"
down_revision = "20261128_document_centre"
branch_labels = None
depends_on = None


def upgrade() -> None:
    # The model is the source of truth; startup's create_all may already have made it.
    from app.models import Base  # noqa: WPS433

    bind = op.get_bind()
    if not sa.inspect(bind).has_table("custom_receipts"):
        Base.metadata.create_all(bind=bind, tables=[Base.metadata.tables["custom_receipts"]])


def downgrade() -> None:
    bind = op.get_bind()
    if sa.inspect(bind).has_table("custom_receipts"):
        op.drop_table("custom_receipts")
