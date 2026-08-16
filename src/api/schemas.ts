import { z } from "zod";

export const decisionBodySchema = z.object({
  projectId: z.string().min(1).max(100),
  source: z.string().min(1).max(500),
  status: z.literal("approved"),
  summary: z.string().min(1).max(500),
  rationale: z.string().min(1).max(10_000),
  canonicalOwners: z.array(z.string().min(1).max(300)).min(1).max(100),
  relatedDocs: z.array(z.string().min(1).max(500)).max(200).default([]),
  constraints: z.array(z.string().min(1).max(2_000)).max(200).default([]),
  implementationImpact: z.string().max(10_000).default(""),
  supersedesDecisionId: z
    .string()
    .regex(/^DEC-[A-Z0-9-]+$/u)
    .optional(),
  approvedAt: z.string().datetime({ offset: true }),
});

export const idempotencyKeySchema = z
  .string()
  .min(8)
  .max(200)
  .regex(/^[A-Za-z0-9._:-]+$/u);
