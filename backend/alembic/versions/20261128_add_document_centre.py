"""Add Document Centre tables (Documents & Forms).

Revision ID: 20261128_document_centre
Revises: 20261127_site_instructions
Create Date: 2026-11-28
"""

from alembic import op
import sqlalchemy as sa


revision = "20261128_document_centre"
down_revision = "20261127_site_instructions"
branch_labels = None
depends_on = None


_TABLES = (
    "centre_documents",
    "centre_document_assignments",
    "centre_document_submissions",
    "centre_document_versions",
)


def upgrade() -> None:
    # The models are the source of truth; startup's create_all may already have made these.
    from app.models import Base  # noqa: WPS433

    bind = op.get_bind()
    inspector = sa.inspect(bind)
    tables = [Base.metadata.tables[name] for name in _TABLES if not inspector.has_table(name)]
    if tables:
        Base.metadata.create_all(bind=bind, tables=tables)


def downgrade() -> None:
    bind = op.get_bind()
    inspector = sa.inspect(bind)
    for name in reversed(_TABLES):
        if inspector.has_table(name):
            op.drop_table(name)
