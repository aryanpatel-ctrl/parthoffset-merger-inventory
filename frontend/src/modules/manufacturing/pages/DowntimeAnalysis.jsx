import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { Helmet } from "react-helmet";
import { Box, Flex, FormControl, FormLabel, Grid, Input, Select, Skeleton, Text } from "@chakra-ui/react";
import apiClient from "../../../api/client";
import { formatNumber } from "../../../shared/doc/format.js";
import LoadProblem from "../../../shared/doc/LoadProblem";
import { ErpCard, ErpGrid, ErpPageHead, ErpSection, ErpSidebar } from "../../../shared/erp";

const field = { size: "sm", bg: "bg.subtle", border: "1px solid", borderColor: "border.default" };
const hm = (m) => (m >= 60 ? `${Math.floor(m / 60)} h ${m % 60} min` : `${m} min`);
// One colour per reason, in the order the reasons rank (the most minutes first)
const SHADES = ["red", "orange", "yellow", "blue", "purple", "cyan", "green", "gray"];

/** One figure: its label small, its value large */
function Figure({ label, value, testId }) {
  return (
    <Box data-testid={testId}>
      <Text fontSize="xs" color="fg.subtle">{label}</Text>
      <Text fontSize="xl" fontWeight="semibold" color="fg.heading">{value}</Text>
    </Box>
  );
}

/**
 * Downtime Analysis (backend/docs/manufacturing-erp-flow.md F9; ERPNext: the Downtime Analysis report): how long each
 * machine was down from one day to another and why, the machines most down first; each machine's bar split by reason,
 * then the reasons overall, then each entry (its operator, from, to, minutes, remarks); filtered by workstation
 */
/** A date and time, short: 16 Nov, 08:00 */
const shortAt = (at) => new Date(at).toLocaleString("en-IN", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hour12: false });

export default function DowntimeAnalysis() {
  const navigate = useNavigate();
  const [range, setRange] = useState({ from: "", to: "", machineId: "" });
  const [report, setReport] = useState(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let live = true;
    setFailed(false);
    const q = [range.from && `from=${range.from}`, range.to && `to=${range.to}`, range.machineId && `machineId=${range.machineId}`].filter(Boolean).join("&");
    apiClient.get(`/downtime-entries/analysis${q ? `?${q}` : ""}`).then((res) => {
      if (!live) return;
      setReport(res.data);
      setRange((r) => (r.from && r.to ? r : { ...r, from: res.data.from, to: res.data.to }));
    }).catch((e) => live && setFailed(e || true));
    return () => { live = false; };
  }, [range.from, range.to, range.machineId]);
  const top = Math.max(1, ...(report?.machines ?? []).map((m) => m.minutes));
  const shade = (reasonId) => SHADES[Math.max(0, (report?.reasons ?? []).findIndex((r) => (r._id ?? r.reasonId) === reasonId)) % SHADES.length];

  return (
    <Box bg="bg.subtle" minH="100%" data-testid="downtime-analysis">
      <Helmet><title>Downtime Analysis | Parthoffset</title></Helmet>
      <ErpPageHead title="Downtime Analysis" subtitle="How long each machine was down, and why" more={[{ label: "Downtime Entries", onClick: () => navigate("/admin/manufacturing/downtime") }]} />
      <Flex gap={6} px={{ base: 3, md: 5 }} py={4} direction={{ base: "column", lg: "row" }} align="start">
        <ErpSidebar testId="dta-sidebar" groups={[{ label: "Related", items: [{ label: "Downtime Entries", to: "/admin/manufacturing/downtime" }, { label: "Operation Cards", to: "/admin/manufacturing/operation-cards" }] }]} />
        <Box flex="1" minW={0} w="100%">
          <ErpCard mb={4} p={{ base: 3, md: 5 }}>
            <Grid templateColumns={{ base: "1fr 1fr", md: "10rem 10rem 14rem 1fr 1fr" }} gap={6} alignItems="end">
              <FormControl><FormLabel fontSize="xs" color="fg.subtle" mb={1}>From</FormLabel>
                <Input type="date" {...field} value={range.from} max={range.to || undefined} onChange={(e) => setRange((r) => ({ ...r, from: e.target.value }))} aria-label="From" /></FormControl>
              <FormControl><FormLabel fontSize="xs" color="fg.subtle" mb={1}>To</FormLabel>
                <Input type="date" {...field} value={range.to} min={range.from || undefined} onChange={(e) => setRange((r) => ({ ...r, to: e.target.value }))} aria-label="To" /></FormControl>
              <FormControl><FormLabel fontSize="xs" color="fg.subtle" mb={1}>Workstation</FormLabel>
                <Select {...field} value={range.machineId} onChange={(e) => setRange((r) => ({ ...r, machineId: e.target.value }))} aria-label="Workstation">
                  <option value="">Every workstation</option>
                  {(report?.machineOptions ?? []).map((m) => <option key={m._id ?? m.id} value={m._id ?? m.id}>{m.name}</option>)}
                </Select></FormControl>
              <Figure label="Downtime" value={report ? hm(report.minutes) : "—"} testId="dta-total" />
              <Figure label="Entries" value={report ? formatNumber(report.entries) : "—"} testId="dta-entries" />
            </Grid>
          </ErpCard>
          <ErpCard>
            {failed && <LoadProblem what="the downtime" error={failed === true ? null : failed} px={5} py={4} />}
            {!report && !failed && <Box px={5} py={4}><Skeleton h="80px" /></Box>}
            {report && (
              <>
                <ErpSection title="By workstation">
                  {report.machines.length === 0 ? <Text fontSize="sm" color="fg.subtle">No downtime in these days.</Text> : (
                    <Box display="grid" gap={4} data-testid="dta-machines">
                      {report.machines.map((m) => (
                        <Box key={m.machineId ?? m._id} data-testid={`dta-machine-${m.machineName}`}>
                          <Flex justify="space-between" fontSize="sm" mb={1}>
                            <Text fontWeight="medium" color="fg.heading">{m.machineName}</Text>
                            <Text color="fg.muted">{`${hm(m.minutes)} · ${m.entries} ${m.entries === 1 ? "entry" : "entries"}`}</Text>
                          </Flex>
                          <Flex h="14px" w={`${Math.max(2, (m.minutes / top) * 100)}%`} borderRadius="sm" overflow="hidden" bg="bg.muted">
                            {m.reasons.map((r) => <Box key={r.reasonId ?? r._id} h="100%" w={`${m.minutes ? (r.minutes / m.minutes) * 100 : 0}%`} bg={`indicator.${shade(r.reasonId ?? r._id)}.fg`} title={`${r.reason}: ${hm(r.minutes)}`} />)}
                          </Flex>
                          <Text fontSize="xs" color="fg.subtle" mt={1}>{m.reasons.map((r) => `${r.reason} ${hm(r.minutes)}`).join(" · ")}</Text>
                        </Box>
                      ))}
                    </Box>
                  )}
                </ErpSection>
                <ErpSection title="By reason">
                  <ErpGrid testId="dta-reasons" rows={report.reasons} rowKey={(r) => r.reasonId ?? r._id} empty="No downtime in these days" columns={[
                    { key: "reason", label: "Stop reason", render: (r) => <Flex align="center" gap={2}><Box w="10px" h="10px" borderRadius="sm" bg={`indicator.${shade(r.reasonId ?? r._id)}.fg`} />{r.reason}</Flex> },
                    { key: "entries", label: "Entries", isNumeric: true, render: (r) => formatNumber(r.entries) },
                    { key: "minutes", label: "Downtime", isNumeric: true, render: (r) => hm(r.minutes) },
                    { key: "share", label: "Share", isNumeric: true, render: (r) => (report.minutes ? `${Math.round((r.minutes / report.minutes) * 100)}%` : "") },
                  ]} />
                </ErpSection>
                <ErpSection title="Each entry">
                  <ErpGrid testId="dta-list" rows={report.list ?? []} rowKey={(d) => d._id ?? d.id} onRowClick={(d) => navigate(`/admin/manufacturing/downtime/${d._id ?? d.id}`)} empty="No downtime in these days" columns={[
                    { key: "number", label: "Entry", render: (d) => <Text as="span" fontWeight="medium">{d.number}</Text> },
                    { key: "machineName", label: "Workstation" },
                    { key: "operator", label: "Operator", render: (d) => d.operator || "—" },
                    { key: "from", label: "From", render: (d) => shortAt(d.from) },
                    { key: "to", label: "To", render: (d) => (d.to ? shortAt(d.to) : "still down") },
                    { key: "minutes", label: "Downtime", isNumeric: true, render: (d) => hm(d.minutes) },
                    { key: "reason", label: "Stop reason" },
                    { key: "note", label: "Remarks", render: (d) => <Text as="span" fontSize="xs" color="fg.muted">{d.note || ""}</Text> },
                  ]} />
                </ErpSection>
              </>
            )}
          </ErpCard>
        </Box>
      </Flex>
    </Box>
  );
}
