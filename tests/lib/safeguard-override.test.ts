// @vitest-environment node
/**
 * Manual-send overrides of the sending safeguards (2026-12-19): which
 * safeguards a person may override, that an override passes only the named
 * ones (the rest still apply in order), who may give one, and what a refused
 * send tells the screen.
 */
import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { decideOutbound, type GuardFacts } from "@/lib/notifications/safeguards/decide";
import { DEFAULT_SAFEGUARD_LIMITS, type SuppressionReason } from "@/lib/notifications/safeguards/config";
import {
  NOT_YOURS_HINT,
  isOverridableReason,
  overrideReasonsFrom,
  overrideRequestFor,
  readSafeguardBlock,
  safeguardBlockFor,
} from "@/lib/notifications/safeguards/override-shared";
import { canOverrideSafeguards, readSafeguardOverride, safeguardRefusalBody } from "@/lib/notifications/safeguards/override";

const limits = DEFAULT_SAFEGUARD_LIMITS;

function facts(patch: Partial<GuardFacts> = {}): GuardFacts {
  return {
    transport: "EMAIL", messageClass: "NORMAL", quietPolicy: "HOLD", recipientInactive: false, recipientIsStaff: true,
    emergencyStop: false, pause: null, duplicateRecently: false, sameSubjectRecently: false, sentLastHour: 0, sentLastDay: 0,
    alertEmailsLastHour: 0, inQuietHours: false, releasedFromHold: false, holdable: true, ...patch,
  };
}

const overrides = (...reasons: SuppressionReason[]) => new Set<SuppressionReason>(reasons);

describe("decideOutbound with a manual override", () => {
  it("sends past quiet hours, dropped or held, and says what was overridden", () => {
    expect(decideOutbound(facts({ inQuietHours: true, holdable: false, overrides: overrides("QUIET_HOURS") }), limits))
      .toEqual({ decision: "ALLOWED", overridden: ["QUIET_HOURS"] });
    expect(decideOutbound(facts({ inQuietHours: true, overrides: overrides("QUIET_HOURS_HELD") }), limits))
      .toEqual({ decision: "ALLOWED", overridden: ["QUIET_HOURS_HELD"] });
  });

  it("passes only the named safeguard: the next one still stops it", () => {
    expect(decideOutbound(facts({ duplicateRecently: true, inQuietHours: true, holdable: false, overrides: overrides("DUPLICATE") }), limits))
      .toEqual({ decision: "SUPPRESSED", reason: "QUIET_HOURS" });
    expect(decideOutbound(facts({ sentLastHour: limits.EMAIL.perHour, sentLastDay: limits.EMAIL.perDay, overrides: overrides("CAPPED_HOURLY") }), limits))
      .toEqual({ decision: "SUPPRESSED", reason: "CAPPED_DAILY" });
    expect(decideOutbound(facts({ duplicateRecently: true, inQuietHours: true, holdable: false, overrides: overrides("DUPLICATE", "QUIET_HOURS") }), limits))
      .toEqual({ decision: "ALLOWED", overridden: ["DUPLICATE", "QUIET_HOURS"] });
  });

  it("can pass pauses, same-subject and the caps", () => {
    expect(decideOutbound(facts({ pause: "RECIPIENT", overrides: overrides("PAUSED_RECIPIENT") }), limits)).toMatchObject({ decision: "ALLOWED" });
    expect(decideOutbound(facts({ sameSubjectRecently: true, overrides: overrides("SAME_SUBJECT") }), limits)).toMatchObject({ decision: "ALLOWED" });
    expect(decideOutbound(facts({ sentLastDay: limits.EMAIL.perDay, overrides: overrides("CAPPED_DAILY") }), limits)).toMatchObject({ decision: "ALLOWED" });
  });

  it("never passes the emergency stop, a disabled account or the alert limit", () => {
    const all = overrides("EMERGENCY_STOP", "INACTIVE_ACCOUNT", "ALERT_LIMIT", "QUIET_HOURS");
    expect(decideOutbound(facts({ emergencyStop: true, overrides: all }), limits)).toEqual({ decision: "SUPPRESSED", reason: "EMERGENCY_STOP" });
    expect(decideOutbound(facts({ recipientInactive: true, overrides: all }), limits)).toEqual({ decision: "SUPPRESSED", reason: "INACTIVE_ACCOUNT" });
    expect(decideOutbound(facts({ messageClass: "ALERT", alertEmailsLastHour: 999, overrides: all }), limits)).toEqual({ decision: "SUPPRESSED", reason: "ALERT_LIMIT" });
  });

  it("an override nobody needed is not reported", () => {
    expect(decideOutbound(facts({ overrides: overrides("QUIET_HOURS") }), limits)).toEqual({ decision: "ALLOWED" });
  });
});

describe("who may override, and what the screen is told", () => {
  const admin = { user: { id: "u-admin", role: "ADMIN" } };
  const ops = { user: { id: "u-ops", role: "OPS_MANAGER" } };

  it("lists the overridable safeguards and keeps the rest out", () => {
    for (const reason of ["QUIET_HOURS", "QUIET_HOURS_HELD", "DUPLICATE", "SAME_SUBJECT", "CAPPED_HOURLY", "CAPPED_DAILY", "PAUSED_TYPE", "PAUSED_RECIPIENT", "PAUSED_SUBJECT"]) {
      expect(isOverridableReason(reason)).toBe(true);
    }
    for (const reason of ["EMERGENCY_STOP", "INACTIVE_ACCOUNT", "ALERT_LIMIT", "TOO_MANY_RECIPIENTS", "HELD_EXPIRED", "SAFEGUARD_UNAVAILABLE", "nonsense"]) {
      expect(isOverridableReason(reason)).toBe(false);
    }
  });

  it("reads only overridable reasons from a request body", () => {
    expect(overrideReasonsFrom({ safeguardOverride: { reasons: ["QUIET_HOURS", "EMERGENCY_STOP", "QUIET_HOURS", 7] } })).toEqual(["QUIET_HOURS"]);
    expect(overrideReasonsFrom({ safeguardOverride: "QUIET_HOURS" })).toEqual([]);
    expect(overrideReasonsFrom(null)).toEqual([]);
  });

  it("gives an override only to an ADMIN or OPS_MANAGER acting as themselves", () => {
    const body = { safeguardOverride: { reasons: ["QUIET_HOURS"] } };
    expect(readSafeguardOverride(body, admin)).toEqual({ actorUserId: "u-admin", reasons: ["QUIET_HOURS"] });
    expect(readSafeguardOverride(body, ops)).toEqual({ actorUserId: "u-ops", reasons: ["QUIET_HOURS"] });
    expect(readSafeguardOverride(body, { user: { id: "u-c", role: "CLEANER" } })).toBeNull();
    expect(readSafeguardOverride(body, { ...admin, impersonation: { actorId: "u-real" } })).toBeNull();
    expect(readSafeguardOverride({}, admin)).toBeNull();
    expect(canOverrideSafeguards({ user: { id: "", role: "ADMIN" } })).toBe(false);
  });

  it("tells the screen the reason, whether it can be overridden here, and what else to do", () => {
    expect(safeguardRefusalBody("QUIET_HOURS", true)).toEqual({
      error: "Not sent (sending safeguard): quiet hours (dropped; the inbox copy remains).",
      safeguard: { code: "SAFEGUARD_BLOCKED", reason: "QUIET_HOURS", label: "quiet hours (dropped; the inbox copy remains)", overridable: true, hint: null },
    });
    expect(safeguardRefusalBody("QUIET_HOURS", false).safeguard).toMatchObject({ overridable: false, hint: NOT_YOURS_HINT });
    expect(safeguardRefusalBody("EMERGENCY_STOP", true).safeguard).toMatchObject({ overridable: false, hint: expect.stringContaining("Sending safeguards") });
  });

  it("the screen never trusts more than the reason allows", () => {
    expect(readSafeguardBlock({ safeguard: { code: "SAFEGUARD_BLOCKED", reason: "EMERGENCY_STOP", overridable: true } })).toMatchObject({ overridable: false });
    expect(readSafeguardBlock({ safeguard: { code: "SAFEGUARD_BLOCKED", reason: "QUIET_HOURS", overridable: false } })).toMatchObject({ overridable: false, hint: NOT_YOURS_HINT });
    expect(readSafeguardBlock({ safeguard: { code: "SAFEGUARD_BLOCKED", reason: "QUIET_HOURS", overridable: true } })).toMatchObject({ overridable: true });
    expect(readSafeguardBlock({ safeguard: { code: "OTHER", reason: "QUIET_HOURS" } })).toBeNull();
    expect(readSafeguardBlock({ error: "x" })).toBeNull();
    expect(overrideRequestFor(safeguardBlockFor("DUPLICATE"))).toEqual({ reasons: ["DUPLICATE"] });
    expect(overrideRequestFor(safeguardBlockFor("EMERGENCY_STOP"))).toBeNull();
  });
});
