/**
 * The one list look of the flow (owner 2026-11-09, as the current app's lists: Customer PO to Job Card Scheduling). On
 * top: the search with its icon, the filters (All Categories, All Paper Types…), the tabs as one joined toggle with their
 * counts, the list's own buttons on the right. Then the table: the header sorts by a column (the server sorts, so the order
 * covers every page), a row opens its document, its status in coloured words, and a ⋯ button for what can be done to it.
 * Under it the pages. It takes its state from useListReport, and draws only: a list is its columns and its words.
 *
 *   columns   [{ key, header, sort?, isNumeric?, w?, render(row) }]: sort is the server's column name
 *   rowMenu   (row) => [{ label, onClick, hidden?, danger? }]: the ⋯ button, left out when it has nothing
 *   rowActions (row) => a button or two beside it (a PO's Accept)
 *   below     (row) => what opens under a row (a PO's products), or nothing
 *   empty     what an empty list says; a function of the search when the list words a search of its own
 *
 * Drawn as the Job Sheet Preparation / ArtWork lists (owner 2026-11-18: one look for every list): the same small search
 * box, filters and tabs in one toolbar row, the same table styles (the theme's table / th / td), the same Rows per page
 * bar (Pagination) under it
 */
import { Fragment, memo } from "react";
import {
  Box, Button, Flex, HStack, Icon, IconButton, Input, InputGroup, InputLeftElement, Menu, MenuButton, MenuItem, MenuList, Portal, Select, Skeleton, Table, Tbody, Td, Text, Th, Thead, Tr,
} from "@chakra-ui/react";
import { BiSearchAlt } from "react-icons/bi";
import { FaSort, FaSortDown, FaSortUp } from "react-icons/fa";
import { FiMoreVertical } from "react-icons/fi";
import { formatNumber } from "../doc/format.js";
import { getIndicator } from "../doc/statusRegistry.js";
import Pagination from "../../Admin/components/Pagination";
import { useTheme } from "../../Admin/context/ThemeContext";

const LINE = "#4C585B";
/** The registry's colours as text: the same tokens as the document pages' status pills */
const TONES = { orange: "indicator.orange.fg", yellow: "indicator.yellow.fg", green: "indicator.green.fg", blue: "indicator.blue.fg", teal: "indicator.cyan.fg", cyan: "indicator.cyan.fg", red: "indicator.red.fg", purple: "indicator.purple.fg", gray: "fg.subtle" };

/**
 * A status in coloured words, as the current app's lists show it. Give the document type and the row (its words and
 * colour from the status registry, the one place they live), or a label and tone for words of the list's own
 */
/** The solid badge colours of the Job Sheet / ArtWork lists, by the registry's tone */
const SOLID = { orange: "#FFA800", yellow: "#D69E2E", green: "#1BC5BD", blue: "#0073e9", teal: "#1BC5BD", cyan: "#1BC5BD", red: "#E53E3E", purple: "#9857FF", gray: "#6c757d" };
export const ListStatus = ({ type, doc, label, tone = "gray", ...rest }) => {
  const ind = type ? getIndicator(type, doc) : null;
  const word = ind?.label ?? label;
  const colour = ind?.color ?? tone;
  // A solid badge, as every other list shows a status (owner 2026-11-18: one look)
  return <Text as="span" display="inline-block" fontSize="xs" fontWeight="600" color="white" bg={SOLID[colour] || colour} px={2} py={0.5} borderRadius="md" whiteSpace="nowrap" {...rest}>{word}</Text>;
};

const Toggle = memo(function Toggle({ tabs, active, counts, onChange, label }) {
  return (
    <HStack spacing={0} bg="gray.50" p="2px" borderRadius="md" border="1px solid" borderColor={LINE} role="tablist" aria-label={label} overflowX="auto" maxW="100%" flexShrink={0}>
      {tabs.map((t) => {
        const on = t.key === active;
        const n = counts ? t.count?.(counts) : undefined;
        return (
          <Button
            key={t.key} role="tab" aria-selected={on} data-testid={t.testId} size="xs" h="22px" px={2.5} fontSize="11px" variant="ghost" borderRadius="sm" flexShrink={0} fontWeight="700"
            bg={on ? "white" : "transparent"} color={on ? TONES[t.tone] || TONES.orange : "gray.600"} boxShadow={on ? "xs" : "none"} _hover={{ bg: on ? "white" : "gray.100" }}
            onClick={() => onChange(t.key)}
          >
            {t.label}
            {n !== undefined && n !== null && <Text as="span" ml={1.5} fontSize="2xs" color={on ? "inherit" : t.alert && n > 0 ? TONES[t.alert] : "fg.subtle"} opacity={0.85}>{typeof n === "number" ? formatNumber(n) : n}</Text>}
          </Button>
        );
      })}
    </HStack>
  );
});

const SortIcon = ({ dir }) => <Icon as={dir === "asc" ? FaSortUp : dir === "desc" ? FaSortDown : FaSort} boxSize="11px" ml={1} color={dir ? "fg.heading" : "gray.300"} />;

const RowMenu = ({ items, name }) => (
  <Menu isLazy placement="bottom-end">
    <MenuButton as={IconButton} aria-label="More" title={`More for ${name}`} icon={<FiMoreVertical />} size="sm" variant="outline" borderColor="border.strong" color="blue.700" onClick={(e) => e.stopPropagation()} />
    <Portal>
      <MenuList fontSize="sm" minW="10rem" onClick={(e) => e.stopPropagation()}>
        {items.map((m) => <MenuItem key={m.label} color={m.danger ? "indicator.red.fg" : undefined} onClick={m.onClick} isDisabled={m.isDisabled}>{m.label}</MenuItem>)}
      </MenuList>
    </Portal>
  </Menu>
);

export default function ListReport({
  report, testId, tabs, tabsLabel = "By status", filters = [], search = {}, actions, above, columns, rowKey = (r) => r._id, rowTestId, onRowClick, rowMenu, rowActions, below, empty = "Nothing here",
}) {
  const dirOf = (key) => (report.sort === key ? "asc" : report.sort === `-${key}` ? "desc" : null);
  // Ascending, then descending, then the list's own order
  const sortBy = (key) => report.setSort(report.sort === key ? `-${key}` : report.sort === `-${key}` ? "" : key);
  const withMenu = !!rowMenu || !!rowActions;
  const span = columns.length + (withMenu ? 1 : 0);
  const { paging } = report;
  const { getStyles } = useTheme();
  const th = getStyles(["table", "th"]);
  const td = getStyles(["table", "td"]);

  return (
    <Box px={0} py={1} data-testid={testId} w="100%">
      {above}
      <Flex gap={2} mb={2} align="center" wrap="wrap">
        <InputGroup size="xs" w={{ base: "100%", md: "164px" }}>
          <InputLeftElement pointerEvents="none" height="100%"><Icon as={BiSearchAlt} color={LINE} fontSize="16px" /></InputLeftElement>
          <Input
            placeholder="Search" title={search.placeholder} aria-label={search.label || "Search"} value={report.typed} onChange={(e) => report.setTyped(e.target.value)}
            pl="2rem" bg="white" border="1px solid" borderColor={LINE} borderRadius="md" _hover={{ borderColor: LINE }}
          />
        </InputGroup>
        {filters.map((f) => (
          <Select
            key={f.key} size="xs" fontSize="xs" w={{ base: "calc(50% - 6px)", lg: "150px" }} aria-label={f.label || f.placeholder} placeholder={f.placeholder} value={f.value || ""} onChange={(e) => f.onChange(e.target.value)}
            bg="white" border="1px solid" borderColor={LINE} borderRadius="md" isDisabled={f.isDisabled}
          >
            {f.options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
          </Select>
        ))}
        {tabs && <Toggle tabs={tabs} active={report.tab} counts={report.counts} onChange={report.setTab} label={tabsLabel} />}
        {actions && <HStack spacing={2} ml="auto">{actions}</HStack>}
      </Flex>

      <Box overflowX="auto" opacity={report.isFetching && !report.isLoading ? 0.75 : 1} transition="opacity 0.15s">
        <Table {...getStyles("table")} fontSize="11px" minW="100%">
          <Thead>
            <Tr>
              {columns.map((c) => {
                const dir = c.sort ? dirOf(c.sort) : null;
                return (
                  <Th
                    {...th} key={c.key} isNumeric={c.isNumeric} w={c.w} fontSize="12px" fontWeight="600" textTransform="capitalize" letterSpacing="normal" whiteSpace="nowrap"
                    aria-sort={dir === "asc" ? "ascending" : dir === "desc" ? "descending" : c.sort ? "none" : undefined}
                    cursor={c.sort ? "pointer" : undefined} userSelect="none" onClick={c.sort ? () => sortBy(c.sort) : undefined}
                  >
                    {c.header}{c.sort && <SortIcon dir={dir} />}
                  </Th>
                );
              })}
              {withMenu && <Th {...th} w="56px" bg="white" fontSize="12px" fontWeight="600" textTransform="capitalize" letterSpacing="normal">Actions</Th>}
            </Tr>
          </Thead>
          <Tbody>
            {report.isLoading && [0, 1, 2, 3].map((i) => <Tr key={i}><Td colSpan={span}><Skeleton h="14px" /></Td></Tr>)}
            {!report.isLoading && report.list.map((r) => {
              const menu = rowMenu ? rowMenu(r).filter((m) => m && !m.hidden) : [];
              const open = onRowClick ? () => onRowClick(r) : undefined;
              const under = below?.(r);
              return (
                <Fragment key={rowKey(r)}>
                <Tr
                  data-testid={rowTestId?.(r)} cursor={open ? "pointer" : undefined} _hover={open ? { bg: "bg.subtle" } : undefined} onClick={open} tabIndex={open ? 0 : undefined}
                  onKeyDown={open ? (e) => { if (e.key === "Enter" && e.target === e.currentTarget) open(); } : undefined}
                >
                  {columns.map((c) => <Td {...td} key={c.key} isNumeric={c.isNumeric} fontSize="12px">{c.render(r)}</Td>)}
                  {withMenu && (
                    <Td py={1.5} onClick={(e) => e.stopPropagation()}>
                      <HStack spacing={1} justify="flex-end">{rowActions?.(r)}{menu.length > 0 && <RowMenu items={menu} name={r.number || ""} />}</HStack>
                    </Td>
                  )}
                </Tr>
                {under && <Tr><Td colSpan={span} bg="bg.subtle" px={{ base: 2, md: 10 }}>{under}</Td></Tr>}
                </Fragment>
              );
            })}
            {!report.isLoading && !report.isError && !report.list.length && (
              <Tr><Td colSpan={span}><Text py={5} textAlign="center" color="fg.subtle">{typeof empty === "function" ? empty(report.asked) : report.asked ? `Nothing matches "${report.asked}"` : empty}</Text></Td></Tr>
            )}
            {report.isError && (
              <Tr><Td colSpan={span}>
                <HStack py={4} justify="center" spacing={3}>
                  <Text color="indicator.red.fg">Could not read the list.</Text>
                  <Button size="xs" variant="secondary" onClick={report.refetch}>Try again</Button>
                </HStack>
              </Td></Tr>
            )}
          </Tbody>
        </Table>
      </Box>

      {/* The Rows per page bar of every list */}
      {paging && (
        <Box mt={2}>
          <Pagination page={report.page} setPage={report.setPage} lastPage={Math.max(paging.totalPages || 1, 1)} totalDocs={paging.total || 0} limit={report.limit} setLimit={report.setLimit} />
        </Box>
      )}
    </Box>
  );
}
