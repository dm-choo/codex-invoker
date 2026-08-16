import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { execa } from "execa";
import pino from "pino";
import { buildApi } from "../../src/api/server.js";
import { FakeCodexRunner } from "../../src/codex/fake-runner.js";
import type { CodexRunRequest, CodexRunResponse } from "../../src/codex/types.js";
import { ProjectRegistry } from "../../src/config/registry.js";
import { projectSchema, type ProjectConfig } from "../../src/config/schema.js";
import { migrateDatabase, openDatabase } from "../../src/db/database.js";
import { Store } from "../../src/db/store.js";
import { GitManager } from "../../src/git/git.js";
import { Validator } from "../../src/validation/validator.js";
import { Worker } from "../../src/worker/worker.js";

export interface RepositoryFixture {
  root: string;
  remote: string;
  seed: string;
}

export interface Harness extends RepositoryFixture {
  project: ProjectConfig;
  registry: ProjectRegistry;
  database: Awaited<ReturnType<typeof openDatabase>>;
  store: Store;
  gitManager: GitManager;
  runner: FakeCodexRunner;
  validator: Validator;
  worker: Worker;
  api: ReturnType<typeof buildApi>;
  cleanup(): Promise<void>;
}

export type FakeImplementation = (
  request: CodexRunRequest,
  repository: RepositoryFixture,
) => Promise<CodexRunResponse> | CodexRunResponse;

async function git(cwd: string, args: string[]): Promise<string> {
  return (await execa("git", args, { cwd, env: { ...process.env, GIT_TERMINAL_PROMPT: "0" } }))
    .stdout;
}

export async function createRepositoryFixture(): Promise<RepositoryFixture> {
  const root = await mkdtemp(join(tmpdir(), "codex-invoker-test-"));
  const remote = join(root, "remote.git");
  const seed = join(root, "seed");
  await mkdir(seed, { recursive: true });
  await git(seed, ["init", "-b", "main"]);
  await git(seed, ["config", "user.name", "Test Author"]);
  await git(seed, ["config", "user.email", "test@example.invalid"]);
  await mkdir(join(seed, "docs", "adr"), { recursive: true });
  await mkdir(join(seed, "src"), { recursive: true });
  await writeFile(join(seed, "AGENTS.md"), "# Test repository\n", "utf8");
  await writeFile(join(seed, "docs", "index.md"), "# Documentation\n\n[Rules](rules.md)\n", "utf8");
  await writeFile(join(seed, "docs", "adr", "index.md"), "# ADR index\n", "utf8");
  await writeFile(
    join(seed, "docs", "rules.md"),
    "---\nstatus: accepted\ncanonical_owner: rules\n---\n\n# Rules\n\nInitial.\n",
    "utf8",
  );
  await writeFile(join(seed, "src", "app.ts"), "export const value = 1;\n", "utf8");
  await git(seed, ["add", "."]);
  await git(seed, ["commit", "-m", "initial"]);
  await git(root, ["init", "--bare", remote]);
  await git(seed, ["remote", "add", "origin", remote]);
  await git(seed, ["push", "-u", "origin", "main"]);
  return { root, remote, seed };
}

export async function advanceRemote(
  fixture: RepositoryFixture,
  file = "docs/concurrent.md",
): Promise<string> {
  await writeFile(join(fixture.seed, file), `# Concurrent\n\n${Date.now()}\n`, "utf8");
  await git(fixture.seed, ["add", file]);
  await git(fixture.seed, ["commit", "-m", "concurrent update"]);
  await git(fixture.seed, ["push", "origin", "main"]);
  return (await git(fixture.seed, ["rev-parse", "HEAD"])).trim();
}

export async function createHarness(
  implementation: FakeImplementation,
  options: { staleRetryLimit?: number; pushMode?: "disabled" | "direct" } = {},
): Promise<Harness> {
  const repository = await createRepositoryFixture();
  const data = join(repository.root, "state");
  const cache = join(repository.root, "cache");
  const project = projectSchema.parse({
    slug: "test-project",
    remoteUrl: repository.remote,
    targetBranch: "main",
    docsRoot: "docs",
    taskPolicies: {
      "canonical-doc-update": {
        allowedPaths: ["docs/**"],
        forbiddenPaths: ["src/**", "public/**", "package.json"],
      },
    },
    requiredIndexDirectories: ["docs", "docs/adr"],
    statusVocabulary: ["accepted", "under-validation", "provisional", "deferred"],
    validationCommands: [],
    pushPolicy: {
      mode: options.pushMode ?? "direct",
      allowedTaskKinds: ["canonical-doc-update"],
    },
    commitIdentity: { name: "Codex Invoker Test", email: "invoker@example.invalid" },
    staleRetryLimit: options.staleRetryLimit ?? 2,
  });
  const registry = new ProjectRegistry([project]);
  const database = await openDatabase(join(data, "state.db"));
  await migrateDatabase(database, resolve("migrations"));
  const store = new Store(database);
  const gitManager = new GitManager(join(data, "repositories"), join(cache, "worktrees"));
  const runner = new FakeCodexRunner((request) => implementation(request, repository));
  const validator = new Validator(gitManager);
  const logger = pino({ level: "silent" });
  const worker = new Worker(store, registry, gitManager, runner, validator, logger, {
    workerId: "test-worker",
    tasksDirectory: join(repository.root, "task-logs"),
    leaseDurationMs: 10_000,
    heartbeatIntervalMs: 1_000,
    codexTimeoutMs: 10_000,
    pollIntervalMs: 10,
  });
  const api = buildApi({ store, registry });
  return {
    ...repository,
    project,
    registry,
    database,
    store,
    gitManager,
    runner,
    validator,
    worker,
    api,
    async cleanup() {
      await api.close();
      database.close();
      await rm(repository.root, { recursive: true, force: true });
    },
  };
}

export function approvedDecision(overrides: Record<string, unknown> = {}) {
  return {
    projectId: "test-project",
    source: "test-suite",
    status: "approved",
    summary: "Clarify the canonical rule",
    rationale: "The approved contract must be explicit.",
    canonicalOwners: ["rules"],
    relatedDocs: ["docs/rules.md"],
    constraints: ["Do not change source code."],
    implementationImpact: "Documentation only.",
    approvedAt: "2026-08-16T00:00:00.000Z",
    ...overrides,
  };
}

export async function submitDecision(
  harness: Harness,
  key = "test-idempotency-key-0001",
  body = approvedDecision(),
) {
  const response = await harness.api.inject({
    method: "POST",
    url: "/v1/decisions",
    headers: { "idempotency-key": key },
    payload: body,
  });
  return { response, body: response.json() as { decisionId: string; taskId: string } };
}

export async function remoteHead(fixture: RepositoryFixture): Promise<string> {
  return (await git(fixture.remote, ["rev-parse", "refs/heads/main"])).trim();
}

export async function remoteFile(fixture: RepositoryFixture, path: string): Promise<string> {
  return git(fixture.remote, ["show", `refs/heads/main:${path}`]);
}
