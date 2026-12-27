/**
 * The ERPNext (Frappe desk) look, for the screens rebuilt on its flow (backend/docs/manufacturing-erp-flow.md; owner
 * 2026-11-13: "follow the global ERP's screens"). The parts of a Frappe list and form, in our theme's tokens:
 *
 *   IndicatorPill    a status as Frappe's indicator pill: a dot and the word, coloured by the status registry
 *   ErpPageHead      the page head: title, its pill, a line under it; on the right ⋯, the dropdowns (Status ▾, Create ▾), the primary button
 *   ErpSidebar       the side panel: a list's group-by on the left, a document's connections on the right (side), then meta lines
 *   ErpCard          a white card with a 1px border, as Frappe's layout blocks
 *   ErpHeadline      the form dashboard's headline: one coloured sentence on what stands and what to do
 *   ErpConnections   the form dashboard's Connections: groups of linked documents, each with its count
 *   ErpSection       a form section: its title, then its fields or table; collapsible
 *   ErpFields        read-only fields in columns: the label small and grey above, the value in Frappe's grey control box
 *   ErpGrid          a child table as Frappe's grid: bordered, a grey head, a No. column
 *   ErpTimeline      the activity timeline: a dot per entry on a line, who did what and when
 */
import { useState } from "react";
import { Link as RouterLink } from "react-router-dom";
import {
  Box, Button, Collapse, Flex, Grid, HStack, IconButton, Link, Menu, MenuButton, MenuItem, MenuList, Table, Tbody, Td, Text, Th, Thead, Tooltip, Tr,
} from "@chakra-ui/react";
import { FiChevronDown, FiChevronRight, FiMoreHorizontal } from "react-icons/fi";
import NoticeLine from "../doc/NoticeLine";
import { getIndicator } from "../doc/statusRegistry.js";

const LINE = "border.default";
// The SOB / Art Work / Job Sheet look (owner 2026-12-21): labels and section heads #4C585B, values near-black
const LABEL = "#4C585B";
const HEAD = "#1E1E1E";

export function IndicatorPill({ type, doc, label, color, testId }) {
  const ind = type ? getIndicator(type, doc) : null;
  const c = ind?.color ?? color ?? "gray";
  const word = ind?.label ?? label;
  if (!word) return null;
  return (
    <Box as="span" display="inline-flex" alignItems="center" gap="6px" h="22px" px="10px" borderRadius="full" bg={`indicator.${c}.bg`} color={`indicator.${c}.fg`}
      fontSize="12px" fontWeight="medium" whiteSpace="nowrap" data-testid={testId} data-indicator={c}>
      {word}
    </Box>
  );
}

const visible = (items) => (items || []).filter((i) => i && !i.hidden);

/** A dropdown of the head (Status ▾, Create ▾): left out when it has nothing */
function HeadMenu({ label, items, busy }) {
  const shown = visible(items);
  if (!shown.length) return null;
  return (
    <Menu placement="bottom-end">
      <MenuButton as={Button} size="sm" variant="secondary" rightIcon={<FiChevronDown />} isDisabled={busy}>{label}</MenuButton>
      <MenuList fontSize="sm" minW="12rem">
        {shown.map((i) => <MenuItem key={i.label} onClick={i.onClick} color={i.danger ? "indicator.red.fg" : undefined}>{i.label}</MenuItem>)}
      </MenuList>
    </Menu>
  );
}

/**
 * A header button. `isDisabled` with `hint` (owner 2026-12-04: Complete shows, disabled, until everything is accounted
 * for): the hint shows on hover, never as text on the page
 */
function HeadButton({ b, variant, busy }) {
  const button = <Button size="sm" variant={variant} onClick={b.onClick} isLoading={b.isLoading} isDisabled={!!b.isDisabled || (busy && !b.isLoading)} data-testid={b.testId}>{b.label}</Button>;
  return b.hint ? <Tooltip label={b.hint} hasArrow placement="bottom-end" shouldWrapChildren openDelay={150}>{button}</Tooltip> : button;
}

export function ErpPageHead({ title, indicator, subtitle, primary, secondary = [], aside, menus = [], more = [], busy = false, listPage = false }) {
  const extra = visible(more);
  // A list or report page (owner 2026-12-21: as SOB / Job Sheet): the top bar already names the page, so no second title;
  // the line saying what the page holds, small and grey, and the page's buttons on the right
  if (listPage) {
    return (
      <Flex px={{ base: 3, md: 5 }} pt={3} pb={1} align="center" gap={3} wrap="wrap">
        <Text as="h1" position="absolute" w="1px" h="1px" overflow="hidden" clipPath="inset(50%)">{title}</Text>
        {subtitle && <Text fontSize="12px" color={LABEL} flex="1" minW={0}>{subtitle}</Text>}
        {!subtitle && <Box flex="1" />}
        <HStack spacing={2} flexShrink={0}>
          {menus.map((m) => <HeadMenu key={m.label} label={m.label} items={m.items} busy={busy} />)}
          {aside}
          {visible(secondary).map((b) => <HeadButton key={b.label} b={b} variant="secondary" busy={busy} />)}
          {primary && <HeadButton b={primary} variant="primary" busy={busy} />}
        </HStack>
      </Flex>
    );
  }
  return (
    <Flex px={{ base: 3, md: 5 }} py={3} align={{ base: "start", md: "center" }} gap={3} direction={{ base: "column", md: "row" }} borderBottom="1px solid" borderColor={LINE} bg="bg.page"
      position="sticky" top={0} zIndex={3}>
      <Box minW={0} flex="1">
        <HStack spacing={3} minW={0}>
          <Text as="h1" fontSize="15px" fontWeight={600} color={HEAD} noOfLines={1}>{title}</Text>
          {indicator}
        </HStack>
        {subtitle && <Text fontSize="12px" color={LABEL} noOfLines={1} mt={0.5}>{subtitle}</Text>}
      </Box>
      <HStack spacing={2} flexShrink={0}>
        {extra.length > 0 && (
          <Menu placement="bottom-end">
            <MenuButton as={IconButton} size="sm" variant="secondary" icon={<FiMoreHorizontal />} aria-label="More" isDisabled={busy} />
            <MenuList fontSize="sm">{extra.map((i) => <MenuItem key={i.label} onClick={i.onClick}>{i.label}</MenuItem>)}</MenuList>
          </Menu>
        )}
        {menus.map((m) => <HeadMenu key={m.label} label={m.label} items={m.items} busy={busy} />)}
        {aside}
        {visible(secondary).map((b) => <HeadButton key={b.label} b={b} variant="secondary" busy={busy} />)}
        {primary && <HeadButton b={primary} variant="primary" busy={busy} />}
      </HStack>
    </Flex>
  );
}

/**
 * The side panel. `side`: left (a list's status filters, as ERPNext's list sidebar) or right (a document's connections,
 * related pages and history line: owner 2026-11-16, on the right; under the content on a phone). `groups`: [{ label, items,
 * count?, action?: { label, onClick | to }, empty? }]: an item { label, to | onClick, count?, active?, status?: { type, doc }
 * (its document's status as a dot), sub? (a small second line) }. A group with `empty` shows that line when it has no
 * item (a connection with nothing yet); one without is left out
 */
export function ErpSidebar({ groups = [], meta = [], testId, side = "left" }) {
  return (
    <Box w={{ base: "100%", lg: "240px" }} flexShrink={0} data-testid={testId} data-side={side} position={{ lg: "sticky" }} top={{ lg: "80px" }}
      order={side === "right" ? 2 : undefined}>
      {groups.filter((g) => g && (g.items?.length || g.empty)).map((g) => (
        <Box key={g.label} mb={5} data-testid={testId ? `${testId}-${g.label.toLowerCase().replace(/[^a-z]+/g, "-")}` : undefined}>
          <Flex align="center" justify="space-between" mb={1.5} px={2}>
            <Text fontSize="13px" fontWeight={600} color={LABEL}>
              {g.label}{g.count !== undefined && g.count !== null ? <Text as="span" ml={1.5} fontWeight="normal">{g.count}</Text> : null}
            </Text>
            {g.action && (g.action.to
              ? <Link as={RouterLink} to={g.action.to} fontSize="xs" color="fg.link" fontWeight="medium">{g.action.label}</Link>
              : <Text as="button" type="button" onClick={g.action.onClick} fontSize="xs" color="fg.link" fontWeight="medium">{g.action.label}</Text>)}
          </Flex>
          {!g.items?.length && <Text px={2} py={1} fontSize="sm" color="fg.subtle">{g.empty}</Text>}
          {(g.items ?? []).map((i) => {
            const ind = i.status ? getIndicator(i.status.type, i.status.doc) : null;
            const body = (
              <Flex align="center" gap={2} px={2} py={1.5} borderRadius="md" bg={i.active ? "bg.subtle" : undefined} _hover={{ bg: "bg.subtle" }}
                fontSize="sm" fontWeight={i.active ? "semibold" : "normal"} color="fg.heading" data-testid={i.testId}>
                {ind && <Box as="span" w="7px" h="7px" borderRadius="full" bg={`indicator.${ind.color}.fg`} flexShrink={0} title={ind.label} />}
                <Box minW={0} flex="1">
                  <Text noOfLines={1}>{i.label}</Text>
                  {(i.sub || ind) && <Text fontSize="xs" color="fg.subtle" noOfLines={1}>{[ind?.label, i.sub].filter(Boolean).join(" · ")}</Text>}
                </Box>
                {i.count !== undefined && i.count !== null && <Text as="span" fontSize="xs" color="fg.subtle" ml={2}>{i.count}</Text>}
              </Flex>
            );
            if (i.to) return <Link key={i.key ?? i.label} as={RouterLink} to={i.to} state={i.state} _hover={{ textDecoration: "none" }} display="block">{body}</Link>;
            if (i.onClick) return <Box key={i.key ?? i.label} as="button" type="button" w="100%" textAlign="left" onClick={i.onClick}>{body}</Box>;
            return <Box key={i.key ?? i.label}>{body}</Box>;
          })}
        </Box>
      ))}
      {meta.length > 0 && (
        <Box borderTop="1px solid" borderColor={LINE} pt={3} px={2}>
          {meta.map((m) => <Text key={m.key ?? m.text} fontSize="xs" color="fg.subtle" mb={1.5}>{m.text}</Text>)}
        </Box>
      )}
    </Box>
  );
}

/**
 * A list's status filter, in a row beside its search (owner 2026-11-16: not in the left panel): one button a status with
 * its count, the chosen one filled. `items`: [{ key, label, count?, active?, onClick, testId?, hidden? }]
 */
export function ErpStatusFilter({ items = [], label = "Status", testId }) {
  return (
    <Flex gap={1.5} wrap="wrap" role="group" aria-label={label} data-testid={testId}>
      {visible(items).map((i) => (
        <Button key={i.key ?? i.label} size="sm" h="2rem" variant={i.active ? "primary" : "secondary"} aria-pressed={!!i.active} onClick={i.onClick} data-testid={i.testId}>
          {i.label}
          {i.count !== undefined && i.count !== null && <Box as="span" ml={1.5} fontWeight="normal" opacity={0.85}>{i.count}</Box>}
        </Button>
      ))}
    </Flex>
  );
}

export function ErpCard({ children, testId, ...rest }) {
  return <Box bg="white" data-testid={testId} {...rest}>{children}</Box>;
}

const HEADLINES = ["blue", "green", "yellow", "orange", "red", "gray"];
/** The page's headline: the one notice line of every page (shared/doc NoticeLine), so both kits show it the same way */
export function ErpHeadline({ color = "blue", children, testId }) {
  return <NoticeLine color={HEADLINES.includes(color) ? color : "blue"} testId={testId}>{children}</NoticeLine>;
}

export function ErpConnections({ groups = [], testId = "connections" }) {
  const shown = groups.filter((g) => g && g.items?.length);
  if (!shown.length) return null;
  return (
    <Grid templateColumns={{ base: "1fr", md: `repeat(${Math.min(shown.length, 3)}, 1fr)` }} gap={6} data-testid={testId}>
      {shown.map((g) => (
        <Box key={g.label}>
          <Text fontSize="13px" fontWeight={600} color={LABEL} mb={2}>{g.label}</Text>
          {g.items.map((i) => (
            <Flex key={i.label} align="center" gap={2} mb={1.5} fontSize="sm">
              <Box as="span" minW="22px" h="20px" px={1.5} borderRadius="md" bg={i.count ? "bg.subtle" : "transparent"} border="1px solid" borderColor={LINE}
                fontSize="xs" textAlign="center" lineHeight="18px" color="fg.heading">{i.count ?? 0}</Box>
              {i.to ? <Link as={RouterLink} to={i.to} color="fg.heading" _hover={{ color: "blue.600" }}>{i.label}</Link> : <Text as="span" color="fg.heading">{i.label}</Text>}
            </Flex>
          ))}
        </Box>
      ))}
    </Grid>
  );
}

export function ErpSection({ title, children, collapsible = false, defaultOpen = true, right, hidden = false, testId }) {
  const [open, setOpen] = useState(defaultOpen);
  if (hidden) return null;
  return (
    <Box px={{ base: 3, md: 5 }} py={4} borderTop="1px solid" borderColor={LINE} _first={{ borderTop: "none" }} data-testid={testId}>
      {title && (
        <Flex align="center" justify="space-between" mb={open ? 3 : 0}>
          <HStack as={collapsible ? "button" : "div"} type={collapsible ? "button" : undefined} spacing={1} onClick={collapsible ? () => setOpen((o) => !o) : undefined}>
            {collapsible && <Box as={open ? FiChevronDown : FiChevronRight} color="fg.subtle" />}
            <Text fontSize="14px" fontWeight={600} color={LABEL}>{title}</Text>
          </HStack>
          {right}
        </Flex>
      )}
      <Collapse in={open} animateOpacity>{children}</Collapse>
    </Box>
  );
}

/**
 * columns: [[{ label, value, testId }]], each inner list one column; an empty value is hidden. Read across row by row
 * into one dense grid, as the SOB / Art Work / Job Sheet forms (owner 2026-12-21): 1 a row on phones, 2 from md, 3 from
 * lg, 4 from xl
 */
export function ErpFields({ columns }) {
  const cols = columns.map((c) => c.filter((f) => f && f.value !== undefined && f.value !== null && f.value !== ""));
  const longest = Math.max(0, ...cols.map((c) => c.length));
  const flat = [];
  for (let r = 0; r < longest; r += 1) cols.forEach((c) => { if (c[r]) flat.push(c[r]); });
  return (
    <Grid templateColumns={{ base: "1fr", md: "repeat(2, 1fr)", lg: "repeat(3, 1fr)", xl: "repeat(4, 1fr)" }} columnGap={4} rowGap={3}>
      {flat.map((f, i) => (
        <Box key={f.testId ?? `${i} ${f.label}`} data-testid={f.testId} minW={0}>
          <Text fontSize="11px" color={LABEL} mb="2px" noOfLines={1}>{f.label}</Text>
          <Box bg="bg.muted" borderRadius="md" px={2} py={1} minH="28px" fontSize="13px" color={HEAD} display="flex" alignItems="center">{f.value}</Box>
        </Box>
      ))}
    </Grid>
  );
}

/** columns: [{ key, label, isNumeric?, render(row) }]; rows numbered as Frappe's grid */
export function ErpGrid({ columns, rows, rowKey = (r, i) => r._id ?? r.id ?? i, rowTestId, empty = "No rows", testId, onRowClick }) {
  return (
    <Box border="1px solid" borderColor={LINE} borderRadius="md" overflowX="auto" data-testid={testId}>
      <Table size="sm">
        <Thead>
          <Tr>
            <Th w="44px" bg="bg.tableHeader" color={LABEL} fontWeight={600} textTransform="none" fontSize="xs" borderColor={LINE}>No.</Th>
            {columns.map((c) => <Th key={c.key} isNumeric={c.isNumeric} bg="bg.tableHeader" color={LABEL} fontWeight={600} textTransform="none" fontSize="xs" letterSpacing="normal" borderColor={LINE}>{c.label}</Th>)}
          </Tr>
        </Thead>
        <Tbody>
          {rows.length === 0 && <Tr><Td colSpan={columns.length + 1} textAlign="center" color="fg.subtle" fontSize="sm" py={6} borderColor={LINE}>{empty}</Td></Tr>}
          {rows.map((r, i) => (
            <Tr key={rowKey(r, i)} data-testid={rowTestId?.(r)} onClick={onRowClick ? () => onRowClick(r) : undefined} cursor={onRowClick ? "pointer" : undefined} _hover={onRowClick ? { bg: "bg.subtle" } : undefined}>
              <Td color="fg.subtle" fontSize="xs" borderColor={LINE}>{i + 1}</Td>
              {columns.map((c) => <Td key={c.key} isNumeric={c.isNumeric} fontSize="sm" borderColor={LINE}>{c.render ? c.render(r) : r[c.key]}</Td>)}
            </Tr>
          ))}
        </Tbody>
      </Table>
    </Box>
  );
}

/** items: [{ key, by, text, at (Date|string), detail? }], newest first */
export function ErpTimeline({ items = [], testId = "timeline", when }) {
  if (!items.length) return <Text fontSize="sm" color="fg.subtle">Nothing yet.</Text>;
  return (
    <Box position="relative" pl={5} data-testid={testId}>
      <Box position="absolute" left="5px" top={1} bottom={1} w="1px" bg={LINE} />
      {items.map((i) => (
        <Box key={i.key} position="relative" mb={4}>
          <Box position="absolute" left="-19px" top="6px" w="9px" h="9px" borderRadius="full" bg="white" border="2px solid" borderColor="border.strong" />
          <Text fontSize="sm" color="fg.heading"><Text as="span" fontWeight="semibold">{i.by || "System"}</Text>{` ${i.text}`}<Text as="span" color="fg.subtle">{i.at ? ` · ${when ? when(i.at) : String(i.at)}` : ""}</Text></Text>
          {i.detail && <Text fontSize="xs" color="fg.subtle" mt={0.5}>{i.detail}</Text>}
        </Box>
      ))}
    </Box>
  );
}
