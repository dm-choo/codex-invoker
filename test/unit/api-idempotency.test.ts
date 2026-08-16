import { describe, expect, it } from "vitest";
import { approvedDecision, createHarness } from "../helpers/harness.js";

describe("Decision ingress", () => {
  it("returns the existing Decision for the same idempotency key and payload", async () => {
    const harness = await createHarness(async () => {
      throw new Error("worker is not used");
    });
    try {
      const first = await harness.api.inject({
        method: "POST",
        url: "/v1/decisions",
        headers: { "idempotency-key": "same-key-00000001" },
        payload: approvedDecision(),
      });
      const second = await harness.api.inject({
        method: "POST",
        url: "/v1/decisions",
        headers: { "idempotency-key": "same-key-00000001" },
        payload: approvedDecision(),
      });
      expect(first.statusCode).toBe(201);
      expect(second.statusCode).toBe(200);
      expect(second.json()).toMatchObject({
        decisionId: first.json().decisionId,
        taskId: first.json().taskId,
        reused: true,
      });
    } finally {
      await harness.cleanup();
    }
  });

  it("rejects an idempotency key reused for a different payload", async () => {
    const harness = await createHarness(async () => {
      throw new Error("worker is not used");
    });
    try {
      await harness.api.inject({
        method: "POST",
        url: "/v1/decisions",
        headers: { "idempotency-key": "conflict-key-0001" },
        payload: approvedDecision(),
      });
      const conflict = await harness.api.inject({
        method: "POST",
        url: "/v1/decisions",
        headers: { "idempotency-key": "conflict-key-0001" },
        payload: approvedDecision({ summary: "A different approved Decision" }),
      });
      expect(conflict.statusCode).toBe(409);
      expect(conflict.json()).toMatchObject({ error: "idempotency_conflict" });
    } finally {
      await harness.cleanup();
    }
  });
});
