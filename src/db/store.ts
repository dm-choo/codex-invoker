import { randomUUID } from "node:crypto";
import type Database from "better-sqlite3";
import { ConflictError, NotFoundError } from "../errors.js";
import { attemptId, decisionId, taskId } from "../ids.js";
import { after, iso, type Clock, systemClock } from "../time.js";
import type {
  CodexResult,
  DecisionInput,
  DecisionRecord,
  TaskAttemptRecord,
  TaskContext,
  TaskEventRecord,
  TaskRecord,
  TaskStatus,
  ValidationResult,
} from "../types.js";

type Row = Record<string, unknown>;

function json<T>(value: unknown): T {
  return JSON.parse(String(value)) as T;
}

function nullableJson<T>(value: unknown): T | null {
  return value === null || value === undefined ? null : json<T>(value);
}

function mapDecision(row: Row): DecisionRecord {
  return {
    id: String(row.id),
    projectId: String(row.project_id),
    source: String(row.source),
    status: "approved",
    summary: String(row.summary),
    rationale: String(row.rationale),
    canonicalOwners: json<string[]>(row.canonical_owners_json),
    relatedDocs: json<string[]>(row.related_docs_json),
    constraints: json<string[]>(row.constraints_json),
    implementationImpact: String(row.implementation_impact),
    ...(row.supersedes_decision_id
      ? { supersedesDecisionId: String(row.supersedes_decision_id) }
      : {}),
    approvedAt: String(row.approved_at),
    idempotencyKey: String(row.idempotency_key),
    decisionPayloadHash: String(row.decision_payload_hash),
    createdAt: String(row.created_at),
  };
}

function mapTask(row: Row): TaskRecord {
  return {
    id: String(row.id),
    decisionId: String(row.decision_id),
    projectId: String(row.project_id),
    kind: "canonical-doc-update",
    status: String(row.status) as TaskStatus,
    currentAttempt: Number(row.current_attempt),
    staleRetryCount: Number(row.stale_retry_count),
    staleRetryLimit: Number(row.stale_retry_limit),
    baseSha: row.base_sha === null ? null : String(row.base_sha),
    finalCommitSha: row.final_commit_sha === null ? null : String(row.final_commit_sha),
    leaseOwner: row.lease_owner === null ? null : String(row.lease_owner),
    leaseExpiresAt: row.lease_expires_at === null ? null : String(row.lease_expires_at),
    heartbeatAt: row.heartbeat_at === null ? null : String(row.heartbeat_at),
    errorCode: row.error_code === null ? null : String(row.error_code),
    errorMessage: row.error_message === null ? null : String(row.error_message),
    actionRequired: nullableJson<string[]>(row.action_required_json),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
    completedAt: row.completed_at === null ? null : String(row.completed_at),
  };
}

function mapAttempt(row: Row): TaskAttemptRecord {
  return {
    id: String(row.id),
    taskId: String(row.task_id),
    attemptNumber: Number(row.attempt_number),
    status: String(row.status),
    workerId: String(row.worker_id),
    baseSha: row.base_sha === null ? null : String(row.base_sha),
    branchName: row.branch_name === null ? null : String(row.branch_name),
    worktreePath: row.worktree_path === null ? null : String(row.worktree_path),
    codexThreadId: row.codex_thread_id === null ? null : String(row.codex_thread_id),
    codexResult: nullableJson<CodexResult>(row.codex_result_json),
    validationResult: nullableJson<ValidationResult>(row.validation_result_json),
    commitSha: row.commit_sha === null ? null : String(row.commit_sha),
    errorCode: row.error_code === null ? null : String(row.error_code),
    errorMessage: row.error_message === null ? null : String(row.error_message),
    startedAt: String(row.started_at),
    finishedAt: row.finished_at === null ? null : String(row.finished_at),
  };
}

function mapEvent(row: Row): TaskEventRecord {
  return {
    id: Number(row.id),
    taskId: String(row.task_id),
    attemptId: row.attempt_id === null ? null : String(row.attempt_id),
    eventType: String(row.event_type),
    payload: json<Record<string, unknown>>(row.payload_json),
    createdAt: String(row.created_at),
  };
}

export interface ClaimedTask {
  context: TaskContext;
  attempt: TaskAttemptRecord;
}

export class Store {
  constructor(
    readonly database: Database.Database,
    private readonly clock: Clock = systemClock,
  ) {}

  createDecisionAndTask(input: {
    decision: DecisionInput;
    idempotencyKey: string;
    decisionPayloadHash: string;
    staleRetryLimit: number;
  }): { decision: DecisionRecord; task: TaskRecord; reused: boolean } {
    return this.database.transaction(() => {
      const existing = this.database
        .prepare("SELECT * FROM decisions WHERE idempotency_key = ?")
        .get(input.idempotencyKey) as Row | undefined;
      if (existing) {
        const decision = mapDecision(existing);
        if (decision.decisionPayloadHash !== input.decisionPayloadHash) {
          throw new ConflictError(
            "idempotency_conflict",
            "Idempotency-Key was already used with a different Decision payload",
          );
        }
        const task = this.getTaskByDecision(decision.id);
        return { decision, task, reused: true };
      }

      if (
        input.decision.supersedesDecisionId &&
        !this.findDecision(input.decision.supersedesDecisionId)
      ) {
        throw new NotFoundError(
          "superseded_decision_not_found",
          `unknown superseded Decision: ${input.decision.supersedesDecisionId}`,
        );
      }

      const now = iso(this.clock);
      const newDecisionId = decisionId(this.clock());
      const newTaskId = taskId(this.clock());
      this.database
        .prepare(`
          INSERT INTO decisions (
            id, project_id, source, status, summary, rationale, canonical_owners_json,
            related_docs_json, constraints_json, implementation_impact,
            supersedes_decision_id, approved_at, idempotency_key, decision_payload_hash, created_at
          ) VALUES (
            @id, @projectId, @source, 'approved', @summary, @rationale, @canonicalOwners,
            @relatedDocs, @constraints, @implementationImpact,
            @supersedesDecisionId, @approvedAt, @idempotencyKey, @decisionPayloadHash, @createdAt
          )
        `)
        .run({
          id: newDecisionId,
          projectId: input.decision.projectId,
          source: input.decision.source,
          summary: input.decision.summary,
          rationale: input.decision.rationale,
          canonicalOwners: JSON.stringify(input.decision.canonicalOwners),
          relatedDocs: JSON.stringify(input.decision.relatedDocs),
          constraints: JSON.stringify(input.decision.constraints),
          implementationImpact: input.decision.implementationImpact,
          supersedesDecisionId: input.decision.supersedesDecisionId ?? null,
          approvedAt: input.decision.approvedAt,
          idempotencyKey: input.idempotencyKey,
          decisionPayloadHash: input.decisionPayloadHash,
          createdAt: now,
        });
      this.database
        .prepare(`
          INSERT INTO tasks (
            id, decision_id, project_id, kind, status, stale_retry_limit, created_at, updated_at
          ) VALUES (?, ?, ?, 'canonical-doc-update', 'queued', ?, ?, ?)
        `)
        .run(newTaskId, newDecisionId, input.decision.projectId, input.staleRetryLimit, now, now);
      this.appendEvent(newTaskId, null, "task.queued", {
        decisionId: newDecisionId,
        projectId: input.decision.projectId,
      });
      return {
        decision: this.getDecision(newDecisionId),
        task: this.getTask(newTaskId),
        reused: false,
      };
    })();
  }

  findDecision(id: string): DecisionRecord | null {
    const row = this.database.prepare("SELECT * FROM decisions WHERE id = ?").get(id) as
      | Row
      | undefined;
    return row ? mapDecision(row) : null;
  }

  getDecision(id: string): DecisionRecord {
    const decision = this.findDecision(id);
    if (!decision) throw new NotFoundError("decision_not_found", `unknown Decision: ${id}`);
    return decision;
  }

  findTask(id: string): TaskRecord | null {
    const row = this.database.prepare("SELECT * FROM tasks WHERE id = ?").get(id) as
      | Row
      | undefined;
    return row ? mapTask(row) : null;
  }

  getTask(id: string): TaskRecord {
    const task = this.findTask(id);
    if (!task) throw new NotFoundError("task_not_found", `unknown Task: ${id}`);
    return task;
  }

  getTaskByDecision(id: string): TaskRecord {
    const row = this.database.prepare("SELECT * FROM tasks WHERE decision_id = ?").get(id) as
      | Row
      | undefined;
    if (!row) throw new NotFoundError("task_not_found", `Task missing for Decision: ${id}`);
    return mapTask(row);
  }

  getTaskContext(id: string): TaskContext {
    const task = this.getTask(id);
    return { task, decision: this.getDecision(task.decisionId) };
  }

  listAttempts(task: string): TaskAttemptRecord[] {
    return (
      this.database
        .prepare("SELECT * FROM task_attempts WHERE task_id = ? ORDER BY attempt_number")
        .all(task) as Row[]
    ).map(mapAttempt);
  }

  getAttempt(id: string): TaskAttemptRecord {
    const row = this.database.prepare("SELECT * FROM task_attempts WHERE id = ?").get(id) as
      | Row
      | undefined;
    if (!row) throw new NotFoundError("attempt_not_found", `unknown attempt: ${id}`);
    return mapAttempt(row);
  }

  listEvents(task: string): TaskEventRecord[] {
    return (
      this.database
        .prepare("SELECT * FROM task_events WHERE task_id = ? ORDER BY id")
        .all(task) as Row[]
    ).map(mapEvent);
  }

  appendEvent(
    task: string,
    attempt: string | null,
    eventType: string,
    payload: Record<string, unknown> = {},
  ): void {
    this.database
      .prepare(
        "INSERT INTO task_events(task_id, attempt_id, event_type, payload_json, created_at) VALUES (?, ?, ?, ?, ?)",
      )
      .run(task, attempt, eventType, JSON.stringify(payload), iso(this.clock));
  }

  acquireWorkerLease(workerId: string, durationMs: number): string | null {
    const now = iso(this.clock);
    const token = randomUUID();
    const result = this.database
      .prepare(`
        INSERT INTO worker_leases (
          lease_name, worker_id, lease_token, acquired_at, heartbeat_at, expires_at
        ) VALUES ('single-worker', @workerId, @token, @now, @now, @expiresAt)
        ON CONFLICT(lease_name) DO UPDATE SET
          worker_id = excluded.worker_id,
          lease_token = excluded.lease_token,
          acquired_at = excluded.acquired_at,
          heartbeat_at = excluded.heartbeat_at,
          expires_at = excluded.expires_at
        WHERE worker_leases.expires_at <= @now OR worker_leases.worker_id = @workerId
      `)
      .run({ workerId, token, now, expiresAt: after(this.clock, durationMs) });
    return result.changes === 1 ? token : null;
  }

  heartbeatWorkerLease(workerId: string, token: string, durationMs: number): boolean {
    const now = iso(this.clock);
    const result = this.database
      .prepare(`
        UPDATE worker_leases
        SET heartbeat_at = ?, expires_at = ?
        WHERE lease_name = 'single-worker' AND worker_id = ? AND lease_token = ? AND expires_at > ?
      `)
      .run(now, after(this.clock, durationMs), workerId, token, now);
    return result.changes === 1;
  }

  releaseWorkerLease(workerId: string, token: string): void {
    this.database
      .prepare(
        "DELETE FROM worker_leases WHERE lease_name = 'single-worker' AND worker_id = ? AND lease_token = ?",
      )
      .run(workerId, token);
  }

  releaseExpiredWorkerLeases(): number {
    return this.database
      .prepare("DELETE FROM worker_leases WHERE expires_at <= ?")
      .run(iso(this.clock)).changes;
  }

  claimNextTask(workerId: string, leaseDurationMs: number): ClaimedTask | null {
    return this.database.transaction(() => {
      const row = this.database
        .prepare("SELECT id FROM tasks WHERE status = 'queued' ORDER BY created_at, id LIMIT 1")
        .get() as { id: string } | undefined;
      if (!row) return null;
      const task = this.getTask(row.id);
      const attemptNumber = task.currentAttempt + 1;
      const newAttemptId = attemptId(task.id, attemptNumber);
      const now = iso(this.clock);
      const updated = this.database
        .prepare(`
          UPDATE tasks SET
            status = 'preparing', current_attempt = ?, lease_owner = ?,
            lease_expires_at = ?, heartbeat_at = ?, updated_at = ?,
            error_code = NULL, error_message = NULL, action_required_json = NULL
          WHERE id = ? AND status = 'queued'
        `)
        .run(attemptNumber, workerId, after(this.clock, leaseDurationMs), now, now, task.id);
      if (updated.changes !== 1) return null;
      this.database
        .prepare(`
          INSERT INTO task_attempts (
            id, task_id, attempt_number, status, worker_id, started_at
          ) VALUES (?, ?, ?, 'preparing', ?, ?)
        `)
        .run(newAttemptId, task.id, attemptNumber, workerId, now);
      this.appendEvent(task.id, newAttemptId, "task.preparing", { attemptNumber, workerId });
      return {
        context: this.getTaskContext(task.id),
        attempt: this.getAttempt(newAttemptId),
      };
    })();
  }

  heartbeatTask(task: string, workerId: string, durationMs: number): boolean {
    const now = iso(this.clock);
    const result = this.database
      .prepare(`
        UPDATE tasks SET heartbeat_at = ?, lease_expires_at = ?, updated_at = ?
        WHERE id = ? AND lease_owner = ? AND status NOT IN ('completed', 'action-required', 'failed', 'cancelled')
      `)
      .run(now, after(this.clock, durationMs), now, task, workerId);
    return result.changes === 1;
  }

  transition(
    taskIdValue: string,
    attempt: string,
    expected: TaskStatus,
    next: TaskStatus,
    fields: {
      baseSha?: string;
      branchName?: string;
      worktreePath?: string;
      codexThreadId?: string;
      codexResult?: CodexResult;
      validationResult?: ValidationResult;
      commitSha?: string;
    } = {},
  ): void {
    this.database.transaction(() => {
      const now = iso(this.clock);
      const result = this.database
        .prepare(`UPDATE tasks SET status = ?, base_sha = COALESCE(?, base_sha), updated_at = ?
                 WHERE id = ? AND status = ?`)
        .run(next, fields.baseSha ?? null, now, taskIdValue, expected);
      if (result.changes !== 1) {
        throw new ConflictError(
          "invalid_task_transition",
          `Task ${taskIdValue} is not in expected state ${expected}`,
        );
      }
      this.database
        .prepare(`
          UPDATE task_attempts SET
            status = ?, base_sha = COALESCE(?, base_sha),
            branch_name = COALESCE(?, branch_name), worktree_path = COALESCE(?, worktree_path),
            codex_thread_id = COALESCE(?, codex_thread_id),
            codex_result_json = COALESCE(?, codex_result_json),
            validation_result_json = COALESCE(?, validation_result_json),
            commit_sha = COALESCE(?, commit_sha)
          WHERE id = ?
        `)
        .run(
          next,
          fields.baseSha ?? null,
          fields.branchName ?? null,
          fields.worktreePath ?? null,
          fields.codexThreadId ?? null,
          fields.codexResult ? JSON.stringify(fields.codexResult) : null,
          fields.validationResult ? JSON.stringify(fields.validationResult) : null,
          fields.commitSha ?? null,
          attempt,
        );
      this.appendEvent(taskIdValue, attempt, `task.${next}`, {
        ...(fields.baseSha ? { baseSha: fields.baseSha } : {}),
        ...(fields.commitSha ? { commitSha: fields.commitSha } : {}),
      });
    })();
  }

  saveAttemptArtifacts(
    attempt: string,
    fields: {
      codexThreadId?: string;
      codexResult?: CodexResult;
      validationResult?: ValidationResult;
      commitSha?: string;
    },
  ): void {
    this.database
      .prepare(`
        UPDATE task_attempts SET
          codex_thread_id = COALESCE(?, codex_thread_id),
          codex_result_json = COALESCE(?, codex_result_json),
          validation_result_json = COALESCE(?, validation_result_json),
          commit_sha = COALESCE(?, commit_sha)
        WHERE id = ?
      `)
      .run(
        fields.codexThreadId ?? null,
        fields.codexResult ? JSON.stringify(fields.codexResult) : null,
        fields.validationResult ? JSON.stringify(fields.validationResult) : null,
        fields.commitSha ?? null,
        attempt,
      );
  }

  completeTask(task: string, attempt: string, commitSha: string): void {
    this.database.transaction(() => {
      const now = iso(this.clock);
      this.database
        .prepare(`
          UPDATE tasks SET status = 'completed', final_commit_sha = ?, completed_at = ?,
            updated_at = ?, lease_owner = NULL, lease_expires_at = NULL
          WHERE id = ? AND status = 'pushing'
        `)
        .run(commitSha, now, now, task);
      this.database
        .prepare(
          "UPDATE task_attempts SET status = 'completed', commit_sha = ?, finished_at = ? WHERE id = ?",
        )
        .run(commitSha, now, attempt);
      this.appendEvent(task, attempt, "task.completed", { commitSha });
    })();
  }

  failTask(
    task: string,
    attempt: string,
    code: string,
    message: string,
    status: "failed" | "action-required" = "failed",
    unresolved: string[] = [],
  ): void {
    this.database.transaction(() => {
      const now = iso(this.clock);
      this.database
        .prepare(`
          UPDATE tasks SET status = ?, error_code = ?, error_message = ?,
            action_required_json = ?, updated_at = ?, lease_owner = NULL, lease_expires_at = NULL
          WHERE id = ?
        `)
        .run(
          status,
          code,
          message,
          status === "action-required" ? JSON.stringify(unresolved) : null,
          now,
          task,
        );
      this.database
        .prepare(`
          UPDATE task_attempts SET status = ?, error_code = ?, error_message = ?, finished_at = ?
          WHERE id = ?
        `)
        .run(status, code, message, now, attempt);
      this.appendEvent(task, attempt, `task.${status}`, { code, message, unresolved });
    })();
  }

  requeueStale(task: string, attempt: string, remoteSha: string): "queued" | "action-required" {
    return this.database.transaction(() => {
      const current = this.getTask(task);
      const nextCount = current.staleRetryCount + 1;
      const now = iso(this.clock);
      const exhausted = nextCount > current.staleRetryLimit;
      const status = exhausted ? "action-required" : "queued";
      this.database
        .prepare(`
          UPDATE tasks SET status = ?, stale_retry_count = ?, error_code = ?, error_message = ?,
            action_required_json = ?, base_sha = NULL, updated_at = ?,
            lease_owner = NULL, lease_expires_at = NULL
          WHERE id = ?
        `)
        .run(
          status,
          nextCount,
          "stale_remote_head",
          `remote target moved to ${remoteSha}`,
          exhausted
            ? JSON.stringify(["Remote head changed too many times; manual review required."])
            : null,
          now,
          task,
        );
      this.database
        .prepare(`
          UPDATE task_attempts SET status = 'stale', error_code = 'stale_remote_head',
            error_message = ?, finished_at = ? WHERE id = ?
        `)
        .run(`remote target moved to ${remoteSha}`, now, attempt);
      this.appendEvent(task, attempt, exhausted ? "task.action-required" : "task.stale-requeued", {
        remoteSha,
        staleRetryCount: nextCount,
        staleRetryLimit: current.staleRetryLimit,
      });
      return status;
    })();
  }

  retryTask(id: string): TaskRecord {
    return this.database.transaction(() => {
      const task = this.getTask(id);
      if (task.status !== "failed" && task.status !== "action-required") {
        throw new ConflictError(
          "task_not_retryable",
          `Task ${id} cannot be retried from state ${task.status}`,
        );
      }
      const now = iso(this.clock);
      this.database
        .prepare(`
          UPDATE tasks SET status = 'queued', error_code = NULL, error_message = NULL,
            action_required_json = NULL, base_sha = NULL, final_commit_sha = NULL,
            lease_owner = NULL, lease_expires_at = NULL, heartbeat_at = NULL,
            updated_at = ?, completed_at = NULL
          WHERE id = ?
        `)
        .run(now, id);
      this.appendEvent(id, null, "task.retried", { previousStatus: task.status });
      return this.getTask(id);
    })();
  }

  listInterruptedTasks(now = iso(this.clock)): TaskRecord[] {
    return (
      this.database
        .prepare(`
          SELECT * FROM tasks
          WHERE status IN ('preparing', 'running', 'validating', 'committing')
            AND (lease_expires_at IS NULL OR lease_expires_at <= ?)
          ORDER BY created_at
        `)
        .all(now) as Row[]
    ).map(mapTask);
  }

  listPushingTasks(): TaskRecord[] {
    return (
      this.database.prepare("SELECT * FROM tasks WHERE status = 'pushing'").all() as Row[]
    ).map(mapTask);
  }

  requeueInterrupted(task: string, reason: string): void {
    this.database.transaction(() => {
      const current = this.getTask(task);
      const now = iso(this.clock);
      this.database
        .prepare(`
          UPDATE tasks SET status = 'queued', base_sha = NULL, lease_owner = NULL,
            lease_expires_at = NULL, heartbeat_at = NULL, error_code = ?, error_message = ?,
            updated_at = ? WHERE id = ?
        `)
        .run("startup_reconciliation", reason, now, task);
      if (current.currentAttempt > 0) {
        const id = attemptId(task, current.currentAttempt);
        this.database
          .prepare(`
            UPDATE task_attempts SET status = 'interrupted', error_code = 'startup_reconciliation',
              error_message = ?, finished_at = ? WHERE id = ? AND finished_at IS NULL
          `)
          .run(reason, now, id);
      }
      this.appendEvent(task, null, "task.startup-requeued", { reason });
    })();
  }

  markPushingForReconciliation(task: string, attempt: string, commitSha: string): void {
    this.database.transaction(() => {
      const now = iso(this.clock);
      this.database
        .prepare("UPDATE tasks SET status = 'pushing', updated_at = ? WHERE id = ?")
        .run(now, task);
      this.database
        .prepare("UPDATE task_attempts SET status = 'pushing', commit_sha = ? WHERE id = ?")
        .run(commitSha, attempt);
      this.appendEvent(task, attempt, "task.push-reconciliation-required", { commitSha });
    })();
  }
}
