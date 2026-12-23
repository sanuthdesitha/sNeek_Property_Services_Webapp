import { LaundryInvoiceStatus, LaundryStatus, Prisma } from "@prisma/client";
import { db } from "@/lib/db";
import { getVisibleLaundryPropertyIds } from "@/lib/laundry/teams";
import { NOT_VOIDED } from "@/lib/laundry/void-scope";
import { sydneyDayEndInclusive, sydneyDayStart, sydneyTodayKey } from "@/lib/time/sydney-range";
import {
  checkLaundryInvoicePeriod,
  defaultLaundryInvoicePeriod,
  formatLaundryInvoiceNumber,
  isDayKey,
  laundryActionNeedsAdmin,
  laundryInvoiceStillMatches,
  laundryLineDifferences,
  LAUNDRY_ACTION_FROM,
  nextLaundryInvoiceSequence,
  readLaundryRunFacts,
  summarizeLaundryInvoiceRuns,
  type LaundryInvoiceAction,
  type LaundryInvoiceRun,
  type LaundryInvoiceStage,
  type LaundryInvoiceSummary,
  type LaundryLineDifference,
} from "@/lib/laundry/laundry-invoice-rules";

/**
 * Laundry invoices (2026-12-21): the laundry team sends the office an invoice
 * made from our own records, and the office checks, approves, sends back or
 * records payment. Rules live in laundry-invoice-rules.ts. A run is on at most
 * one live invoice (LaundryInvoiceLine.liveTaskId is unique); sending an
 * invoice back frees its runs. No email, SMS or push is sent in this stage.
 */

export type LaundryInvoiceFailure = { ok: false; status: number; reason: string };

const RUN_SELECT = {
  id: true,
  propertyId: true,
  droppedAt: true,
  updatedAt: true,
  dropoffCostAud: true,
  property: { select: { name: true } },
  confirmations: { select: { notes: true }, orderBy: { createdAt: "asc" as const } },
} satisfies Prisma.LaundryTaskSelect;

type RunRow = Prisma.LaundryTaskGetPayload<{ select: typeof RUN_SELECT }>;

function toRun(task: RunRow): LaundryInvoiceRun {
  const facts = readLaundryRunFacts(task.confirmations, task.dropoffCostAud);
  return {
    taskId: task.id,
    propertyId: task.propertyId,
    propertyName: task.property.name,
    droppedAt: (task.droppedAt ?? task.updatedAt).toISOString(),
    bagCount: facts.bagCount,
    price: facts.price,
  };
}

type Reader = Pick<Prisma.TransactionClient, "laundryTask" | "laundryInvoiceLine">;

/** Returned, not voided runs in the period at these properties that are on no live invoice. */
async function readBillableRuns(client: Reader, propertyIds: string[], startDay: string, endDay: string) {
  if (propertyIds.length === 0) return [] as LaundryInvoiceRun[];
  const tasks = await client.laundryTask.findMany({
    where: {
      propertyId: { in: propertyIds },
      status: LaundryStatus.DROPPED,
      droppedAt: { gte: sydneyDayStart(startDay), lte: sydneyDayEndInclusive(endDay) },
      ...NOT_VOIDED,
    },
    select: RUN_SELECT,
    orderBy: [{ droppedAt: "asc" }, { id: "asc" }],
  });
  if (tasks.length === 0) return [];
  const live = await client.laundryInvoiceLine.findMany({
    where: { liveTaskId: { in: tasks.map((task) => task.id) } },
    select: { liveTaskId: true },
  });
  const taken = new Set(live.map((line) => line.liveTaskId));
  return tasks.filter((task) => !taken.has(task.id)).map(toRun);
}

export type NotReturnedRuns = { runs: number; bags: number; runsWithoutBagCount: number };

/** Runs picked up in the period that are not back yet: billed on a later invoice. */
async function readNotReturned(propertyIds: string[], startDay: string, endDay: string): Promise<NotReturnedRuns> {
  if (propertyIds.length === 0) return { runs: 0, bags: 0, runsWithoutBagCount: 0 };
  const tasks = await db.laundryTask.findMany({
    where: {
      propertyId: { in: propertyIds },
      status: { in: [LaundryStatus.PICKED_UP, LaundryStatus.READY_TO_RETURN] },
      pickedUpAt: { gte: sydneyDayStart(startDay), lte: sydneyDayEndInclusive(endDay) },
      ...NOT_VOIDED,
    },
    select: { dropoffCostAud: true, confirmations: { select: { notes: true }, orderBy: { createdAt: "asc" } } },
  });
  let bags = 0;
  let runsWithoutBagCount = 0;
  for (const task of tasks) {
    const { bagCount } = readLaundryRunFacts(task.confirmations, task.dropoffCostAud);
    if (bagCount === null) runsWithoutBagCount += 1;
    else bags += bagCount;
  }
  return { runs: tasks.length, bags, runsWithoutBagCount };
}

export type SentLaundryInvoice = {
  id: string;
  invoiceNumber: string;
  periodStartDay: string;
  periodEndDay: string;
  status: LaundryInvoiceStage;
  totalAmount: number;
  runCount: number;
  submittedAt: string;
  returnNote: string | null;
  returnedAt: string | null;
  paidDay: string | null;
};

const SENT_SELECT = {
  id: true,
  invoiceNumber: true,
  periodStartDay: true,
  periodEndDay: true,
  status: true,
  totalAmount: true,
  submittedAt: true,
  returnNote: true,
  returnedAt: true,
  paidDay: true,
  _count: { select: { lines: true } },
} satisfies Prisma.LaundryInvoiceSelect;

function toSent(row: Prisma.LaundryInvoiceGetPayload<{ select: typeof SENT_SELECT }>): SentLaundryInvoice {
  return {
    id: row.id,
    invoiceNumber: row.invoiceNumber,
    periodStartDay: row.periodStartDay,
    periodEndDay: row.periodEndDay,
    status: row.status,
    totalAmount: row.totalAmount,
    runCount: row._count.lines,
    submittedAt: row.submittedAt.toISOString(),
    returnNote: row.returnNote,
    returnedAt: row.returnedAt?.toISOString() ?? null,
    paidDay: row.paidDay,
  };
}

export type LaundryInvoiceDraft = {
  startDay: string;
  endDay: string;
  todayKey: string;
  summary: LaundryInvoiceSummary;
  notReturned: NotReturnedRuns;
  sent: SentLaundryInvoice[];
};

/** The sender's next invoice for a period (or the default period) and their sent invoices. */
export async function getLaundryInvoiceDraft(input: {
  senderId: string;
  startDay?: string;
  endDay?: string;
}): Promise<LaundryInvoiceDraft | LaundryInvoiceFailure> {
  const todayKey = sydneyTodayKey();
  const [sentRows, lastLive] = await Promise.all([
    db.laundryInvoice.findMany({
      where: { senderId: input.senderId },
      select: SENT_SELECT,
      orderBy: { submittedAt: "desc" },
      take: 30,
    }),
    db.laundryInvoice.findFirst({
      where: { senderId: input.senderId, status: { not: LaundryInvoiceStatus.RETURNED } },
      select: { periodEndDay: true },
      orderBy: { periodEndDay: "desc" },
    }),
  ]);
  const fallback = defaultLaundryInvoicePeriod(lastLive?.periodEndDay ?? null, todayKey);
  const startDay = isDayKey(input.startDay) ? input.startDay : fallback.startDay;
  const endDay = isDayKey(input.endDay) ? input.endDay : fallback.endDay;
  const period = checkLaundryInvoicePeriod(startDay, endDay, todayKey);
  if (!period.ok) return { ok: false, status: 400, reason: period.reason };

  const propertyIds = await getVisibleLaundryPropertyIds(input.senderId);
  const [runs, notReturned] = await Promise.all([
    readBillableRuns(db, propertyIds, startDay, endDay),
    readNotReturned(propertyIds, startDay, endDay),
  ]);
  return {
    startDay,
    endDay,
    todayKey,
    summary: summarizeLaundryInvoiceRuns(runs),
    notReturned,
    sent: sentRows.map(toSent),
  };
}

export type SendLaundryInvoiceInput = {
  sender: { id: string; name: string };
  startDay: string;
  endDay: string;
  taskIds: string[];
  expectedTotal: number;
  requestKey: string;
};

export const LAUNDRY_INVOICE_CHANGED = "The runs changed since you checked. Check the invoice again before sending.";

/**
 * Stores the invoice. The server works the runs out again and refuses when
 * they differ from what the sender checked. A retry with the same request key
 * returns the invoice already made.
 */
export async function sendLaundryInvoice(
  input: SendLaundryInvoiceInput,
): Promise<{ ok: true; invoice: SentLaundryInvoice; replay: boolean } | LaundryInvoiceFailure> {
  const existing = await db.laundryInvoice.findUnique({ where: { requestKey: input.requestKey }, select: { ...SENT_SELECT, senderId: true } });
  if (existing) {
    if (existing.senderId !== input.sender.id) return { ok: false, status: 409, reason: "That request was already used." };
    return { ok: true, invoice: toSent(existing), replay: true };
  }
  const period = checkLaundryInvoicePeriod(input.startDay, input.endDay, sydneyTodayKey());
  if (!period.ok) return { ok: false, status: 400, reason: period.reason };
  const propertyIds = await getVisibleLaundryPropertyIds(input.sender.id);

  try {
    return await db.$transaction(async (tx) => {
      // One laundry invoice is numbered and stored at a time.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('laundry-invoice'))`;
      const replay = await tx.laundryInvoice.findUnique({ where: { requestKey: input.requestKey }, select: { ...SENT_SELECT, senderId: true } });
      if (replay) {
        if (replay.senderId !== input.sender.id) return { ok: false as const, status: 409, reason: "That request was already used." };
        return { ok: true as const, invoice: toSent(replay), replay: true };
      }
      const runs = await readBillableRuns(tx, propertyIds, input.startDay, input.endDay);
      const summary = summarizeLaundryInvoiceRuns(runs);
      if (summary.billable.length === 0) {
        return { ok: false as const, status: 409, reason: "There are no returned runs with a price in this period." };
      }
      if (!laundryInvoiceStillMatches({ taskIds: input.taskIds, expectedTotal: input.expectedTotal }, summary)) {
        return { ok: false as const, status: 409, reason: LAUNDRY_INVOICE_CHANGED };
      }
      const last = await tx.laundryInvoice.findFirst({ select: { invoiceNumber: true }, orderBy: { invoiceNumber: "desc" } });
      const invoice = await tx.laundryInvoice.create({
        data: {
          invoiceNumber: formatLaundryInvoiceNumber(nextLaundryInvoiceSequence(last?.invoiceNumber ?? null)),
          senderId: input.sender.id,
          senderName: input.sender.name,
          periodStartDay: input.startDay,
          periodEndDay: input.endDay,
          totalAmount: summary.total,
          bagCount: summary.bags,
          runsWithoutBagCount: summary.runsWithoutBagCount,
          requestKey: input.requestKey,
          lines: {
            create: summary.billable.map((run) => ({
              taskId: run.taskId,
              liveTaskId: run.taskId,
              propertyId: run.propertyId,
              propertyName: run.propertyName,
              bagCount: run.bagCount,
              amount: run.price as number,
              droppedAt: new Date(run.droppedAt),
            })),
          },
        },
        select: SENT_SELECT,
      });
      return { ok: true as const, invoice: toSent(invoice), replay: false };
    });
  } catch (error) {
    // A run claimed by another invoice in the same moment (unique liveTaskId).
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
      return { ok: false, status: 409, reason: LAUNDRY_INVOICE_CHANGED };
    }
    throw error;
  }
}

// ── Office ────────────────────────────────────────────────────────────────

export type OfficeLaundryFigures = {
  toCheck: { count: number; amount: number };
  approvedNotPaid: { count: number; amount: number };
  sentBack: number;
  paidThisMonth: { count: number; amount: number };
};

export type OfficeLaundryInvoiceRow = SentLaundryInvoice & { senderName: string; bagCount: number; runsWithoutBagCount: number };

export const OFFICE_LAUNDRY_FILTERS = ["SUBMITTED", "APPROVED", "RETURNED", "PAID", "ALL"] as const;
export type OfficeLaundryFilter = (typeof OFFICE_LAUNDRY_FILTERS)[number];

export async function countLaundryInvoicesToCheck(): Promise<{ count: number; amount: number }> {
  const result = await db.laundryInvoice.aggregate({
    where: { status: LaundryInvoiceStatus.SUBMITTED },
    _count: { _all: true },
    _sum: { totalAmount: true },
  });
  return { count: result._count._all, amount: result._sum.totalAmount ?? 0 };
}

export async function listLaundryInvoicesForOffice(filter: OfficeLaundryFilter): Promise<{
  figures: OfficeLaundryFigures;
  rows: OfficeLaundryInvoiceRow[];
}> {
  const monthStart = `${sydneyTodayKey().slice(0, 7)}-01`;
  const sum = (where: Prisma.LaundryInvoiceWhereInput) =>
    db.laundryInvoice.aggregate({ where, _count: { _all: true }, _sum: { totalAmount: true } });
  const [toCheck, approved, sentBack, paid, rows] = await Promise.all([
    sum({ status: LaundryInvoiceStatus.SUBMITTED }),
    sum({ status: LaundryInvoiceStatus.APPROVED }),
    db.laundryInvoice.count({ where: { status: LaundryInvoiceStatus.RETURNED } }),
    sum({ status: LaundryInvoiceStatus.PAID, paidDay: { gte: monthStart } }),
    db.laundryInvoice.findMany({
      where: filter === "ALL" ? {} : { status: filter },
      select: { ...SENT_SELECT, senderName: true, bagCount: true, runsWithoutBagCount: true },
      orderBy: [{ submittedAt: filter === "SUBMITTED" ? "asc" : "desc" }, { id: "asc" }],
      take: 100,
    }),
  ]);
  const pair = (value: { _count: { _all: number }; _sum: { totalAmount: number | null } }) => ({
    count: value._count._all,
    amount: value._sum.totalAmount ?? 0,
  });
  return {
    figures: { toCheck: pair(toCheck), approvedNotPaid: pair(approved), sentBack, paidThisMonth: pair(paid) },
    rows: rows.map((row) => ({ ...toSent(row), senderName: row.senderName, bagCount: row.bagCount, runsWithoutBagCount: row.runsWithoutBagCount })),
  };
}

export type OfficeLaundryLine = {
  id: string;
  taskId: string;
  propertyName: string;
  droppedAt: string;
  bagCount: number | null;
  amount: number;
  differences: LaundryLineDifference[];
};

export type OfficeLaundryInvoiceDetail = OfficeLaundryInvoiceRow & {
  lines: OfficeLaundryLine[];
  mismatchCount: number;
  approvedWithMismatch: boolean;
  paymentReference: string | null;
};

export async function getLaundryInvoiceForOffice(id: string): Promise<OfficeLaundryInvoiceDetail | null> {
  const invoice = await db.laundryInvoice.findUnique({
    where: { id },
    select: {
      ...SENT_SELECT,
      senderName: true,
      bagCount: true,
      runsWithoutBagCount: true,
      approvedWithMismatch: true,
      paymentReference: true,
      lines: { orderBy: [{ propertyName: "asc" }, { droppedAt: "asc" }] },
    },
  });
  if (!invoice) return null;
  const tasks = await db.laundryTask.findMany({
    where: { id: { in: invoice.lines.map((line) => line.taskId) } },
    select: { id: true, status: true, voidedAt: true, dropoffCostAud: true, confirmations: { select: { notes: true }, orderBy: { createdAt: "asc" } } },
  });
  const byId = new Map(tasks.map((task) => [task.id, task]));
  const lines = invoice.lines.map((line): OfficeLaundryLine => {
    const task = byId.get(line.taskId);
    const facts = task ? readLaundryRunFacts(task.confirmations, task.dropoffCostAud) : { bagCount: null, price: null };
    return {
      id: line.id,
      taskId: line.taskId,
      propertyName: line.propertyName,
      droppedAt: line.droppedAt.toISOString(),
      bagCount: line.bagCount,
      amount: line.amount,
      differences: laundryLineDifferences({
        line: { bagCount: line.bagCount, amount: line.amount },
        current: {
          exists: Boolean(task),
          status: task?.status ?? null,
          voided: Boolean(task?.voidedAt),
          bagCount: facts.bagCount,
          price: facts.price,
        },
      }),
    };
  });
  const { lines: _lines, ...rest } = invoice;
  return {
    ...toSent(rest),
    senderName: invoice.senderName,
    bagCount: invoice.bagCount,
    runsWithoutBagCount: invoice.runsWithoutBagCount,
    approvedWithMismatch: invoice.approvedWithMismatch,
    paymentReference: invoice.paymentReference,
    lines,
    mismatchCount: lines.filter((line) => line.differences.length > 0).length,
  };
}

export type DecideLaundryInvoiceInput = {
  id: string;
  action: LaundryInvoiceAction;
  actor: { id: string; isAdmin: boolean };
  expectedStatus: LaundryInvoiceStage;
  note?: string;
  confirmMismatch?: boolean;
  paidDay?: string;
  reference?: string;
};

export type DecideLaundryInvoiceResult =
  | { ok: true; status: LaundryInvoiceStage }
  | LaundryInvoiceFailure
  | { ok: false; status: 409; reason: string; mismatchCount: number };

/** Approve, send back, or record payment. Each starts from one stage and re-checks it in the write. */
export async function decideLaundryInvoice(input: DecideLaundryInvoiceInput): Promise<DecideLaundryInvoiceResult> {
  if (laundryActionNeedsAdmin(input.action) && !input.actor.isAdmin) {
    return { ok: false, status: 403, reason: "Only an administrator can do this." };
  }
  const from = LAUNDRY_ACTION_FROM[input.action];
  if (input.expectedStatus !== from) {
    return { ok: false, status: 409, reason: "This invoice has moved on. Reload it to see where it is now." };
  }
  const now = new Date();

  if (input.action === "return") {
    const note = (input.note ?? "").trim();
    if (note.length < 3) return { ok: false, status: 400, reason: "Say what needs fixing before sending it back." };
    return db.$transaction(async (tx) => {
      const updated = await tx.laundryInvoice.updateMany({
        where: { id: input.id, status: from },
        data: { status: LaundryInvoiceStatus.RETURNED, returnedById: input.actor.id, returnedAt: now, returnNote: note.slice(0, 1000) },
      });
      if (updated.count === 0) return { ok: false as const, status: 409, reason: "This invoice has moved on. Reload it to see where it is now." };
      // Its runs can go on the sender's corrected invoice.
      await tx.laundryInvoiceLine.updateMany({ where: { invoiceId: input.id }, data: { liveTaskId: null } });
      return { ok: true as const, status: "RETURNED" as const };
    });
  }

  if (input.action === "approve") {
    const detail = await getLaundryInvoiceForOffice(input.id);
    if (!detail) return { ok: false, status: 404, reason: "Invoice not found." };
    if (detail.mismatchCount > 0 && input.confirmMismatch !== true) {
      return {
        ok: false,
        status: 409,
        reason: "Some runs changed since this invoice was sent. Confirm to approve it anyway.",
        mismatchCount: detail.mismatchCount,
      };
    }
    const updated = await db.laundryInvoice.updateMany({
      where: { id: input.id, status: from },
      data: {
        status: LaundryInvoiceStatus.APPROVED,
        approvedById: input.actor.id,
        approvedAt: now,
        approvedWithMismatch: detail.mismatchCount > 0,
      },
    });
    if (updated.count === 0) return { ok: false, status: 409, reason: "This invoice has moved on. Reload it to see where it is now." };
    return { ok: true, status: "APPROVED" };
  }

  const paidDay = input.paidDay ?? "";
  if (!isDayKey(paidDay) || paidDay > sydneyTodayKey()) {
    return { ok: false, status: 400, reason: "Enter the day the payment was made (not after today)." };
  }
  const updated = await db.laundryInvoice.updateMany({
    where: { id: input.id, status: from },
    data: {
      status: LaundryInvoiceStatus.PAID,
      paidById: input.actor.id,
      paidAt: now,
      paidDay,
      paymentReference: (input.reference ?? "").trim().slice(0, 120) || null,
    },
  });
  if (updated.count === 0) return { ok: false, status: 409, reason: "This invoice has moved on. Reload it to see where it is now." };
  return { ok: true, status: "PAID" };
}
