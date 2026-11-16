import { useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { Helmet } from "react-helmet";
import { useQuery } from "@tanstack/react-query";
import { Box, Button, Flex, Icon, Input, InputGroup, InputLeftElement, Text } from "@chakra-ui/react";
import { BiSearchAlt } from "react-icons/bi";
import apiClient from "../../../api/client";
import { usePermission } from "../../../hooks/usePermission";
import { useDocAction } from "../../../shared/doc/useFlowDoc";
import { formatDate, formatNumber } from "../../../shared/doc/format.js";
import { useDebounce } from "../../../hooks/useDebounce";
import { ErpCard, ErpGrid, ErpPageHead, ErpStatusFilter, IndicatorPill } from "../../../shared/erp";
import QualityCheckDialog from "../components/QualityCheckDialog";

/**
 * FG Quality Checks (backend/docs/manufacturing-erp-flow.md F6; ERPNext: the Quality Inspection list): the receipts whose
 * pieces wait for their check, each with Inspect; and the checks made, each opening its page
 */
export default function FgQualityChecks() {
  const navigate = useNavigate();
  const { hasPermission } = usePermission();
  const [params, setParams] = useSearchParams();
  const view = params.get("view") === "checked" ? "checked" : "waiting";
  const [typed, setTyped] = useState("");
  const q = useDebounce(typed.trim(), 300);
  const list = useQuery({ queryKey: ["fg-quality-checks", q], queryFn: async () => (await apiClient.get(`/fg-quality-checks${q ? `?q=${encodeURIComponent(q)}` : ""}`))?.data ?? null });
  const { busy, act } = useDocAction();
  const [inspecting, setInspecting] = useState(null);
  const waiting = list.data?.waiting ?? [];
  const checks = list.data?.checks ?? [];
  const decide = async (body) => {
    const done = await act(() => apiClient.post(`/fg-quality-checks/receipt/${inspecting}`, body), "Decision saved", "Not saved");
    if (done) { setInspecting(null); list.refetch(); navigate(`/admin/manufacturing/quality/${done.data?._id ?? done._id}`); }
  };
  return (
    <Box bg="bg.subtle" minH="100%" data-testid="fg-quality-list">
      <Helmet><title>FG Quality Checks | Parthoffset</title></Helmet>
      <ErpPageHead title="FG Quality Checks" subtitle="Finished pieces waiting for their check, and the checks made" more={[{ label: "QC Check Lists", onClick: () => navigate("/admin/manufacturing/qc-check-lists") }, { label: "Production Jobs", onClick: () => navigate("/admin/manufacturing/jobs") }, { label: "Reload", onClick: () => list.refetch() }]} />
      <Flex gap={6} px={{ base: 3, md: 5 }} py={4} direction={{ base: "column", lg: "row" }} align="start">
        <ErpCard flex="1" minW={0} w="100%" p={4}>
          <Flex gap={3} align="center" wrap="wrap" mb={3}>
            <InputGroup size="sm" w={{ base: "100%", md: "20rem" }}>
              <InputLeftElement pointerEvents="none" color="fg.subtle"><Icon as={BiSearchAlt} /></InputLeftElement>
              <Input placeholder="Receipt, check or job" aria-label="Search quality checks" value={typed} onChange={(e) => setTyped(e.target.value)} />
            </InputGroup>
            <ErpStatusFilter testId="qc-view" label="View" items={[
              { key: "waiting", label: "To inspect", count: waiting.length, active: view === "waiting", onClick: () => setParams({}), testId: "qc-view-waiting" },
              { key: "checked", label: "Checked", count: checks.length, active: view === "checked", onClick: () => setParams({ view: "checked" }), testId: "qc-view-checked" },
            ]} />
          </Flex>
          {view === "waiting" ? (
            <ErpGrid testId="qc-waiting" rows={waiting} rowTestId={(r) => `qc-waiting-${r.number}`} empty="Nothing waiting: every receipt is inspected" columns={[
              { key: "number", label: "Production Receipt", render: (r) => <Text as="span" fontWeight="medium">{r.number}</Text> },
              { key: "jobNumber", label: "Job" }, { key: "receiptDate", label: "Received", render: (r) => formatDate(r.receiptDate) },
              { key: "pieces", label: "Pieces", isNumeric: true, render: (r) => formatNumber(r.pieces) },
              { key: "act", label: "", render: (r) => hasPermission("jobcardgenerate_update") && <Button size="xs" variant="primary" onClick={() => setInspecting(r._id)}>Inspect</Button> },
            ]} />
          ) : (
            <ErpGrid testId="qc-checked" rows={checks} rowTestId={(r) => `qc-row-${r.number}`} onRowClick={(r) => navigate(`/admin/manufacturing/quality/${r._id}`)} empty="No check yet" columns={[
              { key: "number", label: "Check", render: (r) => <Text as="span" fontWeight="medium">{r.number}</Text> },
              { key: "status", label: "Status", render: (r) => <IndicatorPill type="fgQualityCheck" doc={r} /> },
              { key: "jobNumber", label: "Job" }, { key: "inspectionDate", label: "Inspected", render: (r) => formatDate(r.inspectionDate) },
              { key: "accepted", label: "Accepted", isNumeric: true, render: (r) => formatNumber(r.accepted) },
              { key: "rejected", label: "Rejected", isNumeric: true, render: (r) => formatNumber(r.rejected) },
            ]} />
          )}
        </ErpCard>
      </Flex>
      <QualityCheckDialog isOpen={!!inspecting} onClose={() => setInspecting(null)} receiptId={inspecting} onSave={decide} busy={busy} />
    </Box>
  );
}
