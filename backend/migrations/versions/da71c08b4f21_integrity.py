"""Укрепить связи производственного контура и диапазоны производственных показателей."""

from alembic import op

revision = "da71c08b4f21"
down_revision = "603fc663d4e7"
branch_labels = None
depends_on = None

# PK id остаются для прежних URL и ORM. Составные ключи служат целью для ссылок с областью.
PARENTS = (
    ("areas", ("organization_id", "id")),
    ("machines", ("organization_id", "id")),
    ("data_sources", ("organization_id", "id")),
    ("shifts", ("organization_id", "source_id", "id")),
    ("shifts", ("organization_id", "id")),
    ("import_batches", ("organization_id", "source_id", "id")),
    ("cause_assessments", ("event_id", "id")),
    ("scenario_drafts", ("organization_id", "id")),
    ("scenario_versions", ("organization_id", "id")),
    ("simulation_runs", ("organization_id", "id")),
    ("memberships", ("organization_id", "id")),
    ("invitations", ("organization_id", "id")),
)

# Последнее поле ссылки указывает на id родителя. Предыдущие поля обязаны совпасть.
RELATIONS = (
    ("machines", "areas", ("organization_id", "area_id")),
    ("shifts", "machines", ("organization_id", "machine_id")),
    ("shifts", "data_sources", ("organization_id", "source_id")),
    ("import_batches", "data_sources", ("organization_id", "source_id")),
    ("raw_records", "data_sources", ("organization_id", "source_id")),
    ("raw_records", "import_batches", ("organization_id", "source_id", "batch_id")),
    ("stop_events", "shifts", ("organization_id", "source_id", "shift_id")),
    ("master_decisions", "cause_assessments", ("event_id", "based_on_assessment_id")),
    ("scenario_versions", "scenario_drafts", ("organization_id", "draft_id")),
    ("simulation_runs", "shifts", ("organization_id", "template_shift_id")),
    ("simulation_runs", "scenario_versions", ("organization_id", "scenario_version_id")),
    ("simulation_runs", "data_sources", ("organization_id", "source_id")),
    ("forecasts", "simulation_runs", ("organization_id", "run_id")),
    ("access_audit", "memberships", ("organization_id", "membership_id")),
    ("access_audit", "invitations", ("organization_id", "invitation_id")),
)

CHECKS = (
    (
        "shifts",
        "basis",
        """"end" > start AND planned_seconds > 0 AND active_cavities > 0 AND target_good >= 0
                            AND ideal_cycle_s > 0 AND ideal_cycle_s <= 1.7976931348623157e308""",
    ),
    ("cycles", "counts", "cycle_no > 0 AND produced >= 0 AND duration_s > 0 AND duration_s <= 1.7976931348623157e308"),
    (
        "state_observations",
        "window",
        """("end" IS NULL OR "end" > start) AND state IN ('RUN','STOP','BREAK','NO_SIGNAL')""",
    ),
    ("planned_breaks", "window", '"end" > start'),
    ("stop_events", "window", '"end" > start'),
    ("master_notes", "window", '"end" > start AND revision > 0'),
    (
        "quality_summaries",
        "counts",
        """revision > 0 AND rejected >= 0 AND produced >= rejected
                                       AND scope IN ('whole_shift','observed_cycles_only')""",
    ),
    ("master_decisions", "verdict", "revision > 0 AND category IN ('failure','changeover','material_wait','other')"),
)


def parent_key_name(table, cols):
    return "uq_" + table + "_" + "_".join(cols)


# Ключи родительских таблиц должны существовать до создания ссылок. Группировка
# по таблице также даёт SQLite скопировать каждую заполненную таблицу лишь один раз.
TABLES = tuple(
    dict.fromkeys(
        [table for table, _ in PARENTS] + [table for table, _, _ in RELATIONS] + [table for table, _, _ in CHECKS]
    )
)


def limit_lock_wait():
    if op.get_context().dialect.name == "postgresql":
        op.execute("SET LOCAL lock_timeout = '3s'")


def upgrade():
    """Сначала создать ключи родителей, затем добавить ссылки и проверить накопленные факты."""
    limit_lock_wait()
    for table in TABLES:
        with op.batch_alter_table(table) as batch:
            for owner, cols in PARENTS:
                if owner == table:
                    batch.create_unique_constraint(parent_key_name(table, cols), list(cols))
            for child, parent, cols in RELATIONS:
                if child == table:
                    batch.create_foreign_key(f"fk_{table}_{parent}_scope", parent, list(cols), [*cols[:-1], "id"])
            if table == "stop_events":
                # Импорт вправе вставить остановку раньше наблюдения в той же транзакции.
                batch.create_foreign_key(
                    "fk_stop_events_state_record",
                    "state_observations",
                    ["shift_id", "state_record_id"],
                    ["shift_id", "record_id"],
                    deferrable=True,
                    initially="DEFERRED",
                )
            for owner, suffix, condition in CHECKS:
                if owner == table:
                    batch.create_check_constraint(f"ck_{table}_{suffix}", condition)


def downgrade():
    """Снять добавленные ограничения, сохранив строки, прежние PK и FK."""
    limit_lock_wait()
    for table in reversed(TABLES):
        with op.batch_alter_table(table) as batch:
            for owner, suffix, _ in CHECKS:
                if owner == table:
                    batch.drop_constraint(f"ck_{table}_{suffix}", type_="check")
            if table == "stop_events":
                batch.drop_constraint("fk_stop_events_state_record", type_="foreignkey")
            for child, parent, _ in RELATIONS:
                if child == table:
                    batch.drop_constraint(f"fk_{table}_{parent}_scope", type_="foreignkey")
            for owner, cols in PARENTS:
                if owner == table:
                    batch.drop_constraint(parent_key_name(table, cols), type_="unique")
