/**
 * Linen tracking (brief feature 4, 2026-12-20): the pure rules. No server
 * imports, so the screens and the services share one definition.
 *
 * Two methods, chosen per property, else per client, else the default in
 * settings. Kits, pieces and prices are rows the office edits; only the two
 * method keys and the reason keys live here, because each one is a behaviour.
 */
import { z } from "zod";

export const LINEN_METHODS = ["KIT", "PIECE_COUNT"] as const;
export type LinenMethod = (typeof LINEN_METHODS)[number];

export const LINEN_METHOD_LABEL: Record<LinenMethod, string> = {
  KIT: "Kit",
  PIECE_COUNT: "Piece count",
};

export const LINEN_METHOD_HINT: Record<LinenMethod, string> = {
  KIT: "One bag is one bed's set. Cleaners report only a short kit.",
  PIECE_COUNT: "Cleaner and laundry both count every piece.",
};

export function isLinenMethod(value: unknown): value is LinenMethod {
  return typeof value === "string" && (LINEN_METHODS as readonly string[]).includes(value);
}

export type LinenMethodSource = "PROPERTY" | "CLIENT" | "DEFAULT";
export type ResolvedLinenMethod = { method: LinenMethod; source: LinenMethodSource };

/** Property beats client; client beats the default. An unreadable value is skipped, never guessed. */
export function resolveLinenMethod(input: {
  propertyMethod: string | null | undefined;
  clientMethod: string | null | undefined;
  defaultMethod: LinenMethod;
}): ResolvedLinenMethod {
  if (isLinenMethod(input.propertyMethod)) return { method: input.propertyMethod, source: "PROPERTY" };
  if (isLinenMethod(input.clientMethod)) return { method: input.clientMethod, source: "CLIENT" };
  return { method: input.defaultMethod, source: "DEFAULT" };
}

/** What a cleaner may report on the job. */
export const LINEN_REPORT_REASONS = ["NOT_THERE", "STAINED", "TORN"] as const;
export type LinenReportReason = (typeof LINEN_REPORT_REASONS)[number];
export const LINEN_REPORT_REASON_LABEL: Record<LinenReportReason, string> = {
  NOT_THERE: "Not there",
  STAINED: "Stained",
  TORN: "Torn",
};

/** Why the office takes a piece out of a property's sets. */
export const LINEN_WRITE_OFF_REASONS = ["STAINED", "TORN", "LOST"] as const;
export type LinenWriteOffReason = (typeof LINEN_WRITE_OFF_REASONS)[number];
export const LINEN_WRITE_OFF_REASON_LABEL: Record<LinenWriteOffReason, string> = {
  STAINED: "Stained",
  TORN: "Torn",
  LOST: "Lost",
};

export function writeOffReasonForReport(reason: LinenReportReason): LinenWriteOffReason {
  return reason === "NOT_THERE" ? "LOST" : reason;
}

export const LINEN_COUNT_STAGES = ["CLEANER_PACKED", "LAUNDRY_RECEIVED", "LAUNDRY_RETURNED"] as const;
export type LinenCountStage = (typeof LINEN_COUNT_STAGES)[number];
export const LINEN_COUNT_STAGE_LABEL: Record<LinenCountStage, string> = {
  CLEANER_PACKED: "Cleaner packed",
  LAUNDRY_RECEIVED: "Laundry received",
  LAUNDRY_RETURNED: "Laundry sent back",
};

/** The stage a count is compared with. The cleaner's count has nothing before it. */
export function stageComparedWith(stage: LinenCountStage): LinenCountStage | null {
  if (stage === "LAUNDRY_RECEIVED") return "CLEANER_PACKED";
  if (stage === "LAUNDRY_RETURNED") return "LAUNDRY_RECEIVED";
  return null;
}

export const LINEN_MAX_PIECES_PER_LINE = 500;
export const LINEN_MAX_SETS = 20;

export type PieceCountLine = { pieceTypeId: string; name: string; count: number };

export const pieceCountLinesInput = z
  .array(
    z.object({
      pieceTypeId: z.string().trim().min(1).max(64),
      count: z.number().int().min(0).max(LINEN_MAX_PIECES_PER_LINE),
    }),
  )
  .min(1)
  .max(60)
  .refine((lines) => new Set(lines.map((line) => line.pieceTypeId)).size === lines.length, "Each piece can be counted once.");

export function totalPieces(lines: readonly { count: number }[]): number {
  return lines.reduce((sum, line) => sum + line.count, 0);
}

export type PieceDifference = { pieceTypeId: string; name: string; expected: number; actual: number };

/** Pieces whose count differs between two stages. A piece missing from one side counts as 0 there. */
export function pieceDifferences(expected: readonly PieceCountLine[], actual: readonly PieceCountLine[]): PieceDifference[] {
  const names = new Map<string, string>();
  const before = new Map<string, number>();
  const after = new Map<string, number>();
  for (const line of expected) {
    names.set(line.pieceTypeId, line.name);
    before.set(line.pieceTypeId, line.count);
  }
  for (const line of actual) {
    names.set(line.pieceTypeId, line.name);
    after.set(line.pieceTypeId, line.count);
  }
  const differences: PieceDifference[] = [];
  for (const [pieceTypeId, name] of Array.from(names)) {
    const expectedCount = before.get(pieceTypeId) ?? 0;
    const actualCount = after.get(pieceTypeId) ?? 0;
    if (expectedCount !== actualCount) differences.push({ pieceTypeId, name, expected: expectedCount, actual: actualCount });
  }
  return differences;
}

export type KitLine = { pieceTypeId: string; quantity: number };
export type WrittenOffLine = { pieceTypeId: string; quantity: number };

/**
 * Complete sets a bed can no longer make after these write-offs: the piece
 * that runs out first decides. Pieces that are not in the kit change nothing.
 */
export function setsLostToWriteOffs(kit: readonly KitLine[], writeOffs: readonly WrittenOffLine[]): number {
  const gone = new Map<string, number>();
  for (const line of writeOffs) gone.set(line.pieceTypeId, (gone.get(line.pieceTypeId) ?? 0) + line.quantity);
  let lost = 0;
  for (const item of kit) {
    if (item.quantity <= 0) continue;
    const missing = gone.get(item.pieceTypeId) ?? 0;
    lost = Math.max(lost, Math.ceil(missing / item.quantity));
  }
  return lost;
}

export type BedLevel = "NOT_COUNTED" | "SHORT" | "LOW" | "ENOUGH";

export const BED_LEVEL_LABEL: Record<BedLevel, string> = {
  NOT_COUNTED: "Not counted",
  SHORT: "No clean set",
  LOW: "Low",
  ENOUGH: "Enough",
};

export type BedStanding = {
  level: BedLevel;
  /** Complete sets held now: the counted number less sets lost to later write-offs. Null when never counted. */
  setsNow: number | null;
  /** Bags for this bed that are out and not scanned back. */
  atLaundry: number;
  /** Clean sets on site beside the one on the bed. Null when never counted. */
  cleanOnSite: number | null;
};

/**
 * Where a bed stands. One set is on the bed; sets in bags that are out are at
 * the laundry; the rest are clean on site. With none clean on site the next
 * clean has nothing to put on the bed, so that is SHORT; under target is LOW.
 * A bed nobody has counted is NOT_COUNTED: no warning is invented for it.
 */
export function bedStanding(input: {
  targetSets: number;
  setsHeld: number | null;
  setsLostSinceCount: number;
  atLaundry: number;
}): BedStanding {
  const atLaundry = Math.max(0, input.atLaundry);
  if (input.setsHeld === null) return { level: "NOT_COUNTED", setsNow: null, atLaundry, cleanOnSite: null };
  const setsNow = Math.max(0, input.setsHeld - Math.max(0, input.setsLostSinceCount));
  const cleanOnSite = Math.max(0, setsNow - atLaundry - 1);
  const level: BedLevel = cleanOnSite === 0 ? "SHORT" : setsNow < input.targetSets ? "LOW" : "ENOUGH";
  return { level, setsNow, atLaundry, cleanOnSite };
}

export type CostedLine = { quantity: number; unitCostCents: number | null };
export type CostTotal = {
  /** Sum of the lines whose price was known. */
  knownCents: number;
  /** Pieces whose price was not known when written off; left out of the sum, never counted as zero. */
  unknownPieces: number;
  pieces: number;
};

export function costTotal(lines: readonly CostedLine[]): CostTotal {
  let knownCents = 0;
  let unknownPieces = 0;
  let pieces = 0;
  for (const line of lines) {
    pieces += line.quantity;
    if (line.unitCostCents === null) unknownPieces += line.quantity;
    else knownCents += line.quantity * line.unitCostCents;
  }
  return { knownCents, unknownPieces, pieces };
}

const AUD = new Intl.NumberFormat("en-AU", { style: "currency", currency: "AUD" });

export function formatCents(cents: number): string {
  return AUD.format(cents / 100);
}

/** "$42.00", "$42.00 + 2 not priced", or "Not known" when nothing had a price. */
export function costInWords(total: CostTotal): string {
  if (total.pieces === 0) return formatCents(0);
  if (total.unknownPieces === total.pieces) return "Not known";
  if (total.unknownPieces === 0) return formatCents(total.knownCents);
  return `${formatCents(total.knownCents)} + ${total.unknownPieces} not priced`;
}

/** Dollars typed by the office ("12", "12.5", "12.50") to whole cents; null for empty; undefined when it is not a price. */
export function parsePriceToCents(text: string): number | null | undefined {
  const trimmed = text.trim().replace(/^\$/, "");
  if (!trimmed) return null;
  if (!/^\d{1,5}(\.\d{1,2})?$/.test(trimmed)) return undefined;
  const [dollars, cents = ""] = trimmed.split(".");
  return Number(dollars) * 100 + Number(cents.padEnd(2, "0"));
}

export type LinenSettings = { defaultMethod: LinenMethod; defaultTargetSets: number };
export const DEFAULT_LINEN_SETTINGS: LinenSettings = { defaultMethod: "KIT", defaultTargetSets: 3 };

export function parseLinenSettings(raw: unknown): LinenSettings {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return DEFAULT_LINEN_SETTINGS;
  const value = raw as Record<string, unknown>;
  const target = value.defaultTargetSets;
  return {
    defaultMethod: isLinenMethod(value.defaultMethod) ? value.defaultMethod : DEFAULT_LINEN_SETTINGS.defaultMethod,
    defaultTargetSets:
      typeof target === "number" && Number.isInteger(target) && target >= 1 && target <= LINEN_MAX_SETS
        ? target
        : DEFAULT_LINEN_SETTINGS.defaultTargetSets,
  };
}
