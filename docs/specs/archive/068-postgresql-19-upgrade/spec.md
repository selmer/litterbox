# Feature Specification: PostgreSQL 19 Upgrade and Migration

**Feature Branch**: `068-postgresql-19-upgrade`

**Created**: 2026-12-20

**Status**: Implemented and verified on isolated installations, awaiting separately approved merge and production migration

**Input**: User description: "Ik zou de ondersteunde database willen upgraden tot Postgresql 19 met bijbehorend migratie pad"

## Ideal State

L3: Litterbox runs on PostgreSQL 19 for both new and existing installations, with a dependable upgrade that preserves the complete household record and can be safely recovered if anything fails.

L2: The operator can upgrade the supported deployment in a single planned maintenance window with confidence in the outcome.

- Existing installations have a repeatable, documented direct upgrade from version 16 to 19.
- Every persisted record, configuration value, relationship and uploaded photo survives the upgrade.
- A failed or interrupted migration can be retried or rolled back without losing committed data.
- Fresh installations, normal deployments and ongoing application operation use the new supported baseline consistently.

## Vision

The operator can upgrade the database with the same confidence as an ordinary Litterbox release, knowing exactly when maintenance begins, whether migration succeeded, and how to recover. Historical health information remains available and new visits continue to be recorded after cutover.

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Upgrade an existing installation (Priority: P1)

As a Litterbox operator, I can migrate my existing PostgreSQL 16 installation directly to PostgreSQL 19 with all of its history, settings and photos intact.

**Why this priority**: Existing household records cannot necessarily be recreated from the device. A version upgrade must protect them.

**Independent Test**: Rehearse the documented migration on an isolated PostgreSQL 16 installation populated with representative historical data, settings and uploads; compare the source and destination and verify normal Litterbox operation.

**Acceptance Scenarios**:

1. **Given** a working version 16 installation with data and custom database credentials, **When** the operator completes the upgrade, **Then** version 19 serves the same committed data, settings, photos and application behavior and can accept new records with valid identifiers.
2. **Given** migration preflight succeeds, **When** the operator begins the maintenance window, **Then** writes are quiesced until the data transfer and integrity checks succeed; the operator can see the migration outcome and resume normal operation.
3. **Given** an existing version 16 data volume, **When** an ordinary deployment is attempted without a completed migration, **Then** it cannot silently start Litterbox against an empty replacement database or overwrite the source.

---

### User Story 2 - Recover safely from an unsuccessful upgrade (Priority: P1)

As an operator, I can recover the working installation or resume a failed migration without losing data or accidentally repeating a destructive operation.

**Why this priority**: A partial database migration must not turn a recoverable maintenance failure into permanent data loss.

**Independent Test**: Simulate an interrupted transfer, failed validation and repeated invocation in an isolated installation, and exercise the documented rollback.

**Acceptance Scenarios**:

1. **Given** preflight detects insufficient storage, missing backup, incompatible source or unavailable target image, **When** migration is requested, **Then** it reports the specific blocker and leaves the working source intact.
2. **Given** transfer or validation fails before cutover, **When** the operator follows the recovery procedure, **Then** version 16 can resume with every pre-migration record and configuration value intact.
3. **Given** a successful migration or an interrupted prior attempt, **When** the procedure is invoked again, **Then** it safely recognizes the state and avoids duplicate records, source deletion or overwriting a live target.
4. **Given** version 19 has already accepted new writes, **When** recovery is needed, **Then** the procedure protects those writes and identifies a safe recovery point; it never silently restores a stale version 16 snapshot.

---

### User Story 3 - Install and operate the new supported database (Priority: P2)

As an operator, I can install a new Litterbox instance with PostgreSQL 19, restart or redeploy it routinely, and use existing application features and backups as before.

**Why this priority**: The supported baseline must work throughout the installation lifecycle without requiring a previous PostgreSQL 16 installation.

**Independent Test**: Bring up the production-shaped stack with empty disposable volumes, verify the database version and application schema, create records, recreate containers, and verify persistence and application backup/restore.

**Acceptance Scenarios**:

1. **Given** an explicitly fresh installation, **When** the documented startup procedure runs, **Then** the database is version 19, the complete schema is created and the application becomes ready.
2. **Given** a healthy version 19 installation, **When** services are restarted, containers recreated or the normal deployment is repeated, **Then** all data and uploads persist and the database does not undergo another major upgrade.
3. **Given** an existing application backup archive, **When** it is restored on a disposable version 19 installation, **Then** its supported non-secret records and uploaded files are restored according to the existing backup contract.

### Edge Cases

- Empty but initialized version 16 database, populated database, and a source with a pending application schema migration.
- Non-default database name or role, database-managed secrets, sequence values ahead of the largest record ID, null values, and timestamps around daylight-saving transitions.
- Active visit or cleaning cycle at maintenance start, concurrent API or ingestion writes, and device events occurring while ingestion is unavailable.
- Insufficient storage, unreadable backup, interrupted or partial transfer, failed schema upgrade, target startup failure, and failed integrity or readiness checks.
- Pre-existing target volume, source volume with an unexpected major version, and a failed upgrade followed by ordinary deployment or a retry.
- Completed upgrade followed by container recreation or a later failure after new version 19 writes.

## Requirements *(mandatory)*

### Functional Requirements

- **FR-001**: New supported Docker installations MUST use a stable, explicitly major-versioned PostgreSQL 19 release compatible with the deployment platform; the version 16 baseline MUST remain available for the migration and pre-cutover recovery path.
- **FR-002**: Existing PostgreSQL 16 deployments MUST have a documented, repeatable direct migration to PostgreSQL 19. The procedure MUST distinguish existing, fresh, partially migrated and already migrated installations, and report unsupported or ambiguous states before modifying data.
- **FR-003**: The migration MUST verify prerequisites, including source identity and version, destination availability, storage capacity, access permissions and a recoverable backup, before cutover. It MUST provide an expected maintenance window and an operator-readable success or failure result.
- **FR-004**: The migration MUST prevent concurrent application and ingestion writes during the final consistent transfer and validation. Every committed source record at the maintenance boundary MUST be preserved, and any unobservable device-event interval MUST be documented with the available reconciliation and recovery behavior.
- **FR-005**: The destination MUST preserve all application tables and rows, primary/foreign-key relationships, schema revision, sequence state sufficient for subsequent inserts, timestamp semantics, settings including database-held secrets, and effective database access. Uploaded photos MUST remain available and their stored references valid.
- **FR-006**: The destination MUST pass integrity and application compatibility checks before normal writes resume. A missing, incomplete or incorrect migrated database MUST never be accepted as a healthy replacement merely because the database process starts.
- **FR-007**: PostgreSQL 19 data MUST persist across routine service restart, container recreation and deployment. The version 16 source storage and verified recovery artifacts MUST be protected from overwrite or deletion during migration; source cleanup is separately authorized after acceptance.
- **FR-008**: A failed or interrupted migration MUST leave a recoverable source, report the failed stage, and have a documented retry or rollback path. Repeating the migration MUST avoid duplication and must not overwrite an already active destination.
- **FR-009**: The recovery instructions MUST distinguish rollback before production writes resume from recovery after new writes occur. Any later recovery MUST protect committed version 19 changes or stop before a data-losing action. The pre-cutover rollback procedure MUST restore version 16 service and configuration using the verified source or recovery artifact.
- **FR-010**: Fresh setup, application startup and existing deployment tooling MUST correctly handle the new database baseline and current schema. A normal deployment against an unmigrated version 16 installation MUST either follow the approved migration path or stop with actionable guidance before changing the database.
- **FR-011**: Existing public API, frontend, firmware, poller/webhook and application backup/restore contracts MUST continue to operate with their existing semantics, including local-day and UTC timestamp handling.
- **FR-012**: The supported runtime baseline, setup, upgrade, backup, rollback and deployment documentation MUST agree with the verified configuration, including any relevant driver compatibility changes and NAS-specific prerequisites.
- **FR-013**: Migration artifacts, credentials and secret values MUST stay access-restricted; routine command output, source control and application backup exports MUST never expose them. Progress and validation results MUST identify the failed stage without disclosing sensitive content.

### Key Entities *(include if feature involves data)*

- **Source database**: Existing PostgreSQL 16 cluster, database identity, roles, persisted records and schema revision at the maintenance boundary.
- **Target database**: PostgreSQL 19 cluster with equivalent application data, access privileges, schema and durable storage.
- **Recovery point**: Verified database recovery artifact, associated application configuration and uploads, source identity and maintenance boundary.
- **Migration outcome**: Source and target identity, migration stage, integrity result, completion time, and whether writes have resumed.

### Contract and Compatibility Impact *(mandatory)*

- **Affected API routes/contracts**: All database-backed routes, `/health`, OpenAPI, polling and `/webhook/tuya`, `/display/summary`, and the Admin backup/restore endpoints are regression boundaries. Existing code references include `app/main.py`, `app/database.py`, `app/models.py`, `app/schemas.py`, `app/routers/`, `app/poller.py`, `app/poller_runtime.py`, and `frontend/src/api/client.js`.
- **Backwards compatibility requirement**: Existing API fields, units, behavior, identifiers, local-day boundaries, backup archive format v1 and secret exclusion policy are preserved. No new application-facing contract is required.
- **Frontend/firmware/client impact**: Existing dashboard, visit history, weights, cleaning cycles, cat records, photos, diagnostics, administration, device integration and ESP32 display must continue to consume their current contracts.

### Data, Migration, and Backup Impact *(mandatory)*

- **Persistence impact**: `docker-compose.yml` currently uses `postgres:16-alpine` and `postgres_data` at `/var/lib/postgresql/data`; `uploads_data` holds uploaded photos. The official image uses a different, major-specific data directory layout from version 18 onward. The supported destination must explicitly account for the PostgreSQL 19 layout and the actual source and destination volumes.
- **Migration requirement**: This is a database-server major-version migration. Existing Alembic history in `alembic/versions/` and `alembic/env.py` remains applicable. `Dockerfile` currently runs `alembic upgrade head` before serving the app; verify this works for fresh and migrated databases. No application schema change is required by the requested version upgrade itself.
- **Backup/restore impact**: `app/routers/admin.py` exports model-backed records and uploads but deliberately omits secret `app_settings` values. That existing portable archive remains compatible, but a migration recovery point must also preserve database-held secrets, access, sequence metadata and the database schema revision. Validate a recovery artifact by restoration before relying on it.
- **Rollback boundary**: Retain the original version 16 database and corresponding configuration until migration acceptance. Record when production writes resume and document the distinct post-cutover recovery path, so reverting to an old source does not silently discard newer records.

### Security, Secrets, and Observability *(mandatory)*

- **Security/secrets impact**: The migration handles household history, database credentials and database-held Tuya settings. Risks include exposed recovery artifacts, accidentally logged credentials, misidentified volumes, and unauthorized destructive actions. Keep recovery artifacts local or in authorized protected backup storage, restrict access, redact reports and retain the existing backup archive's secret exclusion behavior. No authentication or network-exposure changes are in scope.
- **Observability impact**: Record preflight, backup verification, source write quiescence, transfer, data validation, application readiness, cutover and recovery outcomes with clear failure diagnostics. A database accepting connections alone is insufficient proof of application readiness.
- **Operational assumptions**: The supported deployment is the existing Compose/NAS model with its named volumes and current configuration inputs. `deploy.sh` currently deploys by pulling changes and running Compose remotely. The operator explicitly schedules maintenance; actual deployment topology and capacity are checked during planning or preflight.

### Required Tests and Verification *(mandatory)*

| Criterion | Falsifying probe / required evidence |
| --- | --- |
| FR-001, FR-007, FR-010 | Start a fresh production-shaped disposable stack, verify the running major version and actual mounted data location, create data and recreate containers; ordinary deployment with an unmigrated source must stop safely or complete the approved migration. |
| FR-002, FR-003, FR-004 | Rehearse direct 16-to-19 migration from a populated source. Exercise preflight failures, concurrent writers, unsupported source version and an existing target. Verify that final source writes are included and maintenance boundaries are recorded. |
| FR-005, FR-006 | Compare all persisted application tables by counts and deterministic row contents, schema/revision, relationship integrity, effective privileges, secret setting equivalence without revealing values and upload checksums. Check next inserts, timestamps and actual app read/write operations. Intentionally omit/corrupt destination data and confirm acceptance fails. |
| FR-008, FR-009 | Interrupt transfer and fail post-transfer validation; exercise retry, repeated completed migration and pre-cutover rollback. Introduce a new committed target record and confirm recovery does not silently discard it. |
| FR-011 | Run the complete existing backend suite and PostgreSQL 19 integration coverage for visits, cats, cleaning cycles, settings, diagnostics, polling/webhook, local-day boundaries, OpenAPI, health, display and backup/restore. Exercise normal frontend flows and regression suite against the existing API contract. |
| FR-012 | Check `README.md`, `docs/SPECIFICATION.md`, `docs/codebase-research.md`, `.specify/memory/constitution.md`, applicable dependency manifests, `docker-compose.yml`, `Dockerfile` and `deploy.sh` for agreement with the verified runtime. Review PostgreSQL 17–19 compatibility notes. Run `./deploy.sh validate` before release with the required package-manager, dependency-audit and build checks resolved. |
| FR-013 | Inspect rehearsal logs, generated reports and artifact permissions for secret exposure; run `tests/test_api_admin_backup_restore.py` and `tests/test_api_admin_tuya_config.py` against the relevant regression boundaries. |

Use the existing test fixtures and `tests/test_health.py`, `tests/test_poller.py`, `tests/test_timezones.py`, `tests/test_api_visits.py`, `tests/test_api_cats.py`, `tests/test_api_cleaning_cycles.py`, `tests/test_api_dashboard.py`, `tests/test_api_diagnostics.py`, `tests/test_api_display.py`, `tests/test_app_settings.py` and `tests/test_openapi.py` as applicable. SQLite-based unit tests remain useful; a real PostgreSQL 19 migration rehearsal and startup checks are required to establish server compatibility. Use disposable fixtures, mocked device access and isolated volumes for rehearsal.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: On a representative upgrade, 100% of committed source application rows and uploaded files match the destination at cutover, including settings and identifiers; no missing, duplicate or corrupted records are detected.
- **SC-002**: Both fresh installation and direct existing-installation migration succeed end-to-end, and each retains all test data across at least one restart and one container recreation.
- **SC-003**: Every tested pre-cutover failure scenario is recoverable to the original working installation with zero committed record loss; three successive invocations after a successful rehearsal leave data and schema unchanged by the migration itself.
- **SC-004**: 100% of the existing required regression checks pass, and the operator can view historical data, create new records through ordinary application flows and complete an application backup/restore round trip.
- **SC-005**: A representative rehearsal records the measured maintenance duration and establishes an evidence-based production window. An operator can complete the documented upgrade and rollback rehearsal without undocumented interventions.
- **SC-006**: Zero credential or secret values are exposed in routine migration output or committed artifacts, and every simulated failed migration produces a clear, actionable status.

## Assumptions

- PostgreSQL 16 is the supported source baseline evidenced by the repository. Other source major versions are outside this migration's support scope unless explicitly added later.
- A direct 16-to-19 upgrade is supported upstream. The concrete migration mechanism is selected during planning after reviewing compatibility, maintenance duration, storage and recovery trade-offs.
- PostgreSQL 19 is generally available. Availability of the stable official image for the actual deployment architecture and compatibility of the application driver are verified before implementation acceptance.
- A planned maintenance window is acceptable. The duration is established from a representative rehearsal; uninterrupted recording of events that occur at the device while ingestion is suspended cannot be guaranteed without evidence of upstream replay support.
- Production migration and source-storage removal require separate authorization. The specification covers the repeatable migration path and its rehearsal; no live data or infrastructure is changed by this specification.
- Application feature redesign, backup-format redesign, database engine changes beyond PostgreSQL 19, and unrelated dependency upgrades are out of scope.

## References

- [PostgreSQL supported versions and major-version policy](https://www.postgresql.org/support/versioning/)
- [PostgreSQL 19 cluster upgrade guidance](https://www.postgresql.org/docs/19/upgrading.html)
- [Official PostgreSQL Docker image documentation, including the changed data layout](https://hub.docker.com/_/postgres/)

## Implementation evidence (2026-12-20)

- Branch `068-postgresql-19-upgrade` started at commit `57c94f3c4282e97bdf00bfcac6abed59ece1c22b`. No production service or data has been accessed.
- Docker Engine 29.10.2, checksum-verified temporary Docker Compose 5.8.1, Bun 1.3.10, Python 3.13.18 are available for the isolated rehearsals. Official amd64 image manifests verified: PostgreSQL 16 `sha256:a21b89cba8b1d2fde2c32d6bf5b50d540ab370ac05e93dfc63ad36a8893341ae`, PostgreSQL 19 `sha256:89b4108c50afe016d8515d3476fe68f73c8b2a316d445b08498e14e74451448e`. Actual images pulled; application image built. Test storage preflight measures source size and local capacity.
- Baseline: full existing backend suite 200 passed, frontend 90 passed, lint and production build passed, dependency audit found no vulnerabilities. The backend emits the existing pytest-asyncio fixture-scope deprecation warning. The initial local sandbox ASGI test run stalled; isolated mocked tests succeeded with appropriate process access.
- Focused CLI and startup guard tests: 20 passed, 148 assertions. Real isolated direct Compose guard scenario passed (11 assertions), verifying missing external volume, empty/wrong-major target, PG16 app-only startup refusal, initialized/unactivated target, malformed marker and mismatched system ID, with unchanged source data.
- Real direct migration passed on PostgreSQL 16.16→19.0 (37 assertions, 167.68 seconds total test duration). Source database named `postgres`, all synthetic historical rows, sequence states, role privileges, settings and photo contents compared exactly; late committed source write retained. Actual PG19 routes/webhook, next generated cat ID 901 and three completed retries verified. Post-activation stale-source rollback refused and independent PG19 recovery preserved the new row.
- Real pre-activation rollback passed (136.34 seconds): lock conflict/pending Alembic/conflicting target rejected; candidate corruption blocked activation; exact PG16 baseline and photos restored; a subsequent source write invalidated stale activation. Real transfer-failure/retry passed (21 assertions, 131.41 seconds): injected missing image, storage shortfall and restore failure; partial target retained, replacement candidate verified and rollback restored the exact original data and uploaded bytes.
- Existing application v1 backup restore defects reproduced on real PG16.16: upload mount removal and generated-ID collision both returned HTTP 500. The focused correction retains the mount inode, restores files and advances an owned sequence only when necessary. PG16 restore now returns HTTP 200; restored max ID 200 followed by ID 201; sequence already at 999 retained its high-water mark with next ID 1000. Focused backend tests passed 8/8. PG19 fresh installation, activation and restart/recreation passed before this correction; its portable backup/restore recheck is underway.
- Repository deployment validation (`./deploy.sh validate`) passed again after all application restore changes: 207 backend tests (including retained-workspace isolation/rollback tests), 90 frontend tests, frontend lint and production build. Separate Bun dependency audit reported no vulnerabilities. The existing pytest-asyncio fixture-scope deprecation warning remains unrelated to package-manager/audit results.

### Final integration acceptance

All five real-server scenarios passed in independently scoped disposable Docker/Compose projects. Source and target servers were PostgreSQL 16.16 and PostgreSQL 19.0 on amd64. No production device, database or deployment was accessed.

| Scenario | Actual result | Assertions / total test duration |
| --- | --- | --- |
| Direct Compose/startup guard | Pass. Missing, empty, wrong-major, unactivated and malformed targets rejected; original source unchanged and app-only PG16 startup refused. | 11 / 30.32 s |
| Direct migration, activation and receipt interruption | Pass. Full private typed/catalog/row, role/verifier and eight-sequence comparisons matched; all nine model tables plus `alembic_version`, including late source write, shared events, open visit/cycle, secret/null settings, decimal/time-zone/JSON and photo bytes. The isolated candidate handled real app reads, generated-ID write, synthetic webhook, portable backup/restore and next insert. Activated target read/write, post-write marker/receipt interruption reconciled, stale rollback refused, three completed reruns and independent PG19 recovery preserved the newest record. | 41 / 178.03 s |
| Pre-cutover rollback after container replacement | Pass. Pending schema, conflicting target and lock rejected, candidate row corruption prevented activation. Direct Compose attempted replacement; guarded PG19 exited, app stayed created with no writers. Captured PG16 runtime/configuration/images and original volumes recovered exactly; new source write survived and stale activation was refused. | 25 / 142.56 s |
| Transfer failure and separate retry | Pass. Missing image and insufficient disk preflight stopped without changes; actual `pg_restore` fault after verified cold copy retained partial candidate. New target/run succeeded, then rollback recovered the exact original data and photo. | 21 / 117.69 s |
| Fresh setup, persistence and portable restore | Pass. Full Alembic history on fresh PG19, expanded isolated app backup/restore and webhook probe, normal activation, restart/recreate, PG16 v1 archive restored into mounted PG19 uploads, original photos/IDs, excluded secret settings, subsequent ID generation and DB-backed application routes. | 36 / 121.71 s |

The final audited migration measured **95 seconds** from source quiescence through verified normal PG19 activation on synthetic household fixtures. Previous representative runs measured 92 and 100 seconds. Production maintenance duration depends on its actual storage size, image availability and hardware and must be established through the documented preflight/rehearsal.

Focused CLI/startup contract checks passed 21/21 (153 assertions), and the CLI bundled successfully. The security checks verified restricted artifacts, secret-free command reports, synthetic-only device access, reserved backup workspace protection and refusal of mismatched source/runtime settings. Independent read-only review identified source connection/identity, stale rollback after possible source writes, concurrent receipt selection and maintenance database topology gaps. These were corrected; the audited marker-reconciliation and non-default migration/recovery tests passed. Rehearsal resources were identified and cleaned by fixture ownership.

### Requirement closure

| Requirement | Result and evidence |
| --- | --- |
| FR-001 | Pass — actual stable PG19.0 image, fresh provisioning and retained PG16.16 recovery path. |
| FR-002 | Pass — direct transfer, distinct migration/fresh state and refusal of ambiguous existing target. |
| FR-003 | Pass — preflight fault tests, verified cold recovery, measured maintenance duration and actionable status. |
| FR-004 | Pass — original writers stopped, clean shutdown and late committed setting included; device event interval documented. |
| FR-005 | Pass — full typed data/schema, sequence, role/privilege, secret settings and upload comparisons. |
| FR-006 | Pass — corrupted target refused, cloned API read/write, webhook and archive checks before activation. |
| FR-007 | Pass — restart/recreation with persistent data, original volume retained, fixture cleanup scoped to test resources. |
| FR-008 | Pass — actual restore interruption, retained partial target, safe retry, three read-only completed reruns. |
| FR-009 | Pass — exact PG16 rollback after container replacement, durable source-write boundary and PG19 recovery after activation, interrupted marker/receipt replay. |
| FR-010 | Pass — direct Compose/startup/deploy guard, fresh setup and normal activated redeploy. |
| FR-011 | Pass — 207 backend, 90 frontend, real PG19 route/ingestion/time-zone/data and portable restore checks with valid subsequent identifier. |
| FR-012 | Pass — operator guide, Compose/runtime references, deployment validation and updated constitution baseline; driver unchanged. |
| FR-013 | Pass — private artifact permissions, synthetic credential leakage checks, protected workspace, archived secret exclusion and failure diagnostics. |

| Outcome | Result |
| --- | --- |
| SC-001 | Pass — 100% sample source application records and uploaded files matched at cutover. |
| SC-002 | Pass — fresh and direct-migration deployments verified; fresh restart and recreation retained data. |
| SC-003 | Pass — five real scenarios including failure/recovery, zero lost committed fixture records, three repeated completed runs. |
| SC-004 | Pass — all required regression checks, actual application flows and portable archive round trip. |
| SC-005 | Pass — documented repeatable direct migration and rollback rehearsal, measured 95-second synthetic maintenance interval. |
| SC-006 | Pass — fixture secrets absent from ordinary CLI reports, verified private artifacts and actionable failures. |

Production migration, production storage cleanup, push and merge remain separate authorized actions. Test evidence is confined to synthetic data and the local feature branch.

Final document checks confirmed all 42 tasks complete, all 13 requirements and six success criteria mapped to passing evidence, and correct archive/index pointers. Assay's four deterministic document/safety checks passed; its semantic compilation and STATVS receipt recording were unavailable in the sandbox. The independent automated runtime and repository checks above provide the implementation evidence.

Release compatibility check: retain bounded `json-file` logging on both Compose services (10 MB, three files, compression). Exclude runtime backup directories from Git and Docker build context. The rendered synthetic Compose configuration matched these settings; 21 CLI/guard tests, `deploy.sh validate` and the dependency audit passed after these changes.
