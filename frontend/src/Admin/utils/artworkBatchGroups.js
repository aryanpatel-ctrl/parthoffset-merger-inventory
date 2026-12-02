const DEFAULT_BATCH_KEY = "__default__";

export const ARTWORK_SELECTION_SEARCH_FIELDS = [
  "SOB ID",
  "Client Name",
  "Product Name",
  "Paper",
  "PO No",
  "Batch No",
];

export const ARTWORK_SELECTION_SEARCH_PLACEHOLDER =
  `Search by ${ARTWORK_SELECTION_SEARCH_FIELDS.join(", ")}...`;

export const normalizeBatchNameForKey = (batchName) => {
  const batch = String(batchName || "").trim();
  if (!batch || batch === "-" || batch.toLowerCase() === "n/a") {
    return DEFAULT_BATCH_KEY;
  }
  return batch;
};

export const formatBatchSelectionKey = (artWorkId, batchName, batchId = "") => {
  const id = artWorkId
    ? typeof artWorkId === "object" && artWorkId._id
      ? String(artWorkId._id)
      : String(artWorkId)
    : "";
  if (!id) return "";
  const batchKey = normalizeBatchNameForKey(batchName);
  return `${id}::${batchKey}::${batchId}`;
};

export const parseBatchSelectionKey = (key) => {
  if (!key || typeof key !== "string") return { artWorkId: "", batchName: "", batchId: "" };
  const parts = key.split("::");
  const artWorkId = parts[0] || "";
  const rawBatch = parts[1] || "";
  const batchName = rawBatch === DEFAULT_BATCH_KEY ? "" : rawBatch;
  const batchId = parts[2] || "";
  return { artWorkId, batchName, batchId };
};

const normalizeId = (id) => {
  if (!id) return null;
  if (typeof id === "object" && id._id) return String(id._id);
  return String(id);
};

export const isBatchKeyMatch = (sel, target) => {
  if (normalizeId(sel.artWorkId) !== normalizeId(target.artWorkId)) return false;
  const selNameNorm = normalizeBatchNameForKey(sel.batchName);
  const targetNameNorm = normalizeBatchNameForKey(target.batchName);
  if (selNameNorm !== targetNameNorm) return false;

  if (selNameNorm === DEFAULT_BATCH_KEY) {
    if (!sel.batchId || !target.batchId) return true;
    return String(sel.batchId) === String(target.batchId);
  }

  if (sel.batchId && target.batchId && String(sel.batchId) !== String(target.batchId)) return false;
  return true;
};

const compactSearchValues = (values) =>
  values
    .flat(Infinity)
    .filter((value) => value !== undefined && value !== null && String(value).trim() !== "")
    .map((value) => String(value).trim());

export const getArtworkSelectionSearchValues = (aw = {}, entry = null) => {
  const sob = aw.salesOrderBookingId || {};
  const orderReceived = sob.orderReceivedId || {};
  const entryBatch = entry?.batch || {};
  const batches = entry
    ? [entryBatch]
    : Array.isArray(aw.batches)
      ? aw.batches
      : [];

  const paperName =
    aw.paperType?.name ||
    aw.paperType?.paperType ||
    (typeof aw.paperType === "string" ? aw.paperType : null) ||
    sob.paperType?.name ||
    sob.paperType?.paperType ||
    (typeof sob.paperType === "string" ? sob.paperType : null) ||
    aw.paperName ||
    sob.paperName;

  return compactSearchValues([
    sob.sobNo,
    aw.sobNo,
    orderReceived.sobNo,
    sob.client?.clientName,
    aw.client?.clientName,
    sob.clientName,
    aw.clientName,
    sob.product?.productName,
    aw.product?.productName,
    sob.productName,
    aw.productName,
    paperName,
    sob.poNo,
    aw.poNo,
    orderReceived.poNo,
    entry?.batchName,
    batches.map((batch) => [
      batch?.batchName,
      batch?.batchNo,
      batch?.batchNumber,
      batch?.batchId,
    ]),
    sob.artWorkNumber,
    aw.artWorkNumber,
    aw.artWorkNo,
    aw.artworkNumber,
  ]);
};

export const buildArtworkSelectionSearchText = (aw = {}, entry = null) =>
  getArtworkSelectionSearchValues(aw, entry).join(" ").toLowerCase();

const getBatchPendingQty = (batch, aw) => {
  if (batch) {
    if (batch.calculatedPendingQty !== undefined && batch.calculatedPendingQty !== null) {
      return Number(batch.calculatedPendingQty || 0);
    }
    if (batch.pendingQty !== undefined && batch.pendingQty !== null) {
      return Number(batch.pendingQty || 0);
    }

    const qty = Number(batch.qty || batch.orderQty || batch.orderQuantity || 0);
    const produced = Math.max(
      Number(batch.completedProductionQty || 0),
      Number(batch.productionQty || 0)
    );
    return Math.max(0, qty - produced);
  }

  if (aw?.calculatedPendingQty !== undefined && aw.calculatedPendingQty !== null) {
    return Number(aw.calculatedPendingQty || 0);
  }
  if (aw?.pendingQty !== undefined && aw?.pendingQty !== null) {
    return Number(aw.pendingQty || 0);
  }
  return 0;
};

/**
 * Flat batch rows from artwork list (one row per batch).
 */
export const buildBatchEntriesFromArtworks = (artWorks = []) => {
  const entries = [];
  (artWorks || []).forEach((aw) => {
    const artWorkId = normalizeId(aw._id);
    if (!artWorkId) return;

    const batches = Array.isArray(aw.batches) && aw.batches.length > 0 ? aw.batches : [null];

    batches.forEach((batch, idx) => {
      const batchName = batch?.batchName ? String(batch.batchName).trim() : "";
      const batchQty = batch
        ? Number(batch.qty || batch.orderQty || batch.orderQuantity || 0)
        : Number(aw.totalQuantity || aw.orderQuantity || 0);

      const batchPendingNum = getBatchPendingQty(batch, aw);
      const batchPending = batchPendingNum;

      const batchQtyNum = batch
        ? Number(batch.qty || batch.orderQty || batch.orderQuantity || 0)
        : Number(aw.totalQuantity || aw.orderQuantity || 0);

      const batchId = batch ? (batch._id || batch.batchId || String(idx)) : "";

      entries.push({
        rowKey: formatBatchSelectionKey(artWorkId, batchName, batchId),
        artWorkId,
        batch,
        batchName: batchName || "-",
        batchQty: batchQtyNum > 0 ? batchQtyNum : "-",
        batchQtyNum,
        batchPending,
        batchPendingNum,
        aw,
      });
    });
  });
  return entries;
};

/**
 * Group flat batch entries by artwork (product).
 */
export const groupBatchEntriesByProduct = (entries = []) => {
  const map = new Map();
  entries.forEach((entry) => {
    const id = entry.artWorkId;
    if (!map.has(id)) {
      const aw = entry.aw;
      const sob = aw?.salesOrderBookingId || {};
      const orderReceived = sob.orderReceivedId || {};
      map.set(id, {
        artWorkId: id,
        aw,
        productName: sob.product?.productName || aw?.product?.productName || sob.productName || aw?.productName || "Unnamed product",
        artWorkNumber: sob.artWorkNumber || aw?.artWorkNumber || aw?.artWorkNo || aw?.artworkNumber || "-",
        poNo: sob.poNo || aw?.poNo || orderReceived.poNo || "-",
        sobNo: sob.sobNo || aw?.sobNo || orderReceived.sobNo || "-",
        // ERPNext's Get Sales Orders columns: the order's date, its delivery date and its delivery status
        salesOrderDate: aw?.salesOrderDate || "-",
        deliveryDate: aw?.deliveryDate || "-",
        salesOrderStatus: aw?.salesOrderStatus || "-",
        batches: [],
      });
    }
    map.get(id).batches.push(entry);
  });
  return Array.from(map.values());
};

/**
 * Filter entries (pending + search), same rules as ArtworkSelectionModal.
 */
export const filterBatchEntries = (entries, { searchTerm = "", tempSelected = [], serverSide = false } = {}) => {
  const term = searchTerm.trim().toLowerCase();


  const isKeySelected = (rowKey) => {
    if (tempSelected.includes(rowKey)) return true;
    const target = parseBatchSelectionKey(rowKey);
    return tempSelected.some((selKey) => {
      const sel = parseBatchSelectionKey(selKey);
      return isBatchKeyMatch(sel, target);
    });
  };

  return entries.filter((entry) => {
    const { aw, batchPending, rowKey } = entry;
    const isSelected = isKeySelected(rowKey);

     if (!serverSide && aw.status !== 1 && !isSelected) return false;

    const pendingQtyValue =
      batchPending !== undefined && batchPending !== null
        ? batchPending
        : aw.calculatedPendingQty !== undefined
          ? aw.calculatedPendingQty
          : aw.pendingQty;

    const hasPendingQty = pendingQtyValue !== undefined && pendingQtyValue !== null;
    if (hasPendingQty && Number(pendingQtyValue) <= 0 && !isSelected) return false;

    return buildArtworkSelectionSearchText(aw, entry).includes(term);
  });
};

export const batchesToSelectionKeys = (selectedArtWorkBatches = []) =>
  (selectedArtWorkBatches || [])
    .map((item) => {
      const bId = item.batchId || item._id || "";
      return formatBatchSelectionKey(item.artWorkId, item.batchName, bId);
    })
    .filter(Boolean);

export const selectionKeysToBatches = (keys = []) =>
  keys.map(parseBatchSelectionKey).filter((b) => b.artWorkId);

/** Count all batches on artwork (includes zero-pending batches hidden from the list). */
export const getArtworkBatchCount = (group) => {
  const aw = group?.aw;
  if (Array.isArray(aw?.batches) && aw.batches.length > 0) return aw.batches.length;
  return group?.batches?.length || 0;
};

/**
 * Parent-row totals in artwork picker.
 * - Batch Qty: sum of ALL batches on the artwork (does not change when filtering/selecting).
 * - Pending Qty: sum of pending for checked (visible) batch rows only.
 */
export const computeGroupQtyTotals = (group, selectedKeys = []) => {
  const aw = group?.aw;
  const visibleEntries = group?.batches || [];

  let totalBatchQty = 0;
  if (Array.isArray(aw?.batches) && aw.batches.length > 0) {
    totalBatchQty = aw.batches.reduce(
      (sum, b) => sum + Number(b.qty || b.orderQty || b.orderQuantity || 0),
      0
    );
  } else {
    totalBatchQty = visibleEntries.reduce(
      (sum, entry) => sum + (Number(entry.batchQtyNum) || 0),
      0
    );
  }

  const isKeySelectedHelper = (rowKey) => {
    if (selectedKeys.includes(rowKey)) return true;
    const target = parseBatchSelectionKey(rowKey);
    return selectedKeys.some((selKey) => {
      const sel = parseBatchSelectionKey(selKey);
      return isBatchKeyMatch(sel, target);
    });
  };

  const selectedPendingQty = visibleEntries
    .filter((entry) => isKeySelectedHelper(entry.rowKey))
    .reduce((sum, entry) => sum + (Number(entry.batchPendingNum) || 0), 0);

  let totalPendingQty = 0;
  if (Array.isArray(aw?.batches) && aw.batches.length > 0) {
    totalPendingQty = aw.batches.reduce((sum, b) => {
      return sum + (getBatchPendingQty(b, aw) || 0);
    }, 0);
  } else {
    totalPendingQty = visibleEntries.reduce(
      (sum, entry) => sum + (Number(entry.batchPendingNum) || 0),
      0
    );
  }

  return { totalBatchQty, totalPendingQty, selectedPendingQty };
};

export const buildSelectionPayload = (selectedKeys = [], batchEntries = []) => {
  const entryByKey = new Map();
  if (Array.isArray(batchEntries)) {
    batchEntries.forEach((e) => {
      if (e?.rowKey) entryByKey.set(e.rowKey, e);
    });
  }

  const selectedBatches = (selectedKeys || []).map((key) => {
    const b = parseBatchSelectionKey(key);
    let match = entryByKey.get(key);
    if (!match && Array.isArray(batchEntries)) {
      match = batchEntries.find((entry) => {
        if (normalizeId(entry.artWorkId) !== normalizeId(b.artWorkId)) return false;
        const eBatchName = normalizeBatchNameForKey(entry.batchName);
        const bBatchName = normalizeBatchNameForKey(b.batchName);
        if (eBatchName !== bBatchName) return false;
        if (b.batchId && entry.batchId && String(b.batchId) !== String(entry.batchId)) return false;
        return true;
      });
    }
    if (match) {
      return {
        ...b,
        pendingQty: match.batchPendingNum,
        calculatedPendingQty: match.batchPendingNum,
        qty: match.batchQtyNum,
        orderQty: match.batchPendingNum,
        ups: match.batch?.ups,
        aw: match.aw,
      };
    }
    return b;
  }).filter((b) => b.artWorkId);

  const artworkIds = Array.from(new Set(selectedBatches.map((b) => b.artWorkId)));
  return { artworkIds, selectedBatches };
};
