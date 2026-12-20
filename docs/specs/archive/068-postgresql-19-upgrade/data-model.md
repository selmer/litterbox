# Data Model: PostgreSQL 19 Upgrade and Migration

## Existing persisted data

No new business entities, columns or Alembic revisions are required. The model definitions in `app/models.py`, Alembic history and actual source schema govern the transfer.

| Table | Identity and preservation requirements |
| --- | --- |
| `app_settings` | String key, value, secret flag, UTC update timestamp. All rows including secrets transfer privately. |
| `cats` | Generated ID, name, active status, weight, birth date, photo path, UTC creation timestamp. |
| `cat_events` | Generated ID, existing cat relationship, event type, local date, title, notes, decimal cost/currency, UTC timestamps. |
| `cat_event_cats` | Generated ID, event/cat relationships, unique event/cat pair and existing delete behavior. |
| `visits` | Generated ID, optional cat, identification, start/end timestamps, duration evidence and confidence, nullable weight and related times. |
| `visit_diagnostics` | Generated ID, visit foreign key, event type, JSON payload, timestamp. |
| `cleaning_cycles` | Generated ID, start/end UTC timestamp, including unfinished cycles. |
| `device_snapshots` | Generated ID, UTC timestamp and JSON device data. |
| `settings_history` | Generated ID, setting key/value and UTC change timestamp. |
| `alembic_version` | Actual current revision(s); match repository head(s) at migration boundary. |

Inventory all actual user tables and associated schema objects, including any not listed. Unexpected schema/extension/database objects must be supported by the transfer and comparisons or identified as a blocker. Do not silently exclude them. Compare all table identities, columns/defaults/types, constraints and ownership; compare all row contents at the same schema revision with deterministic ordering and typed values (null distinct from missing, UTC instant versus date, decimal precision, JSON and floating point). Preserve sequence definitions, ownership and state (`last_value`, `is_called`) and verify subsequent generated identifiers on an isolated clone. Record only counts and equality/mismatch outcomes, never raw values.

Uploaded file tree is a separate persistent resource. Preserve `uploads_data` identity and relative paths, compare a deterministic private checksum manifest and verify that database photo references resolve to the original files. The portable Admin backup format v1 remains unchanged, with secret settings excluded as designed.

## Operational entities

| Entity | Fields and validation |
| --- | --- |
| Source installation | Docker context/engine identity, Compose project, service/container and exact volume mount identity, PG_VERSION=16, system identifier, database/role identity, schema revision(s), image digest/config reference and upload volume. Source must be uniquely identified; normal Docker volume names are not sufficient proof. |
| Target installation | Context/project, explicit external volume name/identity, initialized PGDATA, PG_VERSION=19, system identifier, database/role, schema heads, image digest. Must differ from source storage. Only one validated active destination per project. |
| Recovery point | Protected artifact paths, artifact checksums/sizes, captured source/image/config identity, timestamp, upload manifest, restored clone validation and source maintenance boundary. No secrets in public-facing metadata; recovery copy itself remains private. |
| Migration run | Unique run ID, mode (fresh/migrate), context/project, source and target identities, lock ownership, phase, verification results, started/finished timestamps, activation timestamp, status/error category. Durable metadata outside source stored using atomic updates and restricted permissions. |
| Activation record | Schema version, project, run ID, target system identifier, database major, target volume identity, verified status and activation time. Store atomically at root of target volume, outside PGDATA; parse without executing marker contents. Contains no password, row data or credential. Guard verifies expected fields and actual cluster identity; copied/malformed/wrong-version marker cannot activate another cluster. |

## State and transition contract

| State | Allowed next move | Required evidence and invariant |
| --- | --- | --- |
| `unprovisioned` | `preflight-passed` | Existing/fresh mode explicitly selected; exact Docker scope, source or absence, target availability, prerequisites confirmed. No live changes. |
| `preflight-passed` | `source-quiesced` (migration) or `candidate-prepared` (fresh) | Migration maintenance authorized; stop app and source DB, verify no writable mounts and no unknown active writers. Fresh path confirms no prior install evidence. |
| `source-quiesced` | `recovery-verified` | Cold source and uploads backed up; verify stopped source/cold archive file manifest equality and restore copy into isolated PG16 clone to validate actual access and parity. Source retained and stopped. |
| `recovery-verified` | `candidate-prepared` | PG19 restore succeeds into uniquely owned unactivated target. Source remains stopped. |
| `candidate-prepared` | `candidate-verified` | Exact baseline parity for migration, schema/login readiness, isolated application/backup/ingestion probes on disposable clone, uploads valid. Final candidate unchanged by smoke-test writes. |
| `candidate-verified` | `activated` | Explicit activation; recheck source stays quiesced, target identity/parity evidence and source recovery point. Stop staging processes, durably record activation intent, publish marker atomically and record activation before normal service startup. Authentic marker publication opens the write-capable boundary even if receipt update is interrupted. |
| `activated` | `complete` or `recovery-required` | Normal service starts, actual SQL, API, upload and ingestion readiness checked. From marker publication onward PG19 is authoritative, regardless of app-start observation. |
| Any pre-activation state after quiescence | `failed` or `rolled-back` | Keep source and artifacts; no valid marker. Report stage; permitted retry from durable evidence or restart original PG16 runtime and verify. |
| `failed` | Prior verified stage, or `rolled-back` | Lock and identities re-established; no candidate with active marker overwritten. If source writes resumed, invalidate old candidate and baseline, requiring fresh capture. |
| `complete` | `complete` or `recovery-required` | Repeated status/prepare is read-only and reports already migrated after validation. A later fault must preserve PG19 committed changes. |
| `recovery-required` | `complete` | Preserve current PG19 storage; verified PG19 recovery/repair, no stale PG16 automatic rollback. |

Prevent two commands from concurrently preparing or activating the same project/source/target. Inspect durable state and actual Docker resources after interruptions. Publication of readiness is an atomic boundary, and evidence of a published marker takes precedence over an incomplete local receipt. Missing/mismatched evidence is an ambiguous state that fails closed. Source cleanup is outside this state machine and requires separate authorization.

## Security and integrity invariants

- Production readers/writers cannot reach isolated clones or unactivated target. Test environments have synthetic data and mocked Tuya and do not attach to production network.
- Source, target, backups and upload identities are checked before any mutation; no commands remove the old source or an active destination. Recovery artifacts are access-restricted and never checked into Git.
- Runtime app startup depends on the guarded initialized DB and expected server major; readiness is verified by authenticated SQL and functional application probes. Health/liveness alone is inadequate.
- No activation with pending schema revisions, unverified recovery, incorrect or unverified row parity, upload mismatch, authentication failure, incompatible image or ambiguous lifecycle state.
