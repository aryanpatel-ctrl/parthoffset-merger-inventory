//backend/dispatch.service.js//

const BaseService = require("../../../core/services").BaseService;
const Dispatch = require("../models/dispatch.model");
const { JobSheetPreparation } = require("../../production/models");
const { SalesOrderBooking } = require("../../order/models");
const { STATUS } = require("../../../core/config/constants");
const ApiError = require("../../../core/utils/ApiError");

/**
 * Dispatch Service
 * Handles delivery challans and order dispatch balances using BaseService.
 */
class DispatchService extends BaseService {
  constructor() {
    super(Dispatch, "Dispatch", {
      // Deleted tab: deleted rows can be listed and opened (read-only), as before the merge
      showDeleted: true,
      searchFields: [
        "challanNo",
        "client",
        "poNo",
        "vehicleNo",
        "transporter",
        "lrDocketNo",
      ],
      defaultPopulate: ["createdBy"],
      softDelete: true,
    });
  }

  /**
   * Create a dispatch record with duplicate challanNo prevention
   */
  async create(data, userId = null) {
    if (data.challanNo) {
      const cleanChallan = String(data.challanNo).trim();
      const existing = await this.model.findOne({
        challanNo: { $regex: new RegExp(`^${cleanChallan}$`, "i") },
        isDeleted: { $ne: true },
      });
      if (existing) {
        throw ApiError.badRequest(`Delivery Challan "${cleanChallan}" is already saved in the system.`);
      }
    }
    return super.create(data, userId);
  }

  /**
   * Enrich dispatch lines with production quantity from JobSheetPreparation and order totalQuantity from SalesOrderBooking
   * @param {Array|Object} docs - One or more dispatch documents
   * @private
   */
  async _enrichWithJobSheetProduction(docs) {
    if (!docs) return docs;
    const isSingle = !Array.isArray(docs);
    const list = isSingle ? [docs] : docs;
    if (list.length === 0) return docs;

    const sobNos = new Set();
    const poNos = new Set();
    const batchNos = new Set();
    const productNames = new Set();

    list.forEach((item) => {
      const po = (item.poNo || "").trim();
      if (po && po !== "-") poNos.add(po);

      if (Array.isArray(item.lines)) {
        item.lines.forEach((line) => {
          const sob = (line.sobNo || "").trim();
          if (sob && sob !== "-") sobNos.add(sob);

          const batch = (line.batchNo || "").trim();
          if (batch && batch !== "-") batchNos.add(batch);

          const prod = (line.productName || item.product || "").trim();
          if (prod && prod !== "-") productNames.add(prod);
        });
      }
    });

    const sobArray = Array.from(sobNos);
    const poArray = Array.from(poNos);
    const batchArray = Array.from(batchNos);
    const prodArray = Array.from(productNames);

    if (sobArray.length === 0 && poArray.length === 0 && batchArray.length === 0 && prodArray.length === 0) {
      return docs;
    }

    const orConditions = [];
    if (sobArray.length > 0) {
      const sobRegexes = sobArray.map((s) => new RegExp(`^${s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`, "i"));
      orConditions.push({ "artWorkDetails.sobNo": { $in: sobRegexes } });
    }
    if (poArray.length > 0) {
      const poRegexes = poArray.map((p) => new RegExp(`^${p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`, "i"));
      orConditions.push({ "artWorkDetails.poNo": { $in: poRegexes } });
    }
    if (batchArray.length > 0) {
      const batchRegexes = batchArray.map((b) => new RegExp(`^${b.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`, "i"));
      orConditions.push({ "artWorkDetails.artWorkBatches.batchName": { $in: batchRegexes } });
      orConditions.push({ "artWorkDetails.artWorkBatches.batchId": { $in: batchRegexes } });
    }
    if (prodArray.length > 0) {
      const prodRegexes = prodArray.map((pr) => new RegExp(`^${pr.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`, "i"));
      orConditions.push({ "artWorkDetails.productName": { $in: prodRegexes } });
    }

    try {
      const sobRegexes = sobArray.map((s) => new RegExp(`^${s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`, "i"));
      const [jobSheets, sobs] = await Promise.all([
        orConditions.length > 0
          ? JobSheetPreparation.find({
              status: { $ne: STATUS.DELETED },
              $or: orConditions,
            })
              .select(
                "artWorkDetails.sobNo artWorkDetails.poNo artWorkDetails.productName artWorkDetails.productionQty artWorkDetails.completedProductionQty artWorkDetails.orderQuantity artWorkDetails.artWorkBatches"
              )
              .lean()
          : [],
        sobArray.length > 0
          ? SalesOrderBooking.find({
              sobNo: { $in: sobRegexes },
            })
              .select("sobNo totalQuantity orderNo product products")
              .lean()
          : [],
      ]);

      // Helper to clean and normalize strings for matching
      const norm = (str) => (str || "").trim().toLowerCase();

      // Pre-index SOB order details into Map
      const sobOrderMap = new Map();
      (sobs || []).forEach((sob) => {
        const s = norm(sob.sobNo);
        if (s && s !== "-") {
          sobOrderMap.set(s, {
            totalQuantity: sob.totalQuantity != null ? Number(sob.totalQuantity) : null,
            orderNo: sob.orderNo || null,
          });
        }
      });

      // Pre-index artwork details into specific lookup maps
      const sobProdBatchMap = new Map();
      const sobProdMap = new Map();
      const prodBatchMap = new Map();
      const sobDetailsMap = new Map();
      const prodDetailsMap = new Map();
      const poDetailsMap = new Map();
      const batchDetailsMap = new Map();

      (jobSheets || []).forEach((js) => {
        if (Array.isArray(js.artWorkDetails)) {
          js.artWorkDetails.forEach((d) => {
            if (!d) return;
            const s = norm(d.sobNo);
            const p = norm(d.poNo);
            const pr = norm(d.productName);

            if (s && s !== "-") {
              if (!sobDetailsMap.has(s)) sobDetailsMap.set(s, []);
              sobDetailsMap.get(s).push(d);
            }
            if (p && p !== "-") {
              if (!poDetailsMap.has(p)) poDetailsMap.set(p, []);
              poDetailsMap.get(p).push(d);
            }
            if (pr && pr !== "-") {
              if (!prodDetailsMap.has(pr)) prodDetailsMap.set(pr, []);
              prodDetailsMap.get(pr).push(d);
            }

            if (s && s !== "-" && pr && pr !== "-") {
              const spKey = `${s}____${pr}`;
              if (!sobProdMap.has(spKey)) sobProdMap.set(spKey, []);
              sobProdMap.get(spKey).push(d);
            }

            if (Array.isArray(d.artWorkBatches)) {
              d.artWorkBatches.forEach((b) => {
                const bName = norm(b.batchName);
                const bId = norm(b.batchId);
                const batchKeys = [bName, bId].filter((k) => k && k !== "-");

                batchKeys.forEach((bk) => {
                  if (!batchDetailsMap.has(bk)) batchDetailsMap.set(bk, []);
                  batchDetailsMap.get(bk).push(d);

                  if (pr && pr !== "-") {
                    const pbKey = `${pr}____${bk}`;
                    if (!prodBatchMap.has(pbKey)) prodBatchMap.set(pbKey, []);
                    prodBatchMap.get(pbKey).push(d);
                  }

                  if (s && s !== "-" && pr && pr !== "-") {
                    const spbKey = `${s}____${pr}____${bk}`;
                    if (!sobProdBatchMap.has(spbKey)) sobProdBatchMap.set(spbKey, []);
                    sobProdBatchMap.get(spbKey).push(d);
                  }
                });
              });
            }
          });
        }
      });

      // Match and enrich lines with priority hierarchy
      list.forEach((item) => {
        if (!Array.isArray(item.lines)) return;

        const itemPo = norm(item.poNo);

        item.lines.forEach((line) => {
          const lineSob = norm(line.sobNo);
          const lineBatch = norm(line.batchNo);
          const lineProduct = norm(line.productName || item.product);

          // Enrich original order totalQuantity and orderNo from SalesOrderBooking
          if (lineSob && sobOrderMap.has(lineSob)) {
            const sobInfo = sobOrderMap.get(lineSob);
            if (sobInfo.totalQuantity != null) {
              line.orderTotalQty = sobInfo.totalQuantity;
            }
            if (sobInfo.orderNo) {
              line.orderNo = sobInfo.orderNo;
            }
          }

          // Prioritized Candidate Lookup:
          // 1. Exact match on SOB No + Product Name + Batch No
          // 2. Match on SOB No + Product Name
          // 3. Match on Product Name + Batch No
          // 4. Match on SOB No
          // 5. Match on Product Name
          // 6. Match on Batch No
          // 7. Match on PO No
          let candidateDetails = [];
          if (lineSob && lineSob !== "-" && lineProduct && lineProduct !== "-" && lineBatch && lineBatch !== "-") {
            const spbKey = `${lineSob}____${lineProduct}____${lineBatch}`;
            if (sobProdBatchMap.has(spbKey)) candidateDetails = sobProdBatchMap.get(spbKey);
          }

          if (candidateDetails.length === 0 && lineSob && lineSob !== "-" && lineProduct && lineProduct !== "-") {
            const spKey = `${lineSob}____${lineProduct}`;
            if (sobProdMap.has(spKey)) candidateDetails = sobProdMap.get(spKey);
          }

          if (candidateDetails.length === 0 && lineProduct && lineProduct !== "-" && lineBatch && lineBatch !== "-") {
            const pbKey = `${lineProduct}____${lineBatch}`;
            if (prodBatchMap.has(pbKey)) candidateDetails = prodBatchMap.get(pbKey);
          }

          if (candidateDetails.length === 0 && lineSob && lineSob !== "-" && sobDetailsMap.has(lineSob)) {
            candidateDetails = sobDetailsMap.get(lineSob);
          }

          if (candidateDetails.length === 0 && lineProduct && lineProduct !== "-" && prodDetailsMap.has(lineProduct)) {
            candidateDetails = prodDetailsMap.get(lineProduct);
          }

          if (candidateDetails.length === 0 && lineBatch && lineBatch !== "-" && batchDetailsMap.has(lineBatch)) {
            candidateDetails = batchDetailsMap.get(lineBatch);
          }

          if (candidateDetails.length === 0 && itemPo && itemPo !== "-" && poDetailsMap.has(itemPo)) {
            candidateDetails = poDetailsMap.get(itemPo);
          }

          if (candidateDetails.length === 0) return;

          // If multiple details exist, prioritize matching product name
          let matchedDetails = candidateDetails;
          if (candidateDetails.length > 1 && lineProduct && lineProduct !== "-") {
            const productMatched = candidateDetails.filter((d) => {
              const dProd = norm(d.productName);
              return (
                dProd === lineProduct ||
                dProd.includes(lineProduct) ||
                lineProduct.includes(dProd)
              );
            });
            if (productMatched.length > 0) {
              matchedDetails = productMatched;
            }
          }

          // Fallback order total quantity from JobSheet artWorkDetails if not present from SOB
          if (line.orderTotalQty == null && matchedDetails.length > 0) {
            const foundOrderQty = matchedDetails.find((d) => d.orderQuantity != null)?.orderQuantity;
            if (foundOrderQty != null) {
              line.orderTotalQty = Number(foundOrderQty);
            }
          }

          let foundProduced = null;

          // 1. Look for batch-specific productionQty
          if (lineBatch && lineBatch !== "-") {
            for (const d of matchedDetails) {
              if (Array.isArray(d.artWorkBatches)) {
                const matchedBatch = d.artWorkBatches.find(
                  (b) =>
                    norm(b.batchName) === lineBatch ||
                    norm(b.batchId) === lineBatch
                );
                if (matchedBatch) {
                  const bProd = Number(matchedBatch.productionQty);
                  if (!isNaN(bProd) && bProd > 0) {
                    foundProduced = bProd;
                    break;
                  }
                }
              }
            }
          }

          // 2. Fallback to row-level productionQty on matched details
          if (foundProduced == null || foundProduced === 0) {
            for (const d of matchedDetails) {
              const dProd = Number(d.productionQty);
              if (!isNaN(dProd) && dProd > 0) {
                foundProduced = dProd;
                break;
              }
            }
          }

          // 3. Fallback to sum of batch-level productionQty on matched details
          if (foundProduced == null || foundProduced === 0) {
            for (const d of matchedDetails) {
              if (Array.isArray(d.artWorkBatches) && d.artWorkBatches.length > 0) {
                const totalBatchProd = d.artWorkBatches.reduce(
                  (acc, b) => acc + (Number(b.productionQty) > 0 ? Number(b.productionQty) : 0),
                  0
                );
                if (totalBatchProd > 0) {
                  foundProduced = totalBatchProd;
                  break;
                }
              }
            }
          }

          // 4. Fallback to completedProductionQty only if strictly greater than 0
          if (foundProduced == null || foundProduced === 0) {
            for (const d of matchedDetails) {
              if (Array.isArray(d.artWorkBatches) && lineBatch && lineBatch !== "-") {
                const matchedBatch = d.artWorkBatches.find(
                  (b) =>
                    norm(b.batchName) === lineBatch ||
                    norm(b.batchId) === lineBatch
                );
                if (matchedBatch && Number(matchedBatch.completedProductionQty) > 0) {
                  foundProduced = Number(matchedBatch.completedProductionQty);
                  break;
                }
              }
              if (Number(d.completedProductionQty) > 0) {
                foundProduced = Number(d.completedProductionQty);
                break;
              }
            }
          }

          if (foundProduced != null && foundProduced > 0) {
            line.produced = foundProduced;
          }
        });
      });
    } catch (err) {
      console.warn("Error enriching dispatch lines with JobSheet production quantity and SOB total quantity:", err.message);
    }

    return docs;
  }

  /**
   * Get all dispatch records with JobSheet production quantity enrichment
   */
  async getAll(query = {}, options = {}) {
    const queryWithSort = {
      sort: "-createdAt",
      ...query,
    };
    const result = await super.getAll(queryWithSort, options);
    if (result && Array.isArray(result.data)) {
      await this._enrichWithJobSheetProduction(result.data);
    }
    return result;
  }

  /**
   * Get single dispatch record with JobSheet production quantity enrichment
   */
  async getById(id, options = {}) {
    const doc = await super.getById(id, options);
    if (doc) {
      const isMongoose = typeof doc.toObject === "function";
      const plainDoc = isMongoose ? doc.toObject() : doc;
      await this._enrichWithJobSheetProduction(plainDoc);
      if (isMongoose && plainDoc.lines && Array.isArray(doc.lines)) {
        doc.lines.forEach((l, idx) => {
          if (plainDoc.lines[idx] && plainDoc.lines[idx].produced != null) {
            l.produced = plainDoc.lines[idx].produced;
          }
        });
      }
      return isMongoose ? doc : plainDoc;
    }
    return doc;
  }
}

module.exports = new DispatchService();
