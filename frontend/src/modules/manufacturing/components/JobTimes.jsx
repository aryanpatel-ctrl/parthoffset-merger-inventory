import { useEffect, useState } from "react";
import { Box, Table, Tbody, Td, Text, Th, Thead, Tr } from "@chakra-ui/react";
import apiClient from "../../../api/client";
import { timeWords } from "../woWords";

const th = { px: "4px", py: "4px", fontSize: "0.75rem", border: "1px solid #4C585B", whiteSpace: "normal", textAlign: "left", lineHeight: "1.2" };
const td = { px: "4px", py: "2px", fontSize: "0.75rem", border: "1px solid #4C585B", whiteSpace: "normal", textAlign: "left" };
const n = (v) => Number(v || 0).toLocaleString("en-IN", { maximumFractionDigits: 3 });
const TIMES = [["waited", "Waited before"], ["makeReady", "Make Ready"], ["production", "Production"], ["paused", "Paused"], ["qcWait", "Waited for QC"]];

/** Why the floor stood: each pause's reason, how often and how long */
export function PauseTable({ pauses }) {
  if (!pauses?.length) return null;
  return (
    <Table size="sm" mt={2} style={{ width: "auto" }} data-testid="time-pauses">
      <Thead><Tr><Th {...th}>Paused because</Th><Th {...th}>Times</Th><Th {...th}>Time</Th></Tr></Thead>
      <Tbody>{pauses.map((p) => <Tr key={p.reason}><Td {...td}>{p.reason}</Td><Td {...td}>{n(p.times)}</Td><Td {...td}>{timeWords(p.seconds)}</Td></Tr>)}</Tbody>
    </Table>
  );
}

/**
 * Where a job's time and sheets went (owner 2026-12-28): each process with its wait before, Make Ready, Production, pauses
 * and QC, its Make Ready sheets, Sorting, Reusable waste, Final scrap and Waste. The longest of each time in red: where to look first
 */
export default function JobTimes({ woId, at }) {
  const [d, setD] = useState(null);
  useEffect(() => { let on = true; apiClient.get(`/work-order/${woId}/time-report`).then((res) => on && setD(res.data)).catch(() => on && setD(null)); return () => { on = false; }; }, [woId, at]);
  if (!d?.rows?.length) return null;
  const most = Object.fromEntries(TIMES.map(([k]) => [k, Math.max(...d.rows.map((r) => r[k] || 0))]));
  return (
    <Box data-testid="wo-times">
      <Text fontSize="sm" fontWeight="bold" mt={4} mb={1}>Time and waste</Text>
      <Box overflowX="auto">
        <Table size="sm" style={{ width: "100%", minWidth: "max-content" }}>
          <Thead><Tr><Th {...th}>Step</Th><Th {...th}>Process</Th><Th {...th}>Machine</Th><Th {...th}>Operator</Th>{TIMES.map(([k, label]) => <Th key={k} {...th}>{label}</Th>)}<Th {...th}>Make Ready sheets</Th><Th {...th}>Good</Th><Th {...th}>Sorting</Th><Th {...th}>Reusable waste</Th><Th {...th}>Final scrap</Th><Th {...th}>Waste</Th></Tr></Thead>
          <Tbody>
            {d.rows.map((r) => (
              <Tr key={r.seq} data-testid={`wo-time-${r.seq}`}>
                <Td {...td}>{r.seq}</Td><Td {...td}>{r.process}{r.sob ? ` · ${r.sob}` : ""}</Td><Td {...td}>{r.way === "job_work" ? "Job worker" : r.machine || "By hand"}</Td><Td {...td}>{r.operator || "-"}</Td>
                {TIMES.map(([k]) => { const top = r[k] > 0 && r[k] === most[k] && d.rows.length > 1; return <Td key={k} {...td} color={top ? "red.600" : undefined} fontWeight={top ? "semibold" : undefined}>{timeWords(r[k])}</Td>; })}
                <Td {...td}>{r.setup ? `${n(r.setup)}${r.setupKept ? ` (${n(r.setupKept)} kept)` : ""}${r.saved ? ` (${n(r.saved)} reusable waste)` : ""}` : "-"}</Td>
                <Td {...td}>{`${n(r.good)} ${r.outUnit}`}</Td><Td {...td}>{n(r.sorting)}</Td><Td {...td}>{n(r.scrap - r.scrapFinal)}</Td><Td {...td}>{n(r.scrapFinal)}</Td><Td {...td}>{n(r.waste)}</Td>
              </Tr>
            ))}
            <Tr fontWeight="bold"><Td {...td} colSpan={4}>{`Whole job: ${timeWords(d.totals.whole)}`}</Td>
              {TIMES.map(([k]) => <Td key={k} {...td}>{k === "qcWait" ? "" : timeWords(d.totals[k])}</Td>)}<Td {...td}>{n(d.totals.setup)}</Td><Td {...td} colSpan={5} /></Tr>
          </Tbody>
        </Table>
      </Box>
      <PauseTable pauses={d.pauses} />
    </Box>
  );
}
