// @vitest-environment node
/**
 * Live checklist build against a real database (SNEEK_TEST_DATABASE_URL, a
 * disposable loopback PostgreSQL; run with --no-file-parallelism): property
 * extras saves (revision guard, concurrent saves, tombstones, audit), the job
 * form built live from the standard form, and the onboarding checklist save
 * (keeps formMeta, revision guard, refused after activation).
 */
import { randomUUID } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({ client: null as any }));
vi.mock("@/lib/db", () => ({ db: new Proxy({}, { get(_target, key) { const value = m.client[key]; return typeof value === "function" ? value.bind(m.client) : value; } }) }));

import { ChecklistExtrasConflict, savePropertyChecklistExtras } from "@/lib/checklists/live-build-service";
import { resolveEffectiveJobForm } from "@/lib/forms/resolve-effective-job-form";
import { loadSurveyLiveChecklist, saveSurveyLiveChecklist, SurveyChecklistError } from "@/lib/onboarding/approval/live-checklist-service";

const url = process.env.SNEEK_TEST_DATABASE_URL;
const run = randomUUID().slice(0, 8);
const adminId = `lcb-admin-${run}`;
const clientId = `lcb-client-${run}`;
const propertyId = `lcb-prop-${run}`;
const surveyIds: string[] = [];

const standardSchema = {
  sections: [
    { id: "kitchen", title: "Kitchen", fields: [
      { id: "kitchen.bench", type: "checkbox", label: "Wipe benches", required: true },
      { id: "kitchen.sink", type: "checkbox", label: "Clean sink", required: true },
    ] },
  ],
};
const standardTemplate = { id: `lcb-tpl-${run}`, name: "General clean", version: 4, serviceType: "GENERAL_CLEAN", isActive: true, isJobScoped: false, publishedAt: new Date(), createdAt: new Date(), updatedAt: new Date(), schema: standardSchema };

describe.skipIf(!url)("live checklist build (database)", () => {
  beforeAll(async () => {
    const parsed = new URL(url!);
    if (!["localhost", "127.0.0.1", "[::1]"].includes(parsed.hostname) || !/^postgres(ql)?:$/.test(parsed.protocol)) throw new Error("Loopback DB required");
    m.client = new PrismaClient({ datasources: { db: { url } } });
    await m.client.$connect();
    await m.client.user.create({ data: { id: adminId, email: `${adminId}@example.invalid`, name: "Hannah Lee", role: "ADMIN", isActive: false } });
    await m.client.client.create({ data: { id: clientId, name: "Harbour View Stays" } });
    await m.client.property.create({ data: { id: propertyId, clientId, name: "Bondi Flat", address: "1 Campbell Pde", suburb: "Bondi", bedrooms: 2, bathrooms: 1, hasBalcony: false, features: { coffeeMachine: true } } });
  }, 60_000);

  afterAll(async () => {
    if (!m.client) return;
    await m.client.propertyOnboardingSurvey.deleteMany({ where: { id: { in: surveyIds } } });
    await m.client.auditLog.deleteMany({ where: { userId: adminId } });
    await m.client.property.deleteMany({ where: { id: propertyId } });
    await m.client.client.deleteMany({ where: { id: clientId } });
    await m.client.user.deleteMany({ where: { id: adminId } });
    await m.client.$disconnect();
  });

  it("creates extras once, refuses a stale or duplicate first save, and audits", async () => {
    const first = await savePropertyChecklistExtras(propertyId, { revision: null, tasks: [{ id: "t1", label: "Water plants", requiresPhoto: true }], hiddenFieldIds: { GENERAL_CLEAN: ["kitchen.sink"] } }, adminId);
    expect(first.revision).toBe(1);
    await expect(savePropertyChecklistExtras(propertyId, { revision: null, tasks: [], hiddenFieldIds: {} }, adminId)).rejects.toBeInstanceOf(ChecklistExtrasConflict);
    await expect(savePropertyChecklistExtras(propertyId, { revision: 0, tasks: [], hiddenFieldIds: {} }, adminId)).rejects.toBeInstanceOf(ChecklistExtrasConflict);
    const audits = await m.client.auditLog.count({ where: { entityId: propertyId, action: "PROPERTY_CHECKLIST_EXTRAS_SAVED" } });
    expect(audits).toBe(1);
  });

  it("lets exactly one of two saves from the same revision win", async () => {
    const results = await Promise.allSettled([
      savePropertyChecklistExtras(propertyId, { revision: 1, tasks: [{ id: "t1", label: "Water plants A" }], hiddenFieldIds: {} }, adminId),
      savePropertyChecklistExtras(propertyId, { revision: 1, tasks: [{ id: "t1", label: "Water plants B" }], hiddenFieldIds: {} }, adminId),
    ]);
    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    const loser = results.find((result) => result.status === "rejected") as PromiseRejectedResult;
    expect(loser.reason).toBeInstanceOf(ChecklistExtrasConflict);
    const row = await m.client.propertyChecklistExtras.findUnique({ where: { propertyId } });
    expect(row.revision).toBe(2);
  });

  it("keeps a removed task as a tombstone", async () => {
    const saved = await savePropertyChecklistExtras(propertyId, { revision: 2, tasks: [{ id: "t2", label: "Descale kettle" }], hiddenFieldIds: { GENERAL_CLEAN: ["kitchen.sink"] } }, adminId);
    expect(saved.tasks.find((task) => task.id === "t1")?.removedAt).toBeTruthy();
    expect(saved.tasks.find((task) => task.id === "t2")?.removedAt).toBeNull();
  });

  it("builds the job form live: amenity section, own task, hidden item removed", async () => {
    const database = {
      formTemplate: { findMany: async () => [standardTemplate] },
      propertyChecklistExtras: m.client.propertyChecklistExtras,
      property: m.client.property,
    } as never;
    const resolved = await resolveEffectiveJobForm({ jobType: "GENERAL_CLEAN" as never, propertyId, isRework: false, internalNotes: null }, { propertyFormTemplateOverrides: {} }, { database });
    expect(resolved.liveBuild).toBe(true);
    const schema = resolved.template!.schema as { sections: Array<{ id: string; fields: Array<{ id: string }> }> };
    const ids = schema.sections.map((section) => section.id);
    expect(ids).toEqual(expect.arrayContaining(["kitchen", "coffeeMachine", "property-tasks"]));
    const kitchen = schema.sections.find((section) => section.id === "kitchen")!;
    expect(kitchen.fields.map((field) => field.id)).toEqual(["kitchen.bench"]);
    expect(schema.sections.find((section) => section.id === "property-tasks")!.fields.map((field) => field.id)).toEqual(["property-task.t2"]);
  });

  it("uses a property's own form copy unchanged (no live build)", async () => {
    const ownCopy = { ...standardTemplate, id: `lcb-own-${run}`, name: "Bondi own copy" };
    const database = { formTemplate: { findMany: async () => [standardTemplate, ownCopy] }, propertyChecklistExtras: m.client.propertyChecklistExtras, property: m.client.property } as never;
    const resolved = await resolveEffectiveJobForm({ jobType: "GENERAL_CLEAN" as never, propertyId, isRework: false, internalNotes: null }, { propertyFormTemplateOverrides: { [propertyId]: { GENERAL_CLEAN: ownCopy.id } } }, { database });
    expect(resolved.liveBuild).toBe(false);
    expect(resolved.template!.id).toBe(ownCopy.id);
  });

  async function survey(tag: string, status: "DRAFT" | "APPROVED") {
    const row = await m.client.propertyOnboardingSurvey.create({
      data: {
        surveyNumber: `LCB-${run}-${tag}`,
        status,
        submittedById: adminId,
        existingClientId: clientId,
        propertyName: `Checklist House ${tag}`,
        bedrooms: 2,
        bathrooms: 1,
        hasBalcony: true,
        adminOverrides: { formMeta: { selectedJobTypes: ["GENERAL_CLEAN"], scenarios: { hasPets: true } }, cleanerCount: 2 },
        specialRequests: { create: [{ description: "Check the pool gate", priority: "URGENT", area: "Outdoor" }] },
      },
    });
    surveyIds.push(row.id);
    return row.id;
  }

  it("onboarding: preview shows special requests and amenities; save keeps formMeta and other keys", async () => {
    const id = await survey("a", "DRAFT");
    const view = await loadSurveyLiveChecklist(id, null, null);
    expect(view!.jobTypes.map((option) => option.jobType)).toEqual(["GENERAL_CLEAN"]);
    expect(view!.features.petFriendly).toBe(true);
    if (view!.selected?.template) {
      const own = view!.selected.sections.find((section) => section.origin === "property");
      expect(own?.items[0].label).toBe("Outdoor: Check the pool gate");
    }
    const saved = await saveSurveyLiveChecklist(id, { revision: 0, hiddenFieldIds: { GENERAL_CLEAN: ["kitchen.sink"] }, features: { pool: true, petFriendly: false } }, adminId);
    expect(saved.revision).toBe(1);
    const row = await m.client.propertyOnboardingSurvey.findUnique({ where: { id } });
    expect(row.adminOverrides.formMeta.selectedJobTypes).toEqual(["GENERAL_CLEAN"]);
    expect(row.adminOverrides.cleanerCount).toBe(2);
    expect(row.adminOverrides.checklist.features).toEqual({ pool: true, petFriendly: false });
    expect(row.adminOverrides.liveChecklist).toMatchObject({ hiddenFieldIds: { GENERAL_CLEAN: ["kitchen.sink"] }, revision: 1, reviewedById: adminId });
    const after = await loadSurveyLiveChecklist(id, "GENERAL_CLEAN", null);
    expect(after!.features).toMatchObject({ pool: true, petFriendly: false });
  });

  it("onboarding: a stale save and a save after activation are refused with 409", async () => {
    const id = await survey("b", "DRAFT");
    await saveSurveyLiveChecklist(id, { revision: 0, hiddenFieldIds: {}, features: {} }, adminId);
    await expect(saveSurveyLiveChecklist(id, { revision: 0, hiddenFieldIds: {}, features: {} }, adminId)).rejects.toMatchObject({ status: 409 });
    const approved = await survey("c", "APPROVED");
    const error = await saveSurveyLiveChecklist(approved, { revision: 0, hiddenFieldIds: {}, features: {} }, adminId).catch((err) => err);
    expect(error).toBeInstanceOf(SurveyChecklistError);
    expect(error.status).toBe(409);
  });
});
