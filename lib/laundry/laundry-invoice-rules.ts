/**
 * Laundry invoices sent to the office (2026-12-21). PLAIN module: no Prisma
 * client, no database, so the page, the routes and the tests share one copy of
 * every rule.
 *
 * The laundry team does not type amounts or bag counts. An invoice is made
 * from our own records: every run it returned (DROPPED) in the period, at the
 * price recorded when it was dropped off. A run with no recorded price is
 * listed as "no price recorded" and left out; it is never billed as $0.
 */

export const LAUNDRY_INVOICE_MAX_DAYS = 92;

export type LaundryInvoiceStage = "SUBMITTED" | "APPROVED" | "RETURNED" | "PAID";

export const LAUNDRY_INVOICE_STAGE_LABEL: Record<LaundryInvoiceStage, string> = {
  SUBMITTED: "Sent, to check",
  APPROVED: "Approved, not paid",
  RETURNED: "Sent back",
  PAID: "Paid",
};

/** One confirmation note as stored on a laundry run (JSON text or nothing). */
export type LaundryConfirmationNote = { notes: string | null };

/** What our records say about one returned run. */
export type LaundryRunFacts = {
  /** Bags counted at pickup (or at drop-off when there was no pickup record). Null when not counted. */
  bagCount: number | null;
  /** Price recorded at drop-off. Null when none was recorded: never zero. */
  price: number | null;
};

function parseNote(notes: string | null | undefined): Record<string, unknown> | null {
  if (!notes) return null;
  try {
    const value = JSON.parse(notes);
    return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function finiteNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/**
 * The bag count and price of one run, read the same way as the laundry PDF
 * (lib/laundry/invoice.ts): price from the latest DROPPED note, else the run's
 * stored drop-off cost; bags from the PICKED_UP note, else the DROPPED note.
 */
export function readLaundryRunFacts(
  confirmations: LaundryConfirmationNote[],
  dropoffCostAud: number | null | undefined,
): LaundryRunFacts {
  const metas = confirmations.map((item) => parseNote(item.notes));
  const picked = metas.find((meta) => meta?.event === "PICKED_UP") ?? null;
  const dropped = [...metas].reverse().find((meta) => meta?.event === "DROPPED") ?? null;
  const pickedBags = finiteNumber(picked?.bagCount);
  const droppedBags = finiteNumber(dropped?.bagCount);
  const bagCount = pickedBags !== null ? Math.round(pickedBags) : droppedBags !== null ? Math.round(droppedBags) : null;
  const price = finiteNumber(dropped?.totalPrice) ?? finiteNumber(dropoffCostAud);
  return { bagCount, price: price === null || price < 0 ? null : price };
}

export function toCents(value: number): number {
  return Math.round(value * 100);
}

export function fromCents(cents: number): number {
  return cents / 100;
}

const DAY_KEY = /^\d{4}-\d{2}-\d{2}$/;

function dayNumber(key: string): number {
  return Math.round(Date.parse(`${key}T00:00:00Z`) / 86_400_000);
}

export function isDayKey(value: unknown): value is string {
  return typeof value === "string" && DAY_KEY.test(value) && Number.isFinite(Date.parse(`${value}T00:00:00Z`));
}

export type PeriodCheck = { ok: true } | { ok: false; reason: string };

/** A period the laundry team may bill: real days, in order, not in the future, at most 92 days. */
export function checkLaundryInvoicePeriod(startDay: string, endDay: string, todayKey: string): PeriodCheck {
  if (!isDayKey(startDay) || !isDayKey(endDay)) return { ok: false, reason: "Choose a start and an end day." };
  if (startDay > endDay) return { ok: false, reason: "The start day must be on or before the end day." };
  if (endDay > todayKey) return { ok: false, reason: "The period cannot end after today." };
  if (dayNumber(endDay) - dayNumber(startDay) + 1 > LAUNDRY_INVOICE_MAX_DAYS) {
    return { ok: false, reason: `One invoice covers at most ${LAUNDRY_INVOICE_MAX_DAYS} days.` };
  }
  return { ok: true };
}

/**
 * The period a new invoice starts with: the day after the sender's last
 * invoice still on record (sent back ones excluded), else the first of this
 * month, through today. A start after today (an invoice already ran to
 * today) starts and ends today.
 */
export function defaultLaundryInvoicePeriod(lastEndDay: string | null, todayKey: string): { startDay: string; endDay: string } {
  const monthStart = `${todayKey.slice(0, 7)}-01`;
  if (!lastEndDay || !isDayKey(lastEndDay)) return { startDay: monthStart, endDay: todayKey };
  const next = new Date(Date.parse(`${lastEndDay}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
  if (next > todayKey) return { startDay: todayKey, endDay: todayKey };
  const earliest = new Date(Date.parse(`${todayKey}T00:00:00Z`) - (LAUNDRY_INVOICE_MAX_DAYS - 1) * 86_400_000)
    .toISOString()
    .slice(0, 10);
  return { startDay: next < earliest ? earliest : next, endDay: todayKey };
}

/** A returned run as the invoice sees it. */
export type LaundryInvoiceRun = {
  taskId: string;
  propertyId: string;
  propertyName: string;
  droppedAt: string;
  bagCount: number | null;
  price: number | null;
};

export type LaundryInvoicePropertyGroup = {
  propertyId: string;
  propertyName: string;
  runs: number;
  bags: number;
  runsWithoutBagCount: number;
  amount: number;
};

export type LaundryInvoiceSummary = {
  billable: LaundryInvoiceRun[];
  /** Returned runs with no recorded price: listed, never billed. */
  unpriced: LaundryInvoiceRun[];
  groups: LaundryInvoicePropertyGroup[];
  total: number;
  bags: number;
  runsWithoutBagCount: number;
};

/** Groups billable runs by property and totals them in cents. */
export function summarizeLaundryInvoiceRuns(runs: LaundryInvoiceRun[]): LaundryInvoiceSummary {
  const billable = runs.filter((run) => run.price !== null);
  const unpriced = runs.filter((run) => run.price === null);
  const byProperty = new Map<string, LaundryInvoicePropertyGroup & { cents: number }>();
  let totalCents = 0;
  let bags = 0;
  let runsWithoutBagCount = 0;
  for (const run of billable) {
    const cents = toCents(run.price as number);
    totalCents += cents;
    const group = byProperty.get(run.propertyId) ?? {
      propertyId: run.propertyId,
      propertyName: run.propertyName,
      runs: 0,
      bags: 0,
      runsWithoutBagCount: 0,
      amount: 0,
      cents: 0,
    };
    group.runs += 1;
    group.cents += cents;
    if (run.bagCount === null) {
      group.runsWithoutBagCount += 1;
      runsWithoutBagCount += 1;
    } else {
      group.bags += run.bagCount;
      bags += run.bagCount;
    }
    byProperty.set(run.propertyId, group);
  }
  const groups = Array.from(byProperty.values())
    .map(({ cents, ...group }) => ({ ...group, amount: fromCents(cents) }))
    .sort((a, b) => a.propertyName.localeCompare(b.propertyName));
  return { billable, unpriced, groups, total: fromCents(totalCents), bags, runsWithoutBagCount };
}

/** "LN-0001" from a sequence number. */
export function formatLaundryInvoiceNumber(sequence: number): string {
  return `LN-${String(Math.max(1, Math.floor(sequence))).padStart(4, "0")}`;
}

/** The sequence after the highest stored "LN-" number (1 when there is none). */
export function nextLaundryInvoiceSequence(lastNumber: string | null): number {
  const match = lastNumber ? /^LN-(\d+)$/.exec(lastNumber) : null;
  return match ? Number(match[1]) + 1 : 1;
}

/** True when the sender's checked list and total still match what the server finds now. */
export function laundryInvoiceStillMatches(
  checked: { taskIds: string[]; expectedTotal: number },
  current: LaundryInvoiceSummary,
): boolean {
  const now = current.billable.map((run) => run.taskId).sort();
  const sent = Array.from(new Set(checked.taskIds)).sort();
  if (now.length !== sent.length || now.some((id, index) => id !== sent[index])) return false;
  return toCents(checked.expectedTotal) === toCents(current.total);
}

/** One stored line beside the run as our records show it today. */
export type LaundryLineCheckInput = {
  line: { bagCount: number | null; amount: number };
  current: {
    exists: boolean;
    status: string | null;
    voided: boolean;
    bagCount: number | null;
    price: number | null;
  };
};

export type LaundryLineDifference =
  | "RUN_REMOVED"
  | "RUN_VOIDED"
  | "NOT_RETURNED"
  | "BAGS_CHANGED"
  | "PRICE_CHANGED"
  | "PRICE_MISSING";

export const LAUNDRY_LINE_DIFFERENCE_LABEL: Record<LaundryLineDifference, string> = {
  RUN_REMOVED: "This run no longer exists",
  RUN_VOIDED: "The office voided this run",
  NOT_RETURNED: "This run is no longer marked returned",
  BAGS_CHANGED: "The bag count changed since it was sent",
  PRICE_CHANGED: "The price changed since it was sent",
  PRICE_MISSING: "The run no longer has a recorded price",
};

/** What changed on a run since the invoice was sent. Empty means it still matches. */
export function laundryLineDifferences({ line, current }: LaundryLineCheckInput): LaundryLineDifference[] {
  if (!current.exists) return ["RUN_REMOVED"];
  const found: LaundryLineDifference[] = [];
  if (current.voided) found.push("RUN_VOIDED");
  if (current.status !== "DROPPED") found.push("NOT_RETURNED");
  if (current.bagCount !== line.bagCount) found.push("BAGS_CHANGED");
  if (current.price === null) found.push("PRICE_MISSING");
  else if (toCents(current.price) !== toCents(line.amount)) found.push("PRICE_CHANGED");
  return found;
}

export type LaundryInvoiceAction = "approve" | "return" | "pay";

/** Which stage an action may start from. */
export const LAUNDRY_ACTION_FROM: Record<LaundryInvoiceAction, LaundryInvoiceStage> = {
  approve: "SUBMITTED",
  return: "SUBMITTED",
  pay: "APPROVED",
};

/** Approving and recording a payment are for administrators; operations managers with finance may send one back. */
export function laundryActionNeedsAdmin(action: LaundryInvoiceAction): boolean {
  return action !== "return";
}
