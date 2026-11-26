

import { coatingNeedsPlate } from "../../../shared/processOptionRules";
import { useMemo } from "react";
import { createPortal } from "react-dom";
import { Box, Image, Table, Tbody, Td, Text, Th, Thead, Tr } from "@chakra-ui/react";
import defaultLogo from "../../../assets/defualtLogo.png";
import { formatDateForDisplay as formatDate } from "../../../utils/dateHelpers";
import useCompanyProfile from "../../../hooks/useCompanyProfile";

const CMYK_COLORS = { c: "#00aeef", m: "#ec008c", y: "#fff200", k: "#231f20" };

const isRelevantNvzOption = (option) => {
  const normalized = String(option || "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
  if (!normalized || normalized === "-" || normalized === "not selected" || normalized === "no") {
    return false;
  }
  return normalized !== "other";
};

const getRelevantNvzList = (value, otherValue) => {
  const customOther = String(otherValue || "").trim();
  const list = Array.isArray(value) ? value : (typeof value === "string" ? value.split(",") : []);
  return list
    .map((v) => String(v || "").trim())
    .filter(Boolean)
    .map((option) => {
      if (option.toLowerCase() === "other") return customOther ? `Other (${customOther})` : option;
      return option;
    })
    .filter(isRelevantNvzOption);
};

const PRINT_CSS = `
  @import url('https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700;800;900&display=swap');
  
  .jcp * { box-sizing: border-box; }
  .jcp { font-family: 'Inter', Arial, Helvetica, sans-serif; font-size: 9.5px; line-height: 1.15; color: #000000; background: #ffffff; padding: 1px 3px; }
  @media screen { .job-card-print-only.print-content { display: none !important; } }
  @media print {
    @page {
      size: A4 portrait;
      margin: 2mm 0.25in !important;
    }
    html, body {
      display: block !important;
      width: 100% !important;
      height: auto !important;
      min-height: auto !important;
      max-height: none !important;
      overflow: visible !important;
      position: static !important;
      margin: 0 !important;
      padding: 0 !important;
      background: #ffffff !important;
    }
    body > *:not(.job-card-print-only) { display: none !important; }
    .job-card-print-only.print-content, .job-card-print-only.print-content * {
      float: none !important;
    }
    .job-card-print-only.print-content {
      box-sizing: border-box !important;
      position: static !important;
      width: 100% !important;
      min-height: auto !important;
      height: auto !important;
      display: block !important;
      padding: 0 !important;
      margin: 0 !important;
      background: #ffffff !important;
      -webkit-print-color-adjust: exact !important;
      print-color-adjust: exact !important;
      overflow: visible !important;
    }
  }
  
  /* HEADER */
  .jcp-header { display: flex; align-items: center; justify-content: space-between; padding-bottom: 1px; border-bottom: 2px solid #000000; margin-bottom: 2px; }
  .jcp-header-center { flex: 1; text-align: center; }
  .jcp-jc-label { font-size: 9px; font-weight: 800; color: #111111; text-transform: uppercase; letter-spacing: 1px; display: block; margin-bottom: 1px; }
  .jcp-jc-num { font-size: 16px; font-weight: 900; color: #000000; line-height: 1; }
  .jcp-date-pill { background: transparent; border: none; border-radius: 0; padding: 0; font-size: 9px; font-weight: 800; color: #000000; display: inline-flex; align-items: center; gap: 3px; }
  
  /* SECTION HEADER */
  .jcp-sec { margin-bottom: 1.5px; }
  .jcp-sec-title-row { display: flex; align-items: center; margin-bottom: 1px; }
  .jcp-sec-icon { display: none; }
  .jcp-sec-title { color: #000000; font-size: 11px; font-weight: 900; text-transform: uppercase; letter-spacing: 0.8px; line-height: 1.1; border-bottom: 1.5px solid #000000; padding-bottom: 1px; width: 100%; }
  .jcp-sec-divider { display: none; }
  
  /* CARDS */
  .jcp-card-row { display: flex; gap: 4px; margin-bottom: 1.5px; }
  .jcp-card { flex: 1; min-width: 0; background: #ffffff; border: 1.5px solid #000000; border-radius: 4px; padding: 1px 3px; display: flex; flex-direction: column; justify-content: center; min-height: 20px; box-shadow: none; }
  .jcp-card-wide { flex: 1.5; }
  .jcp-card-size { flex: 1.8; min-width: 90px; }
  .jcp-card-blue { border-left: 2.5px solid #1a365d; }
  .jcp-card-orange { border-left: 2.5px solid #c05621; }
  .jcp-card-green { border-left: 2.5px solid #22543d; }
  .jcp-card-gray { border-left: 2.5px solid #2d3748; }
  
  .jcp-card-label { font-size: 8px; font-weight: 900; color: #2d3748; text-transform: uppercase; letter-spacing: 0.5px; margin-bottom: 1px; }
  .jcp-card-val-container { display: flex; align-items: baseline; gap: 2px; white-space: nowrap; flex-wrap: nowrap; }
  .jcp-val-lg { font-size: 11.5px; font-weight: 900; color: #000000; line-height: 1; }
  .jcp-val-sm { font-size: 9.5px; font-weight: 800; color: #111111; margin-left: 1px; }
  .jcp-val-unit { font-size: 10px; font-weight: 900; color: #000000; margin-left: 1px; }
  .jcp-val-x { font-size: 11.5px; font-weight: 900; color: #000000; margin: 0 1.5px; }
  .jcp-val-md { font-size: 9.5px; font-weight: 900; color: #000000; line-height: 1; }
  
  /* PRINT DETAILS */
  .jcp-print-card { background: #fff; border: 1.5px solid #000000; border-radius: 4px; display: flex; overflow: hidden; margin-bottom: 1.5px; box-shadow: none; }
  .jcp-print-col { flex: 1; padding: 1.5px 3px; }
  .jcp-print-col-left { border-right: 1.5px solid #000000; }
  
  .jcp-print-side-title-row { display: flex; align-items: center; justify-content: space-between; margin-bottom: 1px; }
  .jcp-print-side-title { font-size: 9.5px; font-weight: 900; color: #000000; text-transform: uppercase; letter-spacing: 0.5px; display: flex; align-items: center; gap: 4px; }
  .jcp-print-dot { width: 5px; height: 5px; border-radius: 50%; }
  .jcp-print-dot-blue { background: #1a365d; }
  .jcp-print-dot-dark { background: #000000; }
  
  .jcp-print-pills { display: flex; gap: 4px; }
  .jcp-pill-light { background: transparent; color: #000000; font-size: 9px; font-weight: 900; padding: 0; border: none; }
  
  .jcp-print-divider { height: 1px; background: #000000; margin-bottom: 1.5px; width: 100%; }
  
  .jcp-cmyk-row { display: flex; gap: 3px; align-items: center; margin-bottom: 1.5px; }
  .jcp-cmyk-circle { width: 15px; height: 15px; border-radius: 50%; display: flex; align-items: center; justify-content: center; font-size: 8px; font-weight: 900; color: #fff; }
  
  .jcp-pantone-label { font-size: 8.5px; font-weight: 900; color: #2d3748; text-transform: uppercase; margin-bottom: 1px; letter-spacing: 0.5px; }
  .jcp-pantone-pills { display: flex; flex-wrap: wrap; gap: 2px; }
  .jcp-pantone-pill { background: transparent; padding: 0; border-radius: 0; font-size: 8.5px; font-weight: 800; color: #000000; border: none; }
  
  /* PROCESS DETAILS */
  .jcp-proc-table-wrap { background: #fff; border: 1.5px solid #000000; margin-bottom: 1.5px; }
  .jcp-proc-table { width: 100%; border-collapse: collapse; }
  .jcp-proc-table th { background: #ffffff; padding: 1.5px 3px; font-size: 9px; font-weight: 900; color: #000000; text-transform: uppercase; letter-spacing: 0.5px; border-bottom: 1.5px solid #000000; border-right: 1.5px solid #000000; text-align: left; }
  .jcp-proc-table td { padding: 1.5px 3px; border-bottom: 1.5px solid #000000; border-right: 1.5px solid #000000; vertical-align: middle; font-size: 9px; font-weight: 800; color: #000000; }
  .jcp-proc-table tr:last-child td { border-bottom: none; }
  .jcp-proc-table th:last-child, .jcp-proc-table td:last-child { border-right: none; }
  .jcp-proc-table tr { page-break-inside: avoid; break-inside: avoid; }
  
  .jcp-proc-name-pill { display: inline-flex; align-items: center; gap: 4px; border: none; border-radius: 0; padding: 0; min-width: auto; font-size: 9px; font-weight: 900; color: #000000; text-transform: uppercase; background: transparent; }
  
  .jcp-proc-val-pill { display: inline-flex; align-items: center; border: none; background: transparent; color: #000000; border-radius: 0; padding: 0; font-size: 9px; font-weight: 900; line-height: 1.15; max-width: 100%; word-break: break-word; }
  .jcp-proc-val-yes { border: none; background: transparent; color: #22543d; }
  
  /* COMMON PROCESSES CARES */
  .jcp-common-cards { display: flex; flex-wrap: wrap; gap: 4px; margin-bottom: 3px; }
  .jcp-common-card { flex: 1; min-width: 60px; border: 1.5px solid #000000; border-radius: 4px; padding: 1.5px; display: flex; flex-direction: column; align-items: center; text-align: center; background: #fff; }
  .jcp-common-card.active { border: 1.5px solid #b7791f; background: #fffdf5; }
  .jcp-card-icon { font-size: 11px; margin-bottom: 1px; }
  .jcp-card-name { font-size: 8px; font-weight: 900; color: #000000; text-transform: uppercase; margin-bottom: 1.5px; letter-spacing: 0.5px; }
  .jcp-badge { padding: 0; border-radius: 0; font-size: 8px; font-weight: 900; line-height: 1.15; text-transform: capitalize; border: none; }
  .jcp-badge.yes { background: transparent; color: #22543d; border-color: transparent; }
  .jcp-badge.no { background: transparent; color: #2d3748; border-color: transparent; }
  .jcp-badge.custom { background: transparent; color: #5f370e; border-color: transparent; }
  
  /* PRODUCT TABLE */
  .jcp-prod-table { width: 100%; border-collapse: separate; border-spacing: 0; background: #fff; border: 1.5px solid #000000; margin-bottom: 3px; page-break-inside: auto; }
  .jcp-prod-table thead { display: table-header-group; }
  .jcp-prod-table tbody { display: table-row-group; }
  .jcp-prod-table tr { page-break-inside: avoid; break-inside: avoid; page-break-after: auto; }
  .jcp-prod-table th { padding: 1px 4px; font-size: 9.5px; font-weight: 900; color: #000000; text-transform: uppercase; letter-spacing: 0.5px; text-align: left; border-bottom: 1.5px solid #000000; border-right: 1.5px solid #000000; white-space: nowrap; }
  .jcp-prod-table td { padding: 1px 4px; font-size: 10px; font-weight: 800; border-bottom: 1.5px solid #000000; border-right: 1.5px solid #000000; vertical-align: middle; color: #000000; }
  .jcp-prod-table tr:last-child td { border-bottom: none; }
  .jcp-prod-table th:last-child, .jcp-prod-table td:last-child { border-right: none; }
  
  .jcp-sec-page-break { page-break-before: always; break-before: page; }
  
  .jcp-td-num { color: #2d3748; font-weight: 900; text-align: center; white-space: nowrap; width: 1%; padding-left: 6px !important; padding-right: 6px !important; }
  .jcp-td-prod { color: #000000; font-weight: 900; }
  .jcp-td-prod-repeat { color: #4a5568; font-style: italic; font-weight: 600; padding-left: 8px; }
  .jcp-td-sob { color: #1a365d; font-weight: 900; }
  .jcp-td-sob-repeat { color: #4a5568; font-style: italic; font-weight: 600; }
  
  .jcp-td-center { text-align: center; }
  .jcp-td-right { text-align: right; font-weight: 900; color: #000000; white-space: nowrap; }
  .jcp-td-qty { text-align: right; font-weight: 900; color: #1c3d1f; white-space: nowrap; }
  
  .jcp-circ-pill { display: inline-flex; align-items: center; justify-content: center; min-width: auto; height: auto; border-radius: 0; font-size: 11px; font-weight: 800; padding: 0; border: none; }
  .jcp-circ-pill-blue { background: transparent; color: #000000; }
  .jcp-circ-pill-gray { background: transparent; color: #718096; }
 
  .jcp-total-row td { background: #f7fafc; border-top: 2px solid #000000; padding: 2px 4px; }
  .jcp-total-label { color: #b7791f; font-weight: 900; text-align: right; font-size: 10px; text-transform: uppercase; }
`;

const normalizeId = (id) => {
  if (typeof id === "object" && id !== null) {
    if (id._id) return String(id._id);
    if (id.id) return String(id.id);
    if (id.name) return String(id.name);
    if (id.materialName) return String(id.materialName);
    if (id.PANTONENAME) return String(id.PANTONENAME);
  }
  return id ? String(id) : null;
};

const hasData = (value) => {
  if (value === null || value === undefined) return false;
  const strVal = String(value).toLowerCase().trim();
  if (strVal === "" || strVal === "-" || strVal === "no" || strVal === "notselected" || strVal === "not selected") return false;
  if (Array.isArray(value)) return value.length > 0 && value.some((item) => hasData(item));
  return strVal.length > 0;
};

const isObjectIdString = (val) => typeof val === "string" && /^[a-f\d]{24}$/i.test(val);

const formatInkName = (ink) => {
  if (!ink) return "";
  if (isObjectIdString(ink)) return "";
  return ink?.materialName || ink?.PANTONENAME || ink?.inkName || ink?.name || (typeof ink === "string" ? ink : "");
};

const resolveInkName = (ink, inkAndChemicals) => {
  if (!ink) return "";
  const direct = formatInkName(ink);
  if (direct) return direct;
  const id = normalizeId(ink);
  const found = (inkAndChemicals || []).find((i) => normalizeId(i) === id);
  return found ? formatInkName(found) : "";
};

const getCoatingName = (val, coatings) => {
  if (!val) return null;
  if (typeof val === "object" && val.name) return val.name;
  const found = (coatings || []).find((c) => normalizeId(c) === normalizeId(val));
  return found?.name || found?.materialName || String(val);
};

const getLaminationName = (val, laminations) => {
  if (!val || val === "-") return null;
  if (typeof val === "object" && val.name) return val.name;
  const found = (laminations || []).find((l) => normalizeId(l) === normalizeId(val));
  if (found?.name) return found.name;
  if (/^[a-f0-9]{24}$/i.test(String(val))) return null;
  return String(val);
};

const uniqJoin = (values, sep = ", ") => {
  const seen = new Map();
  (values || [])
    .filter(Boolean)
    .map((v) => String(v).trim())
    .filter(Boolean)
    .forEach((v) => {
      const k = v.toLowerCase();
      if (!seen.has(k)) seen.set(k, v);
    });
  return seen.size ? Array.from(seen.values()).join(sep) : "-";
};

const buildSizeString = (dimensions, raw) => {
  const len = dimensions?.length ?? dimensions?.l;
  const wid = dimensions?.width ?? dimensions?.w;
  if (len !== undefined && len !== "" && wid !== undefined && wid !== "") {
    return `${len}x${wid}`;
  }
  if (raw && String(raw).trim() && !String(raw).includes("undefined")) {
    return String(raw).trim();
  }
  return "";
};

const parseSizePair = (raw, dimensions) => {
  const len = dimensions?.length ?? dimensions?.l;
  const wid = dimensions?.width ?? dimensions?.w;
  if (len !== undefined && len !== "" && wid !== undefined && wid !== "") {
    return { l: String(len).trim(), w: String(wid).trim() };
  }
  if (!raw) return { l: "", w: "" };
  const parts = String(raw).toLowerCase().replace(/\s/g, "").split(/[x*\-]/);
  if (parts.length < 2) return { l: String(raw).trim(), w: "" };
  return { l: parts[0].trim(), w: parts[1].trim() };
};

const toCmPair = (raw, dimensions) => {
  const { l, w } = parseSizePair(raw, dimensions);
  const ln = Number(l);
  const wn = Number(w);
  if (!l || !w || Number.isNaN(ln) || Number.isNaN(wn)) return { l: "", w: "" };
  return { l: (ln * 2.54).toFixed(2), w: (wn * 2.54).toFixed(2) };
};

const displayVal = (v) => (v === null || v === undefined || String(v).trim() === "" ? "-" : v);

const DimPair = ({ raw, dimensions, cm = false }) => {
  const pair = cm ? toCmPair(raw, dimensions) : parseSizePair(raw, dimensions);
  return (
    <div className="jc-dim-row">
      <span className="jc-box jc-box-sm">{displayVal(pair.l)}</span>
      <span className="jc-dim-x">x</span>
      <span className="jc-box jc-box-sm">{displayVal(pair.w)}</span>
    </div>
  );
};

const CmykDots = ({ colors = {} }) => (
  <div className="jc-cmyk-row">
    {[["c","C"],["m","M"],["y","Y"],["k","K"]].map(([key, label]) => {
      const active = Boolean(colors[key]);
      return (
        <span key={key} className="jc-cmyk-item">
          <span className="jc-cmyk-dot" style={{ background: active ? CMYK_COLORS[key] : "#e2e8f0", border: active ? "none" : "1px solid #cbd5e0" }}>
            {active ? label : ""}
          </span>
          <span className="jc-cmyk-label">{key.toUpperCase()}</span>
        </span>
      );
    })}
  </div>
);

const SectionHeader = ({ num, title }) => (
  <div className="jc-sec-header">
    <span className="jc-sec-num">{num}</span>
    <span className="jc-sec-title">{title}</span>
  </div>
);

const Tag = ({ val, colorClass = "jc-tag-blue" }) => {
  const v = String(val || "").trim();
  if (!v || v === "-" || v.toLowerCase() === "no") return <span className="jc-dash">—</span>;
  return v.split("+").map(s => s.trim()).filter(Boolean).map((s, i) => (
    <span key={i} className={`jc-tag ${colorClass}`}>{s}</span>
  ));
};

const ProcessRows = ({ ps, side }) => {
  const coating = side === "front" ? ps.aggregateCoating("front") : ps.aggregateCoating("back");
  const lam = side === "front" ? ps.aggregateLamination("frontLamination") : ps.aggregateLamination("backLamination");
  const foil = side === "front" ? ps.aggregateFoils("foilsFrontSide") : ps.aggregateFoils("foilsBackSide");
  const spotUv = side === "front" ? ps.aggregateSpotUv("spotUvFrontSide") : ps.aggregateSpotUv("spotUvBackSide");
  const rows = [
    { label: "Coating", val: coating, color: "jc-tag-blue" },
    { label: "Lamination", val: lam, color: "jc-tag-green" },
    { label: "Foils", val: foil, color: "jc-tag-orange" },
    { label: "Spot UV", val: spotUv, color: "jc-tag-purple" },
  ];
  return (
    <>
      {rows.map(r => (
        <div key={r.label} className="jc-process-row">
          <span className="jc-process-icon">{r.label}</span>
          <div className="jc-process-tags"><Tag val={r.val} colorClass={r.color} /></div>
        </div>
      ))}
    </>
  );
};

const isMongoObjectId = (val) => typeof val === "string" && /^[0-9a-fA-F]{24}$/.test(val.trim());

const cleanPaperName = (p) => {
  if (!p) return null;
  if (typeof p === "object") {
    const name = p?.name || p?.paperTypeName || p?.label;
    if (name && !isMongoObjectId(name)) return String(name).trim();
    return null;
  }
  if (typeof p === "string") {
    const trimmed = p.trim();
    if (!trimmed || trimmed === "-" || trimmed.toLowerCase() === "null" || trimmed.toLowerCase() === "undefined" || isMongoObjectId(trimmed)) {
      return null;
    }
    return trimmed;
  }
  return null;
};

export const resolveJobCardPaperTypes = (row) => {
  if (!row) return "-";

  const masterJobPaperTypes = (
    (Array.isArray(row?.jobCardNo?.paperTypes) && row.jobCardNo.paperTypes.length > 0)
      ? row.jobCardNo.paperTypes
      : (Array.isArray(row?.paperTypes) && row.paperTypes.length > 0)
      ? row.paperTypes
      : []
  ).map(cleanPaperName).filter(Boolean);

  const masterSinglePaper =
    cleanPaperName(row?.jobCardNo?.paperType) ||
    cleanPaperName(row?.paperType) ||
    cleanPaperName(row?.paperTypeLabel);

  // 1. Resolve from artwork details / products / populated artworks (exact papers of this job card)
  const details = (row?.artWorkDetails && row.artWorkDetails.length > 0)
    ? row.artWorkDetails
    : (row?.artworkDetails && row.artworkDetails.length > 0)
    ? row.artworkDetails
    : (row?.products && row.products.length > 0)
    ? row.products
    : (row?.productInformation && row.productInformation.length > 0)
    ? row.productInformation
    : (row?.jobCardNo?.artWorkDetails || []);

  const populatedArtWorks = Array.isArray(row?.jobCardNo?.artWork)
    ? row.jobCardNo.artWork
    : (Array.isArray(row?.artWork) ? row.artWork : []);

  let papers = (Array.isArray(details) ? details : []).map((detail, index) => {
    const populatedArt =
      populatedArtWorks[index] ||
      (typeof populatedArtWorks[0] === "object"
        ? populatedArtWorks.find((a) => String(a?._id || "") === String(detail?.artWorkId?._id || detail?.artWorkId || detail?._id || ""))
        : null);
    const sob = (populatedArt?.salesOrderBookingId && typeof populatedArt.salesOrderBookingId === "object") ? populatedArt.salesOrderBookingId : null;
    const orderReceived = (sob?.orderReceivedId && typeof sob.orderReceivedId === "object") ? sob.orderReceivedId : null;

    const livePaper =
      cleanPaperName(orderReceived?.paperType) ||
      cleanPaperName(sob?.paperType) ||
      cleanPaperName(populatedArt?.paperType) ||
      cleanPaperName(detail?.paperType) ||
      (masterJobPaperTypes[index] || null) ||
      masterSinglePaper ||
      cleanPaperName(detail?.paper) ||
      cleanPaperName(populatedArt?.paper);

    return livePaper || null;
  }).filter(Boolean);

  if (papers.length === 0 && populatedArtWorks.length > 0) {
    papers = populatedArtWorks.map((aw, idx) => {
      if (typeof aw !== "object" || !aw) return null;
      const sob = (aw?.salesOrderBookingId && typeof aw.salesOrderBookingId === "object") ? aw.salesOrderBookingId : null;
      const orderReceived = (sob?.orderReceivedId && typeof sob.orderReceivedId === "object") ? sob.orderReceivedId : null;
      const livePaper =
        cleanPaperName(orderReceived?.paperType) ||
        cleanPaperName(sob?.paperType) ||
        cleanPaperName(aw?.paperType) ||
        (masterJobPaperTypes[idx] || null) ||
        masterSinglePaper ||
        cleanPaperName(aw?.paper);
      return livePaper || null;
    }).filter(Boolean);
  }

  const uniquePapers = [...new Set(papers)];
  if (uniquePapers.length > 0) {
    return uniquePapers.join(", ");
  }

  // 2. Fallback to direct multiple paper types array on jobCard or jobCardNo (only populated names)
  if (masterJobPaperTypes.length > 0) {
    return [...new Set(masterJobPaperTypes)].join(", ");
  }

  // 3. Fallback to single paperType
  return masterSinglePaper || "-";
};

export default function JobCardPrintView({
  jobCard,
  coatings,
  laminations,
  inkAndChemicals,
  sheetSizeDimensions,
  jobSizeDimensions,
}) {
  // Our company: its letterhead logo and name (owner 2026-11-22: the built-in logo only when none is set)
  const company = useCompanyProfile();
  const sourceItems = jobCard?.artworkDetails || jobCard?.artWorkDetails || jobCard?.products || [];
  const resolvedPaperType = useMemo(() => resolveJobCardPaperTypes(jobCard), [jobCard]);

  const calculateCoatingPlates = (side) => {
    if (!jobCard) return 0;
    const items = sourceItems;
    if (!Array.isArray(items)) return 0;

    const uniqueNames = new Set();
    items.forEach((item) => {
      const coatingArray = side === "front"
        ? (item.frontCoating || item.front?.frontCoating || [])
        : (item.backCoating || item.back?.backCoating || []);

      if (Array.isArray(coatingArray)) {
        coatingArray.forEach((c) => {
          if (!c) return;
          let name = "";
          if (typeof c === "object") {
            name = c.materialName || c.name || "";
          } else if (typeof c === "string") {
            const found = (coatings || []).find((x) => x._id === c || x.id === c);
            if (found) {
              name = found.materialName || found.name || "";
            } else {
              name = c;
            }
          }
          if (name.trim()) {
            uniqueNames.add(name.trim().toLowerCase());
          }
        });
      }
    });

    // Owner 2026-11-21: a coating whose master says it needs its own plate, never its name
    let count = 0;
    uniqueNames.forEach((name) => {
      if (coatingNeedsPlate(coatings, name)) count++;
    });
    return count;
  };

  const printFront = jobCard?.printingFrontSide || {};
  const printBack = jobCard?.printingBackSide || {};
  const frontColors = printFront?.colors || {};
  const backColors = printBack?.colors || {};

  const frontPantoneNames = (Array.isArray(printFront?.pantoneInkCodes) ? printFront.pantoneInkCodes : [])
    .map((i) => resolveInkName(i, inkAndChemicals))
    .filter(Boolean);
  const backPantoneNames = (Array.isArray(printBack?.pantoneInkCodes) ? printBack.pantoneInkCodes : [])
    .map((i) => resolveInkName(i, inkAndChemicals))
    .filter(Boolean);

  const paperSizeRaw = buildSizeString(
    sheetSizeDimensions,
    jobCard?.sheetSize || jobCard?.jobPaperSize || jobCard?.jobCardNo?.jobPaperSize
  );
  const sheetSizeRaw = buildSizeString(jobSizeDimensions, jobCard?.jobSize);

  const paperSheetQty =
    jobCard?.paperSheetQty ?? jobCard?.sheetQuantity ?? jobCard?.jobCardNo?.paperSheetQty ?? "";

  const processSummary = useMemo(() => {
    const isValidVal = (v) => hasData(v);

    const aggregateCommon = (field) => {
      const vals = [];
      sourceItems.forEach((p) => {
        const v = p?.[field];
        if (isValidVal(v) && String(v).toLowerCase() !== "no") {
          String(v)
            .split(",")
            .map((s) => s.trim())
            .filter(Boolean)
            .forEach((s) => vals.push(s));
        }
      });
      return uniqJoin(vals, " + ");
    };

    const aggregateCoating = (sideKey) => {
      const vals = [];
      sourceItems.forEach((p) => {
        const ids = p?.[sideKey]?.[`${sideKey}Coating`] || p?.[`${sideKey}Coating`] || p?.[`${sideKey}CoatingIds`] || [];
        (Array.isArray(ids) ? ids : [ids]).forEach((id) => {
          const name = getCoatingName(id, coatings);
          if (isValidVal(name)) vals.push(name);
        });
      });
      return uniqJoin(vals);
    };

    const aggregateLamination = (field) => {
      const vals = [];
      sourceItems.forEach((p) => {
        const raw = p?.[field];
        const list = Array.isArray(raw) ? raw : [raw];
        list.forEach((item) => {
          const name = getLaminationName(item, laminations);
          if (isValidVal(name)) vals.push(name);
        });
      });
      return uniqJoin(vals);
    };

    const aggregateFoils = (field) => {
      const vals = [];
      let hasYes = false;
      sourceItems.forEach((p) => {
        const v = p?.[field];
        if (!isValidVal(v)) return;
        const s = String(v).trim();
        if (s.toLowerCase() === "no" || s === "-") return;
        if (s.toLowerCase() === "yes") {
          hasYes = true;
          return;
        }
        s.split(",")
          .map((x) => x.trim())
          .filter(Boolean)
          .forEach((x) => vals.push(x));
      });
      if (vals.length === 0) return hasYes ? "yes" : "-";
      return uniqJoin(vals);
    };

    const aggregateSpotUv = (field) => {
      const vals = [];
      let hasYes = false;
      sourceItems.forEach((p) => {
        const v = p?.[field];
        if (!isValidVal(v)) return;
        const s = String(v).trim();
        if (s.toLowerCase() === "no" || s === "-") return;
        if (s.toLowerCase() === "yes") {
          hasYes = true;
          return;
        }
        s.split(",")
          .map((x) => x.trim())
          .filter(Boolean)
          .forEach((x) => vals.push(x));
      });
      if (vals.length === 0) return hasYes ? "yes" : "-";
      return uniqJoin(vals);
    };

    return {
      aggregateCommon,
      aggregateCoating,
      aggregateLamination,
      aggregateFoils,
      aggregateSpotUv,
    };
  }, [sourceItems, coatings, laminations]);

  const productRows = useMemo(() => {
    const rows = [];
    sourceItems.forEach((aw, awIdx) => {
      const batches =
        Array.isArray(aw?.artWorkBatches) && aw.artWorkBatches.length > 0
          ? aw.artWorkBatches
          : Array.isArray(aw?.artworkBatches) && aw.artworkBatches.length > 0
            ? aw.artworkBatches
            : [
                {
                  batchName: aw?.batchName || aw?.batchNo,
                  ups: aw?.ups,
                  orderQty: aw?.orderQuantity ?? aw?.orderQty ?? aw?.pendingQty,
                  productionQty: aw?.productionQty ?? aw?.completedProductionQty ?? 0,
                },
              ];

      batches.forEach((batch, bi) => {
        rows.push({
          key: `${awIdx}-${bi}`,
          productName: aw?.productName || aw?.product || "",
          sobNo: aw?.sobNo || aw?.soNumber || "",
          boxStyle: aw?.boxStyle || "",
          nvz: getRelevantNvzList(aw?.nvz, aw?.otherNvz),
          ups: batch?.ups ?? aw?.ups ?? "",
          batchNo: batch?.batchName || batch?.batchNo || batch?.name || aw?.batchName || aw?.batchNo || "",
          orderQty: batch?.orderQty ?? batch?.pendingQty ?? batch?.qty ?? "",
          productionQty: batch?.productionQty ?? batch?.completedProductionQty ?? 0,
        });
      });
    });
    return rows;
  }, [sourceItems]);

  const hasAnyBoxStyle = useMemo(() => {
    return productRows.some((row) => {
      const val = String(row.boxStyle || "").trim().toLowerCase();
      return val !== "" && val !== "-" && val !== "no" && val !== "notselected" && val !== "not selected";
    });
  }, [productRows]);

  const hasAnyNvz = useMemo(() => {
    return productRows.some((row) => {
      return Array.isArray(row.nvz) && row.nvz.length > 0;
    });
  }, [productRows]);

  const showDieCut = processSummary.aggregateCommon("dieCut") !== "-";
  const showEmboss = processSummary.aggregateCommon("emboss") !== "-";
  const showPesting = processSummary.aggregateCommon("pesting") !== "-";
  const showB2bPesting = processSummary.aggregateCommon("backToBackPesting") !== "-";
  const showWindowPesting = processSummary.aggregateCommon("windowPesting") !== "-";

  const jobCardNo =
    jobCard?.jobCardNo?.jobCardNo || jobCard?.jobCardNo || jobCard?.jobCardNumber || "-";
  const categoryName = jobCard?.categoryName || jobCard?.category?.name || "-";

  const dieCut = processSummary.aggregateCommon("dieCut");
  const emboss = processSummary.aggregateCommon("emboss");
  const pesting = processSummary.aggregateCommon("pesting");
  const b2b = processSummary.aggregateCommon("backToBackPesting");
  const winPesting = processSummary.aggregateCommon("windowPesting");
  const cutting = processSummary.aggregateCommon("cutting");
  const folding = processSummary.aggregateCommon("folding");
  const binding = processSummary.aggregateCommon("binding");

  const printContent = (
    <Box className="job-card-print-only print-content jcp" id="jobCardPrintArea" as="div">
      <style>{PRINT_CSS}</style>

      {/* HEADER */}
      <div className="jcp-header">
        <Image src={company?.logoUrl || defaultLogo} alt={company?.name || ""} h="25px" w="auto" />
        <div className="jcp-header-center">
          <span className="jcp-jc-label">Job Card</span>
          <div className="jcp-jc-num">{jobCardNo}</div>
        </div>
        <div style={{ textAlign: "right", minWidth: "80px" }}>
          <div className="jcp-date-pill">
            <svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor" style={{ marginRight: "4px" }}>
              <path d="M19 4h-1V2h-2v2H8V2H6v2H5c-1.11 0-1.99.9-1.99 2L3 20a2 2 0 0 0 2 2h14c1.1 0 2-.9 2-2V6c0-1.1-.9-2-2-2zm0 16H5V10h14v10zM9 14H7v-2h2v2zm4 0h-2v-2h2v2zm4 0h-2v-2h2v2zm-8 4H7v-2h2v2zm4 0h-2v-2h2v2zm4 0h-2v-2h2v2z"/>
            </svg>
            {formatDate(new Date())}
          </div>
        </div>
      </div>

      {/* SECTION 1 */}
      <div className="jcp-sec">
        <div className="jcp-sec-title-row">
          <div className="jcp-sec-title">Paper &amp; Sheet Details</div>
        </div>
        <div className="jcp-sec-divider"></div>
        
        <div className="jcp-card-row">
          <div className="jcp-card jcp-card-blue jcp-card-size">
            <div className="jcp-card-label">Paper Size (Inch)</div>
            <div className="jcp-card-val-container">
              <span className="jcp-val-lg">{parseSizePair(paperSizeRaw, sheetSizeDimensions).l || "-"}</span>
              {parseSizePair(paperSizeRaw, sheetSizeDimensions).l && <><span className="jcp-val-x">×</span>
              <span className="jcp-val-lg">{parseSizePair(paperSizeRaw, sheetSizeDimensions).w || "-"}</span>
              <span className="jcp-val-unit">in</span></>}
            </div>
          </div>
          <div className="jcp-card jcp-card-blue jcp-card-size">
            <div className="jcp-card-label">Paper Size (CM)</div>
            <div className="jcp-card-val-container">
              <span className="jcp-val-lg">{toCmPair(paperSizeRaw, sheetSizeDimensions).l || "-"}</span>
              {toCmPair(paperSizeRaw, sheetSizeDimensions).l && <><span className="jcp-val-x">×</span>
              <span className="jcp-val-lg">{toCmPair(paperSizeRaw, sheetSizeDimensions).w || "-"}</span>
              <span className="jcp-val-unit">cm</span></>}
            </div>
          </div>
          <div className="jcp-card jcp-card-orange">
            <div className="jcp-card-label">Paper Sheet Qty</div>
            <div className="jcp-card-val-container">
              <span className="jcp-val-lg">{displayVal(jobCard?.totalSheet)}</span>
            </div>
          </div>
          <div className="jcp-card jcp-card-green">
            <div className="jcp-card-label">Job Sheet Qty</div>
            <div className="jcp-card-val-container">
              <span className="jcp-val-lg">{displayVal(jobCard?.jobSheetQuantity)}</span>
            </div>
          </div>
          <div className="jcp-card jcp-card-green">
            <div className="jcp-card-label">Total Job Sheet Qty</div>
            <div className="jcp-card-val-container">
              <span className="jcp-val-lg">{displayVal(jobCard?.totalJobSheetQty || (Number(jobCard?.jobSheetQuantity || 0) + Number(jobCard?.wastage || 0)))}</span>
            </div>
          </div>
        </div>

        <div className="jcp-card-row">
          <div className="jcp-card jcp-card-blue jcp-card-size">
            <div className="jcp-card-label">Sheet Size (Inch)</div>
            <div className="jcp-card-val-container">
              <span className="jcp-val-lg">{parseSizePair(sheetSizeRaw, jobSizeDimensions).l || "-"}</span>
              {parseSizePair(sheetSizeRaw, jobSizeDimensions).l && <><span className="jcp-val-x">×</span>
              <span className="jcp-val-lg">{parseSizePair(sheetSizeRaw, jobSizeDimensions).w || "-"}</span>
              <span className="jcp-val-unit">in</span></>}
            </div>
          </div>
          <div className="jcp-card jcp-card-blue jcp-card-size">
            <div className="jcp-card-label">Sheet Size (CM)</div>
            <div className="jcp-card-val-container">
              <span className="jcp-val-lg">{toCmPair(sheetSizeRaw, jobSizeDimensions).l || "-"}</span>
              {toCmPair(sheetSizeRaw, jobSizeDimensions).l && <><span className="jcp-val-x">×</span>
              <span className="jcp-val-lg">{toCmPair(sheetSizeRaw, jobSizeDimensions).w || "-"}</span>
              <span className="jcp-val-unit">cm</span></>}
            </div>
          </div>
          <div className="jcp-card jcp-card-gray">
            <div className="jcp-card-label">Trim Waste</div>
            <div className="jcp-card-val-container">
              <span className="jcp-val-lg">{displayVal(jobCard?.trimWaste)}</span>
            </div>
          </div>
          <div className="jcp-card jcp-card-gray">
            <div className="jcp-card-label">Extra Sheet</div>
            <div className="jcp-card-val-container">
              <span className="jcp-val-lg">{displayVal(jobCard?.wastage)}</span>
            </div>
          </div>
          <div className="jcp-card jcp-card-gray">
            <div className="jcp-card-label">Paper Cut</div>
            <div className="jcp-card-val-container">
              <span className="jcp-val-lg">{displayVal(jobCard?.paperCut)}</span>
            </div>
          </div>
        </div>

        <div className="jcp-card-row">
          <div className="jcp-card jcp-card-gray jcp-card-wide">
            <div className="jcp-card-label">Paper Type</div>
            <div className="jcp-card-val-container" style={{ whiteSpace: "normal", flexWrap: "wrap" }}>
              <span
                className="jcp-val-lg"
                style={{
                  fontSize: (resolvedPaperType && resolvedPaperType.length > 25) ? "9.5px" : "11.5px",
                  lineHeight: "1.15",
                  wordBreak: "break-word"
                }}
              >
                {displayVal(resolvedPaperType)}
              </span>
            </div>
          </div>
          <div className="jcp-card jcp-card-gray">
            <div className="jcp-card-label">GSM</div>
            <div className="jcp-card-val-container">
              <span className="jcp-val-lg">{displayVal(jobCard?.gsm)}</span>
            </div>
          </div>
          <div className="jcp-card jcp-card-gray">
            <div className="jcp-card-label">Quality</div>
            <div className="jcp-card-val-container">
              <span className="jcp-val-lg">{displayVal(jobCard?.quality)}</span>
            </div>
          </div>
          <div className="jcp-card jcp-card-gray">
            <div className="jcp-card-label">Mill</div>
            <div className="jcp-card-val-container">
              <span className="jcp-val-lg">{displayVal(jobCard?.mill)}</span>
            </div>
          </div>
        </div>
      </div>

      {/* SECTION 2 */}
      <div className="jcp-sec">
        <div className="jcp-sec-title-row">
          <div className="jcp-sec-title">Print Details</div>
        </div>
        <div className="jcp-sec-divider"></div>
        <div className="jcp-print-card">
          <div className="jcp-print-col jcp-print-col-left">
            <div className="jcp-print-side-title-row">
              <div className="jcp-print-side-title">
                <div className="jcp-print-dot jcp-print-dot-blue" /> FRONT SIDE
              </div>
              <div className="jcp-print-pills">
                <span className="jcp-pill-light">{jobCard?.frontColours ?? "-"} {Number(jobCard?.frontColours) <= 1 ? "Colour" : "Colours"}</span>
                <span className="jcp-pill-light">{jobCard?.frontPlates ?? "-"} {Number(jobCard?.frontPlates) <= 1 ? "Printing Plate" : "Printing Plates"}</span>
                <span className="jcp-pill-light">{calculateCoatingPlates("front")} {calculateCoatingPlates("front") <= 1 ? "Coating Plate" : "Coating Plates"}</span>
              </div>
            </div>
            <div className="jcp-print-divider"></div>
            <div className="jcp-cmyk-row">
              {["c","m","y","k"].some(k => frontColors?.[k]) ? (
                ["c","m","y","k"].filter(k => frontColors?.[k]).map(k => (
                  <span key={k} className="jcp-cmyk-circle" style={{ background: CMYK_COLORS[k], color: "#fff" }}>
                    {k.toUpperCase()}
                  </span>
                ))
              ) : (
                <span className="jcp-val-lg">-</span>
              )}
            </div>
            <div>
              <div className="jcp-pantone-label">Pantone Colors</div>
              <div className="jcp-pantone-pills">
                {frontPantoneNames.length > 0 ? (
                  frontPantoneNames.map((n, i) => <div key={i} className="jcp-pantone-pill">{n}</div>)
                ) : (
                  <div className="jcp-pantone-pill">-</div>
                )}
              </div>
            </div>
          </div>
          <div className="jcp-print-col">
            <div className="jcp-print-side-title-row">
              <div className="jcp-print-side-title">
                <div className="jcp-print-dot jcp-print-dot-dark" /> BACK SIDE
              </div>
              <div className="jcp-print-pills">
                <span className="jcp-pill-light">{jobCard?.backColours ?? "-"} {Number(jobCard?.backColours) <= 1 ? "Colour" : "Colours"}</span>
                <span className="jcp-pill-light">{jobCard?.backPlates ?? "-"} {Number(jobCard?.backPlates) <= 1 ? "Printing Plate" : "Printing Plates"}</span>
                <span className="jcp-pill-light">{calculateCoatingPlates("back")} {calculateCoatingPlates("back") <= 1 ? "Coating Plate" : "Coating Plates"}</span>
              </div>
            </div>
            <div className="jcp-print-divider"></div>
            <div className="jcp-cmyk-row">
              {["c","m","y","k"].some(k => backColors?.[k]) ? (
                ["c","m","y","k"].filter(k => backColors?.[k]).map(k => (
                  <span key={k} className="jcp-cmyk-circle" style={{ background: CMYK_COLORS[k], color: "#fff" }}>
                    {k.toUpperCase()}
                  </span>
                ))
              ) : (
                <span className="jcp-val-lg">-</span>
              )}
            </div>
            <div>
              <div className="jcp-pantone-label">Pantone Colors</div>
              <div className="jcp-pantone-pills">
                {backPantoneNames.length > 0 ? (
                  backPantoneNames.map((n, i) => <div key={i} className="jcp-pantone-pill">{n}</div>)
                ) : (
                  <div className="jcp-pantone-pill">-</div>
                )}
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* SECTION 3 */}
      <div className="jcp-sec">
        <div className="jcp-sec-title-row">
          <div className="jcp-sec-title">Process Details</div>
        </div>
        <div className="jcp-sec-divider"></div>
        <div className="jcp-proc-table-wrap">
          <table className="jcp-proc-table">
            <thead>
              <tr>
                <th style={{ width: "20%" }}>SIDE SPECIFIC</th>
                <th style={{ width: "40%" }}>▲ FRONT SIDE</th>
                <th style={{ width: "40%" }}>▼ BACK SIDE</th>
              </tr>
            </thead>
            <tbody>
              {[
                { name: "COATING",  front: processSummary.aggregateCoating("front"), back: processSummary.aggregateCoating("back") },
                { name: "LAMINATION",  front: processSummary.aggregateLamination("frontLamination") !== "-" ? processSummary.aggregateLamination("frontLamination") : processSummary.aggregateLamination("laminationFrontSide"), back: processSummary.aggregateLamination("backLamination") !== "-" ? processSummary.aggregateLamination("backLamination") : processSummary.aggregateLamination("laminationBackSide") },
                { name: "FOILS", front: processSummary.aggregateFoils("frontFoils") !== "-" ? processSummary.aggregateFoils("frontFoils") : processSummary.aggregateFoils("foilsFrontSide"), back: processSummary.aggregateFoils("backFoils") !== "-" ? processSummary.aggregateFoils("backFoils") : processSummary.aggregateFoils("foilsBackSide") },
                { name: "SPOT UV", front: processSummary.aggregateSpotUv("frontUv") !== "-" ? processSummary.aggregateSpotUv("frontUv") : processSummary.aggregateSpotUv("spotUvFrontSide"), back: processSummary.aggregateSpotUv("backUv") !== "-" ? processSummary.aggregateSpotUv("backUv") : processSummary.aggregateSpotUv("spotUvBackSide") },
              ].map(row => {
                const renderPill = (val) => {
                  if (!val || val === "-") return "-";
                  if (String(val).toLowerCase() === "yes") {
                    return <span className="jcp-proc-val-pill jcp-proc-val-yes">✓ Yes</span>;
                  }
                  return <span className="jcp-proc-val-pill">{val}</span>;
                };

                return (
                  <tr key={row.name}>
                    <td>
                      <div className="jcp-proc-name-pill">
                        <span>{row.icon}</span> <span>{row.name}</span>
                      </div>
                    </td>
                    <td>{renderPill(row.front)}</td>
                    <td>{renderPill(row.back)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>

        <div className="jcp-common-cards">
          {[
            { name: "DIE CUT", val: dieCut },
            { name: "EMBOSS", val: emboss },
            { name: "PESTING", val: pesting },
            { name: "B2B", val: b2b },
            { name: "WIN. PEST", val: winPesting },
            { name: "BINDING", val: binding },
            { name: "CUTTING", val: cutting },
            { name: "FOLDING", val: folding },
          ].filter(p => {
            if (p.val === null || p.val === undefined) return false;
            const strVal = String(p.val).trim();
            if (strVal === "" || strVal === "-") return false;
            return true;
          }).map(p => {
            let badgeClass = "no";
            let displayVal = p.val || "-";
            let isActive = false;
            
            if (displayVal !== "-" && displayVal.toLowerCase() !== "no") {
              isActive = true;
              if (displayVal.toLowerCase() === "yes") {
                badgeClass = "yes";
                displayVal = "✓ Yes";
              } else {
                badgeClass = "custom";
              }
            } else {
              displayVal = "No";
            }
            
            return (
              <div key={p.name} className={`jcp-common-card ${isActive ? 'active' : ''}`}>
                <div className="jcp-card-name">{p.name}</div>
                <div className={`jcp-badge ${badgeClass}`}>{displayVal}</div>
              </div>
            )
          })}
        </div>
      </div>

      {/* SECTION 4 */}
      <div className="jcp-sec">
        <div className="jcp-sec-title-row">
          <div className="jcp-sec-title">Product &amp; Batch Details</div>
        </div>
        <div className="jcp-sec-divider"></div>
        <table className="jcp-prod-table">
          <thead>
            <tr>
              <th>#</th>
              <th>Product Name</th>
              <th>S.O. No</th>
              {hasAnyBoxStyle && <th>Box Style</th>}
              <th className="jcp-td-center">UPS</th>
              <th className="jcp-td-center">Batch No.</th>
              <th className="jcp-td-right">Order QTY</th>
              <th className="jcp-td-right">Production QTY</th>
            </tr>
          </thead>
          <tbody>
            {(() => {
              const productCounts = {};
              productRows.forEach(r => {
                const name = r.productName || "";
                productCounts[name] = (productCounts[name] || 0) + 1;
              });
              let productSerial = 0;
              const productSerialMap = {};
              const batchCounter = {};

              return productRows.length > 0 ? productRows.map((row, idx) => {
                const isRepeatProd = idx > 0 && row.productName && row.productName === productRows[idx - 1].productName;
                const isRepeatSob = idx > 0 && row.sobNo && row.sobNo === productRows[idx - 1].sobNo;
                
                const name = row.productName || "";
                const totalCount = productCounts[name] || 1;
                let serialStr = "";
                if (totalCount === 1) {
                  productSerial += 1;
                  serialStr = String(productSerial).padStart(2, '0');
                } else {
                  if (!productSerialMap[name]) {
                    productSerial += 1;
                    productSerialMap[name] = String(productSerial).padStart(2, '0');
                    batchCounter[name] = 0;
                    serialStr = productSerialMap[name];
                  } else {
                    batchCounter[name] += 1;
                    serialStr = `${productSerialMap[name]}.${batchCounter[name]}`;
                  }
                }

                return (
                  <tr key={row.key || idx}>
                    <td className="jcp-td-num">{serialStr}</td>
                    <td className={isRepeatProd ? "jcp-td-prod-repeat" : "jcp-td-prod"}>
                      {isRepeatProd ? `↳ ${row.productName}` : (row.productName || "-")}
                    </td>
                    <td className={isRepeatSob ? "jcp-td-sob-repeat" : "jcp-td-sob"}>{row.sobNo || "-"}</td>
                    {hasAnyBoxStyle && <td>{row.boxStyle || "-"}</td>}
                    <td className="jcp-td-center">
                      {row.ups && row.ups !== "-" ? (
                        <span className="jcp-circ-pill jcp-circ-pill-blue">{row.ups}</span>
                      ) : (
                        <span className="jcp-circ-pill jcp-circ-pill-gray">-</span>
                      )}
                    </td>
                    <td className="jcp-td-center">
                      {row.batchNo && row.batchNo !== "-" ? (
                        <span className="jcp-circ-pill jcp-circ-pill-blue">{row.batchNo}</span>
                      ) : (
                        <span className="jcp-circ-pill jcp-circ-pill-gray">-</span>
                      )}
                    </td>
                    <td className="jcp-td-right">{row.orderQty != null && row.orderQty !== "" ? Number(row.orderQty).toLocaleString('en-IN') : "-"}</td>
                    <td className="jcp-td-qty">{row.productionQty != null && row.productionQty !== "" ? Number(row.productionQty).toLocaleString('en-IN') : "-"}</td>
                  </tr>
                );
              }) : (
                <tr><td colSpan={7 + (hasAnyBoxStyle?1:0)} style={{ textAlign:"center" }}>No product details found</td></tr>
              );
            })()}
            {productRows.length > 0 && (
              <tr className="jcp-total-row">
                <td colSpan={3 + (hasAnyBoxStyle?1:0)} className="jcp-total-label"></td>
                <td colSpan={2} className="jcp-total-label">Total</td>
                <td className="jcp-td-right">{Number(productRows.reduce((s,r) => s + (Number(r.orderQty)||0), 0)).toLocaleString('en-IN')}</td>
                <td className="jcp-td-qty">{Number(productRows.reduce((s,r) => s + (Number(r.productionQty)||0), 0)).toLocaleString('en-IN')}</td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </Box>
  );

  return typeof document !== 'undefined' ? createPortal(printContent, document.body) : null;
}