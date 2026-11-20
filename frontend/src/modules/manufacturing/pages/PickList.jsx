import { useCallback, useEffect, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { Helmet } from "react-helmet";
import { Box, Flex, Skeleton, Text } from "@chakra-ui/react";
import apiClient from "../../../api/client";
import { usePermission } from "../../../hooks/usePermission";
import useCustomToast from "../../../hooks/useCustomToast";
import { getErrorMessage } from "../../../api/query/queryClient";
import { openPdf } from "../../../shared/doc/openPdf";
import { formatDate, formatNumber } from "../../../shared/doc/format.js";
import LoadProblem from "../../../shared/doc/LoadProblem";
import { ErpCard, ErpGrid, ErpHeadline, ErpPageHead, ErpSection, ErpSidebar, IndicatorPill } from "../../../shared/erp";

/**
 * A job's Pick List (backend/docs/erpnext-gap-review.md Q3; ERPNext: Pick List for Material Transfer for Manufacture,
 * Get Item Locations): what its MRs still have to issue, where to pick each from (the bin and batch the Material Issue
 * will take: earliest expiry, then the oldest), sorted by bin for the store's walk; what is short. Printed for the
 * store. Its one button opens the job's draft Material Issue (owner 2026-11-17: the Work Order's Send for material
 * issue made it; one way to the step, a new issue is never made here). Reached from that draft's page (Actions › Pick List)
 */
export default function PickList() {
  const { id } = useParams();
  const navigate = useNavigate();
  const { hasPermission } = usePermission();
  const { showError } = useCustomToast();
  const [data, setData] = useState(null);
  const [failed, setFailed] = useState(false);
  // The MR's draft Material Issue (Send for material issue made it): the button opens it, never a second one
  const [draft, setDraft] = useState(null);
  const read = useCallback(() => {
    apiClient.get(`/production-jobs/${id}/pick-list`).then((res) => { setData(res.data); setFailed(false); }).catch((e) => setFailed(e || true));
  }, [id]);
  useEffect(() => { read(); }, [read]);
  const mainMrId = data?.mrs?.[0] ? (data.mrs[0]._id ?? data.mrs[0].id) : null;
  useEffect(() => {
    setDraft(null);
    if (!mainMrId) return undefined;
    let live = true;
    apiClient.get(`/inventory/material-issue?materialRequisition=${mainMrId}&issueStatus=draft&limit=1`)
      .then((res) => { if (live) setDraft(res.data?.data?.[0] ?? null); }).catch(() => {});
    return () => { live = false; };
  }, [mainMrId]);
  const mayIssue = hasPermission(draft ? "materialIssue_update" : "materialIssue_create");
  if (failed && !data) return <LoadProblem what="the job's Pick List" error={failed === true ? null : failed} onRetry={read} p={6} />;
  if (!data) return <Box p={6}><Skeleton h="200px" /></Box>;
  const jobId = data.job._id ?? data.job.id;
  const toPick = data.walk.length;
  const short = data.short ?? [];
  const mainMr = data.mrs[0];
  return (
    <Box bg="bg.subtle" minH="100%" data-testid="pick-list">
      <Helmet><title>{`Pick List ${data.job.number} | Parthoffset`}</title></Helmet>
      <ErpPageHead title={`Pick List · ${data.job.number}`} indicator={<IndicatorPill type="job" doc={data.job} />}
        subtitle={`For the store, ${formatDate(data.today)}: where each of the job's materials is picked from`}
        primary={mayIssue && mainMr && toPick && draft ? { label: `Open ${draft.issueNumber}`, onClick: () => navigate(`/admin/inventory/material-issue/edit/${draft._id ?? draft.id}`) } : undefined} secondary={[{ label: "Print", onClick: () => openPdf(`/production-jobs/${id}/pick-list/pdf`, `Pick-List-${data.job.number}.pdf`).catch((e) => showError("Not printed", getErrorMessage(e, "Could not make the PDF"))) }]} />
      <Flex gap={6} px={{ base: 3, md: 5 }} py={4} direction={{ base: "column", lg: "row" }} align="start">
        <ErpSidebar side="right" testId="pick-sidebar" groups={[
          { label: "Job", items: [{ label: data.job.number, sub: "Work Order", status: { type: "job", doc: data.job }, to: `/admin/manufacturing/jobs/${jobId}` }] },
          { label: "Its MRs", items: data.mrs.map((m) => ({ key: m._id ?? m.id, label: m.number, sub: `${m.lines.length} ${m.lines.length === 1 ? "line" : "lines"} to issue`, to: `/admin/inventory/material-requisition/${m._id ?? m.id}` })), empty: "Nothing left to issue" },
        ]} />
        <Box flex="1" minW={0} w="100%">
          <ErpCard mb={4} p={{ base: 3, md: 5 }}>
            <ErpHeadline color={!toPick && !short.length ? "green" : short.length ? "orange" : "blue"} testId="pick-headline">
              {!toPick && !short.length ? "Everything its MRs ask is issued: nothing to pick."
                : `${formatNumber(toPick)} ${toPick === 1 ? "pick" : "picks"} in ${formatNumber(new Set(data.walk.map((w) => w.locationName)).size)} ${new Set(data.walk.map((w) => w.locationName)).size === 1 ? "bin" : "bins"}${short.length ? `; short of ${short.map((s) => `${formatNumber(s.short)} ${s.uom} ${s.itemName}`).join(", ")}: it waits for its stock` : ""}.`}
            </ErpHeadline>
          </ErpCard>
          <ErpCard>
            <ErpSection title="Pick, bin by bin">
              <ErpGrid testId="pick-walk" rows={data.walk} rowKey={(w, i) => `${w.locationName}-${w.itemName}-${w.batch}-${i}`} empty="Nothing to pick" columns={[
                { key: "bin", label: "Bin", render: (w) => <Text fontSize="sm" fontWeight="medium">{w.locationName}</Text> },
                { key: "item", label: "Item", render: (w) => <><Text fontSize="sm">{w.itemName}</Text><Text fontSize="xs" color="fg.subtle">{`${w.mrNumber} · line ${w.lineNo}`}</Text></> },
                { key: "batch", label: "Batch", render: (w) => w.batch || "—" },
                { key: "quantity", label: "To pick", isNumeric: true, render: (w) => `${formatNumber(w.quantity)} ${w.uom}` },
                { key: "picked", label: "Picked", render: () => <Box borderBottom="1px solid" borderColor="border.strong" minW="5rem" h="1.25rem" /> },
              ]} />
            </ErpSection>
            {short.length > 0 && (
              <ErpSection title="Short">
                <ErpGrid testId="pick-short" rows={short} rowKey={(s) => `${s.mrNumber}-${s.lineNo}`} columns={[
                  { key: "item", label: "Item", render: (s) => `${s.itemName} (${s.mrNumber} · line ${s.lineNo})` },
                  { key: "short", label: "Not in stock", isNumeric: true, render: (s) => `${formatNumber(s.short)} ${s.uom}` },
                ]} />
              </ErpSection>
            )}
            <Box px={5} py={4} fontSize="xs" color="fg.subtle" borderTop="1px solid" borderColor="border.default">Picked by ____________________ · Checked by ____________________</Box>
          </ErpCard>
        </Box>
      </Flex>
    </Box>
  );
}
