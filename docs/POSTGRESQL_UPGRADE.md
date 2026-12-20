# PostgreSQL 19 installation, migration and recovery

Litterbox uses PostgreSQL 19 for its supported Docker deployment. Existing PostgreSQL 16 installations must be migrated explicitly. The migration transfers data into a separate volume, preserves the original volume and activates the new database only after recovery and integrity checks succeed.

## Before starting

- Complete the feature's isolated migration rehearsal and regression checks before applying the release to a live installation. A production merge, maintenance operation and activation require separate approval.
- Use a control host with Bun, Docker CLI and Compose v2 connected to the intended Docker context. Check connectivity, available storage, and stable PostgreSQL 16 and 19 Alpine images for the actual host architecture. Allow space both on the Docker host and in the protected backup directory for the original, cold recovery copy, logical export, candidate and isolated validation copies.
- On an existing installation, identify the actual Compose project, database container, PostgreSQL 16 data volume and upload volume. Preserve the current database name, role, credentials, application settings, application/database images and deployment configuration required for recovery. Confirm that the source schema is at the release's Alembic head. Resolve pending schema revisions through the existing application migration procedure before taking a new baseline.
- Keep runtime configuration and all recovery material private. Use the existing authorized environment file and a dedicated backup directory outside the repository. Recovery artifacts contain secret application settings, household records, and database role password verifiers. Do not copy them into Git, logs, status reports or an unprotected shared location.
- The normal application network uses the existing reverse proxy. Staging and rehearsal must not attach to that network or contact a live Tuya device. Preserve the actual `uploads_data` volume and its database file references.

For example, identify an existing project's resources using filtered Docker commands that show mounts and names without printing the container's environment:

```bash
docker --context "$CONTEXT" compose ls
docker --context "$CONTEXT" ps -a \
  --filter "label=com.docker.compose.project=$PROJECT" \
  --format '{{.ID}} {{.Names}} {{.Status}}'
docker --context "$CONTEXT" inspect \
  --format '{{range .Mounts}}{{println .Name .Destination}}{{end}}' "$DATABASE_CONTAINER_ID"
docker --context "$CONTEXT" inspect \
  --format '{{range .Mounts}}{{println .Name .Destination}}{{end}}' "$APPLICATION_CONTAINER_ID"
```

Set `CONTEXT`, `PROJECT` and the container IDs to their observed values before running these commands. On PostgreSQL 16 the source mount is `/var/lib/postgresql/data`. The new PostgreSQL 19 volume is mounted at `/var/lib/postgresql`, with data under `/var/lib/postgresql/19/docker`. Preserve the source mount for rollback and choose a different, explicit target name.

## Migrate an existing PostgreSQL 16 installation

All commands below are run from the repository root on the control host. Replace the illustrative values with the approved deployment's actual identities and absolute paths. Choose a new private backup directory and ensure only authorized operators can access it.

On hosts where the already-authorized Docker command is available through passwordless `sudo -n /usr/bin/docker`, set `LITTERBOX_DOCKER_SUDO=1` for the migration CLI. It uses Docker's private temporary env-file interface for credentials and Compose interpolation; sudo does not receive secret environment assignments. The temporary files are removed after the command. Do not change the host's sudo policy.

```bash
CONTEXT=your-docker-context
PROJECT=your-existing-compose-project
SOURCE_VOLUME=your-observed-postgres16-volume
export POSTGRES19_VOLUME=your-project-postgres19-data
ENV_FILE=/path/to/authorized-deployment.env
BACKUP_DIR=/path/to/protected/upgrade-recovery

umask 077
mkdir -p "$BACKUP_DIR"
SCOPE=(--context "$CONTEXT" --project "$PROJECT" \
  --source-volume "$SOURCE_VOLUME" --target-volume "$POSTGRES19_VOLUME" \
  --backup-dir "$BACKUP_DIR" --env-file "$ENV_FILE")
```

`POSTGRES19_VOLUME` is a non-secret Compose setting. It must match the new target volume and remain consistent in the deployed configuration. Retain the original environment file for recovery. Arrange for the new configuration to include the target setting without changing existing database or Tuya credentials. If the authorized environment file is the repository's normal `.env`, use that path and do not replace it with `.env.example`.

Make the target image available on the selected Docker engine before preflight:

```bash
docker --context "$CONTEXT" pull postgres:19-alpine
docker --context "$CONTEXT" run --rm --network none --entrypoint postgres postgres:19-alpine --version
```

If the intended Compose settings differ from the actual original application's device credentials, time zone or ingestion mode, migrate with the matching settings first. Resolve an intentional configuration change separately so the database cutover cannot silently change application operation.

### 1. Read-only preflight

```bash
bun scripts/postgres-upgrade.ts preflight --mode migrate "${SCOPE[@]}"
```

Confirm a successful exit and that the reported engine, source, target, database major, source schema and upload identity correspond to the intended installation. Correct any prerequisite or compatibility blocker before starting maintenance. Establish the maintenance window using the measured rehearsal throughput and actual source and upload sizes. Do not assume a fixed migration duration.

### 2. Prepare during the approved maintenance window

```bash
bun scripts/postgres-upgrade.ts prepare --mode migrate "${SCOPE[@]}"
```

Preparation stops application writers and the PostgreSQL 16 service, captures and verifies a recoverable cold copy and uploads, restores the cold copy privately, then exports the database and roles using PostgreSQL 19 logical tools. It restores into a separate PostgreSQL 19 candidate, verifies schema and data parity, and runs isolated application checks. The original source remains stopped and retained. The candidate must reach `candidate-verified` before cutover. Normal Compose startup against the unactivated candidate is blocked.

Keep the maintenance window open. Application traffic and device ingestion remain unavailable between source quiescence and activation or successful rollback. Some device events during the interruption may be unavailable afterward, depending on Tuya's history and reconciliation behavior. Record the actual interval for later review.

Record the run ID returned by preparation. Use that exact ID consistently and keep it with the private recovery artifacts:

```bash
RUN_ID=the-reported-run-id
bun scripts/postgres-upgrade.ts status --run-id "$RUN_ID" "${SCOPE[@]}"
```

Review the candidate's verification result, integrity comparisons, recovery-point availability and source/target identities. If preparation or verification fails, do not activate. See [Recovery before activation](#recovery-before-activation).

### 3. Activate the verified target

After explicit approval of the cutover and its evidence:

```bash
bun scripts/postgres-upgrade.ts activate --run-id "$RUN_ID" "${SCOPE[@]}"
bun scripts/postgres-upgrade.ts status --run-id "$RUN_ID" "${SCOPE[@]}"
```

The activation marker is the earliest possible production write boundary. The operator must treat PostgreSQL 19 as authoritative once the marker is published, even if subsequent application startup fails or is interrupted. Activation starts the normal guarded Compose stack only after verification.

If marker publication succeeded but the activation receipt was interrupted, `status` reports the inconsistent write-capable boundary. Re-run `activate` with the same run and target identities to reconcile the marker with its durable activation intent and the actual cluster. Do not retry a logical restore or restart PostgreSQL 16 in this situation.

Require `complete` and authenticated database and application readiness before finishing maintenance. Verify historical cat and visit records, existing photos, settings behavior, ingestion resume and application availability through its configured HTTP endpoint. Check route behavior alongside authenticated SQL and the reported data parity. `/health` is a liveness signal and cannot establish database version, schema, integrity or ingestion readiness.

Retain the original PostgreSQL 16 volume and recovery artifacts. Deleting any superseded storage is a separately approved operation after migration acceptance and validated recovery arrangements.

## Fresh installation

A genuinely new deployment has no previous database, upload volume or migration receipt. If those resources exist or the deployment identity is ambiguous, investigate the existing installation and use the migration/recovery path instead of fresh initialization.

Use the same prerequisites, but choose an unused project, distinct target volume, new authorized configuration and dedicated protected backup directory. A new configuration must contain the database credentials and required application settings from `.env.example`, plus a matching `POSTGRES19_VOLUME`. Make sure the configured external proxy network is available for normal application startup.

```bash
SCOPE=(--context "$CONTEXT" --project "$PROJECT" \
  --target-volume "$POSTGRES19_VOLUME" \
  --backup-dir "$BACKUP_DIR" --env-file "$ENV_FILE")

bun scripts/postgres-upgrade.ts preflight --mode fresh "${SCOPE[@]}"
bun scripts/postgres-upgrade.ts prepare --mode fresh "${SCOPE[@]}"
```

Use the returned run ID for status and activation:

```bash
RUN_ID=the-reported-run-id
bun scripts/postgres-upgrade.ts status --run-id "$RUN_ID" "${SCOPE[@]}"
bun scripts/postgres-upgrade.ts activate --run-id "$RUN_ID" "${SCOPE[@]}"
```

Fresh preparation initializes the external PostgreSQL 19 volume privately and applies the full Alembic history. Activation follows the same gated startup path as migration. Confirm `complete` and functioning reads/writes before using the installation. Subsequent Compose restarts or deployments reuse the initialized volume.

## Recovery before activation

Use the exact original scope and run ID to check a failed or interrupted migration. Keep the source, partial target, private receipt and artifacts:

```bash
bun scripts/postgres-upgrade.ts status --run-id "$RUN_ID" "${SCOPE[@]}"
```

If the recorded state and observed identities allow a retry, correct the reported cause. A verified, unactivated candidate can be checked again without repeating migration. A failed transfer requires a new unused target volume so the previous partial target is retained. Review the existing scope and replace its target volume argument with the newly selected volume before running:

```bash
# Only when the reported candidate is failed/partial, select a distinct unused volume.
export POSTGRES19_VOLUME=your-project-postgres19-retry-data
SCOPE=(--context "$CONTEXT" --project "$PROJECT" \
  --source-volume "$SOURCE_VOLUME" --target-volume "$POSTGRES19_VOLUME" \
  --backup-dir "$BACKUP_DIR" --env-file "$ENV_FILE")
bun scripts/postgres-upgrade.ts prepare --mode migrate --run-id "$RUN_ID" "${SCOPE[@]}"
```

For a retry that creates a new run, record the newly reported run ID and persist the new `POSTGRES19_VOLUME` in the approved configuration before activation or routine deployment. If the original database has accepted writes again, a fresh baseline and recovery point are required. A completed run is recognized without repeating the transfer.

If migration cannot continue within the maintenance window and activation has never published a marker, roll back to the original PostgreSQL 16 runtime:

```bash
bun scripts/postgres-upgrade.ts rollback --run-id "$RUN_ID" "${SCOPE[@]}"
```

Verify the actual original PostgreSQL 16 mount, upload mount, authenticated data access, application and ingestion service after rollback. Keep the failed candidate unavailable to normal startup. If rollback reports ambiguous state, an invalid identity or missing evidence, stop the procedure and reconcile those resources before another attempt. Do not manually clear activation markers, overwrite volumes, remove unknown containers or force a fresh initialization.

After the original service may have resumed writes, the older migration recovery artifacts cannot establish a current recovery point. If an original volume has disappeared, automatic rollback refuses to restore stale data. Establish the newest recoverable committed state and explicitly authorize recovery before recreating missing storage.

## Recovery after activation

Once activation is published, PostgreSQL 19 is the authoritative database. The PostgreSQL 16 volume and original recovery point predate potential new writes. The rollback command refuses automatic downgrade at this boundary, including interruptions during activation.

1. Establish current migration status and actual PostgreSQL 19 volume/system identity. If the outcome is uncertain, treat the target as potentially write-capable.
2. Quiesce application writes and ingestion while diagnosing the failure. Preserve the current PostgreSQL 19 volume and uploads, and capture a protected, verified PostgreSQL 19 recovery point containing the current committed state. If current data cannot be recovered or verified, keep all storage intact for diagnosis.
3. Use a PostgreSQL 19-compatible recovery or forward repair procedure. Rehearse restore and compare recovered database, schema, identities, roles, sequences and uploads in a separate isolated environment, including any records committed after activation. Obtain explicit approval before restoring or replacing any live service.
4. Resume the verified PostgreSQL 19 runtime and check authenticated SQL, existing and newly committed data, photographs and application ingestion. Keep the old PG16 volume and recovery artifacts until a separate cleanup decision.

The portable Admin backup format intentionally excludes secret settings. It is useful for application-level restore but does not replace the complete database migration recovery point. Use the full database and uploads recovery evidence for PostgreSQL 19 repair. Never use an older source or a stale backup as a recovery target when that would lose committed PostgreSQL 19 history.

## Routine deployment and maintenance

After an approved merge to `master`, `./deploy.sh` validates the release and checks the target before ordinary Compose startup. `./deploy.sh validate` is available on feature branches and does not deploy. A regular deploy does not migrate or provision a database.

For an already activated installation, normal Compose commands use its established project and environment:

```bash
docker --context "$CONTEXT" compose --env-file "$ENV_FILE" -p "$PROJECT" up --build -d
```

The external database volume must exist, contain PostgreSQL 19 data and have its valid matching activation marker. A missing, empty, wrong or unactivated target causes startup failure rather than initialization. Recheck context, project, volume and migration status if startup is refused. Avoid volume-pruning or `docker compose down -v` on an installation being migrated because retained database and upload resources are needed for recovery.

For backup-managed NAS deployments, follow the site's central Docker logging and approved Compose change registration procedure. Verify the precise reviewed configuration and its registered checksum, then confirm a backup snapshot of the same configuration. A database major upgrade needs the migration workflow rather than an image-only update. Use the applicable logging policy without exposing migration dumps or credentials to centralized logs.

Record the actual source and target versions/image digests, source and destination identities, maintenance duration, integrity and recovery results, operational verification, and backup registration confirmation. Store sensitive material only in authorized protected storage.

## Status and exit codes

| Exit code | Meaning |
| --- | --- |
| `0` | Operation or verified already-completed state succeeded. |
| `2` | Invalid arguments/state, ambiguous or mismatched identities, failed prerequisite or incompatible source. |
| `3` | Transfer, backup verification, schema, integrity, authentication or readiness failure. |
| `4` | Requested operation is forbidden in the current state, including rollback to stale PG16 after activation. |

Use the same explicit scope and run ID to resolve interrupted operations. No unsuccessful preparation should authorize activation. Store redacted reports with the run's protected records; retain complete private artifacts separately.

## References

- [PostgreSQL 19 upgrade guidance](https://www.postgresql.org/docs/19/upgrading.html)
- [PostgreSQL 19 logical backup and restore](https://www.postgresql.org/docs/19/backup-dump.html)
- [Official PostgreSQL Docker image and data directory layout](https://hub.docker.com/_/postgres/)
- [Compose external volumes and explicit names](https://docs.docker.com/reference/compose-file/volumes/)
