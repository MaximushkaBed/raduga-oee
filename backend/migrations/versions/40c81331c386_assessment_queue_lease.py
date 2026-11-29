"""Очередь оценок причины в cause_assessments: попытки и аренда исполнителя (ADR-0015).

Revision ID: 40c81331c386
Revises: 8d41ad0b62ce
Create Date: 2026-11-29 21:00:33.084526
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

import app.db.types

revision: str = "40c81331c386"
down_revision: str | Sequence[str] | None = "8d41ad0b62ce"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    if op.get_bind().dialect.name == "postgresql":
        op.execute("SET LOCAL lock_timeout = '3s'")
    # Идущие анализы прежней версии принадлежат BackgroundTasks старого процесса API. Новый исполнитель
    # не должен повторно вызвать для них модель, а поздний ответ старого процесса пишет только
    # в running — поэтому такие оценки честно закрываются как прерванные.
    op.execute(
        """UPDATE cause_assessments
              SET status = 'error', error_code = 'interrupted', finished_at = now(),
                  error_message = 'Анализ прерван обновлением сервера. Запустите повторно.'
            WHERE status = 'running'"""
    )
    op.add_column("cause_assessments", sa.Column("input_snapshot", sa.JSON(), nullable=True))
    op.add_column("cause_assessments", sa.Column("attempts", sa.Integer(), server_default="0", nullable=False))
    op.add_column("cause_assessments", sa.Column("lease_token", sa.String(length=36), nullable=True))
    op.add_column("cause_assessments", sa.Column("lease_until", app.db.types.UTCDateTime(timezone=True), nullable=True))
    op.create_check_constraint(
        "ck_cause_assessments_input", "cause_assessments", "status <> 'running' OR input_snapshot IS NOT NULL"
    )
    op.create_check_constraint("ck_cause_assessments_attempts", "cause_assessments", "attempts >= 0")
    op.create_check_constraint(
        "ck_cause_assessments_lease", "cause_assessments", "lease_token IS NULL OR lease_until IS NOT NULL"
    )
    op.create_index(
        "uq_cause_assessments_one_running",
        "cause_assessments",
        ["event_id"],
        unique=True,
        postgresql_where=sa.text("status = 'running'"),
    )


def downgrade() -> None:
    if op.get_bind().dialect.name == "postgresql":
        op.execute("SET LOCAL lock_timeout = '3s'")
    # До удаления снимка и аренды ждём обработки всех подтверждённых запросов.
    # Блокировка исключает постановку новой оценки между проверкой и изменением схемы.
    op.execute("LOCK TABLE cause_assessments IN ACCESS EXCLUSIVE MODE")
    if op.get_bind().scalar(sa.text("SELECT EXISTS (SELECT 1 FROM cause_assessments WHERE status = 'running')")):
        raise RuntimeError("Остановите приём новых оценок и дождитесь завершения очереди перед откатом.")
    op.drop_constraint("ck_cause_assessments_input", "cause_assessments", type_="check")
    op.drop_index("uq_cause_assessments_one_running", table_name="cause_assessments")
    op.drop_constraint("ck_cause_assessments_lease", "cause_assessments", type_="check")
    op.drop_constraint("ck_cause_assessments_attempts", "cause_assessments", type_="check")
    op.drop_column("cause_assessments", "lease_until")
    op.drop_column("cause_assessments", "lease_token")
    op.drop_column("cause_assessments", "attempts")
    op.drop_column("cause_assessments", "input_snapshot")
