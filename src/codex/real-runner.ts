import { mkdir, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { Codex } from "@openai/codex-sdk";
import { z } from "zod";
import { InvokerError } from "../errors.js";
import { codexEnvironment } from "../security/environment.js";
import type { CodexResult } from "../types.js";
import type { CodexRunner, CodexRunRequest, CodexRunResponse } from "./types.js";

const outputSchema = {
  type: "object",
  additionalProperties: false,
  required: ["status", "summary", "changed_files", "validation_commands", "unresolved"],
  properties: {
    status: { type: "string", enum: ["completed", "action_required"] },
    summary: { type: "string" },
    changed_files: { type: "array", items: { type: "string" } },
    validation_commands: { type: "array", items: { type: "string" } },
    unresolved: { type: "array", items: { type: "string" } },
  },
} as const;

const resultSchema = z.object({
  status: z.enum(["completed", "action_required"]),
  summary: z.string(),
  changed_files: z.array(z.string()),
  validation_commands: z.array(z.string()),
  unresolved: z.array(z.string()),
});

export interface RealCodexRunnerOptions {
  codexPath?: string;
  codexHome?: string;
  home?: string;
  model?: string;
}

export class RealCodexRunner implements CodexRunner {
  constructor(private readonly options: RealCodexRunnerOptions = {}) {}

  async run(request: CodexRunRequest): Promise<CodexRunResponse> {
    await mkdir(request.auditDirectory, { recursive: true, mode: 0o700 });
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), request.timeoutMs);
    const environment = codexEnvironment({
      home: this.options.home ?? homedir(),
      ...(this.options.codexHome ? { codexHome: this.options.codexHome } : {}),
      processPath: process.execPath,
    });
    const codex = new Codex({
      ...(this.options.codexPath ? { codexPathOverride: this.options.codexPath } : {}),
      env: environment,
      config: {
        approval_policy: "never",
        sandbox_workspace_write: { network_access: false },
        web_search: "disabled",
      },
    });
    const thread = codex.startThread({
      ...(this.options.model ? { model: this.options.model } : {}),
      workingDirectory: request.worktreePath,
      sandboxMode: "workspace-write",
      networkAccessEnabled: false,
      webSearchMode: "disabled",
      approvalPolicy: "never",
      skipGitRepoCheck: false,
      additionalDirectories: [],
    });

    try {
      const turn = await thread.run(request.prompt, { outputSchema, signal: controller.signal });
      const parsed = resultSchema.parse(JSON.parse(turn.finalResponse)) as CodexResult;
      await writeFile(
        `${request.auditDirectory}/codex-result.json`,
        `${JSON.stringify({ threadId: thread.id, result: parsed }, null, 2)}\n`,
        { encoding: "utf8", mode: 0o600 },
      );
      return { result: parsed, threadId: thread.id };
    } catch (error) {
      if (controller.signal.aborted) {
        throw new InvokerError(
          "codex_timeout",
          `Codex exceeded the ${request.timeoutMs}ms task timeout`,
          { cause: error },
        );
      }
      throw new InvokerError("codex_execution_failed", "Codex execution failed", { cause: error });
    } finally {
      clearTimeout(timeout);
    }
  }
}
