# Codex Invoker Specification v0.2

Status: accepted for Milestone 1 and Milestone 2 implementation

## 1. Purpose

Codex Invoker applies one explicitly approved Decision to a canonical Git repository. It is
not a chat transcript store, a general shell service, or part of Nest. The completed repository
state is the source of truth; SQLite records orchestration state and audit evidence only.

The local loop is:

approved Decision → Task → dedicated mirror → ephemeral worktree → Codex → real diff validation
→ orchestrator commit → stale-head gate → orchestrator push → completed Task.

## 2. Hard separation

- Repository: `~/workspace/codex-invoker`.
- Runtime principal: a dedicated `codex-invoker` OS principal in production.
- Nest may later call the API but is not a runtime dependency and owns no Git, filesystem,
  Codex subprocess, credential, commit, or push privilege.
- codex-home remains a human interactive surface and owns no invoker queue or push credential.
- API ingress and worker are separate processes.
- Milestone 1 binds the API to `127.0.0.1:8787`. Public ingress is forbidden.

## 3. Runtime state

Defaults are outside all project repositories:

```text
~/.local/share/codex-invoker/state.db
~/.local/share/codex-invoker/repositories/<project>.git
~/.local/state/codex-invoker/tasks/<task>/<attempt>/
~/.cache/codex-invoker/worktrees/<project>/<task>/<attempt>/
```

The mirror is initialized/fetched directly from `remoteUrl`. A normal user checkout is never
used as a clone source or worktree parent.

## 4. Project registry

Each registered project defines:

- `remoteUrl`
- `targetBranch`
- `docsRoot`
- per-task-kind allowed and forbidden path globs
- required documentation index directories
- project-specific status vocabulary
- bounded validation commands represented as executable + argument arrays
- push policy
- commit identity

There is no global documentation vocabulary. Unknown projects and task kinds fail closed.

## 5. Decision ingress

Milestone 1 implements:

- `POST /v1/decisions`
- `GET /v1/tasks/:id`
- `POST /v1/tasks/:id/retry`
- `GET /v1/projects/:slug/context`
- `GET /healthz`
- `GET /readyz`

`POST /v1/decisions` accepts only an explicitly approved Decision. It requires an
`Idempotency-Key` header, computes `decisionPayloadHash` from canonical JSON, and atomically
persists one Decision plus one `canonical-doc-update` Task. Reusing the key with the same hash
returns the existing IDs; reusing it with a different hash returns 409.

External authentication, replay windows, and rate limiting are Milestone 3. Until then the API
must remain loopback-only.

## 6. State model

Normal Task states:

```text
queued → preparing → running → validating → committing → pushing → completed
```

Exceptional terminal states are `action-required`, `failed`, and `cancelled`.

Every execution creates a `task_attempts` row. Task and attempt transitions append immutable
`task_events`. A single SQLite worker lease enforces concurrency 1. The worker and active Task
carry heartbeat and lease expiry timestamps.

## 7. Recovery

- Startup releases expired worker leases.
- Interrupted `preparing`, `running`, `validating`, and `committing` Tasks are safely requeued
  after their abandoned worktree is removed.
- A Task left in `pushing` is reconciled against the remote branch:
  - remote equals attempt commit: mark completed;
  - remote equals recorded base: retry the exact orchestrator commit push;
  - remote differs: classify stale and rebuild from the latest head.
- Stale retries are automatic up to each Task's `staleRetryLimit`; exhaustion becomes
  `action-required`.

## 8. Codex contract

The real runner uses `@openai/codex-sdk` server-side. Each Task receives one narrow prompt and
must read `AGENTS.md`, `docs/index.md`, relevant directory indexes, owner documents, and related
ADRs when present.

Technical controls:

- working directory is the ephemeral worktree;
- sandbox mode is workspace-write;
- network access is disabled;
- approval policy is never/escalation is unavailable;
- Git/SSH credential variables, SSH agent sockets, Git prompts, and token variables are removed;
- runtime timeout and abort signal are enforced;
- the linked worktree's Git administrative directory is outside the writable sandbox, preventing
  Codex from staging or committing;
- push is additionally blocked by no network and no Git credentials.

Codex returns structured JSON:

```json
{
  "status": "completed",
  "summary": "...",
  "changed_files": [],
  "validation_commands": [],
  "unresolved": []
}
```

The response is advisory. The filesystem and Git diff are authoritative.

## 9. Git and validation gate

The orchestrator records the fetched target branch SHA before creating the worktree. Validation
collects tracked, deleted, renamed, and untracked paths from real Git state and enforces the
project policy.

For `canonical-doc-update`, validation includes:

- UTF-8 Markdown sanity;
- resolution of relative Markdown links in changed files;
- configured required directories contain `index.md`;
- frontmatter status values use the project's configured vocabulary;
- changed paths do not use legacy/archive names;
- duplicate `canonical_owner` declarations are rejected;
- configured validation commands pass.

Codex output alone can never authorize a commit. A forbidden path, symlink, invalid document,
failed validation command, action-required result, or failed runner produces no commit.

## 10. Commit and push

Only the orchestrator stages and commits validated paths. Commit format:

```text
docs(<area>): <summary>

Decision: DEC-...
Task: TASK-...
```

Immediately before push the orchestrator compares the remote target SHA with the recorded base.
A mismatch is stale and is never blindly pushed. Push policy is project-specific. Milestone 1
permits direct push only for explicitly configured `canonical-doc-update`; all other kinds fail
closed. The final remote SHA must be reconciled before a Task becomes completed.

## 11. Milestone 1 and 2 deliverables

1. TypeScript/Fastify service scaffold
2. typed project registry
3. SQLite schema and migrations
4. Decision/Task/attempt/event persistence
5. SQLite-backed single worker with leases and heartbeats
6. required REST API
7. dedicated mirror and isolated worktree manager
8. real and fake CodexRunner
9. canonical document handler
10. real diff/path and documentation validation
11. stale remote protection and bounded retry
12. orchestrator-owned commit/push and push-success reconciliation
13. startup reconciliation
14. unit and temporary-repository integration tests

## 12. Required tests

Tests may not use `isekai_coach` or another real repository. They create temporary local bare and
working repositories and prove:

- Decision → Task → worktree → fake modification → validation → commit → push → completed;
- idempotent Decision submission and hash conflict;
- forbidden source modification;
- stale base SHA and retry limit;
- Codex `action_required`;
- documentation validation failure;
- failed Codex execution;
- expired lease/startup reconciliation;
- push succeeded before process interruption reconciliation.

## 13. Explicit non-goals

Milestone 1 and 2 do not include MCP, frontend, Custom GPT Actions, asset generation, Redis,
BullMQ, Kubernetes, distributed workers, conversation RAG, vector databases, multi-user auth,
workflow DSLs, arbitrary shell endpoints, or autonomous code merges to main.

The real `isekai_coach` documentation migration starts only after all temporary-repository tests
pass and the user explicitly authorizes project registration and the first production Decision.
