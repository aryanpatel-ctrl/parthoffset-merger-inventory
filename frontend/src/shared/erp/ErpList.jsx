import { useState } from "react";
import { Box, Button, Flex, HStack, Icon, Input, InputGroup, InputLeftElement, Select, Skeleton, Table, Tbody, Td, Text, Th, Thead, Tr } from "@chakra-ui/react";
import { BiSearchAlt } from "react-icons/bi";
import { FiArrowDown, FiArrowUp, FiDownload } from "react-icons/fi";
import { getErrorMessage } from "../../api/query/queryClient";
import useCustomToast from "../../hooks/useCustomToast";
import { formatNumber } from "../doc/format.js";
import LoadProblem from "../doc/LoadProblem";
import { saveFile } from "../doc/saveFile";
import { PAGE_SIZES } from "../list/useListReport";
import { ErpCard, ErpStatusFilter } from "./ErpParts";

const LINE = "border.default";

/**
 * The one list (backend/docs/erp-ui-analytics-plan.md section 4a; Frappe's list view) on a list's state
 * (shared/list useListReport):
 *   the search, the status buttons with their counts beside it, the filters (From / To and the list's own), the count
 *   and Download (the list as Excel: GET <path>/export with the same tab, search, filters and sort);
 *   the rows: a column with `sort` sorts by it on the server (click again: the other way); a row opens its page;
 *   under it the page and its size (20 / 50 / 100).
 *
 *   <ErpList report={report} tabs={TABS} columns={[{ key: "number", label: "Job", sort: "number", render: (r) => … }]}
 *            rowKey={(r) => r._id} onRow={(r) => navigate(…)} dates search="Job, customer or product" exportName="ProductionJobs.xlsx" />
 *
 * @param {Array} filters - the list's own filters [{ key, label, options: [[value, label]] }] (their keys in useListReport's filters)
 * @param {boolean} dates - From / To on the date the list filters (fromDate / toDate in useListReport's filters)
 */
export default function ErpList({
  report, tabs = [], columns, rowKey = (r) => r._id, onRow, rowTestId, search = "Search", searchLabel, filters = [], dates = false,
  exportName, empty, testId = "erp-list", statusTestId, countTestId, tabPrefix = "status-",
}) {
  const { showError } = useCustomToast();
  const [saving, setSaving] = useState(false);
  const total = report.paging?.total ?? report.list.length;
  const from = total ? (report.page - 1) * report.limit + 1 : 0;
  const to = Math.min(total, report.page * report.limit);
  const sorted = report.sort.replace(/^-/, "");
  const down = report.sort.startsWith("-");
  const sortBy = (key) => report.setSort(sorted === key ? (down ? key : `-${key}`) : `-${key}`);
  const download = async () => {
    setSaving(true);
    try {
      await saveFile(`${report.path}/export${report.exportQuery ? `?${report.exportQuery}` : ""}`, exportName || "List.xlsx");
    } catch (err) {
      showError("Not downloaded", getErrorMessage(err, "Could not make the file"));
    } finally {
      setSaving(false);
    }
  };
  const field = { size: "sm", h: "2rem", bg: "bg.subtle", border: "1px solid", borderColor: LINE };

  return (
    <ErpCard flex="1" minW={0} w="100%" data-testid={testId}>
      <Flex px={4} py={3} gap={3} align="center" borderBottom="1px solid" borderColor={LINE} wrap="wrap">
        <InputGroup size="sm" w={{ base: "100%", md: "18rem" }}>
          <InputLeftElement pointerEvents="none" color="fg.subtle"><Icon as={BiSearchAlt} /></InputLeftElement>
          <Input placeholder={search} aria-label={searchLabel || search} value={report.typed} onChange={(e) => report.setTyped(e.target.value)} />
        </InputGroup>
        {tabs.length > 0 && (
          <ErpStatusFilter testId={statusTestId} items={tabs.map((t) => ({ key: t.key, label: t.label, count: t.count?.(report.counts) ?? 0, active: report.tab === t.key, onClick: () => report.setTab(t.key), testId: `${tabPrefix}${t.key}` }))} />
        )}
        <HStack ml="auto" spacing={3}>
          <Text fontSize="sm" color="fg.subtle" data-testid={countTestId}>{total ? `${from}–${to} of ${formatNumber(total)}` : ""}</Text>
          {exportName && <Button size="sm" h="2rem" variant="secondary" leftIcon={<FiDownload />} onClick={download} isLoading={saving} data-testid={`${testId}-download`}>Download</Button>}
        </HStack>
      </Flex>
      {(dates || filters.length > 0) && (
        <Flex px={4} py={2.5} gap={3} align="center" borderBottom="1px solid" borderColor={LINE} wrap="wrap" bg="bg.subtle" data-testid={`${testId}-filters`}>
          {dates && (
            <>
              <HStack spacing={1.5}><Text fontSize="xs" color="fg.subtle">From</Text><Input type="date" {...field} w="9.5rem" bg="bg.surface" aria-label="From date" value={report.filterValues.fromDate || ""} onChange={(e) => report.setFilter("fromDate", e.target.value)} /></HStack>
              <HStack spacing={1.5}><Text fontSize="xs" color="fg.subtle">To</Text><Input type="date" {...field} w="9.5rem" bg="bg.surface" aria-label="To date" value={report.filterValues.toDate || ""} onChange={(e) => report.setFilter("toDate", e.target.value)} /></HStack>
            </>
          )}
          {filters.map((f) => (
            <Select key={f.key} {...field} bg="bg.surface" w="auto" minW="10rem" placeholder={f.placeholder ?? `Any ${f.label.toLowerCase()}`} aria-label={f.label} value={report.filterValues[f.key] || ""} onChange={(e) => report.setFilter(f.key, e.target.value)}>
              {(f.options ?? []).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </Select>
          ))}
          {(dates && (report.filterValues.fromDate || report.filterValues.toDate)) || filters.some((f) => report.filterValues[f.key]) ? (
            <Button size="xs" variant="ghost" onClick={() => report.setFilter("fromDate", "", { toDate: "", ...Object.fromEntries(filters.map((f) => [f.key, ""])) })}>Clear filters</Button>
          ) : null}
        </Flex>
      )}
      <Box overflowX="auto">
        <Table size="sm">
          <Thead bg="bg.subtle">
            <Tr>
              {columns.map((c) => (
                <Th key={c.key} isNumeric={c.numeric} color="fg.subtle" fontWeight="medium" textTransform="none" letterSpacing="normal" fontSize="xs" borderColor={LINE}
                  aria-sort={c.sort && sorted === c.sort ? (down ? "descending" : "ascending") : undefined}>
                  {c.sort ? (
                    <Box as="button" type="button" display="inline-flex" alignItems="center" gap={1} onClick={() => sortBy(c.sort)} _hover={{ color: "fg.heading" }} data-testid={`sort-${c.sort}`}>
                      {c.label}
                      {sorted === c.sort && <Icon as={down ? FiArrowDown : FiArrowUp} boxSize="11px" />}
                    </Box>
                  ) : c.label}
                </Th>
              ))}
            </Tr>
          </Thead>
          <Tbody>
            {report.isLoading && [0, 1, 2].map((n) => <Tr key={n}><Td colSpan={columns.length} borderColor={LINE}><Skeleton h="18px" /></Td></Tr>)}
            {!report.isLoading && report.isError && <Tr><Td colSpan={columns.length} borderColor={LINE}><LoadProblem what="the list" onRetry={report.refetch} py={4} /></Td></Tr>}
            {!report.isLoading && !report.isError && report.list.length === 0 && (
              <Tr><Td colSpan={columns.length} textAlign="center" py={10} color="fg.subtle" fontSize="sm" borderColor={LINE}>{empty ? empty(report.asked) : "Nothing here."}</Td></Tr>
            )}
            {report.list.map((r) => (
              <Tr key={rowKey(r)} data-testid={rowTestId?.(r)} onClick={onRow ? () => onRow(r) : undefined} cursor={onRow ? "pointer" : undefined} _hover={onRow ? { bg: "bg.subtle" } : undefined}>
                {columns.map((c) => <Td key={c.key} isNumeric={c.numeric} borderColor={LINE} fontSize="sm" py={2.5} {...(c.cell ?? {})}>{c.render ? c.render(r) : r[c.key]}</Td>)}
              </Tr>
            ))}
          </Tbody>
        </Table>
      </Box>
      <HStack px={4} py={3} borderTop="1px solid" borderColor={LINE} justify="space-between" fontSize="sm" wrap="wrap" gap={2}>
        <HStack spacing={2}>
          <Text color="fg.subtle" fontSize="xs">Rows</Text>
          <Select size="xs" w="4.5rem" value={report.limit} onChange={(e) => report.setLimit(Number(e.target.value))} aria-label="Rows a page">
            {PAGE_SIZES.map((n) => <option key={n} value={n}>{n}</option>)}
          </Select>
        </HStack>
        {report.paging && report.paging.totalPages > 1 && (
          <HStack>
            <Text color="fg.subtle">{`Page ${report.paging.page} of ${report.paging.totalPages}`}</Text>
            <Button size="xs" variant="secondary" isDisabled={report.page <= 1} onClick={() => report.setPage(report.page - 1)}>Previous</Button>
            <Button size="xs" variant="secondary" isDisabled={report.page >= report.paging.totalPages} onClick={() => report.setPage(report.page + 1)}>Next</Button>
          </HStack>
        )}
      </HStack>
    </ErpCard>
  );
}
