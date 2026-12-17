import { NextRequest, NextResponse } from "next/server";
import { REASON_REQUIRED_MESSAGE, requiredReason } from "@/lib/confirmations/reasons";
import { PayAdjustmentStatus, Role } from "@prisma/client";
import { z } from "zod";
import { requireRole } from "@/lib/auth/session";
import { db } from "@/lib/db";
import { roundCents } from "@/lib/finance/job-money";
import { adjustmentSignedAmount } from "@/lib/finance/pay-adjustments";
import { notifyPayAdjustmentOutcome } from "@/lib/notifications/pay-adjustments";
import {
  deleteClientApprovalById,
  getClientApprovalById,
  updateClientApprovalById,
} from "@/lib/commercial/client-approvals";
import {
  approvalCapabilities,
  parseApprovalDecisionPayload,
  type ApprovalItemState,
  type ApprovalQueueKey,
} from "@/lib/admin/approval-history";
import { recordApprovalDecision } from "@/lib/admin/approval-history-write";
import { verifySensitiveAction } from "@/lib/security/admin-verification";
import { isAdministrator } from "@/lib/rbac/access-evaluator";
import { decideCleanerPayAmount } from "@/lib/payroll/cleaner-pay-amount";
import { clientLineFacts, consentForPayRequest, reconcilePayRequestClientBilling } from "@/lib/billing/pay-request-client-billing";
import { clientBillingLock } from "@/lib/pay-adjustments/lifecycle";

/**
 * POST /api/admin/approvals/history/[id]
 *
 * Per-item actions on an ALREADY-DECIDED Approval Center item, addressed by its
 * history row: edit (re-price), undo (return to pending / reverse), delete.
 *
 * The capability map (lib/admin/approval-history.ts) is the contract, and it is
 * re-evaluated HERE against live state before anything is written — the UI's
 * copy of it can be stale, and in particular an item can become settled between
 * the page render and the click. Settled money is refused with 409 and the
 * "raise a correcting adjustment instead" message, exactly as the underlying
 * pay-adjustment route does.
 *
 * Every action is itself recorded in the history, and every money change
 * notifies the affected person through notifyPayAdjustmentOutcome.
 */
const bodySchema = z.object({
  action: z.enum(["edit", "undo", "delete"]),
  /** New amount for `edit` (money queues). */
  amount: z.number().positive().optional(),
  note: z.string().trim().max(4000).optional(),
  /**
   * `edit` on a cleaner pay request above what the cleaner requested (owner
   * rule 2026-11-13): administrator only, real session, `note` is the reason.
   */
  overrideAboveRequest: z.boolean().optional(),
  /** The administrator's own PIN for `delete`, checked here (not only in the browser). */
  security: z.object({ pin: z.string().optional(), password: z.string().optional(), newPin: z.string().max(32).optional() }).optional(),
});

const MONEY_QUEUES: ApprovalQueueKey[] = [
  "payAdjustments",
  "rectificationAdjustments",
  "bonusProposals",
];

export async function POST(req: NextRequest, { params }: { params: { id: string } }) {
  try {
    const session = await requireRole([Role.ADMIN, Role.OPS_MANAGER]);
    const body = bodySchema.parse(await req.json().catch(() => ({})));
    // Changing a decided amount and deleting a decision record keep their
    // reason in the history (quick pick or "Other…" text; no minimum length,
    // board "Confirmations and deletes", 2026-11-14).
    const reasonMissing = (body.action === "edit" || body.action === "delete") && !requiredReason(body.note);
    if (reasonMissing && body.action === "edit") {
      return NextResponse.json({ error: REASON_REQUIRED_MESSAGE, code: "REASON_REQUIRED" }, { status: 400 });
    }
    // Deleting removes the record of who approved what and for how much: an
    // ADMINISTRATOR only (owner decision 2026-11-13; an operations manager can
    // change or reverse a decision but not delete its record), then the
    // administrator's own PIN, verified on the server before anything else.
    if (body.action === "delete") {
      if (!isAdministrator({ id: session.user.id, role: String(session.user.role), heldRoles: (session.user.heldRoles ?? []).map(String) })) {
        return NextResponse.json({ error: "Only an administrator can delete a decision record." }, { status: 403 });
      }
      if (reasonMissing) {
        return NextResponse.json({ error: REASON_REQUIRED_MESSAGE, code: "REASON_REQUIRED" }, { status: 400 });
      }
      try {
        await verifySensitiveAction(session.user.id, body.security);
      } catch (error) {
        const message = error instanceof Error ? error.message : "INVALID_SECURITY_VERIFICATION";
        const text =
          message === "PIN_OR_PASSWORD_REQUIRED"
            ? "Enter your PIN to delete this record."
            : message === "INVALID_SECURITY_VERIFICATION"
              ? "That PIN was not accepted."
              : message;
        return NextResponse.json({ error: text }, { status: message === "FORBIDDEN" ? 403 : 400 });
      }
    }

    const historyRow = await db.auditLog.findUnique({ where: { id: params.id } });
    if (!historyRow) {
      return NextResponse.json({ error: "History entry not found." }, { status: 404 });
    }
    const payload = parseApprovalDecisionPayload(historyRow.after);
    if (!payload) {
      return NextResponse.json(
        { error: "This audit entry is not an approval decision." },
        { status: 400 }
      );
    }

    const queue = payload.approvalQueue;
    const entityId = historyRow.entityId;

    // ── Live state, then the capability gate ───────────────────────────
    let state: ApprovalItemState = {};
    if (MONEY_QUEUES.includes(queue)) {
      const live = await db.cleanerPayAdjustment.findUnique({
        where: { id: entityId },
        select: {
          id: true,
          status: true,
          includedInPayrollRunId: true,
          includedInCleanerInvoiceId: true,
        },
      });
      state = live
        ? {
            status: live.status,
            includedInPayrollRunId: live.includedInPayrollRunId,
            includedInCleanerInvoiceId: live.includedInCleanerInvoiceId,
          }
        : { missing: true };
    } else if (queue === "clientApprovals") {
      const live = await getClientApprovalById(entityId);
      state = live ? { status: (live as any).status } : { missing: true };
    } else if (queue === "skipRequests") {
      const job = await db.job.findUnique({
        where: { id: entityId },
        select: { id: true, cleanSkipStatus: true },
      });
      state = job ? { status: job.cleanSkipStatus ?? undefined } : { missing: true };
    }

    const caps = approvalCapabilities(queue, state);
    const allowed =
      body.action === "edit" ? caps.canEdit : body.action === "undo" ? caps.canUndo : caps.canDelete;
    if (!allowed) {
      const reason =
        caps.reasons[body.action] ?? `This item does not support "${body.action}".`;
      // 409 for "the state forbids it" (settled/approved), 400 for "the domain
      // never allowed it". The UI shows the reason either way.
      const status = state.includedInPayrollRunId || state.includedInCleanerInvoiceId ? 409 : 400;
      return NextResponse.json({ error: reason }, { status });
    }

    // ── Money queues ───────────────────────────────────────────────────
    if (MONEY_QUEUES.includes(queue)) {
      const existing = await db.cleanerPayAdjustment.findUnique({
        where: { id: entityId },
        include: { cleaner: { select: { id: true, name: true, email: true } } },
      });
      if (!existing) {
        return NextResponse.json({ error: "The underlying request no longer exists." }, { status: 404 });
      }

      // The client side follows the decision (2026-12-17): an extra on an issued
      // client invoice keeps its decision; on a draft it is taken off with it.
      if (existing.clientInvoiceLineId && body.action !== "edit") {
        const lock = clientBillingLock(await clientLineFacts(existing.clientInvoiceLineId));
        if (!lock.editable) return NextResponse.json({ error: lock.reason, code: "CLIENT_BILLING_LOCKED" }, { status: 409 });
      }

      if (body.action === "delete") {
        await db.$transaction(async (tx) => {
          if (existing.clientInvoiceLineId) {
            await tx.cleanerPayAdjustment.update({ where: { id: entityId }, data: { billToClient: false } });
            await reconcilePayRequestClientBilling(tx, entityId, "NOT_ASKED");
          }
          await tx.cleanerPayAdjustment.delete({ where: { id: entityId } });
        });
        await recordApprovalDecision({
          queue,
          decision: "DELETED",
          userId: session.user.id,
          entity: "CleanerPayAdjustment",
          entityId,
          jobId: existing.jobId,
          label: existing.title ?? "Pay adjustment",
          amount: Number(existing.approvedAmount ?? existing.requestedAmount ?? 0),
          note: body.note ?? null,
          subjectUserId: existing.cleanerId,
          fromStatus: existing.status,
          before: { status: existing.status, approvedAmount: existing.approvedAmount } as any,
        });
        return NextResponse.json({ ok: true, action: "delete" });
      }

      const previousAmount = existing.approvedAmount;
      const nextAmount =
        body.action === "edit" ? roundCents(Number(body.amount)) : null;
      if (body.action === "edit" && (nextAmount == null || !Number.isFinite(nextAmount))) {
        return NextResponse.json({ error: "A valid amount is required." }, { status: 400 });
      }
      // The same cleaner pay rule as the decision route: a re-priced pay request
      // may not pay more than the cleaner requested unless an administrator
      // overrides it with a reason (the required note), audited below.
      let aboveRequestOverride: { requestedAmount: number; paidAmount: number; reason: string | null } | null = null;
      if (body.action === "edit" && queue === "payAdjustments") {
        const decision = decideCleanerPayAmount({
          requestedAmount: existing.requestedAmount,
          proposedAmount: nextAmount,
          callerIsAdministrator:
            !session.impersonation &&
            isAdministrator({ id: session.user.id, role: String(session.user.role), heldRoles: (session.user.heldRoles ?? []).map(String) }),
          overrideAboveRequest: body.overrideAboveRequest,
          overrideReason: body.note,
        });
        if (!decision.ok) {
          return NextResponse.json({ error: decision.error, code: decision.code, requestedAmount: existing.requestedAmount }, { status: decision.status });
        }
        if (decision.aboveRequest) {
          aboveRequestOverride = { requestedAmount: existing.requestedAmount, paidAmount: decision.amount, reason: decision.overrideReason };
        }
      }

      // Only an extra that is billed (or was put on an invoice) has a client
      // side to follow the decision; for the rest reconcile would be a no-op.
      const hasClientSide = existing.billToClient || Boolean(existing.clientInvoiceLineId);
      const consent = hasClientSide ? await consentForPayRequest(entityId) : null;
      const updated = await db.$transaction(async (tx) => {
      const row = await tx.cleanerPayAdjustment.update({
        where: { id: entityId },
        data:
          body.action === "undo"
            ? {
                status: PayAdjustmentStatus.PENDING,
                approvedAmount: null,
                reviewedAt: null,
                reviewedById: null,
                ...(body.note ? { adminNote: body.note } : {}),
              }
            : {
                approvedAmount: nextAmount,
                reviewedAt: new Date(),
                reviewedById: session.user.id,
                ...(body.note ? { adminNote: body.note } : {}),
              },
      });
      // Undo takes the extra off a draft client invoice; an edit leaves the
      // client amount as decided but re-checks it (2026-12-17).
      if (consent) await reconcilePayRequestClientBilling(tx, row.id, consent);
      return row;
      });

      // The person whose pay just changed must hear about it — this is the same
      // notifier the Approval Center decisions use, so the wording and delivery
      // preferences are identical.
      void notifyPayAdjustmentOutcome({
        payeeUserId: existing.cleanerId,
        kind: body.action === "undo" ? "REVERSED_TO_PENDING" : "AMOUNT_CHANGED",
        amount: adjustmentSignedAmount({
          status: PayAdjustmentStatus.APPROVED,
          approvedAmount: updated.approvedAmount,
          requestedAmount: updated.requestedAmount,
        }),
        previousAmount: previousAmount ?? null,
        reason: updated.title?.trim() || "Pay adjustment",
        jobId: updated.jobId,
        adminNote: updated.adminNote,
        source: updated.source,
      }).catch(console.error);

      await recordApprovalDecision({
        queue,
        decision: body.action === "undo" ? "REVERSED" : "EDITED",
        userId: session.user.id,
        entity: "CleanerPayAdjustment",
        entityId,
        jobId: updated.jobId,
        label: updated.title ?? "Pay adjustment",
        amount: Number(updated.approvedAmount ?? updated.requestedAmount ?? 0),
        note: body.note ?? null,
        subjectUserId: updated.cleanerId,
        subjectName: existing.cleaner.name ?? existing.cleaner.email,
        fromStatus: existing.status,
        toStatus: updated.status,
        before: { status: existing.status, approvedAmount: previousAmount } as any,
      });

      if (aboveRequestOverride) {
        await db.auditLog.create({
          data: {
            userId: session.user.id,
            jobId: updated.jobId ?? undefined,
            action: "PAY_ADJUSTMENT_PAID_ABOVE_REQUEST",
            entity: "CleanerPayAdjustment",
            entityId,
            before: { requestedAmount: existing.requestedAmount, approvedAmount: previousAmount } as any,
            after: { ...aboveRequestOverride, actorRole: String(session.user.role) } as any,
          },
        });
      }

      return NextResponse.json({ ok: true, action: body.action, item: updated });
    }

    // ── Client approvals ───────────────────────────────────────────────
    if (queue === "clientApprovals") {
      const existing = await getClientApprovalById(entityId);
      if (!existing) {
        return NextResponse.json({ error: "The underlying approval no longer exists." }, { status: 404 });
      }
      if (body.action === "delete") {
        await deleteClientApprovalById(entityId);
      } else {
        await updateClientApprovalById(
          entityId,
          body.action === "undo"
            ? { status: "PENDING", responseNote: body.note ?? null }
            : { amount: Number(body.amount), responseNote: body.note ?? null }
        );
      }
      await recordApprovalDecision({
        queue,
        decision:
          body.action === "delete" ? "DELETED" : body.action === "undo" ? "REVERSED" : "EDITED",
        userId: session.user.id,
        entity: "ClientApproval",
        entityId,
        jobId: (existing as any)?.jobId ?? null,
        label: (existing as any)?.title ?? "Client approval",
        amount: body.action === "edit" ? Number(body.amount) : (existing as any)?.amount ?? null,
        note: body.note ?? null,
        fromStatus: (existing as any)?.status ?? null,
        toStatus: body.action === "undo" ? "PENDING" : (existing as any)?.status ?? null,
        before: existing as any,
      });
      return NextResponse.json({ ok: true, action: body.action });
    }

    // ── Skip requests: undo restores the clean ─────────────────────────
    if (queue === "skipRequests" && body.action === "undo") {
      const job = await db.job.findUnique({
        where: { id: entityId },
        select: { id: true, cleanSkipStatus: true },
      });
      if (!job) {
        return NextResponse.json({ error: "Job not found." }, { status: 404 });
      }
      await db.job.update({
        where: { id: entityId },
        data: {
          cleanSkipStatus: "NONE",
          cleanSkipReason: null,
          cleanSkipRequestedById: null,
          cleanSkipDecidedById: null,
          cleanSkipAt: new Date(),
        },
      });
      await recordApprovalDecision({
        queue,
        decision: "REVERSED",
        userId: session.user.id,
        entity: "Job",
        entityId,
        jobId: entityId,
        label: "Skip clean",
        note: body.note ?? null,
        fromStatus: job.cleanSkipStatus,
        toStatus: "NONE",
      });
      return NextResponse.json({ ok: true, action: "undo" });
    }

    // The capability gate above should make this unreachable; it exists so a
    // future queue gaining a capability without a handler fails loudly rather
    // than silently reporting success.
    return NextResponse.json(
      { error: `No handler for "${body.action}" on the ${queue} queue.` },
      { status: 501 }
    );
  } catch (err: any) {
    const status = err.message === "UNAUTHORIZED" ? 401 : err.message === "FORBIDDEN" ? 403 : 400;
    return NextResponse.json({ error: err.message ?? "Action failed." }, { status });
  }
}
