import "server-only";
/**
 * Stock changes from the scan flow that wait for office approval.
 *
 * Owner decision (security review 2026-12-14): a cleaner may open any
 * property in the scan flow, read its stock and submit counts or changes, but
 * the numbers only reach stock levels once the office approves them.
 *
 * A submission is an existing `StockRun` in status SUBMITTED, requested by the
 * cleaner (requestedByAdmin = false), holding one line per item the cleaner
 * changed. The office reviews it in Stock › Stock counts and approves it with
 * the existing apply (`updateStockRun` with `apply`), which writes the stock
 * and the ledger in one transaction; Discard rejects it. Nothing here writes
 * `PropertyStock` or `StockTx`.
 *
 * ONE open submission per person per property: a quick-scan session of twenty
 * reads becomes one item in the office queue, not twenty, and a later scan of
 * the same item replaces that line's figure (the cleaner's latest view).
 * The run row is locked while lines are written so a submission cannot gain a
 * line after the office applied or discarded it.
 */
import { Prisma, Role, StockRunStatus } from "@prisma/client";
import { getAppSettings } from "@/lib/settings";
import { getOpsAccess } from "@/lib/rbac/ops-access";
import { enqueueNotificationIntent } from "@/lib/notifications/intent-store";
import { authorizeEntityRecipient } from "@/lib/notifications/recipient-scopes";
import { loadNotificationWording } from "@/lib/notifications/wording/render";

type Tx = Prisma.TransactionClient;

export const STOCK_SUBMISSION_EVENT_KEY = "stock.scan_submitted";
/** The office screen that lists submissions waiting for approval. */
export const STOCK_SUBMISSION_REVIEW_PATH = "/v2/admin/inventory?tab=stock-counts";

export type StockSubmissionSource = "SCAN_COUNT" | "QUICK_SCAN";

const SOURCE_TITLE: Record<StockSubmissionSource, string> = {
  SCAN_COUNT: "Scanned count",
  QUICK_SCAN: "Quick scan changes",
};

/** The person whose numbers are being submitted (the session user, never a client-supplied id). */
export type StockSubmissionActor = {
  id: string;
  role: Role;
  heldRoles?: Role[];
  label: string;
};

export type StockSubmissionLine = {
  propertyStockId: string;
  /** The figure the cleaner says the shelf should hold. */
  countedOnHand: number;
  note?: string | null;
};

export type StockSubmissionResult = {
  runId: string;
  /** True when this call opened the submission (the office is notified once, then). */
  created: boolean;
  /** Lines written or replaced by this call. */
  lineCount: number;
  /** Inbox intents queued for the office (deliver after commit). */
  intentIds: string[];
};

/**
 * May this session write stock levels directly from the scan flow? ADMIN
 * always (independently of packs); an operations manager with the inventory
 * pack at "manage" (live policy; no pack policy for them means unrestricted).
 * Everyone else submits for approval.
 */
export async function canApplyStockDirectly(user: {
  id: string;
  role: Role | string;
  heldRoles?: Array<Role | string>;
}): Promise<boolean> {
  if (user.role === Role.ADMIN) return true;
  if (user.role !== Role.OPS_MANAGER) return false;
  const levels = await getOpsAccess({
    id: user.id,
    role: user.role,
    heldRoles: (user.heldRoles ?? [user.role]).map(String),
  });
  return levels === null || levels.inventory === "manage";
}

/**
 * The figure this person already submitted for one stock row and the office has
 * not decided yet, or null. Quick scan adds and removes from it, so "add 2"
 * twice before approval is 4, not 2.
 */
export async function pendingSubmittedCount(
  tx: Tx,
  input: { actorId: string; propertyStockId: string },
): Promise<number | null> {
  const line = await tx.stockRunLine.findFirst({
    where: {
      propertyStockId: input.propertyStockId,
      countedOnHand: { not: null },
      stockRun: {
        requestedByUserId: input.actorId,
        requestedByAdmin: false,
        status: StockRunStatus.SUBMITTED,
      },
    },
    orderBy: [{ updatedAt: "desc" }],
    select: { countedOnHand: true },
  });
  return line?.countedOnHand ?? null;
}

function submissionTitle(source: StockSubmissionSource, propertyName: string, timezone: string) {
  const date = new Intl.DateTimeFormat("en-AU", {
    timeZone: timezone,
    day: "2-digit",
    month: "short",
    year: "numeric",
  }).format(new Date());
  return `${SOURCE_TITLE[source]} - ${propertyName} - ${date}`;
}

/**
 * Lock the run row and confirm it is still waiting. The office may be applying
 * or discarding it at this moment; a decided run never gains another line.
 */
async function stillSubmitted(tx: Tx, runId: string): Promise<string | null> {
  const rows = await tx.$queryRaw<Array<{ status: string }>>`
    SELECT "status"::text AS "status" FROM "StockRun" WHERE "id" = ${runId} FOR UPDATE`;
  return rows[0]?.status === StockRunStatus.SUBMITTED ? runId : null;
}

/** Serialize one person's submission for one property (transaction-scoped, re-entrant). */
export async function lockStockSubmission(tx: Tx, actorId: string, propertyId: string) {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`stock-submission:${actorId}:${propertyId}`}))`;
}

/**
 * Office recipients: active ADMINs and the OPS_MANAGERs whose inventory pack
 * lets them see stock. Uses the URGENT_STOCK_OFFICE scope, whose rule is
 * exactly that (re-checked again at dispatch); the entity is the stock run.
 */
async function officeRecipients(tx: Tx, runId: string) {
  const candidates = await tx.user.findMany({
    where: { isActive: true, role: { in: [Role.ADMIN, Role.OPS_MANAGER] } },
    select: { id: true, role: true },
    orderBy: { id: "asc" },
  });
  const allowed: Array<{ userId: string; role: Role }> = [];
  for (const candidate of candidates) {
    const authorization = await authorizeEntityRecipient(tx, {
      userId: candidate.id,
      role: candidate.role,
      scope: { kind: "ENTITY", type: "URGENT_STOCK_OFFICE", id: runId },
    });
    if (authorization.ok) allowed.push({ userId: candidate.id, role: candidate.role });
  }
  return allowed;
}

async function queueOfficeNotice(
  tx: Tx,
  input: { runId: string; actor: StockSubmissionActor; propertyName: string; lineCount: number },
): Promise<string[]> {
  const recipients = await officeRecipients(tx, input.runId);
  if (recipients.length === 0) return [];
  const text = (await loadNotificationWording("stock.urgent_need")).render("scan-submitted", "INBOX", {
    propertyName: input.propertyName,
    submittedBy: input.actor.label,
    count: input.lineCount,
    itemWord: input.lineCount === 1 ? "item" : "items",
  });
  const intentIds: string[] = [];
  for (const recipient of recipients) {
    const intent = await enqueueNotificationIntent(tx, {
      version: 1,
      eventId: `${input.runId}:submitted`,
      eventKey: "stock.scan_submitted",
      entity: { type: "stock_run", id: input.runId },
      actorId: input.actor.id,
      recipient: {
        userId: recipient.userId,
        role: recipient.role,
        scope: { kind: "ENTITY", type: "URGENT_STOCK_OFFICE", id: input.runId },
      },
      severity: "ACTION",
      category: "shopping",
      transport: "INBOX",
      url: STOCK_SUBMISSION_REVIEW_PATH,
      subject: text.title,
      body: text.body,
      jobId: null,
    });
    intentIds.push(intent.id);
  }
  return intentIds;
}

/**
 * Record changed figures as (part of) this person's open submission for the
 * property. Call inside the caller's transaction. Stock rows must belong to
 * the property; foreign rows are refused rather than skipped.
 */
export async function submitStockChangesForApproval(
  tx: Tx,
  input: {
    actor: StockSubmissionActor;
    propertyId: string;
    source: StockSubmissionSource;
    lines: StockSubmissionLine[];
    note?: string | null;
    timezone: string;
  },
): Promise<StockSubmissionResult> {
  await lockStockSubmission(tx, input.actor.id, input.propertyId);

  const property = await tx.property.findUnique({
    where: { id: input.propertyId },
    select: { id: true, name: true },
  });
  if (!property) throw new Error("NOT_FOUND");

  const stockIds = Array.from(new Set(input.lines.map((line) => line.propertyStockId)));
  const stockRows = await tx.propertyStock.findMany({
    where: { id: { in: stockIds }, propertyId: input.propertyId },
    select: { id: true, onHand: true },
  });
  if (stockRows.length !== stockIds.length) throw new Error("FORBIDDEN");
  const onHandById = new Map(stockRows.map((row) => [row.id, row.onHand]));

  const open = await tx.stockRun.findFirst({
    where: {
      propertyId: input.propertyId,
      requestedByUserId: input.actor.id,
      requestedByAdmin: false,
      status: StockRunStatus.SUBMITTED,
    },
    orderBy: [{ createdAt: "desc" }],
    select: { id: true },
  });

  const now = new Date();
  const openRunId = open ? await stillSubmitted(tx, open.id) : null;
  let runId: string;
  let created = false;
  if (openRunId) {
    runId = openRunId;
    await tx.stockRun.update({ where: { id: runId }, data: { submittedAt: now } });
  } else {
    const run = await tx.stockRun.create({
      data: {
        propertyId: input.propertyId,
        requestedByUserId: input.actor.id,
        requestedByAdmin: false,
        status: StockRunStatus.SUBMITTED,
        title: submissionTitle(input.source, property.name, input.timezone),
        notes: input.note?.trim() || null,
        startedAt: now,
        submittedAt: now,
      },
      select: { id: true },
    });
    runId = run.id;
    created = true;
  }

  const existing = await tx.stockRunLine.findMany({
    where: { stockRunId: runId, propertyStockId: { in: stockIds } },
    select: { id: true, propertyStockId: true },
  });
  const existingByStock = new Map(existing.map((line) => [line.propertyStockId, line.id]));

  for (const line of input.lines) {
    const countedOnHand = Math.max(0, Number(line.countedOnHand));
    const lineId = existingByStock.get(line.propertyStockId);
    if (lineId) {
      await tx.stockRunLine.update({
        where: { id: lineId },
        data: { countedOnHand, note: line.note?.trim() || null },
      });
      continue;
    }
    await tx.stockRunLine.create({
      data: {
        stockRunId: runId,
        propertyStockId: line.propertyStockId,
        // What the shelf held when the cleaner submitted, so the office can
        // see whether stock moved between submission and approval.
        expectedOnHand: onHandById.get(line.propertyStockId) ?? 0,
        countedOnHand,
        // Thresholds stay as they are: null keeps the current par and
        // reorder level when the office applies.
        parLevel: null,
        reorderThreshold: null,
        note: line.note?.trim() || null,
      },
    });
  }

  const intentIds = created
    ? await queueOfficeNotice(tx, {
        runId,
        actor: input.actor,
        propertyName: property.name,
        lineCount: input.lines.length,
      })
    : [];

  return { runId, created, lineCount: input.lines.length, intentIds };
}

/** The organisation timezone for submission titles (read outside the transaction). */
export async function submissionTimezone(): Promise<string> {
  const settings = await getAppSettings();
  return settings.timezone || "Australia/Sydney";
}
