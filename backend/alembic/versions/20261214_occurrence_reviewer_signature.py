"""Add reviewer_signature_data to occurrence_sheets.

Revision ID: 20261214_occ_review_sig
Revises: 20261214_user_company_tz
Create Date: 2026-12-14
"""

from alembic import op
import sqlalchemy as sa


revision = "20261214_occ_review_sig"
down_revision = "20261214_user_company_tz"
branch_labels = None
depends_on = None

_TABLE = "occurrence_sheets"
_COLUMN = "reviewer_signature_data"


def upgrade() -> None:
    inspector = sa.inspect(op.get_bind())
    if not inspector.has_table(_TABLE):
        raise RuntimeError(f"Required table {_TABLE!r} is missing")
    if _COLUMN not in {c["name"] for c in inspector.get_columns(_TABLE)}:
        op.add_column(_TABLE, sa.Column(_COLUMN, sa.Text(), nullable=True))


def downgrade() -> None:
    inspector = sa.inspect(op.get_bind())
    if inspector.has_table(_TABLE) and _COLUMN in {c["name"] for c in inspector.get_columns(_TABLE)}:
        op.drop_column(_TABLE, _COLUMN)
