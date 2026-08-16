import { access, readFile, readdir, stat } from "node:fs/promises";
import { dirname, extname, isAbsolute, join, posix, relative, resolve } from "node:path";
import type { ProjectConfig } from "../config/schema.js";
import type { ValidationIssue } from "../types.js";

const legacyPattern =
  /(^|\/)(?:legacy|_?archive|old-v\d+|backups?)(?:\/|$)|(?:^|\/).+\.(?:old|bak|backup)(?:\.md)?$/iu;
const markdownLinkPattern = /!?\[[^\]]*\]\(([^)]+)\)/gu;

function inside(root: string, candidate: string): boolean {
  const pathFromRoot = relative(resolve(root), resolve(candidate));
  return pathFromRoot === "" || (!pathFromRoot.startsWith("..") && !isAbsolute(pathFromRoot));
}

async function markdownFiles(root: string): Promise<string[]> {
  const files: string[] = [];
  for (const entry of await readdir(root, { withFileTypes: true })) {
    const path = join(root, entry.name);
    if (entry.isDirectory()) files.push(...(await markdownFiles(path)));
    else if (entry.isFile() && extname(entry.name).toLowerCase() === ".md") files.push(path);
  }
  return files;
}

function frontmatterValue(markdown: string, key: string): string | null {
  if (!markdown.startsWith("---\n") && !markdown.startsWith("---\r\n")) return null;
  const normalized = markdown.replaceAll("\r\n", "\n");
  const end = normalized.indexOf("\n---\n", 4);
  if (end < 0) return null;
  const line = normalized
    .slice(4, end)
    .split("\n")
    .find((candidate) => candidate.startsWith(`${key}:`));
  return line
    ? line
        .slice(key.length + 1)
        .trim()
        .replace(/^['"]|['"]$/gu, "")
    : null;
}

function linkDestination(raw: string): string | null {
  let destination = raw.trim();
  if (destination.startsWith("<")) {
    const end = destination.indexOf(">");
    if (end < 0) return null;
    destination = destination.slice(1, end);
  } else {
    destination = destination.split(/\s+["']/u)[0] ?? destination;
  }
  if (
    !destination ||
    destination.startsWith("#") ||
    /^[a-z][a-z0-9+.-]*:/iu.test(destination) ||
    destination.startsWith("//") ||
    destination.startsWith("/")
  ) {
    return null;
  }
  const withoutFragment = destination.split("#", 1)[0]?.split("?", 1)[0];
  if (!withoutFragment) return null;
  try {
    return decodeURIComponent(withoutFragment);
  } catch {
    return withoutFragment;
  }
}

async function linkExists(sourcePath: string, destination: string, root: string): Promise<boolean> {
  const target = resolve(dirname(sourcePath), destination);
  if (!inside(root, target)) return false;
  try {
    const metadata = await stat(target);
    if (metadata.isDirectory()) await access(join(target, "index.md"));
    return true;
  } catch {
    return false;
  }
}

export async function validateDocumentation(
  project: ProjectConfig,
  worktreePath: string,
  changedPaths: string[],
): Promise<ValidationIssue[]> {
  const issues: ValidationIssue[] = [];
  const decoder = new TextDecoder("utf-8", { fatal: true });

  for (const requiredDirectory of project.requiredIndexDirectories) {
    const indexPath = resolve(worktreePath, requiredDirectory, "index.md");
    if (!inside(worktreePath, indexPath)) {
      issues.push({
        code: "unsafe_required_index_directory",
        message: "Required index directory escapes the worktree",
        path: requiredDirectory,
      });
      continue;
    }
    try {
      await access(indexPath);
    } catch {
      issues.push({
        code: "required_index_missing",
        message: "Configured documentation directory must contain index.md",
        path: posix.join(requiredDirectory, "index.md"),
      });
    }
  }

  for (const changedPath of changedPaths) {
    if (legacyPattern.test(changedPath)) {
      issues.push({
        code: "legacy_path_forbidden",
        message: "Legacy/archive/backup documentation paths are forbidden",
        path: changedPath,
      });
    }
    if (extname(changedPath).toLowerCase() !== ".md") continue;
    const absolutePath = resolve(worktreePath, changedPath);
    let markdown: string;
    try {
      markdown = decoder.decode(await readFile(absolutePath));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
      issues.push({
        code: "invalid_utf8",
        message: "Markdown must be valid UTF-8",
        path: changedPath,
      });
      continue;
    }

    const status = frontmatterValue(markdown, "status");
    if (status && !project.statusVocabulary.includes(status)) {
      issues.push({
        code: "invalid_status",
        message: `Status '${status}' is not valid for project ${project.slug}`,
        path: changedPath,
      });
    }

    for (const match of markdown.matchAll(markdownLinkPattern)) {
      const destination = linkDestination(match[1] ?? "");
      if (destination && !(await linkExists(absolutePath, destination, worktreePath))) {
        issues.push({
          code: "broken_relative_link",
          message: `Relative Markdown link does not resolve: ${destination}`,
          path: changedPath,
        });
      }
    }
  }

  const docsRoot = resolve(worktreePath, project.docsRoot);
  try {
    const owners = new Map<string, string[]>();
    for (const path of await markdownFiles(docsRoot)) {
      const markdown = decoder.decode(await readFile(path));
      const owner = frontmatterValue(markdown, "canonical_owner");
      if (!owner) continue;
      const relativePath = posix.normalize(relative(worktreePath, path).replaceAll("\\", "/"));
      const paths = owners.get(owner) ?? [];
      paths.push(relativePath);
      owners.set(owner, paths);
    }
    for (const [owner, paths] of owners) {
      if (paths.length > 1) {
        issues.push({
          code: "duplicate_canonical_owner",
          message: `canonical_owner '${owner}' is declared by: ${paths.join(", ")}`,
        });
      }
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    issues.push({
      code: "docs_root_missing",
      message: `Configured docsRoot does not exist: ${project.docsRoot}`,
      path: project.docsRoot,
    });
  }

  return issues;
}
