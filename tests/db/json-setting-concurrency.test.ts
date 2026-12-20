// @vitest-environment node
/**
 * Extended profiles and sign-in state each live in one AppSetting row that is
 * rewritten on every save. Against a real database (SNEEK_TEST_DATABASE_URL, a
 * disposable loopback PostgreSQL; run with --no-file-parallelism): many saves
 * at the same moment, for different people and for the same person, and none
 * is lost.
 */
import { randomUUID } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({ client: null as any }));
vi.mock("@/lib/db", () => ({ db: new Proxy({}, { get(_target, key) { const value = m.client[key]; return typeof value === "function" ? value.bind(m.client) : value; } }) }));

import { getUserExtendedProfile, getUserExtendedProfiles, upsertUserExtendedProfile } from "@/lib/accounts/user-details";
import { getAuthUserState, upsertAuthUserState } from "@/lib/auth/account-state";

const url = process.env.SNEEK_TEST_DATABASE_URL;
const run = randomUUID().slice(0, 8);
const PEOPLE = 40;
const ids = Array.from({ length: PEOPLE }, (_unused, index) => `jsc-${run}-${index}`);
const KEYS = ["user_extended_profiles_v1", "auth_user_state_v1"];
let saved: { key: string; value: unknown }[] = [];

describe.skipIf(!url)("saves to a shared settings row at the same moment", () => {
  beforeAll(async () => {
    m.client = new PrismaClient({ datasources: { db: { url } } });
    saved = await m.client.appSetting.findMany({ where: { key: { in: KEYS } }, select: { key: true, value: true } });
    await m.client.appSetting.deleteMany({ where: { key: { in: KEYS } } });
  });

  afterAll(async () => {
    await m.client.appSetting.deleteMany({ where: { key: { in: KEYS } } });
    for (const row of saved) await m.client.appSetting.create({ data: { key: row.key, value: row.value as any } });
    await m.client.$disconnect();
  });

  it("keeps every person's profile when forty are saved together, starting from no row", async () => {
    await Promise.all(ids.map((id, index) => upsertUserExtendedProfile(id, { address: `${index} Test Street`, jobTitle: `Role ${index}` })));
    const profiles = await getUserExtendedProfiles(ids);
    expect(profiles.size).toBe(PEOPLE);
    ids.forEach((id, index) => expect(profiles.get(id)?.address).toBe(`${index} Test Street`));
  });

  it("keeps both changes when two different fields of one person are saved together", async () => {
    const id = ids[0];
    await Promise.all([
      upsertUserExtendedProfile(id, { department: "Operations" }),
      upsertUserExtendedProfile(id, { bankDetails: { accountName: "Test", bankName: "Bank", bsb: "062245", accountNumber: "10614398" } }),
      upsertUserExtendedProfile(id, { baseLocation: "Sydney" }),
    ]);
    const profile = await getUserExtendedProfile(id);
    expect(profile).toMatchObject({ department: "Operations", baseLocation: "Sydney", address: "0 Test Street" });
    expect(profile?.bankDetails?.bsb).toBe("062245");
  });

  it("keeps every person's sign-in state when forty are saved together", async () => {
    await Promise.all(ids.map((id, index) => upsertAuthUserState(id, { requiresOnboarding: index % 2 === 0, tutorialSeen: true })));
    const states = await Promise.all(ids.map((id) => getAuthUserState(id)));
    states.forEach((state, index) => {
      expect(state?.tutorialSeen).toBe(true);
      expect(state?.requiresOnboarding).toBe(index % 2 === 0);
    });
  });

  it("keeps both flags when two are set for one person together", async () => {
    const id = ids[1];
    await Promise.all([upsertAuthUserState(id, { welcomeEmailSent: true }), upsertAuthUserState(id, { profileCreationNotified: true })]);
    expect(await getAuthUserState(id)).toMatchObject({ welcomeEmailSent: true, profileCreationNotified: true, tutorialSeen: true });
  });
});
