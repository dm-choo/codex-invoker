import Fastify from "fastify";
import { ZodError } from "zod";
import type { ProjectRegistry } from "../config/registry.js";
import type { Store } from "../db/store.js";
import { ConflictError, InvokerError, NotFoundError } from "../errors.js";
import { sha256 } from "../hash.js";
import type { DecisionInput } from "../types.js";
import { decisionBodySchema, idempotencyKeySchema } from "./schemas.js";

export interface ApiDependencies {
  store: Store;
  registry: ProjectRegistry;
}

export function buildApi(dependencies: ApiDependencies) {
  const app = Fastify({ bodyLimit: 256 * 1024, requestTimeout: 30_000 });

  app.get("/healthz", async () => ({ status: "ok" }));
  app.get("/readyz", async (_request, reply) => {
    dependencies.store.database.prepare("SELECT 1").get();
    if (dependencies.registry.projects.size === 0) {
      return reply.code(503).send({ status: "not-ready", reason: "no registered projects" });
    }
    return { status: "ready" };
  });

  app.post("/v1/decisions", async (request, reply) => {
    const parsedDecision = decisionBodySchema.parse(request.body);
    const { supersedesDecisionId, ...decisionFields } = parsedDecision;
    const decision: DecisionInput = {
      ...decisionFields,
      ...(supersedesDecisionId ? { supersedesDecisionId } : {}),
    };
    const rawHeader = request.headers["idempotency-key"];
    const idempotencyKey = idempotencyKeySchema.parse(
      Array.isArray(rawHeader) ? rawHeader[0] : rawHeader,
    );
    const project = dependencies.registry.get(decision.projectId);
    const payloadHash = sha256(decision);
    const result = dependencies.store.createDecisionAndTask({
      decision,
      idempotencyKey,
      decisionPayloadHash: payloadHash,
      staleRetryLimit: project.staleRetryLimit,
    });
    return reply.code(result.reused ? 200 : 201).send({
      decisionId: result.decision.id,
      taskId: result.task.id,
      decisionPayloadHash: payloadHash,
      reused: result.reused,
    });
  });

  app.get<{ Params: { id: string } }>("/v1/tasks/:id", async (request) => {
    const context = dependencies.store.getTaskContext(request.params.id);
    return {
      task: context.task,
      decision: context.decision,
      attempts: dependencies.store.listAttempts(request.params.id),
      events: dependencies.store.listEvents(request.params.id),
    };
  });

  app.post<{ Params: { id: string } }>("/v1/tasks/:id/retry", async (request, reply) => {
    const task = dependencies.store.retryTask(request.params.id);
    return reply.code(202).send({ task });
  });

  app.get<{ Params: { slug: string } }>("/v1/projects/:slug/context", async (request) => {
    const project = dependencies.registry.get(request.params.slug);
    return {
      slug: project.slug,
      targetBranch: project.targetBranch,
      docsRoot: project.docsRoot,
      taskPolicies: project.taskPolicies,
      requiredIndexDirectories: project.requiredIndexDirectories,
      statusVocabulary: project.statusVocabulary,
      validationCommands: project.validationCommands,
      pushPolicy: project.pushPolicy,
    };
  });

  app.setErrorHandler((error, _request, reply) => {
    if (error instanceof ZodError) {
      return reply.code(400).send({ error: "invalid_request", issues: error.issues });
    }
    if (error instanceof NotFoundError) {
      return reply.code(404).send({ error: error.code, message: error.message });
    }
    if (error instanceof ConflictError) {
      return reply.code(409).send({ error: error.code, message: error.message });
    }
    if (error instanceof InvokerError) {
      return reply.code(400).send({ error: error.code, message: error.message });
    }
    app.log.error(error);
    return reply.code(500).send({ error: "internal_error" });
  });

  return app;
}
