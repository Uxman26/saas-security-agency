"""Add companies.imap_server / imap_port / imap_sent_folder / smtp_save_to_sent.

SMTP only submits a message; it never writes to the sender's mailbox, so emails sent by
ControlOps never appeared in the Sent folder of Apple Mail, Spark or webmail. These columns
configure the IMAP upload that files a copy there after each successful send. Existing
tenants get the feature on by default; host/port/folder stay blank and are worked out from
the SMTP host.

Revision ID: 20261214_sent_copy
Revises: 20261214_occ_workflow
Create Date: 2026-12-14
"""

from alembic import op
import sqlalchemy as sa


revision = "20261214_sent_copy"
down_revision = "20261214_occ_workflow"
branch_labels = None
depends_on = None

_COLUMNS = ("imap_server", "imap_port", "imap_sent_folder", "smtp_save_to_sent")


def upgrade() -> None:
    bind = op.get_bind()
    inspector = sa.inspect(bind)
    if not inspector.has_table("companies"):
        raise RuntimeError("Required table 'companies' is missing")
    existing = {c["name"] for c in inspector.get_columns("companies")}
    if "imap_server" not in existing:
        op.add_column("companies", sa.Column("imap_server", sa.String(length=255), nullable=True))
    if "imap_port" not in existing:
        op.add_column("companies", sa.Column("imap_port", sa.Integer(), nullable=True))
    if "imap_sent_folder" not in existing:
        op.add_column("companies", sa.Column("imap_sent_folder", sa.String(length=255), nullable=True))
    if "smtp_save_to_sent" not in existing:
        op.add_column(
            "companies",
            sa.Column("smtp_save_to_sent", sa.Boolean(), nullable=False, server_default=sa.true()),
        )


def downgrade() -> None:
    inspector = sa.inspect(op.get_bind())
    existing = {c["name"] for c in inspector.get_columns("companies")}
    for name in reversed(_COLUMNS):
        if name in existing:
            op.drop_column("companies", name)
