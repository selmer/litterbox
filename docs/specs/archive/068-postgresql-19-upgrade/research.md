# Research: PostgreSQL 19 Upgrade and Migration

**Date**: 2026-12-20 | **Spec**: [spec.md](spec.md)

## R1 — Select direct logical transfer

**Decision**: Use stable PostgreSQL 19 client tools to export a consistent PG16 database in custom format, plus cluster globals. Restore into an independent cluster; preserve the original PG16 data and a tested PG16 recovery copy.

**Rationale**: PostgreSQL supports skipping intermediate major versions. A logical transfer rebuilds objects and indexes, carries schema, table data, sequence state and database metadata, and does not depend on compatible on-disk files or both server binaries in the same container. Household scale and an agreed maintenance window favor operational clarity. Rehearsal measures time and storage rather than assuming them. PG19 tools read PG16, and PG19 explicitly changes handling of nonstandard escaped strings in old dumps. Use `--quote-all-identifiers` for compatibility across versions. PostgreSQL does not guarantee newer dump output restores on an older server, so the PG19 dump cannot be the only PG16 rollback artifact.

**Alternatives considered**:

- `pg_upgrade` is faster for large clusters but requires both sets of binaries, compatible extensions/checksums and careful volume handling. Link mode especially compromises independent source rollback after target startup. PostgreSQL 18 began enabling data checksums by default, while the actual PG16 checksum state is unknown.
- Logical replication can shorten write downtime but adds replication slots, publication/subscription state, sequence synchronization and switchover complexity. The spec permits measured maintenance.
- Application ZIP backup/restore omits DB-held secrets, roles, sequence state and revision metadata needed for a server migration. It remains a portable application feature, separately tested.

**Sources**: [PG19 upgrade guidance](https://www.postgresql.org/docs/19/upgrading.html), [pg_dump](https://www.postgresql.org/docs/19/app-pgdump.html), [pg_dumpall](https://www.postgresql.org/docs/19/app-pg-dumpall.html), [pg_restore](https://www.postgresql.org/docs/19/app-pgrestore.html), [pg_upgrade](https://www.postgresql.org/docs/19/pgupgrade.html).

## R2 — Official image layout and durable startup

**Decision**: Base the guarded DB image on stable `postgres:19-alpine` (record tested exact version/digest and architecture). Keep PG16 volume mounted at its original path for recovery. Use an explicitly named, project-scoped external PG19 volume mounted at `/var/lib/postgresql`, with `/var/lib/postgresql/19/docker` as PGDATA. Include an activation marker in the volume root, outside PGDATA, bound to the PostgreSQL system identifier. Guard entrypoint validates before official initialization can occur.

**Rationale**: Docker Official Image uses a major-specific PGDATA and parent mount from version 18 onward. Reusing the PG16 path with the new image can lose access to the intended persistent storage. An external volume must pre-exist; an empty or partially restored external volume still must be rejected. Marker plus `PG_VERSION` and `pg_controldata` system identifier checks distinguish accepted clusters from an accidental empty or wrong target. `deploy.sh` preflight and direct Compose startup share that boundary. Existing production uses named volumes and network `proxy`; do not infer actual volume names from a folder name or auto-create a missing recovery source. Guard app-only starts using Compose-specific server-major verification before Alembic application startup.

**Alternatives considered**: Editing only the image tag; using a new implicitly created volume; relying on `depends_on`, `pg_isready` or `/health` alone; mounting a writable source volume in the new image. All can allow an incorrect or empty target or cannot establish provenance. An explicit guarded volume adds one small runtime boundary and avoids a new always-running service.

**Sources**: [Docker Official Image PostgreSQL data layout](https://hub.docker.com/_/postgres/), [stable tag listing](https://hub.docker.com/_/postgres/tags?name=-alpine&page=2), [Compose external volumes and explicit names](https://docs.docker.com/reference/compose-file/volumes/), [Compose startup ordering](https://docs.docker.com/compose/how-tos/startup-order/).

## R3 — Preserve identities and verify the transfer

**Decision**: Capture a verified cold PG16 recovery artifact plus uploads and rollback configuration, restore a clone and export with PG19 `pg_dump --format=custom --quote-all-identifiers` and `pg_dumpall --globals-only --quote-all-identifiers`. Restore roles/globals with `psql -X -v ON_ERROR_STOP=1`, then restore the application database via `pg_restore --exit-on-error --create` connected to a separate maintenance database. Inventory source tablespaces, extensions, database names, roles, encoding and locale and refuse unsupported/custom features before changing source state.

**Rationale**: A clean PG19 initialization normally creates a bootstrap role and database. To avoid collisions, use a unique temporary bootstrap role absent from the source, retain source role attributes, memberships, owners, ACLs and password verifiers, and avoid `--no-owner`, `--no-acl` and `--no-role-passwords`. A source named `postgres` needs a separate maintenance DB and deliberate handling of the empty default `postgres` DB on the disposable target before `--create`. No global error suppression, and no broad `--clean` on a live target. `--create` cannot be combined with `--single-transaction`; failed restores remain unactivated and are retried on a verified fresh candidate. After role/ownership validation, remove temporary bootstrap login/access without weakening source privileges; no extra role should retain independently usable administrative credentials. Verify actual TCP authentication as the configured app role. Legacy MD5 verifier with SCRAM-only target authentication can fail; report it as a preflight compatibility concern, do not rotate credentials or weaken authentication implicitly.

**Verification**: Quiesce all writes by stopping app and source DB. Compare all user tables (including `alembic_version`), complete row contents and nulls by canonical typed representation, sequence definitions and `last_value`/`is_called`, ownership, relationships, validated constraints, grants and actual login. Use consistent UTC/date/float settings, stable key ordering and private comparisons rather than printing rows or secret hashes. Compare upload content and references. Run `ANALYZE` after restore. A candidate clone supports application write tests without changing the final target.

**Alternatives considered**: Export only rows via ORM or restore with a pre-existing app schema; both risk omitted metadata, incorrect sequences and loss of secret settings. A live `pg_dump` snapshot is internally consistent, but does not capture writes committed after its snapshot or synchronize uploads, so it is insufficient as the final maintenance boundary.

**Sources**: [PostgreSQL SQL dump backup](https://www.postgresql.org/docs/19/backup-dump.html), [pg_dump](https://www.postgresql.org/docs/19/app-pgdump.html), [pg_restore](https://www.postgresql.org/docs/19/app-pgrestore.html), [pg_dumpall](https://www.postgresql.org/docs/19/app-pg-dumpall.html).

## R4 — Keep engine migration separate from application migrations

**Decision**: Require the source to be at the current repository Alembic head before the engine migration. Compare source and target including `alembic_version`; run `alembic upgrade head` on PG19 as a no-op on migrated data and in full on fresh installation. If the source has pending revisions, report those and require separately approved normal schema upgrade and a new baseline before migrating the server.

**Rationale**: `Dockerfile` automatically migrates at application startup. `alembic/versions/c3d4e5f6a7b8_purge_snapshots_and_settings_older_than_30_days.py` deliberately deletes old snapshots/settings; `c7d8e9f0a1b2_cat_event_occurred_at_date.py` changes date semantics. Running pending revisions as part of the transfer could invalidate zero-loss comparison. `app/main.py` seeds settings and starts ingestion in lifespan, so real pre-cutover app probes use a disposable candidate clone with mock Tuya, isolated uploads and no outward network access.

**Alternatives considered**: Upgrade both server and application schema simultaneously; or rewrite existing migrations to suit PG19. Both unnecessarily complicate record parity and rollback. Existing Alembic history is retained and independently exercised.

## R5 — Compatibility risks across 17–19 and driver

**Decision**: Retain current SQLAlchemy/Alembic/psycopg2 pins initially. Verify actual stable PG19 version and architecture and run full migration/schema/SQL/API checks before accepting baseline. Change the narrowest driver dependency if required by actual compatibility/support findings.

**Rationale**: PostgreSQL 17 changes maintenance search paths and some catalog columns; PostgreSQL 18 changes default checksums, timezone abbreviation preference, MD5 warning behavior and some foreign-key error codes; PostgreSQL 19 requires standard-conforming strings and rejects line breaks in role/database/tablespace names. The source schema uses JSON, numeric values, normal integer sequences and timezone-aware timestamps, with no repo-declared custom extension. Actual deployed extensions and roles remain preflight queries. psycopg documentation describes supported server connectivity through libpq; a pinned wheel's actual linked version and behavior on PG19 still require runtime tests. Test interval/timezone queries, JSON values, numeric precision, indexes, constraints and DB login rather than inferring compatibility from a successful import.

**Alternatives considered**: Upgrade every framework/driver alongside the server. Separate compatibility testing limits regressions and keeps the requested feature focused.

**Sources**: [17 migration notes](https://www.postgresql.org/docs/17/release-17.html), [18 migration notes](https://www.postgresql.org/docs/18/release-18.html), [19 migration notes](https://www.postgresql.org/docs/19/release-19.html), [psycopg2 installation and libpq compatibility](https://www.psycopg.org/docs/install.html).

## R6 — Recovery boundary and deployment

**Decision**: Keep durable activation metadata and a per-project operation lock. Treat the first publication of activation as the earliest possible production write, even if a subsequent startup crashes. Before activation rollback restores the original PG16 runtime and uploads. After activation PG19 is authoritative and recovery uses current PG19 storage/backups or a verified forward repair; refuse automatic downgrade to stale PG16. On retry validate source/target identities and state. No source deletion in this feature.

**Rationale**: `deploy.sh` pushes its current branch, then pulls and runs Compose remotely. The feature branch must not invoke this production path; approved merged release preflight prevents a raw image replacement when the old cluster is still active. The original source and rollback config must be retained. Successful retries must be read-only with respect to the active database. An application process can write at startup, before a manual acceptance check. The activation marker therefore defines a conservative recovery boundary.

**Alternatives considered**: Automatic rollback on any startup failure, or deleting a replaced source immediately. Both can lose committed new data. If a rollback after activation is ever proposed, it requires independently proven lossless recovery and separate approval.

## R7 — Rehearsal and existing backup contract

**Decision**: Build an isolated Docker integration harness that uses exact service images, real PostgreSQL, synthetic non-default credentials and synthetic uploads. Compare PG16 initial and restored PG19 before application startup; exercise the current API on a disposable clone, then test final startup and new writes. Keep ordinary SQLite tests unchanged. Verify existing archive v1 restore including subsequent ID generation.

**Rationale**: `conftest.py::db_engine` hardcodes SQLite regardless of `DATABASE_URL`; an environment variable alone cannot make the existing suite a PG19 integration test. `app/routers/admin.py::_restore_database` inserts explicit IDs without adjusting PostgreSQL sequences. This is a risk for portable restore on both PG16 and PG19, not yet a reproduced failure. Test it against both baselines and narrowly address a reproduced incompatibility if necessary for the existing backup/restore contract. Use an isolated network and mock Tuya so no live device or personal history is touched.

**Alternatives considered**: Run only SQLite tests or test only PG19 startup. Neither demonstrates real major-version transfer, recovery and persistent data.

**Planning evidence limit**: Local `docker --version` reports a Docker CLI; `docker compose version` reports an unknown command. Bun is available. The production NAS and live database have not been accessed. The stable PG19 tag is listed upstream, but its actual deployment architecture manifest, runtime digest, available disk space and maintenance duration are implementation preflight requirements. These facts do not require a change of plan.
