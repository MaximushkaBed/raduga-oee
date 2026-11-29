"""Версия телеметрии смены для восстановления живого обзора."""

import sqlalchemy as sa
from alembic import op

revision = "5466c1fae08f"
down_revision = "a7bb76a372d9"
branch_labels = None
depends_on = None


def upgrade() -> None:
    """Первый снимок уже существующей смены начинается с версии 0."""
    op.add_column("shifts", sa.Column("telemetry_revision", sa.BigInteger(), server_default="0", nullable=False))


def downgrade() -> None:
    """Удаляет счётчик подписки. Производственные записи остаются доступными прежней версии API."""
    op.drop_column("shifts", "telemetry_revision")
