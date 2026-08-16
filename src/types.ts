export const taskKinds = ["canonical-doc-update"] as const;
export type TaskKind = (typeof taskKinds)[number];

export const taskStatuses = [
  "queued",
  "preparing",
  "running",
  "validating",
  "committing",
  "pushing",
  "completed",
  "action-required",
  "failed",
  "cancelled",
] as const;
export type TaskStatus = (typeof taskStatuses)[number];

export interface DecisionInput {
  projectId: string;
  source: string;
  status: "approved";
  summary: string;
  rationale: string;
  canonicalOwners: string[];
  relatedDocs: string[];
  constraints: string[];
  implementationImpact: string;
  supersedesDecisionId?: string;
  approvedAt: string;
}

export interface DecisionRecord extends DecisionInput {
  id: string;
  idempotencyKey: string;
  decisionPayloadHash: string;
  createdAt: string;
}

export interface TaskRecord {
  id: string;
  decisionId: string;
  projectId: string;
  kind: TaskKind;
  status: TaskStatus;
  currentAttempt: number;
  staleRetryCount: number;
  staleRetryLimit: number;
  baseSha: string | null;
  finalCommitSha: string | null;
  leaseOwner: string | null;
  leaseExpiresAt: string | null;
  heartbeatAt: string | null;
  errorCode: string | null;
  errorMessage: string | null;
  actionRequired: string[] | null;
  createdAt: string;
  updatedAt: string;
  completedAt: string | null;
}

export interface TaskAttemptRecord {
  id: string;
  taskId: string;
  attemptNumber: number;
  status: string;
  workerId: string;
  baseSha: string | null;
  branchName: string | null;
  worktreePath: string | null;
  codexThreadId: string | null;
  codexResult: CodexResult | null;
  validationResult: ValidationResult | null;
  commitSha: string | null;
  errorCode: string | null;
  errorMessage: string | null;
  startedAt: string;
  finishedAt: string | null;
}

export interface TaskEventRecord {
  id: number;
  taskId: string;
  attemptId: string | null;
  eventType: string;
  payload: Record<string, unknown>;
  createdAt: string;
}

export interface CodexResult {
  status: "completed" | "action_required";
  summary: string;
  changed_files: string[];
  validation_commands: string[];
  unresolved: string[];
}

export interface ValidationIssue {
  code: string;
  message: string;
  path?: string;
}

export interface ValidationResult {
  ok: boolean;
  changedFiles: string[];
  issues: ValidationIssue[];
  commands: Array<{
    executable: string;
    args: string[];
    exitCode: number;
    stdout: string;
    stderr: string;
  }>;
}

export interface TaskContext {
  task: TaskRecord;
  decision: DecisionRecord;
}
