import type { ProjectConfig } from "../config/schema.js";
import type { TaskContext } from "../types.js";

export function buildCodexPrompt(context: TaskContext, project: ProjectConfig): string {
  const decision = JSON.stringify(
    {
      id: context.decision.id,
      projectId: context.decision.projectId,
      status: context.decision.status,
      summary: context.decision.summary,
      rationale: context.decision.rationale,
      canonicalOwners: context.decision.canonicalOwners,
      relatedDocs: context.decision.relatedDocs,
      constraints: context.decision.constraints,
      implementationImpact: context.decision.implementationImpact,
      approvedAt: context.decision.approvedAt,
    },
    null,
    2,
  );

  return `You are applying exactly one APPROVED Decision to a canonical Git repository.

Task: ${context.task.id}
Task kind: ${context.task.kind}
Target docs root: ${project.docsRoot}

Read, when present and relevant:
1. AGENTS.md
2. ${project.docsRoot}/index.md
3. relevant directory index.md files
4. canonical owner documents named by the Decision
5. related ADRs and relatedDocs

Rules:
- The approved Decision below is authoritative.
- Do not invent neighboring design decisions.
- One concept has one canonical owner; link rather than duplicate contracts.
- Do not create legacy, archive, old-vN, or backup documents.
- Modify only files required by this Decision and allowed by project policy.
- Do not run git add, git commit, git push, credential helpers, or network commands.
- Do not attempt to escape the worktree or request elevated permissions.
- If another accepted contract creates a design conflict, return action_required without guessing.
- Return only the requested structured JSON result.

APPROVED DECISION:
${decision}
`;
}
