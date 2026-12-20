// @vitest-environment node
/**
 * Checklist learning suggestions against a real database
 * (SNEEK_TEST_DATABASE_URL, a disposable loopback PostgreSQL; run with
 * --no-file-parallelism): repeated N/A and QA failures recorded once, a
 * dismissed one returning only on new evidence, accepting only inside the
 * checklist save, own-copy properties getting none, and a cleaner's
 * suggestion (idempotent, validated, office inbox only).
 */
import { randomUUID } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => {
  if (process.env.SNEEK_TEST_DATABASE_URL && !process.env.DATABASE_URL) process.env.DATABASE_URL = process.env.SNEEK_TEST_DATABASE_URL;
  return { client: null as any };
});
vi.mock("server-only", () => ({}));
vi.mock("@/lib/db", () => ({ db: new Proxy({}, { get(_target, key) { const value = m.client[key]; return typeof value === "function" ? value.bind(m.client) : value; } }) }));

import {
  ChecklistSuggestionError,
  dismissChecklistSuggestion,
  listChecklistSuggestions,
  loadCleanerChecklistSuggestView,
  refreshChecklistSuggestions,
  suggestChecklistChange,
  CHECKLIST_SUGGESTED_EVENT,
} from "@/lib/checklists/suggestions-service";
import { savePropertyChecklistExtras } from "@/lib/checklists/live-build-service";

const url = process.env.SNEEK_TEST_DATABASE_URL;
const run = randomUUID().slice(0, 8);
const JOB_TYPE = "SPRING_CLEANING";
const adminId = `cs-admin-${run}`;
const opsId = `cs-ops-${run}`;
const cleanerId = `cs-cleaner-${run}`;
const clientId = `cs-client-${run}`;
const propertyId = `cs-prop-${run}`;
const ownPropertyId = `cs-own-${run}`;
const templateId = `cs-std-${run}`;
const ownTemplateId = `cs-owncopy-${run}`;
const jobIds: string[] = [];

const schema = {
  sections: [
    { id: "kitchen", title: "Kitchen", fields: [
      { id: "kitchen.dishwasher", type: "yesno", includeNa: true, label: "Dishwasher emptied" },
      { id: "kitchen.bench", type: "checkbox", label: "Wipe benches" },
    ] },
  ],
};

let originalSettings: { value: unknown } | null = null;
let jobCounter = 0;

async function job(property = propertyId, daysAgo = 0) {
  jobCounter += 1;
  const id = `cs-job-${run}-${jobCounter}`;
  await m.client.job.create({ data: { id, jobNumber: `CS-${run}-${jobCounter}`, propertyId: property, jobType: JOB_TYPE, status: "COMPLETED", scheduledDate: new Date(Date.now() - daysAgo * 86_400_000) } });
  jobIds.push(id);
  return id;
}

async function clean(data: Record<string, unknown>, at: Date) {
  const jobId = await job();
  await m.client.formSubmission.create({ data: { jobId, templateId, submittedById: cleanerId, data, createdAt: at } });
  return jobId;
}

async function qaFail(category: string, at: Date) {
  const jobId = await job();
  await m.client.qaIssue.create({ data: { jobId, propertyId, cleanerId, raisedById: adminId, category, description: "Shower screen streaks", severity: "MAJOR", failVerdict: true, createdAt: at } });
}

const minutesAgo = (n: number) => new Date(Date.now() - n * 60_000);

describe.skipIf(!url)("checklist learning suggestions (database)", () => {
  beforeAll(async () => {
    const parsed = new URL(url!);
    if (!["localhost", "127.0.0.1", "[::1]"].includes(parsed.hostname) || !/^postgres(ql)?:$/.test(parsed.protocol)) throw new Error("Loopback DB required");
    m.client = new PrismaClient({ datasources: { db: { url } } });
    await m.client.$connect();
    originalSettings = await m.client.appSetting.findUnique({ where: { key: "app" }, select: { value: true } });
    const value = { ...((originalSettings?.value as Record<string, unknown>) ?? {}), propertyFormTemplateOverrides: { [ownPropertyId]: { [JOB_TYPE]: ownTemplateId } } };
    await m.client.appSetting.upsert({ where: { key: "app" }, create: { key: "app", value }, update: { value } });
    await m.client.user.create({ data: { id: adminId, email: `${adminId}@example.invalid`, name: "Hannah Lee", role: "ADMIN", isActive: true } });
    await m.client.user.create({ data: { id: opsId, email: `${opsId}@example.invalid`, name: "Omar Diaz", role: "OPS_MANAGER", isActive: false } });
    await m.client.user.create({ data: { id: cleanerId, email: `${cleanerId}@example.invalid`, name: "Mia Chen", role: "CLEANER", isActive: true } });
    await m.client.client.create({ data: { id: clientId, name: "Harbour View Stays" } });
    await m.client.property.create({ data: { id: propertyId, clientId, name: "Bondi Flat", address: "1 Campbell Pde", suburb: "Bondi", bedrooms: 1, bathrooms: 1 } });
    await m.client.property.create({ data: { id: ownPropertyId, clientId, name: "Coogee House", address: "2 Arden St", suburb: "Coogee", bedrooms: 2, bathrooms: 1 } });
    await m.client.formTemplate.create({ data: { id: templateId, name: "Spring clean", serviceType: JOB_TYPE, version: 901, schema, publishedAt: new Date() } });
    await m.client.formTemplate.create({ data: { id: ownTemplateId, name: "Coogee spring", serviceType: JOB_TYPE, version: 1, schema, publishedAt: new Date() } });
  }, 60_000);

  afterAll(async () => {
    if (!m.client) return;
    await m.client.notificationIntent.deleteMany({ where: { eventKey: CHECKLIST_SUGGESTED_EVENT, recipientId: { in: [adminId, opsId] } } });
    await m.client.notification.deleteMany({ where: { userId: { in: [adminId, opsId] } } });
    await m.client.checklistSuggestion.deleteMany({ where: { propertyId: { in: [propertyId, ownPropertyId] } } });
    await m.client.qaIssue.deleteMany({ where: { propertyId } });
    await m.client.formSubmission.deleteMany({ where: { jobId: { in: jobIds } } });
    await m.client.jobAssignment.deleteMany({ where: { jobId: { in: jobIds } } });
    await m.client.auditLog.deleteMany({ where: { OR: [{ userId: { in: [adminId, opsId, cleanerId] } }, { jobId: { in: jobIds } }] } });
    await m.client.job.deleteMany({ where: { id: { in: jobIds } } });
    await m.client.propertyChecklistExtras.deleteMany({ where: { propertyId: { in: [propertyId, ownPropertyId] } } });
    await m.client.formTemplate.deleteMany({ where: { id: { in: [templateId, ownTemplateId] } } });
    await m.client.property.deleteMany({ where: { id: { in: [propertyId, ownPropertyId] } } });
    await m.client.client.deleteMany({ where: { id: clientId } });
    await m.client.user.deleteMany({ where: { id: { in: [adminId, opsId, cleanerId] } } });
    if (originalSettings) await m.client.appSetting.update({ where: { key: "app" }, data: { value: originalSettings.value } });
    else await m.client.appSetting.deleteMany({ where: { key: "app" } });
    await m.client.$disconnect();
  });

  it("proposes Not done here for an item answered N/A in 3 of the last 5 cleans, once", async () => {
    await clean({ "kitchen.dishwasher": "na" }, minutesAgo(50));
    await clean({ "kitchen.dishwasher": true }, minutesAgo(40));
    await clean({ "kitchen.dishwasher": "na" }, minutesAgo(30));
    expect(await refreshChecklistSuggestions(propertyId, JOB_TYPE)).toBe(0);
    await clean({ "kitchen.dishwasher": "na" }, minutesAgo(20));
    expect(await refreshChecklistSuggestions(propertyId, JOB_TYPE)).toBe(1);
    expect(await refreshChecklistSuggestions(propertyId, JOB_TYPE)).toBe(0);
    const [suggestion] = await listChecklistSuggestions(propertyId, JOB_TYPE);
    expect(suggestion).toMatchObject({ kind: "REPEATED_NA", action: "HIDE", fieldId: "kitchen.dishwasher", label: "Dishwasher emptied" });
    expect(suggestion.why).toMatch(/^Answered N\/A in 3 of the last 4 /);
  });

  it("proposes a task for a QA category failed 3 times in 90 days", async () => {
    await qaFail("bathroom_detail", minutesAgo(15));
    await qaFail("bathroom_detail", minutesAgo(14));
    await qaFail("bathroom_detail", minutesAgo(13));
    await qaFail("bathroom_detail", new Date(Date.now() - 100 * 86_400_000));
    expect(await refreshChecklistSuggestions(propertyId, JOB_TYPE)).toBe(1);
    const qa = (await listChecklistSuggestions(propertyId, JOB_TYPE)).find((row) => row.kind === "QA_FAILURES")!;
    expect(qa).toMatchObject({ action: "ADD_TASK", label: "Extra check: Bathroom detail", requiresPhoto: true });
    expect(qa.why).toMatch(/3 times in 90 days/);
  });

  it("dismisses once, and proposes again only on new evidence after the decision", async () => {
    const qa = (await listChecklistSuggestions(propertyId, JOB_TYPE)).find((row) => row.kind === "QA_FAILURES")!;
    await dismissChecklistSuggestion(propertyId, qa.id, { id: opsId, role: "OPS_MANAGER" as never });
    await expect(dismissChecklistSuggestion(propertyId, qa.id, { id: adminId, role: "ADMIN" as never })).rejects.toMatchObject({ code: "ALREADY_DECIDED" });
    await expect(dismissChecklistSuggestion(ownPropertyId, qa.id, { id: adminId, role: "ADMIN" as never })).rejects.toBeInstanceOf(ChecklistSuggestionError);
    expect(await refreshChecklistSuggestions(propertyId, JOB_TYPE)).toBe(0);
    const audit = await m.client.auditLog.findFirst({ where: { entityId: qa.id, action: "CHECKLIST_SUGGESTION_DISMISSED" } });
    expect(audit.userId).toBe(opsId);
    await qaFail("bathroom_detail", new Date(Date.now() + 1_000));
    await qaFail("bathroom_detail", new Date(Date.now() + 2_000));
    expect(await refreshChecklistSuggestions(propertyId, JOB_TYPE, new Date(Date.now() + 3_000))).toBe(0);
    await qaFail("bathroom_detail", new Date(Date.now() + 4_000));
    expect(await refreshChecklistSuggestions(propertyId, JOB_TYPE, new Date(Date.now() + 5_000))).toBe(1);
  });

  it("accepts only in the checklist save, and only this property's pending suggestions", async () => {
    const na = (await listChecklistSuggestions(propertyId, JOB_TYPE)).find((row) => row.kind === "REPEATED_NA")!;
    await savePropertyChecklistExtras(propertyId, { revision: null, tasks: [], hiddenFieldIds: { [JOB_TYPE]: ["kitchen.dishwasher"] }, acceptedSuggestionIds: [na.id, "not-a-suggestion"] }, adminId, { actorRole: "ADMIN" });
    const row = await m.client.checklistSuggestion.findUnique({ where: { id: na.id } });
    expect(row).toMatchObject({ status: "ACCEPTED", decidedById: adminId, decidedByRole: "ADMIN" });
    expect(row.decidedAt).not.toBeNull();
    // Hidden now, so it is no longer a candidate.
    await clean({ "kitchen.dishwasher": "na" }, new Date(Date.now() + 6_000));
    const pendingNa = (await listChecklistSuggestions(propertyId, JOB_TYPE)).filter((suggestion) => suggestion.kind === "REPEATED_NA");
    await refreshChecklistSuggestions(propertyId, JOB_TYPE);
    expect(pendingNa).toEqual([]);
    expect((await listChecklistSuggestions(propertyId, JOB_TYPE)).filter((suggestion) => suggestion.kind === "REPEATED_NA")).toEqual([]);
  });

  it("records nothing for a job type on the property's own form copy", async () => {
    expect(await refreshChecklistSuggestions(ownPropertyId, JOB_TYPE)).toBe(0);
  });

  it("takes a cleaner's suggestion once, validates the item, and tells the office inbox only", async () => {
    const jobId = await job();
    await m.client.jobAssignment.create({ data: { jobId, userId: cleanerId } });
    const view = await loadCleanerChecklistSuggestView(jobId, cleanerId);
    expect(view.items.map((item) => item.id)).toEqual(["kitchen.bench"]);

    const input = { action: "ADD_TASK" as const, text: "Wipe the outdoor shower", note: "Sandy after every stay", requestKey: `key-${run}-1` };
    const first = await suggestChecklistChange(jobId, { id: cleanerId, name: "Mia Chen" }, input);
    expect(first.outcome).toBe("CREATED");
    const intents = await m.client.notificationIntent.findMany({ where: { id: { in: first.intentIds } } });
    expect(intents.length).toBeGreaterThan(0);
    expect(new Set(intents.map((row: { transport: string }) => row.transport))).toEqual(new Set(["INBOX"]));
    expect(intents.map((row: { recipientId: string }) => row.recipientId)).not.toContain(opsId);

    const again = await suggestChecklistChange(jobId, { id: cleanerId, name: "Mia Chen" }, input);
    expect(again).toMatchObject({ outcome: "REPLAYED", intentIds: [] });
    expect(again.suggestion.id).toBe(first.suggestion.id);
    await expect(suggestChecklistChange(jobId, { id: cleanerId }, { ...input, text: "Something else" })).rejects.toMatchObject({ code: "KEY_REUSED" });
    await expect(suggestChecklistChange(jobId, { id: cleanerId }, { action: "HIDE", fieldId: "kitchen.dishwasher", requestKey: `key-${run}-2` })).rejects.toMatchObject({ code: "NOT_ON_CHECKLIST" });

    const hide = await suggestChecklistChange(jobId, { id: cleanerId }, { action: "HIDE", fieldId: "kitchen.bench", requestKey: `key-${run}-3` });
    expect(hide.outcome).toBe("CREATED");
    const open = await suggestChecklistChange(jobId, { id: cleanerId }, { action: "HIDE", fieldId: "kitchen.bench", requestKey: `key-${run}-4` });
    expect(open.outcome).toBe("ALREADY_OPEN");

    const listed = await listChecklistSuggestions(propertyId, JOB_TYPE);
    expect(listed.filter((row) => row.kind === "CLEANER").map((row) => row.label).sort()).toEqual(["Wipe benches", "Wipe the outdoor shower"]);
    expect((await loadCleanerChecklistSuggestView(jobId, cleanerId)).sent).toHaveLength(2);
    expect(await m.client.auditLog.count({ where: { jobId, action: "CHECKLIST_SUGGESTION_SENT" } })).toBe(2);
  });
});
