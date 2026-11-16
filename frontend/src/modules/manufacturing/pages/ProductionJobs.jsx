import { useNavigate } from "react-router-dom";
import { Helmet } from "react-helmet";
import { Box, Button, Flex, HStack, Icon, Input, InputGroup, InputLeftElement, Skeleton, Table, Tbody, Td, Text, Th, Thead, Tr } from "@chakra-ui/react";
import { BiSearchAlt } from "react-icons/bi";
import { useListReport } from "../../../shared/list";
import { formatNumber, timeAgo } from "../../../shared/doc/format.js";
import { ErpCard, ErpPageHead, ErpSidebar, IndicatorPill } from "../../../shared/erp";

const PATH = "/production-jobs";
const TABS = [
  { key: "open", label: "To submit", query: "status=open", count: (c) => c?.open },
  { key: "not_started", label: "Not started", query: "status=not_started", count: (c) => c?.not_started },
  { key: "in_process", label: "In process", query: "status=in_process", count: (c) => c?.in_process },
  { key: "stopped", label: "Stopped", query: "status=stopped", count: (c) => c?.stopped },
  { key: "completed", label: "Completed", query: "status=completed", count: (c) => c?.completed },
  { key: "closed", label: "Closed", query: "status=closed", count: (c) => c?.closed },
  { key: "all", label: "All", query: "", count: (c) => c?.all },
];
const tabOf = (asked) => (TABS.some((t) => t.key === asked) ? asked : "open");
const LIMIT = 20;
const LINE = "border.default";

/**
 * Production Jobs (backend/docs/manufacturing-erp-flow.md F2; ERPNext: the Work Order list view): on the left the
 * status group-by with its counts and the related lists; on the right the list card: its search and count, the rows
 * (the job and its customer, its status pill, product, pieces, press, its Operation Cards, how long ago it was made),
 * paging under it. A row opens the job's page
 */
export default function ProductionJobs() {
  const navigate = useNavigate();
  const report = useListReport({ name: "production-jobs", path: PATH, countsPath: `${PATH}/counts`, tabs: TABS, tabOf, limit: LIMIT, initial: "open" });
  const { paging } = report;
  const total = paging?.total ?? report.list.length;
  const from = total ? (report.page - 1) * LIMIT + 1 : 0;
  const to = Math.min(total, report.page * LIMIT);
  const head = ["Job", "Status", "Product", "Pieces", "Produced", "Press", "Operation Cards", ""];

  return (
    <Box bg="bg.subtle" minH="100%" data-testid="production-jobs">
      <Helmet><title>Production Jobs | Parthoffset</title></Helmet>
      <ErpPageHead title="Production Jobs" subtitle="Every Job Card from submit to close: what is running, stopped, done" more={[{ label: "Reload", onClick: report.refetch }]} />
      <Flex gap={6} px={{ base: 3, md: 5 }} py={4} direction={{ base: "column", lg: "row" }} align="start">
        <ErpSidebar testId="jobs-sidebar" groups={[
          { label: "Status", items: TABS.map((t) => ({ key: t.key, label: t.label, count: t.count(report.counts) ?? 0, active: report.tab === t.key, onClick: () => report.setTab(t.key), testId: `status-${t.key}` })) },
          { label: "Related", items: [
            { label: "Job Cards", to: "/admin/job-card-generate" },
            { label: "Material Requisitions", to: "/admin/inventory/material-requisition" },
            { label: "Material Issues", to: "/admin/inventory/material-issue" },
          ] },
        ]} />
        <ErpCard flex="1" minW={0} w="100%">
          <Flex px={4} py={3} gap={3} align="center" borderBottom="1px solid" borderColor={LINE} wrap="wrap">
            <InputGroup size="sm" w={{ base: "100%", md: "20rem" }}>
              <InputLeftElement pointerEvents="none" color="fg.subtle"><Icon as={BiSearchAlt} /></InputLeftElement>
              <Input placeholder="Job, customer, product or SOB" aria-label="Search production jobs" value={report.typed} onChange={(e) => report.setTyped(e.target.value)} />
            </InputGroup>
            <Text ml="auto" fontSize="sm" color="fg.subtle" data-testid="jobs-count">{total ? `${from}–${to} of ${formatNumber(total)}` : ""}</Text>
          </Flex>
          <Box overflowX="auto">
            <Table size="sm">
              <Thead bg="bg.subtle">
                <Tr>{head.map((h, i) => <Th key={h || i} isNumeric={["Pieces", "Produced", "Operation Cards"].includes(h)} color="fg.subtle" fontWeight="medium" textTransform="none" letterSpacing="normal" fontSize="xs" borderColor={LINE}>{h}</Th>)}</Tr>
              </Thead>
              <Tbody>
                {report.isLoading && [0, 1, 2].map((n) => <Tr key={n}><Td colSpan={head.length} borderColor={LINE}><Skeleton h="18px" /></Td></Tr>)}
                {!report.isLoading && report.list.length === 0 && (
                  <Tr><Td colSpan={head.length} textAlign="center" py={10} color="fg.subtle" fontSize="sm" borderColor={LINE}>
                    {report.asked ? `No production job matches "${report.asked}"` : "No job here. A Job Card with its MR made waits under To submit."}
                  </Td></Tr>
                )}
                {report.list.map((r) => (
                  <Tr key={r._id} data-testid={`job-${r.number}`} onClick={() => navigate(`/admin/manufacturing/jobs/${r._id}`)} cursor="pointer" _hover={{ bg: "bg.subtle" }}>
                    <Td borderColor={LINE} py={2.5}>
                      <Text fontSize="sm" fontWeight="semibold" color="fg.heading">{r.number}</Text>
                      <Text fontSize="xs" color="fg.subtle" noOfLines={1}>{r.customers.join(", ")}</Text>
                    </Td>
                    <Td borderColor={LINE}><IndicatorPill type="job" doc={r} /></Td>
                    <Td borderColor={LINE} fontSize="sm" maxW="18rem"><Text noOfLines={1}>{r.products.join(", ")}</Text></Td>
                    <Td borderColor={LINE} fontSize="sm" isNumeric>{formatNumber(r.pieces)}</Td>
                    {/* ERPNext's list: produced against the quantity */}
                    <Td borderColor={LINE} fontSize="sm" isNumeric data-testid={`job-produced-${r.number}`}>
                      {r.produced ? <><Text as="span">{formatNumber(r.produced)}</Text><Text as="span" fontSize="xs" color="fg.subtle">{` · ${Math.min(100, Math.round((r.produced / Math.max(1, r.pieces)) * 100))}%`}</Text></> : <Text as="span" color="fg.subtle">—</Text>}
                    </Td>
                    <Td borderColor={LINE} fontSize="sm">{r.press || <Text as="span" color="fg.subtle">—</Text>}</Td>
                    <Td borderColor={LINE} fontSize="sm" isNumeric>{r.steps ? formatNumber(r.steps) : ""}</Td>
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
