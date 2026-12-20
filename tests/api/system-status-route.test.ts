// @vitest-environment node
/** The maintenance page's 30-second check: public, uncached, says only what the page already shows. */
import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({ banner: vi.fn() }));
vi.mock("@/lib/maintenance/system-maintenance", () => ({ maintenanceBanner: m.banner }));

import { GET } from "@/app/api/public/system-status/route";

beforeEach(() => vi.resetAllMocks());

describe("public system status", () => {
  it("reports closed with the message and expected-back time, never cached", async () => {
    m.banner.mockResolvedValue({ enforcing: true, message: "Back soon, thank you.", startedAt: "2026-12-20T03:00:00.000Z", startedByName: "Sanuth", expectedBackAt: "2026-12-20T04:00:00.000Z" });
    const response = await GET();
    expect(response.headers.get("cache-control")).toBe("no-store");
    const body = await response.json();
    expect(body).toEqual({ closed: true, message: "Back soon, thank you.", expectedBackAt: "2026-12-20T04:00:00.000Z" });
    expect(JSON.stringify(body)).not.toContain("Sanuth");
  });

  it("says nothing more than open when the system is open", async () => {
    m.banner.mockResolvedValue({ enforcing: false, message: "Old message", startedAt: null, startedByName: null, expectedBackAt: "2026-12-20T04:00:00.000Z" });
    expect(await (await GET()).json()).toEqual({ closed: false, message: null, expectedBackAt: null });
  });
});
