"""История проверок прогноза по версиям факта

Revision ID: 61c99e28b7bb
Revises: 2c7e7aa60242
Create Date: 2026-11-30 10:46:04.021198

"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

# revision identifiers, used by Alembic.
revision: str = "61c99e28b7bb"
down_revision: str | Sequence[str] | None = "2c7e7aa60242"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    """Прежние результаты остаются первой оценкой без восстановленной задним числом версии факта."""
    op.execute("SET LOCAL lock_timeout = '3s'")
    op.add_column("forecast_evaluations", sa.Column("revision", sa.Integer(), server_default="1", nullable=False))
    op.add_column("forecast_evaluations", sa.Column("actual_shift_id", sa.String(length=36), nullable=True))
    op.add_column("forecast_evaluations", sa.Column("actual_revision", sa.BigInteger(), nullable=True))
    op.create_check_constraint(
        "ck_forecast_evaluation_fact",
        "forecast_evaluations",
        "(actual_shift_id IS NULL) = (actual_revision IS NULL) AND actual_revision >= 0",
    )
    op.create_check_constraint("ck_forecast_evaluation_revision", "forecast_evaluations", "revision > 0")
    op.drop_constraint(op.f("forecast_evaluations_forecast_id_key"), "forecast_evaluations", type_="unique")
    op.create_unique_constraint(
        "uq_forecast_evaluation_fact", "forecast_evaluations", ["forecast_id", "actual_shift_id", "actual_revision"]
    )
    op.create_unique_constraint("uq_forecast_evaluation_revision", "forecast_evaluations", ["forecast_id", "revision"])
    op.create_foreign_key("fk_forecast_evaluation_shift", "forecast_evaluations", "shifts", ["actual_shift_id"], ["id"])


def downgrade() -> None:
    """Остановить откат до потери сохранённой версии факта или истории проверок."""
    op.execute("SET LOCAL lock_timeout = '3s'")
    op.execute("LOCK TABLE forecast_evaluations IN ACCESS EXCLUSIVE MODE")
    if op.get_bind().scalar(
        sa.text("SELECT EXISTS (SELECT FROM forecast_evaluations WHERE actual_revision IS NOT NULL OR revision <> 1)")
    ):
        raise RuntimeError("Откат удалит версии оценок прогноза. Восстановите резервную копию.")
    op.drop_constraint("ck_forecast_evaluation_fact", "forecast_evaluations", type_="check")
    op.drop_constraint("ck_forecast_evaluation_revision", "forecast_evaluations", type_="check")
    op.drop_constraint("fk_forecast_evaluation_shift", "forecast_evaluations", type_="foreignkey")
    op.drop_constraint("uq_forecast_evaluation_revision", "forecast_evaluations", type_="unique")
    op.drop_constraint("uq_forecast_evaluation_fact", "forecast_evaluations", type_="unique")
    op.create_unique_constraint(
        op.f("forecast_evaluations_forecast_id_key"),
        "forecast_evaluations",
        ["forecast_id"],
        postgresql_nulls_not_distinct=False,
    )
    op.drop_column("forecast_evaluations", "actual_revision")
    op.drop_column("forecast_evaluations", "actual_shift_id")
    op.drop_column("forecast_evaluations", "revision")
