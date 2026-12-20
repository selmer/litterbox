import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

export const integrationEnabled = process.env.LITTERBOX_PG19_INTEGRATION === "1";
const root = resolve(import.meta.dir, "../..");
const syntheticPassword = "fixture-only-postgres-password";
const syntheticSecret = "fixture-only-application-secret";
export const fixtureSecret = syntheticSecret;
export const photoBytes = Buffer.from("89504e470d0a1a0a666978747572652d70686f746f", "hex");
const postgresRole = "fixture_owner";
const projectLabel = "io.litterbox.project";

type CommandResult = { exitCode: number; stdout: Buffer; stderr: Buffer };
type CommandOptions = { input?: string | Buffer; allowFailure?: boolean; timeout?: number; env?: Record<string, string> };
type DockerFault = "image" | "disk" | "restore";

function safeEnvironment() {
  // Keep the Docker CLI context/configuration but discard ambient application and
  // Compose variables, which could override the synthetic env file.
  return Object.fromEntries(Object.entries(process.env).filter(([key]) =>
    !/^(COMPOSE_|POSTGRES|TUYA_|DATABASE_|LITTERBOX_|APP_TIMEZONE$|UPDATE_MODE$|WEBHOOK_SECRET$|DOCKER_HOST$|DOCKER_CONTEXT$)/.test(key),
  ));
}

function safeDetail(data: string): string {
  return data.replaceAll(syntheticPassword, "[REDACTED]").replaceAll(syntheticSecret, "[REDACTED]")
    .replace(/postgres(?:ql)?:\/\/[^\s]+/g, "[REDACTED_CONNECTION]")
    .split("\n").slice(-25).join("\n").slice(-3500);
}

function execute(args: string[], label: string, options: CommandOptions = {}): CommandResult {
  const result = Bun.spawnSync(args, {
    cwd: root,
    env: { ...safeEnvironment(), ...options.env },
    stdin: options.input === undefined ? "ignore" : Buffer.from(options.input),
    stdout: "pipe",
    stderr: "pipe",
    timeout: options.timeout ?? 300_000,
  });
  if (result.exitCode !== 0 && !options.allowFailure) {
    // The test environment contains only synthetic data. Report a bounded,
    // redacted Docker error so genuine fixture failures remain diagnosable.
    const detail = safeDetail(result.stderr.toString());
    throw new Error(`${label} failed (exit ${result.exitCode})${detail ? `: ${detail}` : ""}`);
  }
  return { exitCode: result.exitCode, stdout: result.stdout, stderr: result.stderr };
}

export function digest(data: string | Buffer): string {
  return createHash("sha256").update(data).digest("hex");
}

const seedSql = `
BEGIN;
INSERT INTO cats (id,name,active,reference_weight_kg,birth_date,photo_path,created_at)
 VALUES (1,'Fixture Cat',true,4.125,'2020-03-01','cat_photos/fixture.png','2026-03-28T23:59:59Z'),
        (200,'Fixture Cat Two',true,NULL,NULL,NULL,'2026-03-29T01:01:01Z');
INSERT INTO cat_events (id,cat_id,event_type,occurred_at,title,notes,cost_amount,cost_currency,created_at,updated_at)
 VALUES (10,1,'vet_visit','2026-03-29','Fixture checkup',NULL,1234.56,'EUR','2026-03-29T01:01:01Z','2026-03-29T01:01:01Z');
INSERT INTO cat_event_cats (id,event_id,cat_id) VALUES (10,10,1),(20,10,200);
INSERT INTO visits (id,cat_id,identified_by,started_at,ended_at,duration_seconds,duration_source,duration_is_estimated,weight_kg,weight_confidence,weight_confidence_reason,last_weight_at,created_at)
 VALUES (100,1,'auto','2026-03-28T23:59:59Z','2026-03-29T00:02:00Z',121,'status_dp',false,4.125,'normal',NULL,'2026-03-29T00:00:00Z','2026-03-28T23:59:59Z'),
        (200,NULL,NULL,'2026-03-29T01:01:01Z',NULL,NULL,'unknown',false,NULL,'suspect','manual',NULL,'2026-03-29T01:01:01Z');
INSERT INTO visit_diagnostics (id,visit_id,event_type,payload,recorded_at)
 VALUES (11,100,'fixture','{"nested":{"value":null,"flags":[true,false],"text":"ümlaut"}}','2026-03-29T01:01:01Z');
INSERT INTO cleaning_cycles (id,started_at,ended_at)
 VALUES (15,'2026-03-29T00:00:00Z',NULL);
INSERT INTO device_snapshots (id,recorded_at,raw_dps)
 VALUES (17,'2026-03-29T00:00:00Z','{"cleaning":false,"reading":4.125,"nested":{"n":null}}');
INSERT INTO settings_history (id,dp,value,changed_at)
 VALUES (18,'fixture.dp','sample','2026-03-29T01:01:01Z');
INSERT INTO app_settings (key,value,is_secret,updated_at)
 VALUES ('fixture.secret','${syntheticSecret}',true,'2026-03-29T01:01:01Z'),
        ('fixture.setting','plain',false,'2026-03-29T01:01:01Z'),
        ('fixture.null',NULL,false,'2026-03-29T01:01:01Z'),
        ('tuya.device_id','fixture-device',false,'2026-03-29T01:01:01Z'),
        ('tuya.api_region','eu',false,'2026-03-29T01:01:01Z')
 ON CONFLICT (key) DO UPDATE SET value=excluded.value,is_secret=excluded.is_secret,updated_at=excluded.updated_at;
SELECT setval('cats_id_seq', 900, true), setval('visits_id_seq', 1200, false),
       setval('cat_events_id_seq', 85, true), setval('cat_event_cats_id_seq', 95, false),
       setval('visit_diagnostics_id_seq', 80, true), setval('cleaning_cycles_id_seq', 90, false),
       setval('device_snapshots_id_seq', 100, true), setval('settings_history_id_seq', 110, false);
COMMIT;`;

const tableKeys = {
  alembic_version: "version_num",
  app_settings: "key",
  cats: "id",
  cat_events: "id",
  cat_event_cats: "id",
  visits: "id",
  visit_diagnostics: "id",
  cleaning_cycles: "id",
  device_snapshots: "id",
  settings_history: "id",
};

type MigrationReport = {
  run_id?: string;
  phase?: string;
  status?: string;
  exit_code?: number;
  [key: string]: unknown;
};

export class PostgresFixture {
  readonly project = `litterbox-pg19-test-${randomUUID().replaceAll("-", "").slice(0, 12)}`;
  readonly targetVolume = `${this.project}_postgres19_data`;
  readonly sourceVolume = `${this.project}_postgres_data`;
  readonly uploadsVolume = `${this.project}_uploads_data`;
  readonly proxyNetwork = `${this.project}_proxy`;
  readonly defaultNetwork = `${this.project}_default`;
  readonly directory: string;
  readonly backupDirectory: string;
  readonly envFile: string;
  readonly legacyFile: string;
  readonly context: string;
  readonly database: string;
  private readonly ownedContainers = new Set<string>();

  constructor(database = "fixture_database") {
    if (!integrationEnabled) throw new Error("PostgreSQL integration tests require explicit opt-in");
    const context = process.env.LITTERBOX_TEST_DOCKER_CONTEXT;
    if (!context) throw new Error("Set LITTERBOX_TEST_DOCKER_CONTEXT explicitly to an isolated local Docker context");
    this.context = context;
    this.database = database;
    const endpoint = this.docker(["context", "inspect", this.context, "--format", "{{.Endpoints.docker.Host}}"]);
    if (!endpoint.stdout.toString().trim().startsWith("unix://")) {
      throw new Error("Integration fixtures only support a local Unix socket Docker context");
    }
    this.directory = mkdtempSync(join(tmpdir(), `${this.project}-`));
    this.backupDirectory = join(this.directory, "backups");
    this.envFile = join(this.directory, "fixture.env");
    this.legacyFile = join(this.directory, "legacy-compose.json");
    mkdirSync(this.backupDirectory, { mode: 0o700 });
    const variables = {
      POSTGRES_USER: postgresRole,
      POSTGRES_PASSWORD: syntheticPassword,
      POSTGRES_DB: database,
      POSTGRES19_VOLUME: this.targetVolume,
      TUYA_DEVICE_ID: "fixture-device",
      TUYA_DEVICE_IP: "",
      TUYA_API_KEY: "",
      TUYA_API_SECRET: "",
      TUYA_API_REGION: "eu",
      APP_TIMEZONE: "Europe/Amsterdam",
      UPDATE_MODE: "webhook",
      LITTERBOX_PROXY_NETWORK: this.proxyNetwork,
      LITTERBOX_INTERNAL_NETWORK: "true",
    };
    writeFileSync(this.envFile, Object.entries(variables).map(([key, value]) => `${key}=${value}`).join("\n") + "\n", { mode: 0o600 });
    const appHealthcheck = JSON.parse(this.compose(["config", "--format", "json"]).stdout.toString()).services.app.healthcheck;
    writeFileSync(this.legacyFile, JSON.stringify({
      services: {
        db: {
          image: "postgres:16-alpine",
          environment: { POSTGRES_USER: postgresRole, POSTGRES_DB: database, POSTGRES_PASSWORD: syntheticPassword },
          volumes: ["postgres_data:/var/lib/postgresql/data"],
          healthcheck: { test: ["CMD", "pg_isready", "-h", "127.0.0.1", "-U", postgresRole, "-d", database], interval: "2s", timeout: "3s", retries: 30 },
          networks: ["default"],
        },
        app: {
          build: { context: root },
          environment: {
            DATABASE_URL: `postgresql://${postgresRole}:${syntheticPassword}@db:5432/${database}`,
            UPDATE_MODE: "webhook", TUYA_DEVICE_ID: "fixture-device", TUYA_API_REGION: "eu", APP_TIMEZONE: "Europe/Amsterdam",
          },
          depends_on: { db: { condition: "service_healthy" } },
          volumes: ["uploads_data:/app/uploads"],
          networks: ["default", "proxy"],
          healthcheck: { ...appHealthcheck, interval: "2s", timeout: "3s", retries: 30, start_period: "0s" },
        },
      },
      volumes: { postgres_data: {}, uploads_data: {} },
      networks: { default: { internal: true }, proxy: { external: true, name: this.proxyNetwork } },
    }), { mode: 0o600 });
  }

  docker(args: string[], options: CommandOptions = {}): CommandResult {
    return execute(["docker", "--context", this.context, ...args], `Docker ${args[0]}`, options);
  }

  compose(args: string[], options: CommandOptions = {}, legacy = false): CommandResult {
    return this.docker([
      "compose", "--project-name", this.project, "--project-directory", root,
      "--env-file", this.envFile, "-f", legacy ? this.legacyFile : join(root, "docker-compose.yml"), ...args,
    ], options);
  }

  activationDiagnostics(): string {
    const containers = this.compose(["ps", "-a"], { allowFailure: true });
    const logs = this.compose(["logs", "--no-color", "--tail", "20", "db", "app"], { allowFailure: true });
    return `Fixture services:\n${safeDetail(containers.stdout.toString())}\nFixture logs:\n${safeDetail(logs.stdout.toString())}`;
  }

  createProxy() {
    this.docker(["network", "create", "--internal", "--label", `${projectLabel}=${this.project}`, this.proxyNetwork]);
  }

  startSource() {
    this.createProxy();
    try {
      this.compose(["up", "--build", "--wait", "--wait-timeout", "120", "-d"], { timeout: 600_000 }, true);
    } catch (error) {
      const logs = this.compose(["logs", "--no-color", "--tail", "25", "app"], { allowFailure: true }, true);
      throw new Error(`${String(error)}\nFixture app logs:\n${safeDetail(logs.stdout.toString())}`);
    }
    this.sql(seedSql);
    this.docker(["exec", "-i", this.service("app"), "sh", "-ec", "mkdir -p /app/uploads/cat_photos; cat > /app/uploads/cat_photos/fixture.png"], { input: photoBytes });
  }

  service(service: "db" | "app"): string {
    const result = this.docker(["ps", "-aq", "--filter", `label=com.docker.compose.project=${this.project}`, "--filter", `label=com.docker.compose.service=${service}`, "--filter", "label=com.docker.compose.oneoff=False"]);
    const ids = result.stdout.toString().trim().split(/\s+/).filter(Boolean);
    if (ids.length !== 1) throw new Error(`Expected exactly one fixture ${service} service`);
    return ids[0];
  }

  sql(query: string, container = this.service("db")): string {
    return this.docker(["exec", "-i", container, "sh", "-ec",
      'export PGPASSWORD="$POSTGRES_PASSWORD"; exec psql -X -qAt -v ON_ERROR_STOP=1 -h 127.0.0.1 -U "$POSTGRES_USER" -d "$POSTGRES_DB"',
    ], { input: query }).stdout.toString().trim();
  }

  snapshot(container = this.service("db")): Record<string, string> {
    // Hash privately so failure output never contains a row, secret or password verifier.
    const fields: string[] = [];
    for (const [table, order] of Object.entries(tableKeys)) {
      fields.push(`'${table}', (SELECT coalesce(jsonb_agg(to_jsonb(t) ORDER BY ${order}), '[]'::jsonb)::text FROM ${table} t)`);
    }
    const sequences = Object.keys(tableKeys).filter((table) => tableKeys[table as keyof typeof tableKeys] === "id");
    for (const table of sequences) {
      fields.push(`'${table}_sequence', (SELECT ROW(last_value,is_called)::text FROM ${table}_id_seq)`);
    }
    fields.push("'role', (SELECT ROW(rolname,rolsuper,rolcreatedb,rolcreaterole,rolcanlogin,rolinherit)::text FROM pg_roles WHERE rolname=current_user)");
    fields.push("'database', (SELECT ROW(datname,pg_get_userbyid(datdba),datacl)::text FROM pg_database WHERE datname=current_database())");
    // Text-valued members preserve exact PostgreSQL numeric/JSON serialization
    // and avoid JS numeric precision loss while reducing Docker exec overhead.
    const rows: Record<string, string> = JSON.parse(this.sql(`SET TIME ZONE 'UTC'; SELECT jsonb_build_object(${fields.join(",")});`, container));
    return Object.fromEntries(Object.entries(rows).map(([field, value]) => [field, digest(value)]));
  }

  private faultEnvironment(fault: DockerFault): { env: Record<string, string>; marker: string } {
    const realDocker = Bun.which("docker");
    if (!realDocker) throw new Error("Docker CLI unavailable");
    const bin = join(this.directory, `fault-${fault}-bin`);
    const marker = join(this.directory, `fault-${fault}-triggered`);
    mkdirSync(bin, { mode: 0o700 });
    // Test-only wrapper intercepts one specific Docker operation. It delegates
    // everything else to the unchanged real Docker CLI with inherited streams.
    // No production migration code includes a fault switch or sees one.
    const wrapper = `#!/usr/bin/env bun
import { existsSync, writeFileSync } from 'node:fs';
const args = process.argv.slice(2);
const fault = ${JSON.stringify(fault)};
const marker = ${JSON.stringify(marker)};
const entrypoint = args.indexOf('--entrypoint');
const matches = fault === 'image'
  ? args.includes('image') && args.includes('inspect') && args.includes('postgres:19-alpine')
  : fault === 'disk'
    ? entrypoint >= 0 && args[entrypoint + 1] === 'df'
    : args.includes('pg_restore') && args.includes('--exit-on-error');
if (matches && !existsSync(marker)) {
  writeFileSync(marker, 'triggered', { flag: 'wx', mode: 0o600 });
  if (fault === 'disk') { process.stdout.write(${JSON.stringify("Filesystem 1024-blocks Used Available Capacity Mounted on\nfixture 100 99 1 99% /data\n")}); process.exit(0); }
  process.stderr.write(${JSON.stringify("Synthetic Docker fault\n")});
  process.exit(91);
}
const result = Bun.spawnSync([${JSON.stringify(realDocker)}, ...args], { stdin: 'inherit', stdout: 'inherit', stderr: 'inherit' });
process.exit(result.exitCode ?? 1);
`;
    writeFileSync(join(bin, "docker"), wrapper, { mode: 0o700 });
    return { env: { PATH: `${bin}:${process.env.PATH ?? ""}` }, marker };
  }

  migrated(command: string, mode?: "migrate" | "fresh", runId?: string, targetVolume = this.targetVolume, fault?: DockerFault): { code: number; report: MigrationReport; raw: string; faultTriggered: boolean } {
    const args = ["bun", "scripts/postgres-upgrade.ts", command,
      "--context", this.context, "--project", this.project,
      "--target-volume", targetVolume, "--backup-dir", this.backupDirectory, "--env-file", this.envFile];
    if (mode) args.push("--mode", mode);
    const sourceExists = this.docker(["volume", "inspect", this.sourceVolume], { allowFailure: true }).exitCode === 0;
    if (mode === "migrate" || (mode !== "fresh" && sourceExists)) args.push("--source-volume", this.sourceVolume);
    if (runId) args.push("--run-id", runId);
    const injection = fault ? this.faultEnvironment(fault) : undefined;
    const result = execute(args, `Migration ${command}`, { allowFailure: true, timeout: 900_000, env: injection?.env });
    const raw = result.stdout.toString();
    let report: MigrationReport;
    try { report = JSON.parse(raw); } catch { throw new Error(`Migration ${command} did not emit a JSON report (exit ${result.exitCode})`); }
    if (raw.includes(syntheticSecret) || raw.includes(syntheticPassword) || result.stderr.toString().includes(syntheticSecret) || result.stderr.toString().includes(syntheticPassword)) {
      throw new Error(`Migration ${command} exposed synthetic secret material`);
    }
    return { code: result.exitCode, report, raw, faultTriggered: injection !== undefined && existsSync(injection.marker) };
  }

  interruptActivationReceipt(runId: string) {
    // Simulate the precise crash window between marker publication and durable
    // completion of the receipt. Only modify this disposable fixture's own file.
    if (!/^[0-9a-f-]{36}$/.test(runId)) throw new Error("Invalid synthetic run identity");
    const receiptPath = join(this.backupDirectory, runId, "receipt.json");
    const receipt = JSON.parse(readFileSync(receiptPath, "utf8"));
    if (receipt.project !== this.project || receipt.run_id !== runId || receipt.target !== this.targetVolume ||
        receipt.phase !== "complete" || !receipt.activated_at || !receipt.activation_intent_at) {
      throw new Error("Expected a completed fixture receipt with recorded activation intent");
    }
    delete receipt.activated_at;
    delete receipt.completed_at;
    receipt.phase = "candidate-verified";
    writeFileSync(receiptPath, JSON.stringify(receipt, null, 2), { mode: 0o600 });
  }

  api(path: string, method = "GET", body?: unknown): { status: number; bytes: Buffer; json: () => any } {
    const client = `const chunks=[];for await(const chunk of process.stdin)chunks.push(chunk);const req=JSON.parse(Buffer.concat(chunks).toString());const options={method:req.method,headers:{'accept':'application/json','content-type':'application/json'}};if(req.body!==undefined)options.body=JSON.stringify(req.body);const r=await fetch('http://app:8000'+req.path,options);process.stdout.write(JSON.stringify({status:r.status,body:Buffer.from(await r.arrayBuffer()).toString('base64')}));`;
    const result = this.docker(["run", "--rm", "-i", "--network", this.defaultNetwork, "--label", `${projectLabel}=${this.project}`, "node:22-slim", "node", "-e", client], { input: JSON.stringify({ path, method, body }), timeout: 90_000 });
    const response = JSON.parse(result.stdout.toString());
    const bytes = Buffer.from(response.body, "base64");
    return { status: response.status, bytes, json: () => JSON.parse(bytes.toString()) };
  }

  createVolume(name = this.targetVolume) {
    if (!name.startsWith(`${this.project}_`)) throw new Error("Unexpected fixture volume name");
    this.docker(["volume", "create", "--label", `${projectLabel}=${this.project}`, name]);
  }

  runCandidate(): string {
    // The target must be stopped before temporarily starting it for a corruption probe.
    const holders = this.docker(["ps", "-q", "--filter", `volume=${this.targetVolume}`]).stdout.toString().trim();
    if (holders) throw new Error("Candidate volume is currently mounted by a running container");
    const name = `${this.project}-probe-${randomUUID().slice(0, 8)}`;
    const result = this.docker(["run", "-d", "--name", name, "--network", "none", "--label", `${projectLabel}=${this.project}`,
      "--env-file", this.envFile, "-v", `${this.targetVolume}:/var/lib/postgresql`, "postgres:19-alpine"]);
    const container = result.stdout.toString().trim();
    this.ownedContainers.add(container);
    const deadline = Date.now() + 60_000;
    while (Date.now() < deadline) {
      const ready = this.docker(["exec", container, "pg_isready", "-h", "127.0.0.1", "-U", postgresRole, "-d", this.database], { allowFailure: true });
      if (ready.exitCode === 0) return container;
      Bun.sleepSync(500);
    }
    throw new Error("Isolated candidate probe failed to start");
  }

  stopCandidate(container: string) {
    if (!this.ownedContainers.has(container)) throw new Error("Candidate is not fixture-owned");
    this.docker(["stop", container]);
    this.docker(["rm", container]);
    this.ownedContainers.delete(container);
  }

  cleanup() {
    // Exact ownership labels only, never prune, never select by partial volume name.
    const labels = [`com.docker.compose.project=${this.project}`, `${projectLabel}=${this.project}`];
    const list = (command: string[], args: string[] = []) => new Set(labels.flatMap((label) =>
      this.docker([...command, ...args, "--filter", `label=${label}`, "-q"]).stdout.toString().trim().split(/\s+/).filter(Boolean),
    ));
    const containers = list(["ps"], ["-a"]);
    if (containers.size) this.docker(["rm", "-f", "-v", ...containers]);
    const networks = list(["network", "ls"]);
    if (networks.size) this.docker(["network", "rm", ...networks]);
    const volumes = list(["volume", "ls"]);
    if (volumes.size) this.docker(["volume", "rm", ...volumes]);
    // Migration captures immutable rollback image tags as well as data. These
    // tags are private recovery resources in production; here the fixture's
    // exact run receipt establishes ownership of regenerable synthetic tags.
    for (const runId of readdirSync(this.backupDirectory)) {
      if (!/^[0-9a-f-]{36}$/.test(runId)) continue;
      const path = join(this.backupDirectory, runId, "receipt.json");
      if (!existsSync(path)) continue;
      const receipt = JSON.parse(readFileSync(path, "utf8"));
      if (receipt.project !== this.project || receipt.run_id !== runId || !receipt.source) continue;
      for (const service of ["app", "db"]) {
        const tag = `litterbox-pg16-recovery-${runId}:${service}`;
        const inspected = this.docker(["image", "inspect", "--format", "{{.Id}}", tag], { allowFailure: true });
        if (inspected.exitCode !== 0) continue;
        if (inspected.stdout.toString().trim() !== receipt.source[`${service}Image`]) throw new Error("Fixture rollback image identity differs");
        this.docker(["image", "rm", tag]);
      }
    }
    for (const service of ["app", "db"]) {
      const tag = `${this.project}-${service}`;
      const inspected = this.docker(["image", "inspect", "--format", "{{json .Config.Labels}}", tag], { allowFailure: true });
      if (inspected.exitCode !== 0) continue;
      const imageLabels = JSON.parse(inspected.stdout.toString());
      if (imageLabels?.["com.docker.compose.project"] !== this.project) throw new Error("Fixture image ownership differs");
      this.docker(["image", "rm", tag]);
    }
    if (list(["ps"], ["-a"]).size || list(["network", "ls"]).size || list(["volume", "ls"]).size) {
      throw new Error("Fixture-owned resources remain after cleanup");
    }
    rmSync(this.directory, { recursive: true, force: true });
  }
}
