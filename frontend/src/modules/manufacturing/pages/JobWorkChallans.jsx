import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { Helmet } from "react-helmet";
import { Box, Flex, Icon, Input, InputGroup, InputLeftElement, Skeleton, Text } from "@chakra-ui/react";
import { BiSearchAlt } from "react-icons/bi";
import apiClient from "../../../api/client";
import { formatDate, formatMoney, formatNumber } from "../../../shared/doc/format.js";
import { ErpCard, ErpGrid, ErpPageHead, ErpSidebar, IndicatorPill } from "../../../shared/erp";

const TABS = [["out", "At job workers"], ["received", "Received"], ["cancelled", "Cancelled"], ["", "All"]];

/**
 * Job Work Challans (backend/docs/manufacturing-erp-flow.md section 5): what went to job workers and is still there
 * (overdue first: section 143's year), received, cancelled. A row opens the challan; a challan is made from an outside
 * step's Operation Card
 */
export default function JobWorkChallans() {
  const navigate = useNavigate();
  const [tab, setTab] = useState("out");
  const [q, setQ] = useState("");
  const [data, setData] = useState(null);
  useEffect(() => {
    let live = true;
    const t = setTimeout(() => apiClient.get(`/job-work?${[tab && `status=${tab}`, q.trim() && `q=${encodeURIComponent(q.trim())}`].filter(Boolean).join("&")}`)
      .then((res) => live && setData(res.data)).catch(() => live && setData({ data: [], counts: {} })), 250);
    return () => { live = false; clearTimeout(t); };
  }, [tab, q]);
  return (
    <Box bg="bg.subtle" minH="100%" data-testid="job-work-list">
      <Helmet><title>Job Work Challans | Parthoffset</title></Helmet>
      <ErpPageHead title="Job Work Challans" subtitle="What went to job workers for an outside step, and what came back" />
      <Flex gap={6} px={{ base: 3, md: 5 }} py={4} direction={{ base: "column", lg: "row" }} align="start">
        <ErpSidebar testId="jwc-list-sidebar" groups={[
          { label: "Status", items: TABS.map(([k, l]) => ({ key: k || "all", label: l, active: tab === k, count: k === "out" ? data?.counts?.out : k ? data?.counts?.[k] : undefined, onClick: () => setTab(k), testId: `jwc-tab-${k || "all"}` })) },
          { label: "Related", items: [{ label: "ITC-04", to: "/admin/manufacturing/reports/itc04" }, { label: "Operation Cards", to: "/admin/manufacturing/operation-cards" }] },
        ]} meta={data?.counts?.overdue ? [{ key: "overdue", text: `${data.counts.overdue} overdue (due back within a year)` }] : []} />
        <ErpCard flex="1" minW={0} w="100%">
          <Flex px={4} py={3} borderBottom="1px solid" borderColor="border.default">
            <InputGroup size="sm" w={{ base: "100%", md: "20rem" }}>
              <InputLeftElement pointerEvents="none" color="fg.subtle"><Icon as={BiSearchAlt} /></InputLeftElement>
              <Input placeholder="Challan, job, job worker" aria-label="Search challans" value={q} onChange={(e) => setQ(e.target.value)} />
            </InputGroup>
          </Flex>
          {!data ? <Box p={4}><Skeleton h="60px" /></Box> : (
            <Box px={{ base: 3, md: 4 }} py={3}>
              <ErpGrid testId="jwc-rows" rows={data.data} rowKey={(c) => c._id ?? c.id} onRowClick={(c) => navigate(`/admin/manufacturing/job-work/${c._id ?? c.id}`)}
                empty="No challan here. An outside step's Operation Card sends its work: Create ▾ Job Work Challan." columns={[
                  { key: "number", label: "Challan", render: (c) => <><Text fontSize="sm" fontWeight="semibold">{c.number}</Text><Text fontSize="xs" color="fg.subtle">{`${c.jobNumber} · ${c.operation}`}</Text></> },
                  { key: "status", label: "Status", render: (c) => <IndicatorPill type="jobWork" doc={c} /> },
                  { key: "supplier", label: "Job worker", render: (c) => c.supplierName },
                  { key: "date", label: "Date", render: (c) => formatDate(c.challanDate) },
                  { key: "due", label: "Due back", render: (c) => <Text as="span" color={c.overdue ? "indicator.red.fg" : undefined}>{`${formatDate(c.dueBack)}${c.overdue ? " (overdue)" : ""}`}</Text> },
                  { key: "outstanding", label: "Still there", isNumeric: true, render: (c) => formatNumber(c.outstanding) },
                  { key: "value", label: "Value", isNumeric: true, render: (c) => formatMoney(c.value) },
                ]} />
            </Box>
          )}
        </ErpCard>
      </Flex>
    </Box>
  );
}
