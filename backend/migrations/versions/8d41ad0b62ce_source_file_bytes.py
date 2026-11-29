"""Разделить проверенные исходные байты CSV и текст прежних файлов без подтверждённого оригинала."""

import codecs
import hashlib
from collections import defaultdict, deque

import sqlalchemy as sa
from alembic import op

revision = "8d41ad0b62ce"
down_revision = "da71c08b4f21"
branch_labels = None
depends_on = None

ARCHIVE_CHECK = "ck_source_files_archive_content"
files = sa.table(
    "source_files",
    sa.column("id", sa.String),
    sa.column("sha256", sa.String),
    sa.column("batch_id", sa.String),
    sa.column("filename", sa.String),
    sa.column("position", sa.Integer),
    sa.column("legacy_text", sa.Text),
    sa.column("content_bytes", sa.LargeBinary),
)


def _connection():
    connection = op.get_bind()
    if connection.dialect.name == "postgresql":
        op.execute("SET LOCAL lock_timeout = '3s'")
    return connection


def _original_bytes(text, digest):
    # Прежний парсер снимал UTF-8 BOM. Сохранённый хеш позволяет однозначно вернуть префикс.
    data = text.encode("utf-8")
    if hashlib.sha256(data).hexdigest() == digest:
        return data
    with_bom = codecs.BOM_UTF8 + data
    return with_bom if hashlib.sha256(with_bom).hexdigest() == digest else None


def _legacy_text(file_id, data, digest):
    if hashlib.sha256(data).hexdigest() != digest:
        raise RuntimeError(f"Файл {file_id}: SHA-256 не совпал. Откат остановлен.")
    try:
        value = data.decode("utf-8-sig")
    except UnicodeDecodeError:
        raise RuntimeError(f"Файл {file_id}: прежняя версия поддерживает только UTF-8. Откат остановлен.") from None
    if "\x00" in value:
        raise RuntimeError(f"Файл {file_id}: прежний тип TEXT не поддерживает нулевой байт. Откат остановлен.")
    return value


def upgrade():
    connection = _connection()
    op.add_column("source_files", sa.Column("content_bytes", sa.LargeBinary))
    op.add_column("source_files", sa.Column("position", sa.Integer))
    # Оба поля временно допускают NULL, пока строки переводятся в одно из двух состояний.
    with op.batch_alter_table("source_files") as batch:
        batch.alter_column("content", new_column_name="legacy_text", existing_type=sa.Text, nullable=True)
    op.create_index("ix_source_files_batch_position", "source_files", ["batch_id", "position"])
    batches = sa.table("import_batches", sa.column("id", sa.String), sa.column("report", sa.JSON))
    with connection.execute(sa.select(batches).execution_options(yield_per=1)) as batch_rows:
        for batch_id, report in batch_rows:
            # Одинаковое имя допустимо. Хеш и очередь позиций различают повторные вложения.
            positions = defaultdict(deque)
            for index, entry in enumerate(report.get("files", [])):
                positions[(entry.get("filename"), entry.get("sha256"))].append(index)
            query = (
                sa.select(files.c.id, files.c.filename, files.c.legacy_text, files.c.sha256)
                .where(files.c.batch_id == batch_id)
                .order_by(files.c.id)
            )
            with connection.execute(query.execution_options(yield_per=1)) as rows:
                for file_id, filename, text, digest in rows:
                    original = _original_bytes(text, digest)
                    places = positions[(filename, digest)]
                    connection.execute(
                        files.update()
                        .where(files.c.id == file_id)
                        .values(
                            position=places.popleft() if places else None,
                            content_bytes=original,
                            legacy_text=text if original is None else None,
                        )
                    )
    with op.batch_alter_table("source_files") as batch:
        batch.create_check_constraint(ARCHIVE_CHECK, "(content_bytes IS NULL) <> (legacy_text IS NULL)")


def downgrade():
    connection = _connection()
    with op.batch_alter_table("source_files") as batch:
        batch.drop_constraint(ARCHIVE_CHECK, type_="check")
    query = (
        sa.select(files.c.id, files.c.content_bytes, files.c.sha256)
        .where(files.c.content_bytes.is_not(None))
        .order_by(files.c.id)
    )
    with connection.execute(query.execution_options(yield_per=1)) as rows:
        for file_id, data, digest in rows:
            connection.execute(
                files.update().where(files.c.id == file_id).values(legacy_text=_legacy_text(file_id, data, digest))
            )
    op.drop_index("ix_source_files_batch_position", table_name="source_files")
    with op.batch_alter_table("source_files") as batch:
        batch.drop_column("position")
        batch.drop_column("content_bytes")
        batch.alter_column("legacy_text", new_column_name="content", existing_type=sa.Text, nullable=False)
