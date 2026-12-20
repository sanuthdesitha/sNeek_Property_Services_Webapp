// @vitest-environment node
import { describe, expect, it, vi } from "vitest";

// robots.txt and sitemap.xml are for search engines: the middleware must not
// run on them (it redirected them to sign-in on the live site until 2026-12-20).
vi.mock("next-auth/middleware", () => ({ withAuth: (handler: unknown) => handler }));
vi.mock("@/lib/auth/impersonation", () => ({ IMPERSONATION_COOKIE: "sneek.test-as", readImpersonationTicket: async () => null, isReadOnlySafeMethod: () => true }));
import { config } from "@/middleware";

const matcher = new RegExp(`^${config.matcher[0]}$`);

describe("middleware matcher", () => {
  it("leaves robots.txt and sitemap.xml to their routes", () => {
    expect(matcher.test("/robots.txt")).toBe(false);
    expect(matcher.test("/sitemap.xml")).toBe(false);
  });

  it("still runs on pages and APIs, including look-alike paths", () => {
    for (const path of ["/", "/v2/admin", "/api/admin/jobs", "/robots.txt.bak", "/sitemap.xml/extra", "/login"]) {
      expect(matcher.test(path), path).toBe(true);
    }
  });
});
