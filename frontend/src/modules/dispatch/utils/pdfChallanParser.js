//pdfChallanParser.js//


import * as pdfjsLib from "pdfjs-dist";
import pdfWorker from "pdfjs-dist/build/pdf.worker.min.js?url";

// Configure pdfjs worker to use local bundled worker from project node_modules
if (typeof window !== "undefined" && pdfjsLib?.GlobalWorkerOptions) {
  pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorker;
}

/**
 * Normalizes date string like "16-Sep-26" or "16/09/2026" to "YYYY-MM-DD"
 */
export function normalizeDate(dateStr) {
  if (!dateStr) return "";
  const cleaned = dateStr.trim();

  // Pattern: 16-Sep-26 or 16-Sep-2026
  const monthMap = {
    jan: "01",
    feb: "02",
    mar: "03",
    apr: "04",
    may: "05",
    jun: "06",
    jul: "07",
    aug: "08",
    sep: "09",
    oct: "10",
    nov: "11",
    dec: "12",
  };

  const alphaMatch = cleaned.match(/^(\d{1,2})[-/ ]([A-Za-z]{3})[-/ ](\d{2,4})$/);
  if (alphaMatch) {
    const day = alphaMatch[1].padStart(2, "0");
    const month = monthMap[alphaMatch[2].toLowerCase()] || "01";
    let year = alphaMatch[3];
    if (year.length === 2) {
      year = `20${year}`;
    }
    return `${year}-${month}-${day}`;
  }

  // Pattern: DD-MM-YYYY or DD/MM/YYYY
  const numMatch = cleaned.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{2,4})$/);
  if (numMatch) {
    const day = numMatch[1].padStart(2, "0");
    const month = numMatch[2].padStart(2, "0");
    let year = numMatch[3];
    if (year.length === 2) {
      year = `20${year}`;
    }
    return `${year}-${month}-${day}`;
  }

  return "";
}

/**
 * Extracts full text from PDF ArrayBuffer or Uint8Array, organized into natural lines
 */
export async function extractPdfText(uint8Array) {
  // Explicitly override workerSrc right before document load to avoid version mismatch from other modules
  if (pdfjsLib?.GlobalWorkerOptions) {
    pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorker;
  }

  const loadingTask = pdfjsLib.getDocument({
    data: uint8Array,
    useSystemFonts: true,
    isEvalSupported: false,
  });
  const pdf = await loadingTask.promise;

  let allLines = [];

  for (let pageNum = 1; pageNum <= pdf.numPages; pageNum++) {
    const page = await pdf.getPage(pageNum);
    const content = await page.getTextContent();
    const items = content.items.filter((i) => i.str && i.str.trim());
    if (items.length === 0) continue;

    // Detect the Goods Table header (e.g. "Description", "Goods", "Sl", "HSN/SAC", "Quantity")
    const tableHeaderItem = items.find((i) =>
      /^(?:Description|Goods|HSN\/SAC|HSN|Quantity|Qty)$/i.test(i.str.trim()) ||
      /(?:Description\s*of\s*Goods|Sl\s*No\.?|HSN\/SAC)/i.test(i.str)
    );

    // In PDF coordinates, Y increases from bottom to top (~842 at top of A4, ~0 at bottom).
    // The table header starts around Y = 500-600 pt from bottom.
    const tableHeaderY = tableHeaderItem
      ? Math.round(tableHeaderItem.transform[5])
      : 560;

    const checkItemBold = (item) => {
      const fontName = item.fontName || "";
      const style = content.styles && content.styles[fontName];
      const fontFamily = (style && style.fontFamily) || "";

      if (/bold|black|heavy|medium|b\+/i.test(fontName)) return true;
      if (/bold|black|heavy/i.test(fontFamily)) return true;
      if (style && style.weight && (style.weight === "bold" || Number(style.weight) >= 600)) return true;
      return false;
    };

    const groupItemsToLines = (itemList, tolerance = 4) => {
      const rowMap = new Map();
      itemList.forEach((item) => {
        const y = Math.round(item.transform[5]);
        const x = item.transform[4];
        const isItemBold = checkItemBold(item);
        let foundKey = null;
        for (const existingY of rowMap.keys()) {
          if (Math.abs(existingY - y) <= tolerance) {
            foundKey = existingY;
            break;
          }
        }
        if (foundKey !== null) {
          rowMap.get(foundKey).push({ x, text: item.str, isBold: isItemBold });
        } else {
          rowMap.set(y, [{ x, text: item.str, isBold: isItemBold }]);
        }
      });

      const sortedYs = Array.from(rowMap.keys()).sort((a, b) => b - a);
      const lines = [];
      sortedYs.forEach((y) => {
        const rowItems = rowMap.get(y);
        rowItems.sort((a, b) => a.x - b.x);
        const lineText = rowItems.map((i) => i.text.trim()).join(" ").trim();
        const hasBold = rowItems.some((i) => i.isBold && i.text.trim().length > 1);
        if (lineText) {
          const lineStr = Object.assign(new String(lineText), {
            text: lineText,
            isBold: hasBold,
          });
          lines.push(lineStr);
        }
      });
      return lines;
    };

    // Header items sit above the goods table (Y > tableHeaderY + 2)
    const headerItems = items.filter((i) => Math.round(i.transform[5]) > tableHeaderY + 2);
    const bodyItems = items.filter((i) => Math.round(i.transform[5]) <= tableHeaderY + 2);

    const hasTwoColumns =
      headerItems.some((i) => i.transform[4] < 295) &&
      headerItems.some((i) => i.transform[4] >= 295);

    if (hasTwoColumns) {
      // Cleanly separate header into Left Box (Buyer & Supplier info) and Right Box (Challan, PO, Vehicle info)
      // Parth Offset delivery note vertical divider sits at X ≈ 295 pt
      const leftHeaderItems = headerItems.filter((i) => i.transform[4] < 295);
      const rightHeaderItems = headerItems.filter((i) => i.transform[4] >= 295);

      const leftLines = groupItemsToLines(leftHeaderItems);
      const rightLines = groupItemsToLines(rightHeaderItems);
      const bodyLines = groupItemsToLines(bodyItems);

      allLines.push(...leftLines, ...rightLines, ...bodyLines);
    } else {
      allLines.push(...groupItemsToLines(items));
    }
  }

  return allLines;
}

/**
 * Parses Delivery Note lines into structured header and batch-wise line items
 */
export function parseDeliveryChallanLines(lines) {
  const fullText = lines.join("\n");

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
  };

  // 1. Delivery Note No.
  const stdChallanMatch = fullText.match(/\b(\d{2}-\d{2}[/_][A-Z][/_]\d{3,6})\b/);
  if (stdChallanMatch) {
    result.header.challanNo = stdChallanMatch[1].replace(/_/g, "/");
  } else {
    const challanLineIdx = lines.findIndex((l) =>
      /(?:Delivery\s*Note\s*No\.?|Challan\s*No\.?)/i.test(l)
    );
    if (challanLineIdx !== -1) {
      const currLine = lines[challanLineIdx];
      const inlineMatch = currLine.match(
        /(?:Delivery\s*Note\s*No\.?|Challan\s*No\.?)[\s\n:]*([A-Za-z0-9\/\-_]+)/i
      );
      if (inlineMatch && !/^(?:Dated|Reference|Buyer|Date)$/i.test(inlineMatch[1].trim())) {
        result.header.challanNo = inlineMatch[1].trim();
      } else if (lines[challanLineIdx + 1]) {
        const nextTokens = lines[challanLineIdx + 1].trim().split(/\s+/);
        if (nextTokens.length > 0 && !/^(?:Dated|Reference|Buyer|Date)$/i.test(nextTokens[0])) {
          result.header.challanNo = nextTokens[0].replace(/_/g, "/");
        }
      }
    }
  }

  // 2. Dated
  let extractedDate = "";
  const datedMatch = fullText.match(
    /\bDated[\s\n:]*(\d{1,2}-[A-Za-z]{3}-\d{2,4}|\d{1,2}[-/]\d{1,2}[-/]\d{2,4})/i
  );
  if (datedMatch) {
    extractedDate = normalizeDate(datedMatch[1]);
  }
  if (!extractedDate) {
    const anyDateMatch = fullText.match(/\b(\d{1,2}-[A-Za-z]{3}-\d{2,4})\b/);
    if (anyDateMatch) {
      extractedDate = normalizeDate(anyDateMatch[1]);
    }
  }
  if (extractedDate) {
    result.header.challanDate = extractedDate;
  }

  // 3. Buyer (Bill to) & Address
  const buyerIdx = lines.findIndex((l) => /Buyer\s*\(Bill\s*to\)/i.test(l));
  if (buyerIdx !== -1) {
    const inlineClient = lines[buyerIdx].replace(/Buyer\s*\(Bill\s*to\)[\s\n:]*/i, "").trim();
    let rawClient = inlineClient || (lines[buyerIdx + 1] ? lines[buyerIdx + 1].trim() : "");
    rawClient = rawClient.replace(/^M[s\/]\.?\s*/i, "");
    rawClient = rawClient
      .replace(/\s*(?:Plot\s*No|Village|Ta\.|GSTIN|State\s*Name|Place\s*of|Delivery\s*Note|Dated|Dispatched)[\s\S]*$/i, "")
      .trim();
    if (rawClient) {
      result.header.client = rawClient;
    }

    const startAddrIdx = inlineClient ? buyerIdx + 1 : buyerIdx + 2;
    const addressParts = [];
    for (let i = startAddrIdx; i < Math.min(startAddrIdx + 8, lines.length); i++) {
      const line = lines[i];
      if (/^(?:GSTIN|State\s*Name|Place\s*of|Delivery\s*Note|Buyer[’']s\s*Order|Dispatched|Bill\s*of|Motor)/i.test(line)) {
        break;
      }
      const cleanLine = line.replace(/\s*(?:GSTIN|State\s*Name|Place\s*of)[\s\S]*$/i, "").trim();
      if (cleanLine && cleanLine !== result.header.client) {
        addressParts.push(cleanLine);
      }
    }
    result.header.shipToAddress = addressParts.join(", ").replace(/,\s*,/g, ",").trim();
  }

  // 4. Buyer's Order No. / PO Numbers
  const poIdx = lines.findIndex((l) =>
    /(?:Buy\s*er[’']s\s*Order\s*No\.?|Purchase\s*Order\s*No\.?|(?:Buyer|Customer)\s*Order|\bOrder\s*No\.?|\bP\.?O\.?\s*(?:No\.?|Number)\b)/i.test(
      l
    )
  );
  if (poIdx !== -1) {
    const poTokens = [];
    for (let i = poIdx; i < Math.min(poIdx + 4, lines.length); i++) {
      const line = lines[i];
      if (
        i > poIdx &&
        /(?:Dispatch\s*Doc|Dispatched\s*through|Bill\s*of|Motor\s*Vehicle|Vehicle|Sl\s*No|Description\s*of|Description|Item\s*Name|Product|Particulars|Quantity|Qty|Rate|Amount|HSN)/i.test(line)
      ) {
        break;
      }
      let cleanedLine = line;
      if (i === poIdx) {
        // Discard EVERYTHING before the PO label on the first line
        const match = cleanedLine.match(
          /(?:Buy\s*er[’']s\s*Order\s*No\.?|Purchase\s*Order\s*No\.?|(?:Buyer|Customer)\s*Order|\bOrder\s*No\.?|\bP\.?O\.?\s*(?:No\.?|Number)\b)\s*[:\-]*(.*)/i
        );
        cleanedLine = match ? match[1] : "";
      }
      // Strip complete and partial dates
      cleanedLine = cleanedLine.replace(/\bDated[\s\S]*?(?=\s+[A-Za-z0-9]|$)/gi, "");
      cleanedLine = cleanedLine.replace(/\b\d{1,2}-[A-Za-z]{3}(?:-\d{2,4})?-?\b/gi, "");
      cleanedLine = cleanedLine.replace(/\b\d{1,2}[-/]\d{1,2}[-/]\d{2,4}\b/g, "");
      cleanedLine = cleanedLine.replace(/\b(?:Other\s*References|Reference\s*No)\b/gi, "");

      const rawTokens = cleanedLine.match(/[A-Za-z0-9\/\-_]{2,35}/g) || [];
      const valid = rawTokens
        .map((t) => t.replace(/^-+|-+$/g, "")) // Remove leading/trailing hyphens
        .filter((cleanT) => {
          if (!cleanT || cleanT.length < 3) return false;
          // Exclude partial date leftovers like "28-Jul" or "Jul-26"
          if (/^\d{1,2}-[A-Za-z]{3}$/i.test(cleanT) || /^[A-Za-z]{3}-\d{2,4}$/i.test(cleanT)) return false;
          // Exclude 10-digit phone numbers
          if (/^[6-9]\d{9}$/.test(cleanT)) return false;
          // Exclude stop words
          if (
            /^(?:Order|Buyer|Dated|Ref|Reference|Doc|Docs|No|Nos|Dispatched|Dispatch|Destination|Contact|State|Name|Gujarat|Code|GSTIN|PAN|Phone|Tel|Challan|Delivery|Note|Notes|Terms|Invoice|Bill|Date|Item|Sl|Qty|Quantity|Description|Product|Products)$/i.test(
              cleanT
            )
          ) {
            return false;
          }
          // Exclude dosage & measurement units (e.g. "100mg", "500mg", "10ml", "1kg", "50tab", "100pcs")
          if (/^\d+\s*(?:mg|ml|gm|g|kg|tab|tabs|cap|caps|box|boxes|nos|pcs|vial|vials|amp|ampoules|ltr|litres)$/i.test(cleanT)) {
            return false;
          }
          // Real PO numbers contain digits (e.g. "Po-1234", "GBPP26270418", "PO-1010")
          if (!/\d/.test(cleanT)) {
            return false;
          }
          return true;
        });

      poTokens.push(...valid);

      // If we already found valid PO number(s) on the PO line itself, stop scanning downward
      if (i === poIdx && poTokens.length > 0) {
        break;
      }
    }
    const uniquePos = Array.from(new Set(poTokens));
    if (uniquePos.length > 0) {
      result.header.poNo = uniquePos.join(", ");
    }
  }

  // 5. Motor Vehicle No.
  const vIdx = lines.findIndex((l) => /(?:Motor\s*Vehicle\s*No\.?|Vehicle\s*No\.?)/i.test(l));
  if (vIdx !== -1) {
    let vLine = lines[vIdx].replace(/(?:Motor\s*Vehicle\s*No\.?|Vehicle\s*No\.?)/i, "").trim();
    vLine = vLine.replace(/^[:\-\s]+/, "").trim();
    const vehRegex = /\b([A-Z]{2}[-\s]?\d{1,2}[-\s]?[A-Z]{1,3}[-\s]?\d{3,4})\b/i;
    const sameLineMatch = vLine.match(vehRegex);
    if (sameLineMatch) {
      result.header.vehicleNo = sameLineMatch[1].replace(/\s+/g, "").toUpperCase();
    } else if (vLine && !/^(?:Dated|Bill|LR|Terms|Dispatch|Description|Sl|Item|Product|-)/i.test(vLine) && /\d{3,4}/.test(vLine)) {
      result.header.vehicleNo = vLine.toUpperCase();
    } else if (lines[vIdx + 1]) {
      const nextLine = lines[vIdx + 1].trim();
      const nextLineMatch = nextLine.match(vehRegex);
      if (nextLineMatch) {
        result.header.vehicleNo = nextLineMatch[1].replace(/\s+/g, "").toUpperCase();
      }
    }
  }
  if (!result.header.vehicleNo) {
    const indVehicleMatch = fullText.match(/\b([A-Z]{2}\s*\d{1,2}\s*[A-Z]{1,3}\s*\d{3,4})\b/i);
    if (indVehicleMatch) {
      result.header.vehicleNo = indVehicleMatch[1].replace(/\s+/g, "").toUpperCase();
    }
  }
  if (!result.header.vehicleNo) {
    result.header.vehicleNo = "-";
  }

  // Helper to determine if a line is an address, client name, or standard header label
  const isAddressLine = (line) => {
    if (!line || line === "-") return false;
    return /(?:Block\s*No|Khata\s*No|Plot\s*No|Survey\s*No|City\s*Survey|House\s*No|Shop\s*No|Office\s*No|GIDC|Estate|Industrial|Complex|Opp\.?|Opposite|Nr\.?|Near|Road|Street|Lane|B\/h|Behind|Highway|Cross\s*Road|Phase|Sector|Zone|Santej|Khatraj|Changodar|Vadasar|Sanand|Moraiya|Naroda|Vatva|Odhav|Chhatral|Kalol|Kadi|Ahmedabad|Gandhinagar|Mehsana|Vadodara|Surat|Rajkot|Gujarat|Maharashtra|Village|Ta\.|Dist\.?|Pincode|Pin\s*Code|\b\d{6}\b|GSTIN|State\s*Name|Place\s*of)/i.test(line);
  };

  const isExcludedHeaderLine = (line) => {
    if (!line || line === "-") return true;
    const cleaned = line.trim();
    if (/^(?:Bill\s*of|LR|Motor\s*Vehicle|Vehicle\s*No|Destination|Dated|Terms|Dispatch\s*Doc|Buyer|Description|Sl\s*No|HSN)/i.test(cleaned)) {
      return true;
    }
    if (isAddressLine(cleaned)) {
      return true;
    }
    if (result.header.client) {
      const clientLower = result.header.client.toLowerCase();
      const lineLower = cleaned.toLowerCase();
      if (lineLower.includes(clientLower) || (clientLower.length > 5 && clientLower.includes(lineLower))) {
        return true;
      }
    }
    if (/^M[\/s]\.?\s*/i.test(cleaned)) {
      return true;
    }
    return false;
  };

  // 6. Transporter (Dispatched through)
  const tIdx = lines.findIndex((l) => /Dispatched\s*through/i.test(l));
  if (tIdx !== -1) {
    let tText = lines[tIdx].replace(/Dispatched\s*through/i, "").trim();
    tText = tText.replace(/^[:\-\s]+/, "").trim();
    tText = tText.replace(/\s*(?:Destination|Motor|Bill)[\s\S]*$/i, "").trim();

    if (tText && !isExcludedHeaderLine(tText)) {
      result.header.transporter = tText;
    } else {
      result.header.transporter = "-";
    }
  } else {
    result.header.transporter = "-";
  }

  // 7. LR / Docket No.
  const lrIdx = lines.findIndex((l) => /(?:Bill\s*of\s*Lading\/LR-RR\s*No\.?|LR\s*No\.?)/i.test(l));
  if (lrIdx !== -1) {
    let lrText = lines[lrIdx].replace(/(?:Bill\s*of\s*Lading\/LR-RR\s*No\.?|LR\s*No\.?)/i, "").trim();
    lrText = lrText.replace(/^[:\-\s]+/, "").trim();
    lrText = lrText.replace(/\s*(?:Motor\s*Vehicle|Destination)[\s\S]*$/i, "").trim();

    if (lrText && !isExcludedHeaderLine(lrText)) {
      result.header.lrDocketNo = lrText;
    } else {
      result.header.lrDocketNo = "-";
    }
  } else {
    result.header.lrDocketNo = "-";
  }

  // Helper to detect packaging / breakdown / specs lines that must NOT be treated as product names
  const isPackagingOrNonProductLine = (str) => {
    if (!str) return true;
    const s = String(str).trim();
    // Exclude any shipper packaging lines (including typos like Shipepr, Shiper, Shippr)
    if (/\b(?:Shipper|Shipepr|Shiper|Shippr|Shp)\b/i.test(s)) return true;
    // Exclude packaging breakdown formulas: e.g. "x 500 Nos = 4500", "x 1200 Nos = 2400", "x 500 Nos ="
    if (/\bx\s*\d+\s*(?:Nos|Pcs|units|Nso)?\s*=/i.test(s)) return true;
    // Exclude batch details: e.g. "---B.NO", "---WITHOUT B.NO", "---with Out B.No."
    if (/---\s*(?:B\.?\s*NO|WITHOUT|WITH\s*OUT)/i.test(s)) return true;
    // Exclude dimensions / specs only line: e.g. "130x22x170mm, 4clr", "44x46x44, foils & emboss"
    if (/^\d+\s*[xX*]\s*\d+(?:\s*[xX*]\s*\d+)?\s*(?:mm|cm|inch)?(?:\s*,|\s*$)/i.test(s)) return true;
    return false;
  };

  // 8. Box Count Calculation (Sum of all "X Shipper/Shipepr/Shiper" lines)
  const shipperMatches = fullText.matchAll(/(\d+)\s*(?:Shipper|Shipepr|Shiper|Shippr|Shp|Carton|Box)\s*x/gi);
  let totalBoxes = 0;
  for (const match of shipperMatches) {
    totalBoxes += parseInt(match[1], 10) || 0;
  }
  result.boxesCount = totalBoxes;

  // 9. Items & Batch Extraction
  // Find start of goods table (e.g. "Description of Goods" or "Sl No")
  let inGoodsSection = false;
  let currentItem = null;
  const items = [];

  const docHasBold = lines.some((l) => l && l.isBold);

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const lineText = String(line).trim();

    if (/Description\s*of\s*Goods/i.test(lineText) || /Sl\s*No\.?/i.test(lineText)) {
      inGoodsSection = true;
      continue;
    }

    if (inGoodsSection && (/Total\s*[\d,]+/i.test(lineText) || /Company’s\s*PAN/i.test(lineText) || /Recd\.\s*in\s*Good/i.test(lineText))) {
      // Reached the end of the goods table
      if (currentItem) {
        items.push(currentItem);
        currentItem = null;
      }
      break;
    }

    if (!inGoodsSection) continue;

    // Detect new item row start:
    // Only fetch product name when it is in BOLD and not a packaging/specs line
    const itemStartMatch = lineText.match(/^(\d+)\s+([A-Za-z0-9].*)$/);
    const isLineBold = Boolean(line && line.isBold);
    const isExcluded = isPackagingOrNonProductLine(lineText);
    const passesBoldCheck = docHasBold ? isLineBold : true;

    if (itemStartMatch && !isExcluded && passesBoldCheck) {
      if (currentItem) {
        items.push(currentItem);
      }

      const rest = itemStartMatch[2];
      // Try extracting HSN and Quantity from the line: e.g. "... 48192020 1,150.000 nos"
      const qtyMatch = rest.match(/(\d{6,8})?\s*([\d,]+\.?\d*)\s*(?:nos|pcs)?\s*$/i);
      let productName = rest;
      let totalQty = 0;

      if (qtyMatch && qtyMatch[2]) {
        totalQty = parseFloat(qtyMatch[2].replace(/,/g, "")) || 0;
        productName = rest.replace(qtyMatch[0], "").trim();
      }

      currentItem = {
        itemNo: itemStartMatch[1],
        productName: productName.trim(),
        totalQty: totalQty,
        batches: [],
      };
      continue;
    }

    // Check for "WITHOUT B.NO." or "WITHOUT BATCH" or "WITH OUT B.NO." lines: e.g. "---with Out B.No.- 1140 Nos"
    const withoutBatchMatch = lineText.match(/(?:---\s*)?(?:WITHOUT|WITH\s*OUT)\s*(?:B\.?\s*NO\.?|BATCH)?[-:,\s]*([\d,]+\.?\d*)\s*(?:NOS|nos|PCS|pcs)?/i);
    if (withoutBatchMatch && currentItem) {
      const batchQty = parseFloat(withoutBatchMatch[1].replace(/,/g, "")) || 0;
      currentItem.batches.push({
        batchNo: "WITHOUT BATCH",
        qty: batchQty,
      });
      continue;
    }

    // Check for Batch details in sub-lines: e.g. "--- B.No.,-AP 4908 :- 2250 Nos" or "---B.NO.-26HCD03 :- 5340 NOS"
    const isWithoutLine = /(?:WITHOUT|WITH\s*OUT)/i.test(lineText);
    if (!isWithoutLine && /(?:B\.?\s*NO|BATCH)/i.test(lineText) && currentItem) {
      const qtyAtEndMatch = lineText.match(/([\d,]+\.?\d*)\s*(?:NOS|nos|PCS|pcs|units)?\s*$/i);
      if (qtyAtEndMatch) {
        const batchQty = parseFloat(qtyAtEndMatch[1].replace(/,/g, "")) || 0;
        const afterBNo = lineText.replace(/^[\s\S]*?(?:B\.?\s*NO\.?|BATCH(?:\s*NO\.?)?)[-:,\s]*/i, "");
        const batchNameRaw = afterBNo.replace(qtyAtEndMatch[0], "").trim();
        const cleanBatchNo = batchNameRaw.replace(/[:\-\u2010-\u2015=\s]+$/, "").trim();
        if (cleanBatchNo && batchQty > 0) {
          currentItem.batches.push({
            batchNo: cleanBatchNo,
            qty: batchQty,
          });
          continue;
        }
      }
    }

    const batchMatch =
      lineText.match(/(?:---\s*)?B\.?\s*NO\.?[-:,\s]*([A-Za-z0-9][A-Za-z0-9\s\-_/]*?)\s*[:\-]+\s*([\d,]+\.?\d*)\s*(?:NOS|nos|PCS|pcs)?/i) ||
      lineText.match(/(?:---\s*)?B\.?\s*NO\.?[-:,\s]*([A-Za-z0-9\-_/]+)\s+([\d,]+\.?\d*)\s*(?:NOS|nos|PCS|pcs)?/i);
    if (batchMatch && currentItem) {
      const batchNo = batchMatch[1].trim();
      const batchQty = parseFloat(batchMatch[2].replace(/,/g, "")) || 0;
      currentItem.batches.push({
        batchNo,
        qty: batchQty,
      });
      continue;
    }

    // Check for optional batch order/balance subline: e.g. "(Order Qty: 500 | Balance: 100)"
    const orderBalMatch = lineText.match(/Order\s*Qty\s*:\s*([\d,]+)\s*\|\s*Balance\s*:\s*([\d,]+)/i);
    if (orderBalMatch && currentItem && currentItem.batches.length > 0) {
      const lastBatch = currentItem.batches[currentItem.batches.length - 1];
      lastBatch.ordered = parseFloat(orderBalMatch[1].replace(/,/g, "")) || 0;
      lastBatch.balance = parseFloat(orderBalMatch[2].replace(/,/g, "")) || 0;
      continue;
    }

    // Check if line contains standalone quantity for the item if not captured yet
    if (currentItem && currentItem.totalQty === 0 && !isExcluded) {
      const lineQtyMatch = lineText.match(/([\d,]+\.?\d*)\s*(?:nos|pcs)\s*$/i);
      if (lineQtyMatch) {
        currentItem.totalQty = parseFloat(lineQtyMatch[1].replace(/,/g, "")) || 0;
      }
    }
  }

  if (currentItem) {
    items.push(currentItem);
  }

  // Convert parsed items into flattened dispatch rows:
  // - If item has multiple batches, each batch becomes a separate row with its batch quantity
  // - If item has no sub-batches, it becomes one row with its total quantity
  let rowId = 1;
  const dispatchRows = [];

  items.forEach((item) => {
    if (item.batches && item.batches.length > 0) {
      item.batches.forEach((b) => {
        dispatchRows.push({
          id: Date.now() + rowId++,
          sobLine: "",
          productName: item.productName,
          batchNo: b.batchNo,
          ordered: b.ordered || 0,
          alreadyDisp: 0,
          balance: b.balance !== undefined ? b.balance : 0,
          dispatchQty: b.qty,
          uom: "Pcs",
          source: "From Challan",
        });
      });
    } else {
      dispatchRows.push({
        id: Date.now() + rowId++,
        sobLine: "",
        productName: item.productName,
        batchNo: "",
        ordered: 0,
        alreadyDisp: 0,
        balance: 0,
        dispatchQty: item.totalQty,
        uom: "Pcs",
        source: "From Challan",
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

/**
 * Extracts distinguishing keyword tokens from a product name
 */
function extractKeywords(str) {
  const ignoreWords = new Set([
    "nos", "pcs", "with", "inside", "clr", "printing", "flaps", "flap",
    "dripoff", "fbbdripoff", "mm", "cm", "inch",
    "box", "boxes", "syp", "syrup", "ml", "200ml", "100ml", "50ml", "30ml", "15ml", "10ml", "250ml", "500ml",
    "carton", "cartons", "bottle", "bottles", "tab", "tabs", "tablet", "tablets", "cap", "caps", "capsule", "capsules",
    "pack", "packs", "outer", "inner", "shipper", "shippers", "plain", "printed", "white", "foils", "foil", "emboss",
    "embossed", "uv", "fbbuv", "fbb", "gsm", "size"
  ]);
  return cleanAlphanumeric(str)
    .split(" ")
    .filter((w) => w.length >= 2 && !ignoreWords.has(w) && !isMasterWord(w));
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
 * Helper to extract paper/sheet format or layout fraction tokens like A/16, A/4, A/8, A/2, A4, A16, etc.
 */
export function extractPaperFormatTokens(str) {
  if (!str) return [];
  const s = String(str);
  const matches = s.match(/\b(?:[a-zA-Z]\s*[\/\-]\s*\d+|\b[a-zA-Z]\s*(?:16|4|8|2|32)\b|\b\d+\s*[\/\-]\s*(?:16|4|8|2|32)\b)/gi);
  if (!matches) return [];
  return matches
    .map((m) => m.toLowerCase().replace(/[^a-z0-9]/g, ""))
    .filter((tok) => /^(?:a16|a4|a8|a2|a32|a1|116|14|18|12)$/i.test(tok) || /^[a-z]\d+$/i.test(tok));
}

/**
 * Extracts packaging type: "leaflet", "catchcover", "outer", "inner", or "carton"
 * Normalizes "insert", "inserts", "leaflet", "leaflets", "literature", "literatures", "litreture" -> "leaflet"
 * Normalizes "catch cover", "catchcover", "cc", "c.c." -> "catchcover"
 * Normalizes spelling variants like "ineer" -> "inner"
 */
export function extractPackagingType(rawName) {
  if (!rawName) return null;
  const s = String(rawName).toLowerCase();

  // 1. Stickers / Labels
  const isSticker = /\b(?:stickers?|labels?|lables?|self\s*adhesive)\b/i.test(s);
  if (isSticker) return "sticker";

  // 2. Leaflets / Inserts / Literature
  const isLeaflet = /\b(?:leaflet|leaflets|insert|inserts|insrt|literature|literatures|litreture)\b/i.test(s);
  if (isLeaflet) return "leaflet";

  // 3. Catch Covers
  const isCatchCover = /(?:\bcatch\s*covers?|\bcatchcovers?|\bc\s*\.\s*c(?:\.|\b)|(?<!\d\s*)\bcc\b)/i.test(s);
  if (isCatchCover) return "catchcover";

  // 4. Outer Shipper Cartons (Master Carton / Shipper Box)
  const isOuter = /\b(?:outer|outers|shipper|shippers|master\s*carton)\b/i.test(s);

  // 5. Unit Box / Mono Carton / Inner Box (includes "Box", "Carton", "Inner", "INEER", "Unit Box", "Bx")
  const isInner = /\b(?:inner|inners|ineer|unit\s*box|mono\s*carton)\b/i.test(s);
  const isCarton = /\b(?:carton|cartons|box|boxes|bx)\b/i.test(s);

  if (isOuter && !isInner) return "outer";
  if (isInner || isCarton) return "carton";

  return null;
}

/**
 * Checks whether two product names have incompatible packaging types.
 * E.g. Box and Insert have ZERO connection and must NEVER match.
 * Box and Label have ZERO connection and must NEVER match.
 * Insert and Label have ZERO connection and must NEVER match.
 */
export function hasIncompatiblePackagingTypes(nameA, nameB) {
  if (!nameA || !nameB) return false;
  const sA = String(nameA).toLowerCase();
  const sB = String(nameB).toLowerCase();

  const isBoxA = /\b(?:box|boxes|bx|carton|cartons|outer|outers|inner|inners|ineer|unit\s*box|mono\s*carton|shipper|shippers)\b/i.test(sA);
  const isInsertA = /\b(?:insert|inserts|insrt|leaflet|leaflets|literature|literatures|litreture)\b/i.test(sA);
  const isLabelA = /\b(?:label|labels|lable|lables|sticker|stickers|self\s*adhesive)\b/i.test(sA);
  const isCatchCoverA = /(?:\bcatch\s*covers?|\bcatchcovers?|\bc\s*\.\s*c(?:\.|\b)|(?<!\d\s*)\bcc\b)/i.test(sA);

  const isBoxB = /\b(?:box|boxes|bx|carton|cartons|outer|outers|inner|inners|ineer|unit\s*box|mono\s*carton|shipper|shippers)\b/i.test(sB);
  const isInsertB = /\b(?:insert|inserts|insrt|leaflet|leaflets|literature|literatures|litreture)\b/i.test(sB);
  const isLabelB = /\b(?:label|labels|lable|lables|sticker|stickers|self\s*adhesive)\b/i.test(sB);
  const isCatchCoverB = /(?:\bcatch\s*covers?|\bcatchcovers?|\bc\s*\.\s*c(?:\.|\b)|(?<!\d\s*)\bcc\b)/i.test(sB);

  // 1. Box vs Insert: ZERO CONNECTION
  if ((isBoxA && isInsertB) || (isInsertA && isBoxB)) return true;

  // 2. Box vs Label: ZERO CONNECTION
  if ((isBoxA && isLabelB) || (isLabelA && isBoxB)) return true;

  // 3. Insert vs Label: ZERO CONNECTION
  if ((isInsertA && isLabelB) || (isLabelA && isInsertB)) return true;

  // 4. Catch Cover vs Box / Insert / Label: ZERO CONNECTION
  if (isCatchCoverA && (isBoxB || isInsertB || isLabelB)) return true;
  if (isCatchCoverB && (isBoxA || isInsertA || isLabelA)) return true;

  // 5. Inner vs Outer conflict
  const isInnerA = /\b(?:inner|inners|ineer)\b/i.test(sA);
  const isInnerB = /\b(?:inner|inners|ineer)\b/i.test(sB);
  const isOuterA = /\b(?:outer|outers)\b/i.test(sA);
  const isOuterB = /\b(?:outer|outers)\b/i.test(sB);
  if ((isOuterA && isInnerB) || (isInnerA && isOuterB)) {
    return true;
  }

  // 6. Dosage Form Incompatibility: Suspension/Syrup/Drops vs Tablet vs Capsule vs Injection
  // Suspension ("susp", "suspe", "suspension", "syrup") and Tablet ("tab", "tablet") have ZERO connection!
  const isSuspA = /\b(?:suspensions?|suspe|susp|syrups?|syp|drops?)\b/i.test(sA);
  const isTabA = /\b(?:tablets?|tabs?)\b/i.test(sA);
  const isCapA = /\b(?:capsules?|caps?)\b/i.test(sA);
  const isInjA = /\b(?:injections?|inj|vials?|ampoules?|amps?)\b/i.test(sA);

  const isSuspB = /\b(?:suspensions?|suspe|susp|syrups?|syp|drops?)\b/i.test(sB);
  const isTabB = /\b(?:tablets?|tabs?)\b/i.test(sB);
  const isCapB = /\b(?:capsules?|caps?)\b/i.test(sB);
  const isInjB = /\b(?:injections?|inj|vials?|ampoules?|amps?)\b/i.test(sB);

  // Susp vs Tab: ZERO CONNECTION
  if ((isSuspA && isTabB) || (isTabA && isSuspB)) return true;

  // Susp vs Cap: ZERO CONNECTION
  if ((isSuspA && isCapB) || (isCapA && isSuspB)) return true;

  // Tab vs Cap: ZERO CONNECTION
  if ((isTabA && isCapB) || (isCapA && isTabB)) return true;

  // Inj vs Tab / Susp / Cap: ZERO CONNECTION
  if ((isInjA && (isTabB || isSuspB || isCapB)) || (isInjB && (isTabA || isSuspA || isCapA))) return true;

  // 7. Domain Incompatibility: Food / Spice Mix vs Pharma Medicines
  // Food products (inst mix, idli, handwa, locho, khichadi, basundi, gota, masala)
  // have ZERO connection to Pharma medicines (pharma, wormal, susp, tab, cap, inj)!
  const isFoodA = /\b(?:inst\s*mix|instant\s*mix|rava|idli|handwa|locho|khichadi|basundi|dhokla|gota|spices?|masala|atta|flour)\b/i.test(sA);
  const isPharmaA = /\b(?:pharma|wormal|suspensions?|suspe|susp|syrups?|syp|tablets?|tabs?|capsules?|caps?|injections?|inj)\b/i.test(sA);

  const isFoodB = /\b(?:inst\s*mix|instant\s*mix|rava|idli|handwa|locho|khichadi|basundi|dhokla|gota|spices?|masala|atta|flour)\b/i.test(sB);
  const isPharmaB = /\b(?:pharma|wormal|suspensions?|suspe|susp|syrups?|syp|tablets?|tabs?|capsules?|caps?|injections?|inj)\b/i.test(sB);

  if ((isFoodA && isPharmaB) || (isPharmaA && isFoodB)) return true;

  // 7. extractPackagingType fallback check
  const typeA = extractPackagingType(nameA);
  const typeB = extractPackagingType(nameB);
  if (typeA && typeB && typeA !== typeB) {
    if ((typeA === "outer" || typeA === "carton") && (typeB === "outer" || typeB === "carton")) {
      return false; // both are box variants without explicit inner vs outer conflict
    }
    return true;
  }

  return false;
}

/**
 * Normalizes product name to account for minor naming differences between
 * delivery note PDFs and ERP product masters:
 * - Expands abbreviations (syp -> syrup, tab/tabs -> tablet, cap/caps -> capsule, inj -> injection, bx -> box, suspe -> susp)
 * - Preserves outer vs inner distinction (normalizes ineer -> inner, outers -> outer)
 * - Normalizes leaflet, insert, literature -> leaflet
 * - Normalizes catch cover, catchcover, cc, c.c. -> catchcover
 * - Strips bracketed printing/technical specs (e.g. (Fbb Uvd), (Fbbuv), (Emboss), (Drip Off)) without deleting sizes
 * - Normalizes units (100 gm -> 100gm, 100 gms -> 100gm)
 * - Strips trailing printing finish keywords (dripoff, emboss, uv, uvd, etc.)
 */
export function normalizeProductNameForMatch(name) {
  if (!name) return "";
  let s = String(name).toLowerCase();

  // 1. Remove bracketed printing finishes only, e.g. (Fbb Uvd), (Fbbuv), (Emboss), (Drip Off), (Metpet)
  // WITHOUT deleting bracketed sizes/grammage like (100gm), (250gm), (500ml)
  s = s.replace(/\([^)]*(?:fbb|uv|uvd|drip|emboss|foil|metpet|gloss|matt|coating|lamination|varnish)[^)]*\)/gi, " ");

  // 2. Remove remaining parentheses '(' and ')' so numbers inside like (100gm) are preserved as normal tokens
  s = s.replace(/[()]/g, " ");

  // 2.5 Separate attached pharma packaging/form words after numbers (e.g. 10tab -> 10 tab, 1x10tab -> 1x10 tab)
  s = s.replace(/(\d+)(tab|tabs|cap|caps|syp|inj|bx|box)\b/gi, "$1 $2");

  // 3. Normalize pack configurations like 1x10, 10x1x10, 10x10, 58x58x158 (DO NOT DELETE THEM!)
  s = s.replace(/\b(\d+)\s*[xX*]\s*(\d+)(?:\s*[xX*]\s*(\d+))?\b/gi, (m, a, b, c) => (c ? `${a}x${b}x${c}` : `${a}x${b}`));

  // 3.5 Normalize paper/sheet format fractions like A/16, A/4, A/8, A/2 -> a16, a4, a8, a2
  s = s.replace(/\b([a-zA-Z])\s*[\/\-]\s*(\d+)\b/gi, "$1$2");

  // 5. Common pharma abbreviations & plurals
  s = s.replace(/\b(?:drops|drop)\b/g, "drop");
  s = s.replace(/\b(?:boxes|box|bx)\b/g, "box");
  s = s.replace(/\b(?:cartons|carton)\b/g, "box");
  s = s.replace(/\b(?:outers|outer)\b/g, "outer");
  s = s.replace(/\b(?:ineer|inners|inner)\b/g, "inner");
  s = s.replace(/\b(?:leaflets?|inserts?|literatures?|litretures?|insrt)\b/g, "leaflet");
  s = s.replace(/(?:\bcatch\s*covers?|\bcatchcovers?|\bc\s*\.\s*c(?:\.|\b)|(?<!\d\s*)\bcc\b)/gi, "catchcover");
  s = s.replace(/\b(?:labels?|lables?|stickers?)\b/g, "label");
  s = s.replace(/\b(?:sachets|sachet)\b/g, "sachet");
  s = s.replace(/\b(?:syrups?|syrup|syp)\b/g, "syrup");
  s = s.replace(/\b(?:tablets?|tablet|tabs|tab)\b/g, "tab");
  s = s.replace(/\b(?:capsules?|capsule|caps|cap)\b/g, "cap");
  s = s.replace(/\b(?:injections?|injection|inj)\b/g, "inj");
  s = s.replace(/\b(?:suspensions?|suspe|susp)\b/g, "susp");
  s = s.replace(/\b(?:ointments|ointment|oint)\b/g, "ointment");

  // 6. Normalize units (e.g. 100 gm -> 100gm, 100 gms -> 100gm, 200 ml -> 200ml)
  s = s.replace(/(\d+)\s*(?:gms?|gm|g)\b/gi, "$1gm");
  s = s.replace(/(\d+)\s*(?:mls?|ml)\b/gi, "$1ml");
  s = s.replace(/(\d+)\s*(?:mgs?|mg)\b/gi, "$1mg");
  s = s.replace(/(\d+)\s*(?:kgs?|kg)\b/gi, "$1kg");
  s = s.replace(/(\d+)\s*(?:mcgs?|mcg)\b/gi, "$1mcg");

  // 7. Strip unbracketed printing finish keywords
  s = s.replace(/\b(?:dripoff|drip|off|emboss|embossed|embos|fbbuvd|fbbuv|fbb|uvd|uv|foils|foil|lamination|gloss|matt|coating|metpet|varnish)\b/gi, " ");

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
    "catchcover", "cc",
    "nos", "pcs", "with", "inside", "clr", "printing", "plain", "printed",
    "fbb", "uv", "uvd", "dripoff", "emboss", "foil", "white", "size", "gsm"
  ]);
  const tokens = clean
    .split(/\s+/)
    .filter((w) => w.length >= 3 && !ignore.has(w) && !isMasterWord(w) && !/^\d+$/.test(w));
  return tokens;
}

/**
 * Standard pharma, food, spice, and packaging stop words.
 * These words represent generic packaging types, dosage forms, or generic categories
 * and MUST NOT count as distinct brand names/flavors.
 */
export const PHARMA_PACKAGING_STOP_WORDS = new Set([
  // Packaging & pharma terms
  "tab", "tabs", "tablet", "tablets",
  "cap", "caps", "capsule", "capsules",
  "syr", "syrup", "syp", "inj", "injection",
  "dry", "suspension", "susp", "suspe", "drops", "drop",
  "ointment", "oint", "cream", "gel", "lotion",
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
  // Medicine formulation modifiers & strengths (NEVER standalone brand names)
  "forte", "plus", "ds", "sr", "mr", "cr", "er", "xl", "tr", "pr",
  "gold", "ultra", "max", "pro", "kid", "kids", "junior", "advance", "advanced",
  "active", "sugarfree", "sugar", "free", "fresh", "cool", "relief", "daily",
  "total", "care", "prime", "forte6", "forte10",
  // Common food / spice / generic filler words that are NOT unique brand flavors
  "masala", "powder", "mix", "pure", "special", "regular", "export", "rs", "wbl", "fbbuv", "fbbuvd", "fbb",
  "uv", "uvd", "emboss", "embossed", "embos", "dripoff", "clr", "printing"
]);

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
      dp[i][j] = Math.min(
        dp[i - 1][j] + 1,
        dp[i][j - 1] + 1,
        dp[i - 1][j - 1] + cost
      );
    }
  }
  return dp[m][n];
}

/**
 * Checks if two words match directly, as substrings, or within edit distance for typos
 */
export function isWordMatch(w1, w2) {
  if (!w1 || !w2) return false;
  if (w1 === w2) return true;
  const minLen = Math.min(w1.length, w2.length);
  const maxLen = Math.max(w1.length, w2.length);

  // Plural / singular match: e.g. box vs boxes, drop vs drops
  if (w1 + "s" === w2 || w2 + "s" === w1) return true;
  if (w1 + "es" === w2 || w2 + "es" === w1) return true;

  // Short words (length <= 4) must match exactly or as plural (never allow 'vita' to match 'vitamin' or 'vital')
  if (minLen <= 4) return false;

  // Typo tolerance: edit distance <= 1 for medium words
  if (minLen >= 5 && maxLen - minLen <= 1) {
    const dist = levenshteinDistance(w1, w2);
    if (dist <= 1) return true;
  } else if (minLen >= 7 && maxLen - minLen <= 2) {
    const dist = levenshteinDistance(w1, w2);
    if (dist <= 2 && (w1.startsWith(w2.slice(0, 3)) || w2.startsWith(w1.slice(0, 3)))) return true;
  }

  // Stem match only for long words (length >= 7)
  if (minLen >= 7 && maxLen - minLen <= 2 && (w1.startsWith(w2) || w2.startsWith(w1))) {
    return true;
  }

  return false;
}

/**
 * Checks if two brand token lists share a matching brand/flavor,
 * supporting single tokens, compound consecutive tokens (e.g. ["madu", "vada"] vs ["meduvada"]),
 * and typo/phonetic tolerance.
 */
export function areBrandTokensMatching(tokensA, tokensB) {
  if (!tokensA || !tokensB || tokensA.length === 0 || tokensB.length === 0) return false;

  // 1. Direct single token match
  for (const tA of tokensA) {
    for (const tB of tokensB) {
      if (isWordMatch(tA, tB)) return true;
    }
  }

  // 2. Generate compound tokens for A and B (e.g. "madu" + "vada" -> "maduvada")
  const getCompounds = (tokens) => {
    const list = [...tokens];
    for (let i = 0; i < tokens.length; i++) {
      let combined = tokens[i];
      for (let j = i + 1; j < Math.min(tokens.length, i + 3); j++) {
        combined += tokens[j];
        list.push(combined);
      }
    }
    return list;
  };

  const compoundsA = getCompounds(tokensA);
  const compoundsB = getCompounds(tokensB);

  for (const cA of compoundsA) {
    for (const cB of compoundsB) {
      if (isWordMatch(cA, cB)) return true;
    }
  }

  return false;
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
 * filtering out generic packaging stop words, numbers, sizes, and client name tokens.
 */
export function extractDistinctBrandTokens(productName, clientName = "") {
  if (!productName) return [];
  const clean = normalizeProductNameForMatch(productName);
  
  // Extract client tokens to exclude them (e.g. "Satvam", "Nutrifood", "Sun", "Cipla")
  const clientTokens = new Set(
    String(clientName || "")
      .toLowerCase()
      .replace(/[^a-z0-9]/g, " ")
      .split(/\s+/)
      .filter((w) => w.length >= 3)
  );

  return clean
    .split(/\s+/)
    .filter((w) => {
      if (!w || w.length < 2) return false;
      if (/\d/.test(w)) return false; // Any token containing digits (e.g. 10x30ml, 10x3gm, 30ml, a16) is NEVER a brand token
      if (PHARMA_PACKAGING_STOP_WORDS.has(w) || isMasterWord(w)) return false;
      if (clientTokens.has(w)) return false;
      // Filter out common English stop words of length 2
      if (w.length === 2 && /^(?:in|on|at|to|by|of|or|an|as|is|it|if|no|do|up)$/i.test(w)) return false;
      return true;
    });
}

/**
 * Computes similarity between a Challan product name and an ERP SOB product name.
 * Handles slight differences such as word order ("Drop 30ml" vs "30ml Drop"),
 * spacing (e.g. "Nc Sitol" vs "Ncsitol"), abbreviations, and extra finishes.
 */
export function computeProductNameSimilarity(rawA, rawB, clientName = "") {
  if (!rawA || !rawB) return { match: false, score: 0 };
  const normA = normalizeProductNameForMatch(rawA);
  const normB = normalizeProductNameForMatch(rawB);
  if (!normA || !normB) return { match: false, score: 0 };

  // Strict Size / Strength Guard: If both have distinct size tokens (e.g. 100gm vs 250gm),
  // they MUST match. A 100gm box can never match a 250gm or 500gm box!
  const sizesA = extractSizeTokens(normA);
  const sizesB = extractSizeTokens(normB);
  if (sizesA.length > 0 && sizesB.length > 0) {
    const hasCommonSize = sizesA.some((sz) => sizesB.includes(sz));
    if (!hasCommonSize) {
      return { match: false, score: 0 };
    }
  }

  // Strict Pack Configuration Guard: 1x10 vs 10x1x10 or 10x10
  const packsA = extractPackTokens(rawA);
  const packsB = extractPackTokens(rawB);
  if (packsA.length > 0 && packsB.length > 0) {
    const hasCommonPack = packsA.some((pk) => packsB.includes(pk));
    if (!hasCommonPack) {
      return { match: false, score: 0 };
    }
  }

  // Strict Paper / Sheet Format Guard (e.g. A/16 vs A/4 cannot cross-match)
  const formatsA = extractPaperFormatTokens(rawA);
  const formatsB = extractPaperFormatTokens(rawB);
  if (formatsA.length > 0 && formatsB.length > 0) {
    if (!formatsA.some((f) => formatsB.includes(f))) {
      return { match: false, score: 0 };
    }
  }


  // Strict Incompatible Packaging Guard: Box, Insert, and Label have ZERO connection!
  if (hasIncompatiblePackagingTypes(rawA, rawB)) {
    return { match: false, score: 0 };
  }
  const typeA = extractPackagingType(rawA);
  const typeB = extractPackagingType(rawB);
  const packagingBonus = (typeA && typeB && typeA === typeB) ? 3 : 0;
  const withBonus = (baseScore) => Math.min(100, baseScore + packagingBonus);

  // 1. Exact normalized match
  if (normA === normB) {
    return { match: true, score: withBonus(100) };
  }

  // 1.5 Order-Agnostic Exact Token-Set Match (e.g. "Betterment 30ml Lotion Lable" vs "Betterment Lotion 30ml Lable")
  const tokensA = new Set(normA.split(/\s+/).filter((w) => w && w.length >= 2));
  const tokensB = new Set(normB.split(/\s+/).filter((w) => w && w.length >= 2));
  if (tokensA.size > 0 && tokensA.size === tokensB.size && [...tokensA].every((t) => tokensB.has(t))) {
    return { match: true, score: withBonus(100) };
  }

  // 2. Space-Agnostic Brand Comparison (handles "Nc Sitol" vs "Ncsitol")
  const compactA = normA.replace(/\s+/g, "");
  const compactB = normB.replace(/\s+/g, "");
  if (compactA === compactB) {
    return { match: true, score: withBonus(98) };
  }

  // 3. Extract distinct brand / variant tokens
  const brandTokensA = extractDistinctBrandTokens(normA, clientName);
  const brandTokensB = extractDistinctBrandTokens(normB, clientName);

  if (brandTokensA.length > 0 && brandTokensB.length > 0) {
    let commonCount = 0;
    for (const tA of brandTokensA) {
      if (brandTokensB.some((tB) => isWordMatch(tA, tB))) {
        commonCount++;
      }
    }

    // STRICT BRAND GUARD: If ZERO distinct brand tokens match, check compound matching
    if (commonCount === 0) {
      if (areBrandTokensMatching(brandTokensA, brandTokensB)) {
        commonCount = 1;
      } else {
        return { match: false, score: 0 };
      }
    }

    const overlapA = commonCount / brandTokensA.length;
    const overlapB = commonCount / brandTokensB.length;
    const minOverlap = Math.min(overlapA, overlapB);
    const maxOverlap = Math.max(overlapA, overlapB);

    if (minOverlap === 1 && maxOverlap === 1) {
      return { match: true, score: withBonus(96) };
    }
    if (minOverlap >= 0.66) {
      return { match: true, score: withBonus(85 + Math.round(minOverlap * 10)) };
    }
    if (commonCount >= 1 && maxOverlap >= 0.5) {
      const score = Math.round(55 + maxOverlap * 35);
      return { match: true, score: withBonus(score) };
    }

    return { match: false, score: 0 };
  }

  // Fallback for short generic names without distinct brand words
  const rawTokensA = normA.split(/\s+/).filter((w) => w.length >= 2 && !PHARMA_PACKAGING_STOP_WORDS.has(w) && !isMasterWord(w));
  const rawTokensB = normB.split(/\s+/).filter((w) => w.length >= 2 && !PHARMA_PACKAGING_STOP_WORDS.has(w) && !isMasterWord(w));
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
 * Normalizes client name for matching:
 * Strips prefixes/suffixes like "M/s", "Pvt Ltd", "Private Limited", "Ltd", "Limited", etc.
 */
function normalizeClientName(name) {
  if (!name) return "";
  let s = String(name).toLowerCase();
  s = s.replace(/^m[s\/]\.?\s*/i, "");
  s = s.replace(/\b(?:private\s*limited|pvt\s*\.?\s*ltd|limited|ltd|llp|inc|corp)\b/gi, " ");
  return cleanAlphanumeric(s);
}

/**
 * Checks if two client names match or have strong distinctive token overlap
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

  // Ignore generic company descriptors when determining client identity
  const ignoreClientWords = new Set([
    "india", "pharma", "pharmaceuticals", "pharmaceutical", "laboratories",
    "laboratory", "labs", "lab", "enterprises", "enterprise", "industries",
    "industry", "products", "product", "healthcare", "care", "remedies",
    "lifesciences", "lifescience", "life", "sciences", "science", "holdings",
    "holding", "group", "co", "company"
  ]);

  const distinctTokensA = tokensA.filter((w) => !ignoreClientWords.has(w));
  const distinctTokensB = tokensB.filter((w) => !ignoreClientWords.has(w));

  if (distinctTokensA.length > 0 && distinctTokensB.length > 0) {
    const setDistinctB = new Set(distinctTokensB);
    const distinctCommon = distinctTokensA.filter((t) => setDistinctB.has(t)).length;
    return distinctCommon >= 1;
  }

  const setB = new Set(tokensB);
  const common = tokensA.filter((t) => setB.has(t)).length;
  return common >= 1 && (common / Math.min(tokensA.length, tokensB.length) >= 0.5);
}

/**
 * Checks if two product names share at least one meaningful matching brand/flavor word
 */
export function checkProductWordsMatch(nameA, nameB, clientName = "") {
  if (!nameA || !nameB) return false;

  // Strict Incompatible Packaging Guard: Box, Insert, and Label have ZERO connection!
  if (hasIncompatiblePackagingTypes(nameA, nameB)) {
    return false;
  }

  // Strict Pack Configuration Guard: 1x10 vs 10x1x10 cannot match
  const packsA = extractPackTokens(nameA);
  const packsB = extractPackTokens(nameB);
  if (packsA.length > 0 && packsB.length > 0 && !packsA.some((pk) => packsB.includes(pk))) {
    return false;
  }

  // Strict Size Guard: 100ml vs 200ml cannot match
  const sizesA = extractSizeTokens(nameA);
  const sizesB = extractSizeTokens(nameB);
  if (sizesA.length > 0 && sizesB.length > 0 && !sizesA.some((sz) => sizesB.includes(sz))) {
    return false;
  }


  const brandTokensA = extractDistinctBrandTokens(nameA, clientName);
  const brandTokensB = extractDistinctBrandTokens(nameB, clientName);

  if (brandTokensA.length > 0 && brandTokensB.length > 0) {
    return areBrandTokensMatching(brandTokensA, brandTokensB);
  }

  const cleanA = cleanAlphanumeric(nameA);
  const cleanB = cleanAlphanumeric(nameB);
  return Boolean(cleanA && cleanB && cleanA === cleanB);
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
  if (isWithoutA && isWithoutB) return true;
  return false;
}

/**
 * Enriches parsed lines with SOB data from the ERP:
 * 1. STRICT CLIENT ISOLATION: Entries must strictly belong to the client on the delivery challan.
 * 2. 3-WAY MATCH: Checks PO Number, Client Name, and Product Name simultaneously.
 * 3. FALLBACK: If PO is missing, Client Name + Product Name accurately isolates the order.
 */
export function enrichLinesWithErpData(parsedLines, sobList = [], headerContext = {}, jobCards = []) {
  if (!parsedLines || parsedLines.length === 0) return parsedLines;

  const rawPo = String(headerContext.poNo || "");
  const rawClient = String(headerContext.client || "").trim();
  const hasClientHeader = Boolean(rawClient);

  const targetPoTokens = rawPo
    .split(/[,;\/\s]+/)
    .map((p) => cleanAlphanumeric(p))
    .filter(
      (p) => p && p.length >= 4 && !/^(?:po|pono|order|orderno)$/i.test(p)
    );

  const fullClean = cleanAlphanumeric(rawPo);
  if (fullClean && fullClean.length >= 4 && !targetPoTokens.includes(fullClean)) {
    targetPoTokens.push(fullClean);
  }

  // Pre-process all Job Cards into flat candidate items for accurate & rapid matching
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

    const details = Array.isArray(jc.artWorkDetails) && jc.artWorkDetails.length > 0
      ? jc.artWorkDetails
      : Array.isArray(jc.jobCardNo?.artWorkDetails) && jc.jobCardNo.artWorkDetails.length > 0
      ? jc.jobCardNo.artWorkDetails
      : [];

    details.forEach((d) => {
      const poClean = cleanAlphanumeric(d.poNo || jc.poNo || "");
      const detailClient = d.clientName || jcClient;
      flatJobCardItems.push({
        jobCardNo: jcNo,
        jobCardDoc: jc,
        artWorkDetail: d,
        poNo: d.poNo || jc.poNo || "",
        poClean,
        clientName: detailClient,
        sobNo: d.sobNo || "",
        productName: d.productName || d.product?.productName || "",
        batches: Array.isArray(d.artWorkBatches) ? d.artWorkBatches : [],
        orderQuantity: Number(d.orderQuantity || d.productionQty || jc.sheetQuantity || 0),
      });
    });
  });

  // STRICT CLIENT FILTERING: If client is specified on the challan, candidate items MUST belong to that client
  const candidateJobCardItems = hasClientHeader
    ? flatJobCardItems.filter((item) => {
        if (!item.clientName) return true;
        return computeClientSimilarity(rawClient, item.clientName);
      })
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

    // Prepare unified candidate pool (Job Cards + SOBs)
    const candidates = [];

    // 1. Job Card candidates (only include if sobNo is empty or belongs to the valid sobList)
    candidateJobCardItems.forEach((jc) => {
      if (jc.sobNo && sobList && sobList.length > 0 && !sobList.some((s) => s.sobNo === jc.sobNo)) {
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
        orderQuantity: jc.orderQuantity || 0,
      });
    });

    // 2. SOB candidates
    (candidateSobsPool || []).forEach((sob) => {
      const sobProdName =
        sob.product?.productName ||
        sob.productName ||
        (Array.isArray(sob.products) && sob.products.length > 0
          ? sob.products.map((p) => p?.productName || "").filter(Boolean).join(" ")
          : "") ||
        "";
      const batches = Array.isArray(sob.batches)
        ? sob.batches.map((b) => ({ batchName: b.batchName || "", orderQty: b.qty || 0 }))
        : [];
      candidates.push({
        type: "sob",
        jobCardNo: "",
        sobNo: sob.sobNo || "",
        productName: sobProdName,
        clientName: sob.client?.clientName || sob.clientName || (typeof sob.client === "string" ? sob.client : "") || "",
        poClean: cleanAlphanumeric(sob.poNo || ""),
        batches: batches,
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
      const lineTokens = new Set(normLineName.split(/\s+/).filter((w) => w && (w.length >= 2 || /^\d+$/.test(w))));
      const candTokens = new Set(normCandName.split(/\s+/).filter((w) => w && (w.length >= 2 || /^\d+$/.test(w))));

      // Resolve the candidate's format specifiers from BOTH cand.productName AND its underlying SOB name:
      const lineFormats = extractPaperFormatTokens(lineProductName);
      const candSobClean = String(cand.sobNo || "").replace(/[^0-9]/g, "");
      const matchedSobObj = (sobList || []).find((s) => {
        if (s.sobNo === cand.sobNo) return true;
        const sClean = String(s.sobNo || "").replace(/[^0-9]/g, "");
        return Boolean(candSobClean && sClean && sClean === candSobClean);
      });
      const officialSobProdName =
        matchedSobObj?.product?.productName ||
        matchedSobObj?.productName ||
        "";
      const combinedCandName = `${cand.productName} ${officialSobProdName}`;
      const candFormats = extractPaperFormatTokens(combinedCandName);
      const hasLineFmt = lineFormats.length > 0;
      const hasCandFmt = candFormats.length > 0;
      if (hasLineFmt && hasCandFmt) {
        if (!lineFormats.some((f) => candFormats.includes(f))) {
          continue; // Incompatible formats (e.g. A/16 vs A/4) -> cannot match!
        }
      }

      // 1. Check exact or near-exact normalized match
      // A candidate with a specialized format (e.g. A/16 on SOB) cannot be an exact match for a line without that format!
      const isExactNormalized = Boolean(
        normLineName && normCandName && normLineName === normCandName &&
        (!hasCandFmt || hasLineFmt)
      );
      const isCompactExact = Boolean(
        compactLineName && compactCandName && compactLineName === compactCandName &&
        (!hasCandFmt || hasLineFmt)
      );
      const isExactTokenSet = Boolean(
        lineTokens.size > 0 &&
        lineTokens.size === candTokens.size &&
        [...lineTokens].every((t) => candTokens.has(t)) &&
        (!hasCandFmt || hasLineFmt)
      );
      const isSubstringExact = Boolean(
        normLineName && normCandName &&
        (normLineName.includes(normCandName) || normCandName.includes(normLineName)) &&
        Math.min(normLineName.length, normCandName.length) / Math.max(normLineName.length, normCandName.length) >= 0.75 &&
        (!hasCandFmt || hasLineFmt)
      );

      // Compute similarity score passing client name context
      const sim = computeProductNameSimilarity(lineProductName, cand.productName, rawClient);

      // HARD GATE: If product names do NOT match, DISQUALIFY immediately.
      // Never allow unrelated products to match just because client/qty matched!
      if (!isExactNormalized && !isCompactExact && !isExactTokenSet && (!sim.match || sim.score < 65)) {
        continue;
      }

      const nameScore = isExactNormalized ? 100 : isExactTokenSet ? 100 : isCompactExact ? 98 : isSubstringExact ? 92 : sim.score;

      // Product name accuracy is dominant:
      let score = nameScore * 1000;

      // Bonus for exact name match (+20,000 points)
      if (isExactNormalized) score += 20000;
      else if (isExactTokenSet) score += 18000;
      else if (isCompactExact) score += 15000;
      else if (isSubstringExact) score += 5000;

      // Format bonus or penalty:
      if (hasLineFmt && hasCandFmt && lineFormats.some((f) => candFormats.includes(f))) {
        score += 25000; // Strong bonus for matching specific format (e.g. A/16 on both)
      } else if (!hasLineFmt && hasCandFmt) {
        // Candidate has a specialized format (e.g. A/16), but challan line is base product:
        // Strongly penalize so base product candidate (like SOB-1911 Lable) wins!
        score -= 50000;
      }

      // Strict PO Verification:
      let poMatched = false;
      let poConflicted = false;
      if (targetPoTokens.length > 0) {
        if (cand.poClean) {
          poMatched = targetPoTokens.some(
            (tok) =>
              cand.poClean === tok ||
              cand.poClean.includes(tok) ||
              (tok.includes(cand.poClean) && cand.poClean.length >= 4)
          );
          if (!poMatched && cand.poClean.length >= 4) {
            poConflicted = true;
          }
        }
      }

      // PO CONFLICT HANDLING:
      // If candidate belongs to a different PO, strongly penalize it;
      // only completely disqualify if the product name match is not strong (< 80).
      if (poConflicted) {
        if (nameScore < 80) {
          continue;
        }
        score -= 20000;
      }

      // Strong bonus for PO match (+50,000 points) so matching PO dominates
      if (poMatched) {
        score += 50000;
      }

      // Client match bonus (+200 points)
      if (rawClient && cand.clientName && computeClientSimilarity(rawClient, cand.clientName)) {
        score += 200;
      }

      // Batch match bonus (+300 points)
      let currentBatch = null;
      if (line.batchNo && cand.batches.length > 0) {
        const found = cand.batches.find((b) => isBatchNameMatch(b.batchName, line.batchNo));
        if (found) {
          currentBatch = found;
          score += 300;
        }
      }

      // Quantity match bonus (Exact match + Nearby quantity match)
      if (lineQty > 0) {
        const candQtys = [Number(cand.orderQuantity) || 0];
        (cand.batches || []).forEach((b) => {
          const bq = Number(b.orderQty || b.productionQty || b.qty) || 0;
          if (bq > 0) candQtys.push(bq);
        });
        const validCandQtys = candQtys.filter((q) => q > 0);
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
            score += 100; // Exact quantity match
            if (!currentBatch) {
              const batchWithMatchingQty = cand.batches.find(
                (b) => Number(b.orderQty || b.productionQty || b.qty) === lineQty
              );
              if (batchWithMatchingQty) {
                currentBatch = batchWithMatchingQty;
              }
            }
          } else if (percentDiff <= 0.10) {
            score += 60; // Within 10%
          } else if (percentDiff <= 0.25) {
            score += 30; // Within 25%
          } else if (percentDiff <= 0.50) {
            score += 15; // Within 50%
          }
        }
      }

      // Job card bonus (+20 points) - prefer Job Card if product name matches equally well AND does not have format mismatch
      if (cand.type === "jc" && (!hasCandFmt || hasLineFmt)) score += 20;

      if (score > bestScore) {
        bestScore = score;
        bestCandidate = cand;
        bestMatchedBatch = currentBatch;
      }
    }

    // Only accept if high confidence (score >= 60,000 or exact match)
    if (bestCandidate && bestScore >= 60000) {
      const isWithoutBatch = /without|with\s*out|no\s*batch/i.test(line.batchNo || "");
      const batches = bestCandidate.batches || [];
      const matchedBatch =
        bestMatchedBatch || (!isWithoutBatch && batches.length === 1 ? batches[0] : null);

      const orderedQty = matchedBatch
        ? Number(matchedBatch.orderQty || matchedBatch.productionQty || matchedBatch.qty || 0)
        : (line.ordered || bestCandidate.orderQuantity || 0);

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
        batchNo: matchedBatch ? matchedBatch.batchName : (line.batchNo || ""),
        ordered: orderedQty,
        alreadyDisp: 0,
        balance: balance,
        source: bestCandidate.type === "jc" ? "From Job Sheet" : "From SOB",
      };
    }

    // If no high-confidence match found, return line as-is WITHOUT forcing a wrong SOB!
    return line;
  });

  // Disambiguation across lines: prevent duplicate SOB assignments when other candidates exist
  const assignedSobs = new Map();
  enrichedLines.forEach((l) => {
    if (l.sobLine && l.sobLine !== "-") {
      assignedSobs.set(l.sobLine, (assignedSobs.get(l.sobLine) || 0) + 1);
    }
  });

  if (Array.from(assignedSobs.values()).some((count) => count > 1)) {
    enrichedLines = enrichedLines.map((l) => {
      const isDuplicated = assignedSobs.get(l.sobLine) > 1;
      if (!isDuplicated) return l;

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

      // If this line does NOT have the format specifier, but the assigned SOB has it:
      // Reassign to an available SOB that matches the line without the format specifier!
      if (lFormats.length === 0 && sobFormats.length > 0) {
        const alternativeSob = (sobList || []).find((s) => {
          if (s.sobNo === l.sobLine) return false;
          const sName = s.product?.productName || s.productName || "";
          const sFmt = extractPaperFormatTokens(sName);
          if (sFmt.length > 0) return false;
          return checkProductWordsMatch(l.productName, sName, headerContext?.client || "");
        });

        if (alternativeSob) {
          const batches = Array.isArray(alternativeSob.batches) ? alternativeSob.batches : [];
          const isWithoutBatch = /without|with\s*out|no\s*batch/i.test(l.batchNo || "");
          const matchedBatch =
            batches.find((b) => isBatchNameMatch(b.batchName, l.batchNo)) ||
            (!isWithoutBatch && batches.length === 1 ? batches[0] : null);

          const orderedQty = matchedBatch
            ? Number(matchedBatch.orderQty || matchedBatch.productionQty || matchedBatch.qty || 0)
            : Number(alternativeSob.totalQuantity || l.ordered || 0);

          const lineQty = Number(l.dispatchQty) || 0;

          return {
            ...l,
            sobLine: alternativeSob.sobNo,
            sobProductName: alternativeSob.product?.productName || alternativeSob.productName || "",
            batchNo: matchedBatch ? matchedBatch.batchName : (l.batchNo || ""),
            ordered: orderedQty,
            balance: Math.max(0, orderedQty - lineQty),
            source: "From SOB",
          };
        }
      }

      return l;
    });
  }

  // If matched SOB/Job Card has real batches in database and does not have "without batch",
  // omit "without batch" lines as requested:
  return enrichedLines.filter((l) => {
    const isWithout = /without|with\s*out|no\s*batch/i.test(l.batchNo || "");
    if (!isWithout) return true;

    if (l.sobLine) {
      const targetSob = (candidateSobsPool || []).find((s) => s.sobNo === l.sobLine);
      const sobBatches = Array.isArray(targetSob?.batches) ? targetSob.batches : [];
      const hasWithoutInDb = sobBatches.some((b) => /without|with\s*out|no\s*batch/i.test(b.batchName || ""));
      if (sobBatches.length > 0 && !hasWithoutInDb) {
        return false;
      }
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

