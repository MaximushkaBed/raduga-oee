"""Личные учебные копии S01

Revision ID: 2c7e7aa60242
Revises: 0d4ac3f492d9
Create Date: 2026-11-30 09:13:48.146163

"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

from app.db.types import UTCDateTime

revision: str = "2c7e7aa60242"
down_revision: str | Sequence[str] | None = "0d4ac3f492d9"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    """Привязать каждую учебную сессию к собственным источнику и членству."""
    op.execute("SET LOCAL lock_timeout = '3s'")
    op.create_table(
        "demo_sessions",
        sa.Column("id", sa.String(length=36), nullable=False),
        sa.Column("owner_hash", sa.String(length=64), nullable=False),
        sa.Column("origin_slug", sa.String(length=64), nullable=True),
        sa.Column("return_shift_id", sa.String(length=36), nullable=True),
        sa.Column("workspace_id", sa.String(length=36), nullable=False),
        sa.Column("source_id", sa.String(length=36), nullable=False),
        sa.Column("membership_id", sa.String(length=36), nullable=False),
        sa.Column("dataset_version", sa.String(length=40), nullable=False),
        sa.Column("completed_steps", sa.Integer(), nullable=False),
        sa.Column("replaces_id", sa.String(length=36), nullable=True),
        sa.Column("expires_at", UTCDateTime(timezone=True), nullable=False),
        sa.CheckConstraint("completed_steps BETWEEN 0 AND 4", name="ck_demo_sessions_progress"),
        sa.CheckConstraint("return_shift_id IS NULL OR origin_slug IS NOT NULL", name="ck_demo_sessions_origin"),
        sa.ForeignKeyConstraint(
            ["origin_slug"],
            ["organizations.slug"],
        ),
        sa.ForeignKeyConstraint(
            ["workspace_id", "membership_id"],
            ["memberships.organization_id", "memberships.id"],
        ),
        sa.ForeignKeyConstraint(
            ["workspace_id", "source_id"],
            ["data_sources.organization_id", "data_sources.id"],
        ),
        sa.ForeignKeyConstraint(
            ["workspace_id"],
            ["organizations.id"],
        ),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("workspace_id"),
    )
    op.create_index(op.f("ix_demo_sessions_expires_at"), "demo_sessions", ["expires_at"], unique=False)
    op.create_index(op.f("ix_demo_sessions_owner_hash"), "demo_sessions", ["owner_hash"], unique=False)


def downgrade() -> None:
    """Запретить откат, который потеряет сведения о владельце учебной копии."""
    op.execute("SET LOCAL lock_timeout = '3s'")
    op.execute("LOCK TABLE demo_sessions IN ACCESS EXCLUSIVE MODE")
    if op.get_bind().scalar(sa.text("SELECT EXISTS (SELECT FROM demo_sessions)")):
        raise RuntimeError("Перед откатом архивируйте и очистите учебные сессии.")
    op.drop_index(op.f("ix_demo_sessions_owner_hash"), table_name="demo_sessions")
    op.drop_index(op.f("ix_demo_sessions_expires_at"), table_name="demo_sessions")
    op.drop_table("demo_sessions")
