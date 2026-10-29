const { allowedQty } = require('./mrLineReview');
const mongoose = require('mongoose');
const { MaterialRequisition, InventoryStock, PurchaseOrder } = require('../models');
const { STATUS, MR_STATUS } = require('../../../core/config/constants');
const { escapeRegex } = require('../../../core/utils/queryBuilder');
const mrLinks = require('./mrLinks');
const ApiError = require('../../../core/utils/ApiError');

/**
 * Stock reserved for approved Job Card MRs (the global ERP rule: plan against FREE stock, never raw on-hand).
 *
 * Nothing is stored as a counter: reservations are worked out from the documents every time, the way
 * ERPNext rebuilds its Bin (reserved / ordered qty from the open documents) and plans with a running
 * "already used" total, and SAP MRP covers requirements in order:
 *
 *   on hand (stock rows) -> reserved for open Job Card MRs -> free = on hand - reserved
 *
 * Per item, open Job Card MRs (approved / partially issued) are served oldest approval first:
 *   1. goods received on an MR's OWN POs are kept for that MR first (pegged to it), until they are issued
 *   2. the rest of the stock goes to the MRs in approval order, up to what each still has to issue
 * An MR line's reservation = what it got (capped by what it still has to issue), so issuing material,
 * cancelling / closing the MR, a return to store or a stock loss all change the result by themselves.
 * Advance-purchase MRs (no Job Card) reserve nothing: their goods go to the free pool. Urgent re-order MRs
 * (from a debit note), Sales Order MRs still waiting for their Job Card and CLOSED MRs keep only what their own POs
 * delivered.
 *
 * Every outflow from usable stock keeps these reservations (assertOutflowKeepsReserved, 2026-10-24): an issue, a
 * scrap, a transfer into a held bin, an adjustment down (manual or from a count) may take only free stock (+ the
 * document's own MR line's reservation). The check runs inside the document's transaction under a per-item lock
 * (lockItems), so two outflows of the same item never both pass on the same free stock (write skew).
 * The stored InventoryStock.reservedQty counter is NOT this: it is only the Job Work reservation (reserveForJobCard)
 * and is 0 everywhere else; the ledger's "free = quantity − reservedQty" guard covers only that.
 */

const { num, round, idOf } = require('./shared');
const sameText = (a, b) => String(a || '').trim().toLowerCase() === String(b || '').trim().toLowerCase();

/** Item key of an MR / issue line: the master item when linked, else type + exact name (as Material Issue finds stock) */
const keyOf = (line) => {
  const ref = idOf(line.item);
  return ref ? `${line.itemType}:${ref}` : `${line.itemType}:name:${String(line.itemName || '').trim().toLowerCase()}`;
};
const lineKey = (mrId, index) => `${idOf(mrId)}:${index}`;

/** Which MR line a PO line belongs to (same rule as materialRequisition.service matchMrLine) */
const matchMrLine = (mr, line) => {
  const items = mr?.items || [];
  if (!line) return -1;
  const sameItem = (mrItem) => {
    if (!mrItem) return false;
    if (mrItem.item && line.item) return idOf(mrItem.item) === idOf(line.item);
    if (line.itemType && mrItem.itemType && line.itemType !== mrItem.itemType) return false;
    if (!mrItem.item && !line.item) return sameText(mrItem.itemName, line.itemName);
    return true;
  };
  if (line.mrItemId) {
    const byId = items.findIndex((mrItem) => mrItem._id && idOf(mrItem._id) === idOf(line.mrItemId));
    if (byId !== -1) return sameItem(items[byId]) ? byId : -1;
  }
  const index = line.mrItemIndex;
  const hasIndex = index !== undefined && index !== null;
  if (Number.isInteger(index) && items[index]) return sameItem(items[index]) ? index : -1;
  const byItem = line.item ? items.findIndex((mrItem) => mrItem.item && idOf(line.item) === idOf(mrItem.item)) : -1;
  if (byItem !== -1 || line.mrItemId || hasIndex) return byItem;
  return items.findIndex((mrItem) => mrItem.itemType === line.itemType && sameText(mrItem.itemName, line.itemName));
};

/** Bins whose goods are in stock but never available: quarantine, scrap, at a vendor, in transit (#48 / 2b) */
const heldLocationIds = async (session) => {
  const q = mongoose.model('InventoryLocation').find({ locationType: { $in: ['quarantine', 'scrap', 'at_vendor', 'in_transit'] } }).select('_id').lean();
  if (session) q.session(session);
  return (await q).map((l) => l._id);
};

/** Start of today in the company time zone; a lot whose expiry date is before it is expired (same rule as Material Issue) */
const todayStart = () => new Date(new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' }));
const isExpired = (row) => !!row.expiryDate && new Date(row.expiryDate) < todayStart();

/**
 * On-hand quantity per item key (2 queries at most), leaving out quarantined / held bins and expired lots (an expired
 * lot is never issued, S10: it cannot cover an MR until it is re-tested with a new expiry)
 */
const onHandByKey = async (keys, session) => {
  const onHand = new Map(keys.map((k) => [k, 0]));
  const held = await heldLocationIds(session);
  const refs = [];
  const names = [];
  keys.forEach((k) => {
    const [type, second, ...rest] = k.split(':');
    if (second === 'name') names.push({ key: k, type, name: rest.join(':') });
    else refs.push(second);
  });
  const base = {
    status: { $ne: STATUS.DELETED },
    ...(held.length ? { location: { $nin: held } } : {}),
    $and: [{ $or: [{ expiryDate: null }, { expiryDate: { $gte: todayStart() } }] }],
  };
  if (refs.length) {
    const q = InventoryStock.find({ ...base, item: { $in: refs } }).select('item itemType quantity').lean();
    if (session) q.session(session);
    (await q).forEach((s) => {
      const k = `${s.itemType}:${idOf(s.item)}`;
      if (onHand.has(k)) onHand.set(k, round(onHand.get(k) + num(s.quantity)));
    });
  }
  if (names.length) {
    const q = InventoryStock.find({
      ...base,
      $or: names.map(({ type, name }) => ({ itemType: type, itemName: { $regex: new RegExp(`^${escapeRegex(name)}$`, 'i') } })),
    }).select('itemType itemName quantity').lean();
    if (session) q.session(session);
    (await q).forEach((s) => {
      const k = `${s.itemType}:name:${String(s.itemName || '').trim().toLowerCase()}`;
      if (onHand.has(k)) onHand.set(k, round(onHand.get(k) + num(s.quantity)));
    });
  }
  return onHand;
};

/**
 * The other keys the same goods go by (2.7): an MR line without the master link reserves by type + name, and the
 * name finds master-linked rows too (onHandByKey), so a master-linked row of "Kraft" is also "paper:name:kraft"
 * stock, and the other way round. For each wanted key: the keys of the rows of the same item under the other rule.
 * At most two small aggregations (distinct item + name pairs of the stock rows).
 * @returns {Promise<Map<string, Set<string>>>} wanted key -> alias keys
 */
const aliasesOf = async (keys, session = null) => {
  const out = new Map(keys.map((k) => [k, new Set()]));
  const refKeys = keys.filter((k) => !k.includes(':name:'));
  const nameKeys = keys.filter((k) => k.includes(':name:'));
  const lower = (v) => String(v || '').trim().toLowerCase();
  const run = (match) => {
    const agg = InventoryStock.aggregate([
      { $match: { status: { $ne: STATUS.DELETED }, ...match } },
      { $group: { _id: { item: '$item', itemType: '$itemType', itemName: '$itemName' } } },
    ]);
    if (session) agg.session(session);
    return agg;
  };
  if (refKeys.length) {
    const ids = [...new Set(refKeys.map((k) => k.split(':')[1]))].filter((id) => mongoose.Types.ObjectId.isValid(id)).map((id) => new mongoose.Types.ObjectId(id));
    if (ids.length) {
      (await run({ item: { $in: ids } })).forEach(({ _id: g }) => {
        const own = `${g.itemType}:${idOf(g.item)}`;
        if (out.has(own) && g.itemName) out.get(own).add(`${g.itemType}:name:${lower(g.itemName)}`);
      });
    }
  }
  if (nameKeys.length) {
    const wanted = nameKeys.map((k) => { const [type, , ...rest] = k.split(':'); return { key: k, type, name: rest.join(':') }; });
    const rows = await run({ item: { $ne: null }, $or: wanted.map(({ type, name }) => ({ itemType: type, itemName: { $regex: new RegExp(`^\\s*${escapeRegex(name)}\\s*$`, 'i') } })) });
    rows.forEach(({ _id: g }) => {
      const own = `${g.itemType}:name:${lower(g.itemName)}`;
      if (out.has(own)) out.get(own).add(`${g.itemType}:${idOf(g.item)}`);
    });
  }
  return out;
};

/**
 * Reservations for the given item keys.
 * @param {string[]} keys - item keys (keyOf)
 * @returns {Promise<{ items: Map<string, {onHand, reserved, free, holders: Array}>, claims: Map<string, number> }>}
 *   claims: "mrId:lineIndex" -> quantity reserved for that MR line
 */
const allocate = async (keys, { session = null } = {}) => {
  const wanted = [...new Set(keys.filter(Boolean))];
  const items = new Map();
  const claims = new Map();
  if (wanted.length === 0) return { items, claims };

  // MR lines that reserve the same goods under the other key (master link vs type + name) count for this key too
  const aliases = await aliasesOf(wanted, session);
  const targetsOf = new Map(wanted.map((k) => [k, [k]]));
  aliases.forEach((set, k) => set.forEach((alias) => {
    if (!targetsOf.has(alias)) targetsOf.set(alias, []);
    if (!targetsOf.get(alias).includes(k)) targetsOf.get(alias).push(k);
  }));
  const lineKeys = [...targetsOf.keys()];
  const refIds = lineKeys.filter((k) => !k.includes(':name:')).map((k) => k.split(':')[1]);
  const nameKeys = lineKeys.filter((k) => k.includes(':name:'));
  const lineFilter = [];
  if (refIds.length) lineFilter.push({ 'items.item': { $in: refIds } });
  nameKeys.forEach((k) => {
    const [type, , ...rest] = k.split(':');
    lineFilter.push({ items: { $elemMatch: { itemType: type, itemName: { $regex: new RegExp(`^\\s*${escapeRegex(rest.join(':'))}\\s*$`, 'i') } } } });
  });

  const mrQuery = MaterialRequisition.find({
    status: { $ne: STATUS.DELETED },
    approvedAt: { $ne: null },
    // A CLOSED MR still issues what was already bought for it (MR close: "what was already ordered can still be
    // received and issued"; Material Issue accepts closed MRs): its own POs' goods stay pegged to it (step 1), it
    // gets no share of the other stock (step 2). Without it here those goods fell into the free pool and another
    // document could take them before the closed MR issued them.
    mrStatus: { $in: [MR_STATUS.APPROVED, MR_STATUS.PARTIALLY_FULFILLED, MR_STATUS.CLOSED] },
    // Job Card MRs, and Sales Order MRs still waiting for their Job Card (they keep what their POs delivered)
    $and: [{ $or: [{ jobCard: { $ne: null } }, { origin: 'sales_order' }] }, { $or: lineFilter }],
  }).select('requisitionNo approvedAt jobCard origin isReorder mrStatus items').sort({ approvedAt: 1, _id: 1 }).lean();
  if (session) mrQuery.session(session);
  const [onHand, mrs] = await Promise.all([onHandByKey(wanted, session), mrQuery]);

  // Goods received on each MR's own (not cancelled) POs, per MR line
  const received = new Map();
  if (mrs.length) {
    const poQuery = PurchaseOrder.find({
      ...mrLinks.ofMr(mrs.map((m) => m._id)),
      status: { $ne: STATUS.DELETED },
      poStatus: { $ne: 'cancelled' },
    }).select('_id materialRequisition materialRequisitions items._id items.mrItemId items.mrItemIndex items.item items.itemType items.itemName items.unit items.conversionFactor items.receivedQty items.sources').lean();
    if (session) poQuery.session(session);
    const byMr = new Map(mrs.map((m) => [idOf(m._id), m]));
    const poList = await poQuery;
    // A PO line's receivedQty also counts a QC sample destroyed on GRNs posted before QC lost that quantity: it
    // never entered stock, so it is not kept for the MR (else the MR would take other MRs' goods in its place)
    const sampleGrns = poList.length
      ? await mongoose.model('GRN').find({
        purchaseOrder: { $in: poList.map((po) => po._id) }, grnStatus: 'posted', 'items.sampleDestroyedQty': { $gt: 0 },
      }).select('purchaseOrder items.poItemId items.poItemIndex items.sampleDestroyedQty').session(session).lean()
      : [];
    const destroyed = new Map();
    sampleGrns.forEach((g) => (g.items || []).forEach((gl) => {
      if (!(num(gl.sampleDestroyedQty) > 0)) return;
      const k = `${idOf(g.purchaseOrder)}:${gl.poItemId ? idOf(gl.poItemId) : `#${gl.poItemIndex}`}`;
      destroyed.set(k, round((destroyed.get(k) || 0) + num(gl.sampleDestroyedQty)));
    }));
    poList.forEach((po) => {
      (po.items || []).forEach((line, lineIndex) => {
        const lost = (destroyed.get(`${idOf(po._id)}:${idOf(line._id)}`) || 0) + (destroyed.get(`${idOf(po._id)}:#${lineIndex}`) || 0);
        const inStock = Math.max(0, round(num(line.receivedQty) - lost));
        // A line serving several MRs: what it received is split over them in order (mrLinks)
        mrLinks.sharesOfLine(po, line, inStock).forEach((share) => {
          const mr = byMr.get(share.mrId);
          if (!mr) return;
          const index = matchMrLine(mr, mrLinks.lineForShare(line, share));
          if (index === -1) return;
          const k = lineKey(mr._id, index);
          // In the MR line's unit (the PO line may be in the item's purchase unit)
          received.set(k, round((received.get(k) || 0) + require('./uom').qtyInUnitOf(share.qty, line, mr.items[index])));
        });
      });
    });
  }

  // The part of each line its debit-note re-order MRs cover (worked out from them; the MR itself is not edited)
  const cover = await require('./reorderCover').coverOf(mrs, session);
  // Open lines per item key, in approval order
  const linesByKey = new Map(wanted.map((k) => [k, []]));
  mrs.forEach((mr) => (mr.items || []).forEach((line, index) => {
    const own = keyOf(line);
    const targets = targetsOf.get(own) || [];
    if (!targets.length) return;
    // Still to issue: the quantity less what its re-order MRs cover, less what was issued
    // The MR line counts in its own unit; stock is in the stock unit (quantity × factor, #36)
    const f = num(line.conversionFactor) || 1;
    const covered = (cover.get(idOf(mr._id)) || [])[index] || 0;
    // As the approver allowed it (rejected: nothing; approved for less: that); a line on hold keeps its reservation
    const needed = Math.max(0, (allowedQty(line) - covered) * f);
    const remaining = Math.max(0, round(needed - num(line.issuedQty) * f));
    if (remaining <= 0) return;
    // Goods received on the MR's own POs are kept for it only until they are issued. The line is covered by
    // stock for (qty − ordered) and by its POs for the ordered part; issues use the stock part first, so
    // whatever was issued beyond it came out of the received goods.
    const receivedOwn = (received.get(lineKey(mr._id, index)) || 0) * f;
    // A closed MR has no stock part any more (nothing beyond its own goods is kept for it): whatever it issued is
    // counted against its received goods, so only what it bought and did not issue yet stays pegged
    const fromStockPart = mr.mrStatus === MR_STATUS.CLOSED ? 0 : Math.max(0, needed - num(line.poQty) * f);
    const receivedIssued = Math.max(0, num(line.issuedQty) * f - fromStockPart);
    const receivedLeft = Math.max(0, round(receivedOwn - receivedIssued));
    targets.forEach((k) => linesByKey.get(k).push({ mr, index, remaining, pegged: Math.min(remaining, receivedLeft), own: k === own }));
  }));

  wanted.forEach((k) => {
    let available = Math.max(0, onHand.get(k) || 0);
    const lines = linesByKey.get(k);
    const got = new Map();
    // 1. Goods bought for an MR stay with that MR
    lines.forEach((l) => {
      const take = round(Math.min(l.pegged, available));
      got.set(l, take);
      available = round(available - take);
    });
    // 2. The rest of the stock, oldest approval first (re-order MRs and Sales Order MRs without their Job Card
    //    yet buy their full quantity: no share; a closed MR keeps only what its own POs delivered)
    lines.forEach((l) => {
      if (l.mr.isReorder || !l.mr.jobCard || l.mr.mrStatus === MR_STATUS.CLOSED) return;
      const take = round(Math.min(l.remaining - got.get(l), available));
      if (take > 0) {
        got.set(l, round(got.get(l) + take));
        available = round(available - take);
      }
    });
    const holders = [];
    lines.forEach((l) => {
      const qty = got.get(l);
      if (qty > 0) {
        // The line's claim as worked out under its own key; under an alias only when its own key was not asked
        const ck = lineKey(l.mr._id, l.index);
        if (l.own || !claims.has(ck)) claims.set(ck, qty);
        holders.push({ mrId: l.mr._id, requisitionNo: l.mr.requisitionNo, lineIndex: l.index, qty });
      }
    });
    const reserved = round(holders.reduce((s, h) => s + h.qty, 0));
    items.set(k, { onHand: onHand.get(k) || 0, reserved, free: Math.max(0, round((onHand.get(k) || 0) - reserved)), holders });
  });

  return { items, claims };
};

/** What one MR line may use: its own reservation + free stock (an MR that is not open yet: free stock only) */
const usableFor = (allocation, mrId, index, line) => {
  const item = allocation.items.get(keyOf(line)) || { onHand: 0, reserved: 0, free: 0, holders: [] };
  const reserved = mrId ? allocation.claims.get(lineKey(mrId, index)) || 0 : 0;
  // Back in the line's own unit (#36)
  const f = num(line?.conversionFactor) || 1;
  const toLine = (v) => round(num(v) / f);
  return { reserved: toLine(reserved), free: toLine(item.free), usable: toLine(reserved + item.free), onHand: toLine(item.onHand), holders: item.holders, stockUom: item.stockUom };
};

/**
 * Reservation per stock row, for the screens (S3): the stored reservedQty counter is not maintained, so the rows
 * get the DERIVED figure here. The item's reservation (allocate) is spread over its rows in the order Material
 * Issue takes them (expiry / re-test first, then oldest receipt); rows in held bins (quarantine, scrap, at a
 * vendor, in transit) are never available. Each row also carries `reservedFor` (the MRs holding the item).
 * @param {Array} rows - stock rows (documents or plain objects)
 * @returns {Promise<Array>} plain copies with reservedQty / availableQty / reservedFor set
 */
const decorateRows = async (rows = [], { session = null } = {}) => {
  const list = rows.map((r) => (r && typeof r.toObject === 'function' ? r.toObject({ virtuals: true }) : { ...r }));
  if (!list.length) return list;
  const keys = [...new Set(list.map((r) => keyOf(r)))];
  const [{ items }, heldIds] = await Promise.all([allocate(keys, { session }), heldLocationIds(session)]);
  const held = new Set(heldIds.map(String));
  const locId = (r) => (r.location && (r.location._id || r.location) ? String(r.location._id || r.location) : null);
  const isHeld = (r) => { const id = locId(r); return (!!id && held.has(id)) || isExpired(r); };
  const dateOf = (s) => (s.expiryDate ? new Date(s.expiryDate).getTime() : s.retestDate ? new Date(s.retestDate).getTime() : Infinity);
  const issueOrder = (a, b) => dateOf(a) - dateOf(b) || new Date(a.createdAt || 0) - new Date(b.createdAt || 0) || String(a._id).localeCompare(String(b._id));

  const byKey = new Map();
  list.forEach((r) => {
    const k = keyOf(r);
    if (!byKey.has(k)) byKey.set(k, []);
    byKey.get(k).push(r);
  });
  byKey.forEach((group, k) => {
    const item = items.get(k) || { reserved: 0, free: 0, holders: [] };
    let left = round(item.reserved);
    group.filter((r) => !isHeld(r)).sort(issueOrder).forEach((r) => {
      const take = round(Math.min(left, Math.max(0, num(r.quantity))));
      r.reservedQty = take;
      r.availableQty = round(Math.max(0, num(r.quantity) - take));
      left = round(left - take);
    });
    group.forEach((r) => {
      if (isHeld(r)) {
        r.reservedQty = 0;
        r.availableQty = 0;
        if (isExpired(r)) r.expired = true;
        else r.held = true;
      }
      r.reservedFor = item.holders;
    });
  });
  await withJobCardNumbers(list, session);
  return list;
};

/** The holders' Job Card numbers (JC-1001), so a screen can say which JOB the stock is kept for */
const withJobCardNumbers = async (list, session = null) => {
  const mrIds = [...new Set(list.flatMap((r) => (r.reservedFor || []).map((h) => idOf(h.mrId))))];
  // The production module may not be loaded (a narrow test, inventory alone): the MR numbers are shown then
  const models = mongoose.modelNames();
  if (!mrIds.length || !models.includes('JobCardGenerate') || !models.includes('JobSheetPreparation')) return;
  const query = MaterialRequisition.find({ _id: { $in: mrIds } }).select('jobCard')
    .populate({ path: 'jobCard', select: 'jobCardNo', populate: { path: 'jobCardNo', select: 'jobCardNo' } });
  if (session) query.session(session);
  const jobOf = new Map((await query.lean()).map((m) => [idOf(m._id), m.jobCard?.jobCardNo?.jobCardNo || null]));
  list.forEach((r) => {
    if (r.reservedFor?.length) r.reservedFor = r.reservedFor.map((h) => ({ ...h, jobCardNo: jobOf.get(idOf(h.mrId)) || null }));
  });
};

/**
 * Serialise the reservation-sensitive outflows of these items: inside the caller's transaction, bump one lock row
 * per item (InventoryLock "stock:<item key>"). Two transactions taking the same item at the same moment then
 * write-conflict: one commits, the other is retried by withTransaction and sees the first one's movement before it
 * checks free stock again. Without it two documents taking DIFFERENT lots of one item both pass (write skew) and
 * eat a third MR's reservation. Keys are taken in sorted order.
 */
const lockItems = async (keys, session) => {
  if (!session) throw new Error('lockItems needs the caller\'s transaction');
  const InventoryLock = mongoose.model('InventoryLock');
  const wanted = [...new Set(keys.filter(Boolean))];
  // The same goods under their other key too (master link vs type + name): an outflow by one key and one by the
  // other must not both pass on the same free stock
  const all = new Set(wanted);
  if (wanted.length) (await aliasesOf(wanted, session)).forEach((set) => set.forEach((k) => all.add(k)));
  for (const key of [...all].sort()) {
    try {
      // eslint-disable-next-line no-await-in-loop
      await InventoryLock.take(`stock:${key}`, session);
    } catch (error) {
      // The first lock of an item made by two requests at once: the loser retries (the row exists then)
      if (error && error.code === 11000 && typeof error.addErrorLabel === 'function') error.addErrorLabel('TransientTransactionError');
      throw error;
    }
  }
};

/**
 * Refuse an outflow that would take stock reserved for open Job Card MRs (the rule Material Issue follows, applied
 * to every other outflow: scrap, transfer into a held bin, adjustment down, an audit's adjustment, cancelling a
 * return from the floor). Call it inside the document's transaction BEFORE posting the movements.
 *
 * @param {Array} moves - [{ row, qty }]: row = the stock row the goods leave (or enter: qty < 0, a correction's
 *   increase on the same item), qty in the row's stock unit (> 0 leaves usable stock)
 * @param {Object} options
 *   session     the caller's transaction (required)
 *   documentNo  the document named in the message (ST-…, ADJ-…, ISS-…)
 *   verb        what the movement does, past tense ('scrapped', 'moved into the scrap bin', 'adjusted away')
 *   own         [{ mrId, lineIndex }]: MR lines whose own reservation this movement may use (e.g. the MR an issue's
 *               return was booked for, when that return is cancelled)
 * Rows in held bins (quarantine, scrap, at a vendor, in transit) and expired lots are never part of the reservable
 * stock, so goods leaving them pass. Lines of one item are netted (a correction may add on one row, remove on another).
 */
const assertOutflowKeepsReserved = async (moves = [], { session, documentNo = '', verb = 'taken out', own = [] } = {}) => {
  if (!session) throw new Error('assertOutflowKeepsReserved needs the caller\'s transaction');
  const list = (moves || []).filter((m) => m && m.row && Math.abs(num(m.qty)) > 1e-9);
  if (!list.length) return;
  const held = new Set((await heldLocationIds(session)).map(String));
  const locId = (r) => (r.location && (r.location._id || r.location) ? String(r.location._id || r.location) : null);
  const byKey = new Map();
  list.forEach(({ row, qty }) => {
    if ((locId(row) && held.has(locId(row))) || isExpired(row)) return;
    const k = keyOf(row);
    const entry = byKey.get(k) || { qty: 0, row };
    entry.qty = round(entry.qty + num(qty));
    byKey.set(k, entry);
  });
  const leaving = [...byKey.entries()].filter(([, e]) => e.qty > 1e-9);
  if (!leaving.length) return;
  await lockItems(leaving.map(([k]) => k), session);
  const { items } = await allocate(leaving.map(([k]) => k), { session });
  const ownKeys = new Set((own || []).filter((o) => o && o.mrId).map((o) => lineKey(o.mrId, o.lineIndex)));
  const problems = [];
  leaving.forEach(([k, { qty, row }]) => {
    const item = items.get(k) || { free: 0, reserved: 0, holders: [] };
    // What the own lines hold of THIS item key (a line may hold under an alias key, 2.7)
    const ownQty = item.holders.filter((h) => ownKeys.has(lineKey(h.mrId, h.lineIndex))).reduce((t, h) => t + num(h.qty), 0);
    const usable = round(num(item.free) + ownQty);
    if (qty <= usable + 1e-9) return;
    const others = item.holders.filter((h) => !ownKeys.has(lineKey(h.mrId, h.lineIndex)));
    // More than the item has at all (or nothing reserved): the ledger refuses it with "Not enough stock of …"
    if (!others.length || qty > num(item.onHand) + 1e-9) return;
    const unit = row.unit || row.stockUom || '';
    const keptFor = others.map((h) => `${h.requisitionNo} (${round(h.qty)} ${unit})`.replace(' )', ')')).join(', ');
    problems.push(`only ${usable} ${unit} of "${row.itemName}" can be ${verb}, ${qty} ${unit} asked: ${round(others.reduce((t, h) => t + h.qty, 0))} ${unit} is reserved for ${keptFor}`.replace(/ {2}/g, ' '));
  });
  if (problems.length) {
    throw ApiError.badRequest(`${documentNo ? `${documentNo}: ` : ''}${problems.join('; ')}. Stock kept for an open Job Card MR is not ${verb}; issue it to that MR, or reduce / close the MR first. Nothing was ${verb}.`);
  }
};

/**
 * The same check for undoing a posted document (reverseMovement of its rows): reversing an inflow takes its goods out
 * of stock again (cancelling an increase, a release from quarantine). Call it in the cancel's transaction before
 * reverseMovement. A move between usable bins nets to nothing; rows in held bins are not reservable.
 * @param {Object} target - { referenceType, referenceId }
 */
const assertReversalKeepsReserved = async (target, options = {}) => {
  const { session } = options;
  const q = mongoose.model('InventoryTransaction').find({
    referenceType: target.referenceType, referenceId: target.referenceId, isCancelled: { $ne: true }, reversalOf: null, isOpening: { $ne: true },
  }).select('inventoryStock quantity itemType itemName location unit').lean();
  if (session) q.session(session);
  const rows = await q;
  if (!rows.some((r) => num(r.quantity) > 0)) return;
  const sq = InventoryStock.find({ _id: { $in: rows.map((r) => r.inventoryStock).filter(Boolean) } }).lean();
  if (session) sq.session(session);
  const stockOf = new Map((await sq).map((r) => [idOf(r._id), r]));
  await assertOutflowKeepsReserved(rows.map((r) => ({ row: stockOf.get(idOf(r.inventoryStock)) || r, qty: num(r.quantity) })), options);
};

module.exports = {
  allocate, usableFor, keyOf, lineKey, heldLocationIds, decorateRows, lockItems, assertOutflowKeepsReserved, assertReversalKeepsReserved, isExpired, aliasesOf,
};
