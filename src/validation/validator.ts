import { execa } from "execa";
import type { ProjectConfig, ValidationCommand } from "../config/schema.js";
import type { GitManager } from "../git/git.js";
import { stripCredentialEnvironment } from "../security/environment.js";
import type { TaskKind, ValidationIssue, ValidationResult } from "../types.js";
import { validateDocumentation } from "./docs.js";
import { validatePathPolicy } from "./path-policy.js";

function bounded(value: string, limit = 32_768): string {
  return value.length <= limit ? value : `${value.slice(0, limit)}\n[truncated]`;
}

async function runCommand(command: ValidationCommand, worktreePath: string) {
  const result = await execa(command.executable, command.args, {
    cwd: worktreePath,
    env: stripCredentialEnvironment(),
    timeout: command.timeoutMs,
    reject: false,
  });
  return {
    executable: command.executable,
    args: command.args,
    exitCode: result.exitCode ?? 1,
    stdout: bounded(result.stdout),
    stderr: bounded(result.stderr),
  };
}

export class Validator {
  constructor(private readonly git: GitManager) {}

  async validate(
    project: ProjectConfig,
    kind: TaskKind,
    worktreePath: string,
  ): Promise<ValidationResult> {
    const initialPaths = await this.git.changedPaths(worktreePath);
    const issues: ValidationIssue[] = [
      ...(await validatePathPolicy(project, kind, worktreePath, initialPaths)),
      ...(await validateDocumentation(project, worktreePath, initialPaths)),
    ];
    const commands: ValidationResult["commands"] = [];

    if (issues.length === 0) {
      for (const command of project.validationCommands) {
        const result = await runCommand(command, worktreePath);
        commands.push(result);
        if (result.exitCode !== 0) {
          issues.push({
            code: "validation_command_failed",
            message: `${command.executable} exited with ${result.exitCode}`,
          });
          break;
        }
      }
    }

    const finalPaths = await this.git.changedPaths(worktreePath);
    if (JSON.stringify(initialPaths) !== JSON.stringify(finalPaths)) {
      issues.push({
        code: "validation_command_mutated_worktree",
        message: "Validation commands must not modify the worktree",
      });
      issues.push(...(await validatePathPolicy(project, kind, worktreePath, finalPaths)));
    }

    return { ok: issues.length === 0, changedFiles: finalPaths, issues, commands };
  }
}
