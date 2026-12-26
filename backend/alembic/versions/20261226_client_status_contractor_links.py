"""Client status, contractor-billed invoices, and contractor / client on expenses.

Revision ID: 20261226_client_contractor
Revises: 20261221_notif_push
Create Date: 2026-12-26
"""

from alembic import op
import sqlalchemy as sa


revision = "20261226_client_contractor"
down_revision = "20261221_notif_push"
branch_labels = None
depends_on = None

_COLUMNS = (
    ("clients", "status", lambda: sa.Column("status", sa.String(), nullable=True)),
    (
        "invoices",
        "billed_contractor_id",
        lambda: sa.Column("billed_contractor_id", sa.Uuid(as_uuid=True), sa.ForeignKey("contractors.id"), nullable=True),
    ),
    (
        "expenses",
        "contractor_id",
        lambda: sa.Column("contractor_id", sa.Uuid(as_uuid=True), sa.ForeignKey("contractors.id"), nullable=True),
    ),
    (
        "expenses",
        "client_id",
        lambda: sa.Column("client_id", sa.Integer(), sa.ForeignKey("clients.id"), nullable=True),
    ),
)


def upgrade() -> None:
    inspector = sa.inspect(op.get_bind())
    for table, name, column in _COLUMNS:
        if name in {c["name"] for c in inspector.get_columns(table)}:
            continue
        op.add_column(table, column())
        if table != "clients":
            op.create_index(f"ix_{table}_{name}", table, [name])


def downgrade() -> None:
    inspector = sa.inspect(op.get_bind())
    for table, name, _column in reversed(_COLUMNS):
        if name not in {c["name"] for c in inspector.get_columns(table)}:
            continue
        if table != "clients":
            op.drop_index(f"ix_{table}_{name}", table_name=table)
        op.drop_column(table, name)
