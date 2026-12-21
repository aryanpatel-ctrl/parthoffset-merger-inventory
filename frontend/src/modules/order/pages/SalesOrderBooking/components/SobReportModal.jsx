import { useEffect, useState } from "react";
import {
  Modal,
  ModalOverlay,
  ModalContent,
  ModalHeader,
  ModalCloseButton,
  ModalBody,
  ModalFooter,
  Button,
  Table,
  Thead,
  Tbody,
  Tr,
  Th,
  Td,
  Box,
  Spinner,
  Center,
  Text,
} from "@chakra-ui/react";
import { BiDownload } from "react-icons/bi";
import { jsPDF } from "jspdf";
import { salesOrderBookingService } from "../../../../../api/services";
import { formatDateForDisplay as formatDate } from "../../../../../utils/dateHelpers";

// TEAM's SOB Report (their production 2026-12-14..17: e962cc3, ee78e9d, fa7d1da): one SOB's PO, client, product,
// batches, rate, size, paper and its front / back / other process, on screen and as an A4 PDF. Two changes: the
// size is the SOB's own (sizeInMm) before the product master's, and a rate keeps its 3rd and 4th decimals

const formatVal = (v) => {
  if (v === null || v === undefined || v === "") return "-";
  if (Array.isArray(v)) {
    const joined = v
      .map((item) =>
        typeof item === "object"
          ? item?.name || item?.processName || item?.batchNo || ""
          : String(item)
      )
      .filter(Boolean)
      .join(", ");
    return joined || "-";
  }
  if (typeof v === "object") return v.name || v.clientName || v.productName || "-";
  return String(v);
};

const extractProcesses = (sob) => {
  const src = sob || {};
  const prod = sob?.product || {};
  const isSet = (v) => v !== "-" && v.toLowerCase() !== "none" && v.toLowerCase() !== "no";

  const formatColors = (sideObj) => {
    const colors = sideObj?.colors;
    if (!colors || typeof colors !== "object") return "";
    return ["c", "m", "y", "k", "pantone"]
      .filter((k) => Boolean(colors[k]))
      .map((k) => k.toUpperCase())
      .join(", ");
  };

  const buildLabeledLines = (entries) =>
    entries
      .map(([label, val]) => {
        const formatted = formatVal(val);
        return isSet(formatted) ? `${label}: ${formatted}` : "";
      })
      .filter(Boolean);

  const formatPantone = (arr) => {
    if (!Array.isArray(arr) || arr.length === 0) return "";
    return arr
      .map((p) => (typeof p === "string" ? p : p?.name || p?.inkName || p?.materialName || p?.label || ""))
      .filter(Boolean)
      .join(", ");
  };

  const formatColour = (sideKey, legacyKey) => {
    const side = src[sideKey] || prod[sideKey];
    const base = formatColors(side) || formatVal(src[legacyKey] || prod[legacyKey]);
    const codes = side?.colors?.pantone ? formatPantone(side.pantoneInkCodes) : "";
    return [base === "-" ? "" : base, codes && `(${codes})`].filter(Boolean).join(" ");
  };

  const frontLines = buildLabeledLines([
    ["Colour", formatColour("printingFrontSide", "frontColor")],
    ["Coating", src.frontCoating || prod.frontCoating],
    ["Lamination", src.frontLamination || prod.frontLamination],
    ["Foils", src.foilsFrontSideDetails || prod.foilsFrontSideDetails || src.foilsFrontSide || prod.foilsFrontSide],
  ]);

  const backLines = buildLabeledLines([
    ["Colour", formatColour("printingBackSide", "backColor")],
    ["Coating", src.backCoating || prod.backCoating],
    ["Lamination", src.backLamination || prod.backLamination],
    ["Foils", src.foilsBackSideDetails || prod.foilsBackSideDetails || src.foilsBackSide || prod.foilsBackSide],
  ]);

  const yesLabel = (val) =>
    String(val || "").trim().toLowerCase() === "yes" ? "Yes" : "";

  const otherLines = buildLabeledLines([
    ["Die Cut", yesLabel(src.dieCut || prod.dieCut || src.dieCutting || prod.dieCutting)],
    ["Emboss", src.emboss || prod.emboss],
    ["Pesting", src.pesting || prod.pesting || src.pasting || prod.pasting],
    ["Back to Back Pesting", yesLabel(src.backToBackPesting || prod.backToBackPesting)],
    ["Window Pesting", yesLabel(src.windowPesting || prod.windowPesting)],
  ]);

  const frontProcess = frontLines.length > 0 ? frontLines.join("\n") : "-";
  const backProcess = backLines.length > 0 ? backLines.join("\n") : "-";
  const otherProcess = otherLines.length > 0 ? otherLines.join("\n") : "-";

  return { frontProcess, backProcess, otherProcess };
};

export default function SobReportModal({ isOpen, onClose, sobRow }) {
  const [sob, setSob] = useState(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!isOpen || !sobRow?._id) return;
    let active = true;
    setLoading(true);
    salesOrderBookingService
      .getById(sobRow._id)
      .then((res) => {
        if (!active) return;
        setSob(res?.data || sobRow);
      })
      .catch(() => {
        if (!active) return;
        setSob(sobRow);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [isOpen, sobRow]);

  const data = sob || sobRow || {};
  const hasBatches = Array.isArray(data?.batches) && data.batches.length > 0;
  const poDate = data?.poDate ? formatDate(data.poDate) : "-";
  const poNo = formatVal(data?.poNo);
  const clientName = formatVal(data?.client?.clientName || data?.clientName);
  const productName = formatVal(data?.product?.productName || data?.productName);
  const rawRate = data?.rate ?? data?.product?.rate;
  const rate =
    rawRate !== null && rawRate !== undefined && rawRate !== "" && !Number.isNaN(Number(rawRate))
      ? Number(rawRate).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 4, useGrouping: false })
      : "-";
  const rawSize = formatVal(data?.sizeInMm || data?.size || data?.product?.size || data?.dimension);
  const size =
    rawSize !== "-" && !/\bmm$/i.test(rawSize.trim())
      ? `${rawSize.trim()} mm`
      : rawSize;
  const paper = formatVal(data?.paperType?.name || data?.paperType || data?.paper?.name || data?.paper);
  const { frontProcess, backProcess, otherProcess } = extractProcesses(data);

  let hasBatchValues = false;
  const batchQty = hasBatches
    ? data.batches
        .map((b) => {
          const bName = formatVal(b?.batchName || b?.batchNo || b?.batchNumber || b?.name);
          const qVal = formatVal(b?.quantity ?? b?.qty ?? data?.totalQuantity ?? data?.quantity);
          if (bName !== "-") hasBatchValues = true;
          if (bName !== "-" && qVal !== "-") return `${bName} - ${qVal} qty`;
          if (bName !== "-") return bName;
          if (qVal !== "-") return `${qVal} qty`;
          return "";
        })
        .filter(Boolean)
        .join("\n") || "-"
    : (() => {
        const bName = formatVal(data?.batchNo);
        const qVal = formatVal(data?.totalQuantity ?? data?.quantity);
        if (bName !== "-") hasBatchValues = true;
        if (bName !== "-" && qVal !== "-") return `${bName} - ${qVal} qty`;
        if (bName !== "-") return bName;
        if (qVal !== "-") return `${qVal} qty`;
        return "-";
      })();

  const tableRows = [
    [
      poDate,
      poNo,
      clientName,
      productName,
      batchQty,
      rate,
      size,
      paper,
      frontProcess,
      backProcess,
      otherProcess,
    ],
  ];

  const allColumns = [
    { header: "PO Date", width: 20, isProcess: false },
    { header: "PO Number", width: 21, isProcess: false },
    { header: "Client Name", width: 24, isProcess: false },
    { header: "Product Name", width: 24, isProcess: false },
    { header: hasBatchValues ? "Batch No. - Qty" : "Qty", width: 28, isProcess: false },
    { header: "Rate", width: 12, isProcess: false },
    { header: "Size", width: 16, isProcess: false },
    { header: "Paper", width: 14, isProcess: false },
    { header: "Front Process", width: 39, isProcess: true },
    { header: "Back Process", width: 39, isProcess: true },
    { header: "Other Process", width: 33, isProcess: true },
  ];

  const visibleColIndices = allColumns
    .map((_, idx) => idx)
    .filter((idx) =>
      tableRows.some((row) => {
        const val = String(row[idx] ?? "").trim();
        return val !== "" && val !== "-";
      })
    );

  const visibleColumns = visibleColIndices.map((idx) => allColumns[idx]);
  const visibleRows = tableRows.map((row) => visibleColIndices.map((idx) => row[idx]));

  const handleDownloadPdf = () => {
    const doc = new jsPDF({ orientation: "portrait", unit: "mm", format: "a4" });
    const margin = 10;
    const pageW = 210;
    const pageH = 297;
    const contentW = pageW - margin * 2; // 190mm
    const fieldColW = 50;
    const valueColW = contentW - fieldColW; // 140mm
    const subLabelW = 35;

    let y = 16;
    doc.setFont("helvetica", "bold");
    doc.setFontSize(12);
    doc.text(`Sales Order Booking Report - ${formatVal(data?.sobNo)}`, margin, y);
    y += 7;

    visibleRows.forEach((rowCells, rIdx) => {
      if (rIdx > 0) {
        y += 4;
      }

      visibleColumns.forEach((col, cIdx) => {
        const cell = rowCells[cIdx];
        const isProcessCol = col?.isProcess && typeof cell === "string" && cell.includes(":");

        let rowH = 7;
        let processSubRows = [];
        let wrappedVal = [];

        if (isProcessCol) {
          const rawLines = String(cell || "").split("\n").filter(Boolean);
          processSubRows = rawLines.map((rawLine) => {
            const colonIdx = rawLine.indexOf(":");
            const label = colonIdx !== -1 ? rawLine.slice(0, colonIdx).trim() : "";
            const val = colonIdx !== -1 ? rawLine.slice(colonIdx + 1).trim() : rawLine;
            const labelLines = doc.splitTextToSize(label, subLabelW - 3);
            const valLines = doc.splitTextToSize(val, valueColW - subLabelW - 3);
            const lineCount = Math.max(labelLines.length, valLines.length, 1);
            const subH = Math.max(5.5, lineCount * 3.8 + 2);
            return { labelLines, valLines, subH };
          });
          rowH = Math.max(7, processSubRows.reduce((s, r) => s + r.subH, 0));
        } else {
          doc.setFont("helvetica", "normal");
          doc.setFontSize(8);
          wrappedVal = cell ? doc.splitTextToSize(String(cell), valueColW - 4) : ["-"];
          rowH = Math.max(7, wrappedVal.length * 4 + 3);
        }

        if (y + rowH > pageH - margin) {
          doc.addPage();
          y = margin;
        }

        // Field name cell
        doc.setFillColor(237, 242, 247);
        doc.rect(margin, y, fieldColW, rowH, "FD");
        doc.setFont("helvetica", "bold");
        doc.setFontSize(8);
        doc.text(col.header, margin + 2, y + 4.8);

        // Value cell
        const valX = margin + fieldColW;
        doc.rect(valX, y, valueColW, rowH, "D");

        if (isProcessCol && processSubRows.length > 0) {
          let subY = y;
          processSubRows.forEach((sub, sIdx) => {
            if (sIdx > 0) {
              doc.line(valX, subY, valX + valueColW, subY);
            }
            doc.setFont("helvetica", "bold");
            doc.text(sub.labelLines, valX + 1.5, subY + 4);
            doc.setFont("helvetica", "normal");
            doc.text(sub.valLines, valX + subLabelW + 1.5, subY + 4);
            subY += sub.subH;
          });
          doc.line(valX + subLabelW, y, valX + subLabelW, y + rowH);
        } else {
          doc.setFont("helvetica", "normal");
          doc.text(wrappedVal, valX + 2, y + 4.8);
        }

        y += rowH;
      });
    });

    const fileName = `SOB_Report_${String(data?.sobNo || data?._id || "report").replace(/[^a-zA-Z0-9_-]/g, "_")}.pdf`;
    doc.save(fileName);
  };

  return (
    <Modal isOpen={isOpen} onClose={onClose} size="3xl" isCentered>
      <ModalOverlay />
      <ModalContent>
        <ModalHeader fontSize="md">
          Sales Order Booking Report {data?.sobNo ? `- ${data.sobNo}` : ""}
        </ModalHeader>
        <ModalCloseButton />
        <ModalBody overflowY="auto" maxH="65vh">
          {loading ? (
            <Center py={10}>
              <Spinner size="md" color="blue.500" mr={3} />
              <Text fontSize="sm">Loading SOB details...</Text>
            </Center>
          ) : (
            <Box border="1px solid" borderColor="gray.200" borderRadius="md" w="100%">
              <Table size="sm" variant="simple">
                <Tbody>
                  {visibleRows.map((rowCells, rIdx) =>
                    visibleColumns.map((col, cIdx) => {
                      const cell = rowCells[cIdx];
                      const isProcessCol = col?.isProcess;
                      return (
                        <Tr key={`${rIdx}-${col.header}`}>
                          <Td
                            bg="#EDF2F7"
                            fontSize="xs"
                            fontWeight="700"
                            borderColor="gray.500"
                            borderRight="1px solid"
                            borderRightColor="gray.500"
                            w="170px"
                            verticalAlign="top"
                            whiteSpace="nowrap"
                          >
                            {col.header}
                          </Td>
                          <Td
                            fontSize="xs"
                            borderColor="gray.500"
                            verticalAlign="top"
                            whiteSpace={isProcessCol ? undefined : "pre-line"}
                            p={isProcessCol ? 0 : undefined}
                          >
                            {isProcessCol && typeof cell === "string" && cell.includes(":") ? (
                              <Table size="xs" variant="unstyled" w="100%">
                                <Tbody>
                                  {cell.split("\n").map((line, lIdx, arr) => {
                                    const colonIdx = line.indexOf(":");
                                    const isLast = lIdx === arr.length - 1;
                                    const label = colonIdx !== -1 ? line.slice(0, colonIdx).trim() : "";
                                    const val = colonIdx !== -1 ? line.slice(colonIdx + 1).trim() : line;
                                    return (
                                      <Tr
                                        key={lIdx}
                                        borderBottom={!isLast ? "1px solid" : undefined}
                                        borderColor="gray.500"
                                      >
                                        <Td
                                          fontSize="xs"
                                          fontWeight="600"
                                          color="gray.700"
                                          py={1}
                                          px={2}
                                          w="120px"
                                          borderRight="1px solid"
                                          borderColor="gray.500"
                                          verticalAlign="top"
                                        >
                                          {label}
                                        </Td>
                                        <Td fontSize="xs" py={1} px={2} verticalAlign="top">
                                          {val}
                                        </Td>
                                      </Tr>
                                    );
                                  })}
                                </Tbody>
                              </Table>
                            ) : (
                              cell
                            )}
                          </Td>
                        </Tr>
                      );
                    })
                  )}
                </Tbody>
              </Table>
            </Box>
          )}
        </ModalBody>
        <ModalFooter gap={2}>
          <Button
            size="sm"
            colorScheme="blue"
            leftIcon={<BiDownload />}
            onClick={handleDownloadPdf}
            isDisabled={loading}
          >
            Download PDF
          </Button>
          <Button size="sm" variant="outline" onClick={onClose}>
            Close
          </Button>
        </ModalFooter>
      </ModalContent>
    </Modal>
  );
}
