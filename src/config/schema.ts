import { posix } from "node:path";
import { z } from "zod";
import { taskKinds } from "../types.js";

const taskKindSchema = z.enum(taskKinds);

function isSafeRepositoryPath(value: string): boolean {
  if (!value || value.includes("\\") || posix.isAbsolute(value)) return false;
  const normalized = posix.normalize(value);
  return normalized !== ".." && !normalized.startsWith("../") && !normalized.includes("/.git");
}

const repositoryPathSchema = z
  .string()
  .min(1)
  .refine(isSafeRepositoryPath, "must be a safe repository-relative POSIX path");

const validationCommandSchema = z.object({
  executable: z.string().min(1),
  args: z.array(z.string()).default([]),
  timeoutMs: z.number().int().min(100).max(600_000).default(60_000),
});

const taskPolicySchema = z.object({
  allowedPaths: z.array(z.string().min(1)).min(1),
  forbiddenPaths: z.array(z.string().min(1)).default([]),
});

export const projectSchema = z.object({
  slug: z.string().regex(/^[a-z0-9][a-z0-9_-]*$/u),
  remoteUrl: z.string().min(1),
  targetBranch: z
    .string()
    .min(1)
    .refine((value) => !value.startsWith("-") && !value.includes(".."), "unsafe branch name"),
  docsRoot: repositoryPathSchema,
  taskPolicies: z.record(taskKindSchema, taskPolicySchema),
  requiredIndexDirectories: z.array(repositoryPathSchema),
  statusVocabulary: z.array(z.string().regex(/^[a-z][a-z0-9-]*$/u)).min(1),
  validationCommands: z.array(validationCommandSchema).default([]),
  pushPolicy: z.object({
    mode: z.enum(["disabled", "direct"]),
    allowedTaskKinds: z.array(taskKindSchema).default([]),
  }),
  commitIdentity: z.object({
    name: z.string().min(1),
    email: z.string().email(),
  }),
  staleRetryLimit: z.number().int().min(0).max(10).default(2),
});

export const registrySchema = z.object({
  projects: z.array(projectSchema).superRefine((projects, context) => {
    const seen = new Set<string>();
    projects.forEach((project, index) => {
      if (seen.has(project.slug)) {
        context.addIssue({
          code: "custom",
          message: `duplicate project slug: ${project.slug}`,
          path: [index, "slug"],
        });
      }
      seen.add(project.slug);
    });
  }),
});

export type ProjectConfig = z.infer<typeof projectSchema>;
export type ProjectRegistryConfig = z.infer<typeof registrySchema>;
export type ValidationCommand = z.infer<typeof validationCommandSchema>;
