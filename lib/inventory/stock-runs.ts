import { StockRunStatus, StockTxType, type Role } from "@prisma/client";
import { db } from "@/lib/db";
import { accessiblePropertiesForCleaner } from "@/lib/inventory/cleaner-scope";
import { canApplyStockDirectly } from "@/lib/inventory/stock-scan-approval";

type Scope = {
  role: Role;
  userId: string;
  clientId?: string | null;
  /** The merged per-client `allowInventoryThresholdEdits` switch. Clients need it. */
  thresholdEdits?: boolean;
};

type StockRunLineInput = {
  id: string;
  countedOnHand?: number | null;
  parLevel?: number | null;
  reorderThreshold?: number | null;
  note?: string | null;
};

function canEditThresholds(scope: Scope) {
  if (scope.role === "ADMIN" || scope.role === "OPS_MANAGER") return true;
  return scope.role === "CLIENT" && scope.thresholdEdits === true;
}

type Requester = { id: string; name: string | null; email: string; role: Role };

/** Only the office sees who to email; everyone else gets the name. */
function requesterFor(scope: Scope, requester: Requester): Requester {
  if (scope.role === "ADMIN" || scope.role === "OPS_MANAGER") return requester;
  return { ...requester, email: "" };
}

async function accessibleProperties(scope: Scope) {
  if (scope.role === "ADMIN" || scope.role === "OPS_MANAGER") {
    return db.property.findMany({
      where: { isActive: true, inventoryEnabled: true },
      select: { id: true, name: true, suburb: true, clientId: true },
      orderBy: [{ name: "asc" }],
    });
  }

  if (scope.role === "CLIENT") {
    return db.property.findMany({
      where: {
        isActive: true,
        inventoryEnabled: true,
        clientId: scope.clientId ?? "__missing__",
      },
      select: { id: true, name: true, suburb: true, clientId: true },
      orderBy: [{ name: "asc" }],
    });
  }

  // CLEANER. This branch used to be a copy of the admin query — active +
  // inventory-enabled with NO assignment filter — so every cleaner saw every
  // property in the business.
  return accessiblePropertiesForCleaner(scope.userId, { inventoryEnabledOnly: true });
}

async function assertPropertyAccess(scope: Scope, propertyId: string) {
  const properties = await accessibleProperties(scope);
  const property = properties.find((row) => row.id === propertyId);
  if (!property) {
    throw new Error("FORBIDDEN");
  }
  return property;
}

/**
 * A cleaner opens their own runs (including scan submissions waiting for the
 * office), and an office-requested run only at a property they are assigned
 * to (security review 2026-12-14). Runs do not name an assignee: the office
 * asks the cleaners who work at the property, which is the same scope the
 * list uses. Any other run id answers FORBIDDEN, never its contents.
 */
async function cleanerMayOpenRun(
  userId: string,
  run: { requestedByUserId: string; requestedByAdmin: boolean; propertyId: string },
): Promise<boolean> {
  if (run.requestedByUserId === userId) return true;
  if (!run.requestedByAdmin) return false;
  const properties = await accessiblePropertiesForCleaner(userId, { inventoryEnabledOnly: true });
  return properties.some((property) => property.id === run.propertyId);
}

async function assertRunAccess(scope: Scope, runId: string) {
  const run = await db.stockRun.findUnique({
    where: { id: runId },
    include: {
      property: { select: { id: true, name: true, suburb: true, clientId: true } },
      requestedBy: { select: { id: true, name: true, email: true, role: true } },
      lines: {
        include: {
          propertyStock: {
            include: {
              item: true,
            },
          },
        },
        orderBy: [{ propertyStock: { item: { category: "asc" } } }, { propertyStock: { item: { name: "asc" } } }],
      },
    },
  });
  if (!run) throw new Error("NOT_FOUND");

  if (scope.role === "ADMIN" || scope.role === "OPS_MANAGER") return run;
  if (scope.role === "CLIENT" && run.property.clientId === scope.clientId) return run;
  if (scope.role === "CLEANER" && (await cleanerMayOpenRun(scope.userId, run))) return run;

  throw new Error("FORBIDDEN");
}

function serializeRun(scope: Scope, run: Awaited<ReturnType<typeof assertRunAccess>>) {
  return {
    id: run.id,
    propertyId: run.propertyId,
    title: run.title,
    notes: run.notes,
    status: run.status,
    requestedByAdmin: run.requestedByAdmin,
    startedAt: run.startedAt,
    submittedAt: run.submittedAt,
    appliedAt: run.appliedAt,
    createdAt: run.createdAt,
    updatedAt: run.updatedAt,
    property: run.property,
    requestedBy: requesterFor(scope, run.requestedBy),
    lines: run.lines.map((line) => ({
      id: line.id,
      propertyStockId: line.propertyStockId,
      expectedOnHand: line.expectedOnHand,
      countedOnHand: line.countedOnHand,
      parLevel: line.parLevel,
      reorderThreshold: line.reorderThreshold,
      note: line.note,
      item: line.propertyStock.item,
      currentOnHand: line.propertyStock.onHand,
      currentParLevel: line.propertyStock.parLevel,
      currentReorderThreshold: line.propertyStock.reorderThreshold,
    })),
  };
}

/**
 * Which runs a list shows. The office sees every run, including scan
 * submissions from properties that are inactive or not inventory-enabled
 * (they still wait for a decision). A cleaner sees their own runs anywhere
 * (their scan submissions may be at any property) and office-requested runs
 * at the properties they work at. A client sees their properties.
 */
function runListWhere(scope: Scope, scopedPropertyIds: { in: string[] }) {
  if (scope.role === "ADMIN" || scope.role === "OPS_MANAGER") return {};
  if (scope.role === "CLEANER") {
    return {
      OR: [
        { requestedByUserId: scope.userId },
        { requestedByAdmin: true, propertyId: scopedPropertyIds },
      ],
    };
  }
  return { propertyId: scopedPropertyIds };
}

export async function listStockRuns(scope: Scope) {
  const properties = await accessibleProperties(scope);
  const propertyIds = properties.map((row) => row.id);
  const scopedPropertyIds = { in: propertyIds.length > 0 ? propertyIds : ["__missing__"] };
  const runs = await db.stockRun.findMany({
    where: runListWhere(scope, scopedPropertyIds),
    include: {
      property: { select: { id: true, name: true, suburb: true, clientId: true } },
      requestedBy: { select: { id: true, name: true, email: true, role: true } },
      _count: { select: { lines: true } },
    },
    orderBy: [{ updatedAt: "desc" }],
  });

  return {
    properties,
    canEditThresholds: canEditThresholds(scope),
    // Same rule as the approve action: ADMIN, or a manager whose inventory pack is "manage".
    canApply: await canApplyStockDirectly({ id: scope.userId, role: scope.role }),
    runs: runs.map((run) => ({ ...run, requestedBy: requesterFor(scope, run.requestedBy) })),
  };
}

export async function getStockRun(scope: Scope, runId: string) {
  const run = await assertRunAccess(scope, runId);
  return {
    ...serializeRun(scope, run),
    canEditThresholds: canEditThresholds(scope),
    // Same rule as the approve action: ADMIN, or a manager whose inventory pack is "manage".
    canApply: await canApplyStockDirectly({ id: scope.userId, role: scope.role }),
  };
}

export async function createStockRun(
  scope: Scope,
  input: { propertyId: string; title?: string | null; notes?: string | null; requestedByAdmin?: boolean }
) {
  const property = await assertPropertyAccess(scope, input.propertyId);
  const stockRows = await db.propertyStock.findMany({
    where: { propertyId: input.propertyId },
    include: { item: true },
    orderBy: [{ item: { category: "asc" } }, { item: { name: "asc" } }],
  });
  if (stockRows.length === 0) {
    throw new Error("No inventory is configured for this property.");
  }

  const run = await db.stockRun.create({
    data: {
      propertyId: input.propertyId,
      requestedByUserId: scope.userId,
      requestedByAdmin: input.requestedByAdmin === true,
      title:
        input.title?.trim() ||
        `Stock Count - ${property.name} - ${new Date().toLocaleDateString("en-AU")}`,
      notes: input.notes?.trim() || null,
      status: StockRunStatus.ACTIVE,
      startedAt: new Date(),
      lines: {
        create: stockRows.map((row) => ({
          propertyStockId: row.id,
          expectedOnHand: row.onHand,
          countedOnHand: row.onHand,
          parLevel: row.parLevel,
          reorderThreshold: row.reorderThreshold,
        })),
      },
    },
  });

  return getStockRun(scope, run.id);
}

export async function updateStockRun(
  scope: Scope,
  runId: string,
  input: {
    title?: string | null;
    notes?: string | null;
    status?: StockRunStatus | null;
    lines?: StockRunLineInput[];
    apply?: boolean;
  }
) {
  const run = await assertRunAccess(scope, runId);
  const allowThresholds = canEditThresholds(scope);

  if (run.status === StockRunStatus.APPLIED || run.status === StockRunStatus.DISCARDED) {
    throw new Error("Finalized stock runs are read-only.");
  }

  if (Array.isArray(input.lines) && input.lines.length > 0) {
    await db.$transaction(
      input.lines.map((line) =>
        // Scope every line write to THIS run (which the caller passed
        // assertRunAccess for). Updating by raw line.id alone let a client edit
        // another client's stock-run lines by supplying foreign ids (IDOR).
        db.stockRunLine.updateMany({
          where: { id: line.id, stockRunId: runId },
          data: {
            countedOnHand:
              line.countedOnHand == null ? undefined : Math.max(0, Number(line.countedOnHand)),
            parLevel:
              allowThresholds && line.parLevel != null ? Math.max(0, Number(line.parLevel)) : undefined,
            reorderThreshold:
              allowThresholds && line.reorderThreshold != null
                ? Math.max(0, Number(line.reorderThreshold))
                : undefined,
            note: line.note?.trim() || null,
          },
        })
      )
    );
  }

  const nextStatus = input.apply
    ? StockRunStatus.APPLIED
    : input.status && Object.values(StockRunStatus).includes(input.status)
      ? input.status
      : undefined;

  if (nextStatus === StockRunStatus.DISCARDED) {
    if (!(scope.role === "ADMIN" || scope.role === "OPS_MANAGER")) {
      throw new Error("FORBIDDEN");
    }
    await db.stockRun.update({
      where: { id: runId },
      data: {
        title: input.title?.trim() || undefined,
        notes: input.notes?.trim() || null,
        status: StockRunStatus.DISCARDED,
      },
    });
    return getStockRun(scope, runId);
  }

  if (nextStatus === StockRunStatus.APPLIED) {
    if (!(scope.role === "ADMIN" || scope.role === "OPS_MANAGER")) {
      throw new Error("FORBIDDEN");
    }

    await db.$transaction(async (tx) => {
      // Lock the run and decide on what it holds NOW: a cleaner's scan
      // submission can gain lines until this lock is taken, and a second
      // approve of the same run must not apply it twice.
      const locked = await tx.$queryRaw<Array<{ status: string }>>`
        SELECT "status"::text AS "status" FROM "StockRun" WHERE "id" = ${runId} FOR UPDATE`;
      const lockedStatus = locked[0]?.status;
      if (lockedStatus === StockRunStatus.APPLIED || lockedStatus === StockRunStatus.DISCARDED) {
        throw new Error("Finalized stock runs are read-only.");
      }
      const lines = await tx.stockRunLine.findMany({
        where: { stockRunId: runId },
        include: { propertyStock: true },
      });
      for (const line of lines) {
        const countedOnHand = Math.max(0, Number(line.countedOnHand ?? line.expectedOnHand));
        const delta = countedOnHand - Number(line.propertyStock.onHand);
        await tx.propertyStock.update({
          where: { id: line.propertyStockId },
          data: {
            onHand: countedOnHand,
            parLevel: line.parLevel ?? line.propertyStock.parLevel,
            reorderThreshold: line.reorderThreshold ?? line.propertyStock.reorderThreshold,
          },
        });
        if (delta !== 0) {
          await tx.stockTx.create({
            data: {
              propertyStockId: line.propertyStockId,
              txType: StockTxType.ADJUSTED,
              quantity: delta,
              // The line note keeps a submission's provenance ("Counted by
              // hand", "Quick scan · Remove") in the permanent ledger.
              notes: [`Applied from stock run ${run.title}`, line.note?.trim() || null]
                .filter(Boolean)
                .join(" · "),
            },
          });
        }
      }

      await tx.stockRun.update({
        where: { id: runId },
        data: {
          title: input.title?.trim() || undefined,
          notes: input.notes?.trim() || null,
          status: StockRunStatus.APPLIED,
          appliedAt: new Date(),
          submittedAt: run.submittedAt ?? new Date(),
        },
      });
    });
  } else {
    await db.stockRun.update({
      where: { id: runId },
      data: {
        title: input.title?.trim() || undefined,
        notes: input.notes?.trim() || null,
        status: nextStatus ?? undefined,
        startedAt: nextStatus === StockRunStatus.ACTIVE ? run.startedAt ?? new Date() : undefined,
        submittedAt: nextStatus === StockRunStatus.SUBMITTED ? new Date() : undefined,
      },
    });
  }

  return getStockRun(scope, runId);
}
