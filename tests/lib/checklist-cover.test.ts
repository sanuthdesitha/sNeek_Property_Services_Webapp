import { describe, expect, it } from "vitest";
import { buildChecklistCover, coverSummary, standardItemCount, type CoverTemplate } from "@/lib/forms/checklist-cover";
import { DEFAULT_CHECKLISTS } from "@/lib/checklists/catalog";
import { SERVICE_JOB_TYPES } from "@/lib/services/profile";

const template = (overrides: Partial<CoverTemplate>): CoverTemplate => ({
  id: "t",
  name: "Form",
  kind: "CUSTOM",
  serviceType: "GENERAL_CLEAN",
  version: 1,
  isActive: true,
  isJobScoped: false,
  publishedAt: "2026-12-01T00:00:00Z",
  updatedAt: "2026-12-01T00:00:00Z",
  createdAt: "2026-12-01T00:00:00Z",
  archivedAt: null,
  ...overrides,
});

const row = (rows: ReturnType<typeof buildChecklistCover>, jobType: string) => rows.find((item) => item.jobType === jobType)!;

describe("checklist cover", () => {
  it("lists all 17 job types in registry order", () => {
    const rows = buildChecklistCover({ templates: [], overrides: {}, checklists: DEFAULT_CHECKLISTS, recentJobs: {} });
    expect(rows.map((item) => item.jobType)).toEqual([...SERVICE_JOB_TYPES]);
    expect(rows.every((item) => item.status === "none")).toBe(true);
    expect(coverSummary(rows)).toEqual({ live: 0, total: 17 });
  });

  it("every job type has a standard scope to start a draft from", () => {
    for (const jobType of SERVICE_JOB_TYPES) expect(standardItemCount(DEFAULT_CHECKLISTS, jobType)).toBeGreaterThan(0);
  });

  it("uses the runtime rule: newest active global form, ignoring property copies, one-offs and archived rows", () => {
    const rows = buildChecklistCover({
      templates: [
        template({ id: "old", version: 1 }),
        template({ id: "new", version: 2, name: "General v2" }),
        template({ id: "copy", version: 9 }),
        template({ id: "pin", version: 10, isJobScoped: true }),
        template({ id: "gone", version: 11, archivedAt: "2026-12-02T00:00:00Z" }),
      ],
      overrides: { p1: { GENERAL_CLEAN: "copy" } },
      checklists: DEFAULT_CHECKLISTS,
      recentJobs: { GENERAL_CLEAN: 4 },
    });
    expect(row(rows, "GENERAL_CLEAN")).toMatchObject({ status: "live", live: { id: "new", version: 2 }, propertyCopies: 1, recentJobs: 4 });
  });

  it("marks a type with only an unpublished draft as draft only", () => {
    const rows = buildChecklistCover({ templates: [template({ id: "d", serviceType: "GUTTER_CLEANING", isActive: false, publishedAt: null })], overrides: {}, checklists: DEFAULT_CHECKLISTS, recentJobs: null });
    expect(row(rows, "GUTTER_CLEANING")).toMatchObject({ status: "draft", live: null, draft: { id: "d" }, recentJobs: null });
  });

  it("notes a form written for another service, such as a Move-in form under General clean", () => {
    const rows = buildChecklistCover({ templates: [template({ id: "m", kind: "MOVE_IN" })], overrides: {}, checklists: DEFAULT_CHECKLISTS, recentJobs: {} });
    expect(row(rows, "GENERAL_CLEAN").filedFromKind).toBe("Move-in");
    const fitting = buildChecklistCover({ templates: [template({ id: "m", kind: "MOVE_IN", serviceType: "MOVE_IN_CLEAN" })], overrides: {}, checklists: DEFAULT_CHECKLISTS, recentJobs: {} });
    expect(row(fitting, "MOVE_IN_CLEAN").filedFromKind).toBeNull();
  });

  it("shows zero recent jobs as zero but an unread count as unknown", () => {
    const counted = buildChecklistCover({ templates: [], overrides: {}, checklists: DEFAULT_CHECKLISTS, recentJobs: {} });
    expect(row(counted, "LAWN_MOWING").recentJobs).toBe(0);
    const unread = buildChecklistCover({ templates: [], overrides: {}, checklists: DEFAULT_CHECKLISTS, recentJobs: null });
    expect(row(unread, "LAWN_MOWING").recentJobs).toBeNull();
  });
});

describe("checklist cover panel links", () => {
  it("opens forms in the builder route that exists", async () => {
    const { readFileSync } = await import("node:fs");
    const source = readFileSync("components/v2/admin/forms/library/checklist-cover-panel.tsx", "utf8");
    const links = source.match(/\/v2\/admin\/forms\/\$\{[^}]+\}[^`]*/g) ?? [];
    expect(links.length).toBe(3);
    for (const link of links) expect(link.endsWith("/edit")).toBe(true);
  });
});
