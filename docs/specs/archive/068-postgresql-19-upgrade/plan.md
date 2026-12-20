# Implementation Plan: PostgreSQL 19 Upgrade and Migration

**Branch**: `068-postgresql-19-upgrade` | **Date**: 2026-12-20 | **Spec**: [spec.md](spec.md)

**Input**: Feature specification from `docs/specs/068-postgresql-19-upgrade/spec.md`

## Summary

Upgrade the supported Compose database directly from `postgres:16-alpine` to stable `postgres:19-alpine`. Export using PostgreSQL 19 logical tools from a verified PG16 recovery clone, restore into a separate target volume, and activate it only after parity and application compatibility checks. Keep the original PG16 volume intact. Guard normal Compose/deploy startup against an absent or unvalidated target; explicitly provision fresh installations. Implement and rehearse the mechanism on the feature branch before any authorized production migration or merge.

## Technical Context

**Language/Version**: Existing Python 3.13 backend and Node 22 frontend build, React 19. New host-side operational orchestration and tests use TypeScript/Bun and PostgreSQL utilities. The database-image entrypoint is a thin guard delegating to the official image.

**Primary Dependencies**: FastAPI 0.135.0, SQLAlchemy 2.0.47, Alembic 1.18.4, psycopg2-binary 2.9.11, Pydantic 2.12.5, tinytuya 1.17.6; existing frontend lockfile. Verify the current pins against real PG19, changing a driver only when compatibility/support evidence requires it.

**Storage**: Existing Compose `postgres_data:/var/lib/postgresql/data` (16); separate external `postgres19_data:/var/lib/postgresql` with `PGDATA=/var/lib/postgresql/19/docker` (19). Explicit project-scoped volume identity, intact `uploads_data`, protected recovery artifacts and a non-secret activation marker associated with target cluster identity. See [data-model.md](data-model.md).

**Testing**: Existing pytest fixture in `conftest.py` always creates SQLite. Retain the current regression tests and add an opt-in real-PG integration harness with isolated Compose project names, volumes, networks and fixtures. Use existing frontend checks and deployment validation. See [quickstart.md](quickstart.md).

**Target Platform**: Docker Compose on the existing NAS or an isolated equivalent host; no new published ports. The migrator runs on a Docker-capable control host with Bun, Docker CLI and Compose v2 against an explicit Docker context. Normal NAS startup uses a built database image and does not require Bun. Local Docker CLI and Podman are present, but `docker compose version` fails because the Compose plugin is missing. Real Docker/Compose rehearsal must be enabled before implementation acceptance; target architecture and storage are preflight evidence.

**Project Type**: FastAPI + Vite/React application with optional ESP32 firmware and a Compose operations boundary.

**API/Contract Impact**: Preserve database-backed endpoints, `/health` liveness, OpenAPI, `/display/summary`, webhook, poller, frontend and backup archive format v1. New operator command contract: [contracts/postgres-upgrade.md](contracts/postgres-upgrade.md).

**Database/Migration Impact**: Server migration; no new ORM fields or Alembic revision. Require source Alembic heads to equal repository heads before maintenance. Historical revisions include intentional data transformations and deletions; resolve pending revisions separately through the ordinary application migration path and capture a fresh baseline. Apply existing Alembic history on fresh PG19; verify it is a no-op on a migrated head.

**Security/Secrets Impact**: Dumps and cold recovery archives contain secrets and household records. Restrict access, no source control, no raw row/role/password output or public network binding, no relaxed authentication. Existing application export deliberately excludes secret settings and is separate from the complete migration recovery point.

**Observability Impact**: Redacted stage/status messages, durable migration receipt, volume/system identities and parity outcomes. Distinguish database availability, authenticated SQL and app readiness. Current `/health` only reports liveness.

**Legacy Constraints**: Preserve all records, duration confidence, local-day boundaries, lifecycle associations, diagnostics, photos and poller recovery behavior. `app/main.py` seeds settings on startup and immediately starts polling by default. Keep production app unavailable during candidate validation; mock device and cloud access.

**Scale/Scope**: Household self-hosted deployment. Size temporary clones, recovery archives and maintenance duration using measured source/database/upload sizes, free space and rehearsal throughput. No assumed production volume or device replay guarantee.

## Constitution Check

| Gate | Pre-research and post-design result |
| --- | --- |
| Evidence and scope | Pass. Evidence: `docker-compose.yml`, `Dockerfile`, `deploy.sh`, `app/database.py`, `app/models.py`, `alembic/env.py`, migrations, `app/routers/admin.py`, `app/main.py`, `conftest.py`, requirements, README and existing specification. Update runtime and operator docs in feature. |
| Runtime and boundaries | Pass with the authorized baseline change. PostgreSQL 16 is the current constitution baseline. Implementation must update both baseline references in `.specify/memory/constitution.md` to 19, add its Sync Impact Report and bump patch version for the updated baseline fact, after real compatibility evidence. Existing architecture remains. |
| API compatibility | Pass. Preserve all existing HTTP, OpenAPI, frontend, firmware and archive contracts. New operator CLI is isolated. |
| Durability | Pass. Protected recovery copy, direct transfer, exact comparison, activation gating, retry states, pre-cutover rollback and post-activation PG19 recovery are designed. No schema change requires a revision. |
| Security and secrets | Pass. Restricted artifacts, isolated network, no credential output, source ownership checks, safe argument arrays and no weak authentication. |
| Observability | Pass. Machine-readable stage/exit status, integrity report and authenticated readiness evidence. |
| Tests and gates | Pass for planning. Real PG16→19 rehearsal, cold restore, fresh start, existing suite, PG-specific backup round trip, deploy validation and dependency audit mandatory before implementation acceptance. Current Compose tooling gap recorded. |
| Legacy behavior | Pass. Verify duration, time-zone, polling/webhook, identification and backup contracts on real PG19, plus unchanged regression suites. |

## Project Structure

### Documentation (this feature)

```text
docs/specs/068-postgresql-19-upgrade/
├── spec.md
├── plan.md
├── research.md
├── data-model.md
├── quickstart.md
├── contracts/postgres-upgrade.md
├── checklists/requirements.md
└── tasks.md                      # generated by /speckit-tasks later
```

### Source Code (repository root)

```text
docker-compose.yml                # guarded PG19 service, external target volume
Dockerfile.postgres19              # official PG19 base with activation guard
deploy.sh                          # production branch and target preflight
scripts/
├── postgres-upgrade.ts            # explicit provisioning, migration and recovery
└── postgres19-entrypoint.sh        # thin database startup/verification contract
alembic/env.py                     # Compose-specific expected-major check before upgrade
tests/
├── integration/postgres19.test.ts # isolated real-server lifecycle and failure rehearsal
└── test_*.py                       # current application regression suite
docs/
├── POSTGRESQL_UPGRADE.md          # operator procedure and recovery guidance
├── SPECIFICATION.md
└── codebase-research.md
README.md
.specify/memory/constitution.md
```

**Structure Decision**: Keep operational tooling at the Compose/deploy boundary, reuse the existing application image, normal SQLAlchemy/Alembic startup and current tests. Keep orchestration separate from the small image entrypoint. Retain the source volume and uploads using their actual existing identities.

## Phase 0 — Research decisions

See [research.md](research.md) for choices and official sources. The stable tag, actual NAS platform manifest, driver behavior, storage capacity and maintenance duration are verified by the implementation rehearsal and production preflight. There is no open design choice requiring clarification.

## Phase 1 — Design

### Provisioning and migration

1. Read-only preflight resolves actual Compose project/service labels, engine context, mounts, volume names and source system identifier. Inspect PG16 version, database name, ownership/roles, extensions, locale, schema heads, login capability and storage, and confirm stable image architecture. Reject other versions, ambiguous resources or unexpected custom databases/configuration not safely handled.
2. Explicit fresh initialization refuses evidence of existing database or uploads; initialize PG19 privately, apply full Alembic history, validate and publish activation marker. Migration requires verified PG16 source and separate target. Normal Compose never provisions the target external volume.
3. During authorized maintenance, stop application and ingestion writers and shut PG16 down cleanly. Confirm no running process has source mounted writable. Capture source data volume, uploads and rollback configuration/image identity as protected recovery artifacts; compare stopped source and cold archive file manifests before restoring and booting the PG16 cold copy in isolation. Use the verified restored clone as consistent export source, leaving the original stopped and unmodified.
4. Export the application DB with PG19 `pg_dump` custom format and roles/globals with PG19 `pg_dumpall --globals-only`. Restore globals first and database with `pg_restore --exit-on-error --create` on clean private target, including original owners, privileges and sequence state. Use collision-free temporary bootstrap administrator; resolve default database naming before restore; retire bootstrap login when no longer needed. Fail on restore errors and run ANALYZE.
5. Compare complete source and target logical records and schema at the same Alembic revision, constraints, sequence state, settings (including secrets privately), ownership, grants, authenticated app-role login, and uploads checksums/references. Run production-shaped app read/write, backup/restore and mocked ingestion checks against a disposable candidate clone so startup settings and test writes cannot mutate final target. Repeat final target parity before activation.
6. Publish activation marker atomically to validated target volume, tied to cluster system identifier and recorded run, after explicit cutover. Treat marker publication as the earliest possible production write boundary. Start normal Compose, verify authenticated SQL, existing schema and functional app flows, and record success and maintenance timings. Source remains stopped and retained. Existing upload storage is reused.

### Startup and deploy guard

- Define PG19 volume as `external: true` using an explicitly selected name, mounted at parent `/var/lib/postgresql`. Ordinary DB entrypoint accepts only an initialized PG19 cluster with valid PG_VERSION and matching activation marker/system identifier before delegating to official entrypoint. Missing/partial/wrong state exits nonzero with actionable guidance. Check-only mode inspects without starting database.
- DB healthcheck verifies authenticated database access and major version. Keep `/health` liveness unchanged. Set Compose-only expected-major setting and enforce it in Alembic's online startup before migration, preventing an app-only restart serving PG16. Normal target is reachable through guarded DB service; staging on separate internal network cannot be reached by normal app containers.
- `deploy.sh` production command fails closed on feature branches; local validate remains usable. On approved merged releases remote preflight checks exact target through DB guard before ordinary Compose replacement. Missing target stops with migration/fresh-init guidance. Guard protects direct Compose use.

### Recovery and idempotency

- Implement state and move contract in [data-model.md](data-model.md). Lock conflicting operator commands per project/source/target, record durable stage results, reject unexpected identities and preserve partial artifacts. Retry only from verified recovery state; use new disposable candidate if partial restore cannot safely resume. Successful rerun reports already migrated after identity and readiness checks without writing data.
- Before activation, restore original PG16 runtime configuration/image and exact source/upload mounts; verify actual app data and ingestion resume. If production writes could have occurred, keep PG19 authoritative and recover on PG19 using current protected recovery evidence or verified forward repair. Never overwrite active PG19 target or automatically restart stale PG16 source. Source cleanup requires separate authorization.

### Acceptance and verification

| Spec requirements | Implementation evidence |
| --- | --- |
| FR-001, FR-007, FR-010 | Actual stable PG19 image and server major, correct volume mount, fresh provisioning, restart/recreate, app-only guard and refusal of normal deployment for missing/partial/incorrect target. |
| FR-002, FR-003, FR-004 | Preflight, direct rehearsal with non-default role/database, pending revision, unsupported source, storage/image failures, stopped writers and measured duration. |
| FR-005, FR-006 | Cold recovery boot, full source/target row and schema parity, exact sequence state, roles/permissions, timestamp semantics, secret comparison, uploads checksum and real app compatibility; failing parity blocks activation. |
| FR-008, FR-009 | Interrupted export/restore, partial target, failed validation, retry, three successful reruns, original service rollback and safe refusal of stale-source rollback after new writes. |
| FR-011 | Existing suites plus real PG19 route, poller/webhook with mocks, timezone, OpenAPI, display, backup/restore and next-insert probes. Check portable restore sequence behavior against PG16 baseline if needed, fix only a reproduced issue required for contract usability. |
| FR-012, FR-013 | Documentation and constitution sync, validated production path, dependency/build checks, secret-free logs/receipts, protected recovery artifacts and unchanged portable backup exclusion. |

## Complexity Tracking

No unjustified constitution violations. A dedicated operational script, independent recovery artifacts and an external volume guarded at the normal startup boundary support the requested durable and reproducible migration; no new application service or business-schema tables are introduced.
