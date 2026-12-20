import { spawnSync } from "node:child_process";
import { createHash, randomUUID, randomBytes } from "node:crypto";
import {
  closeSync, existsSync, lstatSync, mkdirSync, openSync, readFileSync,
  readSync, realpathSync, readdirSync, renameSync, statSync, statfsSync, unlinkSync, writeFileSync, fsyncSync, mkdtempSync, rmdirSync,
} from "node:fs";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { databaseSnapshot, inspectDatabase, quoteIdentifier, type DatabaseSnapshot } from "./postgres-upgrade-db";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const PG16 = "postgres:16-alpine";
const PG19 = "postgres:19-alpine";
const DATA16 = "/var/lib/postgresql/data";
const DATA19 = "/var/lib/postgresql";
const ACTIVATION = ".litterbox-activation";
const PROJECT_LABEL = "io.litterbox.project";
const RUN_LABEL = "io.litterbox.run";
const COMPOSE_PROJECT = "com.docker.compose.project";
const COMPOSE_SERVICE = "com.docker.compose.service";

type Command = "preflight" | "prepare" | "activate" | "status" | "rollback";
type Mode = "fresh" | "migrate";
type Phase = "preflight-passed" | "source-quiesced" | "recovery-verified" | "candidate-prepared" | "candidate-verified" | "activated" | "complete" | "failed" | "rolled-back" | "recovery-required";
type Options = {
  command: Command; context: string; project: string; target: string; backupDir: string;
  source?: string; envFile?: string; mode?: Mode; runId?: string;
};
type Credentials = { user: string; database: string; password: string };
type Environment = Record<string, string>;
type Mount = { Type: string; Name?: string; Destination: string; RW: boolean };
type Container = {
  Id: string; Name: string; Image: string;
  Config: { Image: string; Env: string[]; Labels: Record<string, string>; Cmd?: string[]; Entrypoint?: string[]; ExposedPorts?: Record<string, unknown>; User?: string; WorkingDir?: string;
    Healthcheck?: { Test: string[]; Interval?: number; Timeout?: number; Retries?: number; StartPeriod?: number } };
  State: { Running: boolean; Status: string }; Mounts: Mount[];
  HostConfig: { RestartPolicy?: { Name: string; MaximumRetryCount?: number }; PortBindings?: Record<string, Array<{ HostIp: string; HostPort: string }>>; LogConfig?: { Type: string; Config: Record<string, string> } };
  NetworkSettings: { Networks: Record<string, { Aliases?: string[] }> };
};
type Volume = { Name: string; Labels?: Record<string, string>; Driver: string; Mountpoint?: string; CreatedAt?: string };
type ComposeConfig = {
  services: Record<string, { environment?: Environment; image?: string }>;
  volumes: Record<string, { name: string; external?: boolean }>;
};
type Source = { dbId: string; appId: string; dbImage: string; appImage: string; volume: string; uploads: string; systemIdentifier: string };
type Artifact = { name: string; sha256: string; manifest: string };
type Receipt = {
  version: 1; run_id: string; project: string; engine: string; mode: Mode; target: string;
  source?: Source; uploads: string; phase: Phase; checks: string[]; started_at: string;
  updated_at: string; maintenance_started_at?: string; activation_intent_at?: string; activated_at?: string; completed_at?: string;
  source_writes_possible_at?: string;
  sourceArchive?: Artifact; uploadsArchive?: Artifact; sourceFingerprint?: string;
  targetSystemIdentifier?: string; targetVolumeCreatedAt?: string; snapshotDigest?: string;
  tableCounts?: Array<{ schema: string; name: string; count: string }>; sequenceCount?: number;
  targetArchive?: Artifact; rollbackConfigSha?: string; error?: string;
};

export class MigrationError extends Error {
  constructor(message: string, readonly exitCode = 2) { super(message); }
}
function requireCondition(condition: unknown, message: string, exitCode = 2): asserts condition {
  if (!condition) throw new MigrationError(message, exitCode);
}

export function parseOptions(args: string[]): Options {
  const [command, ...rest] = args;
  requireCondition(["preflight", "prepare", "activate", "status", "rollback"].includes(command), "Specify preflight, prepare, activate, status or rollback.");
  const flags: Record<string, string> = {};
  const allowed = new Set(["context", "project", "target-volume", "source-volume", "backup-dir", "env-file", "mode", "run-id"]);
  for (let index = 0; index < rest.length; index += 2) {
    const key = rest[index]?.slice(2);
    const value = rest[index + 1];
    requireCondition(rest[index]?.startsWith("--") && allowed.has(key) && value && !value.startsWith("--") && !(key in flags), "Invalid or repeated command argument.");
    flags[key] = value;
  }
  for (const key of ["context", "project", "target-volume", "backup-dir"]) requireCondition(flags[key], `Missing --${key}.`);
  for (const key of ["context", "target-volume", "source-volume"]) {
    if (flags[key]) requireCondition(/^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(flags[key]), `Invalid --${key}.`);
  }
  requireCondition(/^[a-z0-9][a-z0-9_-]*$/.test(flags.project), "Invalid Compose project name.");
  requireCondition(!flags["source-volume"] || flags["source-volume"] !== flags["target-volume"], "Source and target must be different volumes.");
  if (flags.mode) requireCondition(flags.mode === "fresh" || flags.mode === "migrate", "Mode must be fresh or migrate.");
  if (["preflight", "prepare"].includes(command)) requireCondition(flags.mode, "Specify --mode fresh or migrate.");
  if (flags.mode === "migrate" || command === "rollback") requireCondition(flags["source-volume"], "Migration requires the actual --source-volume.");
  if (flags.mode === "fresh") requireCondition(!flags["source-volume"], "Fresh mode cannot select a migration source.");
  if (flags["run-id"]) requireCondition(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(flags["run-id"]), "Invalid run ID.");
  if (["activate", "rollback"].includes(command)) requireCondition(flags["run-id"], "Explicit --run-id is required.");
  if (command === "preflight") requireCondition(!flags["run-id"], "Preflight does not select a previous run.");
  return { command: command as Command, context: flags.context, project: flags.project,
    target: flags["target-volume"], source: flags["source-volume"], backupDir: resolve(flags["backup-dir"]),
    envFile: flags["env-file"] ? resolve(flags["env-file"]) : undefined, mode: flags.mode as Mode | undefined, runId: flags["run-id"] };
}

export function canRollback(phase: Phase, markerPresent: boolean, activationRecorded: boolean): boolean {
  return !markerPresent && !activationRecorded && !["activated", "complete", "recovery-required"].includes(phase);
}

function hash(value: string): string { return createHash("sha256").update(value).digest("hex"); }
function fileDigest(path: string): string {
  const info = lstatSync(path);
  requireCondition(info.isFile() && !info.isSymbolicLink() && (info.mode & 0o077) === 0, "Recovery artifact must be a protected regular file.", 3);
  const fd = openSync(path, "r");
  const digest = createHash("sha256");
  try {
    const buffer = Buffer.alloc(1024 * 1024);
    let length: number;
    while ((length = readSync(fd, buffer, 0, buffer.length, null)) > 0) digest.update(buffer.subarray(0, length));
    return digest.digest("hex");
  } finally { closeSync(fd); }
}
function privateDirectory(path: string): string {
  requireCondition(existsSync(path) && !lstatSync(path).isSymbolicLink(), "Create a private backup directory before running migration.");
  const actual = realpathSync(path);
  const info = statSync(actual);
  requireCondition(info.isDirectory() && (info.mode & 0o077) === 0 && (process.getuid === undefined || info.uid === process.getuid()), "Backup directory must be owned by the operator and mode 0700.");
  const rel = relative(ROOT, actual);
  requireCondition(rel.startsWith("../") || isAbsolute(rel), "Backup directory must be outside the repository.");
  return actual;
}
function writePrivate(path: string, data: string): void {
  const temp = `${path}.${randomUUID()}.tmp`;
  const fd = openSync(temp, "wx", 0o600);
  try { writeFileSync(fd, data); fsyncSync(fd); } finally { closeSync(fd); }
  renameSync(temp, path);
  const dir = openSync(dirname(path), "r");
  try { fsyncSync(dir); } finally { closeSync(dir); }
}
function readPrivate<T>(path: string): T {
  const info = lstatSync(path);
  requireCondition(info.isFile() && !info.isSymbolicLink() && (info.mode & 0o077) === 0 && (process.getuid === undefined || info.uid === process.getuid()), "Unsafe or unreadable migration receipt.");
  try { return JSON.parse(readFileSync(path, "utf8")); } catch { throw new MigrationError("Invalid migration receipt."); }
}

export function dockerPrivateEnvFileArgs(args: string[], env: Environment, file: string, defaultComposeEnvFile: string): string[] {
  if (args[0] === "compose") {
    const result = [...args];
    const existing = result.lastIndexOf("--env-file");
    if (existing >= 0) result.splice(existing + 2, 0, "--env-file", file);
    else result.splice(1, 0, "--env-file", defaultComposeEnvFile, "--env-file", file);
    return result;
  }
  requireCondition(args[0] === "run" || args[0] === "exec", "Private Docker environment files are supported only for Compose, run and exec.");
  const result = [args[0], "--env-file", file];
  for (let index = 1; index < args.length; index++) {
    if (args[index] === "--env" && Object.hasOwn(env, args[index + 1])) { index++; continue; }
    result.push(args[index]);
  }
  return result;
}

export function dockerPrivateEnvBody(env: Environment): string {
  return Object.entries(env).map(([name, value]) => {
    requireCondition(/^[A-Za-z_][A-Za-z0-9_]*$/.test(name) && !/[\r\n\0]/.test(value), "Docker environment values must be representable in a private env file.");
    return `${name}=${value}\n`;
  }).join("");
}

class Docker {
  constructor(readonly options: Options) {}
  private invoke(args: string[], label: string, options: { env?: Environment; input?: string | number; output?: number; allowFailure?: boolean } = {}) {
    if (args[0] === "run" && !args.includes(`${PROJECT_LABEL}=${this.options.project}`)) args = ["run", "--label", `${PROJECT_LABEL}=${this.options.project}`, ...args.slice(1)];
    const useSudo = process.env.LITTERBOX_DOCKER_SUDO === "1";
    let scratch: string | undefined;
    let envFile: string | undefined;
    try {
      // Some NAS sudo policies permit Docker but explicitly reject inherited credentials.
      // Docker's own private env-file contract avoids exporting secrets via sudo or arguments.
      if (useSudo && options.env && Object.keys(options.env).length) {
        scratch = mkdtempSync(join(tmpdir(), "litterbox-docker-env-"));
        envFile = join(scratch, "environment");
        writeFileSync(envFile, dockerPrivateEnvBody(options.env), { mode: 0o600, flag: "wx" });
        args = dockerPrivateEnvFileArgs(args, options.env, envFile, join(ROOT, ".env"));
      }
      const dockerArgs = ["--context", this.options.context, ...args];
      const result = spawnSync(useSudo ? "sudo" : "docker", useSudo ? ["-n", "/usr/bin/docker", ...dockerArgs] : dockerArgs, {
        cwd: ROOT, env: useSudo ? process.env : { ...process.env, ...options.env }, encoding: "utf8", maxBuffer: 128 * 1024 * 1024,
        stdio: [typeof options.input === "number" ? options.input : "pipe", options.output ?? "pipe", "pipe"],
        input: typeof options.input === "string" ? options.input : undefined,
      });
      if (!options.allowFailure) requireCondition(result.status === 0, `${label} failed; inspect the identified stage and retry safely.`, 3);
      return { ok: result.status === 0, stdout: result.stdout ?? "" };
    } finally {
      if (envFile && existsSync(envFile)) unlinkSync(envFile);
      if (scratch) rmdirSync(scratch);
    }
  }
  run(args: string[], label: string, env?: Environment): string { return this.invoke(args, label, { env }).stdout.trim(); }
  try(args: string[], label: string, env?: Environment): string | undefined {
    const result = this.invoke(args, label, { env, allowFailure: true });
    return result.ok ? result.stdout.trim() : undefined;
  }
  raw(args: string[], label: string, env?: Environment): string { return this.invoke(args, label, { env }).stdout; }
  exportFile(args: string[], label: string, path: string, env?: Environment): void {
    const fd = openSync(path, "wx", 0o600);
    try { this.invoke(args, label, { output: fd, env }); } finally { closeSync(fd); }
  }
  importFile(args: string[], label: string, path: string, env?: Environment): void {
    const fd = openSync(path, "r");
    try { this.invoke(args, label, { input: fd, env }); } finally { closeSync(fd); }
  }
  input(args: string[], label: string, input: string, env?: Environment): string {
    return this.invoke(args, label, { input, env }).stdout.trim();
  }
  compose(args: string[], label: string): string {
    return this.run(["compose", "--project-directory", ROOT, "--project-name", this.options.project, "-f", join(ROOT, "docker-compose.yml"),
      ...(this.options.envFile ? ["--env-file", this.options.envFile] : []), ...args], label, { POSTGRES19_VOLUME: this.options.target });
  }
  engine(): string { return this.run(["info", "--format", "{{.ID}}"], "Docker engine identity"); }
  config(): ComposeConfig { return JSON.parse(this.compose(["config", "--format", "json"], "Compose configuration")); }
  container(id: string): Container | undefined {
    const output = this.try(["container", "inspect", id], "Container inspection");
    return output ? JSON.parse(output)[0] : undefined;
  }
  volume(name: string): Volume | undefined {
    const output = this.try(["volume", "inspect", name], "Volume inspection");
    return output ? JSON.parse(output)[0] : undefined;
  }
  service(service: string): Container | undefined {
    const ids = this.run(["ps", "-a", "-q", "--filter", `label=${COMPOSE_PROJECT}=${this.options.project}`, "--filter", `label=${COMPOSE_SERVICE}=${service}`], "Compose service identity").split(/\s+/).filter(Boolean);
    const containers = ids.map(id => this.container(id)).filter((item): item is Container => Boolean(item) && item.Config.Labels["com.docker.compose.oneoff"]?.toLowerCase() !== "true");
    requireCondition(containers.length <= 1, `Ambiguous ${service} service identity.`);
    return containers[0];
  }
  attached(volume: string): Container[] {
    const ids = this.run(["ps", "-q", "--filter", `volume=${volume}`], "Volume attachment inspection").split(/\s+/).filter(Boolean);
    return ids.map(id => this.container(id)).filter((item): item is Container => Boolean(item));
  }
  labels(runId: string): string[] { return ["--label", `${PROJECT_LABEL}=${this.options.project}`, "--label", `${RUN_LABEL}=${runId}`]; }
  createVolume(name: string, runId: string): void {
    requireCondition(!this.volume(name), "Target or staging volume already exists; choose an unused identity.");
    this.run(["volume", "create", ...this.labels(runId), name], "Volume creation");
    this.assertOwnedVolume(name, runId);
  }
  assertOwnedVolume(name: string, runId: string): Volume {
    const volume = this.volume(name);
    requireCondition(volume?.Labels?.[PROJECT_LABEL] === this.options.project && volume.Labels[RUN_LABEL] === runId, "Volume is not owned by this migration run.");
    return volume;
  }
  assertStopped(volume: string): void {
    requireCondition(this.volume(volume), "Expected volume is missing.");
    requireCondition(this.attached(volume).length === 0, "A running container still has the volume mounted; stop and reconcile before continuing.");
  }
  mount(volume: string, path: string, readOnly = false): string[] {
    requireCondition(this.volume(volume), "Expected volume is missing.");
    return ["--mount", `type=volume,source=${volume},target=${path}${readOnly ? ",readonly" : ""}`];
  }
  envArgs(env: Environment): string[] { return Object.keys(env).flatMap(key => ["--env", key]); }
  image(image: string): string { return this.run(["image", "inspect", "--format", "{{.Id}}", image], "Required image inspection"); }
  lock(keys: string[], runId: string): () => void {
    const locks: string[] = [];
    try {
      for (const key of [...new Set(keys)].sort()) {
        const name = `litterbox-pg-migration-lock-${hash(key).slice(0, 24)}`;
        const id = this.try(["create", "--name", name, ...this.labels(runId), "--network", "none", "--tmpfs", DATA19, "--entrypoint", "/bin/true", PG19], "Migration lock");
        requireCondition(id, "Another migration command holds a matching project or volume lock; reconcile its run before continuing.", 4);
        locks.push(id);
      }
    } catch (error) { for (const id of locks) this.try(["rm", "-v", id], "Release lock"); throw error; }
    return () => { for (const id of locks.reverse()) this.run(["rm", "-v", id], "Release migration lock"); };
  }
  marker(volume: string): string | undefined {
    const result = this.raw(["run", "--rm", "--network", "none", ...this.mount(volume, DATA19, true), "--entrypoint", "/bin/sh", PG19,
      "-ec", `marker=${DATA19}/${ACTIVATION}; if [ -e "$marker" ] || [ -L "$marker" ]; then printf 'present\\n'; if [ ! -L "$marker" ] && [ -f "$marker" ] && [ "$(wc -c < "$marker")" -le 4096 ]; then cat "$marker"; fi; fi`], "Activation marker inspection");
    return result.startsWith("present\n") ? result.slice(8) : undefined;
  }
  projectVolumes(): string[] {
    return this.run(["volume", "ls", "-q", "--filter", `label=${PROJECT_LABEL}=${this.options.project}`], "Project migration volume inventory").split(/\s+/).filter(Boolean);
  }
  clusterIdentifier(volume: string): string {
    const data = this.run(["run", "--rm", "--network", "none", ...this.mount(volume, DATA19, true), "--entrypoint", "pg_controldata", PG19, `${DATA19}/19/docker`], "Target cluster metadata");
    const identifier = data.match(/^Database system identifier:\s*(\d+)$/m)?.[1];
    requireCondition(identifier, "Target system identifier cannot be verified."); return identifier;
  }
  sourceClusterIdentifier(volume: string, image: string): string {
    const data = this.run(["run", "--rm", "--network", "none", ...this.mount(volume, DATA16, true), "--entrypoint", "pg_controldata", image, DATA16], "Source cluster metadata");
    const identifier = data.match(/^Database system identifier:\s*(\d+)$/m)?.[1];
    requireCondition(identifier, "Original source cluster identity cannot be verified."); return identifier;
  }
  assertCleanShutdown(volume: string, image: string, dataPath: string): void {
    const data = this.run(["run", "--rm", "--network", "none", ...this.mount(volume, dataPath, true), "--entrypoint", "pg_controldata", image,
      dataPath === DATA19 ? `${DATA19}/19/docker` : DATA16], "Stopped cluster control metadata");
    requireCondition(/^Database cluster state:\s*shut down$/m.test(data), "PostgreSQL did not stop cleanly; recover it before taking a cold backup.", 3);
  }
}

function fromContainer(container: Container): Environment {
  return Object.fromEntries(container.Config.Env.map(item => { const index = item.indexOf("="); return [item.slice(0, index), item.slice(index + 1)]; }));
}
function credentials(config: ComposeConfig): Credentials {
  const env = config.services.db?.environment ?? {};
  const user = env.POSTGRES_USER; const database = env.POSTGRES_DB; const password = env.POSTGRES_PASSWORD;
  requireCondition(user && database && password && !/[\r\n]/.test(user + database), "Existing Compose database credentials must be provided and names must be supported.");
  requireDatabaseURL(config.services.app.environment?.DATABASE_URL, { user, database, password });
  return { user, database, password };
}
function requireDatabaseURL(value: string | undefined, auth: Credentials): void {
  try {
    const url = new URL(value ?? "");
    requireCondition(["postgresql:", "postgres:"].includes(url.protocol) && decodeURIComponent(url.username) === auth.user && decodeURIComponent(url.password) === auth.password && decodeURIComponent(url.pathname.slice(1)) === auth.database && url.hostname === "db" && (!url.port || url.port === "5432"), "Application database URL differs from the selected database service.");
  } catch { throw new MigrationError("Application database configuration is invalid or does not match the selected database service."); }
}
export function assertSourceApplicationConfig(source: Environment, target: Environment, auth: Credentials): void {
  requireDatabaseURL(source.DATABASE_URL, auth);
  const runtimeDefaults: Environment = { UPDATE_MODE: "polling", APP_TIMEZONE: "Europe/Amsterdam", SNAPSHOT_INTERVAL_SECONDS: "300",
    TUYA_DEVICE_ID: "", TUYA_DEVICE_IP: "", TUYA_API_KEY: "", TUYA_API_SECRET: "", TUYA_API_REGION: "" };
  for (const [name, fallback] of Object.entries(runtimeDefaults)) {
    requireCondition((source[name] || fallback) === (target[name] || fallback), `Existing application setting ${name} differs from the intended deployment; align it before migration.`);
  }
}
function volumeAt(container: Container, path: string): string {
  const mount = container.Mounts.find(item => item.Destination === path);
  requireCondition(mount?.Type === "volume" && mount.Name, `Expected named volume at ${path}.`);
  return mount.Name;
}
function pgArgs(auth: Credentials, database: string): string[] {
  return ["psql", "-X", "-A", "-t", "-q", "-w", "-v", "ON_ERROR_STOP=1", "-h", "127.0.0.1", "-U", auth.user, "-d", database];
}
function pgEnv(auth: Credentials): Environment {
  return { PGPASSWORD: auth.password, PGOPTIONS: "-c timezone=UTC -c datestyle=ISO,YMD -c extra_float_digits=3 -c intervalstyle=postgres" };
}
function dbQuery(docker: Docker, container: string, auth: Credentials, sql: string, database = auth.database): string {
  return docker.raw(["exec", ...docker.envArgs(pgEnv(auth)), container, ...pgArgs(auth, database), "-c", sql], "Authenticated SQL", pgEnv(auth));
}
function dbSnapshot(docker: Docker, container: string, auth: Credentials, directory: string, bootstrapRole?: string): DatabaseSnapshot {
  return databaseSnapshot((sql, database) => dbQuery(docker, container, auth, sql, database), (sql, database = auth.database) => {
    const temp = join(directory, `.comparison-${randomUUID()}`);
    try {
      docker.exportFile(["exec", ...docker.envArgs(pgEnv(auth)), container, ...pgArgs(auth, database), "-c", sql], "Private database comparison", temp, pgEnv(auth));
      return fileDigest(temp);
    } finally { if (existsSync(temp)) unlinkSync(temp); }
  }, auth.database, bootstrapRole);
}
const sleep = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
function waitDatabase(docker: Docker, container: string, auth: Credentials, major: number): void {
  for (let attempt = 0; attempt < 120; attempt++) {
    const result = docker.try(["exec", ...docker.envArgs(pgEnv(auth)), container, ...pgArgs(auth, auth.database), "-c", "SELECT current_setting('server_version_num')::int / 10000"], "Authenticated database readiness", pgEnv(auth));
    if (result === String(major)) return;
    sleep(500);
  }
  throw new MigrationError("Expected PostgreSQL server did not become ready with the configured credentials.", 3);
}
function checkHeads(actual: string[]): void {
  const revisions = new Set<string>(); const parents = new Set<string>();
  for (const name of readdirSync(join(ROOT, "alembic", "versions")).filter(name => name.endsWith(".py"))) {
    const file = readFileSync(join(ROOT, "alembic", "versions", name), "utf8");
    const revision = file.match(/^revision(?:\s*:[^=\n]+)?\s*=\s*["']([^"']+)["']/m)?.[1];
    const parent = file.match(/^down_revision(?:\s*:[^=\n]+)?\s*=\s*(.+)$/m)?.[1];
    requireCondition(revision && parent, "Cannot resolve repository Alembic history safely.");
    revisions.add(revision);
    for (const match of parent.matchAll(/["']([^"']+)["']/g)) parents.add(match[1]);
  }
  const expected = [...revisions].filter(id => !parents.has(id)).sort();
  requireCondition(expected.length > 0 && JSON.stringify(expected) === JSON.stringify([...actual].sort()), "Source schema is not at the current repository head; apply the normal application migration separately before restarting preflight.");
}

const MANIFEST_SCRIPT = `cd /data
test -z "$(find . ! -type f ! -type d -print -quit)" || exit 1
find . -type f -print0 | sort -z | xargs -0 -r sha256sum
find . -print0 | sort -z | xargs -0 -r stat -c '%a:%u:%g:%n'`;
function volumeManifest(docker: Docker, volume: string): string {
  return hash(docker.raw(["run", "--rm", "--network", "none", ...docker.mount(volume, "/data", true), "--entrypoint", "/bin/sh", PG19, "-ec", MANIFEST_SCRIPT], "Volume manifest"));
}
function archiveVolume(docker: Docker, volume: string, directory: string, filename: string): Artifact {
  docker.assertStopped(volume);
  const manifest = volumeManifest(docker, volume);
  const path = join(directory, filename);
  docker.exportFile(["run", "--rm", "--network", "none", ...docker.mount(volume, "/data", true), "--entrypoint", "tar", PG19, "-C", "/data", "-cf", "-", "."], "Cold volume archive", path);
  requireCondition(volumeManifest(docker, volume) === manifest, "Source volume changed during archive capture.", 3);
  return { name: filename, sha256: fileDigest(path), manifest };
}
function restoreVolume(docker: Docker, artifact: Artifact, directory: string, target: string, runId: string): void {
  requireCondition(/^[A-Za-z0-9._-]+$/.test(artifact.name), "Invalid archive identity.");
  const file = join(directory, artifact.name);
  requireCondition(fileDigest(file) === artifact.sha256, "Recovery archive checksum mismatch.", 3);
  docker.createVolume(target, runId);
  docker.importFile(["run", "--rm", "-i", "--network", "none", ...docker.mount(target, "/data"), "--entrypoint", "tar", PG19, "-C", "/data", "-xpf", "-"], "Cold volume restoration", file);
  requireCondition(volumeManifest(docker, target) === artifact.manifest, "Restored volume contents differ from the cold source.", 3);
}
function volumeSpace(docker: Docker, name: string): { used: number; free: number } {
  const used = docker.run(["run", "--rm", "--network", "none", ...docker.mount(name, "/data", true), "--entrypoint", "du", PG19, "-sk", "/data"], "Source storage measurement");
  const free = docker.run(["run", "--rm", "--network", "none", ...docker.mount(name, "/data", true), "--entrypoint", "df", PG19, "-Pk", "/data"], "Docker storage capacity");
  const usedBytes = Number(used.split(/\s+/)[0]) * 1024;
  const freeBytes = Number(free.split("\n").at(-1)?.trim().split(/\s+/)[3]) * 1024;
  requireCondition(Number.isFinite(usedBytes) && Number.isFinite(freeBytes), "Cannot determine storage capacity.");
  return { used: usedBytes, free: freeBytes };
}
function checkCapacity(docker: Docker, source: string, uploads: string, root: string): void {
  const db = volumeSpace(docker, source); const photos = volumeSpace(docker, uploads);
  const local = statfsSync(root); const localFree = local.bavail * local.bsize;
  const required = (db.used + photos.used) * 5 + 256 * 1024 * 1024;
  requireCondition(localFree >= required && db.free >= required && photos.free >= required, "Insufficient free space for independent recovery, target and verification clones.");
}

function markerText(receipt: Receipt, activatedAt: string): string {
  return ["version=1", `project=${receipt.project}`, `volume=${receipt.target}`, `system_identifier=${receipt.targetSystemIdentifier}`,
    `run_id=${receipt.run_id}`, `activated_at=${activatedAt}`, "major=19"].join("\n") + "\n";
}
export function parseActivationMarker(raw: string, expected: { project: string; target: string; runId: string; systemIdentifier: string }): boolean {
  const lines = (raw.endsWith("\n") ? raw.slice(0, -1) : raw).split("\n");
  if (lines.length !== 7) return false;
  const entries = lines.map(line => line.split("="));
  if (entries.some(pair => pair.length !== 2) || new Set(entries.map(pair => pair[0])).size !== 7) return false;
  const values = Object.fromEntries(entries);
  return values.version === "1" && values.major === "19" && values.project === expected.project && values.volume === expected.target &&
    values.run_id === expected.runId && values.system_identifier === expected.systemIdentifier && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/.test(values.activated_at ?? "");
}

class Migration {
  readonly docker: Docker; readonly backupRoot: string; readonly engine: string;
  readonly config: ComposeConfig; readonly auth: Credentials; readonly uploads: string;
  receipt?: Receipt;
  private markerObserved = false;
  private observedStatus?: Record<string, unknown>;
  private receiptChanged = false;
  constructor(readonly options: Options) {
    this.backupRoot = privateDirectory(options.backupDir);
    this.docker = new Docker(options);
    this.engine = this.docker.engine();
    requireCondition(this.engine, "Docker engine identity is unavailable.");
    this.config = this.docker.config(); this.auth = credentials(this.config);
    this.uploads = this.config.volumes.uploads_data?.name;
    requireCondition(this.uploads && this.config.volumes.postgres19_data?.external === true && this.config.volumes.postgres19_data.name === options.target,
      "Compose configuration does not select the expected external PostgreSQL 19 volume and uploads.");
    requireCondition(this.uploads !== options.target && this.uploads !== options.source, "Database and upload identities must differ.");
  }
  directory(): string { requireCondition(this.receipt, "Migration receipt is missing."); return join(this.backupRoot, this.receipt.run_id); }
  persist(phase?: Phase): void {
    const receipt = this.receipt!;
    if (phase) receipt.phase = phase;
    receipt.updated_at = new Date().toISOString();
    writePrivate(join(this.directory(), "receipt.json"), JSON.stringify(receipt, null, 2)); this.receiptChanged = true;
  }
  check(name: string): void { if (!this.receipt!.checks.includes(name)) this.receipt!.checks.push(name); this.persist(); }
  load(): Receipt | undefined {
    if (this.receipt) return this.receipt;
    const candidates = this.options.runId ? [this.options.runId] : readdirSync(this.backupRoot).filter(name => /^[0-9a-f-]{36}$/.test(name));
    const receipts = candidates.flatMap(id => {
      const path = join(this.backupRoot, id, "receipt.json");
      if (!existsSync(path)) return [];
      const directory = lstatSync(dirname(path));
      requireCondition(directory.isDirectory() && !directory.isSymbolicLink() && (directory.mode & 0o077) === 0, "Unsafe migration run directory.");
      const receipt = readPrivate<Receipt>(path);
      requireCondition(receipt.run_id === id, "Migration receipt directory identity mismatch.");
      return receipt.project === this.options.project && receipt.engine === this.engine ? [receipt] : [];
    });
    const matching = this.options.runId ? receipts : receipts.filter(item => item.target === this.options.target && item.phase !== "rolled-back");
    requireCondition(matching.length <= 1, "Multiple matching runs; select an explicit run ID.");
    if (this.options.runId) requireCondition(matching.length === 1, "Run not found in the selected private backup directory.");
    const receipt = matching[0];
    if (!receipt) return undefined;
    requireCondition(receipt.version === 1 && receipt.project === this.options.project && receipt.engine === this.engine && receipt.uploads === this.uploads &&
      receipt.run_id === (this.options.runId ?? receipt.run_id) && /^[0-9a-f-]{36}$/.test(receipt.run_id) && Array.isArray(receipt.checks) &&
      ["preflight-passed", "source-quiesced", "recovery-verified", "candidate-prepared", "candidate-verified", "activated", "complete", "failed", "rolled-back", "recovery-required"].includes(receipt.phase), "Migration receipt identity or phase is invalid.");
    requireCondition(/^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(receipt.target) && ["fresh", "migrate"].includes(receipt.mode) && (receipt.mode === "migrate") === Boolean(receipt.source), "Migration receipt resource identity is invalid.");
    for (const [artifact, name] of [[receipt.sourceArchive, "postgres16.tar"], [receipt.uploadsArchive, "uploads.tar"], [receipt.targetArchive, "postgres19-candidate.tar"]] as const) {
      if (artifact) requireCondition(artifact.name === name && /^[0-9a-f]{64}$/.test(artifact.sha256) && /^[0-9a-f]{64}$/.test(artifact.manifest), "Migration receipt artifact identity is invalid.");
    }
    if (receipt.targetSystemIdentifier) requireCondition(/^\d+$/.test(receipt.targetSystemIdentifier), "Invalid target cluster identity in receipt.");
    requireCondition(receipt.source?.volume === this.options.source && (!this.options.mode || this.options.mode === receipt.mode), "Run source or mode does not match the command scope.");
    this.receipt = receipt;
    return receipt;
  }
  source(): { source: Source; db: Container; app: Container } {
    const db = this.docker.service("db"); const app = this.docker.service("app");
    requireCondition(db?.State.Running && app?.State.Running, "Migration source app and database must be running for preflight; reconcile a previous run before retrying.");
    const sourceVolume = volumeAt(db, DATA16); const uploads = volumeAt(app, "/app/uploads");
    requireCondition(sourceVolume === this.options.source && uploads === this.uploads, "Observed source or upload mount differs from the selected Compose configuration.");
    requireCondition(db.Mounts.length === 1 && app.Mounts.length === 1, "Additional source runtime mounts require separate recovery configuration review.");
    assertSourceApplicationConfig(fromContainer(app), this.config.services.app.environment ?? {}, this.auth);
    requireCondition(Object.entries(db.NetworkSettings.Networks).some(([network, settings]) => network in app.NetworkSettings.Networks && settings.Aliases?.includes("db")), "Original application and database do not share the expected DB service network identity.");
    requireCondition(this.docker.volume(sourceVolume)?.Driver === "local" && this.docker.volume(uploads)?.Driver === "local", "Only identified local Docker volumes are supported by this migration path.");
    this.docker.run(["run", "--rm", "--network", "none", ...this.docker.mount(uploads, "/data", true), "--entrypoint", "/bin/sh", PG19,
      "-ec", "for path in /data/.litterbox-restore-*; do if [ -e \"$path\" ] || [ -L \"$path\" ]; then exit 1; fi; done"], "Check for retained upload restore recovery workspace");
    const env = fromContainer(db);
    requireCondition(env.POSTGRES_USER === this.auth.user && env.POSTGRES_DB === this.auth.database, "Source database role or name differs from the configured destination.");
    const inspection = inspectDatabase((sql, database) => dbQuery(this.docker, db.Id, this.auth, sql, database), this.auth.database);
    requireCondition(inspection.major === 16, "Only PostgreSQL 16 is supported as a source.");
    requireCondition(dbQuery(this.docker, db.Id, this.auth, "SHOW data_directory").trim() === DATA16, "Running PG16 data directory is not the selected legacy volume mount.");
    requireCondition(dbQuery(this.docker, db.Id, this.auth, "SELECT NOT pg_is_in_recovery() AND NOT EXISTS (SELECT FROM pg_replication_slots)").trim() === "t", "Source replication topology requires a separate migration review.");
    requireCondition(inspection.unsupported.length === 0, `Unsupported source catalog features: ${inspection.unsupported.join(", ")}; review migration compatibility before continuing.`);
    requireCondition(inspection.tablespaces.length === 0 && inspection.databases.every(name => name === "postgres" || name === this.auth.database), "Source has custom tablespaces or additional databases; review migration compatibility before continuing.");
    requireCondition(inspection.extensions.every(name => name === "plpgsql"), "Source extensions require separate compatibility review.");
    requireCondition(dbQuery(this.docker, db.Id, this.auth, "SELECT rolsuper FROM pg_roles WHERE rolname=current_user").trim() === "t", "Source credentials must allow complete global role and schema recovery.");
    requireCondition(dbQuery(this.docker, db.Id, this.auth, "SELECT coalesce(rolpassword LIKE 'SCRAM-SHA-256$%', false) FROM pg_authid WHERE rolname=current_user").trim() === "t",
      "Source login does not have a SCRAM password verifier compatible with the target authentication policy; review authentication separately before migration.");
    if (this.auth.database !== "postgres") {
      const extra = dbQuery(this.docker, db.Id, this.auth, "SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname NOT IN ('pg_catalog','information_schema') AND n.nspname NOT LIKE 'pg_%' AND c.relkind IN ('r','p','v','m','S','f')", "postgres").trim();
      const maintenance = inspectDatabase((sql, database) => dbQuery(this.docker, db.Id, this.auth, sql, database), "postgres");
      const defaultAccess = dbQuery(this.docker, db.Id, this.auth, "SELECT datacl IS NULL AND NOT EXISTS (SELECT FROM pg_db_role_setting WHERE setdatabase=d.oid) FROM pg_database d WHERE datname='postgres'", "postgres").trim();
      requireCondition(extra === "0" && maintenance.unsupported.length === 0 && maintenance.extensions.every(name => name === "plpgsql") && defaultAccess === "t", "The maintenance database contains customized objects or access settings; migration requires review.");
    }
    checkHeads(inspection.heads);
    this.observedStatus = { source_major: inspection.major, source_system_identifier: inspection.systemIdentifier, schema_heads: inspection.heads, uploads_volume: uploads };
    return { source: { dbId: db.Id, appId: app.Id, dbImage: db.Image, appImage: app.Image, volume: sourceVolume, uploads, systemIdentifier: inspection.systemIdentifier }, db, app };
  }
  preflight(mode: Mode): { source?: Source; db?: Container; app?: Container } {
    this.docker.image(PG19);
    const toolVersion = this.docker.run(["run", "--rm", "--network", "none", "--entrypoint", "postgres", PG19, "--version"], "Target image version inspection");
    requireCondition(/^postgres \(PostgreSQL\) 19\.\d+(?:\.\d+)?(?:\s|$)/.test(toolVersion), "Target image must contain a stable PostgreSQL 19 release.");
    this.assertNoOtherActivation();
    const target = this.docker.volume(this.options.target);
    requireCondition(!target, "Selected PG19 target already exists; choose an unused target or identify an existing migration run.");
    if (mode === "fresh") {
      const volumes = this.docker.run(["volume", "ls", "-q", "--filter", `label=${COMPOSE_PROJECT}=${this.options.project}`], "Prior deployment volume inspection");
      requireCondition(!this.docker.service("db") && !this.docker.service("app") && !this.docker.volume(this.uploads) && !this.docker.volume(`${this.options.project}_postgres_data`) && !volumes && this.docker.projectVolumes().length === 0 && !this.load(), "Existing deployment evidence prevents fresh initialization.");
      const local = statfsSync(this.backupRoot);
      requireCondition(local.bavail * local.bsize >= 256 * 1024 * 1024, "Insufficient private backup storage for fresh initialization.");
      return {};
    }
    const info = this.source();
    checkCapacity(this.docker, info.source.volume, info.source.uploads, this.backupRoot);
    return info;
  }
  checkSourceStopped(): void {
    const source = this.receipt!.source;
    if (!source) return;
    requireCondition(!this.receipt!.source_writes_possible_at, "Original runtime may have accepted writes after rollback; create a fresh baseline with a new run.", 4);
    this.docker.assertStopped(source.volume); this.docker.assertStopped(source.uploads);
    requireCondition(!this.docker.container(source.appId)?.State.Running && !this.docker.container(source.dbId)?.State.Running, "Original application or database has resumed; capture a new baseline.");
    if (this.receipt!.sourceFingerprint) requireCondition(volumeManifest(this.docker, source.volume) === this.receipt!.sourceFingerprint, "Original source changed since its recovery point; roll back and capture a fresh baseline.", 3);
    if (this.receipt!.uploadsArchive) requireCondition(volumeManifest(this.docker, source.uploads) === this.receipt!.uploadsArchive.manifest, "Original uploads changed since backup; capture a fresh baseline.", 3);
  }
  stagingName(kind: string): string { return `${this.options.project}-pg19-${this.receipt!.run_id.slice(0, 8)}-${kind}`; }
  network(): string {
    const name = this.stagingName("staging");
    const existing = this.docker.try(["network", "inspect", "--format", "{{json .Labels}}", name], "Staging network inspection");
    if (existing) { const labels = JSON.parse(existing); requireCondition(labels[PROJECT_LABEL] === this.options.project && labels[RUN_LABEL] === this.receipt!.run_id, "Staging network belongs to another run."); }
    else this.docker.run(["network", "create", "--internal", ...this.docker.labels(this.receipt!.run_id), name], "Isolated staging network creation");
    return name;
  }
  startDatabase(kind: string, volume: string, image: string, major: number, auth: Credentials, network: string): string {
    const name = this.stagingName(kind);
    requireCondition(!this.docker.container(name), "A staging database container already exists; reconcile the run before retrying.");
    this.docker.assertStopped(volume);
    const env = { POSTGRES_USER: auth.user, POSTGRES_DB: auth.database, POSTGRES_PASSWORD: auth.password };
    this.docker.run(["run", "-d", "--name", name, ...this.docker.labels(this.receipt!.run_id), "--network", network,
      ...this.docker.mount(volume, major === 16 ? DATA16 : DATA19), ...this.docker.envArgs(env), image], "Isolated database startup", env);
    waitDatabase(this.docker, name, auth, major);
    return name;
  }
  removeStaging(name: string): void {
    const container = this.docker.container(name);
    if (!container) return;
    requireCondition(container.Config.Labels[PROJECT_LABEL] === this.options.project && container.Config.Labels[RUN_LABEL] === this.receipt!.run_id, "Cannot stop a container outside this run.");
    if (container.State.Running) this.docker.run(["stop", "-t", "60", container.Id], "Stop staging container");
    this.docker.run(["rm", "-v", container.Id], "Remove disposable staging container");
  }
  stopStaging(): void {
    for (const kind of ["smoke-app", "smoke-db", "target", "source"]) this.removeStaging(this.stagingName(kind));
  }
  captureRollback(db: Container, app: Container): void {
    // The full inspection contains credentials; retain only in the private recovery directory, never in the report.
    writePrivate(join(this.directory(), "rollback-runtime.json"), JSON.stringify({ db, app }));
    const config: { services: Record<string, unknown>; networks: Record<string, unknown>; volumes: Record<string, unknown> } = { services: {}, networks: {}, volumes: {} };
    const literal = (value: string) => value.replaceAll("$", "$$$$");
    for (const [service, container] of [["db", db], ["app", app]] as const) {
      const source = this.receipt!.source!;
      const expectedPath = service === "db" ? DATA16 : "/app/uploads";
      const expectedVolume = service === "db" ? source.volume : source.uploads;
      requireCondition(container.Mounts.length === 1 && volumeAt(container, expectedPath) === expectedVolume, "Original runtime has additional mounts; review its rollback configuration before migration.");
      const key = service === "db" ? "postgres_data" : "uploads_data";
      config.volumes[key] = { external: true, name: expectedVolume };
      const networks: Record<string, unknown> = {};
      for (const [name, settings] of Object.entries(container.NetworkSettings.Networks)) {
        const networkKey = name === `${this.options.project}_default` ? "default" : `network_${hash(name).slice(0, 12)}`;
        config.networks[networkKey] = { external: true, name };
        networks[networkKey] = { aliases: settings.Aliases?.filter(alias => alias !== container.Id && alias !== container.Name.slice(1)) ?? [service] };
      }
      const image = `litterbox-pg16-recovery-${this.receipt!.run_id}:${service}`;
      this.docker.run(["tag", container.Image, image], "Retain original runtime image");
      const health = container.Config.Healthcheck;
      const restart = container.HostConfig.RestartPolicy;
      const restartPolicy = restart?.Name === "on-failure" && restart.MaximumRetryCount ? `on-failure:${restart.MaximumRetryCount}` : restart?.Name ?? "no";
      const ports = Object.entries(container.HostConfig.PortBindings ?? {}).flatMap(([port, bindings]) => bindings.map(binding => {
        const [target, protocol] = port.split("/");
        return { target: Number(target), published: binding.HostPort, protocol, ...(binding.HostIp ? { host_ip: binding.HostIp } : {}) };
      }));
      config.services[service] = { image, pull_policy: "never", environment: Object.fromEntries(Object.entries(fromContainer(container)).map(([k, v]) => [k, literal(v)])),
        volumes: [`${key}:${expectedPath}`], networks, restart: restartPolicy,
        ...(container.Config.User ? { user: container.Config.User } : {}), ...(container.Config.WorkingDir ? { working_dir: container.Config.WorkingDir } : {}),
        ...(container.Config.Cmd ? { command: container.Config.Cmd.map(literal) } : {}), ...(container.Config.Entrypoint ? { entrypoint: container.Config.Entrypoint.map(literal) } : {}),
        ...(health?.Test ? { healthcheck: { test: health.Test.map(literal), ...(health.Interval ? { interval: `${health.Interval}ns` } : {}), ...(health.Timeout ? { timeout: `${health.Timeout}ns` } : {}), ...(health.Retries !== undefined ? { retries: health.Retries } : {}), ...(health.StartPeriod ? { start_period: `${health.StartPeriod}ns` } : {}) } } : {}),
        ...(container.HostConfig.LogConfig?.Type ? { logging: { driver: container.HostConfig.LogConfig.Type, options: container.HostConfig.LogConfig.Config } } : {}),
        ...(ports.length ? { ports } : {}), ...(service === "app" ? { depends_on: { db: { condition: "service_healthy" } } } : {}) };
    }
    const path = join(this.directory(), "rollback-compose.json");
    writePrivate(path, JSON.stringify(config)); this.receipt!.rollbackConfigSha = fileDigest(path); this.persist();
  }
  quiesce(db: Container, app: Container): void {
    this.receipt!.maintenance_started_at = new Date().toISOString(); this.persist();
    this.captureRollback(db, app);
    this.docker.run(["stop", "-t", "60", app.Id], "Stop application writers");
    this.docker.run(["stop", "-t", "60", db.Id], "Stop PostgreSQL 16 cleanly");
    this.checkSourceStopped(); this.docker.assertCleanShutdown(this.receipt!.source!.volume, this.receipt!.source!.dbImage, DATA16); this.persist("source-quiesced");
  }
  captureRecovery(): void {
    const receipt = this.receipt!; const source = receipt.source!;
    receipt.sourceArchive = archiveVolume(this.docker, source.volume, this.directory(), "postgres16.tar");
    receipt.sourceFingerprint = receipt.sourceArchive.manifest;
    receipt.uploadsArchive = archiveVolume(this.docker, source.uploads, this.directory(), "uploads.tar");
    this.persist();
    const clone = this.stagingName("source-data");
    restoreVolume(this.docker, receipt.sourceArchive, this.directory(), clone, receipt.run_id);
    const validationUploads = this.stagingName("recovery-uploads");
    restoreVolume(this.docker, receipt.uploadsArchive, this.directory(), validationUploads, receipt.run_id);
    const db = this.startDatabase("source", clone, source.dbImage, 16, this.auth, this.network());
    const inspection = inspectDatabase((sql, database) => dbQuery(this.docker, db, this.auth, sql, database), this.auth.database);
    requireCondition(inspection.systemIdentifier === source.systemIdentifier && inspection.major === 16, "Recovery clone does not identify the original PG16 cluster.", 3);
    checkHeads(inspection.heads);
    this.check("cold-recovery-verified"); this.persist("recovery-verified");
  }
  transfer(): string {
    const receipt = this.receipt!; const source = this.stagingName("source"); const network = this.network();
    const login = pgEnv(this.auth);
    const connection = ["-h", source, "-U", this.auth.user, "-w"];
    const run = ["run", "--rm", "--network", network, ...this.docker.envArgs(login), "--entrypoint"];
    this.docker.exportFile([...run, "pg_dumpall", PG19, ...connection, "--globals-only", "--quote-all-identifiers"], "Role/global export", join(this.directory(), "globals.sql"), login);
    this.docker.exportFile([...run, "pg_dump", PG19, ...connection, "--format=custom", "--quote-all-identifiers", "-d", this.auth.database], "Logical database export", join(this.directory(), "database.dump"), login);
    const bootstrap: Credentials = { user: `litterbox_migration_${randomBytes(8).toString("hex")}`, database: `migration_${randomBytes(8).toString("hex")}`, password: randomBytes(32).toString("hex") };
    this.docker.createVolume(receipt.target, receipt.run_id);
    receipt.targetVolumeCreatedAt = this.docker.assertOwnedVolume(receipt.target, receipt.run_id).CreatedAt; this.persist();
    const target = this.startDatabase("target", receipt.target, PG19, 19, bootstrap, network);
    const bootstrapEnv = pgEnv(bootstrap);
    this.docker.importFile(["exec", "-i", ...this.docker.envArgs(bootstrapEnv), target, ...pgArgs(bootstrap, bootstrap.database)], "Restore PostgreSQL globals", join(this.directory(), "globals.sql"), bootstrapEnv);
    if (this.auth.database === "postgres") dbQuery(this.docker, target, bootstrap, "DROP DATABASE postgres");
    this.docker.importFile(["exec", "-i", ...this.docker.envArgs(bootstrapEnv), target, "pg_restore", "-h", "127.0.0.1", "-U", bootstrap.user, "-w", "--exit-on-error", "--create", "-d", bootstrap.database], "Restore PostgreSQL database", join(this.directory(), "database.dump"), bootstrapEnv);
    // Transfer requires a source superuser; the restored login can administer the target after global role restoration.
    waitDatabase(this.docker, target, this.auth, 19);
    if (this.auth.database !== "postgres") {
      const maintenanceOwner = dbQuery(this.docker, source, this.auth, "SELECT pg_get_userbyid(datdba) FROM pg_database WHERE datname='postgres'", "postgres").trim();
      requireCondition(maintenanceOwner, "Source maintenance database owner is unavailable.", 3);
      dbQuery(this.docker, target, this.auth, `ALTER DATABASE postgres OWNER TO ${quoteIdentifier(maintenanceOwner)}`);
    }
    dbQuery(this.docker, target, this.auth, `ALTER ROLE ${quoteIdentifier(bootstrap.user)} NOLOGIN PASSWORD NULL`);
    dbQuery(this.docker, target, this.auth, `DROP DATABASE ${quoteIdentifier(bootstrap.database)}`);
    dbQuery(this.docker, target, this.auth, "ANALYZE");
    const before = dbSnapshot(this.docker, source, this.auth, this.directory());
    const after = dbSnapshot(this.docker, target, this.auth, this.directory(), bootstrap.user);
    requireCondition(JSON.stringify(before) === JSON.stringify(after), "Source and target database integrity or privileges differ; activation rejected.", 3);
    receipt.snapshotDigest = hash(JSON.stringify(after));
    receipt.tableCounts = after.tables.map(({ schema, name, count }) => ({ schema, name, count })); receipt.sequenceCount = after.sequences.length;
    const inspection = inspectDatabase((sql, database) => dbQuery(this.docker, target, this.auth, sql, database), this.auth.database);
    receipt.targetSystemIdentifier = inspection.systemIdentifier;
    checkHeads(inspection.heads);
    writePrivate(join(this.directory(), "bootstrap-role.json"), JSON.stringify({ role: bootstrap.user }));
    this.check("database-parity"); this.persist("candidate-prepared");
    return target;
  }
  applicationImage(): string {
    this.docker.compose(["build", "app"], "Application image build");
    return this.docker.image(this.config.services.app.image ?? `${this.options.project}-app`);
  }
  appEnvironment(dbHost: string): Environment {
    const url = `postgresql://${encodeURIComponent(this.auth.user)}:${encodeURIComponent(this.auth.password)}@${dbHost}:5432/${encodeURIComponent(this.auth.database)}`;
    return { DATABASE_URL: url, LITTERBOX_EXPECTED_POSTGRES_MAJOR: "19", UPDATE_MODE: "webhook", APP_TIMEZONE: this.config.services.app.environment?.APP_TIMEZONE ?? "Europe/Amsterdam",
      TUYA_DEVICE_ID: "migration-probe-device", TUYA_API_KEY: "", TUYA_API_SECRET: "", TUYA_API_REGION: "eu" };
  }
  initializeFresh(): string {
    const receipt = this.receipt!; this.docker.createVolume(receipt.target, receipt.run_id);
    receipt.targetVolumeCreatedAt = this.docker.assertOwnedVolume(receipt.target, receipt.run_id).CreatedAt; this.persist();
    const target = this.startDatabase("target", receipt.target, PG19, 19, this.auth, this.network());
    const env = this.appEnvironment(target); const image = this.applicationImage();
    this.docker.run(["run", "--rm", "--network", this.network(), ...this.docker.envArgs(env), "--entrypoint", "alembic", image, "upgrade", "head"], "Fresh PostgreSQL schema initialization", env);
    const inspection = inspectDatabase((sql, database) => dbQuery(this.docker, target, this.auth, sql, database), this.auth.database);
    checkHeads(inspection.heads);
    receipt.targetSystemIdentifier = inspection.systemIdentifier;
    const snapshot = dbSnapshot(this.docker, target, this.auth, this.directory());
    receipt.snapshotDigest = hash(JSON.stringify(snapshot));
    receipt.tableCounts = snapshot.tables.map(({ schema, name, count }) => ({ schema, name, count })); receipt.sequenceCount = snapshot.sequences.length;
    this.check("fresh-schema-verified"); this.persist("candidate-prepared");
    return target;
  }
  httpProbe(network: string, host: string, route: string, body?: string): string | undefined {
    return this.docker.try(["run", "--rm", "--network", network, "--entrypoint", "wget", PG19, "-qO-", "-T", "5",
      ...(body === undefined ? [] : ["--header", "Content-Type: application/json", "--post-data", body]), `http://${host}:8000${route}`], "Application contract probe");
  }
  private httpFilePost(network: string, host: string, route: string, json: string): string {
    return this.docker.input(["run", "--rm", "-i", "--network", network, "--entrypoint", "/bin/sh", PG19,
      "-ec", 'umask 077; cat > /tmp/request.json; exec wget -qO- -T 60 --header "Content-Type: application/json" --post-file=/tmp/request.json "$1"',
      "request", `http://${host}:8000${route}`], "Private application restore probe", json);
  }
  smokeCandidate(): void {
    const receipt = this.receipt!;
    this.removeStaging(this.stagingName("target")); this.removeStaging(this.stagingName("source"));
    this.docker.assertCleanShutdown(receipt.target, PG19, DATA19);
    receipt.targetArchive = archiveVolume(this.docker, receipt.target, this.directory(), "postgres19-candidate.tar");
    this.persist();
    const smokeVolume = this.stagingName("smoke-data");
    restoreVolume(this.docker, receipt.targetArchive, this.directory(), smokeVolume, receipt.run_id);
    const smokeUploads = this.stagingName("smoke-uploads");
    if (receipt.uploadsArchive) restoreVolume(this.docker, receipt.uploadsArchive, this.directory(), smokeUploads, receipt.run_id);
    else this.docker.createVolume(smokeUploads, receipt.run_id);
    const network = this.network(); const db = this.startDatabase("smoke-db", smokeVolume, PG19, 19, this.auth, network);
    const photos = JSON.parse(dbQuery(this.docker, db, this.auth, "SELECT coalesce(json_agg(DISTINCT photo_path), '[]'::json) FROM cats WHERE photo_path IS NOT NULL AND photo_path <> ''")) as string[];
    for (const original of photos) {
      const path = original.replaceAll("\\", "/").replace(/^uploads\//, "");
      requireCondition(path.length > 0 && !path.startsWith("/") && !/[\x00-\x1f]/.test(path) && !path.split("/").includes(".."), "A source photo reference escapes the upload directory.", 3);
      this.docker.run(["run", "--rm", "--network", "none", ...this.docker.mount(smokeUploads, "/data", true), "--entrypoint", "test", PG19, "-f", `/data/${path}`], "Referenced photo validation");
    }
    // Override the cloned device identity only inside the disposable smoke database.
    dbQuery(this.docker, db, this.auth, "UPDATE app_settings SET value='migration-probe-device' WHERE key='tuya.device_id'");
    const app = this.stagingName("smoke-app"); const env = this.appEnvironment(db);
    const appImage = this.applicationImage();
    this.docker.run(["run", "-d", "--name", app, ...this.docker.labels(receipt.run_id), "--network", network,
      ...this.docker.mount(smokeUploads, "/app/uploads"), ...this.docker.envArgs(env), appImage], "Isolated application startup", env);
    let ready = false;
    for (let attempt = 0; attempt < 60; attempt++) {
      if (this.httpProbe(network, app, "/health") !== undefined && this.httpProbe(network, app, "/cats?include_inactive=true") !== undefined) { ready = true; break; }
      sleep(500);
    }
    requireCondition(ready, "Candidate application failed real PostgreSQL startup/readiness.", 3);
    for (const route of ["/cats?include_inactive=true", "/visits", "/dashboard", "/display/summary", "/openapi.json"]) {
      const response = this.httpProbe(network, app, route);
      requireCondition(response !== undefined && response.length > 0, `Isolated application read probe failed for ${route}.`, 3);
    }
    const result = this.httpProbe(network, app, "/cats", JSON.stringify({ name: "Migration readiness probe" }));
    let id: number | undefined;
    try { id = result ? JSON.parse(result).id : undefined; } catch { /* report only the failed probe */ }
    requireCondition(Number.isSafeInteger(id) && dbQuery(this.docker, db, this.auth, `SELECT count(*) FROM cats WHERE id=${id}`).trim() === "1", "Candidate write probe failed.", 3);
    const ingested = Number(dbQuery(this.docker, db, this.auth, "SELECT count(*) FROM settings_history WHERE dp='child_lock'").trim());
    requireCondition(this.httpProbe(network, app, "/webhook/tuya", JSON.stringify({ dataId: "migration-probe", devId: "migration-probe-device", status: [{ code: "child_lock", value: true }] })) !== undefined &&
      Number(dbQuery(this.docker, db, this.auth, "SELECT count(*) FROM settings_history WHERE dp='child_lock'").trim()) === ingested + 1,
      "Isolated webhook ingestion probe failed.", 3);
    const backup = join(this.directory(), `.portable-backup-probe-${randomUUID()}.zip`);
    try {
      this.docker.exportFile(["run", "--rm", "--network", network, "--entrypoint", "wget", PG19, "-qO-", "-T", "60", `http://${app}:8000/admin/backup`], "Portable backup probe", backup);
      const archive = readFileSync(backup).toString("base64");
      const validated = JSON.parse(this.httpFilePost(network, app, "/admin/restore/validate", JSON.stringify({ archive_data: archive })));
      requireCondition(validated.valid === true, "Portable backup archive could not be validated.", 3);
      const restored = JSON.parse(this.httpFilePost(network, app, "/admin/restore", JSON.stringify({ archive_data: archive, confirm: true })));
      requireCondition(restored.restored === true && Number(dbQuery(this.docker, db, this.auth, "SELECT count(*) FROM app_settings WHERE is_secret").trim()) === 0, "Portable backup restore or secret exclusion probe failed.", 3);
      const next = this.httpProbe(network, app, "/cats", JSON.stringify({ name: "Migration restore insert probe" }));
      requireCondition(next !== undefined && JSON.parse(next).id > id!, "Generated identifier after portable restore is invalid.", 3);
    } finally { if (existsSync(backup)) unlinkSync(backup); }
    this.removeStaging(app); this.removeStaging(db);
    requireCondition(volumeManifest(this.docker, receipt.target) === receipt.targetArchive.manifest, "Final target changed during isolated application validation.", 3);
    this.checkSourceStopped(); this.check("uploads-and-photo-references"); this.check("isolated-app-read-write"); this.check("isolated-webhook-and-backup-restore"); this.persist("candidate-verified");
  }
  assertCandidate(): void {
    const receipt = this.receipt!;
    const volume = this.docker.assertOwnedVolume(receipt.target, receipt.run_id);
    requireCondition(volume.CreatedAt === receipt.targetVolumeCreatedAt, "Target volume identity has changed.");
    requireCondition(receipt.phase === "candidate-verified" && receipt.snapshotDigest && receipt.targetArchive && receipt.targetSystemIdentifier,
      "Candidate has not passed migration and application verification.", 4);
    requireCondition(!receipt.activated_at && this.docker.marker(receipt.target) === undefined, "Unexpected activation evidence; no pre-cutover mutation is permitted.", 4);
    this.docker.assertStopped(receipt.target); this.checkSourceStopped();
    this.assertNoOtherActivation();
    if (receipt.mode === "fresh") requireCondition(!this.docker.service("app") && !this.docker.service("db") && !this.docker.volume(receipt.uploads) && !this.docker.volume(`${receipt.project}_postgres_data`), "An existing installation appeared after fresh preparation; activation blocked.", 4);
    requireCondition(fileDigest(join(this.directory(), receipt.targetArchive.name)) === receipt.targetArchive.sha256 &&
      volumeManifest(this.docker, receipt.target) === receipt.targetArchive.manifest, "Validated target or its recovery artifact changed; activation blocked.", 3);
    if (receipt.sourceArchive && receipt.uploadsArchive) {
      for (const artifact of [receipt.sourceArchive, receipt.uploadsArchive]) requireCondition(fileDigest(join(this.directory(), artifact.name)) === artifact.sha256, "Original recovery artifact changed; activation blocked.", 3);
    }
  }
  prepare(): void {
    const mode = this.options.mode!;
    const previous = this.load();
    if (previous) {
      requireCondition(previous.target === this.options.target || (previous.phase === "failed" && !previous.activated_at && mode === "migrate"), "Selected target differs from the recorded run.");
      if (["complete", "activated", "recovery-required"].includes(previous.phase) || previous.activated_at) {
        this.assertActivated(); this.verifyLive(); return;
      }
      if (previous.phase === "candidate-verified") { this.assertCandidate(); return; }
      requireCondition(previous.phase === "failed" && previous.source && previous.sourceArchive && previous.uploadsArchive && !previous.activated_at,
        "Run cannot safely resume; use the documented pre-activation rollback before a new attempt.", 4);
      requireCondition(previous.target !== this.options.target && !this.docker.volume(this.options.target) && (!this.docker.volume(previous.target) || this.docker.marker(previous.target) === undefined),
        "Retry requires a new unused target volume, preserving the failed candidate.", 4);
      this.checkSourceStopped(); this.stopStaging();
      // Retain the failed run artifacts and candidate. Restart with a new run/receipt using the same proven source boundary.
      const priorDir = this.directory(); const priorSource = previous.source; const priorSourceArchive = previous.sourceArchive;
      const priorUploadsArchive = previous.uploadsArchive;
      const next = this.newReceipt(mode, priorSource);
      for (const artifact of [priorSourceArchive, priorUploadsArchive]) {
        const from = join(priorDir, artifact.name); const to = join(this.directory(), artifact.name);
        requireCondition(fileDigest(from) === artifact.sha256, "Previous recovery archive is no longer valid.", 3);
        const source = openSync(from, "r"); const destination = openSync(to, "wx", 0o600);
        try { const buffer = Buffer.alloc(1024 * 1024); let size: number; while ((size = readSync(source, buffer, 0, buffer.length, null)) > 0) writeFileSync(destination, buffer.subarray(0, size)); } finally { closeSync(source); closeSync(destination); }
        requireCondition(fileDigest(to) === artifact.sha256, "Recovery artifact copy failed.", 3);
      }
      next.sourceArchive = priorSourceArchive; next.uploadsArchive = priorUploadsArchive; next.sourceFingerprint = priorSourceArchive.manifest;
      next.maintenance_started_at = previous.maintenance_started_at;
      writePrivate(join(this.directory(), "rollback-runtime.json"), readFileSync(join(priorDir, "rollback-runtime.json"), "utf8"));
      requireCondition(previous.rollbackConfigSha && fileDigest(join(priorDir, "rollback-compose.json")) === previous.rollbackConfigSha, "Earlier rollback configuration is not verified.");
      writePrivate(join(this.directory(), "rollback-compose.json"), readFileSync(join(priorDir, "rollback-compose.json"), "utf8"));
      next.rollbackConfigSha = previous.rollbackConfigSha;
      this.persist("source-quiesced");
      restoreVolume(this.docker, priorSourceArchive, this.directory(), this.stagingName("source-data"), next.run_id);
      restoreVolume(this.docker, priorUploadsArchive, this.directory(), this.stagingName("recovery-uploads"), next.run_id);
      const clone = this.startDatabase("source", this.stagingName("source-data"), priorSource.dbImage, 16, this.auth, this.network());
      const inspection = inspectDatabase((sql, database) => dbQuery(this.docker, clone, this.auth, sql, database), this.auth.database);
      requireCondition(inspection.systemIdentifier === priorSource.systemIdentifier, "Recovered retry source identity differs.");
      checkHeads(inspection.heads); this.check("cold-recovery-verified"); this.persist("recovery-verified");
      this.transfer(); this.smokeCandidate(); return;
    }
    const preflight = this.preflight(mode);
    this.newReceipt(mode, preflight.source);
    if (mode === "migrate") {
      this.quiesce(preflight.db!, preflight.app!); this.captureRecovery(); this.transfer();
    } else this.initializeFresh();
    this.smokeCandidate();
  }
  newReceipt(mode: Mode, source?: Source): Receipt {
    const now = new Date().toISOString();
    const receipt: Receipt = { version: 1, run_id: randomUUID(), engine: this.engine, project: this.options.project, mode, target: this.options.target,
      source, uploads: this.uploads, phase: "preflight-passed", checks: ["preflight"], started_at: now, updated_at: now };
    this.receipt = receipt; mkdirSync(this.directory(), { mode: 0o700 }); this.persist(); return receipt;
  }
  assertActivated(): void {
    const receipt = this.receipt!;
    const volume = this.docker.assertOwnedVolume(receipt.target, receipt.run_id);
    requireCondition(this.options.target === receipt.target && volume.CreatedAt === receipt.targetVolumeCreatedAt && receipt.targetSystemIdentifier && receipt.activated_at, "Activated target identity or receipt is inconsistent.", 4);
    const marker = this.docker.marker(receipt.target);
    this.markerObserved = marker !== undefined;
    requireCondition(marker !== undefined && parseActivationMarker(marker, { project: receipt.project, target: receipt.target, runId: receipt.run_id, systemIdentifier: receipt.targetSystemIdentifier }), "Activation marker is missing or does not identify this target. Preserve PG19 and reconcile recovery state.", 4);
    requireCondition(marker.split("\n").includes(`activated_at=${receipt.activated_at}`), "Marker activation timestamp differs from the durable receipt.", 4);
    requireCondition(this.docker.clusterIdentifier(receipt.target) === receipt.targetSystemIdentifier, "Actual cluster identity differs from activation record.", 4);
  }
  assertNoOtherActivation(): void {
    // This check deliberately uses Docker-owned volume evidence as well as local receipts. A prior
    // failed run must never roll back an old PG16 source once another target has accepted writes.
    for (const volume of this.docker.projectVolumes()) {
      if (this.docker.marker(volume) !== undefined) { this.markerObserved = true; throw new MigrationError("A PostgreSQL 19 activation exists for this project; preserve the active cluster and reconcile recovery state.", 4); }
    }
    for (const id of readdirSync(this.backupRoot).filter(name => /^[0-9a-f-]{36}$/.test(name))) {
      const path = join(this.backupRoot, id, "receipt.json");
      if (!existsSync(path)) continue;
      requireCondition(!lstatSync(dirname(path)).isSymbolicLink(), "Unsafe migration run directory.");
      const other = readPrivate<Receipt>(path);
      if (other.project === this.options.project && other.engine === this.engine && other.activated_at) this.markerObserved = true;
      requireCondition(other.project !== this.options.project || other.engine !== this.engine || !other.activated_at,
        "A write-capable activation was recorded for this project; stale-source operations are refused.", 4);
    }
  }
  verifyLive(): void {
    const receipt = this.receipt!; const db = this.docker.service("db"); const app = this.docker.service("app");
    requireCondition(db?.State.Running && app?.State.Running && volumeAt(db, DATA19) === receipt.target && volumeAt(app, "/app/uploads") === receipt.uploads, "Normal services are not running against the verified volume identities.", 3);
    waitDatabase(this.docker, db.Id, this.auth, 19);
    if (receipt.source) this.docker.assertStopped(receipt.source.volume);
    const info = inspectDatabase((sql, database) => dbQuery(this.docker, db.Id, this.auth, sql, database), this.auth.database);
    requireCondition(info.systemIdentifier === receipt.targetSystemIdentifier, "Running database is not the verified PostgreSQL 19 cluster.", 3);
    checkHeads(info.heads);
    const network = Object.keys(app.NetworkSettings.Networks).find(name => name === `${this.options.project}_default`);
    requireCondition(network, "Normal application network identity cannot be verified.", 3);
    for (const route of ["/health", "/cats?include_inactive=true", "/dashboard", "/display/summary"]) requireCondition(this.httpProbe(network, "app", route) !== undefined, `Normal application readiness failed for ${route}.`, 3);
  }
  activate(): void {
    const receipt = this.load(); requireCondition(receipt, "Select a prepared run.");
    requireCondition(receipt.target === this.options.target, "Target does not match the selected run.");
    const observedMarker = this.docker.volume(receipt.target) ? this.docker.marker(receipt.target) : undefined;
    if (!receipt.activated_at && observedMarker !== undefined) {
      // A crash after atomic marker publication but before updating the receipt can be reconciled by exact identity.
      this.markerObserved = true;
      requireCondition(receipt.activation_intent_at && receipt.targetSystemIdentifier && receipt.phase === "candidate-verified" &&
        parseActivationMarker(observedMarker, { project: receipt.project, target: receipt.target, runId: receipt.run_id, systemIdentifier: receipt.targetSystemIdentifier }) &&
        observedMarker.split("\n").includes(`activated_at=${receipt.activation_intent_at}`), "Unexpected write-capable marker; preserve PG19 and reconcile the activation receipt.", 4);
      const volume = this.docker.assertOwnedVolume(receipt.target, receipt.run_id);
      requireCondition(volume.CreatedAt === receipt.targetVolumeCreatedAt && this.docker.clusterIdentifier(receipt.target) === receipt.targetSystemIdentifier, "Activated target identity differs from the interrupted run.", 4);
      receipt.activated_at = receipt.activation_intent_at; this.persist("activated");
    }
    if (receipt.activated_at) {
      this.assertActivated();
      if (receipt.phase === "complete") { this.verifyLive(); return; }
    } else {
      this.assertCandidate();
      // Build both images before publishing the marker, so build failure is still safely reversible.
      this.docker.compose(["build", "db", "app"], "Normal runtime image build");
      this.assertCandidate();
      const activation = new Date().toISOString(); receipt.activation_intent_at = activation; this.persist();
      this.markerObserved = true; // a publication failure can be ambiguous until the next status inspection
      this.docker.input(["run", "--rm", "-i", "--network", "none", ...this.docker.mount(receipt.target, DATA19), "--entrypoint", "/bin/sh", PG19,
        "-ec", `set -C; umask 022; test ! -e ${DATA19}/${ACTIVATION}; cat > ${DATA19}/${ACTIVATION}.tmp; sync; ln ${DATA19}/${ACTIVATION}.tmp ${DATA19}/${ACTIVATION}; rm ${DATA19}/${ACTIVATION}.tmp; sync`], "Publish validated activation marker", markerText(receipt, activation));
      receipt.activated_at = activation; this.persist("activated");
      this.assertActivated();
    }
    this.docker.compose(["up", "-d", "--wait", "--wait-timeout", "180"], "Start verified PostgreSQL 19 deployment");
    this.verifyLive(); this.check("normal-runtime-verified"); receipt.completed_at = new Date().toISOString(); this.persist("complete");
  }
  rollback(): void {
    const receipt = this.load(); requireCondition(receipt?.source, "A migration source and explicit run are required for rollback.");
    requireCondition(receipt.target === this.options.target, "Target does not match the selected run.");
    const marker = this.docker.volume(receipt.target) ? this.docker.marker(receipt.target) : undefined;
    this.markerObserved = marker !== undefined;
    requireCondition(canRollback(receipt.phase, marker !== undefined, Boolean(receipt.activated_at)), "PG19 may have accepted writes; preserve the active cluster and recover on PostgreSQL 19. Stale PostgreSQL 16 rollback refused.", 4);
    this.assertNoOtherActivation();
    // Cancel candidate verification before restarting the source, including when rollback later fails or is interrupted.
    receipt.error = "Rollback initiated; candidate activation is no longer permitted."; this.persist("failed");
    this.stopStaging();
    const source = receipt.source;
    requireCondition(this.docker.volume(source.volume) && this.docker.volume(source.uploads), "Original source or uploads are missing; newer source writes cannot be ruled out. Retain all artifacts and verify a recovery point before restoring manually.", 4);
    requireCondition(this.docker.sourceClusterIdentifier(source.volume, source.dbImage) === source.systemIdentifier, "Original source mount does not contain the captured PostgreSQL 16 cluster.", 4);
    let db = this.docker.container(source.dbId); let app = this.docker.container(source.appId);
    if (!db || !app) {
      const currentDb = this.docker.service("db"); const currentApp = this.docker.service("app");
      requireCondition(!currentDb || currentDb.Id === source.dbId || volumeAt(currentDb, DATA19) === receipt.target, "A different database service occupies the rollback scope.", 4);
      requireCondition(!currentApp || currentApp.Id === source.appId || volumeAt(currentApp, "/app/uploads") === source.uploads, "A different application service occupies the rollback scope.", 4);
      // Compose may have recreated a guard-rejected service whose restart policy is still retrying.
      // It belongs to this project and unactivated volume; stop only these exact containers.
      if (currentApp && currentApp.Id !== source.appId && currentApp.State.Running) this.docker.run(["stop", "-t", "60", currentApp.Id], "Stop unactivated replacement application");
      if (currentDb && currentDb.Id !== source.dbId && currentDb.State.Running) this.docker.run(["stop", "-t", "60", currentDb.Id], "Stop unactivated replacement database");
      const path = join(this.directory(), "rollback-compose.json");
      requireCondition(receipt.rollbackConfigSha && fileDigest(path) === receipt.rollbackConfigSha, "Captured rollback Compose configuration is absent or changed.", 4);
      const captured = readPrivate<{ services: { db: { image: string }; app: { image: string } } }>(path);
      requireCondition(this.docker.image(captured.services.db.image) === source.dbImage && this.docker.image(captured.services.app.image) === source.appImage, "Captured rollback images no longer match their original identities.", 4);
      receipt.source_writes_possible_at ??= new Date().toISOString(); this.persist();
      this.docker.run(["compose", "--project-directory", ROOT, "--project-name", receipt.project, "--env-file", "/dev/null", "-f", path, "up", "-d", "--wait", "--wait-timeout", "180", "--no-build", "--pull", "never"], "Recreate verified PostgreSQL 16 runtime");
      db = this.docker.service("db"); app = this.docker.service("app");
    }
    requireCondition(db && app && volumeAt(db, DATA16) === source.volume && volumeAt(app, "/app/uploads") === source.uploads && db.Image === source.dbImage && app.Image === source.appImage, "Restored containers do not match captured original runtime identities.", 4);
    receipt.source_writes_possible_at ??= new Date().toISOString(); this.persist();
    if (!db.State.Running) this.docker.run(["start", db.Id], "Restore original PostgreSQL service");
    waitDatabase(this.docker, db.Id, this.auth, 16);
    requireCondition(dbQuery(this.docker, db.Id, this.auth, "SELECT system_identifier::text FROM pg_control_system()").trim() === source.systemIdentifier, "Restored PG16 cluster differs from the original source identity.", 4);
    if (!app.State.Running) this.docker.run(["start", app.Id], "Restore original application service");
    const network = Object.keys(app.NetworkSettings.Networks).find(name => name === `${this.options.project}_default`);
    requireCondition(network, "Original app network identity is unverified.", 3);
    let ready = false;
    for (let attempt = 0; attempt < 60; attempt++) { if (this.httpProbe(network, "app", "/cats?include_inactive=true") !== undefined) { ready = true; break; } sleep(500); }
    requireCondition(ready, "Original application did not become ready after rollback.", 3);
    delete receipt.error; this.check("source-runtime-restored"); this.persist("rolled-back");
  }
  report(exitCode = 0, error?: string): Record<string, unknown> {
    const r = this.receipt;
    const result: Record<string, unknown> = { status: exitCode === 0 ? "ok" : "error", exit_code: exitCode, project: this.options.project,
      mode: r?.mode ?? this.options.mode, run_id: r?.run_id, phase: r?.phase ?? (exitCode === 0 && this.options.command === "preflight" ? "preflight-passed" : "unprovisioned"),
      source_volume: r?.source?.volume ?? this.options.source, target_volume: r?.target ?? this.options.target,
      engine: this.engine, uploads_volume: this.uploads, source_major: r?.source ? 16 : undefined, target_major: 19,
      source_system_identifier: r?.source?.systemIdentifier, target_system_identifier: r?.targetSystemIdentifier,
      compared_tables: r?.tableCounts, compared_sequences: r?.sequenceCount,
      checks: r?.checks ?? [], recovery_verified: Boolean(r?.checks.includes("cold-recovery-verified")), writes_possible: Boolean(r?.activated_at) || this.markerObserved,
      ...this.observedStatus };
    if (r?.maintenance_started_at) result.maintenance_seconds = Math.round(((r.completed_at ? Date.parse(r.completed_at) : Date.now()) - Date.parse(r.maintenance_started_at)) / 1000);
    if (error) result.error = error;
    return result;
  }
  execute(): Record<string, unknown> {
    const command = this.options.command;
    if (command === "preflight") { this.preflight(this.options.mode!); return this.report(); }
    if (command === "status") {
      const receipt = this.load(); const target = this.docker.volume(this.options.target);
      const source = this.options.source ? this.docker.volume(this.options.source) : undefined;
      this.markerObserved = target ? this.docker.marker(target.Name) !== undefined : false;
      this.observedStatus = { target_exists: Boolean(target), source_exists: Boolean(source), source_running: Boolean(source && this.docker.attached(source.Name).length), activation_marker_present: this.markerObserved };
      requireCondition(receipt || !target, "Target exists without a matching migration receipt; reconcile its identity before proceeding.", 4);
      if (receipt?.activated_at) this.assertActivated();
      else requireCondition(!this.markerObserved, "An unexpected activation marker exists; preserve the target and reconcile the receipt.", 4);
      return this.report();
    }
    const previous = this.load();
    const keys = [`${this.engine}:project:${this.options.project}`, `${this.engine}:volume:${this.options.target}`];
    if (this.options.source) keys.push(`${this.engine}:volume:${this.options.source}`);
    if (previous?.target && previous.target !== this.options.target) keys.push(`${this.engine}:volume:${previous.target}`);
    const unlock = this.docker.lock(keys, previous?.run_id ?? randomUUID());
    try {
      // Receipt selection must be repeated after the engine-scoped lock is acquired; an overlapping
      // controller may have completed or cancelled a run after our initial read.
      this.receipt = undefined;
      const lockedReceipt = this.load();
      requireCondition(!lockedReceipt || lockedReceipt.target === this.options.target || lockedReceipt.target === previous?.target, "Migration state changed while acquiring the lock; retry with the recorded target.", 4);
      if (command === "prepare") this.prepare(); else if (command === "activate") this.activate(); else this.rollback();
      return this.report();
    } catch (error) {
      const receipt = this.receipt;
      // A refused activation or rollback must leave a previously verified/complete state intact.
      if (receipt && this.receiptChanged && (receipt.phase !== "complete" && receipt.phase !== "rolled-back") && (command === "prepare" || command === "rollback" || (command === "activate" && receipt.activated_at && receipt.phase !== "recovery-required"))) {
        receipt.error = error instanceof MigrationError ? error.message : "Unexpected migration operation failure.";
        this.persist(receipt.activated_at ? "recovery-required" : "failed");
      }
      throw error;
    } finally { unlock(); }
  }
}

if (import.meta.main) {
  let migration: Migration | undefined;
  try { migration = new Migration(parseOptions(process.argv.slice(2))); console.log(JSON.stringify(migration.execute())); }
  catch (error) {
    const code = error instanceof MigrationError ? error.exitCode : 3;
    const message = error instanceof MigrationError ? error.message : "Migration failed; inspect the protected migration state and reconcile before retrying.";
    console.log(JSON.stringify(migration?.report(code, message) ?? { status: "error", exit_code: code, error: message }));
    process.exitCode = code;
  }
}
