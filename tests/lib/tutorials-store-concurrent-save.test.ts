// @vitest-environment node
import { Prisma } from "@prisma/client";
import type { TourProgress } from "@prisma/client";
import { describe, expect, it, vi } from "vitest";
import { recordTourProgress, type TourDb } from "@/lib/tutorials/store";
import type { ProgressInput } from "@/lib/tutorials/validation";

/**
 * Two first saves for one person and tour both read "no row"; the second
 * create fails on the (userId, tourKey) unique index. The store must read
 * again and merge onto the row the first save made, not answer 500.
 */

const TOUR = "cleaner.today";
const VERSION = 5000;

function row(overrides: Partial<TourProgress> = {}): TourProgress {
  const at = new Date("2026-12-21T00:00:00Z");
  return {
    id: "row-1",
    userId: "cleaner-1",
    tourKey: TOUR,
    version: VERSION,
    status: "IN_PROGRESS",
    seenSteps: ["clock"],
    missingSteps: [],
    currentStep: 1,
    startedAt: at,
    completedAt: null,
    createdAt: at,
    updatedAt: at,
    ...overrides,
  };
}

function uniqueViolation() {
  return new Prisma.PrismaClientKnownRequestError("Unique constraint failed on the fields: (`userId`,`tourKey`)", {
    code: "P2002",
    clientVersion: "test",
    meta: { target: ["userId", "tourKey"] },
  });
}

type FakeTx = {
  $queryRaw?: ReturnType<typeof vi.fn>;
  tourProgress: {
    findUnique: ReturnType<typeof vi.fn>;
    create: ReturnType<typeof vi.fn>;
    update: ReturnType<typeof vi.fn>;
  };
};

/** Each $transaction call gets the same fake client; the test scripts what the reads see. */
function fakeDb(tx: FakeTx) {
  tx.$queryRaw ??= vi.fn().mockResolvedValue([]);
  const transaction = vi.fn(async (run: (client: FakeTx) => Promise<unknown>) => run(tx));
  const db = {
    tourSetting: { findMany: vi.fn().mockResolvedValue([]) },
    $transaction: transaction,
  } as unknown as TourDb;
  return { db, transaction };
}

const input = (patch: Partial<ProgressInput> = {}): ProgressInput => ({
  tourKey: TOUR,
  version: VERSION,
  status: "IN_PROGRESS",
  seenSteps: ["nextJob"],
  missingSteps: [],
  currentStep: 2,
  ...patch,
});

describe("recordTourProgress when two first saves race", () => {
  it("retries a create that lost the race and merges onto the existing row", async () => {
    const winner = row({ seenSteps: ["clock"] });
    const tx: FakeTx = {
      tourProgress: {
        findUnique: vi.fn().mockResolvedValueOnce(null).mockResolvedValueOnce(winner),
        create: vi.fn().mockRejectedValueOnce(uniqueViolation()),
        update: vi.fn(async ({ data }: { data: Partial<TourProgress> }) => ({ ...winner, ...data })),
      },
    };
    const { db, transaction } = fakeDb(tx);

    const record = await recordTourProgress(db, "cleaner-1", input());

    expect(transaction).toHaveBeenCalledTimes(2);
    // Each attempt locks the person's row before reading it.
    expect(tx.$queryRaw).toHaveBeenCalledTimes(2);
    expect(tx.tourProgress.create).toHaveBeenCalledTimes(1);
    expect(tx.tourProgress.update).toHaveBeenCalledTimes(1);
    expect(tx.tourProgress.update.mock.calls[0][0].where).toEqual({ id: "row-1" });
    expect(record.seenSteps).toEqual(["clock", "nextJob"]);
    expect(record.status).toBe("IN_PROGRESS");
  });

  it("keeps a finished tour finished when the losing save was a smaller record", async () => {
    const finished = row({ status: "DONE", seenSteps: ["clock", "nextJob", "help"], completedAt: new Date() });
    const tx: FakeTx = {
      tourProgress: {
        findUnique: vi.fn().mockResolvedValueOnce(null).mockResolvedValueOnce(finished),
        create: vi.fn().mockRejectedValueOnce(uniqueViolation()),
        update: vi.fn(async ({ data }: { data: Partial<TourProgress> }) => ({ ...finished, ...data })),
      },
    };
    const { db } = fakeDb(tx);

    const record = await recordTourProgress(db, "cleaner-1", input({ status: "SKIPPED", seenSteps: ["pay"], currentStep: 1 }));

    const data = tx.tourProgress.update.mock.calls[0][0].data;
    expect(Object.keys(data).sort()).toEqual(["missingSteps", "seenSteps"]);
    expect(record.status).toBe("DONE");
    expect(record.currentStep).toBe(1);
    expect(record.seenSteps).toEqual(["clock", "nextJob", "help", "pay"]);
  });

  it("retries once only: a second unique violation is reported", async () => {
    const tx: FakeTx = {
      tourProgress: {
        findUnique: vi.fn().mockResolvedValue(null),
        create: vi.fn().mockRejectedValue(uniqueViolation()),
        update: vi.fn(),
      },
    };
    const { db, transaction } = fakeDb(tx);

    await expect(recordTourProgress(db, "cleaner-1", input())).rejects.toMatchObject({ code: "P2002" });
    expect(transaction).toHaveBeenCalledTimes(2);
  });

  it("does not retry other database errors", async () => {
    const tx: FakeTx = {
      tourProgress: {
        findUnique: vi.fn().mockResolvedValue(null),
        create: vi.fn().mockRejectedValue(new Error("connection lost")),
        update: vi.fn(),
      },
    };
    const { db, transaction } = fakeDb(tx);

    await expect(recordTourProgress(db, "cleaner-1", input())).rejects.toThrow("connection lost");
    expect(transaction).toHaveBeenCalledTimes(1);
  });
});
