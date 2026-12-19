// @vitest-environment node
/**
 * Moving a property from its own form copy to standard + extras, against a
 * real database (SNEEK_TEST_DATABASE_URL, a disposable loopback PostgreSQL;
 * run with --no-file-parallelism). Covers the switch (extras saved, copy
 * archived before the override is removed so it never becomes everyone's
 * standard), the stale and started-job refusals, a shared copy staying
 * active, undo, and the audit rows.
 */
import { randomUUID } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => {
  // getAppSettings reads the database only when a Node database URL is configured.
  if (process.env.SNEEK_TEST_DATABASE_URL && !process.env.DATABASE_URL) process.env.DATABASE_URL = process.env.SNEEK_TEST_DATABASE_URL;
  return { client: null as any };
});
vi.mock("@/lib/db", () => ({ db: new Proxy({}, { get(_target, key) { const value = m.client[key]; return typeof value === "function" ? value.bind(m.client) : value; } }) }));

import { MoveToLiveError, loadMoveToLiveView, moveToLive, undoMoveToLive } from "@/lib/checklists/move-to-live-service";
import { pickGlobalDefaultTemplate, collectPropertyScopedTemplateIds } from "@/lib/forms/resolve-job-template";
import { getAppSettings } from "@/lib/settings";

const url = process.env.SNEEK_TEST_DATABASE_URL;
const run = randomUUID().slice(0, 8);
const JOB_TYPE = "GUTTER_CLEANING";
const adminId = `mtl-admin-${run}`;
const clientId = `mtl-client-${run}`;
const propertyId = `mtl-prop-${run}`;
const otherPropertyId = `mtl-prop2-${run}`;
const standardId = `mtl-std-${run}`;
const ownId = `mtl-own-${run}`;
const sharedId = `mtl-shared-${run}`;
const jobId = `mtl-job-${run}`;

const standardSchema = {
  sections: [
    { id: "gutters", title: "Gutters", fields: [
      { id: "gutters.clear", type: "checkbox", label: "Clear all gutters" },
      { id: "gutters.downpipes", type: "checkbox", label: "Flush downpipes" },
    ] },
  ],
};
const ownSchema = {
  sections: [
    { id: "own", title: "Gutters", fields: [
      { id: "own.clear", type: "checkbox", label: "Clear all gutters!" },
      { id: "own.roof", type: "photo", label: "Photo of the roof valley" },
    ] },
  ],
};

let originalSettings: { value: unknown } | null = null;

async function setOverrides(overrides: Record<string, Record<string, string>>) {
  const row = await m.client.appSetting.findUnique({ where: { key: "app" } });
  const value = { ...((row?.value as Record<string, unknown>) ?? {}), propertyFormTemplateOverrides: overrides };
  await m.client.appSetting.upsert({ where: { key: "app" }, create: { key: "app", value }, update: { value } });
}

async function overridesFor(id: string) {
  return (await getAppSettings()).propertyFormTemplateOverrides?.[id];
}

describe.skipIf(!url)("move a property's own copy to standard + extras (database)", () => {
  beforeAll(async () => {
    const parsed = new URL(url!);
    if (!["localhost", "127.0.0.1", "[::1]"].includes(parsed.hostname) || !/^postgres(ql)?:$/.test(parsed.protocol)) throw new Error("Loopback DB required");
    m.client = new PrismaClient({ datasources: { db: { url } } });
    await m.client.$connect();
    originalSettings = await m.client.appSetting.findUnique({ where: { key: "app" }, select: { value: true } });
    await m.client.user.create({ data: { id: adminId, email: `${adminId}@example.invalid`, name: "Hannah Lee", role: "ADMIN", isActive: false } });
    await m.client.client.create({ data: { id: clientId, name: "Harbour View Stays" } });
    await m.client.property.create({ data: { id: propertyId, clientId, name: "Bondi Flat", address: "1 Campbell Pde", suburb: "Bondi", bedrooms: 2, bathrooms: 1 } });
    await m.client.property.create({ data: { id: otherPropertyId, clientId, name: "Coogee House", address: "2 Arden St", suburb: "Coogee", bedrooms: 3, bathrooms: 2 } });
    await m.client.formTemplate.create({ data: { id: ownId, name: "Bondi gutters", serviceType: JOB_TYPE, version: 1, schema: ownSchema, publishedAt: new Date() } });
    await m.client.formTemplate.create({ data: { id: sharedId, name: "Shared gutters", serviceType: JOB_TYPE, version: 2, schema: ownSchema, publishedAt: new Date() } });
    await m.client.formTemplate.create({ data: { id: standardId, name: "Gutter cleaning", serviceType: JOB_TYPE, version: 900, schema: standardSchema, publishedAt: new Date() } });
  }, 60_000);

  afterAll(async () => {
    if (!m.client) return;
    await m.client.job.deleteMany({ where: { id: jobId } });
    await m.client.auditLog.deleteMany({ where: { userId: adminId } });
    await m.client.propertyChecklistExtras.deleteMany({ where: { propertyId: { in: [propertyId, otherPropertyId] } } });
    await m.client.formTemplate.deleteMany({ where: { id: { in: [ownId, sharedId, standardId] } } });
    await m.client.property.deleteMany({ where: { id: { in: [propertyId, otherPropertyId] } } });
    await m.client.client.deleteMany({ where: { id: clientId } });
    await m.client.user.deleteMany({ where: { id: adminId } });
    if (originalSettings) await m.client.appSetting.update({ where: { key: "app" }, data: { value: originalSettings.value } });
    else await m.client.appSetting.deleteMany({ where: { key: "app" } });
    await m.client.$disconnect();
  });

  it("shows the difference between the own copy and the standard", async () => {
    await setOverrides({ [propertyId]: { [JOB_TYPE]: ownId } });
    const view = await loadMoveToLiveView(propertyId, JOB_TYPE);
    expect(view.ownCopy.id).toBe(ownId);
    expect(view.standard.id).toBe(standardId);
    expect(view.revision).toBeNull();
    expect(view.difference.matched).toBe(1);
    expect(view.difference.onlyInCopy.map((item) => item.key)).toEqual(["own.roof"]);
    expect(view.difference.onlyInCopy[0].requiresPhoto).toBe(true);
    expect(view.difference.onlyInLive.map((item) => item.id)).toEqual(["gutters.downpipes"]);
  });

  it("refuses while a job of that type has started, and when the review is stale", async () => {
    await m.client.job.create({ data: { id: jobId, jobNumber: `MTL-${run}`, propertyId, jobType: JOB_TYPE, status: "IN_PROGRESS", scheduledDate: new Date() } });
    const view = await loadMoveToLiveView(propertyId, JOB_TYPE);
    expect(view.startedJobs).toHaveLength(1);
    await expect(moveToLive(propertyId, { jobType: JOB_TYPE, ownTemplateId: ownId, revision: null, keep: [], notDoneHere: [] }, adminId))
      .rejects.toMatchObject({ code: "JOB_STARTED", status: 409 });
    await m.client.job.update({ where: { id: jobId }, data: { status: "COMPLETED" } });
    await expect(moveToLive(propertyId, { jobType: JOB_TYPE, ownTemplateId: ownId, revision: 4, keep: [], notDoneHere: [] }, adminId))
      .rejects.toMatchObject({ code: "STALE" });
    await expect(moveToLive(propertyId, { jobType: JOB_TYPE, ownTemplateId: sharedId, revision: null, keep: [], notDoneHere: [] }, adminId))
      .rejects.toBeInstanceOf(MoveToLiveError);
    expect(await overridesFor(propertyId)).toEqual({ [JOB_TYPE]: ownId });
  });

  it("switches: saves the kept tasks and not-done items, archives the copy, removes the override and audits", async () => {
    const result = await moveToLive(propertyId, { jobType: JOB_TYPE, ownTemplateId: ownId, revision: null, keep: ["own.roof"], notDoneHere: ["gutters.downpipes", "not-in-difference"] }, adminId);
    expect(result).toEqual({ jobType: JOB_TYPE, ownTemplateId: ownId, keptTasks: 1, notDoneHere: 1, ownCopyArchived: true });

    const extras = await m.client.propertyChecklistExtras.findUnique({ where: { propertyId } });
    expect(extras.tasks).toHaveLength(1);
    expect(extras.tasks[0]).toMatchObject({ label: "Photo of the roof valley", requiresPhoto: true, jobTypes: [JOB_TYPE] });
    expect(extras.hiddenFieldIds).toEqual({ [JOB_TYPE]: ["gutters.downpipes"] });

    const own = await m.client.formTemplate.findUnique({ where: { id: ownId } });
    expect(own.isActive).toBe(false);
    expect(own.archivedAt).not.toBeNull();
    expect(await overridesFor(propertyId)).toBeUndefined();

    // The archived copy can never become the standard for every property.
    const settings = await getAppSettings();
    const templates = await m.client.formTemplate.findMany({ where: { serviceType: JOB_TYPE } });
    expect(pickGlobalDefaultTemplate(templates, JOB_TYPE, collectPropertyScopedTemplateIds(settings.propertyFormTemplateOverrides))?.id).toBe(standardId);

    const audit = await m.client.auditLog.findFirst({ where: { entityId: propertyId, action: "PROPERTY_CHECKLIST_MOVED_TO_LIVE" } });
    expect(audit.before).toEqual({ jobType: JOB_TYPE, ownTemplateId: ownId });
    expect(audit.after).toMatchObject({ standardTemplateId: standardId, keptTasks: 1, notDoneHere: 1, ownCopyArchived: true });
    await expect(loadMoveToLiveView(propertyId, JOB_TYPE)).rejects.toMatchObject({ code: "NOT_OWN_COPY" });
  });

  it("undo points the job type back at the copy and makes it active again", async () => {
    await undoMoveToLive(propertyId, JOB_TYPE, ownId, adminId);
    expect(await overridesFor(propertyId)).toEqual({ [JOB_TYPE]: ownId });
    const own = await m.client.formTemplate.findUnique({ where: { id: ownId } });
    expect(own.isActive).toBe(true);
    expect(own.archivedAt).toBeNull();
    const audit = await m.client.auditLog.findFirst({ where: { entityId: propertyId, action: "PROPERTY_CHECKLIST_MOVE_UNDONE" } });
    expect(audit.after).toEqual({ jobType: JOB_TYPE, ownTemplateId: ownId, reactivated: true });

    // A second switch keeps the existing task and does not duplicate it.
    const view = await loadMoveToLiveView(propertyId, JOB_TYPE);
    expect(view.revision).toBe(1);
    const again = await moveToLive(propertyId, { jobType: JOB_TYPE, ownTemplateId: ownId, revision: 1, keep: ["own.roof"], notDoneHere: [] }, adminId);
    expect(again.keptTasks).toBe(0);
    const extras = await m.client.propertyChecklistExtras.findUnique({ where: { propertyId } });
    expect(extras.tasks.filter((task: { removedAt?: string }) => !task.removedAt)).toHaveLength(1);
  });

  it("refuses to undo onto a copy archived in Forms, not by a switch", async () => {
    await m.client.formTemplate.update({ where: { id: sharedId }, data: { isActive: false, archivedAt: new Date() } });
    await expect(undoMoveToLive(otherPropertyId, JOB_TYPE, sharedId, adminId)).rejects.toMatchObject({ code: "STALE" });
    await m.client.formTemplate.update({ where: { id: sharedId }, data: { isActive: true, archivedAt: null } });
  });

  it("keeps a copy another property still uses active", async () => {
    await setOverrides({ [propertyId]: { [JOB_TYPE]: sharedId }, [otherPropertyId]: { [JOB_TYPE]: sharedId } });
    const view = await loadMoveToLiveView(propertyId, JOB_TYPE);
    const result = await moveToLive(propertyId, { jobType: JOB_TYPE, ownTemplateId: sharedId, revision: view.revision, keep: [], notDoneHere: [] }, adminId);
    expect(result.ownCopyArchived).toBe(false);
    const shared = await m.client.formTemplate.findUnique({ where: { id: sharedId } });
    expect(shared.isActive).toBe(true);
    expect(await overridesFor(propertyId)).toBeUndefined();
    expect(await overridesFor(otherPropertyId)).toEqual({ [JOB_TYPE]: sharedId });
  });
});
