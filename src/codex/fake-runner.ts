import type { CodexRunner, CodexRunRequest, CodexRunResponse } from "./types.js";

export class FakeCodexRunner implements CodexRunner {
  readonly requests: CodexRunRequest[] = [];

  constructor(
    private readonly implementation: (
      request: CodexRunRequest,
    ) => Promise<CodexRunResponse> | CodexRunResponse,
  ) {}

  async run(request: CodexRunRequest): Promise<CodexRunResponse> {
    this.requests.push(request);
    return this.implementation(request);
  }
}
