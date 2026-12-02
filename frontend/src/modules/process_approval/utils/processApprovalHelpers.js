import { formatDateForDisplay as formatDate } from "../../../utils/dateHelpers";

/**
 * The status tabs of the Emboss / Foils approval lists and their reports (shared/list/StatusTabs, "pill" look):
 * Pending, Draft, Sent, and Deleted on the reports
 */
export const approvalTabs = ({ deleted = false } = {}) => [
  { key: "pending", label: "Pending", color: "#275B9B", fill: "linear-gradient(135deg, #275B9B 0%, #38B2AC 100%)" },
  { key: "draft", label: "Draft", color: "#7F56D9", fill: "linear-gradient(135deg, #7F56D9 0%, #9E77ED 100%)" },
  { key: "complete", label: "Sent", color: "#1BC5BD", fill: "linear-gradient(135deg, #1BC5BD 0%, #0BB783 100%)" },
  ...(deleted ? [{ key: "deleted", label: "Deleted", color: "#E53E3E", fill: "linear-gradient(135deg, #E53E3E 0%, #C53030 100%)" }] : []),
];

/**
 * Extract approval date with multi-level fallback:
 * 1. correctionInformation.receivedApprovalDate
 * 2. plateTimestamps.approvalRejectionDate
 * 3. updatedAt (only if status is complete/done)
 */
export const getApprovalDate = (row) => {
  if (!row) return "-";
  
  const statusStr = (row.foilsStatus || row.embossStatus || row.dieDrawingStatus || row.plateStatus || "").toLowerCase();
  const isComplete = ["complete", "done", "approved"].includes(statusStr);

  const dateVal =
    row.correctionInformation?.receivedApprovalDate ||
    row.plateTimestamps?.approvalRejectionDate ||
    (isComplete ? row.updatedAt : null);

  return formatDate(dateVal) || "-";
};

/**
 * Extract UPS for Foils, Emboss, or DieDrawing
 */
export const getProductUps = (row, moduleType = "foils") => {
  if (!row) return "-";
  const validVal = (v) => v !== undefined && v !== null && v !== "" && v !== 0 && v !== "0" && v !== "-";

  if (row?.mode === "repeat") {
    if (moduleType === "foils") {
      if (validVal(row?.upsFoilsFront)) return row.upsFoilsFront;
      if (validVal(row?.upsFoilsBack)) return row.upsFoilsBack;
    } else if (moduleType === "emboss") {
      if (validVal(row?.upsEmboss)) return row.upsEmboss;
    }
    if (validVal(row?.ups)) return row.ups;
  }

  const j = row?.jobCardNo;
  if (j && typeof j === 'object') {
    const targetProdId = typeof row.productId === 'object' ? row.productId?._id : row.productId;
    const targetArtId = typeof row.artWorkId === 'object' ? row.artWorkId?._id : row.artWorkId;
    const targetSobNo = typeof row.artWorkId === 'object' ? row.artWorkId?.sobNo : row.sobNo;
    const targetProdName = typeof row.productId === 'object' ? row.productId?.productName : row.productName;

    const details = j?.artWorkDetails || [];
    const extractFromDetail = (d) => {
      if (!d) return null;
      if (validVal(d.ups)) return d.ups;
      if (Array.isArray(d.artWorkBatches)) {
        for (const b of d.artWorkBatches) {
          if (validVal(b?.ups)) return b.ups;
        }
      }
      if (Array.isArray(d.batches)) {
        for (const b of d.batches) {
          if (validVal(b?.ups)) return b.ups;
        }
      }
      if (Array.isArray(d.batchDetails)) {
        for (const b of d.batchDetails) {
          if (validVal(b?.ups)) return b.ups;
        }
      }
      if (validVal(d.noOfUps)) return d.noOfUps;
      if (validVal(d.upsQuantity)) return d.upsQuantity;
      return null;
    };

    const matchedDetail = details.find((d) => {
      const dProdId = typeof d.productId === 'object' ? d.productId?._id : d.productId;
      const dArtId = typeof d.artWorkId === 'object' ? d.artWorkId?._id : d.artWorkId;
      if (targetProdId && dProdId && String(dProdId) === String(targetProdId)) return true;
      if (targetArtId && dArtId && String(dArtId) === String(targetArtId)) return true;
      if (targetSobNo && (d.sobNo === targetSobNo || d.salesOrderBookingId?.sobNo === targetSobNo)) return true;
      if (targetProdName && (d.productName === targetProdName || d.productId?.productName === targetProdName)) return true;
      return false;
    });

    const matchedUps = extractFromDetail(matchedDetail);
    if (matchedUps) return matchedUps;

    for (const d of details) {
      const u = extractFromDetail(d);
      if (u) return u;
    }

    const artWorks = Array.isArray(j?.artWork) ? j.artWork : [];
    for (const aw of artWorks) {
      if (validVal(aw?.ups)) return aw.ups;
      if (validVal(aw?.noOfUps)) return aw.noOfUps;
      if (Array.isArray(aw?.artWorkBatches)) {
        for (const b of aw.artWorkBatches) {
          if (validVal(b?.ups)) return b.ups;
        }
      }
    }

    if (validVal(j?.ups)) return j.ups;
  }

  return "-";
};
