import { describe, expect, it } from "vitest";
import { projectSchema } from "../../src/config/schema.js";

describe("project-scoped documentation policy", () => {
  it("accepts a project-specific status vocabulary without a global default", () => {
    const project = projectSchema.parse({
      slug: "custom-project",
      remoteUrl: "/tmp/custom.git",
      targetBranch: "trunk",
      docsRoot: "handbook",
      taskPolicies: {
        "canonical-doc-update": { allowedPaths: ["handbook/**"], forbiddenPaths: [] },
      },
      requiredIndexDirectories: ["handbook"],
      statusVocabulary: ["ratified", "drafting"],
      validationCommands: [],
      pushPolicy: { mode: "disabled", allowedTaskKinds: [] },
      commitIdentity: { name: "Invoker", email: "invoker@example.invalid" },
      staleRetryLimit: 1,
    });
    expect(project.statusVocabulary).toEqual(["ratified", "drafting"]);
    expect(project.docsRoot).toBe("handbook");
  });
});
