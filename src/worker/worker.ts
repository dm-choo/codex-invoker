import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Logger } from "pino";
import type { ProjectConfig } from "../config/schema.js";
import type { ProjectRegistry } from "../config/registry.js";
import type { CodexRunner } from "../codex/types.js";
import { buildCodexPrompt } from "../codex/prompt.js";
import type { Store, ClaimedTask } from "../db/store.js";
import { errorMessage, InvokerError } from "../errors.js";
import type { GitManager, PreparedWorktree } from "../git/git.js";
import type { TaskRecord } from "../types.js";
import type { Validator } from "../validation/validator.js";

export interface WorkerOptions {
  workerId: string;
  tasksDirectory: string;
  leaseDurationMs: number;
  heartbeatIntervalMs: number;
  codexTimeoutMs: number;
  pollIntervalMs: number;
}

function sleep(milliseconds: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const timeout = setTimeout(resolve, milliseconds);
    signal?.addEventListener(
      "abort",
      () => {
        clearTimeout(timeout);
        resolve();
      },
      { once: true },
    );
  });
}

function commitArea(project: ProjectConfig, task: ClaimedTask): string {
  const raw =
    task.context.decision.canonicalOwners[0] ?? project.docsRoot.split("/").at(-1) ?? "docs";
  const sanitized = raw
    .toLowerCase()
    .replace(/[^a-z0-9-]+/gu, "-")
    .replace(/^-+|-+$/gu, "")
    .slice(0, 32);
  return sanitized || "docs";
}

function commitSummary(summary: string): string {
  return summary.replace(/\s+/gu, " ").trim().slice(0, 72) || "apply approved decision";
}

export class Worker {
  constructor(
    private readonly store: Store,
    private readonly registry: ProjectRegistry,
    private readonly git: GitManager,
    private readonly codex: CodexRunner,
    private readonly validator: Validator,
    private readonly logger: Logger,
    private readonly options: WorkerOptions,
  ) {}

  async start(signal?: AbortSignal): Promise<void> {
    await this.withWorkerLease(async () => this.startupReconcile());
    while (!signal?.aborted) {
      const worked = await this.runOnce();
      if (!worked) await sleep(this.options.pollIntervalMs, signal);
    }
  }

  async runOnce(): Promise<boolean> {
    return (
      (await this.withWorkerLease(async () => {
        const reconciled = await this.reconcilePushingTasks();
        const claimed = this.store.claimNextTask(
          this.options.workerId,
          this.options.leaseDurationMs,
        );
        if (!claimed) return reconciled;
        await this.executeClaimed(claimed);
        return true;
      })) ?? false
    );
  }

  private async withWorkerLease<T>(operation: () => Promise<T>): Promise<T | null> {
    const token = this.store.acquireWorkerLease(
      this.options.workerId,
      this.options.leaseDurationMs,
    );
    if (!token) return null;
    const heartbeat = setInterval(() => {
      this.store.heartbeatWorkerLease(this.options.workerId, token, this.options.leaseDurationMs);
    }, this.options.heartbeatIntervalMs);
    heartbeat.unref();
    try {
      return await operation();
    } finally {
      clearInterval(heartbeat);
      this.store.releaseWorkerLease(this.options.workerId, token);
    }
  }

  private async executeClaimed(claimed: ClaimedTask): Promise<void> {
    const { context } = claimed;
    const project = this.registry.get(context.task.projectId);
    const auditDirectory = join(
      this.options.tasksDirectory,
      context.task.id,
      `attempt-${claimed.attempt.attemptNumber}`,
    );
    await mkdir(auditDirectory, { recursive: true, mode: 0o700 });

    let prepared: PreparedWorktree | null = null;
    const heartbeat = setInterval(() => {
      this.store.heartbeatTask(
        context.task.id,
        this.options.workerId,
        this.options.leaseDurationMs,
      );
    }, this.options.heartbeatIntervalMs);
    heartbeat.unref();

    try {
      const mirror = await this.git.ensureMirror(project);
      prepared = await this.git.createWorktree(
        project,
        context.task,
        claimed.attempt.attemptNumber,
        mirror.baseSha,
      );
      this.store.transition(context.task.id, claimed.attempt.id, "preparing", "running", {
        baseSha: prepared.baseSha,
        branchName: prepared.branchName,
        worktreePath: prepared.worktreePath,
      });

      const prompt = buildCodexPrompt(this.store.getTaskContext(context.task.id), project);
      await writeFile(join(auditDirectory, "prompt.txt"), prompt, {
        encoding: "utf8",
        mode: 0o600,
      });
      const codexResponse = await this.codex.run({
        context: this.store.getTaskContext(context.task.id),
        worktreePath: prepared.worktreePath,
        prompt,
        timeoutMs: this.options.codexTimeoutMs,
        auditDirectory,
      });
      this.store.transition(context.task.id, claimed.attempt.id, "running", "validating", {
        ...(codexResponse.threadId ? { codexThreadId: codexResponse.threadId } : {}),
        codexResult: codexResponse.result,
      });

      if (codexResponse.result.status === "action_required") {
        this.store.failTask(
          context.task.id,
          claimed.attempt.id,
          "codex_action_required",
          codexResponse.result.summary,
          "action-required",
          codexResponse.result.unresolved,
        );
        return;
      }

      const validation = await this.validator.validate(
        project,
        context.task.kind,
        prepared.worktreePath,
      );
      await writeFile(
        join(auditDirectory, "validation.json"),
        `${JSON.stringify(validation, null, 2)}\n`,
        {
          encoding: "utf8",
          mode: 0o600,
        },
      );
      this.store.saveAttemptArtifacts(claimed.attempt.id, { validationResult: validation });
      if (!validation.ok) {
        this.store.failTask(
          context.task.id,
          claimed.attempt.id,
          "validation_failed",
          validation.issues.map((issue) => issue.message).join("; "),
        );
        return;
      }

      this.store.transition(context.task.id, claimed.attempt.id, "validating", "committing", {
        validationResult: validation,
      });
      const commitSha = await this.git.commit(
        project,
        prepared.worktreePath,
        validation.changedFiles,
        `docs(${commitArea(project, claimed)}): ${commitSummary(context.decision.summary)}`,
        `Decision: ${context.decision.id}\nTask: ${context.task.id}`,
      );
      this.store.transition(context.task.id, claimed.attempt.id, "committing", "pushing", {
        commitSha,
      });

      if (
        project.pushPolicy.mode !== "direct" ||
        !project.pushPolicy.allowedTaskKinds.includes(context.task.kind)
      ) {
        this.store.failTask(
          context.task.id,
          claimed.attempt.id,
          "push_policy_denied",
          `Project push policy does not allow ${context.task.kind}`,
          "action-required",
          ["Review the orchestrator commit manually."],
        );
        return;
      }

      const remoteBeforePush = await this.git.remoteHead(project);
      if (remoteBeforePush !== prepared.baseSha) {
        this.store.requeueStale(context.task.id, claimed.attempt.id, remoteBeforePush ?? "missing");
        return;
      }

      await this.git.pushCommit(project, commitSha);
      const remoteAfterPush = await this.git.remoteHead(project);
      if (remoteAfterPush !== commitSha) {
        throw new InvokerError(
          "push_reconciliation_failed",
          `remote target is ${remoteAfterPush ?? "missing"}, expected ${commitSha}`,
        );
      }
      this.store.completeTask(context.task.id, claimed.attempt.id, commitSha);
    } catch (error) {
      const current = this.store.getTask(context.task.id);
      const code = error instanceof InvokerError ? error.code : "task_execution_failed";
      const message = errorMessage(error);
      this.logger.error({
        taskId: context.task.id,
        attemptId: claimed.attempt.id,
        code,
        err: error,
      });
      if (current.status === "pushing") {
        const attempt = this.store.getAttempt(claimed.attempt.id);
        if (attempt.commitSha) {
          this.store.markPushingForReconciliation(
            context.task.id,
            claimed.attempt.id,
            attempt.commitSha,
          );
        } else {
          this.store.failTask(context.task.id, claimed.attempt.id, code, message);
        }
      } else if (
        current.status !== "completed" &&
        current.status !== "failed" &&
        current.status !== "action-required" &&
        current.status !== "cancelled" &&
        current.status !== "queued"
      ) {
        this.store.failTask(context.task.id, claimed.attempt.id, code, message);
      }
    } finally {
      clearInterval(heartbeat);
      if (prepared) await this.git.cleanupWorktree(project, prepared.worktreePath);
    }
  }

  async startupReconcile(): Promise<void> {
    const released = this.store.releaseExpiredWorkerLeases();
    if (released > 0) this.logger.warn({ released }, "released expired worker leases");
    for (const task of this.store.listInterruptedTasks()) {
      const project = this.registry.get(task.projectId);
      const attempt =
        task.currentAttempt > 0
          ? this.store.getAttempt(`${task.id}-A${task.currentAttempt}`)
          : null;
      if (attempt) await this.git.cleanupAttempt(project, attempt);
      this.store.requeueInterrupted(task.id, `Task was interrupted in ${task.status}`);
    }
    await this.reconcilePushingTasks();
  }

  private async reconcilePushingTasks(): Promise<boolean> {
    let reconciled = false;
    for (const task of this.store.listPushingTasks()) {
      reconciled = true;
      await this.reconcilePushingTask(task);
    }
    return reconciled;
  }

  private async reconcilePushingTask(task: TaskRecord): Promise<void> {
    const project = this.registry.get(task.projectId);
    const attempt = this.store.getAttempt(`${task.id}-A${task.currentAttempt}`);
    try {
      if (!attempt.commitSha || !task.baseSha) {
        this.store.failTask(
          task.id,
          attempt.id,
          "push_reconciliation_missing_state",
          "Pushing Task is missing base or commit SHA",
          "action-required",
          ["Inspect the mirror and remote branch before retrying."],
        );
        return;
      }
      const remote = await this.git.remoteHead(project);
      if (remote === attempt.commitSha) {
        this.store.completeTask(task.id, attempt.id, attempt.commitSha);
        return;
      }
      if (remote !== task.baseSha) {
        this.store.requeueStale(task.id, attempt.id, remote ?? "missing");
        return;
      }
      if (!(await this.git.commitExists(project, attempt.commitSha))) {
        this.store.failTask(
          task.id,
          attempt.id,
          "push_reconciliation_commit_missing",
          "Recorded orchestrator commit is not present in the mirror",
          "action-required",
          ["Inspect the mirror before retrying."],
        );
        return;
      }
      await this.git.pushCommit(project, attempt.commitSha);
      const afterPush = await this.git.remoteHead(project);
      if (afterPush !== attempt.commitSha) {
        throw new InvokerError(
          "push_reconciliation_failed",
          `remote target is ${afterPush ?? "missing"}, expected ${attempt.commitSha}`,
        );
      }
      this.store.completeTask(task.id, attempt.id, attempt.commitSha);
    } catch (error) {
      this.logger.error({ taskId: task.id, err: error }, "push reconciliation deferred");
    } finally {
      await this.git.cleanupAttempt(project, attempt);
    }
  }
}
