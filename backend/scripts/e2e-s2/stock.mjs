/**
 * Phase S2 stock: the browser tests' control endpoints of the stock area (main:backend/scripts/e2e-server.js, same body and
 * answer, ids as 24-hex legacy ids), on the platform's services, as the seeded Super Admin:
 *   POST /seed-stock      { itemName, quantity, rate, unit = 'Kg', batchNumber = 'E2E1', itemType = 'other' } → { id }
 *                         opening stock in the session's bin through the ledger (an opening posting), the item of that
 *                         type and name made in the item master when it is not there; id: the stock row (lot) id
 *   POST /seed-item-stock { item, itemName, quantity, rate, unit = 'Sheets', batchNumber = 'OPEN1' } → { id }
 *                         the same for a master item (its legacy id: the paper / ink item)
 *   POST /seed-bin        { locationType = 'warehouse' } → { id, name }: another storage location at the session's
 *                         plant (warehouse / receiving → store, quarantine, production, scrap, in_transit → transit)
 *   POST /set-setting     { key, value, category } → the platform setting of the same meaning, where there is one
 *                         ({ key, value, platformKey }); adjustment_approval_threshold → an approval rule for stock
 *                         adjustments with no steps up to that value; the own-work switches → { ignored, why } (owner
 *                         rule: role rights); every other key → { ignored: true, key } (SETTINGS below)
 */
export const handlers = (kit) => {
  const { requirePlatform, schema } = kit;
  const { StockLedgerService } = requirePlatform('./dist/modules/stock/stock-ledger.service.js');
  const { ItemsService } = requirePlatform('./dist/modules/masters/items.service.js');
  const { OrgService } = requirePlatform('./dist/core/org/org.service.js');
  const { SettingsService } = requirePlatform('./dist/core/settings/settings.service.js');
  const { WorkflowService } = requirePlatform('./dist/core/workflow/workflow.service.js');
  const { itemByName } = requirePlatform('./dist/compat/inventory/shared.js');
  const { lotIdOf } = requirePlatform('./dist/compat/inventory/stock/lot-id.js');
  const { KIND_OF_LOCATION_TYPE } = requirePlatform('./dist/compat/inventory/stock/old-stock.js');
  const ledger = () => kit.get(StockLedgerService);
  const itemsSvc = () => kit.get(ItemsService);
  const org = () => kit.get(OrgService);
  const settings = () => kit.get(SettingsService);
  const workflow = () => kit.get(WorkflowService);

  /** The current keys the specs set and the platform setting with the same meaning (none: ignored, with why) */
  const SETTINGS = {
    stock_aging_retest_days: 'reports.stock_aging_retest_days',
    // S5b: the receiving settings
    over_receipt_tolerance_percent: 'receiving.over_receipt_percent',
    require_batch_number: 'receiving.batch_required',
  };
  const BOOLEAN = ['receiving.batch_required'];
  /** Keys the platform answers another way (owner rules): no setting to set */
  const NOT_A_SETTING = {
    qc_allow_receiver: "owner rule 2026-10-25: the receiver's own QC is a role right (grn_qc_own), not a global switch",
    qr_allow_self_review: 'owner rule 2026-10-25: reviewing your own quotation is a role right (quotationReview_approve_own), not a global switch',
    mr_allow_self_approval: 'owner rule 2026-10-25: approving your own MR is a role right (materialRequisition_approve_own), not a global switch',
    adjustment_allow_self_approval: 'owner rule 2026-10-25: approving your own adjustment is a role right (stockAdjustment_approve_own), not a global switch',
  };
  /** The prefix of the approval rule the adjustment threshold becomes (one at a time: the one before is switched off) */
  const ADJ_RULE = 'No approval up to ';

  const opening = (ctx, who, { itemId, storageLocationId, quantity, rate, unit, batchNumber, expiryDate }) => ledger().post(ctx, {
    lines: [{ movementType: 'opening', itemId, storageLocationId, batch: String(batchNumber || ''), quantity: Number(quantity), rate: Number(rate), uom: unit, ...(expiryDate ? { expiryDate } : {}) }],
    reason: 'Opening stock for the browser tests',
  }, { actor: who });

  let bins = 0;
  return {
    'POST /seed-stock': async ({ itemName, quantity, rate, unit = 'Kg', batchNumber = 'E2E1', itemType = 'other', expiryDate } = {}) => kit.asAdmin(async (ctx, who) => {
      const storageLocationId = await kit.platformId(ctx.tx, schema.storageLocations, kit.session().bin.id, 'No bin');
      const found = await itemByName(ctx, itemType, String(itemName));
      const itemId = found ? found.id : (await itemsSvc().create(ctx, { itemType, name: String(itemName).trim(), stockUom: unit })).id;
      await opening(ctx, who, { itemId, storageLocationId, quantity, rate, unit, batchNumber, expiryDate });
      return { id: lotIdOf({ storageLocationId, itemId, batch: String(batchNumber || ''), stockType: 'unrestricted' }), item: kit.legacyId(itemId) };
    }),
    'POST /seed-item-stock': async ({ item, quantity, rate, unit = 'Sheets', batchNumber = 'OPEN1' } = {}) => kit.asAdmin(async (ctx, who) => {
      const storageLocationId = await kit.platformId(ctx.tx, schema.storageLocations, kit.session().bin.id, 'No bin');
      const itemId = await kit.platformId(ctx.tx, schema.items, typeof item === 'object' && item ? item._id : item, `No item ${item}`);
      await opening(ctx, who, { itemId, storageLocationId, quantity, rate, unit, batchNumber });
      return { id: lotIdOf({ storageLocationId, itemId, batch: String(batchNumber || ''), stockType: 'unrestricted' }) };
    }),
    'POST /seed-bin': async ({ locationType = 'warehouse' } = {}) => kit.asAdmin(async (ctx) => {
      const kind = KIND_OF_LOCATION_TYPE[locationType];
      if (!kind) throw new Error(`The platform has no storage location kind for "${locationType}"`);
      const plantId = await kit.platformId(ctx.tx, schema.plants, kit.session().org.plantId, 'No plant');
      // The current fixture's names (Test Store - A - <n>, code T-LOC-<n>); a code taken by an earlier bin: the next one
      for (;;) {
        bins += 1;
        try {
          const made = await ctx.tx.transaction((tx) => org().createStorageLocation({ ...ctx, tx }, { plantId, code: `T-LOC-${bins}`, name: `Test Store - A - ${bins}`, kind }));
          return { id: kit.legacyId(made.id), name: made.name };
        } catch (e) {
          if (!/already has a storage location/.test(String(e && e.message))) throw e;
        }
      }
    }),
    'POST /set-setting': async ({ key, value, category = 'stock' } = {}) => {
      if (NOT_A_SETTING[key]) return { ignored: true, key, category, why: NOT_A_SETTING[key] };
      // The adjustment value at or below which no approval is needed (the current app's): an approval rule for stock
      // adjustments with no steps for amounts up to it (SAP: a release strategy that releases at once below a value)
      if (key === 'adjustment_approval_threshold') {
        return kit.asAdmin(async (ctx) => {
          await ctx.tx.execute(`update approval_rules set status = 0 where doc_type = 'ADJ' and name like '${ADJ_RULE}%'`);
          const rule = await workflow().createRule(ctx, { docType: 'ADJ', name: `${ADJ_RULE}${Number(value)}`, maxAmount: Math.round((Number(value) + 0.01) * 100) / 100, steps: [] });
          return { key, value: Number(value), approvalRule: { id: kit.legacyId(rule.id), maxAmount: Number(rule.maxAmount) } };
        });
      }
      const platformKey = SETTINGS[key];
      if (!platformKey) return { ignored: true, key, category };
      const v = BOOLEAN.includes(platformKey) ? value === true || value === 'true' : Number(value);
      return kit.asAdmin(async (ctx) => {
        await settings().set(ctx, platformKey, v);
        return { key, value: (await settings().get(ctx, platformKey)).value, platformKey };
      });
    },
  };
};
