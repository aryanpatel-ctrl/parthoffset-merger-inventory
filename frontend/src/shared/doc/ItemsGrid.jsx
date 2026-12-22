import { Fragment, useEffect, useState } from "react";
import { Box, Button, Checkbox, HStack, IconButton, Skeleton, Table, Tbody, Td, Text, Th, Thead, Tr } from "@chakra-ui/react";
import { useErpLook } from "./docLook";
import { ERP } from "../erp/erpTokens";
import { FiChevronDown, FiChevronRight, FiEdit2 } from "react-icons/fi";

/**
 * Child table of a document (UI standard §3.6): one grid for read and edit.
 *
 * Read: plain cells (13px muted), numbers right-aligned, a chevron opens a row detail under the row.
 * Edit: a checkbox column, inputs in the cells, footer "Add row" and, with a selection, "Delete row(s)".
 * Empty: one "No rows" line. Errors: one line under the grid ("Row 2: Qty is required.").
 * No coloured rows and no status words in cells (P3): the numbers say it.
 *
 * @param {"read"|"edit"} mode
 * @param {Array<{key, label, width?, align?: "right", required?, render(row, i), edit?(row, i), loading?: boolean, hidden?}>} columns
 * @param {Array} rows
 * @param {Function} rowKey - (row, i) => key
 * @param {Function} onAdd - edit mode: add a row (omit to hide "Add row")
 * @param {Function} onDelete - edit mode: (indices) => void (omit to hide selection)
 * @param {Function} renderExpand - (row, i) => node | null: the row detail (read and edit)
 * @param {Function} renderBelow - (row, i) => node | null: a second row always shown under the row (e.g. what
 *   happened to a QC line afterwards); the row itself stays as it is
 * @param {string} errorLine - the one validation line under the grid
 * @param {string} emptyText
 */
export default function ItemsGrid({
  mode = "read",
  columns = [],
  rows = [],
  rowKey = (row, i) => row?._id || i,
  onAdd,
  onDelete,
  renderExpand,
  renderBelow,
  errorLine,
  emptyText = "No rows",
  addLabel = "Add row",
  // The table's name for a screen reader (and the tests): "Sent to"
  label,
}) {
  const erp = useErpLook();
  const isEdit = mode === "edit";
  const cols = columns.filter((c) => c && !c.hidden);
  const [checked, setChecked] = useState(() => new Set());
  const [open, setOpen] = useState(() => new Set());
  const selectable = isEdit && !!onDelete;

  // Selection / open rows refer to positions: reset when the rows change length
  useEffect(() => {
    setChecked(new Set());
  }, [rows.length]);

  const toggle = (setter, i) => setter((prev) => {
    const next = new Set(prev);
    if (next.has(i)) next.delete(i); else next.add(i);
    return next;
  });

  const allChecked = selectable && rows.length > 0 && checked.size === rows.length;
  const colCount = cols.length + 1 + (selectable ? 1 : 0) + (renderExpand ? 1 : 0);

  const deleteSelected = () => {
    const indices = [...checked].sort((a, b) => a - b);
    setChecked(new Set());
    setOpen(new Set());
    onDelete(indices);
  };

  return (
    <Box>
      <Box border="1px solid" borderColor={erp ? ERP.border : "border.default"} borderRadius={erp ? ERP.radiusMd : "lg"} overflow="hidden" bg={erp ? ERP.subtle : "bg.subtle"}>
        <Box overflowX="auto">
          <Table
            aria-label={label}
            size="sm"
            variant="simple"
            sx={{
              "td, th": { borderColor: "border.default" },
              // A line between the columns, as in the ERPNext grid
              "th:not(:last-of-type), td:not(:last-of-type)": { borderRight: "1px solid", borderRightColor: "border.default" },
              th: { textTransform: "none", letterSpacing: "normal", fontSize: "xs", fontWeight: "normal", color: "fg.muted", bg: "bg.tableHeader", py: 2 },
              // ERPNext's grid: the header on the grid's #f8f8f8 (13px, #7c7c7c, 32px), white 44px rows, 13px text
              ...(erp ? {
                "td, th": { borderColor: ERP.border },
                "th:not(:last-of-type), td:not(:last-of-type)": { borderRight: "1px solid", borderRightColor: ERP.border },
                th: { fontFamily: "inherit", textTransform: "none", letterSpacing: "normal", fontSize: "12px", fontWeight: 600, color: ERP.label, bg: ERP.tableHead, h: "32px", py: "6px", px: "8px" },
                "tbody tr": { bg: "white" },
                "tbody td": { fontSize: "13px", color: ERP.text, letterSpacing: "normal", py: isEdit ? 0 : "11px", px: "8px", bg: "white" },
                "tbody tr:last-of-type td": { borderBottom: "none" },
              } : {}),
              // Edit: the cell itself is the field (flat, no box inside the box); focus shows the brand line
              ...(isEdit ? {
                "tbody td": { p: 0 },
                "tbody td > *:not(button):not(.chakra-checkbox)": { w: "100%" },
                "tbody .chakra-input, tbody .chakra-select, tbody .chakra-textarea, tbody .chakra-menu__menu-button, tbody .chakra-numberinput__field": {
                  bg: "transparent", borderRadius: 0, borderColor: "transparent", h: "34px", boxShadow: "none",
                  _hover: { bg: "bg.subtle" },
                  _focusVisible: { bg: "white", boxShadow: "inset 0 0 0 1px #275B9B", borderColor: "transparent" },
                },
              } : {}),
            }}
          >
            <Thead>
              <Tr>
                {selectable && (
                  <Th w="32px" px={2}>
                    <Checkbox
                      size="sm"
                      colorScheme="brand"
                      isChecked={allChecked}
                      isIndeterminate={checked.size > 0 && !allChecked}
                      onChange={() => setChecked(allChecked ? new Set() : new Set(rows.map((_, i) => i)))}
                      aria-label="Select all rows"
                    />
                  </Th>
                )}
                <Th w="40px" position="sticky" left={0} bg="bg.tableHeader" zIndex={1}>No.</Th>
                {cols.map((c) => (
                  <Th key={c.key} w={c.width} minW={c.minW} textAlign={c.align === "right" ? "right" : "left"} whiteSpace="nowrap">
                    {c.label}
                    {isEdit && c.required && <Box as="span" color="#eb9091" ml={1}>*</Box>}
                  </Th>
                ))}
                {renderExpand && <Th w="32px" />}
              </Tr>
            </Thead>
            <Tbody bg="bg.page">
              {rows.length === 0 ? (
                <Tr>
                  <Td colSpan={colCount} textAlign="center" py={6} color="fg.subtle">{emptyText}</Td>
                </Tr>
              ) : rows.map((row, i) => {
                const detail = renderExpand ? renderExpand(row, i) : null;
                const below = renderBelow ? renderBelow(row, i) : null;
                const isOpen = open.has(i);
                return (
                  <Fragment key={rowKey(row, i)}>
                    <Tr _hover={isEdit ? undefined : { bg: "bg.subtle" }}>
                      {selectable && (
                        <Td px={2} py={isEdit ? 0 : undefined} verticalAlign="middle">
                          <Checkbox size="sm" colorScheme="brand" isChecked={checked.has(i)} onChange={() => toggle(setChecked, i)} aria-label={`Select row ${i + 1}`} />
                        </Td>
                      )}
                      <Td position="sticky" left={0} bg="bg.page" color="fg.subtle" px={3} py={isEdit ? 0 : "6px"} verticalAlign={isEdit ? "middle" : "top"}>{i + 1}</Td>
                      {cols.map((c) => (
                        <Td
                          key={c.key}
                          textAlign={c.align === "right" ? "right" : "left"}
                          verticalAlign={isEdit ? "middle" : "top"}
                          py={isEdit ? 1 : "6px"}
                          whiteSpace={c.align === "right" ? "nowrap" : undefined}
                          sx={{ fontVariantNumeric: c.align === "right" ? "tabular-nums" : undefined }}
                        >
                          {c.loading ? <Skeleton h="12px" w="48px" ml={c.align === "right" ? "auto" : 0} /> : (isEdit && c.edit ? c.edit(row, i) : c.render(row, i))}
                        </Td>
                      ))}
                      {renderExpand && (
                        <Td px={1} verticalAlign={isEdit ? "middle" : "top"}>
                          {detail && (
                            <IconButton
                              aria-label={isOpen ? "Hide row details" : "Show row details"}
                              // Edit: a pencil opens the row's other fields (ERPNext "edit row"); read: a chevron
                              icon={isEdit ? <FiEdit2 /> : isOpen ? <FiChevronDown /> : <FiChevronRight />}
                              color={isEdit && isOpen ? "brand.500" : undefined}
                              size="xs"
                              variant="ghost"
                              onClick={() => toggle(setOpen, i)}
                            />
                          )}
                        </Td>
                      )}
                    </Tr>
                    {below && (
                      <Tr bg="bg.subtle" data-testid={`row-below-${i}`}>
                        <Td colSpan={colCount} px={4} py={2} fontSize="sm">{below}</Td>
                      </Tr>
                    )}
                    {detail && isOpen && (
                      <Tr bg="bg.subtle">
                        <Td colSpan={colCount} px={4} py={3}>{detail}</Td>
                      </Tr>
                    )}
                  </Fragment>
                );
              })}
            </Tbody>
          </Table>
        </Box>
        {isEdit && (onAdd || selectable) && (
          <HStack px={2} py={2} spacing={2} borderTop="1px solid" borderColor="border.default" bg="bg.page">
            {onAdd && <Button size="xs" variant="secondary" onClick={onAdd}>{addLabel}</Button>}
            {selectable && checked.size > 0 && (
              <Button size="xs" variant="danger" onClick={deleteSelected}>
                {checked.size === 1 ? "Delete row" : `Delete ${checked.size} rows`}
              </Button>
            )}
          </HStack>
        )}
      </Box>
      {errorLine && <Text mt={1} fontSize="xs" color="#cc2929">{errorLine}</Text>}
    </Box>
  );
}
