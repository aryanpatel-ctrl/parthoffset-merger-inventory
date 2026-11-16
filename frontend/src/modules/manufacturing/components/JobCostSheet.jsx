import { useQuery } from "@tanstack/react-query";
import { Box, Grid, Skeleton, Text } from "@chakra-ui/react";
import apiClient from "../../../api/client";
import { formatMoney, formatNumber } from "../../../shared/doc/format.js";
import LoadProblem from "../../../shared/doc/LoadProblem";
import { ErpGrid, ErpSection } from "../../../shared/erp";

/** A variance: dearer than planned in red, cheaper in green, none plain */
function Variance({ value, money = true }) {
  if (!value) return <Text as="span" color="fg.subtle">{money ? formatMoney(0) : "0"}</Text>;
  return <Text as="span" color={value > 0 ? "indicator.red.fg" : "indicator.green.fg"}>{`${value > 0 ? "+" : "−"}${money ? formatMoney(Math.abs(value)) : formatNumber(Math.abs(value))}`}</Text>;
}

/** One figure: planned, actual and the variance */
function Compare({ label, planned, actual, variance, done, testId }) {
  return (
    <Box data-testid={testId}>
      <Text fontSize="xs" color="fg.subtle">{label}</Text>
      <Text fontSize="lg" fontWeight="semibold" color="fg.heading">{formatMoney(actual)}</Text>
      <Text fontSize="xs" color="fg.muted">{`planned ${formatMoney(planned)}`}{done ? <> · <Variance value={variance} /></> : " · so far"}</Text>
    </Box>
  );
}

const RATE_FROM = { stock: "stock rate", standard: "standard rate", none: "no rate" };

/**
 * A job's cost sheet (manufacturing F10; ERPNext: the Work Order's costing): planned at its submit against actual so far
 * (the material it used, at the value it left with, and the time entered at each step's machine rate), and the variance
 */
export default function JobCostSheet({ jobId, jobStatus }) {
  const { data: c, isLoading, isError, error, refetch } = useQuery({ queryKey: ["job-cost", jobId], queryFn: async () => (await apiClient.get(`/production-jobs/${jobId}/cost`))?.data ?? null });
  if (isLoading) return <Box px={5} py={4}><Skeleton h="120px" /></Box>;
  if (isError || !c) return <LoadProblem what="its cost" error={error} onRetry={() => refetch()} px={5} py={4} />;
  // A variance means something once the job is done: before, the actual is only what it used so far
  const done = ["completed", "closed"].includes(jobStatus);
  return (
    <Box data-testid="job-cost">
      <ErpSection title="Cost" right={<Text fontSize="xs" color="fg.subtle">{`${c.estimated ? "Planned as it stands now (not submitted yet)" : "Planned at its submit"}${done ? "" : "; actual so far, the variance once it completes"}`}</Text>}>
        <Grid templateColumns={{ base: "1fr 1fr", md: "repeat(4, 1fr)" }} gap={6}>
          <Compare label="Material" planned={c.planned.material} actual={c.actual.material} variance={c.variance.material} done={done} testId="cost-material" />
          <Compare label="Machine and labour" planned={c.planned.operating} actual={c.actual.operating} variance={c.variance.operating} done={done} testId="cost-operating" />
          <Compare label="Total" planned={c.planned.total} actual={c.actual.total} variance={c.variance.total} done={done} testId="cost-total" />
          <Box data-testid="cost-per-piece">
            <Text fontSize="xs" color="fg.subtle">Per piece</Text>
            <Text fontSize="lg" fontWeight="semibold" color="fg.heading">{c.actual.pieces ? formatMoney(c.actual.perPiece) : "—"}</Text>
            <Text fontSize="xs" color="fg.muted">{`planned ${formatMoney(c.planned.perPiece)} for ${formatNumber(c.planned.pieces)} · ${formatNumber(c.actual.pieces)} received`}</Text>
            {c.actual.scrapPosted > 0 && <Text fontSize="xs" color="fg.muted" data-testid="cost-scrap">{`Scrap ${formatMoney(c.actual.scrapPosted)} to the yard, ${formatMoney(c.actual.scrap)} off so far`}</Text>}
          </Box>
        </Grid>
      </ErpSection>
      <ErpSection title="Material">
        <ErpGrid testId="cost-materials" rows={c.materials} rowKey={(m) => m.itemId ?? m._id} empty="No material planned or used" columns={[
          { key: "item", label: "Item", render: (m) => <><Text fontSize="sm">{m.itemName}</Text><Text fontSize="xs" color="fg.subtle">{`${formatMoney(m.planned.rate)} / ${m.uom} (${RATE_FROM[m.planned.rateFrom] ?? ""})`}</Text></> },
          { key: "planned", label: "Planned", isNumeric: true, render: (m) => `${formatNumber(m.planned.quantity)} ${m.uom}` },
          { key: "issued", label: "Issued", isNumeric: true, render: (m) => (m.issued ? formatNumber(m.issued) : "") },
          { key: "returned", label: "Returned", isNumeric: true, render: (m) => (m.returned ? formatNumber(m.returned) : "") },
          { key: "inWip", label: "In WIP", isNumeric: true, render: (m) => (m.inWip ? formatNumber(m.inWip) : "") },
          { key: "used", label: "Used", isNumeric: true, render: (m) => `${formatNumber(m.actual.quantity)}${m.atSteps ? ` (${formatNumber(m.atSteps)} at steps)` : ""}` },
          { key: "plannedValue", label: "Planned value", isNumeric: true, render: (m) => formatMoney(m.planned.value) },
          { key: "value", label: "Actual value", isNumeric: true, render: (m) => formatMoney(m.actual.value) },
          { key: "variance", label: "Variance", isNumeric: true, render: (m) => (done ? <Variance value={m.variance.value} /> : <Text as="span" color="fg.subtle">—</Text>) },
        ]} />
      </ErpSection>
      <ErpSection title="Operations">
        <ErpGrid testId="cost-operations" rows={c.operations} rowKey={(o) => o.seq} empty="Its steps are planned at its submit" columns={[
          { key: "label", label: "Operation", render: (o) => `${o.seq}. ${o.label}` },
          { key: "machine", label: "Workstation", render: (o) => o.machineName || "—" },
          { key: "good", label: "Good", isNumeric: true, render: (o) => (o.good ? formatNumber(o.good) : "") },
          { key: "waste", label: "Waste", isNumeric: true, render: (o) => (o.waste ? formatNumber(o.waste) : "") },
          { key: "pm", label: "Planned min", isNumeric: true, render: (o) => formatNumber(o.planned.minutes) },
          { key: "am", label: "Actual min", isNumeric: true, render: (o) => formatNumber(o.actual.minutes) },
          { key: "pv", label: "Planned cost", isNumeric: true, render: (o) => formatMoney(o.planned.value) },
          { key: "av", label: "Actual cost", isNumeric: true, render: (o) => formatMoney(o.actual.value) },
          { key: "variance", label: "Variance", isNumeric: true, render: (o) => (done ? <Variance value={o.variance.value} /> : <Text as="span" color="fg.subtle">—</Text>) },
        ]} />
      </ErpSection>
    </Box>
  );
}
