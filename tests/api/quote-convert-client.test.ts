import { beforeEach, describe, expect, it, vi } from "vitest";

// A quote with no client used to stop "Create from address" dead. Converting
// can now pick an existing client or create one (2026-12-19).

const m = vi.hoisted(() => ({
  quote: null as Record<string, unknown> | null,
  assignedCount: 1,
  createdClients: [] as Array<{ input: Record<string, unknown>; key: string | null }>,
  propertyCreates: [] as Array<Record<string, unknown>>,
  quoteAssignments: [] as Array<Record<string, unknown>>,
  leadUpdates: [] as Array<Record<string, unknown>>,
  loginRefusal: null as string | null,
  existingClient: null as { id: string; isActive: boolean } | null,
}));

vi.mock("@/lib/auth/session", () => ({
  requireRole: vi.fn(async () => ({ user: { id: "admin-1", role: "ADMIN", heldRoles: ["ADMIN"] } })),
}));
vi.mock("@/lib/accounts/account-creator", () => ({ resolveAccountCreator: vi.fn(async () => ({})) }));
vi.mock("@/lib/accounts/create-account-rules", () => ({ clientLoginRefusal: vi.fn(() => m.loginRefusal) }));
vi.mock("@/lib/clients/create-client", () => {
  class ClientCreateError extends Error {
    constructor(readonly status: number, message: string, readonly field?: string) { super(message); }
  }
  return {
    ClientCreateError,
    createClientWithLogin: vi.fn(async (input: Record<string, unknown>, _actor: unknown, key: string | null) => {
      m.createdClients.push({ input, key });
      return { client: { id: "client-new", name: input.name, email: input.email ?? null }, replayed: false, login: null, xeroLinked: false };
    }),
  };
});
vi.mock("@/lib/jobs/job-number", () => ({ reserveJobNumber: vi.fn(async () => "J-1") }));
vi.mock("@/lib/jobs/preferred-cleaner", () => ({ assignPreferredCleanerIfAvailable: vi.fn(async () => null) }));
vi.mock("@/lib/quotes/events", () => ({ recordQuoteEvent: vi.fn(async () => {}) }));
vi.mock("@/lib/notifications/lifecycle", () => ({ sendLifecycleEmail: vi.fn(async () => {}) }));
vi.mock("@/lib/forms/job-scoped-template", () => ({ materializeJobScopedFormTemplate: vi.fn(async () => "tpl"), quoteScopeTemplateName: vi.fn(() => "scope") }));
vi.mock("@/lib/checklists/store", () => ({ getChecklist: vi.fn(async () => null) }));
vi.mock("@/lib/logger", () => ({ logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() } }));
vi.mock("@/lib/db", () => {
  const tx = {
    quote: {
      updateMany: vi.fn(async (args: Record<string, unknown>) => { m.quoteAssignments.push(args); return { count: m.assignedCount }; }),
      update: vi.fn(async () => ({})),
    },
    quoteLead: { updateMany: vi.fn(async (args: Record<string, unknown>) => { m.leadUpdates.push(args); return { count: 1 }; }) },
    property: {
      create: vi.fn(async (args: { data: Record<string, unknown> }) => { m.propertyCreates.push(args.data); return { id: "property-new" }; }),
      findUnique: vi.fn(async () => null),
      update: vi.fn(async () => ({})),
    },
  };
  return {
    db: {
      quote: { findUnique: vi.fn(async () => m.quote) },
      client: { findUnique: vi.fn(async () => m.existingClient) },
      $transaction: vi.fn(async (fn: (client: typeof tx) => unknown) => fn(tx)),
    },
  };
});

import { POST } from "@/app/api/admin/quotes/[id]/convert-to-job/route";

const address = { address: "6-12 Courallie Ave, Homebush West NSW 2140", suburb: "Homebush West" };

function call(body: Record<string, unknown>) {
  return POST(new Request("http://test/api", { method: "POST", body: JSON.stringify(body) }) as never, { params: { id: "quote-1" } });
}

beforeEach(() => {
  m.quote = { id: "quote-1", status: "SENT", clientId: null, leadId: "lead-1", convertedJobId: null, frequency: null, notes: null, serviceType: "END_OF_LEASE", serviceAddress: address.address, serviceSuburb: address.suburb };
  m.assignedCount = 1;
  m.createdClients.length = 0;
  m.propertyCreates.length = 0;
  m.quoteAssignments.length = 0;
  m.leadUpdates.length = 0;
  m.loginRefusal = null;
  m.existingClient = null;
});

describe("converting a quote that has no client", () => {
  it("creates the client, attaches it to the quote and lead, and builds the property under it", async () => {
    const res = await call({ createJob: false, newProperty: address, newClient: { name: "Ana Lee", email: "ana@example.com", portalInvite: false, idempotencyKey: "key-12345678" } });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.client).toMatchObject({ id: "client-new", created: true, invited: false });
    expect(m.createdClients[0].key).toBe("quote-convert:quote-1:key-12345678");
    expect(m.createdClients[0].input).toMatchObject({ name: "Ana Lee", email: "ana@example.com", portalLogin: false, suburb: "Homebush West" });
    expect(m.quoteAssignments[0]).toEqual({ where: { id: "quote-1", clientId: null }, data: { clientId: "client-new" } });
    expect(m.leadUpdates[0]).toMatchObject({ where: { id: "lead-1", clientId: null }, data: { clientId: "client-new" } });
    expect(m.propertyCreates[0]).toMatchObject({ clientId: "client-new", suburb: "Homebush West" });
  });

  it("uses a chosen existing client", async () => {
    m.existingClient = { id: "client-old", isActive: true };
    const res = await call({ createJob: false, newProperty: address, existingClientId: "client-old" });
    expect(res.status).toBe(200);
    expect(m.createdClients).toHaveLength(0);
    expect(m.propertyCreates[0]).toMatchObject({ clientId: "client-old" });
  });

  it("refuses an archived or missing existing client", async () => {
    m.existingClient = { id: "client-old", isActive: false };
    const res = await call({ createJob: false, newProperty: address, existingClientId: "client-old" });
    expect(res.status).toBe(400);
    expect(m.propertyCreates).toHaveLength(0);
  });

  it("still explains what is missing when no client is chosen", async () => {
    const res = await call({ createJob: false, newProperty: address });
    expect(res.status).toBe(400);
    expect((await res.json()).error).toMatch(/choose or create a client/i);
  });

  it("does not create a portal login the actor may not create", async () => {
    m.loginRefusal = "Not while testing as someone else.";
    const res = await call({ createJob: false, newProperty: address, newClient: { name: "Ana", email: "ana@example.com", portalInvite: true, idempotencyKey: "key-12345678" } });
    expect(res.status).toBe(403);
    expect(m.createdClients).toHaveLength(0);
  });

  it("refuses to replace a client the quote already has", async () => {
    m.quote = { ...m.quote!, clientId: "client-x" };
    const res = await call({ createJob: false, newProperty: address, newClient: { name: "Ana", portalInvite: false, idempotencyKey: "key-12345678" } });
    expect(res.status).toBe(409);
    expect(m.createdClients).toHaveLength(0);
  });

  it("stops when the quote was given a client meanwhile", async () => {
    m.assignedCount = 0;
    const res = await call({ createJob: false, newProperty: address, newClient: { name: "Ana", portalInvite: false, idempotencyKey: "key-12345678" } });
    expect(res.status).toBe(400);
    expect((await res.json()).error).toMatch(/meanwhile/);
    expect(m.propertyCreates).toHaveLength(0);
  });
});
