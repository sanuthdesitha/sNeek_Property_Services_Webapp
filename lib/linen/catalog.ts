import "server-only";
/**
 * Linen settings and the lists the office edits: piece types with a
 * replacement price, kits, the default method and each client's method.
 * ADMIN only (the route checks the live role); every change is audited.
 */
import { Prisma } from "@prisma/client";
import { z } from "zod";
import { db } from "@/lib/db";
import {
  LINEN_MAX_SETS,
  LINEN_METHODS,
  parseLinenSettings,
  type LinenMethod,
  type LinenSettings,
} from "./model";

export const LINEN_SETTINGS_KEY = "linenSettings";

export class LinenError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

type Tx = Prisma.TransactionClient;

export async function loadLinenSettings(client: Tx | typeof db = db): Promise<LinenSettings> {
  const row = await client.appSetting.findUnique({ where: { key: LINEN_SETTINGS_KEY } });
  return parseLinenSettings(row?.value ?? null);
}

export type PieceTypeRow = {
  id: string;
  name: string;
  sizes: string | null;
  replacementCostCents: number | null;
  isActive: boolean;
};

export type KitRow = {
  id: string;
  name: string;
  isActive: boolean;
  items: { pieceTypeId: string; pieceName: string; quantity: number }[];
  bedCount: number;
};

export type ClientMethodRow = { id: string; name: string; method: LinenMethod; propertyCount: number };

export type LinenCatalog = {
  settings: LinenSettings;
  pieces: PieceTypeRow[];
  kits: KitRow[];
  clientOverrides: ClientMethodRow[];
  /** Every client, for choosing one to set differently. */
  clients: { id: string; name: string }[];
};

export async function loadPieceTypes(client: Tx | typeof db = db): Promise<PieceTypeRow[]> {
  const rows = await client.linenPieceType.findMany({ orderBy: [{ sortOrder: "asc" }, { name: "asc" }] });
  return rows.map((row) => ({
    id: row.id,
    name: row.name,
    sizes: row.sizes,
    replacementCostCents: row.replacementCostCents,
    isActive: row.isActive,
  }));
}

export async function loadKits(client: Tx | typeof db = db): Promise<KitRow[]> {
  const rows = await client.linenKit.findMany({
    orderBy: [{ sortOrder: "asc" }, { name: "asc" }],
    include: {
      items: { include: { pieceType: { select: { name: true, sortOrder: true } } } },
      _count: { select: { beds: { where: { isActive: true } } } },
    },
  });
  return rows.map((row) => ({
    id: row.id,
    name: row.name,
    isActive: row.isActive,
    bedCount: row._count.beds,
    items: [...row.items]
      .sort((a, b) => a.pieceType.sortOrder - b.pieceType.sortOrder || a.pieceType.name.localeCompare(b.pieceType.name))
      .map((item) => ({ pieceTypeId: item.pieceTypeId, pieceName: item.pieceType.name, quantity: item.quantity })),
  }));
}

export async function loadLinenCatalog(): Promise<LinenCatalog> {
  const [settings, pieces, kits, clients] = await Promise.all([
    loadLinenSettings(),
    loadPieceTypes(),
    loadKits(),
    db.client.findMany({
      where: { linenMethod: { in: [...LINEN_METHODS] } },
      select: { id: true, name: true, linenMethod: true, _count: { select: { properties: true } } },
      orderBy: { name: "asc" },
    }),
  ]);
  const everyClient = await db.client.findMany({ select: { id: true, name: true }, orderBy: { name: "asc" }, take: 1000 });
  return {
    settings,
    pieces,
    kits,
    clients: everyClient,
    clientOverrides: clients.map((client) => ({
      id: client.id,
      name: client.name,
      method: client.linenMethod as LinenMethod,
      propertyCount: client._count.properties,
    })),
  };
}

const name = z.string().trim().min(1, "Give it a name.").max(80);

export const catalogAction = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("saveDefaults"),
    defaultMethod: z.enum(LINEN_METHODS),
    defaultTargetSets: z.number().int().min(1).max(LINEN_MAX_SETS),
  }),
  z.object({
    action: z.literal("savePiece"),
    id: z.string().min(1).max(64).nullable(),
    name,
    sizes: z.string().trim().max(200).nullable(),
    replacementCostCents: z.number().int().min(0).max(10_000_000).nullable(),
    isActive: z.boolean(),
  }),
  z.object({
    action: z.literal("saveKit"),
    id: z.string().min(1).max(64).nullable(),
    name,
    isActive: z.boolean(),
    items: z
      .array(z.object({ pieceTypeId: z.string().min(1).max(64), quantity: z.number().int().min(1).max(50) }))
      .min(1, "A kit needs at least one piece.")
      .max(40)
      .refine((items) => new Set(items.map((item) => item.pieceTypeId)).size === items.length, "Each piece can be listed once."),
  }),
  z.object({
    action: z.literal("setClientMethod"),
    clientId: z.string().min(1).max(64),
    method: z.enum(LINEN_METHODS).nullable(),
  }),
]);
export type CatalogAction = z.infer<typeof catalogAction>;

function isUniqueViolation(error: unknown): boolean {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002";
}

async function audit(tx: Tx, actorId: string, action: string, entity: string, entityId: string, after: Prisma.InputJsonValue) {
  await tx.auditLog.create({ data: { userId: actorId, action, entity, entityId, after } });
}

export async function applyCatalogAction(actorId: string, input: CatalogAction): Promise<void> {
  try {
    await db.$transaction(async (tx) => {
      if (input.action === "saveDefaults") {
        const value = { defaultMethod: input.defaultMethod, defaultTargetSets: input.defaultTargetSets };
        await tx.appSetting.upsert({ where: { key: LINEN_SETTINGS_KEY }, create: { key: LINEN_SETTINGS_KEY, value }, update: { value } });
        await audit(tx, actorId, "LINEN_SETTINGS_CHANGED", "AppSetting", LINEN_SETTINGS_KEY, value);
        return;
      }
      if (input.action === "savePiece") {
        const data = { name: input.name, sizes: input.sizes || null, replacementCostCents: input.replacementCostCents, isActive: input.isActive };
        const saved = input.id
          ? await tx.linenPieceType.update({ where: { id: input.id }, data })
          : await tx.linenPieceType.create({ data: { ...data, sortOrder: await tx.linenPieceType.count() } });
        await audit(tx, actorId, "LINEN_PIECE_TYPE_SAVED", "LinenPieceType", saved.id, data);
        return;
      }
      if (input.action === "saveKit") {
        const pieces = await tx.linenPieceType.findMany({ where: { id: { in: input.items.map((item) => item.pieceTypeId) } }, select: { id: true } });
        if (pieces.length !== input.items.length) throw new LinenError(400, "One of the pieces no longer exists. Reload and try again.");
        const kit = input.id
          ? await tx.linenKit.update({ where: { id: input.id }, data: { name: input.name, isActive: input.isActive } })
          : await tx.linenKit.create({ data: { name: input.name, isActive: input.isActive, sortOrder: await tx.linenKit.count() } });
        await tx.linenKitItem.deleteMany({ where: { kitId: kit.id } });
        await tx.linenKitItem.createMany({ data: input.items.map((item) => ({ kitId: kit.id, pieceTypeId: item.pieceTypeId, quantity: item.quantity })) });
        await audit(tx, actorId, "LINEN_KIT_SAVED", "LinenKit", kit.id, { name: input.name, isActive: input.isActive, items: input.items });
        return;
      }
      const client = await tx.client.findUnique({ where: { id: input.clientId }, select: { id: true } });
      if (!client) throw new LinenError(404, "That client no longer exists.");
      await tx.client.update({ where: { id: input.clientId }, data: { linenMethod: input.method } });
      await audit(tx, actorId, "LINEN_CLIENT_METHOD_CHANGED", "Client", input.clientId, { method: input.method });
    });
  } catch (error) {
    if (error instanceof LinenError) throw error;
    if (isUniqueViolation(error)) throw new LinenError(409, "That name is already used. Pick another name.");
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2025") throw new LinenError(404, "That entry no longer exists. Reload and try again.");
    throw error;
  }
}
