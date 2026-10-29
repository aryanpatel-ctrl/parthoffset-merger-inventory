import { useMemo } from "react";
import { Box, HStack, Tab, TabList, TabPanel, TabPanels, Table, Tabs, Tbody, Td, Text, Th, Thead, Tr } from "@chakra-ui/react";
import { FiDroplet, FiFileText, FiFilm, FiPackage, FiTool } from "react-icons/fi";
import { formatNumber } from "../../../../shared/doc";
import { inchToCm } from "../../utils/materialRequisition";

const dash = "—";
const show = (v) => (v === undefined || v === null || v === "" ? dash : v);
const qty = (v) => formatNumber(v) || "0";
const inches = (v) => {
  if (v === undefined || v === null || v === "") return dash;
  const cm = inchToCm(v);
  return cm ? `${v} in (${cm} cm)` : String(v);
};

// The same tabs and columns as the Create MR form (MaterialRequisitionForm), read-only (no Action column)
const TABS = [
  {
    key: "paper", label: "Paper", Icon: FiFileText, heading: "Paper Items",
    columns: [
      { label: "Paper type", render: (l) => show(l.itemName || l.paperType) },
      { label: "Length (in)", render: (l) => inches(l.length) },
      { label: "Width (in)", render: (l) => inches(l.width) },
      { label: "GSM", render: (l) => show(l.gsm) },
      { label: "Qty", align: "right", render: (l) => qty(l.quantity) },
      { label: "Unit", render: (l) => show(l.unit) },
    ],
  },
  {
    key: "ink", label: "Ink & Chemicals", Icon: FiDroplet, heading: "Ink & Chemical Items",
    columns: [
      { label: "Colour", render: (l) => show(l.itemName) },
      { label: "Item code", render: (l) => show(l.itemCode) },
      { label: "Specification", render: (l) => show(l.specification) },
      { label: "Qty", align: "right", render: (l) => qty(l.quantity) },
      { label: "Unit", render: (l) => show(l.unit) },
      { label: "Remarks", render: (l) => show(l.remarks) },
    ],
  },
  {
    key: "films", label: "Films", Icon: FiFilm, heading: "Film Items",
    columns: [
      { label: "Item name", render: (l) => show(l.itemName) },
      { label: "Film type", render: (l) => show(l.filmType) },
      { label: "Width (mm)", render: (l) => show(l.width) },
      { label: "Qty", align: "right", render: (l) => qty(l.quantity) },
      { label: "Unit", render: (l) => show(l.unit) },
      { label: "Remarks", render: (l) => show(l.remarks) },
    ],
  },
  {
    key: "packing", label: "Packing Material", Icon: FiPackage, heading: "Packing Material Items",
    columns: [
      { label: "Item name", render: (l) => show(l.itemName) },
      { label: "Specification", render: (l) => show(l.specification || l.description) },
      { label: "Qty", align: "right", render: (l) => qty(l.quantity) },
      { label: "Unit", render: (l) => show(l.unit) },
      { label: "Remarks", render: (l) => show(l.remarks) },
    ],
  },
  {
    key: "other", label: "Other", Icon: FiTool, heading: "Other Items",
    columns: [
      { label: "Item name", render: (l) => show(l.itemName) },
      { label: "Specification", render: (l) => show(l.specification || l.description) },
      { label: "Qty", align: "right", render: (l) => qty(l.quantity) },
      { label: "Unit", render: (l) => show(l.unit) },
      { label: "Remarks", render: (l) => show(l.remarks) },
    ],
  },
];

// "chemical" lines belong to the Ink & Chemicals tab (one master), as on the Create MR form
const typeOf = (line) => {
  const t = String(line?.itemType || "").toLowerCase();
  if (t === "chemical") return "ink";
  return TABS.some((tab) => tab.key === t) ? t : "other";
};

/**
 * The MR's items in the Create MR form's format (user decision 2026-10-23): one tab per item type that the MR has,
 * with its count, and the same columns as the form; read-only. Used on the MR page's first step (Fill Form).
 * @param {Array} items - the MR's lines (as asked)
 */
export default function MrItemsTabs({ items = [] }) {
  const groups = useMemo(() => TABS
    .map((tab) => ({ ...tab, lines: (items || []).filter((l) => typeOf(l) === tab.key) }))
    .filter((tab) => tab.lines.length), [items]);
  if (!groups.length) return <Text fontSize="sm" color="fg.subtle">No items.</Text>;
  return (
    <Tabs variant="enclosed" size="sm" isLazy>
      <TabList>
        {groups.map(({ key, label, Icon: icon, lines }) => (
          <Tab key={key} fontSize="sm" aria-label={`${label} (${lines.length})`}>
            <HStack spacing={2}>
              <Box as={icon} />
              <Text as="span">{label}</Text>
              <Box as="span" px={2} borderRadius="full" bg="blue.50" color="blue.600" fontSize="xs">{lines.length}</Box>
            </HStack>
          </Tab>
        ))}
      </TabList>
      <TabPanels border="1px solid" borderColor="gray.200" borderTop="none" borderBottomRadius="md">
        {groups.map(({ key, heading, columns, lines }) => (
          <TabPanel key={key} px={4} py={3}>
            <Text fontWeight="medium" fontSize="xs" color="blue.500" mb={2}>{heading}</Text>
            <Box overflowX="auto">
              <Table size="sm" aria-label={heading}>
                <Thead bg="gray.50">
                  <Tr>
                    <Th fontSize="xs" py={2} whiteSpace="nowrap">#</Th>
                    {columns.map((c) => <Th key={c.label} fontSize="xs" py={2} whiteSpace="nowrap" isNumeric={c.align === "right"}>{c.label}</Th>)}
                  </Tr>
                </Thead>
                <Tbody>
                  {lines.map((line, i) => (
                    <Tr key={line._id || i}>
                      <Td fontSize="sm" py={2}>{i + 1}</Td>
                      {columns.map((c) => <Td key={c.label} fontSize="sm" py={2} isNumeric={c.align === "right"}>{c.render(line)}</Td>)}
                    </Tr>
                  ))}
                </Tbody>
              </Table>
            </Box>
          </TabPanel>
        ))}
      </TabPanels>
    </Tabs>
  );
}
