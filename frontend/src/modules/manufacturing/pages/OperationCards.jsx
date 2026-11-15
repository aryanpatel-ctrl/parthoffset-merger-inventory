import { useNavigate } from "react-router-dom";
import { Helmet } from "react-helmet";
import { Box, Button, Flex, HStack, Icon, Input, InputGroup, InputLeftElement, Skeleton, Table, Tbody, Td, Text, Th, Thead, Tr } from "@chakra-ui/react";
import { BiSearchAlt } from "react-icons/bi";
import { useListReport } from "../../../shared/list";
import { formatNumber, timeAgo } from "../../../shared/doc/format.js";
import { ErpCard, ErpPageHead, ErpSidebar, IndicatorPill } from "../../../shared/erp";

const PATH = "/operation-cards";
const TABS = [
  { key: "open", label: "Open", query: "status=open", count: (c) => c?.open },
  { key: "work_in_progress", label: "Work in progress", query: "status=work_in_progress", count: (c) => c?.work_in_progress },
  { key: "on_hold", label: "On hold", query: "status=on_hold", count: (c) => c?.on_hold },
  { key: "completed", label: "Completed", query: "status=completed", count: (c) => c?.completed },
  { key: "all", label: "All", query: "", count: (c) => c?.all },
];
const tabOf = (asked) => (TABS.some((t) => t.key === asked) ? asked : "all");
const LIMIT = 25;
const LINE = "border.default";
/** A booking's time, short: 16 Nov, 08:00 */
const when = (at) => new Date(at).toLocaleString("en-IN", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hour12: false });

/**
 * Operation Cards (backend/docs/manufacturing-erp-flow.md F4; ERPNext: the Job Card list view): every step of the jobs in
 * production. On the left the status and each workstation with its open cards; on the right the list card. A row opens
 * the card's page
 */
export default function OperationCards() {
  const navigate = useNavigate();
  const report = useListReport({ name: "operation-cards", path: PATH, countsPath: `${PATH}/counts`, tabs: TABS, tabOf, filters: ["machineId"], limit: LIMIT, initial: "all" });
  const { paging } = report;
  const total = paging?.total ?? report.list.length;
  const from = total ? (report.page - 1) * LIMIT + 1 : 0;
  const to = Math.min(total, report.page * LIMIT);
  const head = ["Operation Card", "Status", "Operation", "Workstation", "Booked", "For quantity", "Good", "Waste", ""];

  return (
    <Box bg="bg.subtle" minH="100%" data-testid="operation-cards-list">
      <Helmet><title>Operation Cards | Parthoffset</title></Helmet>
      <ErpPageHead title="Operation Cards" subtitle="Each step of every job in production: what it may take, what it gave, what it wasted" more={[{ label: "Reload", onClick: report.refetch }]} />
      <Flex gap={6} px={{ base: 3, md: 5 }} py={4} direction={{ base: "column", lg: "row" }} align="start">
        <ErpSidebar testId="opc-list-sidebar" groups={[
          { label: "Status", items: TABS.map((t) => ({ key: t.key, label: t.label, count: t.count(report.counts) ?? 0, active: report.tab === t.key, onClick: () => report.setTab(t.key), testId: `opc-status-${t.key}` })) },
          { label: "Workstation", items: [
            { key: "any", label: "Every workstation", active: !report.filterValues.machineId, onClick: () => report.setFilter("machineId", "") },
            ...(report.response?.machines ?? []).map((m) => ({ key: m._id, label: m.name, count: m.n, active: report.filterValues.machineId === m._id, onClick: () => report.setFilter("machineId", m._id) })),
          ] },
          { label: "Related", items: [{ label: "Production Jobs", to: "/admin/manufacturing/jobs" }] },
        ]} />
        <ErpCard flex="1" minW={0} w="100%">
          <Flex px={4} py={3} gap={3} align="center" borderBottom="1px solid" borderColor={LINE} wrap="wrap">
            <InputGroup size="sm" w={{ base: "100%", md: "20rem" }}>
              <InputLeftElement pointerEvents="none" color="fg.subtle"><Icon as={BiSearchAlt} /></InputLeftElement>
              <Input placeholder="Card, job or operation" aria-label="Search operation cards" value={report.typed} onChange={(e) => report.setTyped(e.target.value)} />
            </InputGroup>
            <Text ml="auto" fontSize="sm" color="fg.subtle">{total ? `${from}–${to} of ${formatNumber(total)}` : ""}</Text>
          </Flex>
          <Box overflowX="auto">
            <Table size="sm">
              <Thead bg="bg.subtle">
                <Tr>{head.map((h, i) => <Th key={h || i} isNumeric={["For quantity", "Good", "Waste"].includes(h)} color="fg.subtle" fontWeight="medium" textTransform="none" letterSpacing="normal" fontSize="xs" borderColor={LINE}>{h}</Th>)}</Tr>
              </Thead>
              <Tbody>
                {report.isLoading && [0, 1, 2].map((n) => <Tr key={n}><Td colSpan={head.length} borderColor={LINE}><Skeleton h="18px" /></Td></Tr>)}
                {!report.isLoading && report.list.length === 0 && (
                  <Tr><Td colSpan={head.length} textAlign="center" py={10} color="fg.subtle" fontSize="sm" borderColor={LINE}>
                    {report.asked ? `No Operation Card matches "${report.asked}"` : "No Operation Card here. A job submitted to production makes one for each of its steps."}
                  </Td></Tr>
                )}
                {report.list.map((r) => (
                  <Tr key={r._id} data-testid={`opc-row-${r.number}`} onClick={() => navigate(`/admin/manufacturing/operation-cards/${r._id}`)} cursor="pointer" _hover={{ bg: "bg.subtle" }}>
                    <Td borderColor={LINE} py={2.5}>
                      <Text fontSize="sm" fontWeight="semibold" color="fg.heading">{r.number}</Text>
                      <Text fontSize="xs" color="fg.subtle">{`${r.jobNumber} · step ${r.seq}`}</Text>
                    </Td>
                    <Td borderColor={LINE}><IndicatorPill type="operationCard" doc={r} /></Td>
                    <Td borderColor={LINE} fontSize="sm">{r.label}</Td>
                    <Td borderColor={LINE} fontSize="sm">{r.machineName || <Text as="span" color="fg.subtle">—</Text>}</Td>
                    <Td borderColor={LINE} fontSize="xs" color="fg.muted" whiteSpace="nowrap">{r.plannedStart ? `${when(r.plannedStart)} – ${when(r.plannedEnd)}` : <Text as="span" color="fg.subtle">Not booked</Text>}</Td>
                    <Td borderColor={LINE} fontSize="sm" isNumeric>{`${formatNumber(r.plannedIn)} ${r.unitIn}`}</Td>
                    <Td borderColor={LINE} fontSize="sm" isNumeric>{r.good ? formatNumber(r.good) : ""}</Td>
                    <Td borderColor={LINE} fontSize="sm" isNumeric>{r.waste ? formatNumber(r.waste) : ""}</Td>
                    <Td borderColor={LINE} fontSize="xs" color="fg.subtle" whiteSpace="nowrap" textAlign="right">{r.createdAt ? timeAgo(r.createdAt, { mini: true }) : ""}</Td>
                  </Tr>
                ))}
              </Tbody>
            </Table>
          </Box>
          {paging && paging.totalPages > 1 && (
            <HStack px={4} py={3} borderTop="1px solid" borderColor={LINE} justify="space-between" fontSize="sm">
              <Text color="fg.subtle">{`Page ${paging.page} of ${paging.totalPages}`}</Text>
              <HStack>
                <Button size="xs" variant="secondary" isDisabled={report.page <= 1} onClick={() => report.setPage(report.page - 1)}>Previous</Button>
                <Button size="xs" variant="secondary" isDisabled={report.page >= paging.totalPages} onClick={() => report.setPage(report.page + 1)}>Next</Button>
              </HStack>
            </HStack>
          )}
        </ErpCard>
      </Flex>
    </Box>
  );
}
