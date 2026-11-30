"""Индексы подстрок и русских словоформ для производственных свидетельств

Revision ID: 9041983d5955
Revises: 61c99e28b7bb
Create Date: 2026-11-30 11:03:38.692938

"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

# revision identifiers, used by Alembic.
revision: str = "9041983d5955"
down_revision: str | Sequence[str] | None = "61c99e28b7bb"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    """Создать индексы для существующих и новых свидетельств."""
    op.execute("SET LOCAL lock_timeout = '3s'")
    op.execute("CREATE EXTENSION IF NOT EXISTS pg_trgm WITH SCHEMA public")
    op.create_index(
        "ix_shifts_message_fts",
        "controller_messages",
        [sa.literal_column("to_tsvector('russian'::regconfig, message)")],
        unique=False,
        postgresql_using="gin",
    )
    op.create_index(
        "ix_shifts_message_substring",
        "controller_messages",
        [sa.literal_column("lower(message)").label("search_text")],
        unique=False,
        postgresql_using="gin",
        postgresql_ops={"search_text": "public.gin_trgm_ops"},
    )
    op.create_index(
        "ix_investigations_comment_fts",
        "master_notes",
        [sa.literal_column("to_tsvector('russian'::regconfig, comment)")],
        unique=False,
        postgresql_using="gin",
    )
    op.create_index(
        "ix_investigations_comment_substring",
        "master_notes",
        [sa.literal_column("lower(comment)").label("search_text")],
        unique=False,
        postgresql_using="gin",
        postgresql_ops={"search_text": "public.gin_trgm_ops"},
    )


def downgrade() -> None:
    """Убрать индексы приложения, сохранив общее для базы расширение."""
    op.execute("SET LOCAL lock_timeout = '3s'")
    op.drop_index(
        "ix_investigations_comment_substring",
        table_name="master_notes",
        postgresql_using="gin",
        postgresql_ops={"search_text": "public.gin_trgm_ops"},
    )
    op.drop_index("ix_investigations_comment_fts", table_name="master_notes", postgresql_using="gin")
    op.drop_index(
        "ix_shifts_message_substring",
        table_name="controller_messages",
        postgresql_using="gin",
        postgresql_ops={"search_text": "public.gin_trgm_ops"},
    )
    op.drop_index("ix_shifts_message_fts", table_name="controller_messages", postgresql_using="gin")
