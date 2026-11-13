/**
 * One job in Manufacturing, on the standard document page: where it stands, the Release and its check, the steps Release
 * made (read only), and who changed what. Later phases add their tabs here (material, production, QC, close), never to the
 * Job Card. Who may only read sees the same page without its actions. The server judges every action.
 */
import { useCallback, useEffect, useState } from "react";
import { Link as RouterLink, useNavigate, useParams } from "react-router-dom";
import { Box, Flex, HStack, Link, Select, Table, Tbody, Td, Text, Th, Thead, Tr } from "@chakra-ui/react";
import { FiCheck } from "react-icons/fi";
import apiClient from "../../../api/client";
import { usePermission } from "../../../hooks/usePermission";
import { DocPage, FieldGrid, FieldSection, StatusIndicator } from "../../../shared/doc";
import { formatDate, formatNumber } from "../../../shared/doc/format.js";
import ReasonDialog from "../../inventory/components/ReasonDialog";
import JobMaterials from "../components/JobMaterials";
import JobPlanHistory from "../components/JobPlanHistory";
import JobPrintSheet from "../components/JobPrintSheet";
import JobReadyCheck from "../components/JobReadyCheck";
import JobStepsTable from "../components/JobStepsTable";
import { stageOf } from "../components/floorWords";
import ProductJobCards from "../../process_approval/pages/ProductJobCards";
import JobCalculation from "../../process_approval/pages/JobCalculation";

const AFTER_RELEASE = ["released", "in_production", "produced", "complete"];
const ON_FLOOR = ["released", "in_production"];
const PATH = [["open", "Open"], ["released", "Released"], ["in_production", "In production"], ["produced", "Produced"], ["complete", "Complete"]];
const DOC_TYPES = {
  OR: ["Order", (id) => `/admin/order-received/view/${id}`], SOB: ["Sales Order Booking", (id) => `/admin/sales-order-booking/view/${id}`], AW: ["ArtWork", (id) => `/admin/art-work/view/${id}`],
  JS: ["Job Sheet", (id) => `/admin/job-sheet-preparation/view/${id}`], JC: ["Job Card", (id) => `/admin/job-card-generate/view/${id}`], MR: ["Material Requisition", (id) => `/admin/inventory/material-requisition/${id}`],
};

/** Where the job stands: the stages it has passed, the one it is at, the ones to come */
const StagePath = ({ status }) => {
  const at = PATH.findIndex(([key]) => key === status);
  return (
    <Flex as="ol" listStyleType="none" px={{ base: 2, md: 4 }} py={2} gap={1} wrap="wrap" data-testid="job-stage-path">
      {PATH.map(([key, label], i) => {
        const done = i < at;
        const here = i === at;
        return (
          <Flex as="li" key={key} align="center" gap={1} aria-current={here ? "step" : undefined}>
            {i > 0 && <Box w="24px" h="1px" bg={i <= at ? "brand.500" : "border.strong"} mx={1} />}
            {done && <Box as={FiCheck} boxSize="12px" color="brand.500" />}
            <Text fontSize="xs" fontWeight={here ? "semibold" : "normal"} color={here ? "fg.heading" : done ? "fg.muted" : "fg.placeholder"}>{label}</Text>
          </Flex>
        );
      })}
    </Flex>
  );
};

const Documents = ({ list }) => (
  <Table size="sm" data-testid="job-documents">
    <Thead><Tr><Th>Document</Th><Th>Number</Th><Th>Status</Th></Tr></Thead>
    <Tbody>
      {list.map((d) => {
        const [name, path] = DOC_TYPES[d.docType] ?? [d.docType, null];
        return (
          <Tr key={d._id}>
            <Td>{name}</Td>
            <Td>{path ? <Link as={RouterLink} to={path(d._id)} textDecoration="underline">{d.label}</Link> : d.label}</Td>
            <Td textTransform="capitalize">{String(d.status).replace(/_/g, " ")}</Td>
          </Tr>
        );
      })}
    </Tbody>
  </Table>
);

export default function JobFloorDoc() {
  const { id } = useParams();
  const navigate = useNavigate();
  const { hasPermission } = usePermission();
  const [job, setJob] = useState(null);
  const [check, setCheck] = useState(null);
  const [steps, setSteps] = useState([]);
  const [failed, setFailed] = useState(null);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  // A dialog asking why: { kind: "release" | "unrelease" | "hold" }
  const [asking, setAsking] = useState(null);

  const load = useCallback(async () => {
    try {
      const [jobRes, checkRes] = await Promise.all([apiClient.get(`/job-floor/${id}`), apiClient.get(`/job-card-generate/${id}/ready-check`)]);
      const found = jobRes?.data ?? null;
      setJob(found);
      setCheck(checkRes?.data ?? null);
      setFailed(null);
      if (AFTER_RELEASE.includes(found?.status)) setSteps((await apiClient.get(`/job-card-generate/${id}/operations`))?.data ?? []);
      else setSteps([]);
    } catch (err) {
      setFailed(err?.message || "This job could not be read");
    }
  }, [id]);

  useEffect(() => { load(); }, [load]);
  // Back to this page after another window: what others did since shows
  useEffect(() => {
    const again = () => { if (!document.hidden) load(); };
    window.addEventListener("focus", again);
    return () => window.removeEventListener("focus", again);
  }, [load]);

  const choosePress = async (machineId) => {
    setBusy(true);
    setError(null);
    try {
      await apiClient.post(`/job-card-generate/${id}/press`, { machineId });
      await load();
    } catch (err) {
      setError(err?.message || "That could not be done");
    } finally {
      setBusy(false);
    }
  };
  const putOnHold = async (reason) => {
    await apiClient.post(`/job-card-generate/${id}/hold`, { reason });
    setAsking(null);
    await load();
  };
  const resume = async () => {
    setError(null);
    try {
      await apiClient.post(`/job-card-generate/${id}/resume`, {});
      await load();
    } catch (err) {
      setError(err?.message || "That could not be done");
    }
  };
  const act = async (action, reason) => {
    await apiClient.post(`/job-card-generate/${id}/${action}`, { reason });
    setError(null);
    setAsking(null);
    await load();
  };
  // No warnings to accept: released at once, and a refusal still has to reach the person
  const releaseNow = async () => {
    try {
      await act("release", "");
    } catch (err) {
      setError(err?.message || "That could not be done");
      await load();
    }
  };

  if (failed) {
    return (
      <Box p={4}>
        <Text fontSize="sm" color="indicator.red.fg" mb={2}>{failed}</Text>
        <Link as={RouterLink} to="/admin/manufacturing/jobs" fontSize="sm" textDecoration="underline">Back to Jobs on floor</Link>
      </Box>
    );
  }
  if (!job) return <Box p={4} fontSize="sm" color="fg.subtle">Reading the job…</Box>;

  const status = job.status;
  const released = AFTER_RELEASE.includes(status);
  const canChange = hasPermission("jobcardgenerate_update");
  const onFloor = ON_FLOOR.includes(status) && canChange;
  const blocks = check?.blocks ?? [];
  const checkWarnings = check?.warnings ?? [];
  const canRelease = status === "open" && canChange && !blocks.length;
  const toAccept = checkWarnings;
  const stage = stageOf(status, status === "open" && check ? { ready: !blocks.length } : null, job.hold);
  const presses = job.presses ?? [];
  const customers = [...new Set(job.rows.map((r) => r.client))];
  const products = [...new Set(job.rows.map((r) => r.product))];

  const notice = (() => {
    if (error) return { color: "red", text: error };
    if (job.hold) return { color: "yellow", text: `On hold: ${job.hold.reason} (${job.hold.by || "System"}, ${formatDate(job.hold.heldAt)}). No material goes to it until it is resumed.` };
    if (status === "open" && blocks.length) return { color: "orange", text: `Waiting for: ${blocks[0]}${blocks.length > 1 ? ` (and ${blocks.length - 1} more)` : ""}` };
    if (canRelease) return { color: "blue", text: checkWarnings.length ? `Ready to release, with ${checkWarnings.length} warning${checkWarnings.length > 1 ? "s" : ""} to accept.` : "Everything is in place: release it to the floor." };
    return null;
  })();

  const tabs = [
    {
      key: "flow", label: "Flow", content: (
        <>
          <FieldSection>
            <FieldGrid mode="read" columns={[
              [{ name: "delivery", label: "Delivery date", value: job.deliveryDate ? formatDate(job.deliveryDate) : null }, { name: "sheets", label: "Good Sheets Needed", value: formatNumber(job.sheets) }, { name: "wastage", label: "Wastage sheets", value: formatNumber(job.wastage) }],
              [{ name: "paper", label: "Paper", value: job.paper }, { name: "paperSheets", label: "Sheets From Store", value: `${formatNumber(job.paperSheets)} (cut ${job.paperCut})` }],
              [{ name: "press", label: "Press on the Job Sheet", value: job.press }, { name: "plant", label: "Plant", value: job.plant }],
            ]} />
          </FieldSection>
          <JobMaterials jobCardId={id} />
          <FieldSection label="What it makes">
            <Box overflowX="auto">
              <Table size="sm" data-testid="job-rows">
                <Thead><Tr><Th>Order</Th><Th>SOB</Th><Th>Customer</Th><Th>Product</Th><Th>Delivery</Th><Th isNumeric>UPS</Th><Th isNumeric>Pieces</Th></Tr></Thead>
                <Tbody>
                  {job.rows.map((r, i) => (
                    <Tr key={`${r.sobId}-${i}`}><Td>{r.orderNumber}</Td><Td>{r.sobNumber}</Td><Td>{r.client}</Td><Td>{r.product}</Td><Td whiteSpace="nowrap">{r.deliveryDate ? formatDate(r.deliveryDate) : "-"}</Td><Td isNumeric>{r.ups}</Td><Td isNumeric>{formatNumber(r.productionQty)}</Td></Tr>
                  ))}
                </Tbody>
              </Table>
            </Box>
          </FieldSection>
          <FieldSection label="Documents"><Box overflowX="auto"><Documents list={job.documents} /></Box></FieldSection>
        </>
      ),
    },
    // A print run shared by several products (an approved Gang Job): each product's own Job Card
    { key: "products", label: "Products", hidden: job.rows.length < 2, content: <Box px={{ base: 2, md: 4 }} py={3}><ProductJobCards cardId={id} /></Box> },
    // The job's calculation, frozen with what it came from (its sheets, paper and ink counted once on a shared sheet)
    { key: "calculation", label: "Calculation", content: <Box px={{ base: 2, md: 4 }} py={3}><JobCalculation cardId={id} /></Box> },
    { key: "release", label: "Release", content: <JobReadyCheck check={check} release={job.release} released={released} /> },
    {
      key: "steps", label: "Steps", content: (
        <FieldSection>
          {!released && <Text fontSize="xs" color="fg.subtle" mb={2}>The steps it would run. Release makes them.</Text>}
          {status === "open" && canChange && (
            <HStack mb={2} spacing={2} data-testid="job-press">
              <Text fontSize="xs" color="fg.subtle">Press</Text>
              <Select size="xs" w="220px" aria-label="Press" placeholder="Choose the press" isDisabled={busy} value={job.pressId ?? ""} onChange={(e) => e.target.value && choosePress(e.target.value)}>
                {presses.map((m) => <option key={m._id} value={m._id}>{m.name}</option>)}
              </Select>
            </HStack>
          )}
          <JobStepsTable rows={released ? steps : check?.operations ?? []} />
        </FieldSection>
      ),
    },
    { key: "history", label: "History", content: <JobPlanHistory history={job.history ?? []} /> },
  ];

  return (
    <>
      <DocPage
        title={job.number}
        subtitle={[customers.join(", "), products.length > 1 ? `${products.length} products` : products[0]].filter(Boolean).join(" · ")}
        indicator={<span data-testid="job-floor-stage"><StatusIndicator size="md" indicator={stage} /></span>}
        primaryAction={canRelease ? { label: "Release to the floor", onClick: () => (toAccept.length ? setAsking({ kind: "release" }) : releaseNow()) } : undefined}
        extraActions={[{ label: "Open Job Card", onClick: () => navigate(`/admin/job-card-generate/${canChange ? "update" : "view"}/${id}`) }]}
        actionsMenu={onFloor || (status === "open" && canChange) ? [
          job.hold ? { label: "Resume", onClick: resume } : { label: "Put on hold", onClick: () => setAsking({ kind: "hold" }) },
          { label: "Unrelease", danger: true, hidden: status !== "released", onClick: () => setAsking({ kind: "unrelease" }) },
        ] : []}
        onPrint={released ? () => window.print() : undefined}
        busy={busy}
        notice={notice}
        stepBar={<StagePath status={status} />}
        tabs={tabs}
        meta={[
          job.release && { key: "released", text: `Released by ${job.release.by || "System"}`, at: job.release.releasedAt, comment: job.release.warningReason },
          { key: "made", text: "Job Card made", at: job.createdAt },
        ].filter(Boolean)}
      />
      <JobPrintSheet job={job} steps={steps} />
      <ReasonDialog
        isOpen={asking?.kind === "hold"} title={`Put ${job.number} on hold?`} confirmLabel="Put on hold" closeLabel="Back" colorScheme="blue"
        placeholder="Why is it on hold?" prompt="Its stock and plan stay. Until it is resumed it can't be released and no material goes to it."
        onConfirm={putOnHold} onClose={() => setAsking(null)}
      />
      <ReasonDialog
        isOpen={asking?.kind === "release"} title={`Release ${job.number} with warnings?`} confirmLabel="Release to the floor" closeLabel="Back" colorScheme="blue"
        placeholder="Why release it as it stands?" prompt={<Box as="ul" pl={4}>{toAccept.map((w) => <li key={w}>{w}</li>)}</Box>}
        onConfirm={(reason) => act("release", reason)} onClose={() => setAsking(null)}
      />
      <ReasonDialog
        isOpen={asking?.kind === "unrelease"} title={`Unrelease ${job.number}?`} confirmLabel="Unrelease" closeLabel="Keep it released"
        placeholder="Why is it coming back from the floor?" prompt="Its steps go with it. The history stays."
        onConfirm={(reason) => act("unrelease", reason)} onClose={() => setAsking(null)}
      />
    </>
  );
}
