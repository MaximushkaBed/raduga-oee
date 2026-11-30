"""Отбор архивных строк одной смены для эмулятора

Revision ID: 09969e0f5b65
Revises: 9041983d5955
Create Date: 2026-11-30 11:34:43.736640

"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

# revision identifiers, used by Alembic.
revision: str = "09969e0f5b65"
down_revision: str | Sequence[str] | None = "9041983d5955"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    """Построить индекс для уже принятых и новых CSV без изменения содержимого архива."""
    op.execute("SET LOCAL lock_timeout = '3s'")
    whitespace = (
        r"\0009\000A\000B\000C\000D\001C\001D\001E\001F\0020\0085\00A0\1680\2000\2001"
        r"\2002\2003\2004\2005\2006\2007\2008\2009\200A\2028\2029\202F\205F\3000"
    )
    op.create_index(
        "ix_raw_records_csv_shift",
        "raw_records",
        [
            "source_id",
            sa.literal_column(f"btrim(payload ->> 'machine_id', unistr('{whitespace}'))"),
            sa.literal_column(f"btrim(payload ->> 'shift_id', unistr('{whitespace}'))"),
        ],
        postgresql_where=sa.text("batch_id IS NOT NULL"),
    )


def downgrade() -> None:
    """Удалить только индекс отбора смены."""
    op.execute("SET LOCAL lock_timeout = '3s'")
    op.drop_index("ix_raw_records_csv_shift", table_name="raw_records")
