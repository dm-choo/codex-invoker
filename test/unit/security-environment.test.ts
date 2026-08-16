import { describe, expect, it } from "vitest";
import {
  codexEnvironment,
  containsForbiddenCredentialEnvironment,
} from "../../src/security/environment.js";

describe("Codex credential environment", () => {
  it("uses an explicit allowlist and strips Git/SSH credential variables", () => {
    process.env.SSH_AUTH_SOCK = "/tmp/agent.sock";
    process.env.GITHUB_TOKEN = "must-not-pass";
    try {
      const environment = codexEnvironment({
        home: "/srv/codex-invoker",
        codexHome: "/srv/codex-invoker/.codex",
        processPath: "/opt/node/bin/node",
      });
      expect(containsForbiddenCredentialEnvironment(environment)).toBe(false);
      expect(environment).not.toHaveProperty("SSH_AUTH_SOCK");
      expect(environment).not.toHaveProperty("GITHUB_TOKEN");
      expect(environment.GIT_TERMINAL_PROMPT).toBe("0");
      expect(environment.GIT_CONFIG_GLOBAL).toBe("/dev/null");
    } finally {
      delete process.env.SSH_AUTH_SOCK;
      delete process.env.GITHUB_TOKEN;
    }
  });
});
