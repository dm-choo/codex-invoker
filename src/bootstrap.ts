import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import type Database from "better-sqlite3";
import pino, { type Logger } from "pino";
import { ProjectRegistry } from "./config/registry.js";
import { loadRuntimeConfig, type RuntimeConfig } from "./config/runtime.js";
import { migrateDatabase, openDatabase } from "./db/database.js";
import { Store } from "./db/store.js";
import { GitManager } from "./git/git.js";

export interface BootstrapResources {
  runtime: RuntimeConfig;
  registry: ProjectRegistry;
  database: Database.Database;
  logger: Logger;
  store: Store;
  git: GitManager;
}

export async function bootstrap(): Promise<BootstrapResources> {
  const runtime = loadRuntimeConfig();
  await Promise.all(
    [
      runtime.paths.dataDir,
      runtime.paths.stateDir,
      runtime.paths.cacheDir,
      runtime.paths.repositoriesDir,
      runtime.paths.tasksDir,
      runtime.paths.worktreesDir,
    ].map((path) => mkdir(path, { recursive: true, mode: 0o700 })),
  );
  const registry = await ProjectRegistry.load(runtime.projectConfigPath);
  const database = await openDatabase(runtime.paths.databasePath);
  await migrateDatabase(database, resolve("migrations"));
  const logger = pino({ level: process.env.CODEX_INVOKER_LOG_LEVEL ?? "info" });
  const store = new Store(database);
  const git = new GitManager(runtime.paths.repositoriesDir, runtime.paths.worktreesDir);
  return { runtime, registry, database, logger, store, git };
}
