/**
 * Work that runs after a cleaner's action has committed and been answered.
 *
 * The cleaner's phone must not wait for it: on 2026-12-03 a job submit took
 * 12–31 s to answer because the route awaited the report, the QA assignment
 * and the client emails after the submission was already saved. A dropped
 * connection in that window left the cleaner looking at "Submitting…" for a
 * job that was in fact submitted.
 *
 * Every task here is best-effort and already has a durable owner (the
 * submission follow-up receipt is retried by the worker sweep; notification
 * intents sit in the outbox), so a process restart loses nothing that is not
 * retried. Failures are logged, never thrown to the caller.
 */
type PostCommitTask = () => Promise<unknown>;

const pending = new Set<Promise<void>>();

async function runAll(label: string, tasks: readonly PostCommitTask[]): Promise<void> {
  for (const task of tasks) {
    try {
      await task();
    } catch (error) {
      console.error(`[${label}] post-commit follow-up failed`, error);
    }
  }
}

/** Start the tasks, in order, without making the caller wait for them. */
export function runAfterResponse(label: string, tasks: readonly PostCommitTask[]): void {
  if (tasks.length === 0) return;
  const work = runAll(label, tasks);
  pending.add(work);
  void work.finally(() => pending.delete(work));
}

/** Wait for everything started so far (tests, and an orderly shutdown). */
export async function settlePostCommitWork(): Promise<void> {
  while (pending.size > 0) await Promise.all(Array.from(pending));
}
