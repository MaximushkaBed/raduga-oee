# Физическая схема БД `867260aa0633`

Справочник получен из PostgreSQL. Каждая таблица содержит поля, ограничения и самостоятельные индексы. Первичные и уникальные ограничения имеют собственные индексы. [Миграция и восстановление](database-migrations.md)

[access_audit](#access_audit) · [alembic_version](#alembic_version) · [areas](#areas) · [auth_sessions](#auth_sessions) · [cause_assessments](#cause_assessments) · [controller_messages](#controller_messages) · [cycles](#cycles) · [data_sources](#data_sources) · [demo_sessions](#demo_sessions) · [forecast_evaluations](#forecast_evaluations) · [forecasts](#forecasts) · [human_proposals](#human_proposals) · [import_batches](#import_batches) · [invitations](#invitations) · [machines](#machines) · [master_decisions](#master_decisions) · [master_notes](#master_notes) · [memberships](#memberships) · [organizations](#organizations) · [planned_breaks](#planned_breaks) · [quality_summaries](#quality_summaries) · [raw_records](#raw_records) · [repair_steps](#repair_steps) · [role_assignments](#role_assignments) · [scenario_drafts](#scenario_drafts) · [scenario_versions](#scenario_versions) · [shifts](#shifts) · [simulation_runs](#simulation_runs) · [source_files](#source_files) · [state_observations](#state_observations) · [stop_events](#stop_events) · [users](#users)

## access_audit

| Поле | Тип PostgreSQL | NULL | По умолчанию в БД |
|---|---|---|---|
| `id` | `character varying(36)` | нет | — |
| `organization_id` | `character varying(36)` | нет | — |
| `actor_user_id` | `character varying(36)` | да | — |
| `membership_id` | `character varying(36)` | да | — |
| `invitation_id` | `character varying(36)` | да | — |
| `action` | `character varying(32)` | нет | — |
| `before` | `json` | да | — |
| `after` | `json` | да | — |
| `created_at` | `timestamp with time zone` | нет | — |

- `access_audit_actor_user_id_fkey` — `FOREIGN KEY (actor_user_id) REFERENCES users(id)`
- `access_audit_invitation_id_fkey` — `FOREIGN KEY (invitation_id) REFERENCES invitations(id)`
- `access_audit_membership_id_fkey` — `FOREIGN KEY (membership_id) REFERENCES memberships(id)`
- `access_audit_organization_id_fkey` — `FOREIGN KEY (organization_id) REFERENCES organizations(id)`
- `fk_access_audit_invitations_scope` — `FOREIGN KEY (organization_id, invitation_id) REFERENCES invitations(organization_id, id)`
- `fk_access_audit_memberships_scope` — `FOREIGN KEY (organization_id, membership_id) REFERENCES memberships(organization_id, id)`
- `access_audit_pkey` — `PRIMARY KEY (id)`

## alembic_version

| Поле | Тип PostgreSQL | NULL | По умолчанию в БД |
|---|---|---|---|
| `version_num` | `character varying(32)` | нет | — |

- `alembic_version_pkc` — `PRIMARY KEY (version_num)`

## areas

| Поле | Тип PostgreSQL | NULL | По умолчанию в БД |
|---|---|---|---|
| `id` | `character varying(36)` | нет | — |
| `organization_id` | `character varying(36)` | нет | — |
| `slug` | `character varying(64)` | нет | — |
| `title` | `character varying(128)` | нет | — |

- `areas_organization_id_fkey` — `FOREIGN KEY (organization_id) REFERENCES organizations(id)`
- `areas_pkey` — `PRIMARY KEY (id)`
- `areas_organization_id_slug_key` — `UNIQUE (organization_id, slug)`
- `uq_areas_organization_id_id` — `UNIQUE (organization_id, id)`

## auth_sessions

| Поле | Тип PostgreSQL | NULL | По умолчанию в БД |
|---|---|---|---|
| `token_hash` | `character varying(64)` | нет | — |
| `user_id` | `character varying(36)` | нет | — |
| `created_at` | `timestamp with time zone` | нет | — |
| `expires_at` | `timestamp with time zone` | нет | — |

- `auth_sessions_user_id_fkey` — `FOREIGN KEY (user_id) REFERENCES users(id)`
- `auth_sessions_pkey` — `PRIMARY KEY (token_hash)`

## cause_assessments

| Поле | Тип PostgreSQL | NULL | По умолчанию в БД |
|---|---|---|---|
| `id` | `character varying(36)` | нет | — |
| `event_id` | `character varying(36)` | нет | — |
| `status` | `character varying(32)` | нет | — |
| `category` | `character varying(32)` | да | — |
| `explanation` | `text` | да | — |
| `evidence_ids` | `json` | нет | — |
| `conflict` | `boolean` | да | — |
| `provider` | `character varying(32)` | нет | — |
| `model` | `character varying(64)` | нет | — |
| `served_model` | `character varying(64)` | да | — |
| `prompt_version` | `character varying(32)` | нет | — |
| `input_hash` | `character varying(64)` | нет | — |
| `input_record_ids` | `json` | нет | — |
| `raw_output` | `text` | да | — |
| `error_code` | `character varying(64)` | да | — |
| `error_message` | `text` | да | — |
| `request_id` | `character varying(128)` | да | — |
| `created_by` | `character varying(36)` | да | — |
| `created_at` | `timestamp with time zone` | нет | — |
| `finished_at` | `timestamp with time zone` | да | — |
| `input_snapshot` | `json` | да | — |
| `attempts` | `integer` | нет | 0 |
| `lease_token` | `character varying(36)` | да | — |
| `lease_until` | `timestamp with time zone` | да | — |

- `ck_cause_assessments_attempts` — `CHECK ((attempts >= 0))`
- `ck_cause_assessments_input` — `CHECK ((((status)::text <> 'running'::text) OR (input_snapshot IS NOT NULL)))`
- `ck_cause_assessments_lease` — `CHECK (((lease_token IS NULL) OR (lease_until IS NOT NULL)))`
- `cause_assessments_created_by_fkey` — `FOREIGN KEY (created_by) REFERENCES users(id)`
- `cause_assessments_event_id_fkey` — `FOREIGN KEY (event_id) REFERENCES stop_events(id)`
- `cause_assessments_pkey` — `PRIMARY KEY (id)`
- `uq_cause_assessments_event_id_id` — `UNIQUE (event_id, id)`
- `CREATE INDEX ix_cause_assessments_event_created ON public.cause_assessments USING btree (event_id, created_at)`
- `CREATE UNIQUE INDEX uq_cause_assessments_one_running ON public.cause_assessments USING btree (event_id) WHERE ((status)::text = 'running'::text)`

## controller_messages

| Поле | Тип PostgreSQL | NULL | По умолчанию в БД |
|---|---|---|---|
| `id` | `character varying(36)` | нет | — |
| `shift_id` | `character varying(36)` | нет | — |
| `record_id` | `character varying(64)` | нет | — |
| `time` | `timestamp with time zone` | нет | — |
| `message` | `text` | нет | — |

- `controller_messages_shift_id_fkey` — `FOREIGN KEY (shift_id) REFERENCES shifts(id)`
- `controller_messages_pkey` — `PRIMARY KEY (id)`
- `controller_messages_shift_id_record_id_key` — `UNIQUE (shift_id, record_id)`
- `CREATE INDEX ix_shifts_message_fts ON public.controller_messages USING gin (to_tsvector('russian'::regconfig, message))`
- `CREATE INDEX ix_shifts_message_substring ON public.controller_messages USING gin (lower(message) gin_trgm_ops)`

## cycles

| Поле | Тип PostgreSQL | NULL | По умолчанию в БД |
|---|---|---|---|
| `id` | `character varying(36)` | нет | — |
| `shift_id` | `character varying(36)` | нет | — |
| `cycle_no` | `integer` | нет | — |
| `end` | `timestamp with time zone` | нет | — |
| `duration_s` | `double precision` | нет | — |
| `produced` | `integer` | нет | — |

- `ck_cycles_counts` — `CHECK (((cycle_no > 0) AND (produced >= 0) AND (duration_s > (0)::double precision) AND (duration_s <= ('179769313486231570000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000'::numeric)::double precision)))`
- `cycles_shift_id_fkey` — `FOREIGN KEY (shift_id) REFERENCES shifts(id)`
- `cycles_pkey` — `PRIMARY KEY (id)`
- `cycles_shift_id_cycle_no_key` — `UNIQUE (shift_id, cycle_no)`

## data_sources

| Поле | Тип PostgreSQL | NULL | По умолчанию в БД |
|---|---|---|---|
| `id` | `character varying(36)` | нет | — |
| `organization_id` | `character varying(36)` | нет | — |
| `slug` | `character varying(64)` | нет | — |
| `title` | `character varying(128)` | нет | — |
| `kind` | `character varying(16)` | нет | — |

- `data_sources_organization_id_fkey` — `FOREIGN KEY (organization_id) REFERENCES organizations(id)`
- `data_sources_pkey` — `PRIMARY KEY (id)`
- `data_sources_organization_id_slug_key` — `UNIQUE (organization_id, slug)`
- `uq_data_sources_organization_id_id` — `UNIQUE (organization_id, id)`

## demo_sessions

| Поле | Тип PostgreSQL | NULL | По умолчанию в БД |
|---|---|---|---|
| `id` | `character varying(36)` | нет | — |
| `owner_hash` | `character varying(64)` | нет | — |
| `origin_slug` | `character varying(64)` | да | — |
| `return_shift_id` | `character varying(36)` | да | — |
| `workspace_id` | `character varying(36)` | нет | — |
| `source_id` | `character varying(36)` | нет | — |
| `membership_id` | `character varying(36)` | нет | — |
| `dataset_version` | `character varying(40)` | нет | — |
| `completed_steps` | `integer` | нет | — |
| `replaces_id` | `character varying(36)` | да | — |
| `expires_at` | `timestamp with time zone` | нет | — |

- `ck_demo_sessions_origin` — `CHECK (((return_shift_id IS NULL) OR (origin_slug IS NOT NULL)))`
- `ck_demo_sessions_progress` — `CHECK (((completed_steps >= 0) AND (completed_steps <= 4)))`
- `demo_sessions_origin_slug_fkey` — `FOREIGN KEY (origin_slug) REFERENCES organizations(slug)`
- `demo_sessions_workspace_id_fkey` — `FOREIGN KEY (workspace_id) REFERENCES organizations(id)`
- `demo_sessions_workspace_id_membership_id_fkey` — `FOREIGN KEY (workspace_id, membership_id) REFERENCES memberships(organization_id, id)`
- `demo_sessions_workspace_id_source_id_fkey` — `FOREIGN KEY (workspace_id, source_id) REFERENCES data_sources(organization_id, id)`
- `demo_sessions_pkey` — `PRIMARY KEY (id)`
- `demo_sessions_workspace_id_key` — `UNIQUE (workspace_id)`
- `CREATE INDEX ix_demo_sessions_expires_at ON public.demo_sessions USING btree (expires_at)`
- `CREATE INDEX ix_demo_sessions_owner_hash ON public.demo_sessions USING btree (owner_hash)`

## forecast_evaluations

| Поле | Тип PostgreSQL | NULL | По умолчанию в БД |
|---|---|---|---|
| `id` | `character varying(36)` | нет | — |
| `forecast_id` | `character varying(36)` | нет | — |
| `status` | `character varying(16)` | нет | — |
| `actual_good` | `integer` | да | — |
| `abs_error` | `integer` | да | — |
| `in_range` | `boolean` | да | — |
| `reason` | `character varying(64)` | да | — |
| `evaluated_at` | `timestamp with time zone` | нет | — |
| `revision` | `integer` | нет | 1 |
| `actual_shift_id` | `character varying(36)` | да | — |
| `actual_revision` | `bigint` | да | — |

- `ck_forecast_evaluation_fact` — `CHECK ((((actual_shift_id IS NULL) = (actual_revision IS NULL)) AND (actual_revision >= 0)))`
- `ck_forecast_evaluation_revision` — `CHECK ((revision > 0))`
- `fk_forecast_evaluation_shift` — `FOREIGN KEY (actual_shift_id) REFERENCES shifts(id)`
- `forecast_evaluations_forecast_id_fkey` — `FOREIGN KEY (forecast_id) REFERENCES forecasts(id)`
- `forecast_evaluations_pkey` — `PRIMARY KEY (id)`
- `uq_forecast_evaluation_fact` — `UNIQUE (forecast_id, actual_shift_id, actual_revision)`
- `uq_forecast_evaluation_revision` — `UNIQUE (forecast_id, revision)`

## forecasts

| Поле | Тип PostgreSQL | NULL | По умолчанию в БД |
|---|---|---|---|
| `id` | `character varying(36)` | нет | — |
| `organization_id` | `character varying(36)` | нет | — |
| `run_id` | `character varying(36)` | нет | — |
| `issued_at` | `timestamp with time zone` | нет | — |
| `cutoff` | `timestamp with time zone` | нет | — |
| `target_shift` | `character varying(32)` | нет | — |
| `target_start` | `timestamp with time zone` | нет | — |
| `target_end` | `timestamp with time zone` | нет | — |
| `target_good` | `integer` | нет | — |
| `model_version` | `character varying(32)` | нет | — |
| `predicted_good` | `integer` | нет | — |
| `range_low` | `integer` | нет | — |
| `range_high` | `integer` | нет | — |
| `n_observations` | `integer` | нет | — |
| `basis` | `json` | нет | — |
| `created_at` | `timestamp with time zone` | нет | — |

- `fk_forecasts_simulation_runs_scope` — `FOREIGN KEY (organization_id, run_id) REFERENCES simulation_runs(organization_id, id)`
- `forecasts_organization_id_fkey` — `FOREIGN KEY (organization_id) REFERENCES organizations(id)`
- `forecasts_run_id_fkey` — `FOREIGN KEY (run_id) REFERENCES simulation_runs(id)`
- `forecasts_pkey` — `PRIMARY KEY (id)`
- `forecasts_run_id_target_shift_key` — `UNIQUE (run_id, target_shift)`

## human_proposals

| Поле | Тип PostgreSQL | NULL | По умолчанию в БД |
|---|---|---|---|
| `id` | `character varying(36)` | нет | — |
| `event_id` | `character varying(36)` | нет | — |
| `author_user_id` | `character varying(36)` | нет | — |
| `category` | `character varying(32)` | нет | — |
| `comment` | `text` | да | — |
| `evidence` | `json` | нет | — |
| `idempotency_key` | `character varying(128)` | да | — |
| `created_at` | `timestamp with time zone` | нет | — |
| `author_roles` | `json` | да | — |
| `withdrawn_at` | `timestamp with time zone` | да | — |
| `decision_revision` | `integer` | нет | 0 |

- `ck_human_proposals_category` — `CHECK (((category)::text = ANY ((ARRAY['failure'::character varying, 'changeover'::character varying, 'material_wait'::character varying, 'other'::character varying])::text[])))`
- `human_proposals_author_user_id_fkey` — `FOREIGN KEY (author_user_id) REFERENCES users(id)`
- `human_proposals_event_id_fkey` — `FOREIGN KEY (event_id) REFERENCES stop_events(id)`
- `human_proposals_pkey` — `PRIMARY KEY (id)`
- `uq_human_proposals_request` — `UNIQUE (event_id, author_user_id, idempotency_key)`

## import_batches

| Поле | Тип PostgreSQL | NULL | По умолчанию в БД |
|---|---|---|---|
| `id` | `character varying(36)` | нет | — |
| `organization_id` | `character varying(36)` | нет | — |
| `source_id` | `character varying(36)` | нет | — |
| `status` | `character varying(16)` | нет | — |
| `checksum` | `character varying(64)` | нет | — |
| `created_by` | `character varying(36)` | да | — |
| `created_at` | `timestamp with time zone` | нет | — |
| `committed_at` | `timestamp with time zone` | да | — |
| `report` | `json` | нет | — |

- `fk_import_batches_data_sources_scope` — `FOREIGN KEY (organization_id, source_id) REFERENCES data_sources(organization_id, id)`
- `import_batches_created_by_fkey` — `FOREIGN KEY (created_by) REFERENCES users(id)`
- `import_batches_organization_id_fkey` — `FOREIGN KEY (organization_id) REFERENCES organizations(id)`
- `import_batches_source_id_fkey` — `FOREIGN KEY (source_id) REFERENCES data_sources(id)`
- `import_batches_pkey` — `PRIMARY KEY (id)`
- `uq_import_batches_organization_id_source_id_id` — `UNIQUE (organization_id, source_id, id)`

## invitations

| Поле | Тип PostgreSQL | NULL | По умолчанию в БД |
|---|---|---|---|
| `id` | `character varying(36)` | нет | — |
| `organization_id` | `character varying(36)` | нет | — |
| `token_hash` | `character varying(64)` | нет | — |
| `label` | `character varying(128)` | да | — |
| `assignments` | `json` | нет | — |
| `created_by` | `character varying(36)` | нет | — |
| `created_at` | `timestamp with time zone` | нет | — |
| `expires_at` | `timestamp with time zone` | нет | — |
| `accepted_at` | `timestamp with time zone` | да | — |
| `accepted_by` | `character varying(36)` | да | — |
| `revoked_at` | `timestamp with time zone` | да | — |

- `invitations_accepted_by_fkey` — `FOREIGN KEY (accepted_by) REFERENCES users(id)`
- `invitations_created_by_fkey` — `FOREIGN KEY (created_by) REFERENCES users(id)`
- `invitations_organization_id_fkey` — `FOREIGN KEY (organization_id) REFERENCES organizations(id)`
- `invitations_pkey` — `PRIMARY KEY (id)`
- `invitations_token_hash_key` — `UNIQUE (token_hash)`
- `uq_invitations_organization_id_id` — `UNIQUE (organization_id, id)`

## machines

| Поле | Тип PostgreSQL | NULL | По умолчанию в БД |
|---|---|---|---|
| `id` | `character varying(36)` | нет | — |
| `organization_id` | `character varying(36)` | нет | — |
| `area_id` | `character varying(36)` | нет | — |
| `external_id` | `character varying(64)` | нет | — |
| `title` | `character varying(128)` | нет | — |

- `fk_machines_areas_scope` — `FOREIGN KEY (organization_id, area_id) REFERENCES areas(organization_id, id)`
- `machines_area_id_fkey` — `FOREIGN KEY (area_id) REFERENCES areas(id)`
- `machines_organization_id_fkey` — `FOREIGN KEY (organization_id) REFERENCES organizations(id)`
- `machines_pkey` — `PRIMARY KEY (id)`
- `machines_organization_id_external_id_key` — `UNIQUE (organization_id, external_id)`
- `uq_machines_organization_id_id` — `UNIQUE (organization_id, id)`

## master_decisions

| Поле | Тип PostgreSQL | NULL | По умолчанию в БД |
|---|---|---|---|
| `id` | `character varying(36)` | нет | — |
| `event_id` | `character varying(36)` | нет | — |
| `revision` | `integer` | нет | — |
| `category` | `character varying(32)` | нет | — |
| `comment` | `text` | да | — |
| `based_on_assessment_id` | `character varying(36)` | да | — |
| `author_user_id` | `character varying(36)` | нет | — |
| `idempotency_key` | `character varying(128)` | да | — |
| `created_at` | `timestamp with time zone` | нет | — |
| `evidence_hash` | `character varying(64)` | да | — |

- `ck_master_decisions_verdict` — `CHECK (((revision > 0) AND ((category)::text = ANY ((ARRAY['failure'::character varying, 'changeover'::character varying, 'material_wait'::character varying, 'other'::character varying])::text[]))))`
- `fk_master_decisions_cause_assessments_scope` — `FOREIGN KEY (event_id, based_on_assessment_id) REFERENCES cause_assessments(event_id, id)`
- `master_decisions_author_user_id_fkey` — `FOREIGN KEY (author_user_id) REFERENCES users(id)`
- `master_decisions_based_on_assessment_id_fkey` — `FOREIGN KEY (based_on_assessment_id) REFERENCES cause_assessments(id)`
- `master_decisions_event_id_fkey` — `FOREIGN KEY (event_id) REFERENCES stop_events(id)`
- `master_decisions_pkey` — `PRIMARY KEY (id)`
- `master_decisions_event_id_author_user_id_idempotency_key_key` — `UNIQUE (event_id, author_user_id, idempotency_key)`
- `master_decisions_event_id_revision_key` — `UNIQUE (event_id, revision)`

## master_notes

| Поле | Тип PostgreSQL | NULL | По умолчанию в БД |
|---|---|---|---|
| `id` | `character varying(36)` | нет | — |
| `shift_id` | `character varying(36)` | нет | — |
| `record_id` | `character varying(64)` | нет | — |
| `revision` | `integer` | нет | — |
| `start` | `timestamp with time zone` | нет | — |
| `end` | `timestamp with time zone` | нет | — |
| `comment` | `text` | нет | — |
| `origin` | `character varying(16)` | нет | — |
| `author_user_id` | `character varying(36)` | да | — |
| `created_at` | `timestamp with time zone` | нет | — |

- `ck_master_notes_window` — `CHECK ((("end" > start) AND (revision > 0)))`
- `master_notes_author_user_id_fkey` — `FOREIGN KEY (author_user_id) REFERENCES users(id)`
- `master_notes_shift_id_fkey` — `FOREIGN KEY (shift_id) REFERENCES shifts(id)`
- `master_notes_pkey` — `PRIMARY KEY (id)`
- `master_notes_shift_id_record_id_revision_key` — `UNIQUE (shift_id, record_id, revision)`
- `CREATE INDEX ix_investigations_comment_fts ON public.master_notes USING gin (to_tsvector('russian'::regconfig, comment))`
- `CREATE INDEX ix_investigations_comment_substring ON public.master_notes USING gin (lower(comment) gin_trgm_ops)`

## memberships

| Поле | Тип PostgreSQL | NULL | По умолчанию в БД |
|---|---|---|---|
| `id` | `character varying(36)` | нет | — |
| `user_id` | `character varying(36)` | нет | — |
| `organization_id` | `character varying(36)` | нет | — |
| `status` | `character varying(16)` | нет | — |
| `revision` | `integer` | нет | 0 |
| `created_at` | `timestamp with time zone` | да | — |

- `memberships_organization_id_fkey` — `FOREIGN KEY (organization_id) REFERENCES organizations(id)`
- `memberships_user_id_fkey` — `FOREIGN KEY (user_id) REFERENCES users(id)`
- `memberships_pkey` — `PRIMARY KEY (id)`
- `memberships_user_id_organization_id_key` — `UNIQUE (user_id, organization_id)`
- `uq_memberships_organization_id_id` — `UNIQUE (organization_id, id)`

## organizations

| Поле | Тип PostgreSQL | NULL | По умолчанию в БД |
|---|---|---|---|
| `id` | `character varying(36)` | нет | — |
| `slug` | `character varying(64)` | нет | — |
| `title` | `character varying(128)` | нет | — |

- `organizations_pkey` — `PRIMARY KEY (id)`
- `organizations_slug_key` — `UNIQUE (slug)`

## planned_breaks

| Поле | Тип PostgreSQL | NULL | По умолчанию в БД |
|---|---|---|---|
| `id` | `character varying(36)` | нет | — |
| `shift_id` | `character varying(36)` | нет | — |
| `start` | `timestamp with time zone` | нет | — |
| `end` | `timestamp with time zone` | нет | — |

- `ck_planned_breaks_window` — `CHECK (("end" > start))`
- `planned_breaks_shift_id_fkey` — `FOREIGN KEY (shift_id) REFERENCES shifts(id)`
- `planned_breaks_pkey` — `PRIMARY KEY (id)`

## quality_summaries

| Поле | Тип PostgreSQL | NULL | По умолчанию в БД |
|---|---|---|---|
| `id` | `character varying(36)` | нет | — |
| `shift_id` | `character varying(36)` | нет | — |
| `revision` | `integer` | нет | — |
| `scope` | `character varying(32)` | нет | — |
| `produced` | `integer` | нет | — |
| `rejected` | `integer` | нет | — |

- `ck_quality_summaries_counts` — `CHECK (((revision > 0) AND (rejected >= 0) AND (produced >= rejected) AND ((scope)::text = ANY ((ARRAY['whole_shift'::character varying, 'observed_cycles_only'::character varying])::text[]))))`
- `quality_summaries_shift_id_fkey` — `FOREIGN KEY (shift_id) REFERENCES shifts(id)`
- `quality_summaries_pkey` — `PRIMARY KEY (id)`
- `quality_summaries_shift_id_revision_key` — `UNIQUE (shift_id, revision)`

## raw_records

| Поле | Тип PostgreSQL | NULL | По умолчанию в БД |
|---|---|---|---|
| `id` | `character varying(36)` | нет | — |
| `organization_id` | `character varying(36)` | нет | — |
| `source_id` | `character varying(36)` | нет | — |
| `batch_id` | `character varying(36)` | да | — |
| `schema` | `character varying(32)` | нет | — |
| `record_key` | `character varying(256)` | нет | — |
| `filename` | `character varying(256)` | нет | — |
| `row_number` | `integer` | нет | — |
| `payload` | `json` | нет | — |
| `payload_hash` | `character varying(64)` | нет | — |
| `available_at` | `timestamp with time zone` | да | — |
| `ingested_at` | `timestamp with time zone` | да | — |
| `seq` | `integer` | да | — |

- `fk_raw_records_data_sources_scope` — `FOREIGN KEY (organization_id, source_id) REFERENCES data_sources(organization_id, id)`
- `fk_raw_records_import_batches_scope` — `FOREIGN KEY (organization_id, source_id, batch_id) REFERENCES import_batches(organization_id, source_id, id)`
- `raw_records_batch_id_fkey` — `FOREIGN KEY (batch_id) REFERENCES import_batches(id)`
- `raw_records_organization_id_fkey` — `FOREIGN KEY (organization_id) REFERENCES organizations(id)`
- `raw_records_source_id_fkey` — `FOREIGN KEY (source_id) REFERENCES data_sources(id)`
- `raw_records_pkey` — `PRIMARY KEY (id)`
- `raw_records_organization_id_source_id_schema_record_key_key` — `UNIQUE (organization_id, source_id, schema, record_key)`
- `CREATE INDEX ix_raw_records_csv_shift ON public.raw_records USING btree (source_id, btrim((payload ->> 'machine_id'::text), unistr('\0009\000A\000B\000C\000D\001C\001D\001E\001F\0020\0085\00A0\1680\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200A\2028\2029\202F\205F\3000'::text)), btrim((payload ->> 'shift_id'::text), unistr('\0009\000A\000B\000C\000D\001C\001D\001E\001F\0020\0085\00A0\1680\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200A\2028\2029\202F\205F\3000'::text))) WHERE (batch_id IS NOT NULL)`
- `CREATE INDEX ix_raw_records_source_schema ON public.raw_records USING btree (source_id, schema)`
- `CREATE INDEX ix_raw_records_source_seq ON public.raw_records USING btree (source_id, seq)`

## repair_steps

| Поле | Тип PostgreSQL | NULL | По умолчанию в БД |
|---|---|---|---|
| `event_id` | `character varying(36)` | нет | — |
| `decision_revision` | `integer` | нет | — |
| `version` | `integer` | нет | — |
| `actor_id` | `character varying(36)` | нет | — |
| `created_at` | `timestamp with time zone` | нет | — |
| `result` | `character varying(1000)` | да | — |
| `request_key` | `character varying(128)` | нет | — |

- `ck_repair_steps_result` — `CHECK ((((version = 3) AND (result IS NOT NULL) AND (length(TRIM(BOTH FROM result)) > 0)) OR ((version < 3) AND (result IS NULL))))`
- `ck_repair_steps_version` — `CHECK (((version >= 1) AND (version <= 3)))`
- `fk_repair_steps_decision` — `FOREIGN KEY (event_id, decision_revision) REFERENCES master_decisions(event_id, revision) ON DELETE CASCADE`
- `repair_steps_actor_id_fkey` — `FOREIGN KEY (actor_id) REFERENCES users(id)`
- `repair_steps_pkey` — `PRIMARY KEY (event_id, decision_revision, version)`
- `uq_repair_steps_request` — `UNIQUE (event_id, actor_id, request_key)`

## role_assignments

| Поле | Тип PostgreSQL | NULL | По умолчанию в БД |
|---|---|---|---|
| `id` | `character varying(36)` | нет | — |
| `membership_id` | `character varying(36)` | нет | — |
| `role` | `character varying(32)` | нет | — |
| `scope_type` | `character varying(16)` | нет | — |
| `scope_ids` | `json` | нет | — |

- `role_assignments_membership_id_fkey` — `FOREIGN KEY (membership_id) REFERENCES memberships(id)`
- `role_assignments_pkey` — `PRIMARY KEY (id)`

## scenario_drafts

| Поле | Тип PostgreSQL | NULL | По умолчанию в БД |
|---|---|---|---|
| `id` | `character varying(36)` | нет | — |
| `organization_id` | `character varying(36)` | нет | — |
| `owner_id` | `character varying(36)` | нет | — |
| `description` | `text` | нет | — |
| `spec` | `json` | нет | — |
| `validation` | `json` | нет | — |
| `effects_origin` | `character varying(16)` | нет | — |
| `ai_explanation` | `text` | да | — |
| `ai_error` | `text` | да | — |
| `ai_model` | `character varying(64)` | да | — |
| `revision` | `integer` | нет | — |
| `created_at` | `timestamp with time zone` | нет | — |
| `updated_at` | `timestamp with time zone` | нет | — |

- `scenario_drafts_organization_id_fkey` — `FOREIGN KEY (organization_id) REFERENCES organizations(id)`
- `scenario_drafts_owner_id_fkey` — `FOREIGN KEY (owner_id) REFERENCES users(id)`
- `scenario_drafts_pkey` — `PRIMARY KEY (id)`
- `uq_scenario_drafts_organization_id_id` — `UNIQUE (organization_id, id)`

## scenario_versions

| Поле | Тип PostgreSQL | NULL | По умолчанию в БД |
|---|---|---|---|
| `id` | `character varying(36)` | нет | — |
| `organization_id` | `character varying(36)` | нет | — |
| `draft_id` | `character varying(36)` | нет | — |
| `version` | `integer` | нет | — |
| `schema_version` | `character varying(16)` | нет | — |
| `spec` | `json` | нет | — |
| `description` | `text` | нет | — |
| `effects_origin` | `character varying(16)` | нет | — |
| `created_by` | `character varying(36)` | нет | — |
| `created_at` | `timestamp with time zone` | нет | — |

- `fk_scenario_versions_scenario_drafts_scope` — `FOREIGN KEY (organization_id, draft_id) REFERENCES scenario_drafts(organization_id, id)`
- `scenario_versions_created_by_fkey` — `FOREIGN KEY (created_by) REFERENCES users(id)`
- `scenario_versions_draft_id_fkey` — `FOREIGN KEY (draft_id) REFERENCES scenario_drafts(id)`
- `scenario_versions_organization_id_fkey` — `FOREIGN KEY (organization_id) REFERENCES organizations(id)`
- `scenario_versions_pkey` — `PRIMARY KEY (id)`
- `scenario_versions_draft_id_version_key` — `UNIQUE (draft_id, version)`
- `uq_scenario_versions_organization_id_id` — `UNIQUE (organization_id, id)`

## shifts

| Поле | Тип PostgreSQL | NULL | По умолчанию в БД |
|---|---|---|---|
| `id` | `character varying(36)` | нет | — |
| `organization_id` | `character varying(36)` | нет | — |
| `source_id` | `character varying(36)` | нет | — |
| `machine_id` | `character varying(36)` | нет | — |
| `external_id` | `character varying(64)` | нет | — |
| `product` | `character varying(128)` | нет | — |
| `start` | `timestamp with time zone` | нет | — |
| `end` | `timestamp with time zone` | нет | — |
| `planned_seconds` | `integer` | нет | — |
| `ideal_cycle_s` | `double precision` | нет | — |
| `active_cavities` | `integer` | нет | — |
| `target_good` | `integer` | нет | — |
| `telemetry_revision` | `bigint` | нет | '0'::bigint |

- `ck_shifts_basis` — `CHECK ((("end" > start) AND (planned_seconds > 0) AND (active_cavities > 0) AND (target_good >= 0) AND (ideal_cycle_s > (0)::double precision) AND (ideal_cycle_s <= ('179769313486231570000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000'::numeric)::double precision)))`
- `fk_shifts_data_sources_scope` — `FOREIGN KEY (organization_id, source_id) REFERENCES data_sources(organization_id, id)`
- `fk_shifts_machines_scope` — `FOREIGN KEY (organization_id, machine_id) REFERENCES machines(organization_id, id)`
- `shifts_machine_id_fkey` — `FOREIGN KEY (machine_id) REFERENCES machines(id)`
- `shifts_organization_id_fkey` — `FOREIGN KEY (organization_id) REFERENCES organizations(id)`
- `shifts_source_id_fkey` — `FOREIGN KEY (source_id) REFERENCES data_sources(id)`
- `shifts_pkey` — `PRIMARY KEY (id)`
- `shifts_organization_id_source_id_machine_id_external_id_key` — `UNIQUE (organization_id, source_id, machine_id, external_id)`
- `uq_shifts_organization_id_id` — `UNIQUE (organization_id, id)`
- `uq_shifts_organization_id_source_id_id` — `UNIQUE (organization_id, source_id, id)`
- `CREATE INDEX ix_shifts_source_start ON public.shifts USING btree (source_id, start)`

## simulation_runs

| Поле | Тип PostgreSQL | NULL | По умолчанию в БД |
|---|---|---|---|
| `id` | `character varying(36)` | нет | — |
| `organization_id` | `character varying(36)` | нет | — |
| `source_id` | `character varying(36)` | нет | — |
| `template_shift_id` | `character varying(36)` | да | — |
| `kind` | `character varying(16)` | нет | — |
| `engine_version` | `character varying(32)` | нет | — |
| `status` | `character varying(16)` | нет | — |
| `speed` | `double precision` | нет | — |
| `virtual_start` | `timestamp with time zone` | нет | — |
| `virtual_end` | `timestamp with time zone` | нет | — |
| `virtual_now` | `timestamp with time zone` | нет | — |
| `cursor` | `integer` | нет | — |
| `events_total` | `integer` | нет | — |
| `last_wall` | `timestamp with time zone` | да | — |
| `error` | `text` | да | — |
| `revision` | `integer` | нет | — |
| `created_by` | `character varying(36)` | нет | — |
| `created_at` | `timestamp with time zone` | нет | — |
| `finished_at` | `timestamp with time zone` | да | — |
| `scenario_version_id` | `character varying(36)` | да | — |
| `seed` | `integer` | да | — |
| `start_date` | `character varying(10)` | да | — |
| `consecutive_tick_failures` | `integer` | нет | 0 |

- `ck_simulation_runs_tick_failures` — `CHECK ((consecutive_tick_failures >= 0))`
- `fk_simulation_runs_data_sources_scope` — `FOREIGN KEY (organization_id, source_id) REFERENCES data_sources(organization_id, id)`
- `fk_simulation_runs_scenario_version` — `FOREIGN KEY (scenario_version_id) REFERENCES scenario_versions(id)`
- `fk_simulation_runs_scenario_versions_scope` — `FOREIGN KEY (organization_id, scenario_version_id) REFERENCES scenario_versions(organization_id, id)`
- `fk_simulation_runs_shifts_scope` — `FOREIGN KEY (organization_id, template_shift_id) REFERENCES shifts(organization_id, id)`
- `simulation_runs_created_by_fkey` — `FOREIGN KEY (created_by) REFERENCES users(id)`
- `simulation_runs_organization_id_fkey` — `FOREIGN KEY (organization_id) REFERENCES organizations(id)`
- `simulation_runs_source_id_fkey` — `FOREIGN KEY (source_id) REFERENCES data_sources(id)`
- `simulation_runs_template_shift_id_fkey` — `FOREIGN KEY (template_shift_id) REFERENCES shifts(id)`
- `simulation_runs_pkey` — `PRIMARY KEY (id)`
- `simulation_runs_source_id_key` — `UNIQUE (source_id)`
- `uq_simulation_runs_organization_id_id` — `UNIQUE (organization_id, id)`

## source_files

| Поле | Тип PostgreSQL | NULL | По умолчанию в БД |
|---|---|---|---|
| `id` | `character varying(36)` | нет | — |
| `batch_id` | `character varying(36)` | нет | — |
| `filename` | `character varying(256)` | нет | — |
| `schema` | `character varying(32)` | нет | — |
| `sha256` | `character varying(64)` | нет | — |
| `legacy_text` | `text` | да | — |
| `content_bytes` | `bytea` | да | — |
| `position` | `integer` | да | — |

- `ck_source_files_archive_content` — `CHECK (((content_bytes IS NULL) <> (legacy_text IS NULL)))`
- `source_files_batch_id_fkey` — `FOREIGN KEY (batch_id) REFERENCES import_batches(id)`
- `source_files_pkey` — `PRIMARY KEY (id)`
- `CREATE INDEX ix_source_files_batch_position ON public.source_files USING btree (batch_id, "position")`

## state_observations

| Поле | Тип PostgreSQL | NULL | По умолчанию в БД |
|---|---|---|---|
| `id` | `character varying(36)` | нет | — |
| `shift_id` | `character varying(36)` | нет | — |
| `record_id` | `character varying(64)` | нет | — |
| `start` | `timestamp with time zone` | нет | — |
| `end` | `timestamp with time zone` | да | — |
| `state` | `character varying(16)` | нет | — |

- `ck_state_observations_window` — `CHECK (((("end" IS NULL) OR ("end" > start)) AND ((state)::text = ANY ((ARRAY['RUN'::character varying, 'STOP'::character varying, 'BREAK'::character varying, 'NO_SIGNAL'::character varying])::text[]))))`
- `state_observations_shift_id_fkey` — `FOREIGN KEY (shift_id) REFERENCES shifts(id)`
- `state_observations_pkey` — `PRIMARY KEY (id)`
- `state_observations_shift_id_record_id_key` — `UNIQUE (shift_id, record_id)`

## stop_events

| Поле | Тип PostgreSQL | NULL | По умолчанию в БД |
|---|---|---|---|
| `id` | `character varying(36)` | нет | — |
| `organization_id` | `character varying(36)` | нет | — |
| `source_id` | `character varying(36)` | нет | — |
| `shift_id` | `character varying(36)` | нет | — |
| `state_record_id` | `character varying(64)` | нет | — |
| `start` | `timestamp with time zone` | нет | — |
| `end` | `timestamp with time zone` | нет | — |

- `ck_stop_events_window` — `CHECK (("end" > start))`
- `fk_stop_events_shifts_scope` — `FOREIGN KEY (organization_id, source_id, shift_id) REFERENCES shifts(organization_id, source_id, id)`
- `fk_stop_events_state_record` — `FOREIGN KEY (shift_id, state_record_id) REFERENCES state_observations(shift_id, record_id) DEFERRABLE INITIALLY DEFERRED`
- `stop_events_organization_id_fkey` — `FOREIGN KEY (organization_id) REFERENCES organizations(id)`
- `stop_events_shift_id_fkey` — `FOREIGN KEY (shift_id) REFERENCES shifts(id)`
- `stop_events_source_id_fkey` — `FOREIGN KEY (source_id) REFERENCES data_sources(id)`
- `stop_events_pkey` — `PRIMARY KEY (id)`
- `stop_events_shift_id_state_record_id_key` — `UNIQUE (shift_id, state_record_id)`

## users

| Поле | Тип PostgreSQL | NULL | По умолчанию в БД |
|---|---|---|---|
| `id` | `character varying(36)` | нет | — |
| `username` | `character varying(64)` | нет | — |
| `display_name` | `character varying(128)` | нет | — |
| `email` | `character varying(256)` | да | — |
| `password_hash` | `character varying(256)` | нет | — |
| `is_active` | `boolean` | нет | — |
| `created_at` | `timestamp with time zone` | нет | — |

- `users_pkey` — `PRIMARY KEY (id)`
- `users_username_key` — `UNIQUE (username)`
