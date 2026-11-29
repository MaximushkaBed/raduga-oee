"""Предложения сотрудников о причине остановки

Revision ID: a7bb76a372d9
Revises: 1e68b291a57c
Create Date: 2026-11-29 22:21:16.507072

"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

from app.db.types import UTCDateTime

revision: str = "a7bb76a372d9"
down_revision: str | Sequence[str] | None = "1e68b291a57c"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    """Создать таблицу со ссылками на событие и автора."""
    op.execute("SET LOCAL lock_timeout = '3s'")
    op.create_table(
        "human_proposals",
        sa.Column("id", sa.String(length=36), nullable=False),
        sa.Column("event_id", sa.String(length=36), nullable=False),
        sa.Column("author_user_id", sa.String(length=36), nullable=False),
        sa.Column("category", sa.String(length=32), nullable=False),
        sa.Column("comment", sa.Text(), nullable=True),
        sa.Column("evidence", sa.JSON(), nullable=False),
        sa.Column("idempotency_key", sa.String(length=128), nullable=True),
        sa.Column("created_at", UTCDateTime(timezone=True), nullable=False),
        sa.CheckConstraint(
            "category IN ('failure','changeover','material_wait','other')", name="ck_human_proposals_category"
        ),
        sa.ForeignKeyConstraint(
            ["author_user_id"],
            ["users.id"],
        ),
        sa.ForeignKeyConstraint(
            ["event_id"],
            ["stop_events.id"],
        ),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("event_id", "author_user_id", "idempotency_key", name="uq_human_proposals_request"),
    )


def downgrade() -> None:
    """Удалить пустую таблицу; откат с сохранёнными предложениями требует предварительного архива."""
    op.execute("SET LOCAL lock_timeout = '3s'")
    op.execute("LOCK TABLE human_proposals IN ACCESS EXCLUSIVE MODE")
    if op.get_bind().scalar(sa.text("SELECT EXISTS (SELECT 1 FROM human_proposals)")):
        raise RuntimeError("Перед откатом архивируйте предложения сотрудников и освободите таблицу human_proposals.")
    op.drop_table("human_proposals")
