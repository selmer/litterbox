# Quickstart: Validate PostgreSQL 19 Migration

This is the end-to-end validation guide. Commands reference the implemented `scripts/postgres-upgrade.ts` and real-PG integration suite. All actions in this guide are against disposable, explicitly identified test resources. The production procedure and authorization boundary are covered in `docs/POSTGRESQL_UPGRADE.md`.

## 1. Prerequisites

- Working Bun, Docker Engine and Docker Compose v2 with access to stable `postgres:16-alpine` and `postgres:19-alpine` for the chosen test architecture. Enough space for the source, verified backup, isolated clone, target, candidate smoke-test clone and uploads.
- A dedicated local Docker context or isolated test engine. Do not select the live NAS context or attach test services to the live proxy/device network. Use a unique Compose project and explicit synthetic credentials, no production `.env` or device access.
- Repository branch `068-postgresql-19-upgrade`, Python 3.13 environment and existing frontend toolchain per `docs/AGENTS.md`.

```bash
git branch --show-current
bun --version
docker version
docker compose version
docker buildx imagetools inspect postgres:19-alpine
```

Expected: feature branch selected for the original rehearsal; usable Compose; stable 19 image manifest covers target test platform. The initial local Compose gap was resolved with a checksum-verified temporary Compose 5.8.1 plugin during implementation. Require a working isolated Docker/Compose environment before claiming integration acceptance. No live database was inspected.

## 2. Run the existing validation gates

```bash
.venv/bin/python -m pytest tests/ -v
./deploy.sh validate
```

Run the frontend lint/test/build and dependency audit using the documented toolchain and local npm-compatible configuration. The existing deploy validator runs frontend install/lint/tests/build, but does not run the audit itself, so run the required audit separately using the repository-approved package-manager workflow. Resolve every required unresolved warning, vulnerability or error before acceptance; do not treat a skipped command as a passing gate. No production deploy occurs in `validate` mode.

## 3. Real PostgreSQL rehearsal

Opt in explicitly from the repository root:

```bash
LITTERBOX_PG19_INTEGRATION=1 LITTERBOX_TEST_DOCKER_CONTEXT=default bun test tests/integration/postgres19.test.ts
```

Replace `default` with the isolated context if required. The harness must refuse a production context/project, create a unique project, synthetic secret settings and non-default role/database, source at Alembic head, historical app records including open visits and cleaning cycles, sequence gaps and sample uploads. It owns disposable volumes/networks and cleans up only resources identified as test-created. Capture stage outcomes, exact versions/digests, test results and duration without printing fixtures' secret values.

| Scenario | Expected verification |
| --- | --- |
| 16→19 migration | Verified cold PG16 recovery restore, transfer and full source/target row, schema, sequence, role, setting and upload parity before activation; no source writes during maintenance. |
| App compatibility | Probe actual PG19 SQL and database-backed routes, all relevant entity types, local-day/UTC, mocked polling/webhook, display, OpenAPI and normal frontend contract. Existing data remains visible and new inserts receive unused IDs. |
| Fresh install | Explicit provisioning on a separate empty project applies full Alembic history on PG19; actual app startup/read/write, restart and container recreation preserve data. |
| Normal deployment guard | Missing external volume, manually created empty volume, wrong major, wrong or malformed activation marker, unactivated candidate and app-only startup against PG16 all fail safely. Valid activated PG19 restarts/redeploys normally. |
| Preflight and interruption | Wrong source, pending schema revision, unavailable image, insufficient space, failed recovery artifact, conflicting target, interrupted restore, failed integrity check and overlapping run all stop before activation. |
| Retry and rollback | Three successive completed invocations do not change records; pre-cutover rollback resumes exact PG16 source and uploads. Resume after source writes must recapture baseline. |
| Post-cutover recovery | Add a committed PG19 record; attempt stale PG16 rollback and confirm refusal and preservation of that record. Recover using PG19 backup/forward repair in an isolated scenario. |
| Portable backup | Restore v1 archive on disposable PG19, verify data and uploads and secret-exclusion behavior; verify next generated ID against a restored archive containing high existing IDs. Compare PG16 behavior when a defect appears. |
| Security | Backup artifacts and temporary authentication inputs protected; ordinary status, errors and logs contain no credentials/raw records; no test connections to live device or proxy. |

## 4. Exercise the operator interface independently

Use the isolated fixture created by the harness or a separately prepared disposable PG16 installation seeded at repository schema head. Observe the actual volume name and Compose project first. Set the following values to match that fixture, never an existing production service:

```bash
export PG_TEST_CONTEXT=default
export PG_TEST_PROJECT=litterbox-pg19-rehearsal
export PG_TEST_SOURCE=litterbox-pg19-rehearsal_postgres_data
export POSTGRES19_VOLUME=litterbox-pg19-rehearsal_postgres19_data
export PG_TEST_ENV=/path/to/disposable-fixture.env
export PG_TEST_BACKUP_DIR=$(mktemp -d)
```

The backup directory is private and outside the repository. Set `PG_TEST_ENV` to the actual fixture's existing synthetic Compose configuration, never the production `.env`. Run each command with the actual test context/project/volumes and the same backup directory. Set `RUN_ID` to the run identifier reported by `prepare` before subsequent commands.

```bash
bun scripts/postgres-upgrade.ts preflight --mode migrate \
  --context "$PG_TEST_CONTEXT" --project "$PG_TEST_PROJECT" \
  --source-volume "$PG_TEST_SOURCE" --target-volume "$POSTGRES19_VOLUME" \
  --backup-dir "$PG_TEST_BACKUP_DIR" --env-file "$PG_TEST_ENV"

bun scripts/postgres-upgrade.ts prepare --mode migrate \
  --context "$PG_TEST_CONTEXT" --project "$PG_TEST_PROJECT" \
  --source-volume "$PG_TEST_SOURCE" --target-volume "$POSTGRES19_VOLUME" \
  --backup-dir "$PG_TEST_BACKUP_DIR" --env-file "$PG_TEST_ENV"
```

Expected: preflight changes no data. Preparation reports a run ID and `candidate-verified`, retains the original PG16 in a stopped state, and validates recovery artifacts. Direct normal Compose startup against that unactivated target must fail. Confirm source/target and exact volume identities in the redacted status report.

```bash
bun scripts/postgres-upgrade.ts status --run-id "$RUN_ID" \
  --context "$PG_TEST_CONTEXT" --project "$PG_TEST_PROJECT" \
  --source-volume "$PG_TEST_SOURCE" --target-volume "$POSTGRES19_VOLUME" \
  --backup-dir "$PG_TEST_BACKUP_DIR" --env-file "$PG_TEST_ENV"

bun scripts/postgres-upgrade.ts activate --run-id "$RUN_ID" \
  --context "$PG_TEST_CONTEXT" --project "$PG_TEST_PROJECT" \
  --source-volume "$PG_TEST_SOURCE" --target-volume "$POSTGRES19_VOLUME" \
  --backup-dir "$PG_TEST_BACKUP_DIR" --env-file "$PG_TEST_ENV"
```

Expected: activation records the earliest possible write boundary, starts the guarded normal stack, reports actual PG19 authenticated readiness and reaches `complete`. Using the same fixture config, confirm the running DB major and repeat container recreation:

```bash
docker --context "$PG_TEST_CONTEXT" compose --env-file "$PG_TEST_ENV" -p "$PG_TEST_PROJECT" ps
docker --context "$PG_TEST_CONTEXT" compose --env-file "$PG_TEST_ENV" -p "$PG_TEST_PROJECT" up -d --force-recreate
```

The harness checks actual queries and records after recreation; an HTTP 200 or `docker compose ps` alone cannot establish data parity. Repeat the prepare/status operation three times; the active target remains unchanged.

On a **separate disposable pre-activation run**, exercise rollback before calling activate:

```bash
bun scripts/postgres-upgrade.ts rollback --run-id "$RUN_ID" \
  --context "$PG_TEST_CONTEXT" --project "$PG_TEST_PROJECT" \
  --source-volume "$PG_TEST_SOURCE" --target-volume "$POSTGRES19_VOLUME" \
  --backup-dir "$PG_TEST_BACKUP_DIR" --env-file "$PG_TEST_ENV"
```

Expected: exact PG16 source runtime and upload mounts resume, all committed source rows and configuration remain intact, and the unactivated target cannot be used by normal PG19 deployment. In the completed run, the same command must refuse stale-source rollback after PG19 writes.

For fresh mode, use a unique new project, target volume and private directory with no prior database/upload evidence, run `preflight --mode fresh` and `prepare --mode fresh` without `--source-volume`, then activate by its run ID. Verify subsequent ordinary startup needs no fresh initialization. See the [operator contract](contracts/postgres-upgrade.md) for all expected commands and exit codes.

## 5. Acceptance record

Record the spec's FR-001–FR-013 and SC-001–SC-006 outcomes from real probes, including precise image digest/architecture, source and destination version, complete table/row/upload comparisons, roles and sequences, successful cold recovery, failed-path outcomes, application regressions, audit/build results, and measured maintenance time. For the later authorized NAS migration, use the actual measured size/capacity and rehearsal pace to propose a maintenance window, preserve deployment rollback information and comply with the applicable NAS deployment/backup registration procedures. No production source cleanup, merge or deployment is part of this planning command.
