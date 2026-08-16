import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  advanceRemote,
  createHarness,
  remoteFile,
  remoteHead,
  submitDecision,
} from "../helpers/harness.js";

const completedResult = {
  status: "completed" as const,
  summary: "Applied the approved Decision.",
  changed_files: ["docs/rules.md"],
  validation_commands: [],
  unresolved: [],
};

describe("canonical document pipeline", () => {
  it("submits a Decision, validates a real diff, commits, pushes, and completes", async () => {
    const harness = await createHarness(async (request) => {
      await writeFile(
        join(request.worktreePath, "docs", "rules.md"),
        "---\nstatus: accepted\ncanonical_owner: rules\n---\n\n# Rules\n\nApproved.\n",
        "utf8",
      );
      return { result: completedResult, threadId: "fake-thread-1" };
    });
    try {
      const submitted = await submitDecision(harness);
      expect(submitted.response.statusCode).toBe(201);
      expect(await harness.worker.runOnce()).toBe(true);

      const task = harness.store.getTask(submitted.body.taskId);
      expect(task.status).toBe("completed");
      expect(task.finalCommitSha).toBe(await remoteHead(harness));
      expect(await remoteFile(harness, "docs/rules.md")).toContain("Approved.");
      expect(harness.runner.requests[0]?.worktreePath).toContain("cache/worktrees/test-project");
      expect(harness.runner.requests[0]?.worktreePath).not.toContain("/seed");
      const attempts = harness.store.listAttempts(task.id);
      expect(attempts).toHaveLength(1);
      expect(attempts[0]).toMatchObject({ status: "completed", codexThreadId: "fake-thread-1" });
    } finally {
      await harness.cleanup();
    }
  });

  it("rejects a forbidden source-code modification without committing", async () => {
    const harness = await createHarness(async (request) => {
      await writeFile(join(request.worktreePath, "src", "app.ts"), "export const value = 2;\n");
      return { result: completedResult, threadId: null };
    });
    try {
      const before = await remoteHead(harness);
      const submitted = await submitDecision(harness, "forbidden-path-key-001");
      await harness.worker.runOnce();
      expect(harness.store.getTask(submitted.body.taskId)).toMatchObject({
        status: "failed",
        errorCode: "validation_failed",
      });
      expect(await remoteHead(harness)).toBe(before);
      expect(
        harness.store.listAttempts(submitted.body.taskId)[0]?.validationResult?.issues,
      ).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ code: "forbidden_path", path: "src/app.ts" }),
        ]),
      );
    } finally {
      await harness.cleanup();
    }
  });

  it("fails broken relative Markdown links without a commit", async () => {
    const harness = await createHarness(async (request) => {
      await writeFile(
        join(request.worktreePath, "docs", "rules.md"),
        "---\nstatus: accepted\ncanonical_owner: rules\n---\n\n# Rules\n\n[Missing](missing.md)\n",
      );
      return { result: completedResult, threadId: null };
    });
    try {
      const before = await remoteHead(harness);
      const submitted = await submitDecision(harness, "broken-link-key-0001");
      await harness.worker.runOnce();
      expect(harness.store.getTask(submitted.body.taskId).status).toBe("failed");
      expect(await remoteHead(harness)).toBe(before);
      expect(
        harness.store.listAttempts(submitted.body.taskId)[0]?.validationResult?.issues,
      ).toEqual(
        expect.arrayContaining([expect.objectContaining({ code: "broken_relative_link" })]),
      );
    } finally {
      await harness.cleanup();
    }
  });

  it("stops with action-required when Codex reports a contract conflict", async () => {
    const harness = await createHarness(async () => ({
      result: {
        status: "action_required",
        summary: "An accepted ADR conflicts with the Decision.",
        changed_files: [],
        validation_commands: [],
        unresolved: ["Choose which accepted contract should win."],
      },
      threadId: "conflict-thread",
    }));
    try {
      const before = await remoteHead(harness);
      const submitted = await submitDecision(harness, "action-required-key-1");
      await harness.worker.runOnce();
      expect(harness.store.getTask(submitted.body.taskId)).toMatchObject({
        status: "action-required",
        errorCode: "codex_action_required",
        actionRequired: ["Choose which accepted contract should win."],
      });
      expect(await remoteHead(harness)).toBe(before);
    } finally {
      await harness.cleanup();
    }
  });

  it("records a failed Codex execution and allows an explicit retry", async () => {
    const harness = await createHarness(async () => {
      throw new Error("controlled runner failure");
    });
    try {
      const submitted = await submitDecision(harness, "runner-failure-key-01");
      await harness.worker.runOnce();
      expect(harness.store.getTask(submitted.body.taskId)).toMatchObject({
        status: "failed",
        errorCode: "task_execution_failed",
      });
      const retry = await harness.api.inject({
        method: "POST",
        url: `/v1/tasks/${submitted.body.taskId}/retry`,
      });
      expect(retry.statusCode).toBe(202);
      expect(harness.store.getTask(submitted.body.taskId).status).toBe("queued");
    } finally {
      await harness.cleanup();
    }
  });

  it("rebuilds from the latest remote head after a stale attempt", async () => {
    let run = 0;
    const harness = await createHarness(async (request, repository) => {
      run += 1;
      await writeFile(
        join(request.worktreePath, "docs", "rules.md"),
        "---\nstatus: accepted\ncanonical_owner: rules\n---\n\n# Rules\n\nApproved after retry.\n",
      );
      if (run === 1) await advanceRemote(repository);
      return { result: completedResult, threadId: `stale-thread-${run}` };
    });
    try {
      const submitted = await submitDecision(harness, "stale-retry-key-0001");
      await harness.worker.runOnce();
      expect(harness.store.getTask(submitted.body.taskId)).toMatchObject({
        status: "queued",
        staleRetryCount: 1,
      });
      await harness.worker.runOnce();
      expect(harness.store.getTask(submitted.body.taskId)).toMatchObject({
        status: "completed",
        staleRetryCount: 1,
        currentAttempt: 2,
      });
      expect(
        harness.store.listAttempts(submitted.body.taskId).map((attempt) => attempt.status),
      ).toEqual(["stale", "completed"]);
      expect(await remoteFile(harness, "docs/concurrent.md")).toContain("Concurrent");
    } finally {
      await harness.cleanup();
    }
  });

  it("requires action when the stale retry limit is exhausted", async () => {
    const harness = await createHarness(
      async (request, repository) => {
        await writeFile(
          join(request.worktreePath, "docs", "rules.md"),
          "---\nstatus: accepted\ncanonical_owner: rules\n---\n\n# Rules\n\nStale.\n",
        );
        await advanceRemote(repository);
        return { result: completedResult, threadId: null };
      },
      { staleRetryLimit: 0 },
    );
    try {
      const submitted = await submitDecision(harness, "stale-limit-key-00001");
      await harness.worker.runOnce();
      expect(harness.store.getTask(submitted.body.taskId)).toMatchObject({
        status: "action-required",
        errorCode: "stale_remote_head",
        staleRetryCount: 1,
      });
    } finally {
      await harness.cleanup();
    }
  });

  it("reconciles a push that succeeded before completion was persisted", async () => {
    const harness = await createHarness(async (request) => {
      await writeFile(
        join(request.worktreePath, "docs", "rules.md"),
        "---\nstatus: accepted\ncanonical_owner: rules\n---\n\n# Rules\n\nReconciled.\n",
      );
      return { result: completedResult, threadId: null };
    });
    try {
      const submitted = await submitDecision(harness, "push-reconcile-key-01");
      const completion = vi.spyOn(harness.store, "completeTask").mockImplementationOnce(() => {
        throw new Error("simulated crash after push");
      });
      await harness.worker.runOnce();
      completion.mockRestore();
      const interrupted = harness.store.getTask(submitted.body.taskId);
      expect(interrupted.status).toBe("pushing");
      expect(await remoteHead(harness)).toBe(
        harness.store.listAttempts(interrupted.id)[0]?.commitSha,
      );

      await harness.worker.startupReconcile();
      expect(harness.store.getTask(submitted.body.taskId).status).toBe("completed");
    } finally {
      await harness.cleanup();
    }
  });

  it("requeues an expired in-flight task during startup reconciliation", async () => {
    const harness = await createHarness(async () => ({ result: completedResult, threadId: null }));
    try {
      const submitted = await submitDecision(harness, "startup-reconcile-key");
      const claimed = harness.store.claimNextTask("dead-worker", 10_000);
      expect(claimed).not.toBeNull();
      harness.store.transition(
        submitted.body.taskId,
        claimed?.attempt.id ?? "missing",
        "preparing",
        "running",
      );
      harness.database
        .prepare("UPDATE tasks SET lease_expires_at = '2000-01-01T00:00:00.000Z' WHERE id = ?")
        .run(submitted.body.taskId);
      await harness.worker.startupReconcile();
      expect(harness.store.getTask(submitted.body.taskId).status).toBe("queued");
      expect(harness.store.listAttempts(submitted.body.taskId)[0]?.status).toBe("interrupted");
    } finally {
      await harness.cleanup();
    }
  });
});
