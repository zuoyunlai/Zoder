import { redactText } from "./redaction";

function describeError(error: unknown): string {
  if (error instanceof Error) {
    return redactText(`${error.message}\n${error.stack ?? ""}`.trim());
  }
  return redactText(String(error));
}

export function logError(scope: string, error: unknown): void {
  console.error(`[zoder:${scope}] ${describeError(error)}`);
}
