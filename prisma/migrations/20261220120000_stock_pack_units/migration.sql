-- Pack units for five default stock items (owner decision 2026-12-20).
--
-- Coffee capsules, tea bags and the three bin bag sizes were counted in
-- singles. They are now counted in unopened packs. Pack sizes given by the
-- owner, the same at every property:
--   DEF-COFFEECAPS  capsule -> box   24
--   DEF-TEABAG      bag     -> box   100
--   DEF-BINBAG-S    bag     -> roll  30
--   DEF-BINBAG-M    bag     -> roll  30
--   DEF-BINBAG-L    bag     -> roll  20
--
-- Data only, no schema change. One statement, so it applies whole or not at
-- all. An item is converted only while its unit is still the old default, so
-- an item the office already renamed is left alone and a second run changes
-- nothing. On a database with no default items yet it does nothing.
--
-- What is converted, per item:
--   * PropertyStock: on-hand is divided by the pack size (exact, 4 decimals;
--     30 capsules become 1.25 boxes, nothing is rounded away). Par and reorder
--     levels are divided and rounded up to whole packs, at least 1 when they
--     were above 0, and reorder never above par. Each changed on-hand writes
--     an ADJUSTED ledger row saying what it was.
--   * Stock runs not yet applied or discarded: their lines, same rules.
--   * Stock count answers waiting for approval: count and previous on-hand.
--   * Open urgent stock needs: observed count (exact), quantity to buy
--     (rounded up to whole packs).
--   * Shopping run lines of runs not yet submitted: planned quantity rounded
--     up, purchased quantity exact, unit cost multiplied.
--   * Held stock still with a holder, and its deliveries: quantities divided,
--     unit cost multiplied.
--   * The saved unit cost of the item: multiplied.
--   * Barcodes: a scan stands for whole packs; a pack size below one pack
--     becomes 1.
-- Left as recorded: past ledger rows, applied counts, submitted shopping
-- runs, delivered or written-off holdings. They stay in the unit of their day.
DO $$
DECLARE
  conv RECORD;
BEGIN
  FOR conv IN
    SELECT i."id" AS item_id, m.from_unit, m.to_unit, m.pack::double precision AS pack
    FROM (VALUES
      ('DEF-COFFEECAPS', 'capsule', 'box', 24),
      ('DEF-TEABAG', 'bag', 'box', 100),
      ('DEF-BINBAG-S', 'bag', 'roll', 30),
      ('DEF-BINBAG-M', 'bag', 'roll', 30),
      ('DEF-BINBAG-L', 'bag', 'roll', 20)
    ) AS m(sku, from_unit, to_unit, pack)
    JOIN "InventoryItem" i ON i."sku" = m.sku AND i."unit" = m.from_unit
  LOOP
    -- Ledger rows first, while the old on-hand is still there.
    INSERT INTO "StockTx" ("id", "propertyStockId", "txType", "quantity", "notes", "createdAt")
    SELECT
      'packunit-' || ps."id",
      ps."id",
      'ADJUSTED'::"StockTxType",
      ROUND((ps."onHand" / conv.pack)::numeric, 4)::double precision - ps."onHand",
      'Unit changed from ' || conv.from_unit || ' to ' || conv.to_unit || ' (' || conv.pack::text || ' a ' || conv.to_unit || '): '
        || ps."onHand"::text || ' ' || conv.from_unit || ' is now '
        || ROUND((ps."onHand" / conv.pack)::numeric, 4)::double precision::text || ' ' || conv.to_unit || '.',
      NOW()
    FROM "PropertyStock" ps
    WHERE ps."itemId" = conv.item_id AND ps."onHand" <> 0
    ON CONFLICT ("id") DO NOTHING;

    UPDATE "PropertyStock" ps
    SET
      "onHand" = ROUND((ps."onHand" / conv.pack)::numeric, 4)::double precision,
      "parLevel" = n.par,
      "reorderThreshold" = CASE
        WHEN ps."reorderThreshold" <= 0 THEN ps."reorderThreshold"
        WHEN n.par > 0 THEN LEAST(GREATEST(1, CEIL(ps."reorderThreshold" / conv.pack)), n.par)
        ELSE GREATEST(1, CEIL(ps."reorderThreshold" / conv.pack))
      END,
      "updatedAt" = NOW()
    FROM (
      SELECT "id", CASE WHEN "parLevel" > 0 THEN GREATEST(1, CEIL("parLevel" / conv.pack)) ELSE "parLevel" END AS par
      FROM "PropertyStock" WHERE "itemId" = conv.item_id
    ) n
    WHERE ps."id" = n."id";

    UPDATE "StockRunLine" l
    SET
      "expectedOnHand" = ROUND((l."expectedOnHand" / conv.pack)::numeric, 4)::double precision,
      "countedOnHand" = CASE WHEN l."countedOnHand" IS NULL THEN NULL ELSE ROUND((l."countedOnHand" / conv.pack)::numeric, 4)::double precision END,
      "parLevel" = CASE WHEN l."parLevel" IS NULL OR l."parLevel" <= 0 THEN l."parLevel" ELSE GREATEST(1, CEIL(l."parLevel" / conv.pack)) END,
      "reorderThreshold" = CASE WHEN l."reorderThreshold" IS NULL OR l."reorderThreshold" <= 0 THEN l."reorderThreshold" ELSE GREATEST(1, CEIL(l."reorderThreshold" / conv.pack)) END,
      "updatedAt" = NOW()
    FROM "StockRun" r, "PropertyStock" ps
    WHERE l."stockRunId" = r."id" AND l."propertyStockId" = ps."id"
      AND ps."itemId" = conv.item_id
      AND r."status" IN ('DRAFT', 'ACTIVE', 'SUBMITTED');

    UPDATE "StockCountObservation" o
    SET
      "count" = ROUND((o."count" / conv.pack)::numeric, 4)::double precision,
      "previousOnHand" = CASE WHEN o."previousOnHand" IS NULL THEN NULL ELSE ROUND((o."previousOnHand" / conv.pack)::numeric, 4)::double precision END,
      "unit" = conv.to_unit,
      "updatedAt" = NOW()
    WHERE o."itemId" = conv.item_id AND o."status" IN ('PENDING', 'NEEDS_REVIEW');

    UPDATE "UrgentStockNeed" u
    SET
      "observedCount" = CASE WHEN u."observedCount" IS NULL THEN NULL ELSE ROUND((u."observedCount" / conv.pack)::numeric, 4)::double precision END,
      "purchaseQuantity" = CASE WHEN u."purchaseQuantity" IS NULL OR u."purchaseQuantity" <= 0 THEN u."purchaseQuantity" ELSE GREATEST(1, CEIL(u."purchaseQuantity" / conv.pack)) END,
      "unit" = conv.to_unit
    WHERE u."itemId" = conv.item_id AND u."stage" NOT IN ('PROPERTY_CONFIRMED', 'ADMIN_RESOLVED');

    UPDATE "ShoppingRunLine" l
    SET
      "plannedQty" = CASE WHEN l."plannedQty" <= 0 THEN l."plannedQty" ELSE GREATEST(1, CEIL(l."plannedQty" / conv.pack)) END,
      "purchasedQty" = ROUND((l."purchasedQty" / conv.pack)::numeric, 4)::double precision,
      "unitCost" = CASE WHEN l."unitCost" IS NULL THEN NULL ELSE ROUND((l."unitCost" * conv.pack)::numeric, 4)::double precision END,
      "unit" = conv.to_unit,
      "updatedAt" = NOW()
    FROM "ShoppingRun" r
    WHERE l."shoppingRunId" = r."id" AND l."itemId" = conv.item_id
      AND l."unit" = conv.from_unit
      AND r."status" IN ('DRAFT', 'ACTIVE');

    UPDATE "HeldStockDelivery" d
    SET "quantity" = ROUND((d."quantity" / conv.pack)::numeric, 4)::double precision
    FROM "HeldStock" h
    WHERE d."heldStockId" = h."id" AND h."itemId" = conv.item_id AND h."status" = 'HELD';

    UPDATE "HeldStock" h
    SET
      "quantity" = ROUND((h."quantity" / conv.pack)::numeric, 4)::double precision,
      "originalQty" = ROUND((h."originalQty" / conv.pack)::numeric, 4)::double precision,
      "unitCostAud" = CASE WHEN h."unitCostAud" IS NULL THEN NULL ELSE ROUND((h."unitCostAud" * conv.pack)::numeric, 4)::double precision END,
      "updatedAt" = NOW()
    WHERE h."itemId" = conv.item_id AND h."status" = 'HELD';

    UPDATE "AppSetting" s
    SET
      "value" = jsonb_set(s."value"::jsonb, ARRAY[conv.item_id], to_jsonb(ROUND(((s."value"::jsonb ->> conv.item_id)::numeric * conv.pack::numeric), 4))),
      "updatedAt" = NOW()
    WHERE s."key" = 'inventory_unit_costs_v1'
      AND jsonb_typeof(s."value"::jsonb) = 'object'
      AND jsonb_typeof(s."value"::jsonb -> conv.item_id) = 'number';

    UPDATE "ItemBarcode" b
    SET
      "packSize" = CASE WHEN b."packSize" >= conv.pack THEN ROUND((b."packSize" / conv.pack)::numeric, 4)::double precision ELSE 1 END,
      "updatedAt" = NOW()
    WHERE b."itemId" = conv.item_id;

    UPDATE "InventoryItem" SET "unit" = conv.to_unit, "updatedAt" = NOW() WHERE "id" = conv.item_id;
  END LOOP;
END $$;
