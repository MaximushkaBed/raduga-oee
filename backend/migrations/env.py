from logging.config import fileConfig

from alembic import context

from app.db.metadata import model_metadata
from app.db.session import engine

config = context.config
# При программном вызове миграций журналом владеет приложение или тестовый процесс.
if config.config_file_name is not None and config.cmd_opts is not None:
    fileConfig(config.config_file_name, disable_existing_loggers=False)

target_metadata = model_metadata()


def run_migrations_offline() -> None:
    context.configure(
        url=str(engine().url), target_metadata=target_metadata, literal_binds=True, dialect_opts={"paramstyle": "named"}
    )
    with context.begin_transaction():
        context.run_migrations()


def run_sqlite_migrations(connection) -> None:
    """Пересоздать таблицы SQLite атомарно и проверить все ссылки до фиксации."""
    # SQLite позволяет менять режим FK лишь вне транзакции. BEGIN IMMEDIATE исключает
    # конкурирующую запись, пока Alembic переносит строки в новую версию таблицы.
    connection.exec_driver_sql("PRAGMA foreign_keys=OFF")
    connection.commit()
    try:
        connection.exec_driver_sql("BEGIN IMMEDIATE")
        context.configure(connection=connection, target_metadata=target_metadata, render_as_batch=True)
        context.run_migrations()
        if connection.exec_driver_sql("PRAGMA foreign_key_check").first() is not None:
            raise RuntimeError("Миграция нарушает внешние ключи SQLite")
        connection.commit()
    finally:
        connection.rollback()
        connection.exec_driver_sql("PRAGMA foreign_keys=ON")


def run_migrations_online() -> None:
    with engine().connect() as connection:
        if connection.dialect.name == "sqlite":
            run_sqlite_migrations(connection)
            return
        context.configure(connection=connection, target_metadata=target_metadata)
        with context.begin_transaction():
            context.run_migrations()


if context.is_offline_mode():
    run_migrations_offline()
else:
    run_migrations_online()
