---
description: "Implementation tasks for the PostgreSQL 19 upgrade and migration"
---

# Tasks: PostgreSQL 19 Upgrade and Migration

**Input**: [spec.md](spec.md), [plan.md](plan.md), [research.md](research.md), [data-model.md](data-model.md), [operator contract](contracts/postgres-upgrade.md), [quickstart.md](quickstart.md)

**Branch**: `068-postgresql-19-upgrade`

**Tests**: Required for changed behavior. All migration, failure, recovery and startup scenarios use synthetic data on an isolated real Docker/Compose PostgreSQL 16/19 environment. Existing backend/frontend regression checks remain required.

**Organization**: Setup, shared prerequisites, three user-story increments, and cross-cutting acceptance. The production deployment, merge and deletion of the retained source require separate authorization. Completion of a development task does not authorize these actions.

## Format: `[ID] [P?] [Story] Description`

- **[P]** identifies work that can proceed alongside another independent task after its listed prerequisites; do not edit the same file concurrently.
- **[US1]**, **[US2]**, **[US3]** identify the three user stories in the feature specification.
- Task IDs are sequential; each task identifies the files or evidence record to update. Record actual test results in `spec.md` before checking a verification task complete.

## Phase 1: Setup (Shared Infrastructure)

**Purpose**: Establish a safe and reproducible development environment.

- [X] T001 Confirm the active branch `068-postgresql-19-upgrade`, `.specify/feature.json`, and the repository rules in `docs/AGENTS.md`; preserve existing changes and record the starting commit in `docs/specs/068-postgresql-19-upgrade/spec.md`.
- [X] T002 Verify Bun, Docker Engine, Compose v2, isolated Docker context, available storage, PG16/PG19 Alpine image manifests and the existing Python 3.13/frontend toolchain using `docs/specs/068-postgresql-19-upgrade/quickstart.md`; resolve the observed missing Compose plugin through an authorized compatible test environment before claiming any integration result. Record real image versions/digests and tool results in `docs/specs/068-postgresql-19-upgrade/spec.md`. Do not use the live NAS or production `.env`.
- [X] T003 [P] Create the opt-in disposable fixture runner in `tests/integration/postgres19-fixtures.ts` for unique project names, explicit isolated context, internal networks, synthetic configuration, test-owned volumes and scoped cleanup; create PG16 using the existing application image/schema and seed all model tables, custom database/role, settings including synthetic secrets, non-default sequence state, timezone/null/JSON/decimal values, open visits/cycles and uploads. Refuse production scopes, use mock Tuya and record fixture identity without secrets.
- [X] T004 [P] Capture the existing backend/frontend regression baseline using `conftest.py`, `tests/`, `frontend/package.json` and `deploy.sh validate`; document actual results and existing failures in `docs/specs/068-postgresql-19-upgrade/spec.md`. Verify the original PG16 runtime and Alembic head on the disposable fixture after T003; no application schema changes are planned.

**Checkpoint**: Isolated fixture and prerequisite evidence are available. If a real Compose environment is unavailable, unrelated code work may proceed, but real integration acceptance remains blocked.

## Phase 2: Foundational (Blocking Prerequisites)

**Purpose**: Establish the runtime and authorization boundary protecting all stories.

- [X] T005 [P] Add command contract and state-transition unit tests in `tests/integration/postgres19-cli.test.ts` for explicit context/project/target, migration source, fresh-mode distinction, correct exit codes, durable state validation, conflicting commands, safe argument arrays and secret-free reports, following `contracts/postgres-upgrade.md` and `data-model.md`. Use synthetic/mocked operations only for this unit boundary.
- [X] T006 [P] Add real startup/guard scenarios in `tests/integration/postgres19.test.ts` for wrong major, missing or malformed marker, system-ID mismatch, absent/empty external volume, unactivated target, check-only mode, app-only startup against PG16 and successful initialized PG19 startup. Cover direct Compose and normal deployment behavior before implementing the guard.
- [X] T007 Implement shared CLI parsing, Docker context/project/volume identity inspection, safe subprocess calls (argument arrays), restricted artifact handling and redacted reports in `scripts/postgres-upgrade.ts`; implement contract exit codes, durable atomic stage receipts, state validation and an exclusive per-engine/project/source/target lock that also prevents overlapping invocations from different control processes. Fail closed on ambiguous state, stale lock or invalid identity and test recovery of interrupted state.
- [X] T008 [P] Implement the thin check-only/startup guard in `scripts/postgres19-entrypoint.sh` and `Dockerfile.postgres19`, using stable `postgres:19-alpine`, correct PGDATA, expected explicit volume identity, PG_VERSION and matching activation marker/system identifier before delegating to the official entrypoint; reject uninitialized, incomplete and wrong clusters without initializing. Never execute marker contents or display secrets.
- [X] T009 [P] Enforce Compose-only expected database major in the existing authenticated online startup path in `alembic/env.py`; refuse PG16 before application migration/startup, while preserving normal SQLite and local development behavior when the expectation is absent. Exercise existing Alembic history on isolated servers.
- [X] T010 Update `docker-compose.yml` to use the guarded PG19 image and explicitly named external `POSTGRES19_VOLUME` mounted at `/var/lib/postgresql`, preserve existing app/DB configuration and `uploads_data`, set the Compose-only major expectation, and verify authenticated DB access plus major in the DB healthcheck. No automatic creation of PG19 target or implicit migration; confirm direct Compose startup fails before replacing data if the target is missing or unactivated.
- [X] T011 Update `deploy.sh` so `validate` remains local and the production command fails on feature branches before pull/push/SSH; on the authorized merged release, perform check-only inspection of the exact target before normal remote Compose replacement, with actionable migration/fresh-init guidance on failure. Verify with a test double that no remote deployment or push runs on a feature branch or a failed target preflight.
- [X] T012 Run `bun test tests/integration/postgres19-cli.test.ts` and the real foundational tests in `tests/integration/postgres19.test.ts`; prove the guard refuses missing, wrong and partial targets and accepts only correctly identified, activated PG19. Verify no pre-existing PG16 data was modified by failed direct Compose/deploy attempts. Record results in `docs/specs/068-postgresql-19-upgrade/spec.md`.

**Checkpoint**: Ordinary startup is safe and the common command/state contract is ready. Test fixtures can create activation evidence independently for this guard test. No production deployment is authorized.

## Phase 3: User Story 1 - Upgrade an existing installation (Priority: P1)

**Goal**: Perform a direct PG16→19 upgrade into a separate volume while preserving all source data, settings, privileges, sequence state and uploads.

**Independent Test**: Populate a disposable PG16 fixture, perform preflight, prepare and activation with non-default DB/role, compare all records and upload checksums before cutover, and prove the resulting PG19 application can read historical data and insert valid new records. This is the first demonstrable increment, not a production release.

### Tests for User Story 1

- [X] T013 [P] [US1] Extend `tests/integration/postgres19-cli.test.ts` with migrate preflight/status/prepare/activate contract checks for exact source/target identities, unsupported major, missing image/space/credentials, pending Alembic heads, failure exit codes and rejection of an ambiguous target.
- [X] T014 [P] [US1] Extend `tests/integration/postgres19.test.ts` with real PG16→19 transfer coverage using the synthetic fixture: source writes included to the boundary, quiescence, cold backup manifest and restoration, role/database ownership and grants, original row/sequence/secret/UTC/JSON/decimal equality, uploads, actual app-role TCP login, default-name `postgres` collision case, corrupt/missing row refusal and post-cutover read/write. Assert test writes on the candidate clone do not change final destination.

### Implementation for User Story 1

- [X] T015 [US1] Implement read-only migration `preflight` and `status` in `scripts/postgres-upgrade.ts` to identify actual mounted source and project by Docker labels/engine/volume/system ID, check PG16 and current Alembic head(s), database/roles, extensions/tablespaces/locale, app credentials, image availability and required disk space on control host and Docker host. Reject unsupported/ambiguous state, pending revisions and incompatible auth without altering source; give actionable redacted status and maintenance estimate based on available rehearsal evidence (FR-002, FR-003, FR-013).
- [X] T016 [US1] Implement the migration preparation maintenance boundary in `scripts/postgres-upgrade.ts`: confirm identity and lock, stop all app/ingestion writers and shut source DB down cleanly, verify absence of writers/writable mounts, and retain actual source PG16 volume, image/configuration and upload mount identities. Capture the maintenance interval and document possible unreplayed device events (FR-004, FR-007).
- [X] T017 [US1] Implement protected PG16 cold recovery and uploads capture in `scripts/postgres-upgrade.ts`: compute stopped-source/cold-archive manifests, protect artifacts and metadata, restore an isolated PG16 copy and verify it boots with expected schema, credentials and data. Preserve original runtime and rollback information. Stop before transfer if recovery is unverified (FR-003, FR-005, FR-007, FR-013).
- [X] T018 [US1] Implement PG19 logical transfer in `scripts/postgres-upgrade.ts` using PG19 `pg_dump --format=custom --quote-all-identifiers` and `pg_dumpall --globals-only --quote-all-identifiers` from the verified PG16 clone. Initialize an explicitly owned, unactivated PG19 target privately; restore globals with `psql -X -v ON_ERROR_STOP=1`, database with `pg_restore --exit-on-error --create`, handle maintenance/default database collision and temporary bootstrap role without suppressing restore errors, preserve owners/ACL/roles/password verifiers/sequences, retire temporary administrative login and run ANALYZE. No reuse or deletion of the original source (FR-001, FR-002, FR-005, FR-013).
- [X] T019 [US1] Implement private integrity comparison in `scripts/postgres-upgrade.ts` for all actual user tables and schema objects including `alembic_version`, complete typed values, PK/FK/constraints, sequence definitions and exact `last_value`/`is_called`, effective role/ACL/login, source/target identity and upload manifest/photo references; isolate secret comparison from report output. Compare source/target at the same schema head and refuse incomplete or corrupted targets (FR-005, FR-006).
- [X] T020 [US1] Implement candidate application validation in `scripts/postgres-upgrade.ts` and `tests/integration/postgres19-fixtures.ts`: run actual app image against a disposable candidate clone with separately copied uploads, synthetic config/mock Tuya and no live-network attachment; verify Alembic no-op, authenticated SQL and representative reads/writes. Repeat final target parity and stop staging before activation; no application startup writes may affect final candidate (FR-006, FR-011).
- [X] T021 [US1] Implement `activate` in `scripts/postgres-upgrade.ts` to recheck verified recovery, parity, project/target identity, source quiescence and staging shutdown; publish marker atomically with target system ID and durable activation boundary, then start normal Compose with actual uploads. Verify authenticated PG19 and app data/read/write readiness, record duration and leave source stopped; completed reruns report success without writing data (FR-006, FR-007, FR-010).
- [X] T022 [US1] Execute US1 real PostgreSQL migration tests in `tests/integration/postgres19.test.ts` and contract tests in `tests/integration/postgres19-cli.test.ts`; compare 100% committed source records and upload files, preserve original volume, verify successful inserts and measure maintenance duration. Record exact image, integrity and result evidence in `docs/specs/068-postgresql-19-upgrade/spec.md` (SC-001, SC-005).

**Checkpoint**: Direct migration is demonstrably functional on an isolated installation, with no silent empty destination or unverified activation.

## Phase 4: User Story 2 - Recover safely from an unsuccessful upgrade (Priority: P1)

**Goal**: Recover from interrupted preparation or failed integrity checks; retry safely and prevent stale-source rollback after PG19 writes.

**Independent Test**: From a disposable source, interrupt export/restore, fail candidate validation, retry and restore the original PG16 service before activation. In a separate activated run, insert a PG19 record, attempt rollback and verify refusal plus survival of the new record and recovery on PG19.

### Tests for User Story 2

- [X] T023 [P] [US2] Extend `tests/integration/postgres19-cli.test.ts` with interrupted and ambiguous state, lock conflicts, invalid/missing receipts, marker publication crash window, conflicting run IDs, source writes resumed, three completed reruns and post-activation rollback refusal/exit code 4. Assert no destructive command targets original/active storage.
- [X] T024 [P] [US2] Extend `tests/integration/postgres19.test.ts` with injected export/restore interruption, failed backup/validation, partial target, concurrent preparation, valid retry, source restart and changed baseline, cold recovery and exact PG16 rollback; insert a committed PG19 row and exercise PG19 recovery/forward repair with that row retained. Test repeated completed operation and failed ordinary startup without source loss.

### Implementation for User Story 2

- [X] T025 [US2] Implement recoverable failure recording and `prepare --run-id` resume in `scripts/postgres-upgrade.ts`: reconcile durable stage with actual resources and marker, preserve failed artifacts, resume only verified phases or create a new explicitly identified candidate, invalidate old parity when source resumed writes, and avoid reapplying migration to active target (FR-008).
- [X] T026 [US2] Implement pre-activation `rollback` in `scripts/postgres-upgrade.ts` using the captured exact PG16 runtime/configuration/source/upload volumes or verified cold recovery point; stop staging, prevent activation, restore original service, verify authenticated app reads and ingestion readiness, and keep source/candidate evidence protected (FR-008, FR-009).
- [X] T027 [US2] Enforce durable activation as the earliest possible write boundary in `scripts/postgres-upgrade.ts`, reconciling marker and state despite interruption. After any potentially write-capable activation, refuse automatic PG16 restart/rollback and report how to protect current PG19 storage and verify a PG19 recovery/repair; never automatically overwrite an active target (FR-008, FR-009).
- [X] T028 [US2] Execute recovery/failure tests in `tests/integration/postgres19.test.ts` and `tests/integration/postgres19-cli.test.ts`, including real restore from protected PG19 recovery artifact on a disposable recovery target after an acknowledged new write. Compare source or recovered target records and document zero lost committed rows, three successful read-only reruns, failure-specific outcomes and any unresolved result in `docs/specs/068-postgresql-19-upgrade/spec.md` (SC-003, SC-006).

**Checkpoint**: Failed pre-activation moves are recoverable and post-activation data cannot be silently discarded by stale-source rollback. Both P1 stories must pass before any live upgrade is considered.

## Phase 5: User Story 3 - Install and operate the new supported database (Priority: P2)

**Goal**: Fresh installations explicitly initialize PostgreSQL 19 and existing activated installations persist across routine deployments, restart and container recreation while retaining the existing app and backup contracts.

**Independent Test**: Fresh unique project without a PG16 source, explicit init, full Alembic history, activation, real reads/writes, restart and recreation, then v1 backup restore on a separate PG19 installation with valid new identifiers and unchanged secret exclusion.

### Tests for User Story 3

- [X] T029 [P] [US3] Extend `tests/integration/postgres19-cli.test.ts` for explicit fresh preflight/prepare/activate, rejection of prior database/upload/receipt evidence, invalid mode/identity and completed retry without reinitialization.
- [X] T030 [P] [US3] Extend `tests/integration/postgres19.test.ts` for real fresh PG19 initialization, full Alembic upgrade, authentic DB and app startup, second deployment, restart/recreate, persistent data/uploads and v1 API backup/restore with a high existing ID followed by an ordinary new insert. Confirm source application behavior and secret exclusion; compare any suspected sequence restore defect on PG16 as a baseline.

### Implementation for User Story 3

- [X] T031 [US3] Implement explicit `preflight --mode fresh` and `prepare --mode fresh` in `scripts/postgres-upgrade.ts`, refusing any prior deployment or ambiguous evidence, initializing the explicitly owned PG19 external volume privately, running the existing Alembic history and validating schema/app on disposable fixtures before using the shared activation flow (FR-001, FR-007, FR-010).
- [X] T032 [US3] Confirm `Dockerfile`, `alembic/env.py`, `requirements.txt` and `app/database.py` work with actual PG19 at the current pinned driver/library versions. Perform narrowly scoped dependency updates only if compatibility/support evidence requires them; keep application API and schema contracts intact (FR-001, FR-011, FR-012).
- [X] T033 [US3] Exercise real PG19 application backup/restore through `app/routers/admin.py` and `tests/integration/postgres19.test.ts`, including next generated ID, photo retrieval and excluded secret settings. If a sequence bug is reproduced against PG16/PG19 and blocks the required contract, implement only the proven correction at the restore boundary and retain regression coverage; preserve v1 archive shape (FR-011).
- [X] T034 [US3] Execute fresh/restart/recreate, ordinary redeploy, backup/restore and app contract scenarios from `tests/integration/postgres19.test.ts` and `tests/integration/postgres19-cli.test.ts`; verify database and upload persistence after at least one restart and one recreation, no implicit initialization/migration, and full app contract functionality. Record evidence in `docs/specs/068-postgresql-19-upgrade/spec.md` (SC-002, SC-004).

**Checkpoint**: All three stories work on disposable real PG19 with data continuity and required recovery behavior.

## Phase 6: Polish & Cross-Cutting Concerns

**Purpose**: Integrate tests, operator documentation, security, runtime baseline and evidence for the entire feature.

- [X] T035 [P] Write `docs/POSTGRESQL_UPGRADE.md` with actual commands (fresh, migrate, prepare, activate, status, retry, rollback), prerequisites and explicit project/volume configuration, maintenance boundaries, separate PG19 recovery after activation, backups/artifact permissions, device reconciliation limits, NAS platform/capacity checks, and applicable deployment/backup registration. Link from `README.md`; include evidence required for an authorized live migration, not live execution.
- [X] T036 [P] Verify all existing backend contracts using `tests/test_api_visits.py`, `tests/test_api_cats.py`, `tests/test_api_cleaning_cycles.py`, `tests/test_api_dashboard.py`, `tests/test_api_diagnostics.py`, `tests/test_api_display.py`, `tests/test_app_settings.py`, `tests/test_api_admin_backup_restore.py`, `tests/test_api_admin_tuya_config.py`, `tests/test_health.py`, `tests/test_poller.py`, `tests/test_timezones.py` and `tests/test_openapi.py`; run full pytest and real PG19 checks for DB-backed route, local-day, polling/webhook, OpenAPI and display behavior with mock device integration. Record counts and any fixed regressions in `docs/specs/068-postgresql-19-upgrade/spec.md` (FR-011).
- [X] T037 [P] Audit `scripts/postgres-upgrade.ts`, `scripts/postgres19-entrypoint.sh`, `docker-compose.yml`, `deploy.sh` and `tests/integration/postgres19.test.ts` for secret-free logs/receipts, protected recovery and temporary authentication artifacts, safe argument arrays, source/target ownership, no weakened authentication, isolated fixture topology and test-owned cleanup. Exercise runtime failure redaction with synthetic secret values (FR-013, SC-006).
- [X] T038 Run `./deploy.sh validate`, required frontend lint/tests/build and repository-approved dependency/security audit from `frontend/package.json` and its lockfile; resolve every warning, vulnerability and error from required package-manager/audit commands and rerun affected lint/test/build/audit gates. Run full backend regression tests again following any driver change. Record outcomes in `docs/specs/068-postgresql-19-upgrade/spec.md`; no unresolved finding may count as a pass (FR-011, FR-012, SC-004).
- [X] T039 Run the complete end-to-end [quickstart](quickstart.md), including `bun test tests/integration/postgres19-cli.test.ts` and opt-in real `tests/integration/postgres19.test.ts`, on an isolated functioning Docker/Compose environment. Capture measured outage, actual PG16/19 version/image architecture and digest, every failure scenario, parity, recovery, startup and normal redeploy result. Reconcile all 13 FRs and six SCs in `docs/specs/068-postgresql-19-upgrade/spec.md`; an unavailable or failing check remains open.
- [X] T040 After T039 confirms compatibility, synchronize runtime and deployment references in `docs/SPECIFICATION.md`, `docs/codebase-research.md`, `README.md` and `.specify/memory/constitution.md` with the verified PG19 baseline. Update both constitution PG16 runtime references, Sync Impact Report and patch version, checking applicable Spec Kit templates and updating only genuinely affected baseline references. Ensure migration path and source recovery references accurately retain PG16 where appropriate (FR-012).
- [X] T041 Review the implemented feature against `docs/specs/068-postgresql-19-upgrade/spec.md`, `plan.md`, `data-model.md`, `contracts/postgres-upgrade.md` and `quickstart.md`. Confirm all prior verification passes, no outstanding secret or durability finding, exact documentation and actual file/config behavior, and no unrelated working-tree changes included. Record acceptance evidence and any remaining blockers; do not merge/deploy or remove retained data.
- [X] T042 Once the feature has all required acceptance evidence, archive `docs/specs/068-postgresql-19-upgrade/` under `docs/specs/archive/068-postgresql-19-upgrade/` and update `docs/IMPROVEMENT_SPECIFICATIONS.md` and `.specify/feature.json` to the archive path; keep all work on the feature branch for separately approved merge. If any acceptance gate is unresolved, keep the feature active and task unchecked.

## Dependencies & Execution Order

### Phase dependencies

```mermaid
flowchart TD
  Setup[Phase 1: Setup] --> Foundation[Phase 2: Shared guard and contract]
  Foundation --> US1[Phase 3: Existing installation migration]
  US1 --> US2[Phase 4: Recovery and safe retries]
  US2 --> US3[Phase 5: Fresh installation and operation]
  US3 --> Verify[Phase 6: Full acceptance and archive]
```

### User story dependencies

| Story | Starts after | Independent demonstration | Release dependency |
| --- | --- | --- | --- |
| US1 | Shared foundation (T012) | Populated real PG16→19 migration with parity and valid app data. | Both P1 stories and fresh-install acceptance must pass. |
| US2 | US1 shared migration flow (T022) | Inject interrupted/failed transfer; retry or roll back exact source; protect post-cutover write. | Required for any production cutover. |
| US3 | US2 shared state/recovery flow (T028) | Separate new project, explicit fresh provisioning, restart/recreation, backup/restore. | Required for supported PG19 baseline. |

The flows share `scripts/postgres-upgrade.ts` and the real integration fixture, so the implementation increments are deliberately sequential. Each story can be verified independently on a new isolated fixture; none needs the live system.

### Within each phase and parallel opportunities

- T001 → T002 precede fixture and baseline work; T003 and the existing regression portion of T004 may run concurrently, with fixture-backed PG16 baseline finishing after T003.
- T005 and T006 can be written in parallel. After tests are in place, T007, T008 and T009 touch different production files and can proceed concurrently; T010 integrates T008/T009, T011 follows T010, T012 tests the combined foundation.
- US1: T013 and T014 use separate test files. T015–T021 share the orchestration file and run sequentially; T022 verifies the increment.
- US2: T023 and T024 run concurrently. T025–T027 are sequential state/recovery changes, followed by T028.
- US3: T029 and T030 run concurrently. T031–T033 are implementation/compatibility work, followed by T034.
- T035, T036 and T037 work on distinct documentation and checks; complete all before T038–T042. Coordinate any defect fix before rerunning final gates. T040 follows actual verification, T041 reviews the combined result, T042 archives only complete work.

## Parallel examples

| Phase | Independent work A | Independent work B |
| --- | --- | --- |
| Shared foundation | T005 command/state tests in `tests/integration/postgres19-cli.test.ts` | T006 guard/startup tests in `tests/integration/postgres19.test.ts` |
| US1 | T013 migration command contract | T014 real data-transfer and parity tests |
| US2 | T023 invalid-state/retry/rollback command checks | T024 real interruption and recovery scenarios |
| US3 | T029 fresh-mode command/state contract | T030 real fresh install, persistence and backup tests |
| Final | T035 operator documentation | T036 application regression checks |

## Requirement traceability

| Requirement | Implementation / verification tasks |
| --- | --- |
| FR-001 | T002, T008, T010, T018, T031, T032, T034, T039 |
| FR-002 | T007, T013–T015, T018, T022, T025 |
| FR-003 | T015, T017, T022, T024, T028 |
| FR-004 | T014, T016, T022, T035 |
| FR-005 | T014, T017–T019, T022 |
| FR-006 | T012, T019–T022, T024 |
| FR-007 | T008, T010, T012, T016–T017, T021, T031, T034 |
| FR-008 | T007, T023–T028 |
| FR-009 | T023–T028, T035 |
| FR-010 | T006, T008–T012, T021, T029–T031, T034 |
| FR-011 | T020, T030, T032–T034, T036, T038, T039 |
| FR-012 | T002, T032, T035, T038–T041 |
| FR-013 | T005, T007, T015, T017–T019, T028, T037 |
| SC-001 | T022, T039 |
| SC-002 | T022, T034, T039 |
| SC-003 | T028, T039 |
| SC-004 | T034, T036, T038, T039 |
| SC-005 | T022, T035, T039 |
| SC-006 | T028, T037, T039 |

## Implementation Strategy

### MVP first

Complete Setup and Foundational tasks, then implement and validate US1 using the populated disposable PG16 fixture. This establishes that the chosen direct migration works. A production-ready minimum also requires US2, because a failed migration without tested rollback would violate the spec. The requested supported runtime includes US3 and final acceptance before any merge or deployment.

### Incremental delivery

1. Establish isolated test environment, guard and command contract (T001–T012).
2. Deliver a working existing-installation migration, proven by real data comparison (T013–T022).
3. Exercise failure, retry, rollback and post-activation recovery (T023–T028).
4. Verify explicit fresh setup and persisted everyday operation (T029–T034).
5. Complete all cross-cutting checks, documentation and feature archive (T035–T042).

### Notes

- Prefer tests that fail for the intended missing behavior before changes and pass afterward. SQLite regression tests complement actual PG16/19 migration and app probes; they cannot establish server compatibility alone.
- Record blockers when tooling or evidence is unavailable; do useful independent work while recovering them. Do not mark an unexecuted check complete. Production migration, merge and source removal are separately authorized actions.
