import { useEffect, useState } from "react";
import { Helmet } from "react-helmet";
import { Box, Flex, FormControl, Select, SimpleGrid, Skeleton, Table, Tbody, Td, Th, Thead, Tooltip, Tr } from "@chakra-ui/react";
import apiClient from "../../../api/client";
import { getErrorMessage } from "../../../api/query";
import FormLayout from "../../../Admin/layouts/FormLayout";
import SectionLayout from "../../../Admin/layouts/SectionLayout";
import CustomFormLabel from "../../../shared/components/forms/CustomFormLabel";
import CustomInput from "../../../shared/components/forms/CustomInput";
import { StatusTabs } from "../../../shared/list/StatusParts";
import FigureTile from "../components/FigureTile";
import { PauseTable } from "../components/JobTimes";
import { timeWords } from "../woWords";

const th = { px: "4px", py: "4px", fontSize: "0.75rem", border: "1px solid #4C585B", whiteSpace: "normal", textAlign: "left", lineHeight: "1.2" };
const td = { px: "4px", py: "2px", fontSize: "0.75rem", border: "1px solid #4C585B", whiteSpace: "normal", textAlign: "left" };
const n = (v) => Number(v || 0).toLocaleString("en-IN");
const TABS = { process: { label: "By process", color: "#275B9B" }, machine: { label: "By machine", color: "#3699FF" }, operator: { label: "By operator", color: "#8950FC" }, efficiency: { label: "Machine efficiency", color: "#0BB783" } };
const pct = (v) => (v === null || v === undefined ? "-" : `${v}%`);
const day = (back = 0) => { const d = new Date(); d.setDate(d.getDate() - back); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };
/** What each run's column says, the worst of it in red within the same process */
const COLUMNS = [
  { key: "makeReadyEach", label: "Make Ready, each", show: timeWords, worst: true }, { key: "production", label: "Production", show: timeWords }, { key: "perHour", label: "Made an hour", show: (v, r) => (v === null ? "-" : `${n(v)} ${r.outUnit}`) },
  { key: "paused", label: "Paused", show: timeWords, worst: true }, { key: "waitedEach", label: "Waited before, each", show: timeWords, worst: true }, { key: "setupEach", label: "Make Ready sheets, each", show: n, worst: true }, { key: "saved", label: "Good sheets saved", show: n },
  { key: "sortingPct", label: "Sorting", show: (v, r) => `${v}% (${n(r.sorting)})`, worst: true }, { key: "reusablePct", label: "Reusable waste", show: (v, r) => `${v}% (${n(r.reusable)})` }, { key: "scrapFinalPct", label: "Final scrap", show: (v, r) => `${v}% (${n(r.scrapFinal)})`, worst: true }, { key: "wastePct", label: "Waste", show: (v, r) => `${v}% (${n(r.waste)})`, worst: true },
];

/**
 * Each machine's efficiency (owner 2027-01-01, OEE): of the shift hours it was there for, how long it produced; of its
 * rated speed, how fast; of what came out, how much was good; the three multiplied
 */
function Efficiency({ rows, failed }) {
  const head = [["Machine"], ["Runs"], ["Shift time"], ["Make Ready"], ["Production"], ["Stood"], ["Running time", "Production of the shift time"], ["Speed", "Sheets run against the machine's speed in Master › Machine"], ["Good", "Good of all that came out"], ["Efficiency (OEE)", "Running time × Speed × Good"]];
  return (
    <Box overflowX="auto">
      <Table size="sm" style={{ width: "100%", minWidth: "max-content" }} data-testid="efficiency-table">
        <Thead><Tr>{head.map(([label, how]) => <Th key={label} {...th}>{how ? <Tooltip label={how} hasArrow><span>{label}</span></Tooltip> : label}</Th>)}</Tr></Thead>
        <Tbody>
          {rows.map((r) => (
            <Tr key={r._id ?? r.id}>
              <Td {...td}>{r.machine}</Td><Td {...td}>{n(r.runs)}</Td><Td {...td}>{timeWords(r.planned)}</Td><Td {...td}>{timeWords(r.makeReady)}</Td><Td {...td}>{timeWords(r.production)}</Td><Td {...td}>{timeWords(r.stood)}</Td>
              <Td {...td}>{pct(r.availability)}</Td>
              <Td {...td}>{r.speed ? pct(r.performance) : <Tooltip label="No speed on this machine yet (Master › Machine)" hasArrow><span>-</span></Tooltip>}</Td>
              <Td {...td}>{pct(r.quality)}</Td><Td {...td} fontWeight="semibold">{pct(r.oee)}</Td>
            </Tr>
          ))}
          {!rows.length && <Tr><Td {...td} colSpan={10} color="gray.500">{failed || "No machine ran in these days"}</Td></Tr>}
        </Tbody>
      </Table>
    </Box>
  );
}

/**
 * Time and waste (owner 2026-12-28: "where is the loop hole"): what was started in a period, by process, machine or
 * operator: Make Ready and Production time, what stood still, Make Ready sheets and the good ones reusable waste saved, and the
 * share that came out as Sorting, Reusable waste, Final scrap and Waste. The worst of each column in red: by process against all, by machine and operator within one process. One job's own is on its Work Order
 */
export default function TimeReport() {
  const [by, setBy] = useState("process");
  const [from, setFrom] = useState(day(30));
  const [to, setTo] = useState(day());
  const [operation, setOperation] = useState("");
  const [operations, setOperations] = useState([]);
  const [d, setD] = useState(null);
  const [failed, setFailed] = useState("");
  useEffect(() => { apiClient.get("/qc-check-lists/form").then((res) => setOperations(res.data?.operations || [])).catch(() => {}); }, []);
  useEffect(() => {
    let on = true;
    setFailed("");
    setD(null);
    const query = new URLSearchParams(Object.entries({ by: by === "efficiency" ? "" : by, from, to, operation }).filter(([, v]) => v));
    apiClient.get(`/work-order/${by === "efficiency" ? "machine-efficiency" : "time-report"}?${query}`).then((res) => on && setD(res.data)).catch((e) => on && (setFailed(getErrorMessage(e, "The report could not be read")), setD({ rows: [] })));
    return () => { on = false; };
  }, [by, from, to, operation]);
  const worst = (c, r) => {
    const same = (d?.rows || []).filter((x) => by === "process" || x.process === r.process);
    return c.worst && same.length > 1 && r[c.key] > 0 && r[c.key] === Math.max(...same.map((x) => x[c.key] || 0));
  };
  return (
    <Box data-testid="time-report">
      <Helmet><title>Time and Waste | Parthoffset</title></Helmet>
      <FormLayout>
        <SectionLayout>
          <SimpleGrid columns={{ base: 1, sm: 2, md: 4 }} spacing={5} w="100%" mt={2}>
            <FormControl><CustomFormLabel>From</CustomFormLabel><CustomInput type="date" value={from} max={to || undefined} onChange={(e) => setFrom(e.target.value)} aria-label="From" /></FormControl>
            <FormControl><CustomFormLabel>To</CustomFormLabel><CustomInput type="date" value={to} min={from || undefined} onChange={(e) => setTo(e.target.value)} aria-label="To" /></FormControl>
            <FormControl><CustomFormLabel>Process</CustomFormLabel>
              <Select size="sm" fontSize="0.8rem" value={operation} onChange={(e) => setOperation(e.target.value)} aria-label="Process">
                <option value="">All</option>
                {operations.map((o) => <option key={o.key} value={o.key}>{o.label}</option>)}
              </Select></FormControl>
          </SimpleGrid>
        </SectionLayout>
        <Box mt={4} mb={2}><StatusTabs tabs={TABS} tab={by} onTab={setBy} testId="time-tabs" /></Box>
        {!d ? <Skeleton h="150px" /> : by === "efficiency" ? <Efficiency rows={d.rows} failed={failed} /> : (
          <>
            {d.totals && (
              <Flex gap={3} mb={3} wrap="wrap" data-testid="time-totals">
                <FigureTile label="Thrown in Make Ready" value={d.totals.makeReadyWaste} unit="sheets" colour="#FFA800" />
                <FigureTile label="Lost in Production" value={d.totals.runningWaste} unit="sheets" colour="#F64E60" />
                <FigureTile label="Good sheets saved by reusable waste" value={d.totals.saved} unit="sheets" colour="#0BB783" />
                <FigureTile label="Came out as reusable waste" value={d.totals.reusable} unit="sheets" colour="#8950FC" />
              </Flex>
            )}
            <Box overflowX="auto">
              <Table size="sm" style={{ width: "100%", minWidth: "max-content" }} data-testid="time-table">
                <Thead><Tr>{by !== "process" && <Th {...th}>{by === "machine" ? "Machine" : "Operator"}</Th>}<Th {...th}>Process</Th><Th {...th}>Runs</Th>{COLUMNS.map((c) => <Th key={c.key} {...th}>{c.label}</Th>)}</Tr></Thead>
                <Tbody>
                  {d.rows.map((r) => (
                    <Tr key={r._id ?? r.id ?? `${r.name}|${r.process}`}>
                      {by !== "process" && <Td {...td}>{r.name}</Td>}<Td {...td}>{r.process}</Td><Td {...td}>{n(r.runs)}</Td>
                      {COLUMNS.map((c) => <Td key={c.key} {...td} color={worst(c, r) ? "red.600" : undefined} fontWeight={worst(c, r) ? "semibold" : undefined}>
                        {c.key === "makeReadyEach" || c.key === "waitedEach" ? <Tooltip label={`In all: ${timeWords(r[c.key === "waitedEach" ? "waited" : "makeReady"])}`} hasArrow><span>{c.show(r[c.key], r)}</span></Tooltip> : c.show(r[c.key], r)}</Td>)}
                    </Tr>
                  ))}
                  {!d.rows.length && <Tr><Td {...td} colSpan={14} color="gray.500">{failed || "Nothing was started in these days"}</Td></Tr>}
                </Tbody>
              </Table>
            </Box>
            <PauseTable pauses={d.pauses} />
          </>
        )}
      </FormLayout>
    </Box>
  );
}
