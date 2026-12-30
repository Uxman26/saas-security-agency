"""Track mobile push delivery on app_notifications.

Adds ``push_sent_at`` and ``push_attempts`` so a push that could not be delivered at
creation time (no device token yet, FCM unavailable) is retried instead of being lost
behind the inbox-row dedupe. Existing rows are backfilled as delivered.

Revision ID: 20261221_notif_push
Revises: 20261216_report_two_stage
Create Date: 2026-12-21
"""

from alembic import op
import sqlalchemy as sa


revision = "20261221_notif_push"
down_revision = "20261216_report_two_stage"
branch_labels = None
depends_on = None


def upgrade() -> None:
    bind = op.get_bind()
    inspector = sa.inspect(bind)
    if not inspector.has_table("app_notifications"):
        raise RuntimeError("Required table 'app_notifications' is missing")
    existing = {c["name"] for c in inspector.get_columns("app_notifications")}
    if "push_sent_at" not in existing:
        op.add_column(
            "app_notifications",
            sa.Column("push_sent_at", sa.DateTime(timezone=True), nullable=True),
        )
        op.execute(
            "UPDATE app_notifications SET push_sent_at = COALESCE(created_at, CURRENT_TIMESTAMP)"
        )
    if "push_attempts" not in existing:
        op.add_column(
            "app_notifications",
            sa.Column("push_attempts", sa.Integer(), nullable=False, server_default="0"),
        )


def downgrade() -> None:
    bind = op.get_bind()
    existing = {c["name"] for c in sa.inspect(bind).get_columns("app_notifications")}
    if "push_attempts" in existing:
        op.drop_column("app_notifications", "push_attempts")
    if "push_sent_at" in existing:
        op.drop_column("app_notifications", "push_sent_at")
