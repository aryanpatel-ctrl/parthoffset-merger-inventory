import { useEffect, useState } from "react";
import { Link as RouterLink, useNavigate, useSearchParams } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { Badge, Box, Button, Center, HStack, Input, InputGroup, InputLeftElement, Link, Spinner, Text, VStack } from "@chakra-ui/react";
import { FiSearch } from "react-icons/fi";
import { qk, getErrorMessage } from "../../../api/query";
import { inventoryStockService } from "../../../api/services/inventoryModule.service";
import { DocPage, FieldSection, ItemsGrid, formatDate, formatDateTime, formatNumber, formatQty } from "../../../shared/doc";
import { docUrlOf } from "../utils/docLifecycle";
import { movementLabel } from "../utils/stockMovement";
import { usePermission } from "../../../hooks/usePermission";
import QualityHoldDialog from "../components/QualityHoldDialog";

const TRACE = "/admin/inventory/batch-trace";
const DocLink = ({ to, children }) => (to ? <Link as={RouterLink} to={to} textDecoration="underline" textDecorationColor="border.strong">{children}</Link> : <Text as="span">{children}</Text>);
const Muted = ({ children }) => <Text as="span" color="fg.subtle">{children}</Text>;

// A document's page by its type on the platform (no page: shown as its number)
const PAGE_OF = {
  GRN: (id) => docUrlOf("grn", id), PO: (id) => docUrlOf("po", id), MR: (id) => docUrlOf("mr", id), MI: (id) => docUrlOf("issue", id),
  PR: (id) => docUrlOf("purchaseReturn", id), DN: (id) => docUrlOf("debitNote", id), ADJ: (id) => docUrlOf("adjustment", id),
  TRF: (id) => `/admin/inventory/stock-transfer/edit/${id}`, JC: (id) => `/admin/job-card-generate/view/${id}`,
  OR: (id) => `/admin/order-received/view/${id}`,
};
const docUrl = (d) => (d?._id && PAGE_OF[d.type] ? PAGE_OF[d.type](d._id) : null);
const Doc = ({ doc }) => (doc ? <DocLink to={docUrl(doc)}>{doc.number || "—"}</DocLink> : <Muted>—</Muted>);

const traceUrl = (itemType, ref, batch) => `${TRACE}?${new URLSearchParams({ itemType, ref, batch })}`;

// What happened to the stock, in words
const KIND = {
  receipt: "Received", opening: "Opening stock", production: "Made in production", from_batch: "Moved from batch", back_from_job: "Back from a job",
  count_more: "Counted more", issue: "Issued (net of returns)", to_job: "Issued to a job", to_supplier: "Returned to the supplier", scrap: "Scrapped",
  delivery: "Delivered", to_batch: "Moved into batch", count_less: "Counted less",
};
const kindOf = (l) => (l.kind === "to_batch" && l.document?.type === "GRN" && l.otherStockType === "blocked" ? "Rejected at QC into batch" : KIND[l.kind] || l.kind);
const STOCK_TYPE = { unrestricted: "Usable", blocked: "Blocked / quarantine", quality: "In QC" };
/**
 * What the job(s) made (their finished goods batches, each for its order) and where those went (each dispatch, its
 * challan and customer): owner 2026-11-22, the trace goes from the paper lot through the job to the customer
 */
function MadeAndDispatched({ jobs }) {
  const made = jobs.flatMap((j) => j.made.map((m) => ({ ...m, job: j.job })));
  const sent = jobs.flatMap((j) => j.dispatched.map((d) => ({ ...d, job: j.job })));
  return (
    <>
      <FieldSection label="The finished goods its job made (a batch is the job's number), each for its order">
        <ItemsGrid mode="read" rows={made} rowKey={(m, i) => `${m.job?._id}|${m.item}|${m.batch}|${i}`} emptyText="Nothing received from the job yet" columns={[
          { key: "job", label: "Job Card", render: (m) => (m.job ? <DocLink to={docUrl(m.job) || `${TRACE}?job=${m.job._id}`}>{m.job.number}</DocLink> : <Muted>—</Muted>) },
          { key: "item", label: "Product", render: (m) => m.itemName },
          { key: "batch", label: "Batch", render: (m) => <DocLink to={traceUrl("", m.item, m.batch)}>{m.batch}</DocLink> },
          { key: "order", label: "Order", render: (m) => <Doc doc={m.order} /> },
          { key: "qty", label: "Received", align: "right", render: (m) => formatNumber(m.quantity) },
          // Owner 2026-12-14: the last step's runs its pieces came from, first in, first out
          { key: "fromRuns", label: "From runs", render: (m) => <RunsFrom from={m.fromRuns} /> },
        ]} />
      </FieldSection>
      <FieldSection label="Where they went: each dispatch to its customer (a cancelled one is left out)">
        <ItemsGrid mode="read" rows={sent} rowKey={(d, i) => `${d.dispatch?._id}|${d.item}|${d.batch}|${i}`} emptyText="Not dispatched yet" columns={[
          { key: "on", label: "On", render: (d) => (d.challanDate ? formatDate(d.challanDate) : <Muted>—</Muted>) },
          { key: "dispatch", label: "Dispatch", render: (d) => <Doc doc={d.dispatch} /> },
          { key: "challan", label: "Challan", render: (d) => d.challanNo || <Muted>—</Muted> },
          { key: "client", label: "Customer", render: (d) => d.client?.name || <Muted>—</Muted> },
          { key: "item", label: "Product", render: (d) => d.itemName },
          { key: "batch", label: "Batch", render: (d) => d.batch },
          { key: "order", label: "Order", render: (d) => <Doc doc={d.order} /> },
          { key: "qty", label: "Dispatched", align: "right", render: (d) => formatNumber(d.quantity) },
        ]} />
      </FieldSection>
    </>
  );
}
/**
 * The runs that worked it and its job work (owner 2026-12-13, the workflow PDF's suspect lot: "trace which runs used
 * it"): each job's step entries, the first step's (the ones that took the paper) marked, and what went to job workers
 */
/** The runs a run or a batch took from (owner 2026-12-14: a batch number per run), each with how much */
function RunsFrom({ from, unit }) {
  if (!(from || []).length) return <Muted>—</Muted>;
  return <Text as="span" fontSize="sm">{from.map((f) => `${f.code} (${formatNumber(f.quantity)}${unit ? ` ${unit}` : ""})`).join(", ")}</Text>;
}

function RunsAndJobWork({ jobs }) {
  const runs = jobs.flatMap((j) => (j.runs || []).map((r) => ({ ...r, job: j.job })));
  const work = jobs.flatMap((j) => (j.jobWork || []).map((w) => ({ ...w, job: j.job })));
  const opc = (d) => (d?._id ? <DocLink to={`/admin/manufacturing/operation-cards/${d._id}`}>{d.number}</DocLink> : <Muted>—</Muted>);
  return (
    <>
      <FieldSection label="The runs that worked it: each step entry of its job is a batch (the first step's took the paper); each took from the runs of the step before it, oldest first">
        <ItemsGrid mode="read" rows={runs} rowKey={(r, i) => `${r.card?._id}|${r.rowNo}|${i}`} emptyText="No step entry yet" columns={[
          { key: "job", label: "Job Card", render: (r) => r.job?.number || <Muted>—</Muted> },
          { key: "card", label: "Operation Card", render: (r) => opc(r.card) },
          { key: "code", label: "Run batch", render: (r) => <Text as="span" fontWeight="medium" data-testid="run-batch">{r.code}</Text> },
          { key: "operation", label: "Step", render: (r) => <HStack spacing={2}><Text as="span">{`${r.operation}${r.side ? ` (${r.side})` : ""}`}</Text>{r.firstStep && <Badge colorScheme="orange" variant="subtle">took the paper</Badge>}</HStack> },
          { key: "on", label: "On", render: (r) => formatDate(r.entryDate) },
          { key: "machine", label: "Machine", render: (r) => r.machine || <Muted>—</Muted> },
          { key: "good", label: "Good", align: "right", render: (r) => formatNumber(r.good) },
          { key: "waste", label: "Waste", align: "right", render: (r) => formatNumber(r.waste) },
          { key: "from", label: "Took from", render: (r) => <RunsFrom from={r.from} unit={r.fromUnit} /> },
        ]} />
      </FieldSection>
      <FieldSection label="Sent to job workers for its job (a cancelled one is left out)">
        <ItemsGrid mode="read" rows={work} rowKey={(w, i) => `${w.challan?._id}|${i}`} emptyText="Nothing sent to a job worker" columns={[
          { key: "on", label: "On", render: (w) => (w.challanDate ? formatDate(w.challanDate) : <Muted>—</Muted>) },
          { key: "challan", label: "Send to Subcontractor", render: (w) => (w.challan?._id ? <DocLink to={`/admin/manufacturing/job-work/${w.challan._id}`}>{w.challan.number}</DocLink> : <Muted>—</Muted>) },
          { key: "operation", label: "Step", render: (w) => w.operation },
          { key: "supplier", label: "Job Worker", render: (w) => w.supplier },
          { key: "pieces", label: "Pieces", align: "right", render: (w) => (w.pieces === null ? <Muted>—</Muted> : formatNumber(w.pieces)) },
          { key: "status", label: "Status", render: (w) => String(w.status || "").replace(/_/g, " ") },
        ]} />
      </FieldSection>
    </>
  );
}
const relationOf = (level) => (level === 0 ? "This batch" : level < 0 ? `Made from (${-level} back)` : `Made from this (${level} on)`);

/** Search: our batch, the supplier's batch on a GRN, a GRN number, a Job Card number */
function TraceSearch() {
  const [params, setParams] = useSearchParams();
  const [text, setText] = useState(params.get("q") || "");
  const q = (params.get("q") || "").trim();
  useEffect(() => { setText(params.get("q") || ""); }, [params]);
  const query = useQuery({
    queryKey: qk.inventory.stock.extra("batch-trace-search", q),
    queryFn: async ({ signal }) => (await inventoryStockService.searchBatchTrace(q, { signal }))?.data,
    enabled: q.length >= 2,
  });
  const found = query.data;
  return (
    <VStack align="stretch" spacing={4} px={{ base: 3, md: 6 }} py={5} maxW="1100px">
      <Box>
        <Text as="h1" fontSize="xl" fontWeight="semibold">Batch Trace</Text>
        <Text fontSize="sm" color="fg.muted">Where a batch came from (GRN, PO, supplier) and where it went (MRs, Job Cards, returns, scrap), or which batches a job used.</Text>
      </Box>
      <form onSubmit={(e) => { e.preventDefault(); setParams(text.trim() ? { q: text.trim() } : {}); }}>
        <HStack maxW="640px">
          <InputGroup size="sm">
            <InputLeftElement pointerEvents="none"><FiSearch /></InputLeftElement>
            <Input aria-label="Batch, supplier's batch, GRN or Job Card number" placeholder="Batch, supplier's batch, GRN or Job Card number" value={text} onChange={(e) => setText(e.target.value)} />
          </InputGroup>
          <Button size="sm" type="submit" colorScheme="blue">Search</Button>
        </HStack>
      </form>
      {q.length === 1 && <Text fontSize="sm" color="fg.muted">Give at least 2 characters.</Text>}
      {query.isFetching && !found && <Spinner size="sm" color="fg.subtle" />}
      {query.isError && <Text fontSize="sm" color="indicator.red.fg">{getErrorMessage(query.error, "Could not search.")}</Text>}
      {found && (
        <>
          <FieldSection label={`Batches (${found.batches.length})`}>
            <ItemsGrid mode="read" rows={found.batches} rowKey={(b) => `${b.item}|${b.batch}`} emptyText="No batch with that text" columns={[
              { key: "batch", label: "Batch", render: (b) => <DocLink to={traceUrl(b.itemType, b.item, b.batch)}>{b.batch}</DocLink> },
              { key: "item", label: "Item", render: (b) => b.itemName },
              { key: "supplierBatch", label: "Supplier's batch", render: (b) => b.supplierBatch || <Muted>—</Muted> },
              { key: "grn", label: "GRN", render: (b) => b.grnNumber || <Muted>—</Muted> },
              { key: "found", label: "Found by", render: (b) => <Muted>{b.found}</Muted> },
            ]} />
          </FieldSection>
          <FieldSection label={`Jobs (${found.jobs.length})`}>
            <ItemsGrid mode="read" rows={found.jobs} rowKey={(j) => j._id} emptyText="No job with that number" columns={[
              { key: "job", label: "Job", render: (j) => <DocLink to={`${TRACE}?job=${j._id}`}>{j.number}</DocLink> },
              { key: "what", label: "", render: () => <Muted>the batches it used and where each came from</Muted> },
            ]} />
          </FieldSection>
        </>
      )}
    </VStack>
  );
}

/** Backward from a job: the batches its MRs were issued, and where each came from */
function JobTrace({ jobId }) {
  const navigate = useNavigate();
  const query = useQuery({ queryKey: qk.inventory.stock.extra("batch-trace-job", jobId), queryFn: async ({ signal }) => (await inventoryStockService.traceJob(jobId, { signal }))?.data });
  const data = query.data;
  if (!data) return <Center minH="240px">{query.isError ? <Text fontSize="sm" color="fg.muted">{getErrorMessage(query.error, "Job not found.")}</Text> : <Spinner size="md" color="fg.subtle" />}</Center>;
  const rows = data.materials.flatMap((m) => (m.origin.length ? m.origin : [null]).map((o, i) => ({ key: `${m.item}|${m.batch}|${i}`, m, o, first: i === 0 })));
  const suppliers = [...new Set(data.materials.flatMap((m) => m.origin.map((o) => o.supplier?.name).filter(Boolean)))];
  return (
    <DocPage
      title={`Materials of ${data.job.number || "the job"}`}
      subtitle="Batch trace · backward from the job"
      secondaryAction={{ label: "New search", onClick: () => navigate(TRACE) }}
      notice={{ color: "blue", text: data.materials.length ? `${data.materials.length} batch${data.materials.length === 1 ? "" : "es"} taken by the job${suppliers.length ? `, from ${suppliers.join(", ")}` : ""}.` : "Nothing was issued to this job's MRs yet." }}
      tabs={[{
        key: "materials", label: `Batches used (${data.materials.length})`,
        content: (
          <FieldSection label="What its MRs were issued (net of what came back) and where each batch came from">
            <ItemsGrid mode="read" rows={rows} rowKey={(r) => r.key} emptyText="Nothing issued" columns={[
              { key: "item", label: "Item", render: (r) => (r.first ? r.m.itemName : "") },
              { key: "batch", label: "Batch", render: (r) => (r.first ? (r.m.batch ? <DocLink to={traceUrl(r.m.itemType, r.m.item, r.m.batch)}>{r.m.batch}</DocLink> : <Muted>No batch</Muted>) : "") },
              { key: "used", label: "Used", align: "right", render: (r) => (r.first ? formatQty(r.m.quantity, r.m.uom) : "") },
              { key: "mrs", label: "MRs", render: (r) => (r.first ? r.m.requisitions || "—" : "") },
              { key: "how", label: "Came from", render: (r) => (r.o ? `${KIND[r.o.kind] || r.o.kind}${r.o.batch !== r.m.batch ? ` (batch ${r.o.batch})` : ""}` : <Muted>—</Muted>) },
              { key: "doc", label: "Document", render: (r) => <Doc doc={r.o?.document} /> },
              { key: "supplier", label: "Supplier", render: (r) => r.o?.supplier?.name || <Muted>—</Muted> },
              { key: "sb", label: "Supplier's batch", render: (r) => r.o?.supplierBatch || <Muted>—</Muted> },
              { key: "on", label: "On", render: (r) => (r.o ? formatDate(r.o.firstOn) : "") },
            ]} />
          </FieldSection>
        ),
      }, {
        key: "made", label: `Made and dispatched (${(data.made || []).length})`,
        content: <MadeAndDispatched jobs={[{ job: data.job, made: data.made || [], dispatched: data.dispatched || [] }]} />,
      }, {
        key: "runs", label: `Runs and job work (${(data.runs || []).length + (data.jobWork || []).length})`,
        content: <RunsAndJobWork jobs={[{ job: data.job, runs: data.runs || [], jobWork: data.jobWork || [] }]} />,
      }]}
    />
  );
}

/** One batch traced both ways */
function BatchTrace({ itemType, refId, batch }) {
  const navigate = useNavigate();
  const { hasPermission } = usePermission();
  const [holding, setHolding] = useState(false);
  const query = useQuery({
    queryKey: qk.inventory.stock.extra("batch-trace", itemType, refId, batch),
    queryFn: async ({ signal }) => (await inventoryStockService.traceBatch({ itemType, ref: refId, batch }, { signal }))?.data,
  });
  const t = query.data;
  if (!t) {
    return (
      <Center minH="240px" flexDirection="column" gap={3}>
        {query.isError ? (
          <>
            <Text fontSize="sm" color="fg.muted">{getErrorMessage(query.error, "Batch not found.")}</Text>
            <Button size="sm" variant="secondary" onClick={() => navigate(TRACE)}>New search</Button>
          </>
        ) : <Spinner size="md" color="fg.subtle" />}
      </Center>
    );
  }
  const unit = t.item.unit;
  const q = (v) => formatQty(v || 0, unit) || `0 ${unit}`;
  const self = t.batches.find((b) => b.level === 0);
  const before = t.batches.filter((b) => b.level <= 0);
  const after = t.batches.filter((b) => b.level >= 0);
  const cameFrom = before.flatMap((b) => b.cameFrom.map((l) => ({ ...l, level: b.level })));
  const wentTo = after.flatMap((b) => b.wentTo.map((l) => ({ ...l, level: b.level })));
  const now = after.flatMap((b) => b.now.map((n) => ({ ...n, batch: b.batch })));
  const batchCell = (l) => (l.batch === t.batch ? l.batch : <DocLink to={traceUrl(t.item.itemType, t.item._id, l.batch)}>{l.batch}</DocLink>);
  const other = (l) => (l.otherBatch ? <> <DocLink to={traceUrl(t.item.itemType, t.item._id, l.otherBatch)}>{l.otherBatch}</DocLink></> : null);
  const record = self?.record;
  const blocked = record?.status === "blocked";
  // A Quality Hold (owner 2026-12-21): held wherever it is, or rejected on one
  const BADGE = { blocked: ["purple", "Blocked"], held: ["red", "On Quality Hold"], rejected: ["red", "Rejected"] };
  const [badgeColor, badgeText] = BADGE[record?.status] ?? ["green", "Usable"];
  const fromSuppliers = [...new Set(cameFrom.map((l) => l.supplier?.name).filter(Boolean))];
  const jobs = [...new Set(wentTo.map((l) => l.job?.number).filter(Boolean))];
  const totals = self.totals;
  const notice = !totals.matches
    ? { color: "red", text: `In ${q(totals.in)}, out ${q(totals.out)}, but ${q(totals.now)} is left: the batch's movements do not add up. Check the Ledger Check page.` }
    : { color: blocked ? "purple" : "blue", text: [
      `${q(totals.in)} came in${fromSuppliers.length ? ` (from ${fromSuppliers.join(", ")})` : ""}, ${q(totals.out)} went out${jobs.length ? ` (to ${jobs.join(", ")})` : ""}, ${q(totals.now)} is left.`,
      blocked ? "Blocked by a failed retest." : record?.status === "held" ? "On a Quality Hold: not used anywhere until QC releases it." : record?.status === "rejected" ? "Rejected on its Quality Hold." : "",
    ].filter(Boolean).join(" ") };

  const lineColumns = (dir) => [
    { key: "on", label: "On", render: (l) => <Box><Text fontSize="sm">{formatDate(l.firstOn)}</Text>{l.lastOn !== l.firstOn && <Text fontSize="xs" color="fg.subtle">to {formatDate(l.lastOn)}</Text>}</Box> },
    { key: "batch", label: "Batch", render: batchCell },
    { key: "how", label: dir === "in" ? "How" : "Where", render: (l) => <Text fontSize="sm">{kindOf(l)}{other(l)}</Text> },
    { key: "doc", label: "Document", render: (l) => <Doc doc={l.document} /> },
    ...(dir === "in"
      ? [
        { key: "po", label: "PO", render: (l) => <Doc doc={l.purchaseOrder} /> },
        { key: "supplier", label: "Supplier", render: (l) => l.supplier?.name || <Muted>—</Muted> },
        { key: "sb", label: "Supplier's batch", render: (l) => l.supplierBatch || <Muted>—</Muted> },
      ]
      : [
        { key: "mr", label: "MR", render: (l) => <Doc doc={l.requisition} /> },
        { key: "client", label: "Customer", render: (l) => l.client?.name || (l.order ? <Doc doc={l.order} /> : <Muted>—</Muted>) },
        { key: "job", label: "Job Card", render: (l) => (l.job ? <DocLink to={docUrl(l.job) || `${TRACE}?job=${l.job._id}`}>{l.job.number}</DocLink> : <Muted>—</Muted>) },
      ]),
    { key: "qty", label: "Quantity", align: "right", render: (l) => <Text as="span" fontWeight="medium">{q(l.quantity)}</Text> },
  ];

  const tabs = [
    {
      key: "from", label: `Came from (${cameFrom.length})`,
      content: <FieldSection label="Receipts and openings of this batch, and of the batches it was made from"><ItemsGrid mode="read" rows={cameFrom} rowKey={(l, i) => `${l.batch}|${l.kind}|${l.document?._id}|${i}`} columns={lineColumns("in")} emptyText="Nothing came in" /></FieldSection>,
    },
    {
      key: "to", label: `Went to (${wentTo.length})`,
      content: <FieldSection label="Where this batch went, and the batches made from it (a cancelled posting is left out)"><ItemsGrid mode="read" rows={wentTo} rowKey={(l, i) => `${l.batch}|${l.kind}|${l.document?._id}|${i}`} columns={lineColumns("out")} emptyText="Nothing went out" /></FieldSection>,
    },
    ...((t.jobs || []).length ? [{
      key: "made", label: `Made into and dispatched (${t.jobs.reduce((n, j) => n + j.made.length, 0)})`,
      content: <MadeAndDispatched jobs={t.jobs} />,
    }, {
      key: "runs", label: `Runs and job work (${t.jobs.reduce((n, j) => n + (j.runs || []).length + (j.jobWork || []).length, 0)})`,
      content: <RunsAndJobWork jobs={t.jobs} />,
    }] : []),
    {
      key: "now", label: `Now (${now.length})`,
      content: (
        <FieldSection label="What is left of it, and of the batches made from it">
          <ItemsGrid mode="read" rows={now} rowKey={(n) => `${n.batch}|${n.location._id}|${n.stockType}`} emptyText="Nothing is left" columns={[
            { key: "batch", label: "Batch", render: batchCell },
            { key: "bin", label: "Bin", render: (n) => n.location?.name },
            { key: "type", label: "Stock", render: (n) => STOCK_TYPE[n.stockType] || n.stockType },
            { key: "qty", label: "Quantity", align: "right", render: (n) => q(n.quantity) },
          ]} />
        </FieldSection>
      ),
    },
    {
      key: "batches", label: `Batches (${t.batches.length})`,
      content: (
        <FieldSection label="This batch and the batches it was made from or that were made from it (each adds up on its own)">
          <ItemsGrid mode="read" rows={t.batches} rowKey={(b) => b.batch} columns={[
            { key: "batch", label: "Batch", render: batchCell },
            { key: "rel", label: "", render: (b) => <Muted>{relationOf(b.level)}</Muted> },
            { key: "expiry", label: "Expiry", render: (b) => (b.record?.expiryDate ? formatDate(b.record.expiryDate) : <Muted>—</Muted>) },
            { key: "status", label: "Status", render: (b) => (b.record?.status === "blocked" ? <Badge colorScheme="purple" textTransform="none">Blocked</Badge> : <Muted>Usable</Muted>) },
            { key: "in", label: "In", align: "right", render: (b) => formatNumber(b.totals.in) },
            { key: "out", label: "Out", align: "right", render: (b) => formatNumber(b.totals.out) },
            { key: "now", label: "Now", align: "right", render: (b) => formatNumber(b.totals.now) },
            { key: "check", label: "Check", render: (b) => (b.totals.matches ? <Text as="span" color="indicator.green.fg">adds up</Text> : <Text as="span" color="indicator.red.fg">does not add up</Text>) },
          ]} />
          {t.cut && <Text fontSize="xs" color="fg.subtle" mt={2}>More batches were made from these: open one to trace it further.</Text>}
        </FieldSection>
      ),
    },
    {
      key: "movements", label: `Movements (${t.movements.length})`,
      content: (
        <FieldSection label="Every posting of this batch, in order (moves between bins and into blocked stock too)">
          <ItemsGrid mode="read" rows={t.movements} rowKey={(m) => m._id} columns={[
            { key: "at", label: "Date & time", render: (m) => formatDateTime(m.at) },
            { key: "type", label: "Movement", render: (m) => <Text fontSize="sm">{m.isReversal ? `Cancelled: ${movementLabel(m).toLowerCase()}` : movementLabel(m)}{m.otherBatch ? ` (batch ${m.otherBatch})` : ""}</Text> },
            { key: "doc", label: "Document", render: (m) => <Doc doc={m.reference || m.document} /> },
            { key: "bin", label: "Bin", render: (m) => <Box><Text fontSize="sm">{m.location?.name}</Text><Text fontSize="xs" color="fg.subtle">{STOCK_TYPE[m.stockType] || m.stockType}</Text></Box> },
            { key: "in", label: "In", align: "right", render: (m) => (m.quantity > 0 ? <Text as="span" color="green.600">+{formatNumber(m.quantity)}</Text> : "") },
            { key: "out", label: "Out", align: "right", render: (m) => (m.quantity < 0 ? <Text as="span" color="red.500">−{formatNumber(Math.abs(m.quantity))}</Text> : "") },
            { key: "by", label: "By", render: (m) => m.by || "—" },
          ]} />
        </FieldSection>
      ),
    },
  ];

  return (
    <DocPage
      title={`Batch ${t.batch}`}
      subtitle={[t.item.itemName, unit, record?.expiryDate ? `expires ${formatDate(record.expiryDate)}` : null].filter(Boolean).join(" · ")}
      indicator={<Badge colorScheme={badgeColor} variant="subtle" textTransform="none" px={2} borderRadius="md" data-testid="trace-batch-status">{badgeText}</Badge>}
      primaryAction={hasPermission("grn_qc") && (!record || record.status === "usable") && totals.now > 0 ? { label: "Put on Quality Hold", onClick: () => setHolding(true), testId: "trace-hold" } : undefined}
      secondaryAction={{ label: "New search", onClick: () => navigate(TRACE) }}
      notice={notice}
      tabs={tabs}
      sideBelow={<DocLink to={`/admin/inventory/stock/item/${t.item.itemType}/${encodeURIComponent(t.item._id)}`}>{t.item.itemName}: its stock page</DocLink>}
    >
      <QualityHoldDialog isOpen={holding} onClose={() => setHolding(false)} item={{ _id: t.item._id, itemName: t.item.itemName }} batch={t.batch} />
    </DocPage>
  );
}

/**
 * Batch Trace (gap 2 of the inventory fit-gap, 2026-11-03; SAP batch where-used / Dynamics 365 batch tracing):
 *   ?q=…                       search: our batch, the supplier's batch on a GRN, a GRN number, a Job Card number
 *   ?itemType=&ref=&batch=     one batch: came from, went to, now, the batches made from it or it was made from, its movements
 *   ?job=<id>                  backward from a job: the batches its MRs were issued and where each came from
 * Read only; what it shows is limited to the plants where the user may see stock.
 */
export default function BatchTracePage() {
  const [params] = useSearchParams();
  const job = params.get("job");
  const batch = params.get("batch");
  if (job) return <JobTrace jobId={job} />;
  if (batch) return <BatchTrace itemType={params.get("itemType") || ""} refId={params.get("ref") || ""} batch={batch} />;
  return <TraceSearch />;
}
