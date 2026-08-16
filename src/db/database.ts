import { mkdir, readFile, readdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import Database from "better-sqlite3";

export async function openDatabase(path: string): Promise<Database.Database> {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  const database = new Database(path);
  database.pragma("journal_mode = WAL");
  database.pragma("foreign_keys = ON");
  database.pragma("busy_timeout = 5000");
  database.pragma("synchronous = FULL");
  return database;
}

export async function migrateDatabase(
  database: Database.Database,
  migrationsDirectory: string,
): Promise<void> {
  database.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version TEXT PRIMARY KEY,
      applied_at TEXT NOT NULL
    )
  `);
  const applied = new Set(
    database
      .prepare("SELECT version FROM schema_migrations")
      .all()
      .map((row) => (row as { version: string }).version),
  );
  const files = (await readdir(migrationsDirectory))
    .filter((file) => /^\d+.*\.sql$/u.test(file))
    .sort();

  for (const file of files) {
    if (applied.has(file)) continue;
    const sql = await readFile(join(migrationsDirectory, file), "utf8");
    database.transaction(() => {
      database.exec(sql);
      database
        .prepare("INSERT INTO schema_migrations(version, applied_at) VALUES (?, ?)")
        .run(file, new Date().toISOString());
    })();
  }
}
