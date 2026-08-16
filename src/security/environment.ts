import { delimiter, dirname, join } from "node:path";

export const sensitiveEnvironmentNames = [
  "SSH_AUTH_SOCK",
  "SSH_AGENT_PID",
  "GITHUB_TOKEN",
  "GH_TOKEN",
  "GIT_ASKPASS",
  "SSH_ASKPASS",
  "AWS_ACCESS_KEY_ID",
  "AWS_SECRET_ACCESS_KEY",
  "AWS_SESSION_TOKEN",
  "GOOGLE_APPLICATION_CREDENTIALS",
  "AZURE_CLIENT_SECRET",
  "NPM_TOKEN",
  "CI_JOB_TOKEN",
] as const;

export function codexEnvironment(options: {
  home: string;
  codexHome?: string;
  processPath?: string;
  language?: string;
}): Record<string, string> {
  const pathParts = [
    options.processPath ? dirname(options.processPath) : null,
    "/usr/local/bin",
    "/usr/bin",
    "/bin",
  ].filter((entry): entry is string => Boolean(entry));
  const environment: Record<string, string> = {
    HOME: options.home,
    USER: "codex-invoker",
    LOGNAME: "codex-invoker",
    PATH: [...new Set(pathParts)].join(delimiter),
    LANG: options.language ?? "C.UTF-8",
    LC_ALL: options.language ?? "C.UTF-8",
    CODEX_HOME: options.codexHome ?? join(options.home, ".codex"),
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_SYSTEM: "/dev/null",
    GIT_TERMINAL_PROMPT: "0",
    GCM_INTERACTIVE: "never",
    GIT_SSH_COMMAND: "ssh -o BatchMode=yes -o IdentitiesOnly=yes -o IdentityFile=/dev/null",
    NO_COLOR: "1",
  };
  for (const name of sensitiveEnvironmentNames) delete environment[name];
  return environment;
}

export function containsForbiddenCredentialEnvironment(
  environment: Record<string, string>,
): boolean {
  return sensitiveEnvironmentNames.some((name) => name in environment);
}

export function stripCredentialEnvironment(
  source: NodeJS.ProcessEnv = process.env,
): NodeJS.ProcessEnv {
  const environment = { ...source };
  for (const name of sensitiveEnvironmentNames) delete environment[name];
  environment.GIT_CONFIG_GLOBAL = "/dev/null";
  environment.GIT_CONFIG_SYSTEM = "/dev/null";
  environment.GIT_TERMINAL_PROMPT = "0";
  environment.GCM_INTERACTIVE = "never";
  return environment;
}
