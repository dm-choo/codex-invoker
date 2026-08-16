import { resolve } from "node:path";
import { loadRuntimeConfig } from "./config/runtime.js";
import { migrateDatabase, openDatabase } from "./db/database.js";

const runtime = loadRuntimeConfig();
const database = await openDatabase(runtime.paths.databasePath);
try {
  await migrateDatabase(database, resolve("migrations"));
  console.log(`migrated ${runtime.paths.databasePath}`);
} finally {
  database.close();
}
