/** Post-commit work never makes the caller wait, runs in order, and survives a failing task. */
import { afterEach, describe, expect, it, vi } from "vitest";
import { runAfterResponse, settlePostCommitWork } from "@/lib/cleaner/post-commit";

afterEach(async () => {
  await settlePostCommitWork();
  vi.restoreAllMocks();
});

describe("runAfterResponse", () => {
  it("returns before a slow task has finished", async () => {
    let finished = false;
    let release: () => void = () => undefined;
    const slow = new Promise<void>((resolve) => { release = resolve; });
    runAfterResponse("test", [async () => { await slow; finished = true; }]);
    expect(finished).toBe(false);
    release();
    await settlePostCommitWork();
    expect(finished).toBe(true);
  });

  it("runs the tasks in order", async () => {
    const order: string[] = [];
    runAfterResponse("test", [
      async () => { await Promise.resolve(); order.push("first"); },
      async () => { order.push("second"); },
    ]);
    await settlePostCommitWork();
    expect(order).toEqual(["first", "second"]);
  });

  it("logs a failing task and still runs the ones after it", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const later = vi.fn(async () => undefined);
    runAfterResponse("submit", [async () => { throw new Error("report failed"); }, later]);
    await settlePostCommitWork();
    expect(later).toHaveBeenCalledTimes(1);
    expect(logged).toHaveBeenCalledWith("[submit] post-commit follow-up failed", expect.any(Error));
  });

  it("does nothing with no tasks", async () => {
    runAfterResponse("test", []);
    await expect(settlePostCommitWork()).resolves.toBeUndefined();
  });
});
