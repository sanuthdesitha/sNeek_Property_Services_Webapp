import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/db", () => ({ db: {} }));

import { safeUploadExtension } from "@/lib/uploads/validate";
import { uploadKeyOwnerId } from "@/lib/uploads/ownership";
import { jsonLdScript } from "@/lib/utils/json-ld";
import { isPrivateIp } from "@/lib/security/ssrf";
import { toPublicGateway } from "@/lib/payments/gateway-public";
import { requireServerSecret } from "@/lib/security/server-secret";
import { ratingTokenStatus, buildRatingToken } from "@/lib/client/ratings";

describe("safeUploadExtension", () => {
  it("keeps an ordinary extension, lower-cased", () => {
    expect(safeUploadExtension("photo.JPG")).toBe("jpg");
    expect(safeUploadExtension("clip.final.mp4")).toBe("mp4");
  });

  it("never lets the file name add key segments", () => {
    const extension = safeUploadExtension("x.a/office-user-id/y");
    expect(extension).toBe("bin");
    expect(uploadKeyOwnerId(`evidence/cleaner-1/uuid.${extension}`)).toBe("cleaner-1");
  });

  it("falls back for a missing or odd extension", () => {
    expect(safeUploadExtension("README")).toBe("bin");
    expect(safeUploadExtension("a.verylongextension")).toBe("bin");
    expect(safeUploadExtension("a.j pg")).toBe("bin");
  });
});

describe("jsonLdScript", () => {
  it("cannot close the script tag and keeps the data identical", () => {
    const data = { headline: "</script><script>alert(1)</script>" };
    const out = jsonLdScript(data);
    expect(out).not.toContain("<");
    expect(JSON.parse(out)).toEqual(data);
  });
});

describe("isPrivateIp", () => {
  it("treats a hex IPv4-mapped loopback or private address as private", () => {
    expect(isPrivateIp("::ffff:7f00:1")).toBe(true);
    expect(isPrivateIp("::ffff:a00:1")).toBe(true);
  });

  it("still allows a public mapped address", () => {
    expect(isPrivateIp("::ffff:808:808")).toBe(false);
  });
});

describe("toPublicGateway", () => {
  it("never returns stored credentials", () => {
    const row = {
      id: "g1", provider: "STRIPE", status: "ACTIVE", label: "Stripe", priority: 0,
      feeRate: 0.0175, fixedFee: 0.3, surchargeEnabled: false,
      createdAt: new Date(), updatedAt: new Date(),
      credentials: { secretKey: "placeholder-value" },
    } as unknown as Parameters<typeof toPublicGateway>[0];
    const out = toPublicGateway(row);
    expect(JSON.stringify(out)).not.toContain("placeholder-value");
    expect(out).not.toHaveProperty("credentials");
    expect(out.hasCredentials).toBe(true);
  });

  it("reports when nothing is stored", () => {
    const row = { id: "g2", credentials: {} } as unknown as Parameters<typeof toPublicGateway>[0];
    expect(toPublicGateway(row).hasCredentials).toBe(false);
  });
});

describe("requireServerSecret", () => {
  it("uses the first secret that is set", () => {
    expect(requireServerSecret([undefined, " s3 "], "dev", "Test")).toBe("s3");
  });

  it("refuses the fixed fallback in production", () => {
    vi.stubEnv("NODE_ENV", "production");
    try {
      expect(() => requireServerSecret([undefined, ""], "dev", "Test")).toThrow(/NEXTAUTH_SECRET/);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("keeps the fallback outside production", () => {
    expect(requireServerSecret([undefined], "dev", "Test")).toBe("dev");
  });
});

describe("ratingTokenStatus", () => {
  it("accepts the real token and nothing else", () => {
    const token = buildRatingToken("job-1", "client-1");
    const context = { jobDate: new Date() };
    expect(ratingTokenStatus("job-1", "client-1", token, context)).toBe("valid");
    expect(ratingTokenStatus("job-1", "client-2", token, context)).toBe("invalid");
    expect(ratingTokenStatus("job-1", "client-1", "short", context)).toBe("invalid");
  });
});
