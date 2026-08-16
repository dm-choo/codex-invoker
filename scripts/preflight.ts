import { constants } from "node:fs";
import { access, mkdir, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { resolve } from "node:path";
import { execa } from "execa";
import { ProjectRegistry } from "../src/config/registry.js";
import { loadRuntimeConfig } from "../src/config/runtime.js";
import {
  codexEnvironment,
  containsForbiddenCredentialEnvironment,
} from "../src/security/environment.js";

function argument(name: string): string | undefined {
  const index = process.argv.indexOf(name);
  return index >= 0 ? process.argv[index + 1] : undefined;
}

const configArgument = argument("--config");
const environment = {
  ...process.env,
  ...(configArgument ? { CODEX_INVOKER_PROJECTS: resolve(configArgument) } : {}),
};
const runtime = loadRuntimeConfig(environment);
const registry = await ProjectRegistry.load(runtime.projectConfigPath);
for (const path of [
  runtime.paths.dataDir,
  runtime.paths.stateDir,
  runtime.paths.cacheDir,
  runtime.paths.repositoriesDir,
  runtime.paths.tasksDir,
  runtime.paths.worktreesDir,
]) {
  await mkdir(path, { recursive: true, mode: 0o700 });
  const metadata = await stat(path);
  if ((metadata.mode & 0o077) !== 0) {
    throw new Error(`runtime directory must not be group/world accessible: ${path}`);
  }
}

await execa("git", ["--version"]);
await execa("bwrap", ["--version"]);
if (runtime.codexPath) await access(runtime.codexPath, constants.X_OK);

const childEnvironment = codexEnvironment({
  home: homedir(),
  ...(runtime.codexHome ? { codexHome: runtime.codexHome } : {}),
  processPath: process.execPath,
});
if (containsForbiddenCredentialEnvironment(childEnvironment)) {
  throw new Error("Codex child environment contains a forbidden credential variable");
}
if (
  process.env.CODEX_INVOKER_REQUIRE_DEDICATED_USER === "1" &&
  process.env.USER !== "codex-invoker"
) {
  throw new Error("production preflight requires the codex-invoker OS principal");
}

console.log(
  JSON.stringify(
    {
      status: "pass",
      host: runtime.host,
      projectCount: registry.projects.size,
      principal: process.env.USER ?? process.getuid?.(),
      databasePath: runtime.paths.databasePath,
      repositoriesDir: runtime.paths.repositoriesDir,
      worktreesDir: runtime.paths.worktreesDir,
      credentialEnvironment: "stripped",
      networkBoundary: "Codex workspace-write network_access=false",
    },
    null,
    2,
  ),
);
