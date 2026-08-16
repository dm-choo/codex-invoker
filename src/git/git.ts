import { lstat, mkdir, readFile, rm } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { execa } from "execa";
import type { ProjectConfig } from "../config/schema.js";
import { InvokerError } from "../errors.js";
import type { TaskAttemptRecord, TaskRecord } from "../types.js";

export interface PreparedWorktree {
  mirrorPath: string;
  worktreePath: string;
  branchName: string;
  baseSha: string;
  gitDirectory: string;
}

function splitNull(value: string): string[] {
  return value.split("\0").filter(Boolean);
}

function ensureInside(root: string, candidate: string): string {
  const resolvedRoot = resolve(root);
  const resolvedCandidate = resolve(candidate);
  const pathFromRoot = relative(resolvedRoot, resolvedCandidate);
  if (!pathFromRoot || pathFromRoot.startsWith("..") || isAbsolute(pathFromRoot)) {
    throw new InvokerError(
      "unsafe_runtime_path",
      `path escapes or equals managed root: ${candidate}`,
    );
  }
  return resolvedCandidate;
}

function gitEnvironment(extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  return {
    ...process.env,
    GIT_TERMINAL_PROMPT: "0",
    GCM_INTERACTIVE: "never",
    ...extra,
  };
}

export class GitManager {
  constructor(
    private readonly repositoriesRoot: string,
    private readonly worktreesRoot: string,
    private readonly timeoutMs = 120_000,
  ) {}

  mirrorPath(project: ProjectConfig): string {
    return ensureInside(this.repositoriesRoot, join(this.repositoriesRoot, `${project.slug}.git`));
  }

  worktreePath(project: ProjectConfig, task: TaskRecord, attempt: number): string {
    return ensureInside(
      this.worktreesRoot,
      join(this.worktreesRoot, project.slug, task.id, `attempt-${attempt}`),
    );
  }

  private async git(
    args: string[],
    options: { cwd?: string; env?: NodeJS.ProcessEnv; timeoutMs?: number } = {},
  ): Promise<string> {
    const result = await execa("git", args, {
      ...(options.cwd ? { cwd: options.cwd } : {}),
      env: gitEnvironment(options.env),
      timeout: options.timeoutMs ?? this.timeoutMs,
      reject: true,
    });
    return result.stdout;
  }

  async ensureMirror(project: ProjectConfig): Promise<{ mirrorPath: string; baseSha: string }> {
    const mirrorPath = this.mirrorPath(project);
    await mkdir(dirname(mirrorPath), { recursive: true, mode: 0o700 });
    try {
      const metadata = await lstat(mirrorPath);
      if (!metadata.isDirectory()) {
        throw new InvokerError("invalid_mirror", `mirror is not a directory: ${mirrorPath}`);
      }
      await this.git(["--git-dir", mirrorPath, "remote", "set-url", "origin", project.remoteUrl]);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      await this.git(["init", "--bare", mirrorPath]);
      await this.git(["--git-dir", mirrorPath, "remote", "add", "origin", project.remoteUrl]);
    }

    await this.git([
      "--git-dir",
      mirrorPath,
      "fetch",
      "--prune",
      "origin",
      "+refs/heads/*:refs/remotes/origin/*",
    ]);
    const baseSha = await this.git([
      "--git-dir",
      mirrorPath,
      "rev-parse",
      `refs/remotes/origin/${project.targetBranch}`,
    ]);
    return { mirrorPath, baseSha: baseSha.trim() };
  }

  async createWorktree(
    project: ProjectConfig,
    task: TaskRecord,
    attempt: number,
    baseSha: string,
  ): Promise<PreparedWorktree> {
    const mirrorPath = this.mirrorPath(project);
    const worktreePath = this.worktreePath(project, task, attempt);
    const branchName = `agent/${task.id.toLowerCase()}-a${attempt}`;
    await mkdir(dirname(worktreePath), { recursive: true, mode: 0o700 });
    await this.git(["--git-dir", mirrorPath, "worktree", "prune"]);
    await this.git(["--git-dir", mirrorPath, "worktree", "add", "--detach", worktreePath, baseSha]);
    await this.git(["switch", "-c", branchName], { cwd: worktreePath });

    const dotGit = await readFile(join(worktreePath, ".git"), "utf8");
    const match = /^gitdir:\s*(.+)\s*$/u.exec(dotGit);
    if (!match?.[1]) {
      throw new InvokerError("invalid_linked_worktree", "linked worktree .git file is invalid");
    }
    const gitDirectory = resolve(worktreePath, match[1]);
    const fromWorktree = relative(resolve(worktreePath), gitDirectory);
    if (!fromWorktree.startsWith("..") || isAbsolute(fromWorktree)) {
      throw new InvokerError(
        "unsafe_git_directory",
        "linked worktree Git administrative directory must be outside the Codex write boundary",
      );
    }
    return { mirrorPath, worktreePath, branchName, baseSha, gitDirectory };
  }

  async changedPaths(worktreePath: string): Promise<string[]> {
    const [unstaged, staged, untracked] = await Promise.all([
      this.git(["diff", "--name-only", "-z", "--diff-filter=ACDMRTUXB", "HEAD", "--"], {
        cwd: worktreePath,
      }),
      this.git(["diff", "--cached", "--name-only", "-z", "--diff-filter=ACDMRTUXB", "HEAD", "--"], {
        cwd: worktreePath,
      }),
      this.git(["ls-files", "--others", "--exclude-standard", "-z", "--"], {
        cwd: worktreePath,
      }),
    ]);
    return [
      ...new Set([...splitNull(unstaged), ...splitNull(staged), ...splitNull(untracked)]),
    ].sort();
  }

  async remoteHead(project: ProjectConfig): Promise<string | null> {
    const output = await this.git([
      "--git-dir",
      this.mirrorPath(project),
      "ls-remote",
      "origin",
      `refs/heads/${project.targetBranch}`,
    ]);
    const sha = output.trim().split(/\s+/u)[0];
    return sha || null;
  }

  async commit(
    project: ProjectConfig,
    worktreePath: string,
    paths: string[],
    subject: string,
    body: string,
  ): Promise<string> {
    if (paths.length === 0) throw new InvokerError("empty_diff", "nothing to commit");
    await this.git(["add", "-A", "--", ...paths], { cwd: worktreePath });
    await this.git(["commit", "-m", subject, "-m", body], {
      cwd: worktreePath,
      env: {
        GIT_AUTHOR_NAME: project.commitIdentity.name,
        GIT_AUTHOR_EMAIL: project.commitIdentity.email,
        GIT_COMMITTER_NAME: project.commitIdentity.name,
        GIT_COMMITTER_EMAIL: project.commitIdentity.email,
      },
    });
    return (await this.git(["rev-parse", "HEAD"], { cwd: worktreePath })).trim();
  }

  async pushCommit(project: ProjectConfig, commitSha: string): Promise<void> {
    await this.git([
      "--git-dir",
      this.mirrorPath(project),
      "push",
      "origin",
      `${commitSha}:refs/heads/${project.targetBranch}`,
    ]);
  }

  async commitExists(project: ProjectConfig, commitSha: string): Promise<boolean> {
    try {
      await this.git([
        "--git-dir",
        this.mirrorPath(project),
        "cat-file",
        "-e",
        `${commitSha}^{commit}`,
      ]);
      return true;
    } catch {
      return false;
    }
  }

  async cleanupWorktree(project: ProjectConfig, worktreePath: string | null): Promise<void> {
    if (!worktreePath) return;
    const safePath = ensureInside(this.worktreesRoot, worktreePath);
    const mirrorPath = this.mirrorPath(project);
    try {
      await this.git(["--git-dir", mirrorPath, "worktree", "remove", "--force", safePath]);
    } catch {
      await rm(safePath, { recursive: true, force: true });
      await this.git(["--git-dir", mirrorPath, "worktree", "prune"]);
    }
  }

  async cleanupAttempt(project: ProjectConfig, attempt: TaskAttemptRecord): Promise<void> {
    await this.cleanupWorktree(project, attempt.worktreePath);
  }
}
