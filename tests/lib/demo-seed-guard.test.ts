import { describe, expect, it } from "vitest";
import { decideDemoSeed } from "@/prisma/seed-guard";

describe("demo seed guard (security review 2026-12-14)", () => {
  it("refuses in production", () => {
    expect(decideDemoSeed({ NODE_ENV: "production", DATABASE_URL: "postgresql://u:p@localhost:5432/db" }).allowed).toBe(false);
  });
  it("refuses a database that is not on this machine", () => {
    expect(decideDemoSeed({ NODE_ENV: "development", DATABASE_URL: "postgresql://u:p@db.example.com:5432/db" }).allowed).toBe(false);
    expect(decideDemoSeed({ NODE_ENV: "development" }).allowed).toBe(false);
  });
  it("allows a local development database, or an explicit override", () => {
    expect(decideDemoSeed({ NODE_ENV: "development", DATABASE_URL: "postgresql://u:p@127.0.0.1:55439/db" }).allowed).toBe(true);
    expect(decideDemoSeed({ NODE_ENV: "production", DATABASE_URL: "postgresql://u:p@db.example.com/db", SEED_DEMO_I_UNDERSTAND: "1" }).allowed).toBe(true);
  });
});
