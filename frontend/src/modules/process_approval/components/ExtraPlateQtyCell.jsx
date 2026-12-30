import { useState } from "react";
import {
  Box,
  Text,
  Modal,
  ModalBody,
  ModalCloseButton,
  ModalContent,
  ModalHeader,
  ModalOverlay,
  VStack,
  HStack,
  Divider,
  useDisclosure,
} from "@chakra-ui/react";
import { useMultipleDropdowns } from "../../../hooks/useDropdownData";

// ---- Helper: ek entry ka color totals nikalta hai ----
const safeNumber = (val) => {
  const n = Number(String(val ?? "").trim());
  return Number.isFinite(n) && n >= 1 ? n : 1;
};

const sumFromSide = (side, details) => {
  const colors = side?.colors || {};
  return {
    c: colors.c ? safeNumber(details?.c) : 0,
    m: colors.m ? safeNumber(details?.m) : 0,
    y: colors.y ? safeNumber(details?.y) : 0,
    k: colors.k ? safeNumber(details?.k) : 0,
    pantone: colors.pantone
      ? (Array.isArray(side?.pantoneInkCodes) ? side.pantoneInkCodes.length : 0)
      : 0,
  };
};

const mergeTotals = (a, b) => ({
  c: (a.c || 0) + (b.c || 0),
  m: (a.m || 0) + (b.m || 0),
  y: (a.y || 0) + (b.y || 0),
  k: (a.k || 0) + (b.k || 0),
  pantone: (a.pantone || 0) + (b.pantone || 0),
});

// ---- Ek entry ke front+back totals ----
const getEntryTotals = (entry) => {
  const front = sumFromSide(entry?.extraFrontSide, entry?.extraPlateDetails?.front || {});
  const back = sumFromSide(entry?.extraBackSide, entry?.extraPlateDetails?.back || {});
  return mergeTotals(front, back);
};

// ---- Saari entries ka grand total (jo "Extra Plate Qty" column me dikhta hai) ----
const computeExtraPlateBreakdown = (row) => {
  const entries = Array.isArray(row?.extraPlateEntries) ? row.extraPlateEntries : [];

  if (entries.length > 0) {
    return entries.reduce(
      (totals, entry) => mergeTotals(totals, getEntryTotals(entry)),
      { c: 0, m: 0, y: 0, k: 0, pantone: 0 }
    );
  }

  // Legacy fallback: purane records jinme entries array nahi hai
  const legacyFront = sumFromSide(row?.extraFrontSide, row?.extraPlateDetails?.front || {});
  const legacyBack = sumFromSide(row?.extraBackSide, row?.extraPlateDetails?.back || {});
  return mergeTotals(legacyFront, legacyBack);
};

// ---- Pantone ink names (side se, id ya object dono handle) ----
const getPantoneNames = (side, inkAndChemicals = []) =>
  (Array.isArray(side?.pantoneInkCodes) ? side.pantoneInkCodes : [])
    .map((ink) => {
      if (typeof ink === "object" && ink !== null) {
        return ink?.materialName || ink?.PANTONENAME || ink?.name;
      }
      const found = inkAndChemicals.find(i => String(i._id) === String(ink) || String(i.id) === String(ink));
      return found ? (found.materialName || found.PANTONENAME || found.name) : ink;
    })
    .filter(Boolean);

const toDisplayDate = (dateStr) => {
  if (!dateStr) return "";
  const clean = String(dateStr).slice(0, 10);
  const [year, month, day] = clean.split("-");
  if (!year || !month || !day) return clean;
  return `${day}/${month}/${year}`;
};

// An ink kept only by its id (an older record)
const hasUnnamedInk = (row) => [row, ...(Array.isArray(row?.extraPlateEntries) ? row.extraPlateEntries : [])]
  .some((e) => [e?.extraFrontSide, e?.extraBackSide].some((side) => (Array.isArray(side?.pantoneInkCodes) ? side.pantoneInkCodes : []).some((ink) => typeof ink !== "object")));

// ---- Component ----
export default function ExtraPlateQtyCell({ row }) {
  const { isOpen, onOpen, onClose } = useDisclosure();
  const [extraQtyRow, setExtraQtyRow] = useState(null);

  const { data: dropdowns } = useMultipleDropdowns({
    inkAndChemicals: { endpoint: "/ink-and-chemical", params: { status: "all", limit: 50000 } },
    // The whole ink list only when the breakdown is open on an ink it has no name for
  }, { enabled: isOpen && hasUnnamedInk(extraQtyRow) });
  const { inkAndChemicals = [] } = dropdowns;

  const qty = Number(row.noOfExtraPlates || 0);
  const entries = Array.isArray(extraQtyRow?.extraPlateEntries) ? extraQtyRow.extraPlateEntries : [];

  return (
    <>
      <Text
        fontSize="11px"
        cursor={qty > 0 ? "pointer" : "default"}
        color={qty > 0 ? "blue.600" : "gray.700"}
        textDecoration={qty > 0 ? "underline" : "none"}
        onClick={() => {
          if (qty <= 0) return;
          setExtraQtyRow(row);
          onOpen();
        }}
      >
        {qty}
      </Text>

      <Modal isOpen={isOpen} onClose={onClose} size="md" isCentered>
        <ModalOverlay />
        <ModalContent>
          <ModalHeader>Extra Plate Qty Breakdown</ModalHeader>
          <ModalCloseButton />
          <ModalBody pb={4} maxH="70vh" overflowY="auto">
            {!extraQtyRow ? (
              <Text fontSize="sm">No data</Text>
            ) : entries.length > 0 ? (
              // ---- Naya flow: entry-wise breakdown ----
              <VStack align="stretch" spacing={4}>
                {entries.map((entry, idx) => {
                  const totals = getEntryTotals(entry);
                  const frontPantone = getPantoneNames(entry?.extraFrontSide, inkAndChemicals);
                  const backPantone = getPantoneNames(entry?.extraBackSide, inkAndChemicals);

                  const items = [
                    { key: "c", label: "C", value: totals.c || 0 },
                    { key: "m", label: "M", value: totals.m || 0 },
                    { key: "y", label: "Y", value: totals.y || 0 },
                    { key: "k", label: "K", value: totals.k || 0 },
                    {
                      key: "pantone",
                      label: "Pantone",
                      value: totals.pantone || 0,
                      detail: [...frontPantone, ...backPantone].join(", "),
                    },
                  ].filter((x) => x.value > 0);

                  return (
                    <Box key={idx}>
                      <HStack justify="space-between">
                        <Text fontSize="sm" fontWeight="600">
                          Entry {idx + 1}
                        </Text>
                        <Text fontSize="xs" color="gray.500">
                          {entry?.entryDesignerName || "-"} {entry?.entryDate ? `· ${toDisplayDate(entry?.entryDate)}` : ""}
                        </Text>
                      </HStack>

                      {items.length === 0 ? (
                        <Text fontSize="sm" color="gray.500" mt={1}>
                          No colors
                        </Text>
                      ) : (
                        <VStack align="stretch" spacing={1} mt={1}>
                          {items.map((x) => (
                            <Text key={x.key} fontSize="sm">
                              {x.label}: {x.value}
                              {x.detail ? ` (${x.detail})` : ""}
                            </Text>
                          ))}
                        </VStack>
                      )}

                      {idx < entries.length - 1 && <Divider mt={3} />}
                    </Box>
                  );
                })}
              </VStack>
            ) : (
              // ---- Legacy flow: single entry directly on row ----
              (() => {
                const totals = computeExtraPlateBreakdown(extraQtyRow);
                const pantoneNames = [
                  ...getPantoneNames(extraQtyRow?.extraFrontSide, inkAndChemicals),
                  ...getPantoneNames(extraQtyRow?.extraBackSide, inkAndChemicals),
                ];
                const items = [
                  { key: "c", label: "C", value: totals.c || 0 },
                  { key: "m", label: "M", value: totals.m || 0 },
                  { key: "y", label: "Y", value: totals.y || 0 },
                  { key: "k", label: "K", value: totals.k || 0 },
                  {
                    key: "pantone",
                    label: "Pantone",
                    value: totals.pantone || 0,
                    detail: pantoneNames.join(", "),
                  },
                ].filter((x) => x.value > 0);

                if (items.length === 0) return <Text fontSize="sm">No extra plate colors</Text>;

                return (
                  <VStack align="stretch" spacing={2}>
                    {items.map((x) => (
                      <Text key={x.key} fontSize="sm">
                        {x.label}: {x.value}
                        {x.detail ? ` (${x.detail})` : ""}
                      </Text>
                    ))}
                  </VStack>
                );
              })()
            )}
          </ModalBody>
        </ModalContent>
      </Modal>
    </>
  );
}
