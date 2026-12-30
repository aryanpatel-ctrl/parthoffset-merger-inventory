import { Box, Table, Tbody, Td, Text, Th, Thead, Tr } from "@chakra-ui/react";
import JobTypeBadge from "./JobTypeBadge";

const th = { px: "4px", py: "4px", fontSize: "0.75rem", border: "1px solid #4C585B", whiteSpace: "normal", textAlign: "left", lineHeight: "1.2" };
const td = { px: "4px", py: "2px", fontSize: "0.75rem", border: "1px solid #4C585B", whiteSpace: "normal", textAlign: "left" };
const n = (v) => (v === null || v === undefined || v === "" ? "-" : Number(v).toLocaleString("en-IN"));
const list = (v) => (v || []).join(", ");
const title = { fontSize: "sm", fontWeight: "bold", mt: 4, mb: 1 };

/** The front / back table's rows: only what one of the sides asks */
const sideRows = (job) => [
  ["Colours", (s) => (s.colours || []).join(" ")],
  ["Pantone", (s) => list(s.pantones)],
  ["Number of colours", (s) => s.colourCount || ""],
  ["Printing plates", (s) => s.printingPlates || ""],
  ["Coating", (s) => list(s.coatings)],
  ["Coating plates", (s) => s.coatingPlates || ""],
  ["Lamination", (s) => list(s.laminations)],
  ["Foils", (s) => list(s.foils)],
  ["Spot UV", (s) => (s.spotUv ? "Yes" : "")],
  ["Pages", (s) => s.pages || ""],
].map(([label, of]) => [label, of(job.front), of(job.back)]).filter(([, f, b]) => f || b);

const processRows = (p) => [
  ["Die cut", p.dieCut && "Yes"], ["Emboss", list(p.emboss)], ["Die cut with emboss", p.dieCutEmboss && "Yes"], ["Pasting", p.pasting], ["Back to back pasting", p.backToBackPasting && "Yes"],
  ["Window pasting", p.windowPasting && "Yes"], ["Cutting", p.cutting && "Yes"], ["Folding", p.folding && "Yes"], ["Binding", list(p.binding)], ["Other", list(p.other)],
].filter(([, v]) => v);

/**
 * What the job is made of (owner 2026-12-26: the old Job Card's tables, on the Job Plan and the Work Order alike): the
 * two sides, what comes after printing, and the products with their batches (productsOnly: the Job Plan shows the rest in
 * the old card's look above it; `orders`: what the sheets give each sales order, on the Job Plan). Read from the Job Sheet; nothing is typed here
 */
export default function JobDetails({ job, productsOnly = false, orders = null }) {
  if (!job) return null;
  const sides = productsOnly ? [] : sideRows(job);
  // An order in several batches: what the sheets give it, on its first line
  const givesOf = (p, i) => (job.products.findIndex((x) => x.orderId === p.orderId) === i ? orders.filter((o) => o.orderId === p.orderId) : []);
  const after = productsOnly ? [] : processRows(job.processes);
  return (
    <Box data-testid="job-details">
      {sides.length > 0 && (
        <>
          <Text {...title}>Front and back</Text>
          <Box overflowX="auto">
            <Table size="sm" data-testid="job-sides" style={{ width: "100%" }}>
              <Thead><Tr><Th {...th} w="22%" /><Th {...th} w="39%">Front</Th><Th {...th} w="39%">Back</Th></Tr></Thead>
              <Tbody>{sides.map(([label, f, b]) => <Tr key={label}><Td {...td} fontWeight="semibold">{label}</Td><Td {...td}>{f || "-"}</Td><Td {...td}>{b || "-"}</Td></Tr>)}</Tbody>
            </Table>
          </Box>
        </>
      )}
      {after.length > 0 && (
        <>
          <Text {...title}>After printing</Text>
          <Box overflowX="auto">
            <Table size="sm" data-testid="job-processes" style={{ width: "auto" }}>
              <Thead><Tr>{after.map(([label]) => <Th key={label} {...th}>{label}</Th>)}</Tr></Thead>
              <Tbody><Tr>{after.map(([label, v]) => <Td key={label} {...td}>{v}</Td>)}</Tr></Tbody>
            </Table>
          </Box>
        </>
      )}
      <Text {...title}>Product and artwork</Text>
      <Box overflowX="auto">
        <Table size="sm" data-testid="job-products" style={{ width: "100%", minWidth: "max-content" }}>
          <Thead><Tr>
            <Th {...th}>Art Work No</Th><Th {...th}>Product</Th><Th {...th}>Customer</Th><Th {...th}>SOB</Th><Th {...th}>PO No</Th><Th {...th}>Box style</Th><Th {...th}>Size (mm)</Th><Th {...th}>NVZ</Th>
            <Th {...th}>UPS</Th><Th {...th}>Batch</Th><Th {...th}>Order qty</Th><Th {...th}>Production qty</Th>{orders && <><Th {...th}>Sheets give</Th><Th {...th}>Extra</Th></>}
          </Tr></Thead>
          <Tbody>
            {(job.products || []).map((p, i) => (
              <Tr key={i}>
                <Td {...td}>{p.artworkNumber || "-"}</Td><Td {...td} maxW="18rem">{p.productName}</Td><Td {...td} maxW="12rem">{p.clientName || "-"}</Td><Td {...td}>{p.sobNumber || "-"}</Td><Td {...td}>{p.poNo || "-"}</Td><Td {...td}>{p.boxStyle || "-"}</Td>
                <Td {...td}>{p.sizeMm || "-"}</Td><Td {...td}>{p.nvz || "-"}</Td><Td {...td}>{n(p.ups)}</Td><Td {...td}>{p.batch || "-"}</Td><Td {...td}>{n(p.orderQty)}</Td><Td {...td}>{n(p.productionQty)}</Td>
                {orders && ["gives", "extra"].map((k) => { const of = givesOf(p, i); return <Td key={k} {...td}>{of.length ? n(of.reduce((t, o) => t + o[k], 0)) : ""}</Td>; })}
              </Tr>
            ))}
          </Tbody>
        </Table>
      </Box>
    </Box>
  );
}

/** One operation's own details for its operator or job worker: label and value side by side, the job's New / Repeat first */
export function OperationDetails({ job }) {
  if (!job || (!job.facts?.length && !job.jobTypeWord)) return null;
  return (
    <Box data-testid="operation-details" mt={3} overflowX="auto">
      <Table size="sm" style={{ width: "auto" }}>
        <Thead><Tr>{job.jobTypeWord && <Th {...th}>Job</Th>}{(job.facts || []).map((f) => <Th key={f.label} {...th}>{f.label}</Th>)}</Tr></Thead>
        <Tbody><Tr>{job.jobTypeWord && <Td {...td}><JobTypeBadge word={job.jobTypeWord} /></Td>}{(job.facts || []).map((f) => <Td key={f.label} {...td} maxW="16rem">{f.value}</Td>)}</Tr></Tbody>
      </Table>
    </Box>
  );
}
