"""Роли и отзыв предложений сотрудников

Revision ID: 0d4ac3f492d9
Revises: 5466c1fae08f
Create Date: 2026-11-30 08:59:08.195725

"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

from app.db.types import UTCDateTime

revision: str = "0d4ac3f492d9"
down_revision: str | Sequence[str] | None = "5466c1fae08f"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    """Сохранить роли, отзыв и известную на момент подачи версию решения."""
    op.execute("SET LOCAL lock_timeout = '3s'")
    op.add_column("human_proposals", sa.Column("author_roles", sa.JSON(none_as_null=True), nullable=True))
    op.add_column("human_proposals", sa.Column("withdrawn_at", UTCDateTime(timezone=True), nullable=True))
    op.add_column(
        "human_proposals", sa.Column("decision_revision", sa.Integer(), server_default=sa.text("0"), nullable=False)
    )
    op.execute("""UPDATE human_proposals p SET decision_revision = (
        SELECT COALESCE(MAX(d.revision), 0) FROM master_decisions d
        WHERE d.event_id = p.event_id AND d.created_at <= p.created_at
    )""")


def downgrade() -> None:
    """Перед удалением истории отзыва и ролей требуется архив."""
    op.execute("SET LOCAL lock_timeout = '3s'")
    op.execute("LOCK TABLE human_proposals IN ACCESS EXCLUSIVE MODE")
    if op.get_bind().scalar(
        sa.text(
            "SELECT EXISTS (SELECT FROM human_proposals WHERE withdrawn_at IS NOT NULL OR author_roles IS NOT NULL)"
        )
    ):
        raise RuntimeError(
            "Перед откатом архивируйте новые записи human_proposals и освободите их от данных новой версии."
        )
    op.drop_column("human_proposals", "decision_revision")
    op.drop_column("human_proposals", "withdrawn_at")
    op.drop_column("human_proposals", "author_roles")
