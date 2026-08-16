import { lstat } from "node:fs/promises";
import { isAbsolute, posix, resolve } from "node:path";
import { minimatch } from "minimatch";
import type { ProjectConfig } from "../config/schema.js";
import type { TaskKind, ValidationIssue } from "../types.js";

function safePath(path: string): boolean {
  if (!path || path.includes("\\") || isAbsolute(path) || posix.isAbsolute(path)) return false;
  const normalized = posix.normalize(path);
  return (
    normalized === path &&
    normalized !== ".." &&
    !normalized.startsWith("../") &&
    normalized !== ".git" &&
    !normalized.startsWith(".git/")
  );
}

export async function validatePathPolicy(
  project: ProjectConfig,
  kind: TaskKind,
  worktreePath: string,
  changedPaths: string[],
): Promise<ValidationIssue[]> {
  const policy = project.taskPolicies[kind];
  if (!policy) {
    return [{ code: "task_policy_missing", message: `No policy configured for ${kind}` }];
  }
  if (changedPaths.length === 0) {
    return [{ code: "empty_diff", message: "Codex produced no filesystem changes" }];
  }

  const issues: ValidationIssue[] = [];
  for (const path of changedPaths) {
    if (!safePath(path)) {
      issues.push({ code: "unsafe_changed_path", message: "Unsafe changed path", path });
      continue;
    }
    const allowed = policy.allowedPaths.some((pattern) => minimatch(path, pattern, { dot: true }));
    const forbidden = policy.forbiddenPaths.some((pattern) =>
      minimatch(path, pattern, { dot: true }),
    );
    if (!allowed || forbidden) {
      issues.push({
        code: forbidden ? "forbidden_path" : "path_not_allowed",
        message: forbidden
          ? `Path matches a forbidden policy pattern for ${kind}`
          : `Path is outside the allowlist for ${kind}`,
        path,
      });
      continue;
    }
    try {
      const metadata = await lstat(resolve(worktreePath, path));
      if (metadata.isSymbolicLink()) {
        issues.push({
          code: "symlink_not_allowed",
          message: "Changed symlinks are forbidden",
          path,
        });
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }
  return issues;
}
