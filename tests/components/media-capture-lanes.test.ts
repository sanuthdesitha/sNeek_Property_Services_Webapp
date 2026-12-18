/** Low-memory phones process two photos at a time (2026-12-18). */
import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { EVIDENCE_PHOTO_CONCURRENCY, evidencePhotoConcurrency } from "@/components/v2/cleaner/media-capture";

describe("photo lane width", () => {
  it("is four normally and two on phones reporting 3GB or less", () => {
    expect(evidencePhotoConcurrency(undefined)).toBe(EVIDENCE_PHOTO_CONCURRENCY);
    expect(evidencePhotoConcurrency(8)).toBe(4);
    expect(evidencePhotoConcurrency(4)).toBe(4);
    expect(evidencePhotoConcurrency(3)).toBe(2);
    expect(evidencePhotoConcurrency(2)).toBe(2);
  });
});
