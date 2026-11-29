"""Серия неудачных шагов принадлежит прогону и переживает смену исполнителя."""

import sqlalchemy as sa
from alembic import op

revision = "1e68b291a57c"
down_revision = "40c81331c386"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("SET LOCAL lock_timeout = '3s'")
    op.add_column(
        "simulation_runs", sa.Column("consecutive_tick_failures", sa.Integer(), nullable=False, server_default="0")
    )
    op.create_check_constraint("ck_simulation_runs_tick_failures", "simulation_runs", "consecutive_tick_failures >= 0")


def downgrade() -> None:
    op.execute("SET LOCAL lock_timeout = '3s'")
    op.drop_constraint("ck_simulation_runs_tick_failures", "simulation_runs", type_="check")
    op.drop_column("simulation_runs", "consecutive_tick_failures")
