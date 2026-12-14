import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { Prisma, Role } from "@prisma/client";
import { requireRole } from "@/lib/auth/session";

const STOCK_SCAN_ROLES: Role[] = [Role.ADMIN, Role.OPS_MANAGER, Role.CLEANER];
import { db } from "@/lib/db";
import { normalizeBarcode, unitsPerScan } from "@/lib/inventory/barcodes";
import { normalizeLabelCode } from "@/lib/inventory/label-codes";
import {
  applyQuickScan,
  quickScanNote,
  QUICK_SCAN_MODES,
  QUICK_SCAN_ERROR_MESSAGE,
  type QuickScanMode,
} from "@/lib/inventory/quick-scan";
import {
  canApplyStockDirectly,
  lockStockSubmission,
  pendingSubmittedCount,
  submissionTimezone,
  submitStockChangesForApproval,
  type StockSubmissionActor,
} from "@/lib/inventory/stock-scan-approval";
import { deliverInboxIntentsNow } from "@/lib/notifications/inline-dispatch";

export const runtime = "nodejs";

/**
 * One scan, one adjustment.
 *
 * Unlike the count run, this touches ONLY the item scanned. Everything else on
 * the shelf is left exactly as it was, which is the promise that makes the tool
 * safe to hand a cleaner in the middle of a job.
 *
 * A scan is resolved in two passes, because two kinds of barcode can arrive:
 * one of OUR printed labels (SNK-…, possibly pinned to a property), or the
 * manufacturer's code off the packaging. Labels are checked first — they are
 * unambiguous, and a pinned label tells us where the stock is without the
 * client having to be right about it.
 *
 * Owner decision (security review 2026-12-14): a cleaner's change is NOT
 * written to stock. It joins their open submission for that property (one per
 * person per property, lib/inventory/stock-scan-approval.ts) and waits for the
 * office; the reply carries `pending: true` and the figure as submitted. Adds
 * and removes build on the figure they already submitted, so two "add one"
 * scans before approval come to two. ADMIN, and an OPS_MANAGER with the
 * inventory pack at manage, still write directly.
 */

/** Quick-scan refusal raised inside the submission transaction. */
class QuickScanRefusal extends Error {
  constructor(
    public readonly status: number,
    public readonly payload: Record<string, unknown>,
  ) {
    super("QUICK_SCAN_REFUSED");
  }
}

type PendingScanInput = {
  actor: StockSubmissionActor;
  mode: QuickScanMode;
  propertyId: string;
  itemId: string;
  itemName: string;
  stock: { id: string; onHand: number; parLevel: number };
  step: number;
  quantity: number | null;
  toPropertyId: string | null;
  timezone: string;
};

type PendingScanResult = {
  /** The figure the cleaner has now submitted (or the shelf, for Check). */
  pendingOnHand: number;
  previousPendingOnHand: number;
  delta: number;
  changed: boolean;
  intentIds: string[];
};

/**
 * Record one quick-scan change as part of the caller's submission. Everything
 * runs under the submission lock so two quick scans of the same item cannot
 * both build on the same pending figure.
 */
async function submitPendingQuickScan(
  tx: Prisma.TransactionClient,
  input: PendingScanInput,
): Promise<PendingScanResult> {
  await lockStockSubmission(tx, input.actor.id, input.propertyId);
  const pending = await pendingSubmittedCount(tx, {
    actorId: input.actor.id,
    propertyStockId: input.stock.id,
  });
  const base = pending ?? input.stock.onHand;
  const outcome = applyQuickScan({
    mode: input.mode,
    currentOnHand: base,
    step: input.step,
    quantity: input.quantity,
    fromPropertyId: input.propertyId,
    toPropertyId: input.toPropertyId,
  });
  if (outcome.error) {
    throw new QuickScanRefusal(409, {
      error: outcome.error,
      message: QUICK_SCAN_ERROR_MESSAGE[outcome.error],
    });
  }
  if (outcome.noop) {
    return { pendingOnHand: base, previousPendingOnHand: base, delta: 0, changed: false, intentIds: [] };
  }

  let destination: { propertyId: string; stockId: string; counted: number; name: string } | null = null;
  if (input.mode === "TRANSFER" && input.toPropertyId) {
    destination = await pendingDestination(tx, input, Math.abs(outcome.delta));
  }

  const note = quickScanNote({
    mode: input.mode,
    previous: base,
    next: outcome.nextOnHand,
    toPropertyName: destination?.name ?? null,
  });
  const source = await submitStockChangesForApproval(tx, {
    actor: input.actor,
    propertyId: input.propertyId,
    source: "QUICK_SCAN",
    timezone: input.timezone,
    lines: [{ propertyStockId: input.stock.id, countedOnHand: outcome.nextOnHand, note }],
  });
  const intentIds = [...source.intentIds];
  if (destination) {
    const moved = await submitStockChangesForApproval(tx, {
      actor: input.actor,
      propertyId: destination.propertyId,
      source: "QUICK_SCAN",
      timezone: input.timezone,
      lines: [
        {
          propertyStockId: destination.stockId,
          countedOnHand: destination.counted,
          note: "Quick scan · Moved in from another property",
        },
      ],
    });
    intentIds.push(...moved.intentIds);
  }
  return {
    pendingOnHand: outcome.nextOnHand,
    previousPendingOnHand: base,
    delta: outcome.delta,
    changed: true,
    intentIds,
  };
}

/**
 * The destination of a pending move. The item must already be on that
 * property's stock list: creating a stock row is an office decision, so a
 * cleaner's move to a property that does not stock the item is refused.
 */
async function pendingDestination(
  tx: Prisma.TransactionClient,
  input: PendingScanInput,
  moved: number,
) {
  const toPropertyId = input.toPropertyId as string;
  const destination = await tx.propertyStock.findUnique({
    where: { propertyId_itemId: { propertyId: toPropertyId, itemId: input.itemId } },
    select: { id: true, onHand: true, property: { select: { name: true } } },
  });
  if (!destination) {
    throw new QuickScanRefusal(409, {
      error: "NOT_STOCKED_THERE",
      message: `${input.itemName} is not on that property's stock list. Ask the office to add it first.`,
    });
  }
  await lockStockSubmission(tx, input.actor.id, toPropertyId);
  const pending = await pendingSubmittedCount(tx, {
    actorId: input.actor.id,
    propertyStockId: destination.id,
  });
  return {
    propertyId: toPropertyId,
    stockId: destination.id,
    counted: (pending ?? destination.onHand) + moved,
    name: destination.property.name,
  };
}

const bodySchema = z.object({
  code: z.string().trim().min(1).max(64),
  propertyId: z.string().trim().min(1),
  mode: z.enum(QUICK_SCAN_MODES as [QuickScanMode, ...QuickScanMode[]]),
  /** SET: the new figure. TRANSFER: how many to move. */
  quantity: z.number().min(0).max(100_000).optional(),
  /** TRANSFER only. */
  toPropertyId: z.string().trim().min(1).optional(),
});

export async function POST(req: NextRequest) {
  try {
    // Stock is read and rewritten here. Only the roles that count and restock
    // may call this; a client, laundry or maintenance login never should.
    const session = await requireRole(STOCK_SCAN_ROLES);
    const body = bodySchema.parse(await req.json().catch(() => ({})));

    // OUR label first. It is exact, and it can carry the property.
    const labelCode = normalizeLabelCode(body.code);
    const productCode = labelCode ? null : normalizeBarcode(body.code);

    if (!labelCode && productCode?.kind === "INVALID") {
      return NextResponse.json(
        { error: "That did not scan cleanly. Try again, or type the code." },
        { status: 400 }
      );
    }

    const barcode = await db.itemBarcode.findUnique({
      where: { code: labelCode ?? (productCode?.code as string) },
      select: {
        itemId: true,
        packSize: true,
        kind: true,
        propertyId: true,
        item: { select: { name: true, unit: true, isActive: true } },
      },
    });

    if (!barcode || !barcode.item.isActive) {
      return NextResponse.json(
        {
          error: "NOT_REGISTERED",
          code: labelCode ?? productCode?.code,
          message: "That barcode is not registered yet.",
        },
        { status: 404 }
      );
    }

    // A label pinned to a property wins over whatever screen the cleaner had
    // open: the printed tag is physically attached to that cupboard, and it is
    // better evidence of where the stock is than a dropdown left on a previous
    // selection.
    const propertyId = barcode.propertyId ?? body.propertyId;

    const stock = await db.propertyStock.findUnique({
      where: { propertyId_itemId: { propertyId, itemId: barcode.itemId } },
      select: { id: true, onHand: true, parLevel: true },
    });

    if (!stock) {
      return NextResponse.json(
        {
          error: "NOT_STOCKED_HERE",
          itemName: barcode.item.name,
          message: `${barcode.item.name} is not on this property's stock list.`,
        },
        { status: 404 }
      );
    }

    if (!(await canApplyStockDirectly(session.user))) {
      const timezone = await submissionTimezone();
      const result = await db.$transaction((tx) =>
        submitPendingQuickScan(tx, {
          actor: {
            id: session.user.id,
            role: session.user.role as Role,
            heldRoles: session.user.heldRoles,
            label: session.user.name?.trim() || session.user.email || "A team member",
          },
          mode: body.mode,
          propertyId,
          itemId: barcode.itemId,
          itemName: barcode.item.name,
          stock,
          step: unitsPerScan(barcode.packSize),
          quantity: body.quantity ?? null,
          toPropertyId: body.toPropertyId ?? null,
          timezone,
        }),
      );
      if (result.intentIds.length > 0) {
        await deliverInboxIntentsNow(result.intentIds).catch(() => undefined);
      }
      return NextResponse.json({
        itemName: barcode.item.name,
        unit: barcode.item.unit,
        // The shelf as the stock records it; unchanged until the office approves.
        onHand: stock.onHand,
        pendingOnHand: result.pendingOnHand,
        previousOnHand: result.previousPendingOnHand,
        parLevel: stock.parLevel,
        delta: result.delta,
        changed: result.changed,
        pending: result.changed || result.pendingOnHand !== stock.onHand,
        scannedBy: session.user.id,
      });
    }

    const outcome = applyQuickScan({
      mode: body.mode,
      currentOnHand: stock.onHand,
      step: unitsPerScan(barcode.packSize),
      quantity: body.quantity ?? null,
      fromPropertyId: propertyId,
      toPropertyId: body.toPropertyId ?? null,
    });

    if (outcome.error) {
      return NextResponse.json(
        { error: outcome.error, message: QUICK_SCAN_ERROR_MESSAGE[outcome.error] },
        { status: 409 }
      );
    }

    // SHOW, or a change amounting to nothing. Answer without writing — a ledger
    // full of rows recording that nothing happened is one nobody can read the
    // real events out of.
    if (outcome.noop) {
      return NextResponse.json({
        itemName: barcode.item.name,
        unit: barcode.item.unit,
        onHand: outcome.nextOnHand,
        parLevel: stock.parLevel,
        changed: false,
      });
    }

    let toPropertyName: string | null = null;

    await db.$transaction(async (tx) => {
      await tx.propertyStock.update({
        where: { id: stock.id },
        data: { onHand: outcome.nextOnHand },
      });

      // TRANSFER is two writes in ONE transaction. Recording the ends
      // separately would leave a window where the stock exists in neither
      // place, and any report run inside it would be wrong.
      if (body.mode === "TRANSFER" && body.toPropertyId) {
        const destination = await tx.propertyStock.findUnique({
          where: {
            propertyId_itemId: { propertyId: body.toPropertyId, itemId: barcode.itemId },
          },
          select: { id: true, onHand: true },
        });
        const moved = Math.abs(outcome.delta);

        let destinationStockId = destination?.id;
        if (destination) {
          await tx.propertyStock.update({
            where: { id: destination.id },
            data: { onHand: destination.onHand + moved },
          });
        } else {
          // The destination does not stock this item yet. Creating the row is
          // right: the stock is physically going there, and refusing would
          // strand it in neither property.
          const created = await tx.propertyStock.create({
            data: {
              propertyId: body.toPropertyId,
              itemId: barcode.itemId,
              onHand: moved,
            },
            select: { id: true },
          });
          destinationStockId = created.id;
        }

        const destProperty = await tx.property.findUnique({
          where: { id: body.toPropertyId },
          select: { name: true },
        });
        toPropertyName = destProperty?.name ?? null;

        if (destinationStockId) {
          await tx.stockTx.create({
            data: {
              propertyStockId: destinationStockId,
              txType: "ADJUSTED",
              quantity: moved,
              notes: "Quick scan · Moved in from another property",
            },
          });
        }
      }

      await tx.stockTx.create({
        data: {
          propertyStockId: stock.id,
          txType: "ADJUSTED",
          quantity: outcome.delta,
          notes: quickScanNote({
            mode: body.mode,
            previous: stock.onHand,
            next: outcome.nextOnHand,
            toPropertyName,
          }),
        },
      });
    });

    return NextResponse.json({
      itemName: barcode.item.name,
      unit: barcode.item.unit,
      onHand: outcome.nextOnHand,
      previousOnHand: stock.onHand,
      parLevel: stock.parLevel,
      delta: outcome.delta,
      changed: true,
      scannedBy: session.user.id,
    });
  } catch (err: any) {
    if (err instanceof QuickScanRefusal) {
      return NextResponse.json(err.payload, { status: err.status });
    }
    const status = err?.message === "UNAUTHORIZED" ? 401 : err?.message === "FORBIDDEN" ? 403 : 400;
    return NextResponse.json({ error: "Could not apply that scan." }, { status });
  }
}
