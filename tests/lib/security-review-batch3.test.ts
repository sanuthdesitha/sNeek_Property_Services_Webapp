// @vitest-environment node
/**
 * Security review batch 3 (2026-12-14), pure rules:
 *  - rating links expire 30 days after issue (older links 33 days after the clean);
 *  - Stripe signatures outside five minutes are refused; a rolled secret still works;
 *  - a hiring résumé must be one of our own public uploads;
 *  - feedback links are long and the earlier forms still match;
 *  - the lost-and-found acknowledgement goes only to contacts the item already holds.
 */
import crypto from "crypto";
import { describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
  process.env.RATING_TOKEN_SECRET = "rating-test-secret";
});
vi.mock("@/lib/s3", () => ({ publicUrl: (key: string) => `https://files.example.test/${key}` }));

import { buildRatingToken, ratingTokenStatus } from "@/lib/client/ratings";
import { verifyStripeSignature } from "@/lib/webhooks/stripe-signature";
import { answersWithCheckedResume, checkedResume } from "@/lib/workforce/hiring-resume";
import { isFeedbackTokenShape, newFeedbackToken } from "@/lib/public-site/feedback-token";
import { isKnownGuestEmail, isKnownGuestPhone, knownGuestContacts } from "@/lib/lost-found/known-guest-contacts";

const DAY = 86_400_000;


describe("rating links", () => {
  const issued = new Date("2026-12-01T00:00:00Z");
  const token = buildRatingToken("job-1", "client-1", issued);

  it("are good for 30 days from issue, then expired", () => {
    expect(token.startsWith("r2.")).toBe(true);
    expect(ratingTokenStatus("job-1", "client-1", token, { jobDate: null, now: new Date(issued.getTime() + 29 * DAY) })).toBe("valid");
    expect(ratingTokenStatus("job-1", "client-1", token, { jobDate: null, now: new Date(issued.getTime() + 31 * DAY) })).toBe("expired");
  });

  it("refuse another job, a changed date, a changed signature and a date in the future", () => {
    const now = new Date(issued.getTime() + DAY);
    expect(ratingTokenStatus("job-2", "client-1", token, { jobDate: null, now })).toBe("invalid");
    const [, , sig] = token.split(".");
    const laterIssue = (Math.floor(issued.getTime() / 1000) + 3600).toString(36);
    expect(ratingTokenStatus("job-1", "client-1", `r2.${laterIssue}.${sig}`, { jobDate: null, now })).toBe("invalid");
    const flipped = `${token.slice(0, -1)}${token.endsWith("0") ? "1" : "0"}`;
    expect(ratingTokenStatus("job-1", "client-1", flipped, { jobDate: null, now })).toBe("invalid");
    const future = buildRatingToken("job-1", "client-1", new Date(now.getTime() + DAY));
    expect(ratingTokenStatus("job-1", "client-1", future, { jobDate: null, now })).toBe("invalid");
  });

  it("older links without a date run until 33 days after the clean", () => {
    const legacy = crypto.createHmac("sha256", "rating-test-secret").update("job-1:client-1").digest("hex");
    const jobDate = new Date("2026-11-01T00:00:00Z");
    expect(ratingTokenStatus("job-1", "client-1", legacy, { jobDate, now: new Date(jobDate.getTime() + 32 * DAY) })).toBe("valid");
    expect(ratingTokenStatus("job-1", "client-1", legacy, { jobDate, now: new Date(jobDate.getTime() + 34 * DAY) })).toBe("expired");
    expect(ratingTokenStatus("job-1", "client-2", legacy, { jobDate, now: jobDate })).toBe("invalid");
  });
});

describe("Stripe signatures", () => {
  const secret = "whsec_test";
  const body = JSON.stringify({ id: "evt_1", type: "checkout.session.completed" });
  const sign = (t: number, key = secret) => crypto.createHmac("sha256", key).update(`${t}.${body}`).digest("hex");
  const now = Date.parse("2026-12-14T00:00:00Z");
  const t = Math.floor(now / 1000);

  it("accepts a fresh signature and one of two during a secret roll", () => {
    expect(verifyStripeSignature(`t=${t},v1=${sign(t)}`, body, secret, now)).toBe(true);
    expect(verifyStripeSignature(`t=${t},v1=${sign(t, "old")},v1=${sign(t)}`, body, secret, now)).toBe(true);
  });

  it("refuses a replay older than five minutes, a changed body and a missing part", () => {
    expect(verifyStripeSignature(`t=${t - 301},v1=${sign(t - 301)}`, body, secret, now)).toBe(false);
    expect(verifyStripeSignature(`t=${t},v1=${sign(t)}`, `${body} `, secret, now)).toBe(false);
    expect(verifyStripeSignature(`v1=${sign(t)}`, body, secret, now)).toBe(false);
    expect(verifyStripeSignature(`t=${t}`, body, secret, now)).toBe(false);
  });
});

describe("hiring résumé", () => {
  const key = "public/hiring/0b8f6c1e-1f2a-4c3d-9e8f-123456789abc.pdf";

  it("keeps only our own upload key and rebuilds its address", () => {
    expect(checkedResume(key)).toEqual({ resumeKey: key, resumeUrl: `https://files.example.test/${key}` });
    expect(checkedResume("https://evil.example/cv.pdf")).toEqual({ resumeKey: null, resumeUrl: null });
    expect(checkedResume("public/hiring/../secret.pdf")).toEqual({ resumeKey: null, resumeUrl: null });
    expect(checkedResume("public/hiring/0b8f6c1e-1f2a-4c3d-9e8f-123456789abc.html")).toEqual({ resumeKey: null, resumeUrl: null });
  });

  it("replaces the address the browser put in the answers", () => {
    const resume = checkedResume(key);
    const answers = answersWithCheckedResume({ resumeUrl: "https://evil.example/cv.pdf", cv: "https://evil.example/cv.pdf", years: "3" }, "https://evil.example/cv.pdf", resume);
    expect(answers).toEqual({ resumeUrl: resume.resumeUrl, cv: resume.resumeUrl, years: "3" });
    expect(answersWithCheckedResume({ resumeUrl: "https://evil.example/x" }, null, checkedResume(null))).toEqual({ resumeUrl: "" });
  });
});

describe("feedback links", () => {
  it("are long and random, and earlier link forms still pass the shape check", () => {
    const token = newFeedbackToken();
    expect(token).toMatch(/^fb_[A-Za-z0-9_-]{43}$/);
    expect(newFeedbackToken()).not.toBe(token);
    expect(isFeedbackTokenShape("cjld2cjxh0000qzrmn831i7rn")).toBe(true);
    expect(isFeedbackTokenShape(`tk_${"a".repeat(24)}`)).toBe(true);
    expect(isFeedbackTokenShape("short")).toBe(false);
    expect(isFeedbackTokenShape("bad token with spaces 12345")).toBe(false);
  });
});

describe("lost and found known contacts", () => {
  const known = knownGuestContacts({ guestEmail: "Gina@Example.test", guestContact: "Call 0411 222 333 or g2@example.test", reservationEmail: null, reservationPhone: "+61 400 111 222" });

  it("match the item's email, the office note and the booking, in any common form", () => {
    expect(isKnownGuestEmail(known, "gina@example.test")).toBe(true);
    expect(isKnownGuestEmail(known, "g2@example.test")).toBe(true);
    expect(isKnownGuestPhone(known, "+61411222333")).toBe(true);
    expect(isKnownGuestPhone(known, "0400 111 222")).toBe(true);
  });

  it("refuse anything typed that the item does not hold", () => {
    expect(isKnownGuestEmail(known, "victim@example.test")).toBe(false);
    expect(isKnownGuestPhone(known, "0400 999 888")).toBe(false);
    expect(isKnownGuestEmail(knownGuestContacts({ guestEmail: null, guestContact: null }), "gina@example.test")).toBe(false);
  });
});
