import { useCallback, useEffect, useState } from "react";
import { Link as RouterLink, useNavigate } from "react-router-dom";
import { Helmet } from "react-helmet";
import { Box, Button, Flex, Input, Link, Text } from "@chakra-ui/react";
import apiClient from "../../../api/client";
import { usePermission } from "../../../hooks/usePermission";
import LoadProblem from "../../../shared/doc/LoadProblem";
import { useDocAction } from "../../../shared/doc/useFlowDoc";
import { formatDate, formatNumber } from "../../../shared/doc/format.js";
import { ErpCard, ErpGrid, ErpPageHead } from "../../../shared/erp";
import JobWorkQc from "../components/JobWorkQc";

const idOf = (v) => (v && typeof v === "object" ? v._id ?? v.id : v) || "";

/**
 * Manufacturing › 5 Finish & Quality › Job Work QC (owner 2026-12-04: the receipt only counts; QC decides). Everything
 * back from job workers and not checked yet, oldest first, each with its Quality check: passed pieces go on to the next
 * step, rejected go back for rework or are waste. The same form as on the Subcontracting Order and the Operation Card
 */
export default function JobWorkQcList() {
  const { hasPermission } = usePermission();
  const mayCheck = hasPermission("jobcardgenerate_update");
  // Return QC is QC's work (owner 2026-12-15): who decides in-process QC checks here too; the Rejection Note stays production's
  const mayQc = mayCheck || hasPermission("processQc_decide");
  const [rows, setRows] = useState(null);
  const [failed, setFailed] = useState(null);
  const [q, setQ] = useState("");
  const [checking, setChecking] = useState(null);
  const [held, setHeld] = useState(null);
  const navigate = useNavigate();
  const { busy, act } = useDocAction();
  const load = useCallback(() => {
    setFailed(null);
    apiClient.get("/subcontracting-receipt/waiting-qc").then((res) => setRows(res.data ?? [])).catch((e) => { setFailed(e); setRows((r) => r ?? []); });
    apiClient.get("/rejection-note/waiting").then((res) => setHeld(res.data ?? [])).catch((e) => { setFailed(e); setHeld((r) => r ?? []); });
  }, []);
  // Create Rejection Note (owner 2026-12-04): a draft for the rejected pieces, opened to decide them
  const createNote = async (x) => {
    // In house (owner 2026-12-13): an in-process check's rejected
    const made = await act(() => apiClient.post(x.checkId ? `/rejection-note/from-check/${idOf(x.checkId)}` : `/rejection-note/from-inward/${idOf(x.challanId)}/${x.inwardNo}`, {}), { title: "Rejection Note", message: "A draft is made: decide rework, scrap or waste, then Submit" }, "Not made");
    if (made?.data) navigate(`/admin/manufacturing/rejection-note/edit/${made.data._id}`);
  };
  useEffect(load, [load]);
  const has = (x) => !q.trim() || [x.challanNumber, x.receiptNumber, x.scoNumber, x.supplierName, x.jobNumber, x.opcNumber, x.operation].join(" ").toLowerCase().includes(q.trim().toLowerCase());
  const shown = (rows ?? []).filter(has);
  const heldShown = (held ?? []).filter(has);
  const linkTo = (to, text) => (text ? <Link as={RouterLink} to={to} color="fg.link" onClick={(e) => e.stopPropagation()}>{text}</Link> : "-");
  return (
    <Box bg="white" minH="100%" data-testid="jw-qc-list">
      <Helmet><title>Job Work QC | Parthoffset</title></Helmet>
      <ErpPageHead listPage title="Job Work QC" subtitle="What came back from job workers and waits for its Quality check: pass it on, or reject it for rework or waste" />
      <Box px={{ base: 3, md: 5 }} py={4}>
        {failed && <LoadProblem what="the job work waiting for QC" error={failed} onRetry={load} />}
        <ErpCard p={4}>
          <Flex mb={3} gap={3} wrap="wrap" align="center">
            <Input size="sm" w="18rem" placeholder="Receipt, order, job worker, job" aria-label="Search job work QC" value={q} onChange={(e) => setQ(e.target.value)} />
            {rows && <Text fontSize="sm" color="fg.subtle">{`${shown.length} waiting for QC · ${heldShown.length} waiting for a decision`}</Text>}
          </Flex>
          <Text fontSize="sm" fontWeight="700" color="fg.heading" mb={2}>Waiting for the Quality check</Text>
          {!rows ? <Text fontSize="sm">Loading…</Text> : (
            <ErpGrid testId="jw-qc-rows" rows={shown} rowKey={(x) => `${idOf(x.challanId)}-${x.inwardNo}`} empty="Nothing waits for QC: everything back from job workers is checked" columns={[
              { key: "date", label: "Received on", render: (x) => formatDate(x.inwardDate) },
              { key: "receipt", label: "Receipt", render: (x) => linkTo(`/admin/manufacturing/subcontracting-receipt/${idOf(x.receiptId)}`, x.receiptNumber) },
              { key: "supplier", label: "Job Worker", render: (x) => <Text as="span" noOfLines={1} maxW="14rem">{x.supplierName}</Text> },
              { key: "job", label: "Job", render: (x) => x.jobNumber },
              { key: "step", label: "Process", render: (x) => linkTo(`/admin/manufacturing/operation-cards/${idOf(x.opcId)}`, `${x.opcNumber} · ${x.operation}`) },
              { key: "order", label: "Order", render: (x) => linkTo(`/admin/manufacturing/subcontracting-order/${idOf(x.scoId)}`, x.scoNumber) },
              { key: "received", label: "Received", isNumeric: true, render: (x) => `${formatNumber(x.received)} ${x.unitIn ?? ""}` },
              { key: "act", label: "", render: (x) => mayQc && <Button size="xs" variant="primary" onClick={() => setChecking(x)} data-testid={`jw-qc-${x.challanNumber}`}>Quality check</Button> },
            ]} />
          )}
        </ErpCard>
        <ErpCard p={4} mt={4}>
          <Text fontSize="sm" fontWeight="700" color="fg.heading" mb={2}>Rejected, waiting for a decision</Text>
          {!held ? <Text fontSize="sm">Loading…</Text> : (
            <ErpGrid testId="jw-held-rows" rows={heldShown} rowKey={(x) => (x.checkId ? idOf(x.checkId) : `${idOf(x.challanId)}-${x.inwardNo}`)} empty="Nothing waits for a decision" columns={[
              { key: "date", label: "Checked on", render: (x) => (x.qcAt ? formatDate(x.qcAt) : "-") },
              { key: "supplier", label: "Job Worker", render: (x) => <Text as="span" noOfLines={1} maxW="14rem">{x.supplierName ?? "In house"}</Text> },
              { key: "job", label: "Job", render: (x) => x.jobNumber },
              { key: "step", label: "Process", render: (x) => linkTo(`/admin/manufacturing/operation-cards/${idOf(x.opcId)}`, `${x.opcNumber} · ${x.operation}`) },
              { key: "challan", label: "Came back on", render: (x) => (x.checkId ? linkTo(`/admin/manufacturing/in-process-checks/${idOf(x.checkId)}`, x.checkNumber) : linkTo(`/admin/manufacturing/job-work/${idOf(x.challanId)}`, x.challanNumber)) },
              { key: "why", label: "Why rejected", render: (x) => <Text as="span" noOfLines={1} maxW="16rem">{x.qcReason}</Text> },
              { key: "rejected", label: "Rejected", isNumeric: true, render: (x) => `${formatNumber(x.rejected)} ${x.unitIn ?? ""}` },
              { key: "act", label: "", render: (x) => (x.noteId
                ? <Button size="xs" variant="outline" onClick={() => navigate(`/admin/manufacturing/rejection-note/edit/${idOf(x.noteId)}`)} data-testid={`jw-held-${x.challanNumber ?? x.checkNumber}`}>{`Open ${x.noteNumber}`}</Button>
                : mayCheck && <Button size="xs" variant="primary" isDisabled={busy} onClick={() => createNote(x)} data-testid={`jw-held-${x.challanNumber ?? x.checkNumber}`}>Create Rejection Note</Button>) },
            ]} />
          )}
        </ErpCard>
      </Box>
      <JobWorkQc challanId={checking ? idOf(checking.challanId) : null} inwardNo={checking?.inwardNo} onClose={() => setChecking(null)} onDone={load} />
    </Box>
  );
}
