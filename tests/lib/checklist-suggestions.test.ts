import { describe, expect, it } from "vitest";
import {
  findRepeatedNa,
  findRepeatedQaFailures,
  naKeyPrefix,
  naWhy,
  qaKeyPrefix,
  qaTaskProposal,
  NA_MIN,
  NA_WINDOW,
  QA_MIN,
  type QaIssueFacts,
  type SubmissionFacts,
} from "@/lib/checklists/suggestions";

// Checklist learning suggestions (step 5): the rules only. Repeated N/A
// proposes "Not done here"; repeated QA failures propose a property task.

const day = (n: number) => new Date(Date.UTC(2026, 11, n, 2));
const candidates = [
  { id: "dishwasher", label: "Dishwasher emptied", section: "Kitchen" },
  { id: "balcony", label: "Balcony swept", section: "Balcony" },
];

function sub(n: number, data: Record<string, unknown>): SubmissionFacts {
  return { id: `s${n}`, jobRef: `JOB-${n}`, createdAt: day(n), data };
}

describe("findRepeatedNa", () => {
  it("proposes an item answered N/A in 3 of the last 5 cleans", () => {
    const subs = [sub(1, { dishwasher: "na" }), sub(2, { dishwasher: true }), sub(3, { dishwasher: "na" }), sub(4, { dishwasher: "na", balcony: "na" }), sub(5, { dishwasher: false })];
    const found = findRepeatedNa(subs, candidates, () => null);
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ fieldId: "dishwasher", naCount: 3, considered: 5, jobRefs: ["JOB-4", "JOB-3", "JOB-1"], newestSubmissionId: "s4" });
  });

  it("looks only at the last five cleans", () => {
    const subs = [sub(1, { dishwasher: "na" }), sub(2, { dishwasher: "na" }), sub(3, { dishwasher: "na" }), ...[4, 5, 6, 7, 8].map((n) => sub(n, { dishwasher: true }))];
    expect(findRepeatedNa(subs, candidates, () => null)).toEqual([]);
    expect(NA_WINDOW).toBe(5);
    expect(NA_MIN).toBe(3);
  });

  it("needs enough cleans, and treats No, missing and other text as not N/A", () => {
    expect(findRepeatedNa([sub(1, { dishwasher: "na" }), sub(2, { dishwasher: "na" })], candidates, () => null)).toEqual([]);
    const subs = [sub(1, { dishwasher: "NA" }), sub(2, { dishwasher: false }), sub(3, {}), sub(4, null as never), sub(5, { dishwasher: "na" })];
    expect(findRepeatedNa(subs, candidates, () => null)).toEqual([]);
  });

  it("after a decision, counts only cleans after it", () => {
    const subs = [1, 2, 3, 4, 5].map((n) => sub(n, { dishwasher: "na" }));
    expect(findRepeatedNa(subs, candidates, () => day(3))).toEqual([]);
    const more = [...subs, sub(6, { dishwasher: "na" })];
    expect(findRepeatedNa(more, candidates, () => day(3))[0]).toMatchObject({ naCount: 3, newestSubmissionId: "s6" });
  });

  it("explains itself", () => {
    const [finding] = findRepeatedNa([1, 2, 3].map((n) => sub(n, { balcony: "na" })), candidates, () => null);
    expect(naWhy(finding, "Airbnb turnover")).toBe("Answered N/A in 3 of the last 3 Airbnb turnover cleans here (JOB-3, JOB-2, JOB-1).");
  });
});

describe("findRepeatedQaFailures", () => {
  const now = day(30);
  const issue = (id: string, category: string, created: Date, description = "Toilet base dusty"): QaIssueFacts => ({ id, category, description, createdAt: created, jobRef: `JOB-${id}` });

  it("proposes a task for a category failed 3 times in 90 days", () => {
    const found = findRepeatedQaFailures(
      [issue("a", "bathroom_detail", day(10)), issue("b", "bathroom_detail", day(20), "Mirror streaks"), issue("c", "bathroom_detail", day(25)), issue("d", "dusting", day(25))],
      now,
      (key) => (key === "bathroom_detail" ? "Bathroom detail" : key),
      () => null,
    );
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ category: "bathroom_detail", count: 3, examples: ["Toilet base dusty", "Mirror streaks"], newestIssueId: "c" });
    expect(qaTaskProposal(found[0])).toEqual({ label: "Extra check: Bathroom detail", instructions: "Check this area again before you finish and take a photo. QA found: Toilet base dusty; Mirror streaks." });
    expect(QA_MIN).toBe(3);
  });

  it("ignores failures older than the window or before the last decision", () => {
    const old = new Date(now.getTime() - 91 * 24 * 60 * 60 * 1000);
    const rows = [issue("a", "rubbish", old), issue("b", "rubbish", day(20)), issue("c", "rubbish", day(25))];
    expect(findRepeatedQaFailures(rows, now, (key) => key, () => null)).toEqual([]);
    const recent = [issue("a", "rubbish", day(5)), issue("b", "rubbish", day(20)), issue("c", "rubbish", day(25))];
    expect(findRepeatedQaFailures(recent, now, (key) => key, () => day(10))).toEqual([]);
  });
});

it("keys one prefix per item or category and job type", () => {
  expect(naKeyPrefix("DEEP_CLEAN", "k.sink")).toBe("na:DEEP_CLEAN:k.sink:");
  expect(qaKeyPrefix("DEEP_CLEAN", "rubbish")).toBe("qa:DEEP_CLEAN:rubbish:");
});
