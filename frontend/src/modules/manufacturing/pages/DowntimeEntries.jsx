import { useNavigate } from "react-router-dom";
import { Helmet } from "react-helmet";
import { Box, Button, Flex, HStack, Icon, Input, InputGroup, InputLeftElement, Skeleton, Table, Tbody, Td, Text, Th, Thead, Tr } from "@chakra-ui/react";
import { BiSearchAlt } from "react-icons/bi";
import { useListReport } from "../../../shared/list";
import { usePermission } from "../../../hooks/usePermission";
import { formatNumber } from "../../../shared/doc/format.js";
import { ErpCard, ErpPageHead, ErpSidebar, IndicatorPill } from "../../../shared/erp";

const PATH = "/downtime-entries";
const TABS = [
  { key: "running", label: "Down now", query: "status=running", count: (c) => c?.running },
  { key: "ended", label: "Ended", query: "status=ended", count: (c) => c?.ended },
  { key: "cancelled", label: "Cancelled", query: "status=cancelled", count: (c) => c?.cancelled },
  { key: "all", label: "All", query: "", count: (c) => c?.all },
];
const hm = (m) => (m >= 60 ? `${Math.floor(m / 60)} h ${m % 60} min` : `${m} min`);
const when = (local) => (local ? local.replace("T", " ") : "");
const tabOf = (asked) => (TABS.some((t) => t.key === asked) ? asked : "all");
const LIMIT = 25;
const LINE = "border.default";

/**
 * Downtime Entries (backend/docs/manufacturing-erp-flow.md F9; ERPNext: the Downtime Entry list view): each time a
 * machine stopped and why. On the left the status and each workstation with what is down now; on the right the list
 * card. A row opens the entry; New Downtime Entry enters one
 */
export default function DowntimeEntries() {
  const navigate = useNavigate();
  const { hasPermission } = usePermission();
  const report = useListReport({ name: "downtime-entries", path: PATH, countsPath: `${PATH}/counts`, tabs: TABS, tabOf, filters: ["machineId"], limit: LIMIT, initial: "all" });
  const { paging } = report;
  const total = paging?.total ?? report.list.length;
  const from = total ? (report.page - 1) * LIMIT + 1 : 0;
  const to = Math.min(total, report.page * LIMIT);
  const head = ["Downtime Entry", "Status", "Workstation", "Stop reason", "From", "To", "Downtime", "Operator"];

  return (
    <Box bg="bg.subtle" minH="100%" data-testid="downtime-list">
      <Helmet><title>Downtime Entries | Parthoffset</title></Helmet>
      <ErpPageHead title="Downtime Entries" subtitle="Each time a machine stopped, and why"
        primary={hasPermission("jobcardgenerate_update") ? { label: "New Downtime Entry", onClick: () => navigate("/admin/manufacturing/downtime/new") } : undefined}
        more={[{ label: "Downtime Analysis", onClick: () => navigate("/admin/manufacturing/downtime-analysis") }, { label: "Reload", onClick: report.refetch }]} />
      <Flex gap={6} px={{ base: 3, md: 5 }} py={4} direction={{ base: "column", lg: "row" }} align="start">
        <ErpSidebar testId="dte-list-sidebar" groups={[
          { label: "Status", items: TABS.map((t) => ({ key: t.key, label: t.label, count: t.count(report.counts) ?? 0, active: report.tab === t.key, onClick: () => report.setTab(t.key), testId: `dte-status-${t.key}` })) },
          { label: "Workstation", items: [
            { key: "any", label: "Every workstation", active: !report.filterValues.machineId, onClick: () => report.setFilter("machineId", "") },
            ...(report.response?.machines ?? []).map((m) => ({ key: m._id, label: m.name, count: m.n, active: report.filterValues.machineId === m._id, onClick: () => report.setFilter("machineId", m._id) })),
          ] },
          { label: "Related", items: [{ label: "Downtime Analysis", to: "/admin/manufacturing/downtime-analysis" }, { label: "Operation Cards", to: "/admin/manufacturing/operation-cards" }] },
        ]} />
        <ErpCard flex="1" minW={0} w="100%">
          <Flex px={4} py={3} gap={3} align="center" borderBottom="1px solid" borderColor={LINE} wrap="wrap">
            <InputGroup size="sm" w={{ base: "100%", md: "20rem" }}>
              <InputLeftElement pointerEvents="none" color="fg.subtle"><Icon as={BiSearchAlt} /></InputLeftElement>
              <Input placeholder="Entry, workstation, reason or remarks" aria-label="Search downtime entries" value={report.typed} onChange={(e) => report.setTyped(e.target.value)} />
            </InputGroup>
            <Text ml="auto" fontSize="sm" color="fg.subtle">{total ? `${from}–${to} of ${formatNumber(total)}` : ""}</Text>
          </Flex>
          <Box overflowX="auto">
            <Table size="sm">
              <Thead bg="bg.subtle">
                <Tr>{head.map((h, i) => <Th key={h || i} isNumeric={h === "Downtime"} color="fg.subtle" fontWeight="medium" textTransform="none" letterSpacing="normal" fontSize="xs" borderColor={LINE}>{h}</Th>)}</Tr>
              </Thead>
              <Tbody>
                {report.isLoading && [0, 1, 2].map((n) => <Tr key={n}><Td colSpan={head.length} borderColor={LINE}><Skeleton h="18px" /></Td></Tr>)}
                {!report.isLoading && report.list.length === 0 && (
                  <Tr><Td colSpan={head.length} textAlign="center" py={10} color="fg.subtle" fontSize="sm" borderColor={LINE}>
                    {report.asked ? `No Downtime Entry matches "${report.asked}"` : "No downtime here. When a machine stops, enter it: when, and why."}
                  </Td></Tr>
                )}
                {report.list.map((r) => (
                  <Tr key={r._id} data-testid={`dte-row-${r.number}`} onClick={() => navigate(`/admin/manufacturing/downtime/${r._id}`)} cursor="pointer" _hover={{ bg: "bg.subtle" }}>
                    <Td borderColor={LINE} py={2.5}>
                      <Text fontSize="sm" fontWeight="semibold" color="fg.heading">{r.number}</Text>
                      {r.opcNumber && <Text fontSize="xs" color="fg.subtle">{r.opcNumber}</Text>}
                    </Td>
                    <Td borderColor={LINE}><IndicatorPill type="downtime" doc={r} /></Td>
                    <Td borderColor={LINE} fontSize="sm">{r.machineName}</Td>
                    <Td borderColor={LINE} fontSize="sm">{r.reason}</Td>
                    <Td borderColor={LINE} fontSize="sm" whiteSpace="nowrap">{when(r.from)}</Td>
                    <Td borderColor={LINE} fontSize="sm" whiteSpace="nowrap">{r.to ? when(r.to) : <Text as="span" color="indicator.orange.fg">still down</Text>}</Td>
                    <Td borderColor={LINE} fontSize="sm" isNumeric whiteSpace="nowrap">{hm(r.minutes)}</Td>
                    <Td borderColor={LINE} fontSize="sm">{r.operatorName || <Text as="span" color="fg.subtle">—</Text>}</Td>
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
