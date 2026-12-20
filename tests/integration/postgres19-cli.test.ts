import { describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { assertSourceApplicationConfig, canRollback, dockerPrivateEnvBody, dockerPrivateEnvFileArgs, MigrationError, parseActivationMarker, parseOptions } from "../../scripts/postgres-upgrade";
import { quoteIdentifier, quoteLiteral } from "../../scripts/postgres-upgrade-db";

const root = resolve(import.meta.dir, "../..");
const runId = "eca19913-b856-4fdc-ad56-6c2bf3493388";
const source = "litterbox-cli-test_pg16";
const target = "litterbox-cli-test_pg19";
const project = "litterbox-cli-test";
const systemIdentifier = "7649519602043428123";
const baseArgs = [
  "--context", "isolated-test-context",
  "--project", project,
  "--target-volume", target,
  "--backup-dir", "./synthetic backup path",
];

function rejects(args: string[], code = 2) {
  try {
    parseOptions(args);
    throw new Error("Expected invalid migration arguments to fail");
  } catch (error) {
    expect(error).toBeInstanceOf(MigrationError);
    expect((error as MigrationError).exitCode).toBe(code);
  }
}

describe("migration CLI scope and argument contract", () => {
  test("uses private Docker env files instead of privileged inherited credential variables", () => {
    const env = { PGPASSWORD: "fixture-only-secret", PGOPTIONS: "-c timezone=UTC" };
    expect(dockerPrivateEnvBody(env)).toEqual("PGPASSWORD=fixture-only-secret\nPGOPTIONS=-c timezone=UTC\n");
    const file = "/tmp/private-environment/environment";
    expect(dockerPrivateEnvFileArgs(["exec", "-i", "--env", "PGPASSWORD", "--env", "PGOPTIONS", "fixture-db", "psql"], env, file, "/unused")).toEqual(["exec", "--env-file", file, "-i", "fixture-db", "psql"]);
    expect(dockerPrivateEnvFileArgs(["run", "--rm", "--env", "PGPASSWORD", "--env", "OTHER=value", "postgres:19-alpine"], env, file, "/unused")).toEqual(["run", "--env-file", file, "--rm", "--env", "OTHER=value", "postgres:19-alpine"]);
    expect(dockerPrivateEnvFileArgs(["compose", "--env-file", "/authorized/existing.env", "config"], { POSTGRES19_VOLUME: "fixture-volume" }, file, "/unused")).toEqual(["compose", "--env-file", "/authorized/existing.env", "--env-file", file, "config"]);
    expect(dockerPrivateEnvFileArgs(["compose", "config"], { POSTGRES19_VOLUME: "fixture-volume" }, file, "/project/.env")).toEqual(["compose", "--env-file", "/project/.env", "--env-file", file, "config"]);
    expect(() => dockerPrivateEnvBody({ PGPASSWORD: "line\nbreak" })).toThrow("private env file");
  });
  test("rejects migration of a different application's database or changed runtime credentials and settings", () => {
    const auth = { user: "fixture", database: "fixture_db", password: "fixture-only-password" };
    const sourceConfig = { DATABASE_URL: "postgresql://fixture:fixture-only-password@db:5432/fixture_db", UPDATE_MODE: "webhook", TUYA_API_SECRET: "fixture-only-secret" };
    expect(() => assertSourceApplicationConfig(sourceConfig, { ...sourceConfig, APP_TIMEZONE: "Europe/Amsterdam", SNAPSHOT_INTERVAL_SECONDS: "300" }, auth)).not.toThrow();
    expect(() => assertSourceApplicationConfig({ ...sourceConfig, DATABASE_URL: "postgresql://fixture:fixture-only-password@different-db:5432/fixture_db" }, sourceConfig, auth)).toThrow("does not match the selected database service");
    expect(() => assertSourceApplicationConfig(sourceConfig, { ...sourceConfig, UPDATE_MODE: "polling" }, auth)).toThrow("UPDATE_MODE differs");
    try { assertSourceApplicationConfig(sourceConfig, { ...sourceConfig, TUYA_API_SECRET: "different-fixture-secret" }, auth); throw new Error("Expected configuration refusal"); }
    catch (error) { expect((error as Error).message).toContain("TUYA_API_SECRET differs"); expect((error as Error).message).not.toContain("fixture-only-secret"); }
  });
  test("accepts explicit migrate, fresh and resume invocations without interpreting path spaces", () => {
    expect(parseOptions(["prepare", ...baseArgs, "--mode", "migrate", "--source-volume", source, "--run-id", runId, "--env-file", "./synthetic fixture.env"])).toEqual({
      command: "prepare",
      context: "isolated-test-context",
      project,
      target,
      source,
      mode: "migrate",
      runId,
      backupDir: resolve("./synthetic backup path"),
      envFile: resolve("./synthetic fixture.env"),
    });
    expect(parseOptions(["preflight", ...baseArgs, "--mode", "fresh"])).toMatchObject({ command: "preflight", mode: "fresh", target });
    expect(parseOptions(["status", ...baseArgs]).command).toBe("status");
  });

  test("requires explicit context, project, target volume and backup directory", () => {
    for (let index = 0; index < baseArgs.length; index += 2) {
      const missing = baseArgs.filter((_, position) => position !== index && position !== index + 1);
      rejects(["status", ...missing]);
    }
  });

  test("requires a distinct migration source and explicit fresh/migrate mode", () => {
    rejects(["preflight", ...baseArgs]);
    rejects(["prepare", ...baseArgs]);
    rejects(["prepare", ...baseArgs, "--mode", "migrate"]);
    rejects(["prepare", ...baseArgs, "--mode", "migrate", "--source-volume", target]);
    rejects(["preflight", ...baseArgs, "--mode", "fresh", "--source-volume", source]);
    rejects(["prepare", ...baseArgs, "--mode", "upgrade"]);
  });

  test("requires an exact run id for activation/rollback and forbids choosing a run during preflight", () => {
    rejects(["activate", ...baseArgs]);
    rejects(["rollback", ...baseArgs, "--source-volume", source]);
    rejects(["rollback", ...baseArgs, "--run-id", runId]);
    rejects(["activate", ...baseArgs, "--run-id", "not-a-uuid"]);
    rejects(["preflight", ...baseArgs, "--mode", "fresh", "--run-id", runId]);
    expect(parseOptions(["activate", ...baseArgs, "--run-id", runId]).runId).toBe(runId);
    expect(parseOptions(["rollback", ...baseArgs, "--source-volume", source, "--run-id", runId]).source).toBe(source);
  });

  test("rejects unknown, duplicated, missing-value, option-like and shell-shaped arguments", () => {
    rejects(["drop", ...baseArgs]);
    rejects(["status", ...baseArgs, "--source-volume"]);
    rejects(["status", ...baseArgs, "--source-volume", "--context"]);
    rejects(["status", ...baseArgs, "--context", "second-context"]);
    rejects(["status", ...baseArgs, "--password", "synthetic-password"]);
    rejects(["status", ...baseArgs, "--source-volume", "$(id)"]);
    rejects(["status", ...baseArgs.map((value) => value === project ? `${project};id` : value)]);
    rejects(["status", ...baseArgs.map((value) => value === target ? "/absolute/volume/path" : value)]);
    rejects(["status", ...baseArgs.map((value) => value === "isolated-test-context" ? "context with space" : value)]);
  });

  test("SQL identifiers and values are quoted as data, including quotes and backslashes", () => {
    expect(quoteIdentifier('role"; DROP ROLE test;--')).toBe('"role""; DROP ROLE test;--"');
    expect(quoteLiteral("v'\\test")).toBe("E'v''\\\\test'");
    expect(() => quoteIdentifier("invalid\0name")).toThrow();
    expect(() => quoteLiteral("invalid\0value")).toThrow();
  });
});

describe("recovery boundary and activation marker contract", () => {
  const expected = { project, target, runId, systemIdentifier };
  const fields = [
    "version=1",
    `project=${project}`,
    `volume=${target}`,
    `system_identifier=${systemIdentifier}`,
    `run_id=${runId}`,
    "activated_at=2026-12-20T10:46:00.000Z",
    "major=19",
  ];
  const raw = `${fields.join("\n")}\n`;

  test("recognizes the exact identified activation", () => {
    expect(parseActivationMarker(raw, expected)).toBe(true);
  });

  test("binds activation to project, target, run id, and exact 64-bit system identifier", () => {
    for (const mismatch of [
      { project: "different-project" },
      { target: "different-volume" },
      { runId: "eca19913-b856-4fdc-ad56-6c2bf3493389" },
      { systemIdentifier: "7649519602043428124" },
    ]) {
      expect(parseActivationMarker(raw, { ...expected, ...mismatch })).toBe(false);
    }
  });

  test("rejects malformed, partial, duplicated, executable or wrong-version activation markers", () => {
    for (const invalid of [
      "",
      `${fields.slice(0, -1).join("\n")}\n`,
      `${raw}major=19\n`,
      `${raw}unknown=true\n`,
      `${raw}\n`,
      raw.replace("major=19", "major=19 "),
      raw.replace("major=19", "major=16"),
      raw.replace("version=1", "version=2"),
      raw.replace("activated_at=2026-12-20T10:46:00.000Z", "activated_at=invalid"),
      raw.replace(`project=${project}`, "project=$(id)"),
    ]) {
      expect(parseActivationMarker(invalid, expected)).toBe(false);
    }
  });

  test("allows pre-activation rollback only when neither a marker nor activation receipt exists", () => {
    for (const phase of ["preflight-passed", "source-quiesced", "recovery-verified", "candidate-prepared", "candidate-verified", "failed"] as const) {
      expect(canRollback(phase, false, false)).toBe(true);
      expect(canRollback(phase, true, false)).toBe(false);
      expect(canRollback(phase, false, true)).toBe(false);
      expect(canRollback(phase, true, true)).toBe(false);
    }
  });

  test("never permits stale-source rollback after activation or completed cutover, even if marker metadata is missing", () => {
    for (const phase of ["activated", "complete", "recovery-required"] as const) {
      expect(canRollback(phase, false, false)).toBe(false);
      expect(canRollback(phase, true, true)).toBe(false);
    }
    expect(new MigrationError("Rollback refused", 4).exitCode).toBe(4);
    expect(new MigrationError("Integrity failure", 3).exitCode).toBe(3);
    expect(new MigrationError("Invalid invocation").exitCode).toBe(2);
  });
});

describe("migration CLI process boundary", () => {
  function invoke(args: string[], directoryMode = 0o700) {
    const scratch = mkdtempSync(join(tmpdir(), "litterbox-pg19-cli-test-"));
    try {
      const bin = join(scratch, "bin");
      const backup = join(scratch, "backup");
      const sentinel = join(scratch, "docker-called");
      mkdirSync(bin);
      mkdirSync(backup);
      chmodSync(backup, directoryMode);
      writeFileSync(join(bin, "docker"), '#!/bin/sh\ntouch "$LITTERBOX_DOCKER_SENTINEL"\nexit 99\n', { mode: 0o700 });
      const result = Bun.spawnSync([process.execPath, join(root, "scripts/postgres-upgrade.ts"), ...args.map((value) => value === "./synthetic backup path" ? backup : value)], {
        cwd: root,
        env: { PATH: `${bin}:${process.env.PATH}`, LITTERBOX_DOCKER_SENTINEL: sentinel },
      });
      return {
        exitCode: result.exitCode,
        stdout: result.stdout.toString().trim(),
        stderr: result.stderr.toString().trim(),
        calledDocker: existsSync(sentinel),
      };
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  }

  test("invalid secret-shaped flag returns machine-readable error without echoing the value or invoking Docker", () => {
    const secret = "synthetic-secret-never-echo-this-value";
    const result = invoke(["status", ...baseArgs, "--password", secret]);
    expect(result.exitCode).toBe(2);
    expect(result.calledDocker).toBe(false);
    expect(`${result.stdout}\n${result.stderr}`).not.toContain(secret);
    expect(typeof JSON.parse(result.stdout || result.stderr)).toBe("object");
  });

  test("an insecure recovery directory is refused before Docker can be touched", () => {
    const result = invoke(["preflight", ...baseArgs, "--mode", "fresh"], 0o755);
    expect(result.exitCode).toBe(2);
    expect(result.calledDocker).toBe(false);
    expect(typeof JSON.parse(result.stdout || result.stderr)).toBe("object");
  });
});
