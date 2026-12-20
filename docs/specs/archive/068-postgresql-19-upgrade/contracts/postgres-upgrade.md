# Operator Contract: PostgreSQL 19 Migration

## Invocation

Implemented interface in `scripts/postgres-upgrade.ts` with Bun. All examples address an explicitly selected Docker context and Compose project. The tool resolves Compose config without printing secrets, confirms Docker volume identities against observed mounts/labels, and refuses ambiguous scope. Credentials come from existing approved deployment configuration and temporary protected PostgreSQL authentication inputs, never command-line passwords.

```text
bun scripts/postgres-upgrade.ts <command> --context <docker-context> --project <compose-project> --target-volume <explicit-volume-name> --backup-dir <protected-path> [--source-volume <observed-volume>] [--env-file <existing-config>] [--run-id <id>]
```

`--context`, `--project` and `--target-volume` must be explicit. `--backup-dir` identifies a private artifact/receipt directory on the control host with measured available space. `--source-volume` is mandatory for migration/rollback and must exactly match the actual source mount; absence is permitted only for explicit fresh mode. Optional `--env-file` is an existing operator-authorized config; default is the project's normal Compose configuration. No credentials in positional flags, reports or URL arguments. `--run-id` selects a previously recorded run; no implicit selection between conflicting runs.

| Command | Behavior and authorization |
| --- | --- |
| `preflight --mode migrate` | Read-only checks of source version/identity, heads, roles/locale/extensions, target, images, space, configuration and topology; reports maintenance estimate from rehearsal. |
| `preflight --mode fresh` | Read-only check that deployment is explicitly new and no prior database/upload/receipt evidence exists. |
| `prepare --mode migrate` | Authorized maintenance command. Quiesce source, capture and verify recovery point, transfer and validate candidate in isolation. Stops at `candidate-verified`, leaving ordinary startup blocked. |
| `prepare --mode fresh` | Explicit new-install provisioning, initialize PG19, apply schema and validate in isolation. Never attempts migration or overwrites pre-existing data. |
| `prepare --mode migrate --run-id <id>` | Resume verified failed pre-activation run or recognize valid already-active target. A partial candidate is reused only when safe; otherwise create a new uniquely identified candidate and require matching target selection, leaving existing storage intact. If source has resumed writes, capture a new baseline. |
| `activate --run-id <id>` | Explicit cutover; recheck identities, final evidence, source quiescence and staging shutdown. Record activation intent, atomically publish marker and record write-capable boundary, start normal Compose, verify and report. An interrupted receipt can be reconciled only against its exact authentic marker and cluster. Completed reruns do not mutate data. |
| `status [--run-id <id>]` | Read-only report of actual source/target identities, marker, recorded stage, backup verification and possible next permitted move. |
| `rollback --run-id <id>` | Before activation only: stop staging, restore original PG16 service configuration and actual source/upload mounts, check app readiness and retained data. Durable source-write intent prevents reuse of an old baseline after a rollback. A missing original source requires explicit recovery with current evidence. After activation refuse stale-source rollback and report PG19 recovery guidance. |

`prepare` and `activate` are separate intentionally authorized production operations. In disposable fixtures they may be exercised end-to-end automatically. No command removes the original source or an active target. Post-activation recovery procedure is documented for the operator and begins by protecting the current PG19 committed state; there is no blind downgrade command.

## Configuration and normal startup contract

- `POSTGRES19_VOLUME` is a required explicit, non-secret Compose target volume name. It must match the target used by the command and remain consistent in the deployed configuration. Preserve the existing `POSTGRES_USER`, `POSTGRES_DB`, `POSTGRES_PASSWORD`, application timezone, Tuya and upload configuration. Existing custom names/roles remain valid when compatible; do not silently substitute defaults.
- Normal Compose `db` uses the guarded PG19 image and external volume mounted at `/var/lib/postgresql`. Missing volume fails Compose resolution; an empty/wrong/partial volume or invalid activation marker fails the DB entrypoint. A check-only entrypoint command validates actual volume/marker without running PostgreSQL.
- Normal app startup validates the configured expected major via an authenticated connection before Alembic online migration and starts only when schema upgrade succeeds. Existing local/SQLite development remains valid without the Compose-only expectation.
- `deploy.sh validate` remains available on feature branches; production invocation fails on a non-default branch. After approved merge the remote path checks target readiness marker/identity before `docker compose up --build -d`. No implicit major-version migration during regular deployment.
- The first deployment of a prepared instance uses the actual verified configuration and same uploads volume. A normal repeated deployment never begins a migration or fresh initialization.

## Report and exit status

Reports include run ID, mode, project, stage, source/target major and identities, named check outcomes, duration, recovery-point availability, whether writes could have resumed and operator-readable error category. Do not include raw database rows, role password hashes, app secret values, connection strings or unredacted command stderr. Keep full sensitive recovery artifacts separate with restrictive access.

| Exit code | Meaning |
| --- | --- |
| 0 | Requested operation succeeded, or completed state verified without data mutation. |
| 2 | Invalid syntax, unsafe/ambiguous state, wrong identity, missing prerequisite or incompatible source. |
| 3 | Transfer, recovery artifact, schema, integrity, authentication or readiness verification failure. |
| 4 | Requested move is prohibited in current state, including stale PG16 rollback after activation. |

Any nonzero exit from pre-activation commands prevents publication of activation. Unexpected interruption or incomplete metadata never implies success. Exit codes and machine-readable stage/status are tested by the disposable harness.

## Application interfaces

No new HTTP routes or changes to existing schemas. Regression boundaries include `/health` (liveness only), database-backed routes, `/display/summary`, webhook and OpenAPI, and v1 Admin backup/restore. Docker health and migration readiness require real SQL and functional app evidence independently of `/health`.
