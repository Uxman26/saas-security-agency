"""Incident / Accident two-stage workflow (staff submit, manager review).

Adds submitted_at, reviewed_at and reviewed_by_user_id to incidents and accident_reports,
and the per-service "informed at" times on incidents (idempotent: the dev migrator may
already have added them). No backfill: existing rows keep their status.

Revision ID: 20261216_report_two_stage
Revises: 20261214_occ_revisions
Create Date: 2026-12-16
"""

from alembic import op
import sqlalchemy as sa


revision = "20261216_report_two_stage"
down_revision = "20261214_occ_revisions"
branch_labels = None
depends_on = None


def _columns():
    cols = []
    for table in ("incidents", "accident_reports"):
        cols.append((table, sa.Column("submitted_at", sa.DateTime(timezone=True), nullable=True)))
        cols.append((table, sa.Column("reviewed_at", sa.DateTime(timezone=True), nullable=True)))
        cols.append((table, sa.Column("reviewed_by_user_id", sa.Integer(), nullable=True)))
    for name in ("police_time_informed", "ambulance_time_informed", "fire_brigade_time_informed"):
        cols.append(("incidents", sa.Column(name, sa.String(10), nullable=True)))
    return cols


def upgrade() -> None:
    bind = op.get_bind()
    for table, column in _columns():
        inspector = sa.inspect(bind)
        if not inspector.has_table(table):
            raise RuntimeError(f"Required table {table!r} is missing")
        existing = {item["name"] for item in inspector.get_columns(table)}
        if column.name not in existing:
            op.add_column(table, column)
            if column.name == "reviewed_by_user_id":
                # SQLite cannot add a constraint to an existing table; the ORM still
                # enforces the relationship there.
                if bind.dialect.name != "sqlite":
                    op.create_foreign_key(
                        f"fk_{table}_reviewed_by_user_id", table, "users", ["reviewed_by_user_id"], ["id"]
                    )


def downgrade() -> None:
    bind = op.get_bind()
    for table, column in reversed(_columns()):
        inspector = sa.inspect(bind)
        if inspector.has_table(table):
            existing = {item["name"] for item in inspector.get_columns(table)}
            if column.name in existing:
                if column.name == "reviewed_by_user_id" and bind.dialect.name != "sqlite":
                    op.drop_constraint(f"fk_{table}_reviewed_by_user_id", table, type_="foreignkey")
                with op.batch_alter_table(table) as batch:
                    batch.drop_column(column.name)
