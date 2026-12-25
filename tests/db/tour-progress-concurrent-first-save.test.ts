// @vitest-environment node
import { randomUUID } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import { NextRequest } from "next/server";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * POST /api/me/tours against real PostgreSQL: simultaneous first saves for
 * one person and tour used to fail the second create on the unique index
 * (500). Every request must answer 200 and leave one merged row.
 */

const m = vi.hoisted(() => ({ client: null as unknown as PrismaClient, session: vi.fn() }));
vi.mock("@/lib/db", () => ({
  db: new Proxy(
    {},
    {
      get(_target, key) {
        const value = (m.client as unknown as Record<string | symbol, unknown>)[key];
        return typeof value === "function" ? value.bind(m.client) : value;
      },
    },
  ),
}));
vi.mock("@/lib/auth/session", () => ({ requireSession: m.session, requireRole: vi.fn() }));

import { POST } from "@/app/api/me/tours/route";

const url = process.env.SNEEK_TEST_DATABASE_URL;
const ORIGIN = "http://app.test";
const TOUR = "cleaner.today";
const VERSION = 5000;

type ProgressBody = { tourKey: string; version: number; status: string; seenSteps: string[]; currentStep: number };

function post(body: ProgressBody) {
  return new NextRequest(`${ORIGIN}/api/me/tours`, {
    method: "POST",
    headers: { origin: ORIGIN, host: "app.test", "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

let userId: string;

describe.skipIf(!url)("tour progress: concurrent first saves", () => {
  beforeAll(async () => {
    const parsed = new URL(url!);
    if (parsed.hostname !== "127.0.0.1" || parsed.port !== "55439") throw Error("Dedicated loopback fixture DB required");
    m.client = new PrismaClient({ datasources: { db: { url } } });
    await m.client.$connect();
  });

  beforeEach(async () => {
    userId = `qa-tour-race-${randomUUID()}`;
    await m.client.user.create({ data: { id: userId, email: `${userId}@example.invalid`, role: "CLEANER", passwordHash: "fixture-only" } });
    m.session.mockResolvedValue({ user: { id: userId, role: "CLEANER", heldRoles: ["CLEANER"] } });
  });

  afterEach(async () => {
    await m.client.tourProgress.deleteMany({ where: { userId } });
    await m.client.user.deleteMany({ where: { id: userId } });
  });

  it("never lets a simultaneous skip undo DONE when the row already exists", async () => {
    for (let round = 0; round < 15; round += 1) {
      await m.client.tourProgress.deleteMany({ where: { userId } });
      const first = await POST(post({ tourKey: TOUR, version: VERSION, status: "IN_PROGRESS", seenSteps: ["clock"], currentStep: 1 }));
      expect(first.status).toBe(200);
      const responses = await Promise.all([
        POST(post({ tourKey: TOUR, version: VERSION, status: "DONE", seenSteps: ["help"], currentStep: 6 })),
        POST(post({ tourKey: TOUR, version: VERSION, status: "SKIPPED", seenSteps: ["pay"], currentStep: 2 })),
      ]);

      expect(responses.map((response) => response.status)).toEqual([200, 200]);
      const rows = await m.client.tourProgress.findMany({ where: { userId, tourKey: TOUR } });
      expect(rows).toHaveLength(1);
      expect(rows[0].status).toBe("DONE");
      expect([...rows[0].seenSteps].sort()).toEqual(["clock", "help", "pay"]);
    }
  });

  afterAll(async () => {
    await m.client?.$disconnect();
  });

  it("answers 200 to two simultaneous first saves and keeps one merged row", async () => {
    const responses = await Promise.all([
      POST(post({ tourKey: TOUR, version: VERSION, status: "IN_PROGRESS", seenSteps: ["clock"], currentStep: 1 })),
      POST(post({ tourKey: TOUR, version: VERSION, status: "IN_PROGRESS", seenSteps: ["nextJob"], currentStep: 2 })),
    ]);

    expect(responses.map((response) => response.status)).toEqual([200, 200]);
    const rows = await m.client.tourProgress.findMany({ where: { userId, tourKey: TOUR } });
    expect(rows).toHaveLength(1);
    expect([...rows[0].seenSteps].sort()).toEqual(["clock", "nextJob"]);
    expect(rows[0].version).toBe(VERSION);
  });

  it("keeps a finished tour finished whichever simultaneous save lands first", async () => {
    for (let round = 0; round < 15; round += 1) {
      await m.client.tourProgress.deleteMany({ where: { userId } });
      const responses = await Promise.all([
        POST(post({ tourKey: TOUR, version: VERSION, status: "DONE", seenSteps: ["clock", "help"], currentStep: 6 })),
        POST(post({ tourKey: TOUR, version: VERSION, status: "SKIPPED", seenSteps: ["pay"], currentStep: 1 })),
        POST(post({ tourKey: TOUR, version: VERSION, status: "IN_PROGRESS", seenSteps: ["nextJob"], currentStep: 2 })),
      ]);

      expect(responses.map((response) => response.status)).toEqual([200, 200, 200]);
      const rows = await m.client.tourProgress.findMany({ where: { userId, tourKey: TOUR } });
      expect(rows).toHaveLength(1);
      // Whichever request commits after DONE merges into it; one that commits
      // before DONE is overtaken by it. DONE is never downgraded.
      expect(rows[0].status).toBe("DONE");
      expect(rows[0].completedAt).not.toBeNull();
      expect(rows[0].seenSteps).toEqual(expect.arrayContaining(["clock", "help"]));
    }
  });
});
