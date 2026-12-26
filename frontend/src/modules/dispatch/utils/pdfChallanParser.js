// pdfChallanParser.js
import * as pdfjsLib from "pdfjs-dist";
// NOTE: if your installed pdfjs-dist is 4.x or newer, use "pdfjs-dist/build/pdf.worker.min.mjs?url" instead.
import pdfWorker from "pdfjs-dist/build/pdf.worker.min.js?url";

// Configure pdfjs worker to use local bundled worker from project node_modules
if (typeof window !== "undefined" && pdfjsLib?.GlobalWorkerOptions) {
  pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorker;
}

/**
 * When an SOB has real batches in the ERP but the challan also lists a
 * "WITHOUT BATCH" quantity, the old code silently dropped that row (which
 * makes the total dispatch quantity smaller than the challan).
 * false = keep the row and let the user decide (recommended).
 * true  = old behaviour (drop the row).
 */
export const DROP_WITHOUT_BATCH_ROWS = false;

let _rowCounter = 0;
const nextRowId = () => `row_${Date.now()}_${++_rowCounter}`;

const parseNum = (s) => parseFloat(String(s ?? "").replace(/,/g, "")) || 0;

// Catch-cover detection WITHOUT regex lookbehind (older Safari cannot parse lookbehind).
// "cc" counts as catch cover only when it is not a volume such as "10 cc".
const CC_BASE_RX = /\bcatch\s*covers?\b|\bcatchcovers?\b|\bc\s*\.\s*c(?:\.|\b)/i;
const hasCatchCover = (s) => {
  const t = String(s || "");
  return CC_BASE_RX.test(t) || /\bcc\b/i.test(t.replace(/\d+\s*cc\b/gi, " "));
};

/* -------------------------------------------------------------------------- */
/*  Date-token helper                                                         */
/*  A word is a date ONLY when the whole word is a real calendar date         */
/*  (day 1-31 and month 1-12 or a month name). This keeps PO / challan        */
/*  numbers such as "PM-PO/26-27/9266" or "26-27/0544" intact, because        */
/*  "26-27/..." is not a valid day-month.                                     */
/* -------------------------------------------------------------------------- */
const MONTH_RX = /^(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*$/i;

export const isDateToken = (s) => {
  const t = String(s || "").trim().replace(/[,;:.]+$/, "");
  let m = t.match(/^(\d{1,2})[-/. ]([A-Za-z]{3,9})[-/. ](\d{2}|\d{4})$/);
  if (m) return MONTH_RX.test(m[2]) && +m[1] >= 1 && +m[1] <= 31;
  m = t.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2}|\d{4})$/);
  if (m) return +m[1] >= 1 && +m[1] <= 31 && +m[2] >= 1 && +m[2] <= 12;
  return false;
};

/**
 * Normalizes date string like "16-Sep-26", "16-September-2026", "16/09/2026" to "YYYY-MM-DD"
 */
export function normalizeDate(dateStr) {
  if (!dateStr) return "";
  const cleaned = dateStr.trim();

  const monthMap = {
    jan: "01", feb: "02", mar: "03", apr: "04", may: "05", jun: "06",
    jul: "07", aug: "08", sep: "09", oct: "10", nov: "11", dec: "12",
  };

  const alphaMatch = cleaned.match(/^(\d{1,2})[-/. ]([A-Za-z]{3,9})[-/. ](\d{2,4})$/);
  if (alphaMatch) {
    const day = alphaMatch[1].padStart(2, "0");
    const month = monthMap[alphaMatch[2].slice(0, 3).toLowerCase()];
    if (!month) return "";
    let year = alphaMatch[3];
    if (year.length === 2) year = `20${year}`;
    return `${year}-${month}-${day}`;
  }

  const numMatch = cleaned.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})$/);
  if (numMatch) {
    const d = parseInt(numMatch[1], 10);
    const m = parseInt(numMatch[2], 10);
    if (d < 1 || d > 31 || m < 1 || m > 12) return "";
    let year = numMatch[3];
    if (year.length === 2) year = `20${year}`;
    return `${year}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
  }

  return "";
}

/**
 * Extracts text from a PDF as natural lines.
 * Every returned line is a String object carrying:
 *   .text, .isBold, .cells = [{x, w, text, bold}], .y, .page
 * Layout (table header position, left/right header split) is detected from
 * each page instead of fixed coordinates, and rotated pages are handled
 * through the page viewport.
 */
export async function extractPdfText(uint8Array) {
  if (pdfjsLib?.GlobalWorkerOptions) {
    pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorker;
  }

  const loadingTask = pdfjsLib.getDocument({
    data: uint8Array,
    useSystemFonts: true,
    isEvalSupported: false,
  });
  const pdf = await loadingTask.promise;

  const allLines = [];

  for (let pageNum = 1; pageNum <= pdf.numPages; pageNum++) {
    const page = await pdf.getPage(pageNum);
    const viewport = page.getViewport({ scale: 1 });
    const pageW = viewport.width;
    const pageH = viewport.height;
    const content = await page.getTextContent();

    const checkItemBold = (item) => {
      const fontName = item.fontName || "";
      const style = content.styles && content.styles[fontName];
      const fontFamily = (style && style.fontFamily) || "";
      if (/bold|black|heavy|medium|b\+/i.test(fontName)) return true;
      if (/bold|black|heavy/i.test(fontFamily)) return true;
      if (style && style.weight && (style.weight === "bold" || Number(style.weight) >= 600)) return true;
      return false;
    };

    // Items in viewport coordinates: y grows DOWNWARD (top of page = 0)
    const items = content.items
      .filter((i) => i.str && i.str.trim())
      .map((i) => {
        const t = pdfjsLib.Util.transform(viewport.transform, i.transform);
        return { x: t[4], y: t[5], w: i.width || 0, text: i.str, bold: checkItemBold(i) };
      });
    if (items.length === 0) continue;

    const groupItemsToLines = (itemList, tol = 3) => {
      const sorted = [...itemList].sort((a, b) => a.y - b.y || a.x - b.x);
      const rows = [];
      sorted.forEach((it) => {
        const last = rows[rows.length - 1];
        if (last && Math.abs(it.y - last.y) <= tol) last.items.push(it);
        else rows.push({ y: it.y, items: [it] });
      });

      const out = [];
      rows.forEach((row) => {
        row.items.sort((a, b) => a.x - b.x);
        const cells = [];
        row.items.forEach((it) => {
          const prev = cells[cells.length - 1];
          // glue glyph runs that touch each other (kerning splits)
          if (prev && it.x >= prev.x && it.x - (prev.x + prev.w) < 1.2) {
            prev.text += it.text;
            prev.w = Math.max(prev.w, it.x + it.w - prev.x);
            prev.bold = prev.bold || it.bold;
          } else {
            cells.push({ x: it.x, w: it.w, text: it.text, bold: it.bold });
          }
        });
        cells.forEach((c) => {
          c.text = c.text.replace(/\s+/g, " ").trim();
        });
        const cleanCells = cells.filter((c) => c.text);
        const lineText = cleanCells.map((c) => c.text).join(" ").trim();
        if (!lineText) return;
        const hasBold = cleanCells.some((c) => c.bold && c.text.length > 1);
        out.push(
          Object.assign(new String(lineText), {
            text: lineText,
            isBold: hasBold,
            cells: cleanCells,
            y: row.y,
            page: pageNum,
          })
        );
      });
      return out;
    };

    // 1. Locate the goods table header on this page
    // Header words may be split over several rows ("Sl" / "No.", "Description of" / "Goods and Services"),
    // so take the TOPMOST of the header words as the start of the table.
    const headerWordItems = items.filter((i) =>
      /^(?:Sl\.?|Sl\s*No\.?|Description\s*of(?:\s*Goods.*)?|HSN\/SAC|Quantity|Qty\.?)$/i.test(i.text.trim())
    );
    const tableHeaderItem =
      headerWordItems.length >= 2
        ? headerWordItems.reduce((a, b) => (b.y < a.y ? b : a))
        : items.find((i) => /Description\s*of\s*Goods|Sl\s*No/i.test(i.text));

    let tableY = null;
    if (tableHeaderItem) tableY = tableHeaderItem.y;
    else if (pageNum === 1) tableY = pageH * 0.4; // first page without a recognisable header

    if (tableY === null) {
      // continuation page: everything is table body
      allLines.push(...groupItemsToLines(items));
      continue;
    }

    const headerItems = items.filter((i) => i.y < tableY - 2);
    const bodyItems = items.filter((i) => i.y >= tableY - 2);

    // 2. Find the vertical divider between the left box (buyer/consignee)
    //    and the right box (challan no, PO, vehicle ...)
    const rightLabels = headerItems.filter(
      (i) =>
        i.x > pageW * 0.35 &&
        /Delivery\s*Note|Dispatch\s*Doc|Buyer.s\s*Order|Mode\/Terms|Other\s*References|Dispatched\s*through|Destination|Motor\s*Vehicle|Bill\s*of\s*Lading|Reference\s*No/i.test(
          i.text
        )
    );
    const splitX = rightLabels.length
      ? Math.min(...rightLabels.map((i) => i.x)) - 4
      : pageW / 2;

    const hasTwoColumns =
      headerItems.some((i) => i.x < splitX) && headerItems.some((i) => i.x >= splitX);

    if (hasTwoColumns) {
      const left = headerItems.filter((i) => i.x < splitX);
      const right = headerItems.filter((i) => i.x >= splitX);
      allLines.push(
        ...groupItemsToLines(left),
        ...groupItemsToLines(right),
        ...groupItemsToLines(bodyItems)
      );
    } else {
      allLines.push(...groupItemsToLines(items));
    }
  }

  return allLines;
}

const NUM_RX =
  /^([\d,]+(?:\.\d+)?)\s*(nos|no|pcs|pc|units?|kgs?|ltrs?|mtrs?|sets?|boxes|box|bdl|rolls?)?\.?$/i;
const UNIT_ONLY_RX = /^(?:nos|no|pcs|pc|units?|kgs?|ltrs?|mtrs?|sets?|boxes|box|bdl|rolls?)\.?$/i;

/**
 * Parses Delivery Note lines into structured header and batch-wise line items
 */
export function parseDeliveryChallanLines(lines) {
  const L = lines.map((l) => String(l)); // plain strings for header parsing
  const fullText = L.join("\n");

  const result = {
    header: {
      challanNo: "",
      challanDate: "",
      client: "",
      shipToAddress: "",
      poNo: "",
      vehicleNo: "",
      transporter: "",
      lrDocketNo: "",
      dispatchType: "full",
    },
    lines: [],
    boxesCount: 0,
    totalQty: 0,
    declaredTotalQty: 0,
    warnings: [],
  };

  // ---------- 1. Delivery Note No. (label first, pattern only as fallback) ----------
  const BAD_TOKEN = /^(?:Dated|Reference|Buyer|Date|Mode|Terms|Other|Delivery|Note|No\.?|Challan)$/i;
  // A word is a date only when the WHOLE word is a real date. The old test also
  // rejected challan numbers such as "26-27/0544".
  const looksLikeDate = (s) => isDateToken(s);
  const pickChallanToken = (str) => {
    const tokens = String(str || "").trim().split(/\s+/);
    for (const t of tokens) {
      const clean = t.replace(/[:,]+$/, "");
      if (!clean || clean.length < 2) continue;
      if (BAD_TOKEN.test(clean)) continue;
      if (!/\d/.test(clean)) continue;
      if (looksLikeDate(clean)) continue;
      return clean.replace(/_/g, "/");
    }
    return "";
  };

  let challanValueLine = -1;
  const labelRx = /(?:Delivery\s*Note(?:\s*No\.?)?|Challan\s*No\.?)/i;
  for (let i = 0; i < L.length && !result.header.challanNo; i++) {
    if (!labelRx.test(L[i])) continue;
    const inline = L[i].match(/(?:Delivery\s*Note(?:\s*No\.?)?|Challan\s*No\.?)\s*[:\-]*(.*)$/i);
    let token = inline ? pickChallanToken(inline[1]) : "";
    if (token) {
      result.header.challanNo = token;
      challanValueLine = i;
      break;
    }
    for (let k = 1; k <= 2 && i + k < L.length; k++) {
      token = pickChallanToken(L[i + k]);
      if (token) {
        result.header.challanNo = token;
        challanValueLine = i + k;
        break;
      }
    }
  }
  if (!result.header.challanNo) {
    const std = fullText.match(/\b(\d{2}-\d{2}[/_][A-Z][/_]\d{3,6})\b/);
    if (std) {
      result.header.challanNo = std[1].replace(/_/g, "/");
      challanValueLine = L.findIndex((l) => l.includes(std[1]));
    }
  }

  // ---------- 2. Date ----------
  const DATE_RX =
    /\b(\d{1,2}[-/. ][A-Za-z]{3,9}[-/. ]\d{2,4}|\d{1,2}[-/.]\d{1,2}[-/.]\d{2,4})\b/;
  let extractedDate = "";
  const tryDateIn = (str) => {
    if (!str) return "";
    const cleaned = result.header.challanNo ? str.replace(result.header.challanNo, " ") : str;
    const m = cleaned.match(DATE_RX);
    return m ? normalizeDate(m[1]) : "";
  };
  if (challanValueLine !== -1) {
    extractedDate = tryDateIn(L[challanValueLine]) || tryDateIn(L[challanValueLine + 1]);
  }
  if (!extractedDate) {
    const datedMatch = fullText.match(
      /\bDated[\s\n:]*(\d{1,2}-[A-Za-z]{3,9}-\d{2,4}|\d{1,2}[-/]\d{1,2}[-/]\d{2,4})/i
    );
    if (datedMatch) extractedDate = normalizeDate(datedMatch[1]);
  }
  if (!extractedDate) {
    const anyDate = fullText.match(/\b(\d{1,2}-[A-Za-z]{3,9}-\d{2,4})\b/);
    if (anyDate) extractedDate = normalizeDate(anyDate[1]);
  }
  if (extractedDate) result.header.challanDate = extractedDate;

  // ---------- 3. Buyer (Bill to) & Address ----------
  // Different challan templates word the label differently: the first label that exists wins.
  const BUYER_LABELS = [
    /Buyer\s*\(Bill\s*to\)/i,
    /\bBill(?:ed)?\s*to\b/i,
    /\bSold\s*to\b/i,
    /\b(?:Customer|Party)(?:\s*Name)?\b(?=\s*[:\-])/i,
    /\bConsignee(?:\s*\(Ship\s*to\))?/i,
    /\bBuyer\b(?![’']?s)(?!\s*Order)/i,
  ];
  let buyerIdx = -1;
  let buyerLabelRx = BUYER_LABELS[0];
  for (const rx of BUYER_LABELS) {
    const i = L.findIndex((l) => rx.test(l));
    if (i !== -1) {
      buyerIdx = i;
      buyerLabelRx = rx;
      break;
    }
  }
  if (buyerIdx !== -1) {
    const inlineClient = L[buyerIdx]
      .replace(new RegExp(buyerLabelRx.source + "[\\s\\n:\\-]*", "i"), "")
      .trim();
    let rawClient = inlineClient || (L[buyerIdx + 1] ? L[buyerIdx + 1].trim() : "");
    rawClient = rawClient.replace(/^M[s\/]\.?\s*/i, "");
    rawClient = rawClient
      .replace(
        /\s*(?:Plot\s*No|Village|Ta\.|GSTIN|State\s*Name|Place\s*of|Delivery\s*Note|Dated|Dispatched)[\s\S]*$/i,
        ""
      )
      .trim();
    if (rawClient) result.header.client = rawClient;

    const startAddrIdx = inlineClient ? buyerIdx + 1 : buyerIdx + 2;
    const addressParts = [];
    for (let i = startAddrIdx; i < Math.min(startAddrIdx + 8, L.length); i++) {
      const line = L[i];
      if (
        /^(?:GSTIN|State\s*Name|Place\s*of|Delivery\s*Note|Buyer[’']s\s*Order|Dispatched|Bill\s*of|Motor)/i.test(
          line
        )
      ) {
        break;
      }
      const cleanLine = line.replace(/\s*(?:GSTIN|State\s*Name|Place\s*of)[\s\S]*$/i, "").trim();
      if (cleanLine && cleanLine !== result.header.client) addressParts.push(cleanLine);
    }
    result.header.shipToAddress = addressParts.join(", ").replace(/,\s*,/g, ",").trim();
  }

  // ---------- 4. Buyer's Order No. / PO Numbers ----------
  // The line is split into WORDS first and only words that are real dates / noise are
  // dropped. The old code cut date-looking pieces out of the TEXT, which also cut the tail off
  // a PO such as "PM-PO/26-27/9266" ("26-27/9266" looks like dd-mm-yyyy) and the PO was lost.
  const PO_LABEL =
    /(?:Buy\s*er[’']s\s*Order\s*No\.?|Purchase\s*Order\s*No\.?|(?:Buyer|Customer)\s*Order|\bOrder\s*No\.?|\bP\.?O\.?\s*(?:No\.?|Number)\b)/i;
  const PO_STOP_WORD =
    /^(?:Order|Buyer|Dated|Ref|Reference|Doc|Docs|No|Nos|Dispatched|Dispatch|Destination|Contact|State|Name|Gujarat|Code|GSTIN|PAN|Phone|Tel|Challan|Delivery|Note|Notes|Terms|Invoice|Bill|Date|Item|Sl|Qty|Quantity|Description|Product|Products)$/i;
  const PO_BLOCK_END =
    /(?:Dispatch\s*Doc|Dispatched\s*through|Bill\s*of|Motor\s*Vehicle|Vehicle|Sl\s*No|Description\s*of|Description|Item\s*Name|Product|Particulars|Quantity|Qty|Rate|Amount|HSN)/i;

  const poIdx = L.findIndex((l) => PO_LABEL.test(l));
  if (poIdx !== -1) {
    const poTokens = [];
    // up to 12 lines: a long PO list is not cut off (the block ends at the next label anyway)
    for (let i = poIdx; i < Math.min(poIdx + 12, L.length); i++) {
      const line = L[i];
      if (i > poIdx && PO_BLOCK_END.test(line)) break;

      let text = line;
      if (i === poIdx) {
        const match = text.match(new RegExp(PO_LABEL.source + "\\s*[:\\-]*(.*)", "i"));
        text = match ? match[1] : "";
      }
      text = text.replace(/\b(?:Other\s*References|Reference\s*No)\b/gi, " ");

      const rawTokens = text.match(/[A-Za-z0-9][A-Za-z0-9\/\-_.]*/g) || [];
      const valid = rawTokens
        .filter((t) => !isDateToken(t))
        .map((t) => t.replace(/[-./_]+$/, ""))
        .filter((t) => {
          if (!t || t.length < 3 || t.length > 40) return false;
          if (!/\d/.test(t)) return false;
          if (PO_STOP_WORD.test(t)) return false;
          if (/^\d{1,2}-[A-Za-z]{3}$/.test(t)) return false; // "16-Sep"
          const mo = t.match(/^([A-Za-z]{3})-\d{2,4}$/);
          if (mo && MONTH_RX.test(mo[1])) return false; // "Sep-26" (but "ABC-123" is kept)
          if (/^[6-9]\d{9}$/.test(t)) return false; // phone number
          if (
            /^\d+\s*(?:mg|ml|gm|g|kg|tab|tabs|cap|caps|box|boxes|nos|pcs|vial|vials|amp|ampoules|ltr|litres)$/i.test(
              t
            )
          ) {
            return false;
          }
          return true;
        });

      poTokens.push(...valid);
      if (i === poIdx && poTokens.length > 0) break;
    }
    const uniquePos = Array.from(new Set(poTokens));
    if (uniquePos.length > 0) result.header.poNo = uniquePos.join(", ");
  }

  // ---------- 5. Motor Vehicle No. ----------
  const vIdx = L.findIndex((l) => /(?:Motor\s*Vehicle\s*No\.?|Vehicle\s*No\.?)/i.test(l));
  if (vIdx !== -1) {
    let vLine = L[vIdx].replace(/(?:Motor\s*Vehicle\s*No\.?|Vehicle\s*No\.?)/i, "").trim();
    vLine = vLine.replace(/^[:\-\s]+/, "").trim();
    const vehRegex = /\b([A-Z]{2}[-\s]?\d{1,2}[-\s]?[A-Z]{1,3}[-\s]?\d{3,4})\b/i;
    const sameLineMatch = vLine.match(vehRegex);
    if (sameLineMatch) {
      result.header.vehicleNo = sameLineMatch[1].replace(/[\s]+/g, "").toUpperCase();
    } else if (
      vLine &&
      !/^(?:Dated|Bill|LR|Terms|Dispatch|Description|Sl|Item|Product|-)/i.test(vLine) &&
      /\d{3,4}/.test(vLine)
    ) {
      result.header.vehicleNo = vLine.toUpperCase();
    } else if (L[vIdx + 1]) {
      const nextLineMatch = L[vIdx + 1].trim().match(vehRegex);
      if (nextLineMatch) {
        result.header.vehicleNo = nextLineMatch[1].replace(/\s+/g, "").toUpperCase();
      }
    }
  }
  if (!result.header.vehicleNo) {
    // no "i" flag - plates are upper case, otherwise ordinary words/numbers matched
    const ind = fullText.match(/\b([A-Z]{2}\s*\d{1,2}\s*[A-Z]{1,3}\s*\d{3,4})\b/);
    if (ind) result.header.vehicleNo = ind[1].replace(/\s+/g, "").toUpperCase();
  }
  if (!result.header.vehicleNo) result.header.vehicleNo = "-";

  // Generic (town-independent) address / header-label detection
  const isAddressLine = (line) => {
    if (!line || line === "-") return false;
    return /(?:Block\s*No|Khata\s*No|Plot\s*No|Survey\s*No|City\s*Survey|House\s*No|Shop\s*No|Office\s*No|GIDC|Estate|Industrial|Complex|Opp\.?|Opposite|Nr\.?|Near|Road|Street|Lane|B\/h|Behind|Highway|Cross\s*Road|Phase|Sector|Zone|Village|Ta\.|Dist\.?|Pincode|Pin\s*Code|\b\d{6}\b|GSTIN|State\s*Name|Place\s*of)/i.test(
      line
    );
  };

  const isExcludedHeaderLine = (line) => {
    if (!line || line === "-") return true;
    const cleaned = line.trim();
    if (
      /^(?:Bill\s*of|LR|Motor\s*Vehicle|Vehicle\s*No|Destination|Dated|Terms|Dispatch\s*Doc|Buyer|Description|Sl\s*No|HSN)/i.test(
        cleaned
      )
    ) {
      return true;
    }
    if (isAddressLine(cleaned)) return true;
    if (result.header.client) {
      const clientLower = result.header.client.toLowerCase();
      const lineLower = cleaned.toLowerCase();
      if (
        lineLower.includes(clientLower) ||
        (clientLower.length > 5 && clientLower.includes(lineLower))
      ) {
        return true;
      }
    }
    if (/^M[\/s]\.?\s*/i.test(cleaned)) return true;
    return false;
  };

  // Tally prints a value UNDER its label: the cell of the next line that starts where the label does
  const valueUnder = (idx, labelRx) => {
    const label = (lines[idx]?.cells || []).find((c) => labelRx.test(c.text));
    const under = label && (lines[idx + 1]?.cells || []).find((c) => Math.abs(c.x - label.x) <= 4);
    const text = under ? under.text.trim() : "";
    const isLabel = /^(?:Dispatch|Destination|Bill\s*of|Motor|Vehicle|LR\s*No|Terms|Delivery\s*Note|Buyer|Reference|Other|Mode|Dated|Sl\b|Description)/i;
    return text && !isLabel.test(text) ? text : "";
  };

  // ---------- 6. Transporter ----------
  const tIdx = L.findIndex((l) => /Dispatched\s*through/i.test(l));
  result.header.transporter = "-";
  if (tIdx !== -1) {
    let tText = L[tIdx].replace(/Dispatched\s*through/i, "").trim();
    tText = tText.replace(/^[:\-\s]+/, "").trim();
    tText = tText.replace(/\s*(?:Destination|Motor|Bill)[\s\S]*$/i, "").trim();
    if (tText && !isExcludedHeaderLine(tText)) result.header.transporter = tText;
    else result.header.transporter = valueUnder(tIdx, /Dispatched\s*through/i) || "-";
  }

  // ---------- 7. LR / Docket No. ----------
  const lrIdx = L.findIndex((l) => /(?:Bill\s*of\s*Lading\/LR-RR\s*No\.?|LR\s*No\.?)/i.test(l));
  result.header.lrDocketNo = "-";
  if (lrIdx !== -1) {
    let lrText = L[lrIdx]
      .replace(/(?:Bill\s*of\s*Lading\/LR-RR\s*No\.?|LR\s*No\.?)/i, "")
      .trim();
    lrText = lrText.replace(/^[:\-\s]+/, "").trim();
    lrText = lrText.replace(/\s*(?:Motor\s*Vehicle|Destination)[\s\S]*$/i, "").trim();
    if (lrText && !isExcludedHeaderLine(lrText)) result.header.lrDocketNo = lrText;
    else result.header.lrDocketNo = valueUnder(lrIdx, /(?:Bill\s*of\s*Lading|LR\s*No)/i) || "-";
  }

  // Packaging / breakdown / specs lines that must NOT be treated as product names
  const isPackagingOrNonProductLine = (str) => {
    if (!str) return true;
    const s = String(str).trim();
    if (/\b(?:Shipper|Shipepr|Shiper|Shippr|Shp)\b/i.test(s)) return true;
    if (/\bx\s*\d+\s*(?:Nos|Pcs|units|Nso)?\s*=/i.test(s)) return true;
    if (/---\s*(?:B\.?\s*NO|WITHOUT|WITH\s*OUT)/i.test(s)) return true;
    if (/^\d+\s*[xX*]\s*\d+(?:\s*[xX*]\s*\d+)?\s*(?:mm|cm|inch)?(?:\s*,|\s*$)/i.test(s)) return true;
    return false;
  };

  // ---------- 8. Box count ----------
  const shipperMatches = fullText.matchAll(
    /(\d+)\s*(?:Shipper|Shipepr|Shiper|Shippr|Shp|Carton|Box)\s*x/gi
  );
  let totalBoxes = 0;
  for (const match of shipperMatches) totalBoxes += parseInt(match[1], 10) || 0;
  result.boxesCount = totalBoxes;

  // ---------- 9. Items & Batch extraction ----------
  // The header can be split over lines ("Description of" / "Goods and Services"), so score each line
  const headerScore = (l) => {
    let n = 0;
    if (/(^|\s)Sl(\s|\.|$)/i.test(l)) n++;
    if (/Description\s*of/i.test(l)) n++;
    if (/HSN\/SAC/i.test(l)) n++;
    if (/\b(?:Quantity|Qty)\b/i.test(l)) n++;
    return n;
  };
  let goodsStartIdx = L.findIndex((l) => headerScore(l) >= 2);
  if (goodsStartIdx === -1) {
    goodsStartIdx = L.findIndex(
      (l) => headerScore(l) >= 1 || /Goods\s*and\s*Services|Description\s*of\s*Goods/i.test(l)
    );
  }

  // ---------- Client candidates (used to find the REAL ERP client name) ----------
  // The name printed on a challan is often shorter / different from the ERP master name.
  // So besides the single extracted name we keep the text around EVERY buyer-like label,
  // and (as a last resort) all lines above the goods table. resolveErpClientName() then
  // finds the ERP client whose words appear in that text.
  {
    const blocks = [];
    if (result.header.client) blocks.push(result.header.client);
    const STOP = /^(?:GSTIN|State\s*Name|Place\s*of|Delivery\s*Note|Buyer[’']s\s*Order|Dispatched|Bill\s*of|Motor|Dispatch\s*Doc)/i;
    BUYER_LABELS.forEach((rx) => {
      L.forEach((line, i) => {
        if (!rx.test(line)) return;
        const parts = [line.replace(new RegExp(rx.source, "i"), " ")];
        for (let k = 1; k <= 3 && i + k < L.length; k++) {
          if (STOP.test(L[i + k])) break;
          parts.push(L[i + k]);
        }
        blocks.push(parts.join(" "));
      });
    });
    result.header.clientCandidates = Array.from(new Set(blocks.map((b) => b.trim()).filter(Boolean)));
    const headEnd = goodsStartIdx > 0 ? goodsStartIdx : Math.min(L.length, 25);
    result.header.clientFallbackLines = L.slice(0, headEnd).map((x) => x.trim()).filter(Boolean);
  }

  // Quantity column position (taken from the table header, so quantity is read
  // from the right column instead of "last number on the line")
  let qtyHeader = null;
  if (goodsStartIdx !== -1) {
    for (let i = Math.max(0, goodsStartIdx - 1); i < Math.min(lines.length, goodsStartIdx + 4); i++) {
      const cell = (lines[i].cells || []).find((c) => /^(?:Quantity|Qty)\.?$/i.test(c.text.trim()));
      if (cell) {
        qtyHeader = { l: cell.x, c: cell.x + cell.w / 2, r: cell.x + cell.w };
        break;
      }
    }
  }

  // Reads quantity + name from one item row using cell positions
  const readItemRow = (line, serial) => {
    const cells = line.cells;
    if (!cells || cells.length === 0) return null;
    const startIdx = cells[0].text.trim() === serial ? 1 : 0;

    const cands = [];
    cells.forEach((c, idx) => {
      if (idx < startIdx) return;
      const m = c.text.trim().match(NUM_RX);
      if (m) cands.push({ idx, c, num: parseNum(m[1]), hasUnit: Boolean(m[2]), raw: m[1] });
    });

    let chosen = null;
    if (qtyHeader) {
      let best = null;
      const nonHsn = cands.filter((cd) => cd.hasUnit || !/^\d{4,8}$/.test(cd.raw));
      (nonHsn.length ? nonHsn : cands).forEach((cd) => {
        const d = Math.min(
          Math.abs(cd.c.x - qtyHeader.l),
          Math.abs(cd.c.x + cd.c.w / 2 - qtyHeader.c),
          Math.abs(cd.c.x + cd.c.w - qtyHeader.r)
        );
        if (d <= 30 && (!best || d < best.d)) best = { cd, d };
      });
      if (best) chosen = best.cd;
    }
    if (!chosen) {
      // No header position: only trust numbers that look like quantities
      const strong = cands.filter(
        (cd) => !/^\d{6,8}$/.test(cd.raw) && (cd.hasUnit || /[.,]/.test(cd.raw))
      );
      if (strong.length) chosen = strong[strong.length - 1];
    }

    const nameCells = [];
    cells.forEach((c, idx) => {
      if (idx < startIdx) return;
      if (chosen) {
        if (idx >= chosen.idx) return; // qty, unit, rate, amount columns are not part of the name
        if (/^\d{4,8}$/.test(c.text.trim()) && idx > startIdx) return; // HSN / SAC
      }
      nameCells.push(c.text);
    });
    let name = nameCells.join(" ").trim();
    if (startIdx === 0) name = name.replace(new RegExp(`^${serial}\\s+`), "");

    const hsnCell = cells.find(
      (c, idx) => idx > startIdx && (!chosen || idx < chosen.idx) && /^\d{4,8}$/.test(c.text.trim())
    );
    return { qty: chosen ? chosen.num : 0, name, hsn: hsnCell ? hsnCell.text.trim() : "" };
  };

  const scanItems = (relaxed) => {
    let inGoods = false;
    let expectedNo = 1;
    let currentItem = null;
    let declaredTotal = 0;
    const found = [];

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      const normalizeLine = (s) =>
        String(s)
          .replace(/\bB\s*\.?\s*No(?![A-Za-z])\s*\.?\s*(?=[A-Za-z0-9])/gi, "B.No. ")
          .replace(/\bBatch\s*No\.?\s*[:\-]?\s*/gi, "B.No. ")
          .replace(/(\d)\s*(shipper|shipepr|shiper|shippr|shp)/gi, "$1 $2")
          .replace(/\s+/g, " ")
          .trim();
      const lineText = normalizeLine(String(line));

      if (!inGoods && i === goodsStartIdx) {
        inGoods = true;
        continue;
      }
      if (!inGoods) continue;
      if (/Description\s*of\s*Goods/i.test(lineText) && !currentItem) continue;

      // "Total" only ends the table when it is the total row itself
      // ("Total", "Total 5,000 Nos"), not when a product name starts with the word "Total".
      if (
        /^Total\b(?!\s*[A-Za-z])/i.test(lineText) ||
        /Company[’']s\s*PAN/i.test(lineText) ||
        /Recd\.\s*in\s*Good/i.test(lineText)
      ) {
        const tm = lineText.match(/Total\s*([\d,]+(?:\.\d+)?)/i);
        if (tm) declaredTotal = parseNum(tm[1]);
        if (currentItem) {
          found.push(currentItem);
          currentItem = null;
        }
        break;
      }

      // ---- new item row: detected by the serial number sequence (works for any template)
      const itemStartMatch = lineText.match(/^(\d+)\s+([A-Za-z0-9].*)$/);
      const isExcluded = isPackagingOrNonProductLine(lineText);
      let isItemStart = false;
      if (itemStartMatch && !isExcluded && !/^(?:nos|pcs)\b/i.test(itemStartMatch[2])) {
        if (!relaxed) isItemStart = Number(itemStartMatch[1]) === expectedNo;
        else isItemStart = /[A-Za-z]{3,}/.test(itemStartMatch[2]);
      }

      if (isItemStart) {
        if (currentItem) found.push(currentItem);
        expectedNo = Number(itemStartMatch[1]) + 1;

        let productName = "";
        let totalQty = 0;
        let hsn = "";
        const row = readItemRow(line, itemStartMatch[1]);
        if (row && row.name) {
          productName = row.name;
          hsn = row.hsn || "";
          totalQty = row.qty;
        } else {
          // text-only fallback (requires a unit so product numbers are never taken as quantity)
          const rest = itemStartMatch[2];
          const qm = rest.match(/(\d{6,8})?\s*([\d,]+(?:\.\d+)?)\s*(?:nos|pcs)\s*$/i);
          productName = rest;
          if (qm) {
            totalQty = parseNum(qm[2]);
            productName = rest.replace(qm[0], "").trim();
          }
        }

        currentItem = {
          itemNo: itemStartMatch[1],
          productName: productName.trim(),
          totalQty,
          hsn,
          batches: [],
        };
        continue;
      }

      if (!currentItem) continue;

      // ---- WITHOUT batch line
      const withoutMatch = lineText.match(
        /(?:---\s*)?(?:WITHOUT|WITH\s*OUT)\s*(?:B\.?\s*NO\.?|BATCH)?[-:,.\s]*([\d,]+(?:\.\d+)?)\s*(?:NOS|PCS|units)?\s*$/i
      );
      if (withoutMatch) {
        const q = parseNum(withoutMatch[1]);
        if (q > 0) {
          currentItem.batches.push({ batchNo: "WITHOUT BATCH", qty: q });
          continue;
        }
      }

      // ---- batch line
      // The quantity is searched ONLY in the text after the "B.No." label, and a
      // batch name must exist BEFORE any separator. Otherwise "B.No.-1388" was read
      // as batch "1388" with quantity 1388.
      const isWithoutLine = /(?:WITHOUT|WITH\s*OUT)/i.test(lineText);
      if (!isWithoutLine && /(?:\bB\s*\.?\s*NO(?![A-Za-z])|\bBATCH)/i.test(lineText)) {
        const afterBNo = lineText
          .replace(/^[\s\S]*?(?:\bB\s*\.?\s*NO(?![A-Za-z])\.?|\bBATCH(?:\s*NO\.?)?)[-:,.\s]*/i, "")
          .trim();

        // 1) "ABC123 500 Nos"
        const qtyUnit = afterBNo.match(/^(\S.*?)[\s:=\-]*([\d,]+(?:\.\d+)?)\s*(?:NOS|PCS|units)\s*$/i);
        // 2) "ABC123 :- 500" / "ABC123 = 500" (needs a batch name BEFORE the separator)
        const qtySep = afterBNo.match(/^(\S.*?)(?:\s+[:=\-]+|[:=]+)\s*([\d,]+(?:\.\d+)?)\s*$/);
        const m = qtyUnit || qtySep;

        if (m) {
          const cleanBatchNo = m[1].replace(/[:\-\u2010-\u2015=\s]+$/, "").trim();
          const batchQty = parseNum(m[2]);
          if (cleanBatchNo && batchQty > 0) {
            currentItem.batches.push({ batchNo: cleanBatchNo, qty: batchQty });
            continue;
          }
        }

        // 3) Only a batch number, no quantity (e.g. "B.No.-1388"):
        //    the quantity is taken from the item row after the scan
        if (/^[A-Za-z0-9][A-Za-z0-9\-_/]*$/.test(afterBNo)) {
          currentItem.batches.push({ batchNo: afterBNo, qty: null, packSum: 0 });
          continue;
        }
      }

      // ---- optional "(Order Qty: 500 | Balance: 100)" sub line
      const orderBalMatch = lineText.match(/Order\s*Qty\s*:\s*([\d,]+)\s*\|\s*Balance\s*:\s*([\d,]+)/i);
      if (orderBalMatch && currentItem.batches.length > 0) {
        const lastBatch = currentItem.batches[currentItem.batches.length - 1];
        lastBatch.ordered = parseNum(orderBalMatch[1]);
        lastBatch.balance = parseNum(orderBalMatch[2]);
        continue;
      }

      // "1000 Nos x 8 Shipper =8000" / "530 Nos X1 Shipper =530"
      const packMatch = lineText.match(/(?:shipper|shipepr|shiper|shippr|shp)\s*=?\s*([\d,]+)\s*$/i);
      if (packMatch && currentItem.batches.length > 0) {
        const lb = currentItem.batches[currentItem.batches.length - 1];
        if (lb.qty == null) {
          lb.packSum = (lb.packSum || 0) + parseNum(packMatch[1]);
          continue;
        }
      }

      // ---- quantity on a continuation line (needs a unit)
      if (currentItem.totalQty === 0 && !isExcluded) {
        const lq = lineText.match(/([\d,]+(?:\.\d+)?)\s*(?:nos|pcs)\s*$/i);
        if (lq) {
          currentItem.totalQty = parseNum(lq[1]);
          continue;
        }
      }

      if (/\bB\.?\s*No|batch/i.test(lineText)) {
        result.warnings.push(`Line not understood: "${lineText}" (check batches for item ${currentItem.itemNo}).`);
      }
    }

    if (currentItem) found.push(currentItem);
    return { found, declaredTotal };
  };

  let scan = scanItems(false);
  if (scan.found.length === 0) scan = scanItems(true);
  // Service rows (SAC code 99xx, freight, design charges ...) are not goods to dispatch
  const SERVICE_NAME_RX =
    /\b(?:freight|design\s*charges?|loading\s*charges?|transport(?:ation)?\s*charges?|courier\s*charges?|packing\s*charges?)\b/i;
  let skippedServiceQty = 0;
  const items = scan.found.filter((it) => {
    const isService = /^99\d{2,6}$/.test(it.hsn || "") || SERVICE_NAME_RX.test(it.productName || "");
    if (isService) skippedServiceQty += it.totalQty || 0;
    return !isService;
  });
  result.declaredTotalQty = scan.declaredTotal ? Math.max(0, scan.declaredTotal - skippedServiceQty) : 0;

  // ---------- Convert items to dispatch rows + quantity checks ----------
  const dispatchRows = [];
  items.forEach((item) => {
    item.batches.forEach((b) => {
      if (b.qty == null && b.packSum > 0) b.qty = b.packSum;
    });
    // Batches that had no quantity on their line: take it from the item total
    const unknown = item.batches.filter((b) => b.qty == null);
    if (unknown.length > 0) {
      const known = item.batches.reduce((a, b) => a + (b.qty || 0), 0);
      if (unknown.length === 1 && item.totalQty > 0) {
        unknown[0].qty = Math.max(0, item.totalQty - known);
      } else {
        unknown.forEach((b) => (b.qty = 0)); // several unknown: user must enter
        result.warnings.push(
          `Item ${item.itemNo} "${item.productName}": batch quantity not found, please enter it.`
        );
      }
    }

    let itemWarning = "";
    if (item.batches.length > 0) {
      const batchSum = item.batches.reduce((a, b) => a + (b.qty || 0), 0);
      if (item.totalQty > 0 && Math.abs(batchSum - item.totalQty) > 0.0001) {
        itemWarning = `Batch total (${batchSum}) differs from item quantity (${item.totalQty})`;
        result.warnings.push(`Item ${item.itemNo} "${item.productName}": ${itemWarning}.`);
      }
    } else if (!item.totalQty) {
      itemWarning = "Quantity not detected - please enter it";
      result.warnings.push(`Item ${item.itemNo} "${item.productName}": quantity not detected.`);
    }

    if (item.batches.length > 0) {
      item.batches.forEach((b) => {
        dispatchRows.push({
          id: nextRowId(),
          sobLine: "",
          productName: item.productName,
          batchNo: b.batchNo,
          ordered: b.ordered || 0,
          alreadyDisp: 0,
          balance: b.balance !== undefined ? b.balance : 0,
          dispatchQty: b.qty,
          uom: "Pcs",
          source: "From Challan",
          qtyWarning: itemWarning,
        });
      });
    } else {
      dispatchRows.push({
        id: nextRowId(),
        sobLine: "",
        productName: item.productName,
        batchNo: "",
        ordered: 0,
        alreadyDisp: 0,
        balance: 0,
        dispatchQty: item.totalQty,
        uom: "Pcs",
        source: "From Challan",
        qtyWarning: itemWarning,
      });
    }
  });

  result.lines = dispatchRows;
  result.totalQty = dispatchRows.reduce((acc, r) => acc + (r.dispatchQty || 0), 0);

  return result;
}

/**
 * Helper to clean and normalize strings for comparison
 */
function cleanAlphanumeric(str) {
  return String(str || "")
    .toLowerCase()
    .replace(/[^a-z0-9]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** Quantity of an SOB / job-card batch, whichever field the API used */
export function getBatchQty(b) {
  if (!b) return 0;
  return Number(b.qty) || Number(b.orderQty) || Number(b.productionQty) || 0;
}

/**
 * Helper to extract size/strength tokens like 100gm, 250gm, 500mg, 50ml, etc.
 */
export function extractSizeTokens(str) {
  const matches = String(str || "").match(/\b\d+\s*(?:gm|ml|mg|kg|mcg)\b/gi);
  return matches ? matches.map((m) => m.toLowerCase().replace(/\s+/g, "")) : [];
}

/**
 * Helper to extract pack configuration tokens like 1x10, 10x1x10, 10x10, 3x10, etc.
 */
export function extractPackTokens(str) {
  const matches = String(str || "").match(/\b\d+\s*[xX*]\s*\d+(?:\s*[xX*]\s*\d+)?/gi);
  return matches ? matches.map((m) => m.toLowerCase().replace(/\s+/g, "").replace(/\*/g, "x")) : [];
}

/**
 * Helper to extract paper/sheet format tokens like A/16, A/4, A/8, A/2
 */
export function extractPaperFormatTokens(str) {
  if (!str) return [];
  const s = String(str);
  const matches = s.match(
    /\b(?:[a-zA-Z]\s*[\/\-]\s*\d+|\b[a-zA-Z]\s*(?:16|4|8|2|32)\b|\b\d+\s*[\/\-]\s*(?:16|4|8|2|32)\b)/gi
  );
  if (!matches) return [];
  return matches
    .map((m) => m.toLowerCase().replace(/[^a-z0-9]/g, ""))
    .filter(
      (tok) => /^(?:a16|a4|a8|a2|a32|a1|116|14|18|12)$/i.test(tok) || /^[a-z]\d+$/i.test(tok)
    );
}

/**
 * Extracts packaging type: "sticker", "leaflet", "catchcover", "outer" or "carton"
 */
export function extractPackagingType(rawName) {
  if (!rawName) return null;
  const s = String(rawName).toLowerCase();

  if (/\b(?:stickers?|labels?|lables?|self\s*adhesive)\b/i.test(s)) return "sticker";
  if (/\b(?:leaflet|leaflets|insert|inserts|insrt|literature|literatures|litreture)\b/i.test(s)) {
    return "leaflet";
  }
  if (hasCatchCover(s)) return "catchcover";

  const isOuter = /\b(?:outer|outers|shipper|shippers|master\s*carton)\b/i.test(s);
  const isInner = /\b(?:inner|inners|ineer|unit\s*box|mono\s*carton)\b/i.test(s);
  const isCarton = /\b(?:carton|cartons|box|boxes|bx)\b/i.test(s);

  if (isOuter && !isInner) return "outer";
  if (isInner || isCarton) return "carton";
  return null;
}

/**
 * Checks whether two product names have incompatible packaging types / dosage forms.
 * (Box vs Insert vs Label vs Catch cover, Inner vs Outer, Tab vs Cap vs Susp vs Inj)
 * NOTE: product-variant words (forte, plus, facewash ...) are NOT handled here with a
 * fixed list. They are handled dynamically by significantWordsAgree() below, which learns
 * from the ERP product names.
 */
export function hasIncompatiblePackagingTypes(nameA, nameB) {
  if (!nameA || !nameB) return false;
  const sA = String(nameA).toLowerCase();
  const sB = String(nameB).toLowerCase();

  const boxRx =
    /\b(?:box|boxes|bx|carton|cartons|outer|outers|inner|inners|ineer|unit\s*box|mono\s*carton|shipper|shippers)\b/i;
  const insertRx = /\b(?:insert|inserts|insrt|leaflet|leaflets|literature|literatures|litreture)\b/i;
  const labelRx = /\b(?:label|labels|lable|lables|sticker|stickers|self\s*adhesive)\b/i;

  const isBoxA = boxRx.test(sA), isBoxB = boxRx.test(sB);
  const isInsertA = insertRx.test(sA), isInsertB = insertRx.test(sB);
  const isLabelA = labelRx.test(sA), isLabelB = labelRx.test(sB);
  const isCCA = hasCatchCover(sA), isCCB = hasCatchCover(sB);

  if ((isBoxA && isInsertB) || (isInsertA && isBoxB)) return true;
  if ((isBoxA && isLabelB) || (isLabelA && isBoxB)) return true;
  if ((isInsertA && isLabelB) || (isLabelA && isInsertB)) return true;
  if (isCCA && (isBoxB || isInsertB || isLabelB)) return true;
  if (isCCB && (isBoxA || isInsertA || isLabelA)) return true;

  const isInnerA = /\b(?:inner|inners|ineer)\b/i.test(sA);
  const isInnerB = /\b(?:inner|inners|ineer)\b/i.test(sB);
  const isOuterA = /\b(?:outer|outers)\b/i.test(sA);
  const isOuterB = /\b(?:outer|outers)\b/i.test(sB);
  if ((isOuterA && isInnerB) || (isInnerA && isOuterB)) return true;

  // Dosage forms
  const suspRx = /\b(?:suspensions?|suspe|susp|syrups?|syp|drops?)\b/i;
  const tabRx = /\b(?:tablets?|tabs?)\b/i;
  const capRx = /\b(?:capsules?|caps?)\b/i;
  const injRx = /\b(?:injections?|inj|vials?|ampoules?|amps?)\b/i;
  const sa = suspRx.test(sA), sb = suspRx.test(sB);
  const ta = tabRx.test(sA), tb = tabRx.test(sB);
  const ca = capRx.test(sA), cb = capRx.test(sB);
  const ia = injRx.test(sA), ib = injRx.test(sB);

  if ((sa && tb) || (ta && sb)) return true;
  if ((sa && cb) || (ca && sb)) return true;
  if ((ta && cb) || (ca && tb)) return true;
  if ((ia && (tb || sb || cb)) || (ib && (ta || sa || ca))) return true;

  const typeA = extractPackagingType(nameA);
  const typeB = extractPackagingType(nameB);
  if (typeA && typeB && typeA !== typeB) {
    if ((typeA === "outer" || typeA === "carton") && (typeB === "outer" || typeB === "carton")) {
      return false;
    }
    return true;
  }

  return false;
}

/**
 * Normalizes product name to absorb naming differences between challan PDFs and ERP masters.
 */
export function normalizeProductNameForMatch(name) {
  if (!name) return "";
  let s = String(name).toLowerCase();

  s = s.replace(
    /\([^)]*(?:fbb|uv|uvd|drip|emboss|foil|metpet|gloss|matt|coating|lamination|varnish)[^)]*\)/gi,
    " "
  );
  s = s.replace(/[()]/g, " ");
  s = s.replace(/(\d+)(tab|tabs|cap|caps|syp|inj|bx|box)\b/gi, "$1 $2");
  s = s.replace(/\b(\d+)\s*[xX*]\s*(\d+)(?:\s*[xX*]\s*(\d+))?\b/gi, (m, a, b, c) =>
    c ? `${a}x${b}x${c}` : `${a}x${b}`
  );
  s = s.replace(/\b([a-zA-Z])\s*[\/\-]\s*(\d+)\b/gi, "$1$2");

  s = s.replace(/\b(?:drops|drop)\b/g, "drop");
  s = s.replace(/\b(?:boxes|box|bx)\b/g, "box");
  s = s.replace(/\b(?:cartons|carton)\b/g, "box");
  s = s.replace(/\b(?:outers|outer)\b/g, "outer");
  s = s.replace(/\b(?:ineer|inners|inner)\b/g, "inner");
  s = s.replace(/\b(?:leaflets?|inserts?|literatures?|litretures?|insrt)\b/g, "leaflet");
  // "10 cc" is a volume (1 cc = 1 ml); handled first so it is not mistaken for a catch cover
  s = s.replace(/(\d)\s*cc\b/gi, "$1ml");
  s = s.replace(/\bcatch\s*covers?\b|\bcatchcovers?\b|\bc\s*\.\s*c(?:\.|\b)|\bcc\b/gi, "catchcover");
  s = s.replace(/\b(?:labels?|lables?|stickers?)\b/g, "label");
  s = s.replace(/\b(?:sachets|sachet)\b/g, "sachet");
  s = s.replace(/\b(?:syrups?|syrup|syp)\b/g, "syrup");
  s = s.replace(/\b(?:tablets?|tablet|tabs|tab)\b/g, "tab");
  s = s.replace(/\b(?:capsules?|capsule|caps|cap)\b/g, "cap");
  s = s.replace(/\b(?:injections?|injection|inj)\b/g, "inj");
  s = s.replace(/\b(?:suspensions?|suspe|susp)\b/g, "susp");
  s = s.replace(/\b(?:ointments|ointment|oint)\b/g, "ointment");

  s = s.replace(/(\d+)\s*(?:gms?|gm|g)\b/gi, "$1gm");
  s = s.replace(/(\d+)\s*(?:mls?|ml)\b/gi, "$1ml");
  s = s.replace(/(\d+)\s*(?:mgs?|mg)\b/gi, "$1mg");
  s = s.replace(/(\d+)\s*(?:kgs?|kg)\b/gi, "$1kg");
  s = s.replace(/(\d+)\s*(?:mcgs?|mcg)\b/gi, "$1mcg");

  s = s.replace(
    /\b(?:dripoff|drip|off|emboss|embossed|embos|fbbuvd|fbbuv|fbb|uvd|uv|foils|foil|lamination|gloss|matt|coating|metpet|varnish)\b/gi,
    " "
  );

  return cleanAlphanumeric(s);
}

/**
 * Extracts distinguishing product search keywords for ERP queries
 */
export function extractProductSearchKeywords(productName) {
  if (!productName) return [];
  const clean = normalizeProductNameForMatch(productName);
  const ignore = new Set([
    "box", "carton", "pack", "packs", "leaflet", "insert", "literature", "litreture",
    "catchcover", "cc", "nos", "pcs", "with", "inside", "clr", "printing", "plain",
    "printed", "fbb", "uv", "uvd", "dripoff", "emboss", "foil", "white", "size", "gsm",
  ]);
  return clean
    .split(/\s+/)
    .filter((w) => w.length >= 3 && !ignore.has(w) && !isMasterWord(w) && !/^\d+$/.test(w));
}

/**
 * Generic packaging / dosage-form / formulation-modifier words that are never a brand.
 * (Client-specific words from earlier tests were removed - see buildGenericTokenSet.)
 */
/**
 * The masters' own words (owner 2026-11-21): category names (Box, Catch Cover, a factory's own "Sleeve") and process
 * option names (coatings, laminations, pestings, bindings, foil and emboss types) are never a product's brand, so they
 * are left out when names are compared, with the generic packaging words below. The dispatch screen sets them from the
 * masters the app shell loads (setMasterVocabulary)
 */
let MASTER_WORDS = new Set();
export function setMasterVocabulary(names = []) {
  MASTER_WORDS = new Set((names || []).flatMap((n) => {
    const words = String(n || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim().split(/\s+/).filter((w) => w.length >= 2);
    return words.length > 1 ? [...words, words.join("")] : words;
  }));
}
const isMasterWord = (w) => MASTER_WORDS.has(w);

export const PHARMA_PACKAGING_STOP_WORDS = new Set([
  "tab", "tabs", "tablet", "tablets", "cap", "caps", "capsule", "capsules",
  "syr", "syrup", "syp", "inj", "injection", "dry", "suspension", "susp", "suspe",
  "drops", "drop", "ointment", "oint", "cream", "gel", "lotion",
  "strip", "strips", "blister", "bottle", "bottles", "jar", "jars", "pouch", "pouches",
  "sachet", "sachets", "sac", "unit", "mono", "master",
  "box", "boxes", "bx", "pcs", "pack", "packs",
  "insert", "inserts", "insrt", "leaflet", "leaflets", "literature", "literatures", "litreture",
  "catchcover", "catchcovers", "cc", "carton", "cartons",
  "label", "labels", "lable", "lables", "outer", "outers", "inner", "inners", "ineer",
  "shipper", "shippers", "sticker", "stickers", "printed", "plain",
  "for", "and", "the", "with", "of", "in", "by", "from",
  "pv", "al", "alu", "foil", "white", "size", "gsm",
  "mg", "gm", "g", "ml", "kg", "mcg",
  "forte", "plus", "ds", "sr", "mr", "cr", "er", "xl", "tr", "pr",
  "gold", "ultra", "max", "pro", "kid", "kids", "junior", "advance", "advanced",
  "active", "sugarfree", "sugar", "free", "fresh", "cool", "relief", "daily",
  "total", "care", "prime", "forte6", "forte10",
  "masala", "powder", "mix", "pure", "special", "regular", "export",
  "fbbuv", "fbbuvd", "fbb", "uv", "uvd", "emboss", "embossed", "embos", "dripoff", "clr", "printing",
]);

/**
 * Learns generic words from the ERP itself: a word that appears in product names of
 * many DIFFERENT clients is packaging vocabulary, a brand belongs to one client.
 * Returns an empty set when there is not enough data.
 */
export function buildGenericTokenSet(sobList = []) {
  const clientsByToken = new Map();
  const allClients = new Set();
  (sobList || []).forEach((s) => {
    const name =
      s.product?.productName ||
      s.productName ||
      (Array.isArray(s.products) ? s.products.map((p) => p?.productName || "").join(" ") : "") ||
      "";
    const client = String(
      s.client?.clientName || s.clientName || (typeof s.client === "string" ? s.client : "") || ""
    )
      .toLowerCase()
      .trim();
    if (!name || !client) return;
    allClients.add(client);
    new Set(normalizeProductNameForMatch(name).split(" ")).forEach((t) => {
      if (!t || t.length < 2 || /\d/.test(t)) return;
      if (!clientsByToken.has(t)) clientsByToken.set(t, new Set());
      clientsByToken.get(t).add(client);
    });
  });
  const generic = new Set();
  if (allClients.size < 4) return generic;
  clientsByToken.forEach((set, token) => {
    if (set.size >= 3 && set.size / allClients.size >= 0.25) generic.add(token);
  });
  return generic;
}

/**
 * Levenshtein Distance for typo/OCR tolerance
 */
export function levenshteinDistance(s1, s2) {
  if (s1 === s2) return 0;
  if (!s1) return s2 ? s2.length : 0;
  if (!s2) return s1.length;
  const m = s1.length;
  const n = s2.length;
  const dp = Array.from({ length: m + 1 }, () => new Array(n + 1).fill(0));
  for (let i = 0; i <= m; i++) dp[i][0] = i;
  for (let j = 0; j <= n; j++) dp[0][j] = j;
  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      const cost = s1[i - 1] === s2[j - 1] ? 0 : 1;
      dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + cost);
    }
  }
  return dp[m][n];
}

/**
 * Checks if two words match directly, as plurals, or within edit distance for typos
 */
export function isWordMatch(w1, w2) {
  if (!w1 || !w2) return false;
  if (w1 === w2) return true;
  const minLen = Math.min(w1.length, w2.length);
  const maxLen = Math.max(w1.length, w2.length);

  if (w1 + "s" === w2 || w2 + "s" === w1) return true;
  if (w1 + "es" === w2 || w2 + "es" === w1) return true;

  if (minLen <= 4) return false;

  if (minLen >= 5 && maxLen - minLen <= 1) {
    if (levenshteinDistance(w1, w2) <= 1) return true;
  } else if (minLen >= 7 && maxLen - minLen <= 2) {
    const dist = levenshteinDistance(w1, w2);
    if (dist <= 2 && (w1.startsWith(w2.slice(0, 3)) || w2.startsWith(w1.slice(0, 3)))) return true;
  }

  if (minLen >= 7 && maxLen - minLen <= 2 && (w1.startsWith(w2) || w2.startsWith(w1))) {
    return true;
  }
  return false;
}

/**
 * Two brand-token lists match only when ALL distinguishing words of one list
 * appear in the other (or both are the same words written joined / split differently).
 * Before, ONE shared word was enough, so "Kasuri Methi" matched "Methi Khakhara".
 */
export function areBrandTokensMatching(tokensA, tokensB) {
  if (!tokensA || !tokensB || tokensA.length === 0 || tokensB.length === 0) return false;
  const covered = (from, inList) => from.every((t) => inList.some((o) => isWordMatch(t, o)));
  if (covered(tokensA, tokensB) || covered(tokensB, tokensA)) return true;
  // "kasuri methi" vs "kasurimethi"
  return isWordMatch(tokensA.join(""), tokensB.join(""));
}

/**
 * Extracts standalone model/brand numbers like 39 in "Vita 39"
 */
export function extractStandaloneNumbers(str) {
  const norm = normalizeProductNameForMatch(str);
  const matches = norm.match(/\b\d+\b/g);
  return matches ? matches.filter((n) => n.length <= 4) : [];
}

/**
 * Extracts distinct brand / flavor tokens from a product name,
 * filtering out packaging stop words, numbers, sizes, client-name tokens
 * and (optionally) generic words learned from the ERP.
 */
export function extractDistinctBrandTokens(productName, clientName = "", extraStop = null) {
  if (!productName) return [];
  const clean = normalizeProductNameForMatch(productName);

  const clientTokens = new Set(
    String(clientName || "")
      .toLowerCase()
      .replace(/[^a-z0-9]/g, " ")
      .split(/\s+/)
      .filter((w) => w.length >= 3)
  );

  return clean.split(/\s+/).filter((w) => {
    if (!w || w.length < 2) return false;
    if (/\d/.test(w)) return false;
    if (PHARMA_PACKAGING_STOP_WORDS.has(w) || isMasterWord(w)) return false;
    if (extraStop && extraStop.has(w)) return false;
    if (clientTokens.has(w)) return false;
    if (w.length === 2 && /^(?:in|on|at|to|by|of|or|an|as|is|it|if|no|do|up)$/i.test(w)) return false;
    return true;
  });
}

/* -------------------------------------------------------------------------- */
/*  Dynamic "significant word" check (learns from the ERP, no product lists)  */
/*                                                                            */
/*  Idea: after removing structural words (box, label, print finish ...),     */
/*  numbers and the client's own name, every remaining word is "significant". */
/*   - each name has a word the other lacks      -> different products        */
/*   - only the challan has extra words          -> wrong SOB when the ERP    */
/*       already holds ANOTHER product with those words + the shared words    */
/*   - only the SOB has extra words              -> allowed (not "exact")     */
/*  No product-specific word (forte, plus, facewash ...) is written anywhere. */
/* -------------------------------------------------------------------------- */
// Only structural / print words. Product words are NOT here.
const STRUCTURAL_WORDS = new Set([
  "box", "outer", "inner", "carton", "leaflet", "label", "catchcover", "pack", "packs",
  "pcs", "nos", "unit", "mono", "master", "shipper", "sticker", "printed", "plain",
  "with", "for", "and", "the", "of", "in", "by", "from", "size", "gsm", "white", "clr",
  "printing", "fbb", "fbbuv", "fbbuvd", "uv", "uvd", "dripoff", "drip", "off", "emboss",
  "embossed", "foil", "mg", "gm", "ml", "kg", "mcg",
]);

let _erpNames = []; // [{ words, key }] one entry per distinct SOB product name
const _variantCache = new Map();

const significantWords = (name, clientName = "") => {
  const clientTokens = new Set(
    String(clientName || "")
      .toLowerCase()
      .replace(/[^a-z0-9]/g, " ")
      .split(/\s+/)
      .filter((w) => w.length >= 3)
  );
  return Array.from(
    new Set(
      normalizeProductNameForMatch(name)
        .split(" ")
        .filter(
          (w) => w && w.length >= 2 && !/\d/.test(w) && !STRUCTURAL_WORDS.has(w) && !isMasterWord(w) && !clientTokens.has(w)
        )
    )
  );
};

const hasWord = (list, w) => list.some((o) => o === w || isWordMatch(w, o));

/** Call whenever the SOB list changes. Teaches the matcher which words really distinguish products. */
export function setErpVocabulary(sobList = []) {
  _variantCache.clear();
  const map = new Map();
  (sobList || []).forEach((s) => {
    const name =
      s?.product?.productName ||
      s?.productName ||
      (Array.isArray(s?.products) ? s.products.map((p) => p?.productName).filter(Boolean).join(" ") : "") ||
      "";
    const words = significantWords(name);
    if (words.length === 0) return;
    const key = [...words].sort().join(",");
    if (!map.has(key)) map.set(key, { words, key });
  });
  _erpNames = Array.from(map.values());
}

// Does the ERP contain ANOTHER product that has `word` together with all the shared words?
const erpHasVariant = (word, common, ownWords) => {
  const ownKey = [...ownWords].sort().join(",");
  const ck = `${word}|${common.join(",")}|${ownKey}`;
  if (_variantCache.has(ck)) return _variantCache.get(ck);
  const found = _erpNames.some(
    (n) => n.key !== ownKey && hasWord(n.words, word) && common.every((c) => hasWord(n.words, c))
  );
  _variantCache.set(ck, found);
  return found;
};

// nameA = challan line, nameB = ERP (SOB) product
function significantWordsAgree(nameA, nameB, clientName = "") {
  const wa = significantWords(nameA, clientName);
  const wb = significantWords(nameB, clientName);
  if (wa.length === 0 || wb.length === 0) return true; // the existing brand logic decides

  const common = wa.filter((w) => hasWord(wb, w));
  const onlyA = wa.filter((w) => !hasWord(wb, w));
  const onlyB = wb.filter((w) => !hasWord(wa, w));

  // each side has a word the other lacks -> different products
  if (onlyA.length > 0 && onlyB.length > 0) return false;
  // challan has extra words: wrong SOB if the ERP has a product that carries them
  if (onlyA.length > 0) return !onlyA.some((w) => erpHasVariant(w, common, wb));
  // SOB has extra words only (Fevimax vs Fevimax LP): allowed, ranked as "not exact"
  return true;
}

/**
 * THE one place that decides whether a challan product and an ERP (SOB / job card)
 * product are the same product. Used by the matcher AND by the form.
 *
 *   nameA = challan line, nameB = ERP product
 *   compatible : false when size (25gm/100gm), pack (10x1x10 / 1x10), paper format (A/16),
 *                packaging type (box/insert/label ...), the significant words or the brand words disagree
 *   exact      : the brand words are identical (not just one name inside the other)
 */
export function compareProductNames(nameA, nameB, clientName = "", extraStop = null) {
  const NO = { compatible: false, exact: false };
  if (!nameA || !nameB) return NO;

  const normA = normalizeProductNameForMatch(nameA);
  const normB = normalizeProductNameForMatch(nameB);
  if (!normA || !normB) return NO;

  const sizesA = extractSizeTokens(normA);
  const sizesB = extractSizeTokens(normB);
  if (sizesA.length > 0 && sizesB.length > 0 && !sizesA.some((s) => sizesB.includes(s))) return NO;

  const packsA = extractPackTokens(nameA);
  const packsB = extractPackTokens(nameB);
  if (packsA.length > 0 && packsB.length > 0 && !packsA.some((p) => packsB.includes(p))) return NO;

  const fmtA = extractPaperFormatTokens(nameA);
  const fmtB = extractPaperFormatTokens(nameB);
  if (fmtA.length > 0 && fmtB.length > 0 && !fmtA.some((f) => fmtB.includes(f))) return NO;
  if (fmtA.length === 0 && fmtB.length > 0) return NO; // challan has no format but the ERP product has one

  if (hasIncompatiblePackagingTypes(nameA, nameB)) return NO;

  // dynamic check learned from the ERP (forte tab vs facewash, etc.)
  if (!significantWordsAgree(nameA, nameB, clientName)) return NO;

  const brandA = extractDistinctBrandTokens(normA, clientName, extraStop);
  const brandB = extractDistinctBrandTokens(normB, clientName, extraStop);

  if (brandA.length === 0 || brandB.length === 0) {
    const same = normA === normB;
    return { compatible: same, exact: same };
  }

  const covered = (from, inList) => from.every((t) => inList.some((o) => t === o || isWordMatch(t, o)));
  const aInB = covered(brandA, brandB);
  const bInA = covered(brandB, brandA);
  if (aInB && bInA) return { compatible: true, exact: true };
  if (aInB || bInA) return { compatible: true, exact: false };
  if (isWordMatch(brandA.join(""), brandB.join(""))) return { compatible: true, exact: true };
  return NO;
}

/**
 * Computes similarity between a Challan product name and an ERP product name.
 */
export function computeProductNameSimilarity(rawA, rawB, clientName = "", extraStop = null) {
  if (!rawA || !rawB) return { match: false, score: 0 };
  const normA = normalizeProductNameForMatch(rawA);
  const normB = normalizeProductNameForMatch(rawB);
  if (!normA || !normB) return { match: false, score: 0 };

  const sizesA = extractSizeTokens(normA);
  const sizesB = extractSizeTokens(normB);
  if (sizesA.length > 0 && sizesB.length > 0 && !sizesA.some((sz) => sizesB.includes(sz))) {
    return { match: false, score: 0 };
  }

  const packsA = extractPackTokens(rawA);
  const packsB = extractPackTokens(rawB);
  if (packsA.length > 0 && packsB.length > 0 && !packsA.some((pk) => packsB.includes(pk))) {
    return { match: false, score: 0 };
  }

  const formatsA = extractPaperFormatTokens(rawA);
  const formatsB = extractPaperFormatTokens(rawB);
  if (formatsA.length > 0 && formatsB.length > 0 && !formatsA.some((f) => formatsB.includes(f))) {
    return { match: false, score: 0 };
  }

  if (hasIncompatiblePackagingTypes(rawA, rawB)) return { match: false, score: 0 };
  const typeA = extractPackagingType(rawA);
  const typeB = extractPackagingType(rawB);
  const packagingBonus = typeA && typeB && typeA === typeB ? 3 : 0;
  const withBonus = (baseScore) => Math.min(100, baseScore + packagingBonus);

  if (normA === normB) return { match: true, score: withBonus(100) };

  const tokensA = new Set(normA.split(/\s+/).filter((w) => w && w.length >= 2));
  const tokensB = new Set(normB.split(/\s+/).filter((w) => w && w.length >= 2));
  if (tokensA.size > 0 && tokensA.size === tokensB.size && [...tokensA].every((t) => tokensB.has(t))) {
    return { match: true, score: withBonus(100) };
  }

  const compactA = normA.replace(/\s+/g, "");
  const compactB = normB.replace(/\s+/g, "");
  if (compactA === compactB) return { match: true, score: withBonus(98) };

  const brandTokensA = extractDistinctBrandTokens(normA, clientName, extraStop);
  const brandTokensB = extractDistinctBrandTokens(normB, clientName, extraStop);

  if (brandTokensA.length > 0 && brandTokensB.length > 0) {
    // a single shared word is not a match - one name must be fully inside the other
    const matchedA = brandTokensA.filter((a) => brandTokensB.some((b) => isWordMatch(a, b))).length;
    const matchedB = brandTokensB.filter((b) => brandTokensA.some((a) => isWordMatch(a, b))).length;
    const fullA = matchedA === brandTokensA.length;
    const fullB = matchedB === brandTokensB.length;

    if (fullA && fullB) return { match: true, score: withBonus(96) };
    if (!fullA && !fullB) {
      return areBrandTokensMatching(brandTokensA, brandTokensB)
        ? { match: true, score: withBonus(90) }
        : { match: false, score: 0 };
    }
    const ratio =
      Math.min(brandTokensA.length, brandTokensB.length) /
      Math.max(brandTokensA.length, brandTokensB.length);
    return { match: true, score: withBonus(Math.round(70 + ratio * 20)) };
  }

  const skip = (w) => PHARMA_PACKAGING_STOP_WORDS.has(w) || isMasterWord(w) || (extraStop && extraStop.has(w));
  const rawTokensA = normA.split(/\s+/).filter((w) => w.length >= 2 && !skip(w));
  const rawTokensB = normB.split(/\s+/).filter((w) => w.length >= 2 && !skip(w));
  if (rawTokensA.length === 0 || rawTokensB.length === 0) return { match: false, score: 0 };

  let commonTokens = 0;
  for (const t of rawTokensA) {
    if (rawTokensB.some((tb) => isWordMatch(t, tb))) commonTokens++;
  }
  const maxOverlap = commonTokens / Math.max(rawTokensA.length, rawTokensB.length);
  if (maxOverlap >= 0.7) {
    return { match: true, score: withBonus(Math.round(50 + maxOverlap * 40)) };
  }
  return { match: false, score: 0 };
}

/**
 * Normalizes client name for matching (strips M/s, Pvt Ltd, etc.)
 */
function normalizeClientName(name) {
  if (!name) return "";
  let s = String(name).toLowerCase();
  s = s.replace(/^m[s\/]\.?\s*/i, "");
  s = s.replace(/\b(?:private\s*limited|pvt\s*\.?\s*ltd|limited|ltd|llp|inc|corp)\b/gi, " ");
  return cleanAlphanumeric(s);
}

/**
 * Checks if two client names match.
 * FIX: generic words (shree, shri, new, global ...) are ignored, and ALL distinctive
 * words of the shorter name must appear in the other name. Before, one shared word
 * was enough, so "Shree Ganesh X" matched "Shree Krishna Y".
 */
export function computeClientSimilarity(clientA, clientB) {
  if (!clientA || !clientB) return false;
  const normA = normalizeClientName(clientA);
  const normB = normalizeClientName(clientB);
  if (!normA || !normB) return false;
  if (normA === normB || normA.includes(normB) || normB.includes(normA)) return true;

  const tokensA = normA.split(" ").filter((w) => w.length >= 3);
  const tokensB = normB.split(" ").filter((w) => w.length >= 3);
  if (tokensA.length === 0 || tokensB.length === 0) return false;

  const ignoreClientWords = new Set([
    "india", "pharma", "pharmaceuticals", "pharmaceutical", "laboratories",
    "laboratory", "labs", "lab", "enterprises", "enterprise", "industries",
    "industry", "products", "product", "healthcare", "care", "remedies",
    "lifesciences", "lifescience", "life", "sciences", "science", "holdings",
    "holding", "group", "co", "company",
    // generic words that many different clients share
    "shree", "shri", "sri", "new", "global", "international",
    "traders", "trading", "pvt", "ltd",
  ]);

  const distinctTokensA = tokensA.filter((w) => !ignoreClientWords.has(w));
  const distinctTokensB = tokensB.filter((w) => !ignoreClientWords.has(w));

  if (distinctTokensA.length > 0 && distinctTokensB.length > 0) {
    const setA = new Set(distinctTokensA);
    const setB = new Set(distinctTokensB);
    const common = [...setA].filter((t) => setB.has(t)).length;
    return common >= Math.min(setA.size, setB.size);
  }

  const setB = new Set(tokensB);
  const common = tokensA.filter((t) => setB.has(t)).length;
  return common >= 1 && common / Math.min(tokensA.length, tokensB.length) >= 0.5;
}

// Words that many different clients share (they never identify a client on their own)
const CLIENT_GENERIC_WORDS = new Set([
  "india", "pharma", "pharmaceuticals", "pharmaceutical", "laboratories", "laboratory",
  "labs", "lab", "enterprises", "enterprise", "industries", "industry", "products", "product",
  "healthcare", "care", "remedies", "lifesciences", "lifescience", "life", "sciences",
  "science", "holdings", "holding", "group", "co", "company", "shree", "shri", "sri", "new",
  "global", "international", "traders", "trading", "pvt", "ltd", "limited", "private",
]);

/**
 * Finds the REAL ERP client name for text taken from a challan.
 *   tiers    = [ [strong text blocks], [weaker fallback lines] ]  (first tier that matches wins)
 *   erpNames = client names registered in the ERP
 * An ERP client matches a block when ALL of its distinctive words appear in that block
 * (typos / plurals tolerated). More distinctive words = more specific = preferred; earlier
 * blocks are preferred. Returns "" when nothing matches OR when two different ERP clients
 * match equally well (never guess).
 */
export function resolveErpClientName(tiers, erpNames) {
  const names = Array.from(new Set((erpNames || []).map((n) => String(n || "").trim()).filter(Boolean)));
  if (names.length === 0) return "";

  const prepared = names
    .map((name) => {
      const all = normalizeClientName(name).split(" ").filter((w) => w.length >= 2);
      return { name, all, toks: all.filter((w) => w.length >= 3 && !CLIENT_GENERIC_WORDS.has(w)) };
    })
    .filter((p) => p.toks.length > 0);

  for (const tier of tiers || []) {
    const blocks = (Array.isArray(tier) ? tier : [tier]).map((b) => String(b || "")).filter((b) => b.trim());
    let best = null;
    let tie = false;
    blocks.forEach((b, bi) => {
      const words = normalizeClientName(b).split(" ").filter(Boolean);
      const has = (t) => words.some((w) => isWordMatch(t, w));
      prepared.forEach((p) => {
        if (!p.toks.every(has)) return;
        let score = p.toks.length * 100 - bi;
        if (p.all.every(has)) score += 50; // the whole registered name is present
        if (!best || score > best.score) {
          best = { name: p.name, score };
          tie = false;
        } else if (score === best.score && p.name !== best.name) {
          tie = true;
        }
      });
    });
    if (best && !tie) return best.name;
  }
  return "";
}

/**
 * Checks if two product names are the same product (kept for existing callers)
 */
export function checkProductWordsMatch(nameA, nameB, clientName = "", extraStop = null) {
  return compareProductNames(nameA, nameB, clientName, extraStop).compatible;
}

/**
 * Checks if two batch names match (exact match or both representing without-batch)
 */
export function isBatchNameMatch(batchA, batchB) {
  if (!batchA || !batchB) return false;
  const cleanA = cleanAlphanumeric(batchA);
  const cleanB = cleanAlphanumeric(batchB);
  if (cleanA && cleanB && cleanA === cleanB) return true;
  const isWithoutA = /without/i.test(batchA) || /no\s*batch/i.test(batchA) || /with\s*out/i.test(batchA);
  const isWithoutB = /without/i.test(batchB) || /no\s*batch/i.test(batchB) || /with\s*out/i.test(batchB);
  return isWithoutA && isWithoutB;
}

/**
 * Finds the SOB batch for a challan line by NAME only (never by quantity).
 * 1) same name (WITHOUT BATCH matches WITHOUT BATCH)
 * 2) one-character typo in a name of 5+ characters
 * 3) the SOB's only batch, but only when the challan line carries no batch number
 * Returns null when nothing fits: the caller must NOT fall back to the product total.
 */
export function resolveSobBatch(batches, lineBatchNo) {
  const list = Array.isArray(batches) ? batches : [];
  if (list.length === 0) return null;

  const exact = list.find((b) => isBatchNameMatch(b.batchName, lineBatchNo));
  if (exact) return exact;

  const key = cleanAlphanumeric(lineBatchNo).replace(/\s/g, "");
  if (!key) return list.length === 1 ? list[0] : null;

  if (key.length >= 5) {
    const typo = list.find((b) => {
      const k = cleanAlphanumeric(b.batchName).replace(/\s/g, "");
      return k.length === key.length && levenshteinDistance(k, key) <= 1;
    });
    if (typo) return typo;
  }
  return null;
}

/**
 * Enriches parsed lines with SOB data from the ERP:
 * 1. STRICT CLIENT ISOLATION
 * 2. 3-WAY MATCH: PO Number, Client Name, Product Name
 * 3. FALLBACK: client + product when PO is missing
 * options.genericTokens: Set of ERP-learned generic words (optional)
 */
export function enrichLinesWithErpData(
  parsedLines,
  sobList = [],
  headerContext = {},
  jobCards = [],
  options = {}
) {
  if (!parsedLines || parsedLines.length === 0) return parsedLines;

  const generic = options.genericTokens || buildGenericTokenSet(sobList);
  const rawPo = String(headerContext.poNo || "");
  const rawClient = String(headerContext.client || "").trim();
  const hasClientHeader = Boolean(rawClient);

  // A PO is NOT split on "/" any more. "PM-PO/26-27/9266" used to become "PM-PO", "26-27"
  // and "9266", and the fragment "PM-PO" then matched every other PM-PO/... order.
  const targetPoTokens = rawPo
    .split(/[,;\s]+/)
    .map((p) => cleanAlphanumeric(p))
    .filter((p) => p && p.length >= 4 && !/^(?:po|pono|order|orderno)$/i.test(p));

  const fullClean = cleanAlphanumeric(rawPo);
  if (fullClean && fullClean.length >= 4 && !targetPoTokens.includes(fullClean)) {
    targetPoTokens.push(fullClean);
  }

  const sobKey = (x) => String(x || "").toLowerCase().replace(/[^a-z0-9]/g, "");

  const flatJobCardItems = [];
  (jobCards || []).forEach((jc) => {
    const jcNo =
      (typeof jc.jobCardNo === "object" ? jc.jobCardNo?.jobCardNo : null) ||
      (typeof jc.jobCardNo === "string" ? jc.jobCardNo : null) ||
      jc.orderNo ||
      "";

    const jcClient =
      jc.clientName ||
      (typeof jc.client === "object" ? jc.client?.clientName : null) ||
      (typeof jc.client === "string" ? jc.client : null) ||
      jc.jobCardNo?.clientName ||
      "";

    const details =
      Array.isArray(jc.artWorkDetails) && jc.artWorkDetails.length > 0
        ? jc.artWorkDetails
        : Array.isArray(jc.jobCardNo?.artWorkDetails) && jc.jobCardNo.artWorkDetails.length > 0
          ? jc.jobCardNo.artWorkDetails
          : [];

    details.forEach((d) => {
      const poClean = cleanAlphanumeric(d.poNo || jc.poNo || "");
      flatJobCardItems.push({
        jobCardNo: jcNo,
        poClean,
        clientName: d.clientName || jcClient,
        sobNo: d.sobNo || "",
        productName: d.productName || d.product?.productName || "",
        batches: Array.isArray(d.artWorkBatches) ? d.artWorkBatches : [],
        orderQuantity: Number(d.orderQuantity || d.productionQty || jc.sheetQuantity || 0),
      });
    });
  });

  const candidateJobCardItems = hasClientHeader
    ? flatJobCardItems.filter((item) => !item.clientName || computeClientSimilarity(rawClient, item.clientName))
    : flatJobCardItems;

  const candidateSobsPool = hasClientHeader
    ? sobList.filter((sob) => {
      const sobClient =
        sob.client?.clientName ||
        sob.clientName ||
        (typeof sob.client === "string" ? sob.client : "") ||
        "";
      if (!sobClient) return true;
      return computeClientSimilarity(rawClient, sobClient);
    })
    : sobList;

  let enrichedLines = parsedLines.map((line) => {
    const lineQty = Number(line.dispatchQty) || 0;
    const lineProductName = line.productName || "";
    if (!lineProductName) return line;

    const normLineName = normalizeProductNameForMatch(lineProductName);
    const compactLineName = normLineName.replace(/\s+/g, "");

    const candidates = [];

    candidateJobCardItems.forEach((jc) => {
      // job card items whose SOB is not in the ERP list are ignored (SOB numbers compared loosely)
      if (
        jc.sobNo &&
        sobList &&
        sobList.length > 0 &&
        !sobList.some((s) => sobKey(s.sobNo) === sobKey(jc.sobNo))
      ) {
        return;
      }
      candidates.push({
        type: "jc",
        jobCardNo: jc.jobCardNo || "",
        sobNo: jc.sobNo || "",
        productName: jc.productName || "",
        clientName: jc.clientName || "",
        poClean: jc.poClean || "",
        batches: jc.batches || [],
        // Pieces ordered: the SOB's own quantity (a Job Sheet's is what it makes, or its sheets)
        orderQuantity: Number((sobList || []).find((s) => sobKey(s.sobNo) === sobKey(jc.sobNo))?.totalQuantity) || 0,
      });
    });

    (candidateSobsPool || []).forEach((sob) => {
      const sobProdName =
        sob.product?.productName ||
        sob.productName ||
        (Array.isArray(sob.products) && sob.products.length > 0
          ? sob.products.map((p) => p?.productName || "").filter(Boolean).join(" ")
          : "") ||
        "";
      const batches = Array.isArray(sob.batches)
        ? sob.batches.map((b) => ({ batchName: b.batchName || "", orderQty: getBatchQty(b) }))
        : [];
      candidates.push({
        type: "sob",
        jobCardNo: "",
        sobNo: sob.sobNo || "",
        productName: sobProdName,
        clientName:
          sob.client?.clientName || sob.clientName || (typeof sob.client === "string" ? sob.client : "") || "",
        poClean: cleanAlphanumeric(sob.poNo || ""),
        batches,
        orderQuantity: Number(sob.totalQuantity || 0),
      });
    });

    let bestCandidate = null;
    let bestScore = -1;
    let bestMatchedBatch = null;

    for (const cand of candidates) {
      if (!cand.productName) continue;

      const normCandName = normalizeProductNameForMatch(cand.productName);
      const compactCandName = normCandName.replace(/\s+/g, "");
      const lineTokens = new Set(
        normLineName.split(/\s+/).filter((w) => w && (w.length >= 2 || /^\d+$/.test(w)))
      );
      const candTokens = new Set(
        normCandName.split(/\s+/).filter((w) => w && (w.length >= 2 || /^\d+$/.test(w)))
      );

      const lineFormats = extractPaperFormatTokens(lineProductName);
      const candSobClean = String(cand.sobNo || "").replace(/[^0-9]/g, "");
      const matchedSobObj = (sobList || []).find((s) => {
        if (s.sobNo === cand.sobNo) return true;
        const sClean = String(s.sobNo || "").replace(/[^0-9]/g, "");
        return Boolean(candSobClean && sClean && sClean === candSobClean);
      });
      const officialSobProdName = matchedSobObj?.product?.productName || matchedSobObj?.productName || "";
      const candFormats = extractPaperFormatTokens(`${cand.productName} ${officialSobProdName}`);
      const hasLineFmt = lineFormats.length > 0;
      const hasCandFmt = candFormats.length > 0;
      if (hasLineFmt && hasCandFmt && !lineFormats.some((f) => candFormats.includes(f))) {
        continue;
      }

      // size / pack / packaging type / brand words must agree for EVERY match path
      // (the exact / substring shortcuts below used to skip these checks).
      // A job card item is also checked against the product name of the SOB it points to,
      // so a wrong SOB number on a job card cannot link the line to a different product.
      if (!compareProductNames(lineProductName, cand.productName, rawClient, generic).compatible) continue;
      if (
        cand.type === "jc" &&
        officialSobProdName &&
        !compareProductNames(lineProductName, officialSobProdName, rawClient, generic).compatible
      ) {
        continue;
      }

      const fmtOk = !hasCandFmt || hasLineFmt;
      const isExactNormalized = Boolean(normLineName && normCandName && normLineName === normCandName && fmtOk);
      const isCompactExact = Boolean(
        compactLineName && compactCandName && compactLineName === compactCandName && fmtOk
      );
      const isExactTokenSet = Boolean(
        lineTokens.size > 0 &&
        lineTokens.size === candTokens.size &&
        [...lineTokens].every((t) => candTokens.has(t)) &&
        fmtOk
      );
      const isSubstringExact = Boolean(
        normLineName &&
        normCandName &&
        (normLineName.includes(normCandName) || normCandName.includes(normLineName)) &&
        Math.min(normLineName.length, normCandName.length) /
        Math.max(normLineName.length, normCandName.length) >=
        0.75 &&
        fmtOk
      );

      const sim = computeProductNameSimilarity(lineProductName, cand.productName, rawClient, generic);

      if (!isExactNormalized && !isCompactExact && !isExactTokenSet && (!sim.match || sim.score < 65)) {
        continue;
      }

      const nameScore = isExactNormalized
        ? 100
        : isExactTokenSet
          ? 100
          : isCompactExact
            ? 98
            : isSubstringExact
              ? 92
              : sim.score;

      let score = nameScore * 1000;

      if (isExactNormalized) score += 20000;
      else if (isExactTokenSet) score += 18000;
      else if (isCompactExact) score += 15000;
      else if (isSubstringExact) score += 5000;

      if (hasLineFmt && hasCandFmt && lineFormats.some((f) => candFormats.includes(f))) {
        score += 25000;
      } else if (!hasLineFmt && hasCandFmt) {
        score -= 50000;
      }

      let poMatched = false;
      let poConflicted = false;
      if (targetPoTokens.length > 0 && cand.poClean) {
        poMatched = targetPoTokens.some(
          (tok) =>
            cand.poClean === tok ||
            cand.poClean.includes(tok) ||
            (tok.includes(cand.poClean) && cand.poClean.length >= 4)
        );
        if (!poMatched && cand.poClean.length >= 4) poConflicted = true;
      }

      if (poConflicted) {
        if (nameScore < 80) continue;
        score -= 20000;
      }
      if (poMatched) score += 50000;

      if (rawClient && cand.clientName && computeClientSimilarity(rawClient, cand.clientName)) {
        score += 200;
      }

      let currentBatch = null;
      if (line.batchNo && cand.batches.length > 0) {
        const found = cand.batches.find((b) => isBatchNameMatch(b.batchName, line.batchNo));
        if (found) {
          currentBatch = found;
          score += 300;
        }
      }

      if (lineQty > 0) {
        const validCandQtys = [Number(cand.orderQuantity) || 0, ...(cand.batches || []).map(getBatchQty)].filter(
          (q) => q > 0
        );
        if (validCandQtys.length > 0) {
          let minDiff = Infinity;
          let closestQ = validCandQtys[0];
          validCandQtys.forEach((q) => {
            const diff = Math.abs(q - lineQty);
            if (diff < minDiff) {
              minDiff = diff;
              closestQ = q;
            }
          });

          const percentDiff = closestQ > 0 ? minDiff / closestQ : 1;
          if (minDiff === 0) {
            score += 100; // quantity only helps the score, it never picks a batch
          } else if (percentDiff <= 0.1) score += 60;
          else if (percentDiff <= 0.25) score += 30;
          else if (percentDiff <= 0.5) score += 15;
        }
      }

      if (cand.type === "jc" && fmtOk) score += 20;

      if (score > bestScore) {
        bestScore = score;
        bestCandidate = cand;
        bestMatchedBatch = currentBatch;
      }
    }

    if (bestCandidate && bestScore >= 60000) {
      const batches = (bestCandidate.batches || []).filter((b) => b && b.batchName);
      const matchedBatch = bestMatchedBatch || resolveSobBatch(batches, line.batchNo);
      const batchUnmatched = batches.length > 0 && !matchedBatch;

      // batch line -> batch qty | SOB has batches but none matches -> 0 (user picks) | no batches -> product qty
      const orderedQty = matchedBatch
        ? getBatchQty(matchedBatch)
        : batchUnmatched
          ? 0
          : line.ordered || bestCandidate.orderQuantity || 0;

      const balance =
        line.balance !== undefined && line.balance !== 0
          ? line.balance
          : Math.max(0, orderedQty - lineQty);

      return {
        ...line,
        sobLine: bestCandidate.sobNo || line.sobLine,
        jobCardNo: bestCandidate.jobCardNo || line.jobCardNo || "",
        productName: line.productName,
        sobProductName: bestCandidate.productName || "",
        batchNo: matchedBatch ? matchedBatch.batchName : line.batchNo || "",
        batchWarning: batchUnmatched
          ? `Batch "${line.batchNo || "-"}" not found in this SOB - select the correct batch.`
          : "",
        ordered: orderedQty,
        alreadyDisp: 0,
        balance,
        source: bestCandidate.type === "jc" ? "From Job Sheet" : "From SOB",
      };
    }

    return line;
  });

  // Disambiguation across lines: avoid giving the base product a format-specific SOB (A/16 etc.)
  const assignedSobs = new Map();
  enrichedLines.forEach((l) => {
    if (l.sobLine && l.sobLine !== "-") {
      assignedSobs.set(l.sobLine, (assignedSobs.get(l.sobLine) || 0) + 1);
    }
  });

  if (Array.from(assignedSobs.values()).some((count) => count > 1)) {
    enrichedLines = enrichedLines.map((l) => {
      if (!(assignedSobs.get(l.sobLine) > 1)) return l;

      const lFormats = extractPaperFormatTokens(l.productName);
      const lClean = String(l.sobLine || "").replace(/[^0-9]/g, "");
      const currentSob = (sobList || []).find((s) => {
        if (s.sobNo === l.sobLine) return true;
        const sClean = String(s.sobNo || "").replace(/[^0-9]/g, "");
        return Boolean(lClean && sClean && sClean === lClean);
      });
      const sobFormats = extractPaperFormatTokens(
        `${currentSob?.product?.productName || ""} ${currentSob?.productName || ""}`
      );

      if (lFormats.length === 0 && sobFormats.length > 0) {
        const alternativeSob = (sobList || []).find((s) => {
          if (s.sobNo === l.sobLine) return false;
          const sName = s.product?.productName || s.productName || "";
          if (extractPaperFormatTokens(sName).length > 0) return false;
          return checkProductWordsMatch(l.productName, sName, headerContext?.client || "", generic);
        });

        if (alternativeSob) {
          const batches = (Array.isArray(alternativeSob.batches) ? alternativeSob.batches : []).filter(
            (b) => b && b.batchName
          );
          const matchedBatch = resolveSobBatch(batches, l.batchNo);
          const batchUnmatched = batches.length > 0 && !matchedBatch;

          const orderedQty = matchedBatch
            ? getBatchQty(matchedBatch)
            : batchUnmatched
              ? 0
              : Number(alternativeSob.totalQuantity || l.ordered || 0);
          const lineQty = Number(l.dispatchQty) || 0;

          return {
            ...l,
            sobLine: alternativeSob.sobNo,
            sobProductName: alternativeSob.product?.productName || alternativeSob.productName || "",
            batchNo: matchedBatch ? matchedBatch.batchName : l.batchNo || "",
            batchWarning: batchUnmatched
              ? `Batch "${l.batchNo || "-"}" not found in this SOB - select the correct batch.`
              : "",
            ordered: orderedQty,
            balance: Math.max(0, orderedQty - lineQty),
            source: "From SOB",
          };
        }
      }
      return l;
    });
  }

  // A "without batch" challan row is KEPT by default so no dispatch quantity is lost silently.
  if (!DROP_WITHOUT_BATCH_ROWS) return enrichedLines;

  return enrichedLines.filter((l) => {
    const isWithout = /without|with\s*out|no\s*batch/i.test(l.batchNo || "");
    if (!isWithout) return true;
    if (l.sobLine) {
      const targetSob = (candidateSobsPool || []).find((s) => s.sobNo === l.sobLine);
      const sobBatches = Array.isArray(targetSob?.batches) ? targetSob.batches : [];
      const hasWithoutInDb = sobBatches.some((b) => /without|with\s*out|no\s*batch/i.test(b.batchName || ""));
      if (sobBatches.length > 0 && !hasWithoutInDb) return false;
    }
    return true;
  });
}

/**
 * High-level function to parse an uploaded File (PDF)
 */
export async function parseChallanPdfFile(file) {
  const arrayBuffer = await file.arrayBuffer();
  const uint8Array = new Uint8Array(arrayBuffer);
  const lines = await extractPdfText(uint8Array);
  return parseDeliveryChallanLines(lines);
}