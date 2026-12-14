import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/db", () => ({ db: {} }));

import { renderLifecycleEmail } from "@/lib/notifications/lifecycle";

type Ctx = Parameters<typeof renderLifecycleEmail>[1];

const ctx: Ctx = {
  companyName: "sNeek & Co",
  clientId: "c1",
  clientName: "<img/src=x/onerror=alert(1)> Smith",
  jobId: "j1",
  jobNumber: "JOB-000001",
  propertyName: "<script>alert(2)</script> House",
  serviceLabel: "Airbnb",
  scheduledText: "Mon 14 Dec",
  portalUrl: "https://example.test/client",
  notificationsEnabled: true,
};

describe("renderLifecycleEmail body", () => {
  it("escapes names typed by people", () => {
    const { html } = renderLifecycleEmail("BOOKING_CONFIRMED", ctx);
    expect(html).not.toContain("<img");
    expect(html).not.toContain("<script>");
    expect(html).toContain("&lt;img/src=x/onerror=alert(1)&gt;");
    expect(html).toContain("&lt;script&gt;alert(2)&lt;/script&gt; House");
  });

  it("escapes the cleaner name and the reason", () => {
    const { html } = renderLifecycleEmail("CLEANER_REASSIGNED", ctx, { cleanerName: "<b>x</b>", reason: "<i>late</i>" });
    expect(html).toContain("&lt;b&gt;x&lt;/b&gt;");
    expect(html).toContain("&lt;i&gt;late&lt;/i&gt;");
  });

  it("keeps the subject as plain text", () => {
    const { subject } = renderLifecycleEmail("BOOKING_CONFIRMED", ctx);
    expect(subject).toContain("sNeek & Co");
    expect(subject).not.toContain("&amp;");
  });

  it("keeps HTML the office wrote for a custom message", () => {
    const { html } = renderLifecycleEmail("CUSTOM", ctx, { bodyHtml: "<p><strong>Hello</strong></p>" });
    expect(html).toContain("<p><strong>Hello</strong></p>");
  });
});
