import { randomBytes } from "node:crypto";

function suffix(): string {
  return randomBytes(6).toString("hex").toUpperCase();
}

function day(now: Date): string {
  return now.toISOString().slice(0, 10).replaceAll("-", "");
}

export function decisionId(now = new Date()): string {
  return `DEC-${day(now)}-${suffix()}`;
}

export function taskId(now = new Date()): string {
  return `TASK-${day(now)}-${suffix()}`;
}

export function attemptId(task: string, attempt: number): string {
  return `${task}-A${attempt}`;
}
