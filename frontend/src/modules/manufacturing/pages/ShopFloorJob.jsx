import { useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { Helmet } from "react-helmet";
import { Box, Button, ButtonGroup, Flex, Text } from "@chakra-ui/react";
import { usePermission } from "../../../hooks/usePermission";
import DocLoading from "../../../shared/doc/DocLoading";
import DocNotFound from "../../../shared/doc/DocNotFound";
import { useDocAction, useFlowDoc } from "../../../shared/doc/useFlowDoc";
import apiClient from "../../../api/client";
import { OutwardDialog, RunAtDialog } from "../components/OutwardParts";
import { formatNumber } from "../../../shared/doc/format.js";
import { ErpCard, ErpFields, ErpGrid, ErpHeadline, ErpPageHead, ErpSection, ErpSidebar, IndicatorPill } from "../../../shared/erp";
import { Progress } from "./ShopFloor";
import ShopFloorBoard from "./ShopFloorBoard";
import ProcessStatuses from "../components/ProcessStatuses";

/** Each operation's state (owner 2026-11-21): its pill's words and colour; the unlocked ones open */
const LANE = {
  done: ["Done", "green"], running: ["Running", "orange"], on_hold: ["On hold", "blue"], qc: ["Waiting for QC", "yellow"], qc_rejected: ["QC rejected", "red"], started: ["Started", "blue"],
  ready: ["Ready", "blue"], waiting: ["Waiting", "gray"], cancelled: ["Cancelled", "gray"],
};
const UNLOCKED = ["ready", "started", "running", "on_hold", "qc", "qc_rejected"];
const HEADLINE = { running: "orange", on_hold: "blue", qc: "yellow", qc_rejected: "red", started: "blue", ready: "blue", waiting: "yellow", done: "green" };
const idOf = (x) => x._id ?? x.id;
const words = (s) => String(s ?? "").replace(/_/g, " ");
// The operations shown as the board or the list (owner 2026-12-02: the board first): the viewer's last choice, kept in
// this browser only (a private window starts with the board)
const VIEW_KEY = "shopFloorJob.view";
const savedView = () => { try { return window.localStorage.getItem(VIEW_KEY) === "list" ? "list" : "board"; } catch { return "board"; } };
const keepView = (v) => { try { window.localStorage.setItem(VIEW_KEY, v); } catch { /* not kept: the board next time */ } };

/**
 * A job on the Shop Floor (owner 2026-11-21: the job card's inner page after Issue Material): where it is now and its
 * operations done; its operations in the planned order, each with its machine, operator, state and what it gave. An
 * operation opens (its machine console: Start, Pause with why, Resume, Complete, Report downtime) once the step before
 * gave some of its output and its own material and tools are here; the others say what they wait for. On the right what
 * it is linked to: its Work Order, Material Issues, downtime, job work and receipts
 */
export default function ShopFloorJob() {
  const { id } = useParams();
  const navigate = useNavigate();
  const { hasPermission } = usePermission();
  const { doc: job, error: failed, reload } = useFlowDoc(`/production-jobs/${id}`);
  const [view, setView] = useState(savedView);
  // In house / Outward (owner 2026-12-03): asked here, when a Ready card is opened from the job's operations, never on
  // the Operation Card page; In house opens it, Outward makes its draft Subcontracting Order
  const [asking, setAsking] = useState(null);
  const { busy, act } = useDocAction();
  const choose = (v) => { setView(v); keepView(v); };

  if (failed) return <DocNotFound name="Job" backTo="/admin/manufacturing/shop-floor" backLabel="Back to Shop Floor" error={failed} onRetry={reload} />;
  if (!job) return <DocLoading name="job" />;

  const lane = job.lane ?? [];
  const sum = job.laneSummary ?? { done: 0, total: 0, nowAt: null, nowState: null };
  const mayRun = hasPermission("jobcardgenerate_update");
  const products = [...new Set(job.products.map((p) => p.productName))].join(", ");
  const conn = job.connections ?? {};
  const headline = job.status === "stopped" ? { color: "red", text: `Stopped${job.stopped?.reason ? `: ${job.stopped.reason}` : ""}. Re-open it on its Work Order to go on.` }
    : job.status === "not_started" ? { color: "orange", text: "Its material is not issued yet (Issue Material): no operation starts before." }
      : job.status === "open" ? { color: "gray", text: "Not sent to production yet (Work Orders)." }
        // Every step done: "Operations done 5 of 5" says it (ERP deep dive 2026-12-22: not "Now at All steps done.")
        : sum.nowAt && sum.nowState !== "done" ? { color: HEADLINE[sum.nowState] ?? "blue", text: `Now at ${sum.nowAt}.` } : null;
  // Like inventory (owner 2026-12-14): where the job goes on is one button on top. Not issued yet: its draft Material
  // Issue; every step done (or not sent, or stopped): its Work Order (Send to Production Receipt, Send for material issue, Re-open)
  const draftIssue = (conn.issues ?? []).find((i) => i.status === "draft");
  const allDone = sum.total > 0 && sum.done >= sum.total;
  const nextStep = job.status === "not_started" && draftIssue ? { label: `Open ${draftIssue.number}`, onClick: () => navigate(`/admin/inventory/material-issue/edit/${idOf(draftIssue)}`) }
    : ["open", "stopped", "not_started", "completed"].includes(job.status) || (job.status === "in_process" && allDone) ? { label: "Open Work Order", onClick: () => navigate(`/admin/manufacturing/jobs/edit/${id}`) } : undefined;
  const goTo = (o) => navigate(`/admin/manufacturing/operation-cards/${mayRun ? "edit/" : ""}${idOf(o)}`);
  const open = async (o) => {
    if (!mayRun) { goTo(o); return; }
    let card = null;
    try { card = (await apiClient.get(`/operation-cards/${idOf(o)}`))?.data ?? null; } catch { card = null; }
    // Process Master › In house or outward: In house never asks, At a job worker goes straight to the job worker; else it asks once
    if (card?.askRunAt && card.execution === "internal") {
      try { await apiClient.post(`/operation-cards/${idOf(card)}/in-house`, {}); } catch { /* the card page shows why */ }
      goTo(o);
    } else if (card?.askRunAt && card.execution === "external") setAsking({ card, step: "outward" });
    else if (card?.askRunAt) setAsking({ card, step: "choose" });
    else goTo(o);
  };
  // A card on the board opens its operation card: to work on it when it may be worked on, else to see it
  const openCard = (o) => (mayRun && (UNLOCKED.includes(o.state) || o.status === "work_in_progress") ? open(o) : navigate(`/admin/manufacturing/operation-cards/${idOf(o)}`));

  return (
    <Box bg="white" minH="100%">
      <Helmet><title>{`${job.number} · Shop Floor | Parthoffset`}</title></Helmet>
      <ErpPageHead
        title={job.number}
        indicator={<span data-testid="floor-job-status"><IndicatorPill type="job" doc={job} /></span>}
        subtitle={[job.customers.join(", "), products].filter(Boolean).join(" · ")}
        primary={nextStep}
      />
      <Flex px={{ base: 3, md: 5 }} py={4} gap={5} direction={{ base: "column", lg: "row" }} align="flex-start">
        <Box flex="1" minW={0} maxW="1200px">
          <ErpCard mb={4} p={{ base: 3, md: 5 }} testId="floor-job-dashboard">
            <Flex justify="space-between" align="center" gap={4} wrap="wrap">
              <Box>
                <Text fontSize="xs" fontWeight="semibold" color="#4C585B">Operations done</Text>
                <Box mt={1} w="16rem"><Progress done={sum.done} total={sum.total} testId="floor-job-progress" /></Box>
              </Box>
              <Box textAlign={{ base: "left", md: "right" }}>
                <Text fontSize="xs" fontWeight="semibold" color="#4C585B">Finished pieces</Text>
                <Text fontSize="sm" color="fg.heading">{`${formatNumber(job.received ?? 0)} of ${formatNumber(job.pieces)} pcs received`}</Text>
              </Box>
            </Flex>
            {headline && <Box mt={4}><ErpHeadline color={headline.color} testId="floor-job-headline">{headline.text}</ErpHeadline></Box>}
          </ErpCard>

          <ErpCard mb={4} testId="job-operations">
            <ErpSection title="Operations" right={lane.length ? (
              <ButtonGroup size="xs" isAttached variant="outline" data-testid="floor-view-switch">
                <Button onClick={() => choose("board")} isActive={view === "board"} data-testid="floor-view-board">Board</Button>
                <Button onClick={() => choose("list")} isActive={view === "list"} data-testid="floor-view-list">List</Button>
              </ButtonGroup>
            ) : null}>
              {view === "board" && lane.length ? <ShopFloorBoard lane={lane} products={job.products} onOpen={openCard} /> : (
              <ErpGrid rows={lane} rowKey={idOf} rowTestId={(o) => `lane-${o.number}`} empty="No operations yet: they are made when the job is sent to production." columns={[
                { key: "label", label: "Operation", render: (o) => (
                  <Box>
                    <Text as="span" fontWeight="medium" color={o.state === "waiting" || o.state === "cancelled" ? "fg.subtle" : "fg.heading"}>{o.label}</Text>
                    {/* The final flow (owner 2026-12-14): its production, QC and transfer statuses */}
                    {o.statuses && <Box mt={1}><ProcessStatuses statuses={o.statuses} size="xs" testId={`lane-statuses-${o.number}`} /></Box>}
                  </Box>
                ) },
                { key: "machine", label: "Machine", render: (o) => (o.outside ? "Outside" : o.machineName || "-") },
                { key: "operator", label: "Operator", render: (o) => o.operatorName || "-" },
                { key: "state", label: "State", render: (o) => { const [label, color] = LANE[o.state] ?? [o.state, "gray"]; return <span data-state={o.state}><IndicatorPill label={label} color={color} /></span>; } },
                { key: "done", label: "Gave / planned", isNumeric: true, render: (o) => `${formatNumber(o.given ?? o.good)} / ${formatNumber(o.plannedOut)} ${o.unitOut ?? ""}` },
                { key: "reason", label: "", render: (o) => (o.reason ? <Text as="span" fontSize="xs" color={o.state === "waiting" ? "indicator.orange.fg" : "fg.muted"} data-testid="lane-reason">{o.reason}</Text> : "") },
                // A started step stays openable while it waits (owner 2026-12-02: its final entry is made there)
                { key: "open", label: "", render: (o) => (UNLOCKED.includes(o.state) || o.status === "work_in_progress"
                  ? <Text as="button" type="button" fontSize="sm" fontWeight="semibold" color="fg.link" onClick={() => open(o)} data-testid="lane-open">Open</Text>
                  : o.state === "done" ? <Text as="button" type="button" fontSize="sm" color="fg.muted" onClick={() => navigate(`/admin/manufacturing/operation-cards/${idOf(o)}`)} data-testid="lane-view">View</Text> : "") },
              ]} />
              )}
            </ErpSection>
          </ErpCard>

          <ErpCard>
            <ErpSection title="The job">
              <ErpFields columns={[
                [
                  { label: "Customer", value: job.customers.join(", ") },
                  { label: "Product", value: products },
                  { label: "Press", value: job.press },
                ],
                [
                  { label: "Pieces to make", value: `${formatNumber(job.pieces)} Pcs` },
                  { label: "Good sheets", value: formatNumber(job.sheets) },
                  { label: "Paper", value: job.paperName },
                ],
              ]} />
            </ErpSection>
          </ErpCard>
        </Box>
        <ErpSidebar side="right" testId="floor-job-connections" groups={[
          { label: "Work Order", items: [{ key: "wo", label: job.number, sub: words(job.status), to: `/admin/manufacturing/jobs/${id}` }] },
          { label: "Material Issues", empty: "None yet", items: (conn.issues ?? []).filter((i) => i.status !== "cancelled").map((i) => ({ key: idOf(i), label: i.number, sub: words(i.status), to: `/admin/inventory/material-issue/${idOf(i)}` })) },
          { label: "Downtime", empty: "None", items: (conn.downtime ?? []).map((d) => ({ key: idOf(d), label: d.number, sub: d.status === "running" ? "down now" : words(d.status), to: `/admin/manufacturing/downtime/${idOf(d)}` })) },
          { label: "Job Work", items: (conn.challans ?? []).map((c) => ({ key: idOf(c), label: c.number, sub: words(c.status), to: `/admin/manufacturing/job-work/${idOf(c)}` })) },
          { label: "Receipts", items: (conn.receipts ?? []).map((r) => ({ key: idOf(r), label: r.number, sub: words(r.status), to: `/admin/manufacturing/receipts/${idOf(r)}` })) },
        ]} />
      </Flex>
      {asking?.step === "choose" && (
        <RunAtDialog card={asking.card} busy={busy} onClose={() => setAsking(null)} onOutward={() => setAsking({ ...asking, step: "outward" })}
          onInHouse={async () => {
            if (await act(() => apiClient.post(`/operation-cards/${idOf(asking.card)}/in-house`, {}), { title: "In house", message: `${asking.card.number} runs in the plant` }, "Not saved")) { setAsking(null); goTo(asking.card); }
          }} />
      )}
      {asking?.step === "outward" && (
        <OutwardDialog card={asking.card} busy={busy} onClose={() => setAsking(null)} onSubmit={async (body) => {
          const made = await act(() => apiClient.post(`/subcontracting-order/outward/${idOf(asking.card)}`, body), { title: "Subcontracting Order", message: "A draft order is made: check it and Submit" }, "Not made");
          if (made?.data) { setAsking(null); navigate(`/admin/manufacturing/subcontracting-order/edit/${idOf(made.data)}`); }
        }} />
      )}
    </Box>
  );
}
