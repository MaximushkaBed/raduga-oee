"""Переходы ремонта по подтверждённой версии решения

Revision ID: 047a381f71b6
Revises: 09969e0f5b65
Create Date: 2026-12-01 02:17:50.344125

"""

from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


# revision identifiers, used by Alembic.
revision: str = "047a381f71b6"
down_revision: Union[str, Sequence[str], None] = "09969e0f5b65"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    """Создаёт пустую историю для уже существующих решений."""
    op.create_table(
        "repair_steps",
        sa.Column("event_id", sa.String(length=36), nullable=False),
        sa.Column("decision_revision", sa.Integer(), nullable=False),
        sa.Column("version", sa.Integer(), nullable=False),
        sa.Column("actor_id", sa.String(length=36), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("result", sa.String(length=1000), nullable=True),
        sa.Column("request_key", sa.String(length=128), nullable=False),
        sa.CheckConstraint(
            "(version = 3 AND result IS NOT NULL AND length(trim(result)) > 0) OR (version < 3 AND result IS NULL)",
            name="ck_repair_steps_result",
        ),
        sa.CheckConstraint("version BETWEEN 1 AND 3", name="ck_repair_steps_version"),
        sa.ForeignKeyConstraint(
            ["actor_id"],
            ["users.id"],
        ),
        sa.ForeignKeyConstraint(
            ["event_id", "decision_revision"],
            ["master_decisions.event_id", "master_decisions.revision"],
            name="fk_repair_steps_decision",
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("event_id", "decision_revision", "version"),
        sa.UniqueConstraint("event_id", "actor_id", "request_key", name="uq_repair_steps_request"),
    )


def downgrade() -> None:
    """Допускает откат до первого назначения ремонта."""
    op.execute("SET LOCAL lock_timeout = '3s'")
    op.execute("LOCK TABLE repair_steps IN ACCESS EXCLUSIVE MODE")
    if op.get_bind().scalar(sa.text("SELECT EXISTS (SELECT 1 FROM repair_steps)")):
        raise RuntimeError("Откат удалит сохранённые поручения. Восстановите предыдущую резервную копию.")
    op.drop_table("repair_steps")
