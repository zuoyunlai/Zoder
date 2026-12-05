export function errorMessage(error: unknown): string {
  if (!(error instanceof Error)) return String(error);
  const data = (error as { data?: unknown }).data;
  if (data === undefined || data === null || data === "") {
    return error.message;
  }
  const detail = typeof data === "string" ? data : JSON.stringify(data);
  return `${error.message}: ${detail}`;
}
