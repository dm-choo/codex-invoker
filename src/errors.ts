export class InvokerError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = "InvokerError";
  }
}

export class ConflictError extends InvokerError {
  constructor(code: string, message: string) {
    super(code, message);
    this.name = "ConflictError";
  }
}

export class NotFoundError extends InvokerError {
  constructor(code: string, message: string) {
    super(code, message);
    this.name = "NotFoundError";
  }
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
