/** Short, log-safe description of a PDF render failure: its first line only. */
export function describePdfFailure(err: unknown): string {
  const message = err instanceof Error ? err.message : String(err ?? "unknown error");
  return message.split("\n")[0].slice(0, 300);
}
