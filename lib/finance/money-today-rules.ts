/**
 * The "Today" tab of Invoices and payments (2026-12-20): what needs the
 * office, as rows that open the list already filtered. Pure: every figure
 * arrives already read and summed on the server (lib/finance/money-today.ts).
 * A part that could not be read never becomes a row or a zero; the page says
 * it could not be read.
 */

export type MoneyPart<T> = { state: "ok"; value: T } | { state: "failed" } | { state: "hidden" };

export type CountAndAmount = { count: number; amount: number };

export type ClientMoneyToday = {
  /** SENT and PART_PAID invoices with something owing (fully credited ones are not chased). */
  owed: CountAndAmount;
  /** The owed invoices past their own due day. */
  overdue: CountAndAmount;
  /** Owed less overdue, from the same two reads. */
  notDue: CountAndAmount;
  /** DRAFT documents (draft credit notes included, as on the Client invoices tab). */
  drafts: CountAndAmount;
  readyToBill: { jobs: number; clients: number; amount: number; unratedJobs: number };
  paidThisMonth: CountAndAmount & { monthStart: string };
};

export type CleanerMoneyToday = {
  /** SUBMITTED invoices; `unfinishedJobs` is null when the jobs could not be read. */
  toCheck: CountAndAmount & { unfinishedJobs: number | null };
  /** Approved (or in Xero) and not recorded as paid. */
  toPay: CountAndAmount;
  /** The payee says they were paid; the office has not confirmed it. */
  paidClaims: CountAndAmount;
};

export type PayChangesToday = {
  /** Pending extra-pay requests (the Approvals "Pay" queue's own rule) and what they ask for. */
  payRequests: CountAndAmount;
  /** Pending time corrections; they change minutes, so they carry no dollar figure. */
  timeRequests: number;
};

export type MoneyTodayRowKey =
  | "overdue"
  | "cleaner-to-check"
  | "paid-claims"
  | "drafts"
  | "ready-to-bill"
  | "pay-changes";

export type MoneyTodayRow = {
  key: MoneyTodayRowKey;
  count: number;
  title: string;
  detail: string;
  /** Null when the row has no single dollar figure. */
  amount: number | null;
  action: string;
  href: string;
};

export const MONEY_BASE = "/v2/admin/finance";

function many(count: number, one: string, other: string): string {
  return count === 1 ? one : other;
}

/** Owed less overdue. Never below zero: the two reads can be a moment apart. */
export function notDueFrom(owed: CountAndAmount, overdue: CountAndAmount): CountAndAmount {
  return {
    count: Math.max(0, owed.count - overdue.count),
    amount: Number(Math.max(0, owed.amount - overdue.amount).toFixed(2)),
  };
}

function clientRows(clients: ClientMoneyToday): MoneyTodayRow[] {
  const rows: MoneyTodayRow[] = [];
  if (clients.overdue.count > 0) {
    rows.push({
      key: "overdue",
      count: clients.overdue.count,
      title: many(clients.overdue.count, "Client invoice overdue", "Client invoices overdue"),
      detail: "Past the due day and still owing. Reminders are sent from the list.",
      amount: clients.overdue.amount,
      action: "See overdue",
      href: `${MONEY_BASE}?tab=invoices&status=overdue`,
    });
  }
  if (clients.drafts.count > 0) {
    rows.push({
      key: "drafts",
      count: clients.drafts.count,
      title: many(clients.drafts.count, "Client draft not sent", "Client drafts not sent"),
      detail: "Review each draft, then approve and send it.",
      amount: clients.drafts.amount,
      action: "Review and send",
      href: `${MONEY_BASE}?tab=invoices&status=DRAFT`,
    });
  }
  if (clients.readyToBill.jobs > 0) {
    const unrated = clients.readyToBill.unratedJobs;
    const unratedNote = unrated > 0 ? ` ${unrated} ${many(unrated, "job has", "jobs have")} no rate and ${many(unrated, "is", "are")} not in the amount.` : "";
    rows.push({
      key: "ready-to-bill",
      count: clients.readyToBill.jobs,
      title: many(clients.readyToBill.jobs, "Finished job not billed", "Finished jobs not billed"),
      detail: `${clients.readyToBill.clients} ${many(clients.readyToBill.clients, "client", "clients")}.${unratedNote}`,
      amount: clients.readyToBill.amount,
      action: "Make invoices",
      href: `${MONEY_BASE}/invoices/new`,
    });
  }
  return rows;
}

function cleanerRows(cleaners: CleanerMoneyToday): MoneyTodayRow[] {
  const rows: MoneyTodayRow[] = [];
  if (cleaners.toCheck.count > 0) {
    const unfinished = cleaners.toCheck.unfinishedJobs;
    const onThem = many(cleaners.toCheck.count, "on it", "on them");
    const detail =
      unfinished === null
        ? `Unfinished jobs ${onThem} could not be checked. Open ${many(cleaners.toCheck.count, "the invoice", "each invoice")} to see.`
        : unfinished > 0
          ? `${unfinished} ${many(unfinished, "job", "jobs")} ${onThem} ${many(unfinished, "is", "are")} not finished.`
          : `Every job ${onThem} is finished.`;
    rows.push({
      key: "cleaner-to-check",
      count: cleaners.toCheck.count,
      title: many(cleaners.toCheck.count, "Cleaner invoice to check", "Cleaner invoices to check"),
      detail,
      amount: cleaners.toCheck.amount,
      action: "Check invoices",
      href: `${MONEY_BASE}?tab=cleaner-invoices&view=submitted&status=SUBMITTED`,
    });
  }
  if (cleaners.paidClaims.count > 0) {
    rows.push({
      key: "paid-claims",
      count: cleaners.paidClaims.count,
      title: many(cleaners.paidClaims.count, "Cleaner says they were paid", "Cleaners say they were paid"),
      detail: "Confirm the payment or reject the claim.",
      amount: cleaners.paidClaims.amount,
      action: "Review payments",
      href: `${MONEY_BASE}?tab=cleaner-invoices&view=submitted&status=PAID_CLAIMED`,
    });
  }
  return rows;
}

function payChangeRow(changes: PayChangesToday): MoneyTodayRow | null {
  const count = changes.payRequests.count + changes.timeRequests;
  if (count === 0) return null;
  const parts: string[] = [];
  if (changes.payRequests.count > 0) {
    parts.push(`${changes.payRequests.count} extra pay ${many(changes.payRequests.count, "request", "requests")}`);
  }
  if (changes.timeRequests > 0) {
    parts.push(`${changes.timeRequests} time ${many(changes.timeRequests, "correction", "corrections")}`);
  }
  return {
    key: "pay-changes",
    count,
    title: many(count, "Pay or time change to decide", "Pay and time changes to decide"),
    detail: `${parts.join(", ")}.${changes.timeRequests > 0 && changes.payRequests.count > 0 ? " The amount is the extra pay asked for." : ""}`,
    amount: changes.payRequests.count > 0 ? changes.payRequests.amount : null,
    action: "Decide",
    href: changes.payRequests.count > 0 ? `${MONEY_BASE}?tab=adjustments` : `${MONEY_BASE}?tab=time`,
  };
}

const ROW_ORDER: MoneyTodayRowKey[] = ["overdue", "cleaner-to-check", "paid-claims", "drafts", "ready-to-bill", "pay-changes"];

/** The queue, most urgent first. Parts that failed or are hidden add no rows. */
export function moneyTodayRows(input: {
  clients: MoneyPart<ClientMoneyToday>;
  cleaners: MoneyPart<CleanerMoneyToday>;
  payChanges: MoneyPart<PayChangesToday>;
}): MoneyTodayRow[] {
  const rows: MoneyTodayRow[] = [];
  if (input.clients.state === "ok") rows.push(...clientRows(input.clients.value));
  if (input.cleaners.state === "ok") rows.push(...cleanerRows(input.cleaners.value));
  if (input.payChanges.state === "ok") {
    const row = payChangeRow(input.payChanges.value);
    if (row) rows.push(row);
  }
  return rows.sort((a, b) => ROW_ORDER.indexOf(a.key) - ROW_ORDER.indexOf(b.key));
}

/** Which parts could not be read, in words for the notice. */
export function failedMoneyParts(input: {
  clients: MoneyPart<unknown>;
  cleaners: MoneyPart<unknown>;
  payChanges: MoneyPart<unknown>;
}): string[] {
  const failed: string[] = [];
  if (input.clients.state === "failed") failed.push("client invoices");
  if (input.cleaners.state === "failed") failed.push("cleaner invoices");
  if (input.payChanges.state === "failed") failed.push("pay and time changes");
  return failed;
}

export type NotSentCleaners = {
  /** Payees with finished work in the period and no invoice sent for it. */
  count: number;
  /** The forecast of what they will invoice; an estimate, never a stored amount. */
  expectedAmount: number;
  start: string;
  end: string;
};

/** Pure: who has work in the period and no invoice for it. */
export function notSentFrom(result: {
  start: string;
  end: string;
  cleaners: Array<{ jobCount: number; expectedTotal: number; submission: unknown | null }>;
}): NotSentCleaners {
  const waiting = result.cleaners.filter((cleaner) => cleaner.submission === null && cleaner.jobCount > 0);
  return {
    count: waiting.length,
    expectedAmount: Number(waiting.reduce((sum, cleaner) => sum + cleaner.expectedTotal, 0).toFixed(2)),
    start: result.start,
    end: result.end,
  };
}
