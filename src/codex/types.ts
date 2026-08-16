import type { CodexResult, TaskContext } from "../types.js";

export interface CodexRunRequest {
  context: TaskContext;
  worktreePath: string;
  prompt: string;
  timeoutMs: number;
  auditDirectory: string;
}

export interface CodexRunResponse {
  result: CodexResult;
  threadId: string | null;
}

export interface CodexRunner {
  run(request: CodexRunRequest): Promise<CodexRunResponse>;
}
