import { describe, expect, test } from "bun:test";
import { PostgresFixture, digest, integrationEnabled, photoBytes, fixtureSecret } from "./postgres19-fixtures";

const realDocker = integrationEnabled ? describe : describe.skip;
const scenarioTimeout = 1_800_000;

function requireMigrationSuccess(result: ReturnType<PostgresFixture["migrated"]>) {
  if (result.code !== 0) {
    throw new Error(`Migration exited ${result.code}: ${JSON.stringify(result.report)}`);
  }
  expect(result.report.exit_code).toBe(0);
}

function verifiedRun(fixture: PostgresFixture, mode: "migrate" | "fresh"): string {
  const preflight = fixture.migrated("preflight", mode);
  requireMigrationSuccess(preflight);
  const prepared = fixture.migrated("prepare", mode);
  requireMigrationSuccess(prepared);
  expect(prepared.report.phase).toBe("candidate-verified");
  expect(typeof prepared.report.run_id).toBe("string");
  return prepared.report.run_id!;
}

function assertActivated(fixture: PostgresFixture, runId: string) {
  const result = fixture.migrated("activate", undefined, runId);
  if (result.code !== 0) {
    throw new Error(`Activation exited ${result.code}: ${JSON.stringify(result.report)}\n${fixture.activationDiagnostics()}`);
  }
  requireMigrationSuccess(result);
  expect(result.report.phase).toBe("complete");
  expect(fixture.sql("SHOW server_version_num;").startsWith("19")).toBe(true);
  expect(fixture.api("/health").status).toBe(200);
  console.log(JSON.stringify({ scenario: "activation", server_version: fixture.sql("SHOW server_version;"), maintenance_seconds: result.report.maintenance_seconds ?? null }));
}

function assertAppReadContracts(fixture: PostgresFixture) {
  for (const route of ["/cats", "/visits", "/visits/summary", "/cleaning-cycles", "/dashboard", "/display/summary", "/diagnostics/summary", "/openapi.json", "/admin/tuya-config"]) {
    expect({ route, status: fixture.api(route).status }).toEqual({ route, status: 200 });
  }
  const before = Number(fixture.sql("SELECT count(*) FROM settings_history WHERE dp='child_lock';"));
  // Synthetic webhook event exercises actual ingestion, without any real device or cloud I/O.
  expect(fixture.api("/webhook/tuya", "POST", { dataId: "fixture-setting", devId: "fixture-device", status: [{ code: "child_lock", value: true }] }).status).toBe(204);
  expect(Number(fixture.sql("SELECT count(*) FROM settings_history WHERE dp='child_lock';"))).toBe(before + 1);
}

realDocker("PostgreSQL 19 isolated migration rehearsal", () => {
  test("direct Compose and app-only startup reject absent, empty, malformed and unactivated storage", () => {
    const fixture = new PostgresFixture();
    try {
      fixture.startSource();
      const before = fixture.snapshot();
      const source = fixture.service("db");
      const missing = fixture.compose(["up", "-d"], { allowFailure: true });
      expect(missing.exitCode).not.toBe(0);
      expect(fixture.snapshot(source)).toEqual(before);

      // Check-only mode and official entrypoint must both fail closed on empty storage.
      fixture.createVolume();
      fixture.compose(["build", "db"], { timeout: 600_000 });
      const empty = fixture.compose(["run", "--rm", "--no-deps", "db", "check-ready"], { allowFailure: true });
      expect(empty.exitCode).not.toBe(0);
      const uninitialized = fixture.docker(["run", "--rm", "--network", "none", "-v", `${fixture.targetVolume}:/data:ro`, "postgres:19-alpine", "sh", "-ec", "test ! -e /data/19/docker/PG_VERSION"]);
      expect(uninitialized.exitCode).toBe(0);
      fixture.docker(["run", "--rm", "--network", "none", "-v", `${fixture.targetVolume}:/data`, "postgres:19-alpine", "sh", "-ec", "mkdir -p /data/19/docker; printf '16\n' > /data/19/docker/PG_VERSION"]);
      expect(fixture.compose(["run", "--rm", "--no-deps", "db", "check-ready"], { allowFailure: true }).exitCode).not.toBe(0);
      // Revert this synthetic invalid PG_VERSION only in the fixture-owned empty target.
      fixture.docker(["run", "--rm", "--network", "none", "-v", `${fixture.targetVolume}:/data`, "postgres:19-alpine", "sh", "-ec", "rm /data/19/docker/PG_VERSION; rmdir /data/19/docker /data/19"]);

      // Existing PG16 continues to be authoritative. The Compose app is explicitly
      // configured for 19, even if launched without its normal dependency startup.
      const staleApp = fixture.compose(["run", "--rm", "--no-deps", "app", "alembic", "upgrade", "head"], { allowFailure: true });
      expect(staleApp.exitCode).not.toBe(0);
      expect(fixture.snapshot(source)).toEqual(before);

      // Initialize a fixture-only target using the stock image and prove that even
      // a genuinely initialized PG19 cluster without activation cannot serve.
      const candidate = fixture.runCandidate();
      fixture.stopCandidate(candidate);
      const unactivated = fixture.compose(["run", "--rm", "--no-deps", "db", "check-ready"], { allowFailure: true });
      expect(unactivated.exitCode).not.toBe(0);
      fixture.docker(["run", "--rm", "--network", "none", "-v", `${fixture.targetVolume}:/data`, "postgres:19-alpine", "sh", "-ec", "printf 'version=1\nproject=malformed\n' > /data/.litterbox-activation"]);
      expect(fixture.compose(["run", "--rm", "--no-deps", "db", "check-ready"], { allowFailure: true }).exitCode).not.toBe(0);
      const wrongMarker = ["version=1", `project=${fixture.project}`, `volume=${fixture.targetVolume}`, "system_identifier=123456789", "run_id=00000000-0000-4000-8000-000000000001", "activated_at=2026-03-29T00:00:00Z", "major=19"].join("\n") + "\n";
      fixture.docker(["run", "--rm", "-i", "--network", "none", "-v", `${fixture.targetVolume}:/data`, "postgres:19-alpine", "sh", "-ec", "cat > /data/.litterbox-activation"], { input: wrongMarker });
      expect(fixture.compose(["run", "--rm", "--no-deps", "db", "check-ready"], { allowFailure: true }).exitCode).not.toBe(0);
      expect(fixture.snapshot(source)).toEqual(before);
    } finally { fixture.cleanup(); }
  }, scenarioTimeout);

  test("PG16 to PG19 preserves all rows, sequences, settings and uploads and rejects stale rollback", () => {
    // The database named postgres exercises the default maintenance database collision.
    const fixture = new PostgresFixture("postgres");
    try {
      fixture.startSource();
      const sourceContainer = fixture.service("db");
      const before = fixture.snapshot();
      expect(fixture.sql("SHOW server_version_num;").startsWith("16")).toBe(true);
      console.log(JSON.stringify({ scenario: "migration source", server_version: fixture.sql("SHOW server_version;") }));
      requireMigrationSuccess(fixture.migrated("preflight", "migrate"));

      // A late committed source write must be included in the maintenance baseline.
      fixture.sql("INSERT INTO app_settings(key,value,is_secret,updated_at) VALUES ('late.setting','committed',false,'2026-03-29T01:01:01Z');");
      const latest = fixture.snapshot();
      expect(latest.app_settings).not.toBe(before.app_settings);
      const prepared = fixture.migrated("prepare", "migrate");
      requireMigrationSuccess(prepared);
      expect(prepared.report.phase).toBe("candidate-verified");
      const runId = prepared.report.run_id!;
      expect(typeof runId).toBe("string");
      expect(fixture.docker(["inspect", "--format", "{{.State.Running}}", sourceContainer]).stdout.toString().trim()).toBe("false");
      expect(fixture.compose(["run", "--rm", "--no-deps", "db", "check-ready"], { allowFailure: true }).exitCode).not.toBe(0);

      assertActivated(fixture, runId);
      expect(fixture.snapshot()).toEqual(latest);
      expect(digest(fixture.api("/uploads/cat_photos/fixture.png").bytes)).toBe(digest(photoBytes));
      assertAppReadContracts(fixture);
      const cat = fixture.api("/cats", "POST", { name: "Committed After Activation", reference_weight_kg: 4.5 });
      expect(cat.status).toBe(200);
      expect(cat.json().id).toBe(901);
      const active = fixture.snapshot();
      // The authentic marker is authoritative even when a crash prevents the
      // receipt from recording completed activation. Never discard newer writes.
      fixture.interruptActivationReceipt(runId);
      const interrupted = fixture.migrated("status", undefined, runId);
      expect(interrupted.report.writes_possible).toBe(true);
      expect([0, 4]).toContain(interrupted.code);
      // Recovery commands after the write may not mutate or replace the active database.
      const rejected = fixture.migrated("rollback", undefined, runId);
      expect(rejected.code).toBe(4);
      requireMigrationSuccess(fixture.migrated("activate", undefined, runId));
      expect(fixture.snapshot()).toEqual(active);
      for (let attempt = 0; attempt < 3; attempt++) {
        requireMigrationSuccess(fixture.migrated("prepare", "migrate", runId));
        requireMigrationSuccess(fixture.migrated("status", undefined, runId));
      }
      expect(fixture.snapshot()).toEqual(active);

      // PG19-native recovery: export the current authoritative database and
      // restore it to a new disposable PG19 cluster including the new record.
      const dump = fixture.docker(["exec", fixture.service("db"), "sh", "-ec", 'export PGPASSWORD="$POSTGRES_PASSWORD"; exec pg_dump -Fc -h 127.0.0.1 -U "$POSTGRES_USER" -d "$POSTGRES_DB"']).stdout;
      const recoveryName = `${fixture.project}-recovery`;
      const recoveryVolume = `${fixture.project}_recovery_pg19`;
      fixture.createVolume(recoveryVolume);
      const recovery = fixture.docker(["run", "-d", "--name", recoveryName, "--label", `io.litterbox.project=${fixture.project}`, "--network", "none", "--env-file", fixture.envFile, "-v", `${recoveryVolume}:/var/lib/postgresql`, "postgres:19-alpine"]).stdout.toString().trim();
      // Wait until TCP is available, not only the initialization socket.
      const deadline = Date.now() + 60_000;
      while (Date.now() < deadline) {
        const probe = fixture.docker(["exec", recovery, "pg_isready", "-h", "127.0.0.1"], { allowFailure: true });
        if (probe.exitCode === 0) break;
        Bun.sleepSync(500);
      }
      fixture.docker(["exec", "-i", recovery, "sh", "-ec", 'export PGPASSWORD="$POSTGRES_PASSWORD"; exec pg_restore --exit-on-error -h 127.0.0.1 -U "$POSTGRES_USER" -d "$POSTGRES_DB"'], { input: dump });
      expect(fixture.snapshot(recovery)).toEqual(active);
      expect(fixture.snapshot()).toEqual(active);
    } finally { fixture.cleanup(); }
  }, scenarioTimeout);

  test("preflight refuses pending revisions and conflicting storage, then rollback restores PG16 after target integrity failure", () => {
    const fixture = new PostgresFixture();
    try {
      fixture.startSource();
      const head = fixture.sql("SELECT version_num FROM alembic_version;");
      expect(head).toMatch(/^[a-f0-9]+$/);
      const untouched = fixture.snapshot();
      const engineId = fixture.docker(["info", "--format", "{{.ID}}"]).stdout.toString().trim();
      expect(engineId.length).toBeGreaterThan(0);
      const lockName = `litterbox-pg-migration-lock-${digest(`${engineId}:project:${fixture.project}`).slice(0, 24)}`;
      // Simulate another control process holding the daemon-wide project lock.
      // The lock container is stopped and test-owned; the orchestrator must not
      // claim it or stop the source while the name is already reserved.
      fixture.docker(["create", "--name", lockName, "--label", `io.litterbox.project=${fixture.project}`, "--network", "none", "--tmpfs", "/var/lib/postgresql", "postgres:19-alpine", "true"]);
      expect(fixture.migrated("prepare", "migrate").code).not.toBe(0);
      expect(fixture.snapshot()).toEqual(untouched);
      fixture.docker(["rm", "-v", lockName]);
      fixture.sql("UPDATE alembic_version SET version_num='0a98c1f83a12';");
      expect(fixture.migrated("preflight", "migrate").code).not.toBe(0);
      fixture.sql(`UPDATE alembic_version SET version_num='${head}';`);
      fixture.createVolume();
      expect(fixture.migrated("preflight", "migrate").code).not.toBe(0);
      fixture.docker(["volume", "rm", fixture.targetVolume]);
      const baseline = fixture.snapshot();
      const originalSource = fixture.service("db");
      const runId = verifiedRun(fixture, "migrate");
      requireMigrationSuccess(fixture.migrated("prepare", "migrate", runId));
      const candidate = fixture.runCandidate();
      expect(fixture.snapshot(candidate)).toEqual(baseline);
      fixture.sql("UPDATE cats SET name='Corrupted test value' WHERE id=1;", candidate);
      fixture.stopCandidate(candidate);
      const failed = fixture.migrated("activate", undefined, runId);
      expect(failed.code).not.toBe(0);
      expect(fixture.compose(["run", "--rm", "--no-deps", "db", "check-ready"], { allowFailure: true }).exitCode).not.toBe(0);
      // Reproduce an operator's ordinary Compose attempt after failed validation.
      // It may replace the stopped PG16 containers but must not start a writer;
      // rollback must recreate the original runtime from captured configuration.
      const blockedDeploy = fixture.compose(["up", "-d", "--wait", "--wait-timeout", "10"], { allowFailure: true });
      expect(blockedDeploy.exitCode).not.toBe(0);
      expect(fixture.docker(["inspect", originalSource], { allowFailure: true }).exitCode).not.toBe(0);
      expect(fixture.docker(["inspect", "--format", "{{.State.Running}}", fixture.service("app")]).stdout.toString().trim()).toBe("false");
      expect(fixture.docker(["volume", "inspect", fixture.sourceVolume]).exitCode).toBe(0);
      requireMigrationSuccess(fixture.migrated("rollback", undefined, runId));
      expect(fixture.sql("SHOW server_version_num;").startsWith("16")).toBe(true);
      expect(fixture.snapshot()).toEqual(baseline);
      expect(digest(fixture.api("/uploads/cat_photos/fixture.png").bytes)).toBe(digest(photoBytes));
      expect(fixture.api("/health").status).toBe(200);
      fixture.sql("INSERT INTO app_settings(key,value,is_secret,updated_at) VALUES ('rollback.setting','new write',false,'2026-03-29T01:01:01Z');");
      const resumed = fixture.snapshot();
      expect(fixture.migrated("activate", undefined, runId).code).not.toBe(0);
      expect(fixture.snapshot()).toEqual(resumed);
    } finally { fixture.cleanup(); }
  }, scenarioTimeout);

  test("preflight refuses simulated missing image and disk pressure, then failed real restore retries via a new target", () => {
    const fixture = new PostgresFixture();
    try {
      fixture.startSource();
      const baseline = fixture.snapshot();
      const missingImage = fixture.migrated("preflight", "migrate", undefined, fixture.targetVolume, "image");
      expect(missingImage.faultTriggered).toBe(true);
      expect(missingImage.code).not.toBe(0);
      const noSpace = fixture.migrated("preflight", "migrate", undefined, fixture.targetVolume, "disk");
      expect(noSpace.faultTriggered).toBe(true);
      expect(noSpace.code).not.toBe(0);
      expect(fixture.snapshot()).toEqual(baseline);
      const failed = fixture.migrated("prepare", "migrate", undefined, fixture.targetVolume, "restore");
      expect(failed.faultTriggered).toBe(true);
      expect(failed.code).toBe(3);
      expect(failed.report.phase).toBe("failed");
      expect(failed.report.recovery_verified).toBe(true);
      const failedRun = failed.report.run_id!;
      expect(typeof failedRun).toBe("string");
      expect(fixture.docker(["volume", "inspect", fixture.targetVolume]).exitCode).toBe(0);
      expect(fixture.compose(["run", "--rm", "--no-deps", "db", "check-ready"], { allowFailure: true }).exitCode).not.toBe(0);

      const replacement = `${fixture.project}_retry_pg19`;
      const retry = fixture.migrated("prepare", "migrate", failedRun, replacement);
      requireMigrationSuccess(retry);
      expect(retry.report.phase).toBe("candidate-verified");
      expect(retry.report.run_id).not.toBe(failedRun);
      expect(retry.report.target_volume).toBe(replacement);
      // The failed partial destination must not be overwritten or deleted by the retry.
      expect(fixture.docker(["volume", "inspect", fixture.targetVolume]).exitCode).toBe(0);
      requireMigrationSuccess(fixture.migrated("rollback", undefined, retry.report.run_id, replacement));
      expect(fixture.sql("SHOW server_version_num;").startsWith("16")).toBe(true);
      expect(fixture.snapshot()).toEqual(baseline);
      expect(digest(fixture.api("/uploads/cat_photos/fixture.png").bytes)).toBe(digest(photoBytes));
    } finally { fixture.cleanup(); }
  }, scenarioTimeout);

  test("fresh PG19 setup and recreation retain data, and portable restore permits new inserts", () => {
    const original = new PostgresFixture();
    const fresh = new PostgresFixture();
    try {
      original.startSource();
      const backup = original.api("/admin/backup");
      expect(backup.status).toBe(200);
      const encoded = backup.bytes.toString("base64");
      expect(original.migrated("preflight", "fresh").code).not.toBe(0);
      fresh.createProxy();
      const runId = verifiedRun(fresh, "fresh");
      assertActivated(fresh, runId);
      const inserted = fresh.api("/cats", "POST", { name: "Fresh Fixture Cat" });
      expect(inserted.status).toBe(200);
      const beforeRestart = fresh.snapshot();
      fresh.compose(["restart", "db", "app"]);
      fresh.compose(["up", "-d", "--wait", "--wait-timeout", "120"]);
      expect(fresh.snapshot()).toEqual(beforeRestart);
      fresh.compose(["up", "--force-recreate", "-d", "--wait", "--wait-timeout", "120"]);
      expect(fresh.snapshot()).toEqual(beforeRestart);
      expect(fresh.api("/cats").json()[0].name).toBe("Fresh Fixture Cat");

      // Restore onto an independent actual PG19 installation, with IDs 1 and 200
      // imported from PG16. The restored secret setting intentionally stays absent.
      const validation = fresh.api("/admin/restore/validate", "POST", { archive_data: encoded });
      expect(validation.status).toBe(200);
      expect(validation.json().tables.cats).toBe(2);
      const restored = fresh.api("/admin/restore", "POST", { confirm: true, archive_data: encoded });
      expect(restored.status).toBe(200);
      expect(restored.json().restored).toBe(true);
      expect(fresh.sql("SELECT count(*) FROM app_settings WHERE is_secret; ")).toBe("0");
      expect(fresh.sql("SELECT count(*) FROM app_settings WHERE key='fixture.secret';")).toBe("0");
      expect(digest(fresh.api("/uploads/cat_photos/fixture.png").bytes)).toBe(digest(photoBytes));
      const afterRestore = fresh.api("/cats", "POST", { name: "After Portable Restore" });
      expect(afterRestore.status).toBe(200);
      expect(afterRestore.json().id).toBeGreaterThan(200);
      expect(fresh.api("/cats").json()).toHaveLength(3);
      expect(fresh.api("/admin/tuya-config").bytes.toString()).not.toContain(fixtureSecret);
      assertAppReadContracts(fresh);
    } finally {
      fresh.cleanup();
      original.cleanup();
    }
  }, scenarioTimeout);
});
