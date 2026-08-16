import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { RealCodexRunner } from "../../src/codex/real-runner.js";

describe("RealCodexRunner SDK boundary", () => {
  it("passes workspace-only, no-network, no-approval options with a stripped environment", async () => {
    const root = await mkdtemp(join(tmpdir(), "codex-runner-boundary-"));
    const executable = join(root, "fake-codex.mjs");
    const capture = join(root, "capture.json");
    const worktree = join(root, "worktree");
    const audit = join(root, "audit");
    await mkdir(worktree);
    await writeFile(
      executable,
      `#!/usr/bin/env node
import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
const output = join(dirname(fileURLToPath(import.meta.url)), "capture.json");
writeFileSync(output, JSON.stringify({ args: process.argv.slice(2), envKeys: Object.keys(process.env).sort() }));
const result = JSON.stringify({ status: "completed", summary: "ok", changed_files: [], validation_commands: [], unresolved: [] });
process.stdout.write(JSON.stringify({ type: "thread.started", thread_id: "thread-test" }) + "\\n");
process.stdout.write(JSON.stringify({ type: "item.completed", item: { id: "item-1", type: "agent_message", text: result } }) + "\\n");
process.stdout.write(JSON.stringify({ type: "turn.completed", usage: { input_tokens: 1, cached_input_tokens: 0, output_tokens: 1 } }) + "\\n");
`,
      "utf8",
    );
    await chmod(executable, 0o700);
    process.env.SSH_AUTH_SOCK = "/tmp/forbidden-agent";
    process.env.GITHUB_TOKEN = "forbidden-token";
    try {
      const runner = new RealCodexRunner({ codexPath: executable, home: root, codexHome: root });
      const response = await runner.run({
        context: {} as never,
        worktreePath: worktree,
        prompt: "Apply the Decision",
        timeoutMs: 10_000,
        auditDirectory: audit,
      });
      expect(response.result.status).toBe("completed");
      const observed = JSON.parse(await readFile(capture, "utf8")) as {
        args: string[];
        envKeys: string[];
      };
      expect(observed.args).toContain("workspace-write");
      expect(observed.args.join(" ")).toContain("sandbox_workspace_write.network_access=false");
      expect(observed.args.join(" ")).toContain('approval_policy="never"');
      expect(observed.args.join(" ")).toContain('web_search="disabled"');
      expect(observed.envKeys).not.toContain("SSH_AUTH_SOCK");
      expect(observed.envKeys).not.toContain("GITHUB_TOKEN");
    } finally {
      delete process.env.SSH_AUTH_SOCK;
      delete process.env.GITHUB_TOKEN;
      await rm(root, { recursive: true, force: true });
    }
  });
});
