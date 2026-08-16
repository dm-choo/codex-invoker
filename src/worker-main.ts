import { homedir } from "node:os";
import { bootstrap } from "./bootstrap.js";
import { RealCodexRunner } from "./codex/real-runner.js";
import { Validator } from "./validation/validator.js";
import { Worker } from "./worker/worker.js";

const resources = await bootstrap();
const controller = new AbortController();
process.once("SIGINT", () => controller.abort());
process.once("SIGTERM", () => controller.abort());

const runner = new RealCodexRunner({
  ...(resources.runtime.codexPath ? { codexPath: resources.runtime.codexPath } : {}),
  ...(resources.runtime.codexHome ? { codexHome: resources.runtime.codexHome } : {}),
  home: homedir(),
});
const validator = new Validator(resources.git);
const worker = new Worker(
  resources.store,
  resources.registry,
  resources.git,
  runner,
  validator,
  resources.logger,
  {
    workerId: resources.runtime.workerId,
    tasksDirectory: resources.runtime.paths.tasksDir,
    leaseDurationMs: resources.runtime.leaseDurationMs,
    heartbeatIntervalMs: resources.runtime.heartbeatIntervalMs,
    codexTimeoutMs: resources.runtime.codexTimeoutMs,
    pollIntervalMs: resources.runtime.pollIntervalMs,
  },
);

try {
  await worker.start(controller.signal);
} finally {
  resources.database.close();
}
