import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { z } from "zod";

export interface RuntimePaths {
  dataDir: string;
  stateDir: string;
  cacheDir: string;
  databasePath: string;
  repositoriesDir: string;
  tasksDir: string;
  worktreesDir: string;
}

export interface RuntimeConfig {
  host: string;
  port: number;
  projectConfigPath: string;
  paths: RuntimePaths;
  workerId: string;
  pollIntervalMs: number;
  leaseDurationMs: number;
  heartbeatIntervalMs: number;
  codexTimeoutMs: number;
  codexPath?: string;
  codexHome?: string;
}

const environmentSchema = z.object({
  CODEX_INVOKER_HOST: z.string().default("127.0.0.1"),
  CODEX_INVOKER_PORT: z.coerce.number().int().min(1).max(65_535).default(8787),
  CODEX_INVOKER_PROJECTS: z.string().default("config/projects.json"),
  CODEX_INVOKER_DATA_DIR: z.string().optional(),
  CODEX_INVOKER_STATE_DIR: z.string().optional(),
  CODEX_INVOKER_CACHE_DIR: z.string().optional(),
  CODEX_INVOKER_WORKER_ID: z.string().min(1).default(`worker-${process.pid}`),
  CODEX_INVOKER_POLL_MS: z.coerce.number().int().min(50).max(60_000).default(500),
  CODEX_INVOKER_LEASE_MS: z.coerce.number().int().min(2_000).max(300_000).default(30_000),
  CODEX_INVOKER_HEARTBEAT_MS: z.coerce.number().int().min(250).max(60_000).default(5_000),
  CODEX_INVOKER_CODEX_TIMEOUT_MS: z.coerce
    .number()
    .int()
    .min(1_000)
    .max(3_600_000)
    .default(900_000),
  CODEX_INVOKER_CODEX_PATH: z.string().optional(),
  CODEX_INVOKER_CODEX_HOME: z.string().optional(),
});

export function loadRuntimeConfig(
  environment: NodeJS.ProcessEnv = process.env,
  cwd = process.cwd(),
): RuntimeConfig {
  const parsed = environmentSchema.parse(environment);
  if (parsed.CODEX_INVOKER_HOST !== "127.0.0.1") {
    throw new Error("Milestone 1 requires CODEX_INVOKER_HOST=127.0.0.1");
  }
  if (parsed.CODEX_INVOKER_HEARTBEAT_MS * 2 >= parsed.CODEX_INVOKER_LEASE_MS) {
    throw new Error("worker heartbeat interval must be less than half the lease duration");
  }

  const dataDir = resolve(
    parsed.CODEX_INVOKER_DATA_DIR ?? join(homedir(), ".local/share/codex-invoker"),
  );
  const stateDir = resolve(
    parsed.CODEX_INVOKER_STATE_DIR ?? join(homedir(), ".local/state/codex-invoker"),
  );
  const cacheDir = resolve(
    parsed.CODEX_INVOKER_CACHE_DIR ?? join(homedir(), ".cache/codex-invoker"),
  );

  return {
    host: parsed.CODEX_INVOKER_HOST,
    port: parsed.CODEX_INVOKER_PORT,
    projectConfigPath: resolve(cwd, parsed.CODEX_INVOKER_PROJECTS),
    paths: {
      dataDir,
      stateDir,
      cacheDir,
      databasePath: join(dataDir, "state.db"),
      repositoriesDir: join(dataDir, "repositories"),
      tasksDir: join(stateDir, "tasks"),
      worktreesDir: join(cacheDir, "worktrees"),
    },
    workerId: parsed.CODEX_INVOKER_WORKER_ID,
    pollIntervalMs: parsed.CODEX_INVOKER_POLL_MS,
    leaseDurationMs: parsed.CODEX_INVOKER_LEASE_MS,
    heartbeatIntervalMs: parsed.CODEX_INVOKER_HEARTBEAT_MS,
    codexTimeoutMs: parsed.CODEX_INVOKER_CODEX_TIMEOUT_MS,
    ...(parsed.CODEX_INVOKER_CODEX_PATH
      ? { codexPath: resolve(parsed.CODEX_INVOKER_CODEX_PATH) }
      : {}),
    ...(parsed.CODEX_INVOKER_CODEX_HOME
      ? { codexHome: resolve(parsed.CODEX_INVOKER_CODEX_HOME) }
      : {}),
  };
}
