import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dir, "../..");
const clusterId = "7649519602043428123";
const activationFields = [
  "version=1",
  "project=litterbox-guard-test",
  "volume=litterbox-guard-test_pg19",
  `system_identifier=${clusterId}`,
  "run_id=eca19913-b856-4fdc-ad56-6c2bf3493388",
  "activated_at=2026-12-20T10:46:00.000Z",
  "major=19",
];

let scratch: string;

beforeEach(() => {
  scratch = mkdtempSync(join(tmpdir(), "litterbox-pg19-guard-test-"));
});

afterEach(() => rmSync(scratch, { recursive: true, force: true }));

function executable(path: string, content: string) {
  writeFileSync(path, `#!/bin/sh\n${content}\n`, { mode: 0o700 });
}

function guardFixture() {
  const data = join(scratch, "postgresql");
  const pgdata = join(data, "19", "docker");
  const bin = join(scratch, "bin");
  const marker = join(data, ".litterbox-activation");
  const startLog = join(scratch, "postgres-started");
  mkdirSync(pgdata, { recursive: true });
  mkdirSync(bin);
  writeFileSync(join(pgdata, "PG_VERSION"), "19\n");
  writeFileSync(marker, `${activationFields.join("\n")}\n`);
  executable(join(bin, "pg_controldata"), `printf 'Database system identifier:           ${clusterId}\\n'`);
  executable(join(bin, "official-entrypoint"), `touch "$START_LOG"; exit 0`);
  executable(join(bin, "psql"), '[ "$PGPASSWORD" = synthetic-password ] || exit 1; printf "%s\\n" "$TEST_SERVER_MAJOR"');

  // The actual image has a fixed data root and official entrypoint. Replace
  // only these two paths for a local unit test of the production guard logic.
  const guard = join(scratch, "guard.sh");
  writeFileSync(guard, readFileSync(join(root, "scripts/postgres19-entrypoint.sh"), "utf8")
    .replace("data_root=/var/lib/postgresql", `data_root=${data}`)
    .replace("/usr/local/bin/docker-entrypoint.sh", join(bin, "official-entrypoint")));

  function run(args: string[] = ["check-ready"], environment: Record<string, string> = {}) {
    return Bun.spawnSync(["sh", guard, ...args], {
      env: {
        PATH: `${bin}:${process.env.PATH}`,
        PGDATA: pgdata,
        LITTERBOX_PROJECT: "litterbox-guard-test",
        POSTGRES19_VOLUME: "litterbox-guard-test_pg19",
        POSTGRES_USER: "litterbox-test-role",
        POSTGRES_DB: "litterbox-test-database",
        POSTGRES_PASSWORD: "synthetic-password",
        TEST_SERVER_MAJOR: "19",
        START_LOG: startLog,
        ...environment,
      },
    });
  }

  return { run, marker, pgdata, startLog };
}

describe("PostgreSQL 19 startup guard", () => {
  test("accepts exact identity without starting PostgreSQL in check-only mode", () => {
    const fixture = guardFixture();
    expect(fixture.run().exitCode).toBe(0);
    expect(existsSync(fixture.startLog)).toBe(false);
    expect(fixture.run(["postgres"]).exitCode).toBe(0);
    expect(existsSync(fixture.startLog)).toBe(true);
  });

  test("rejects missing marker, partial data and wrong major", () => {
    const fixture = guardFixture();
    rmSync(fixture.marker);
    expect(fixture.run(["postgres"]).exitCode).not.toBe(0);
    writeFileSync(fixture.marker, `${activationFields.join("\n")}\n`);
    writeFileSync(join(fixture.pgdata, "PG_VERSION"), "16\n");
    expect(fixture.run(["postgres"]).exitCode).not.toBe(0);
    rmSync(join(fixture.pgdata, "PG_VERSION"));
    expect(fixture.run(["postgres"]).exitCode).not.toBe(0);
    expect(existsSync(fixture.startLog)).toBe(false);
  });

  test("rejects different project, different volume and a one-digit cluster identity difference", () => {
    const fixture = guardFixture();
    expect(fixture.run(["postgres"], { LITTERBOX_PROJECT: "other-project" }).exitCode).not.toBe(0);
    expect(fixture.run(["postgres"], { POSTGRES19_VOLUME: "other-volume" }).exitCode).not.toBe(0);
    writeFileSync(fixture.marker, `${activationFields.join("\n").replace(clusterId, "7649519602043428124")}\n`);
    expect(fixture.run(["postgres"]).exitCode).not.toBe(0);
    expect(existsSync(fixture.startLog)).toBe(false);
  });

  test("rejects duplicate, unknown and executable marker contents", () => {
    const fixture = guardFixture();
    for (const invalid of [
      [...activationFields, "major=19"],
      activationFields.map((line) => line.startsWith("major=") ? "unrecognized=19" : line),
      activationFields.map((line) => line.startsWith("project=") ? `project=$(touch ${fixture.startLog})` : line),
      activationFields.map((line) => line.startsWith("version=") ? "version=01" : line),
      activationFields.map((line) => line.startsWith("run_id=") ? "run_id=invalid" : line),
      activationFields.map((line) => line.startsWith("activated_at=") ? "activated_at=invalid" : line),
    ]) {
      writeFileSync(fixture.marker, `${invalid.join("\n")}\n`);
      expect(fixture.run(["postgres"]).exitCode).not.toBe(0);
      expect(existsSync(fixture.startLog)).toBe(false);
    }
  });

  test("health requires the configured credential and authenticated PostgreSQL major", () => {
    const fixture = guardFixture();
    expect(fixture.run(["health"]).exitCode).toBe(0);
    expect(fixture.run(["health"], { POSTGRES_PASSWORD: "incorrect" }).exitCode).not.toBe(0);
    expect(fixture.run(["health"], { TEST_SERVER_MAJOR: "16" }).exitCode).not.toBe(0);
    expect(existsSync(fixture.startLog)).toBe(false);
  });
});

describe("production deployment preflight", () => {
  function runDeployment(branch: string) {
    const bin = join(scratch, "bin");
    const log = join(scratch, "invocations");
    mkdirSync(bin);
    mkdirSync(join(scratch, ".venv", "bin"), { recursive: true });
    mkdirSync(join(scratch, "frontend"));
    mkdirSync(join(scratch, "scripts"));
    const remotePath = join(scratch, "simulated NAS's checkout");
    mkdirSync(remotePath);
    for (const file of ["deploy.sh", "docker-compose.yml", "Dockerfile.postgres19", "scripts/postgres19-entrypoint.sh"]) {
      copyFileSync(join(root, file), join(scratch, file));
    }
    executable(join(bin, "git"), 'printf "git %s\\n" "$*" >> "$TEST_LOG"; if [ "$*" = "branch --show-current" ]; then printf "%s\\n" "$TEST_BRANCH"; fi');
    executable(join(bin, "ssh"), 'printf "ssh\\n" >> "$TEST_LOG"; shift; exec sh -c "$1"');
    executable(join(bin, "sudo"), `printf 'sudo %s\\n' "$*" >> "$TEST_LOG"
        [ "$PWD" = "$TEST_REMOTE_PATH" ] || exit 5
        [ "$1" = docker ] && [ "$2" = compose ] || exit 5
        [ "$3" = --project-directory ] && [ "$4" = "$TEST_REMOTE_PATH" ] || exit 5
        [ "$5" = -f ] && [ -f "$6" ] || exit 5
        [ "$7" = -f ] && [ -f "$8" ] || exit 5
        case "$9" in
            build) [ "\${10}" = db ] ;;
            run) exit 2 ;;
            *) exit 5 ;;
        esac`);
    executable(join(bin, "npm"), "exit 0");
    executable(join(bin, "bun"), "exit 0");
    executable(join(scratch, ".venv", "bin", "python"), 'if [ "$1" = --version ]; then printf "Python 3.13.0\\n"; fi; exit 0');
    const result = Bun.spawnSync(["bash", join(scratch, "deploy.sh"), "deploy"], {
      cwd: scratch,
      env: {
        PATH: `${bin}:${process.env.PATH}`,
        TEST_LOG: log,
        TEST_BRANCH: branch,
        TEST_REMOTE_PATH: remotePath,
        NAS_PATH: remotePath,
      },
    });
    return { result, log: readFileSync(log, "utf8") };
  }

  test("a feature branch never pulls, pushes or contacts the NAS", () => {
    const { result, log } = runDeployment("068-postgresql-19-upgrade");
    expect(result.exitCode).not.toBe(0);
    expect(log).toBe("git branch --show-current\n");
  });

  test("a failed target preflight stops before Git push or deployment", () => {
    const { result, log } = runDeployment("master");
    expect(result.exitCode).not.toBe(0);
    expect(log).toContain("ssh\n");
    expect(log).toContain("build db\n");
    expect(log).toContain("run --rm --no-deps -T db check-ready\n");
    expect(log).not.toContain("git push");
    expect(log.match(/ssh\n/g)).toHaveLength(1);
  });
});
