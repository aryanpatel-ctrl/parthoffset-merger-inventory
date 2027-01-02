import { useCallback, useEffect, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { Helmet } from "react-helmet";
import { Box, FormControl, HStack, Link, SimpleGrid, Skeleton, Table, Tag, Tbody, Td, Text, Th, Thead, Tooltip, Tr } from "@chakra-ui/react";
import apiClient from "../../../api/client";
import FormLayout from "../../../Admin/layouts/FormLayout";
import SectionLayout from "../../../Admin/layouts/SectionLayout";
import ButtonsLayout from "../../../Admin/layouts/ButtonsLayout";
import CustomFormLabel from "../../../shared/components/forms/CustomFormLabel";
import CustomInput from "../../../shared/components/forms/CustomInput";
import CustomButton from "../../../shared/components/forms/CustomButton";
import { ReasonDialog } from "../../../shared/doc";
import { formatDate } from "../../../shared/doc/format.js";
import { usePermission } from "../../../hooks/usePermission";
import JobWorkDialog from "../components/JobWorkDialog";
import { downtimeColour, jwoColour, minutesWords } from "../woWords";

const th = { px: "4px", py: "4px", fontSize: "0.75rem", border: "1px solid #4C585B", whiteSpace: "normal", textAlign: "left", lineHeight: "1.2" };
const td = { px: "4px", py: "2px", fontSize: "0.75rem", border: "1px solid #4C585B", whiteSpace: "normal", textAlign: "left" };
const n = (v) => Number(v || 0).toLocaleString("en-IN", { maximumFractionDigits: 3 });
const btn = { height: "1.5rem", fontSize: "0.75rem" };
const idOf = (x) => x?._id ?? x?.id;
const when = (v) => (v ? new Date(v).toLocaleString("en-IN", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" }) : "-");

/**
 * One machine breakdown (manufacturing step 11; the 40-page PDF page 14): the machine, why, the operation it stopped
 * (its good output and what waited for QC at the stop), how long so far, and its steps Open > Under repair > Tested >
 * Released > Closed, one button each (Tested says how it was tested). While open or under repair, Job work sends what
 * is still to run to a job worker. The other jobs planned on the machine are listed while it is down, each opening the
 * Shop Floor to be moved (owner 2027-01-02). Cancel while open, with why
 */
export default function DowntimeDoc() {
  const { id } = useParams();
  const navigate = useNavigate();
  const { hasPermission } = usePermission();
  const [d, setD] = useState(null);
  const [ask, setAsk] = useState(null);
  const load = useCallback(() => apiClient.get(`/downtime/${id}`).then((res) => setD(res.data)).catch(() => setD(false)), [id]);
  useEffect(() => { load(); }, [load]);
  if (d === false) return <Text p={4} fontSize="sm">This breakdown entry could not be read.</Text>;
  if (!d) return <Skeleton h="200px" m={4} />;

  const may = hasPermission("workOrder_downtime");
  const noRight = may ? "" : "You do not have the right to move breakdowns (workOrder_downtime)";
  const mayJw = hasPermission("workOrder_jobwork");
  const jwWhy = (mayJw ? "" : "You do not have the right to make job work orders (workOrder_jobwork)") || d.jobWorkWhy
    || (d.op?.waitingQc > 0 && !hasPermission("workOrder_qc") ? `QC first: ${n(d.op.waitingQc)} wait for QC` : "");
  // What it made waits for QC: its operation's page asks QC first, then opens the job work (owner 2026-12-27)
  const goJobWork = () => (d.op?.waitingQc > 0 ? navigate(`/admin/manufacturing/shop-floor/${d.op.woId}/${d.op.seq}`, { state: { jobWork: true } }) : setAsk("jobwork"));
  const steps = [
    ["Machine down", d.startedAt, d.fault],
    ["Repair started", d.repairAt, d.repairNote],
    // Each failed test: the test, then why it failed (back under repair)
    ...(d.failedTests || []).flatMap((f, i) => [[`Tested (${i + 1})`, f.testedAt, f.testNote], [`Failed test (${i + 1})`, f.failedAt, f.why]]),
    ["Tested", d.testedAt, d.testNote],
    ["Released", d.releasedAt, null],
    ["Closed", d.closedAt, null],
  ];

  return (
    <Box data-testid="downtime-doc">
      <Helmet><title>{`${d.number} | Parthoffset`}</title></Helmet>
      <FormLayout>
        <SectionLayout>
          <SimpleGrid columns={{ base: 1, sm: 2, md: 3, lg: 5 }} spacing={5} w="100%" mt={2}>
            <FormControl><CustomFormLabel>Entry</CustomFormLabel>
              <HStack><CustomInput value={d.number} isReadOnly /><Box flexShrink={0}><Tag size="sm" variant="solid" bg={downtimeColour(d.status)} color="white" whiteSpace="nowrap" data-testid="downtime-status">{d.statusWord}</Tag></Box></HStack></FormControl>
            <FormControl><CustomFormLabel>Machine</CustomFormLabel><CustomInput value={d.machineName} isReadOnly /></FormControl>
            <FormControl><CustomFormLabel>Why</CustomFormLabel><CustomInput value={`${d.reasonLabel}${d.fault ? `: ${d.fault}` : ""}`} isReadOnly /></FormControl>
            <FormControl><CustomFormLabel>Down for</CustomFormLabel><CustomInput value={`${minutesWords(d.minutes)}${d.blocksMachine ? " so far" : ""}`} isReadOnly data-testid="downtime-minutes" /></FormControl>
            <FormControl><CustomFormLabel>Stopped</CustomFormLabel>
              {d.op ? <Link fontSize="0.8rem" color="blue.500" onClick={() => navigate(`/admin/manufacturing/shop-floor/${d.op.woId}/${d.op.seq}`)}>{`${d.op.woNumber} ${d.op.seq} ${d.op.label}: ${d.op.state || "-"}`}</Link> : <CustomInput value="Nothing was running on it" isReadOnly />}</FormControl>
            {d.op && <FormControl><CustomFormLabel>Good at the stop / waiting for QC</CustomFormLabel><CustomInput value={`${n(d.lastGood)} / ${n(d.awaitingQc)}`} isReadOnly /></FormControl>}
            {d.op && <FormControl><CustomFormLabel>{`Still to run / at job workers (${d.op.inUnit})`}</CustomFormLabel><CustomInput value={`${n(d.op.stillToRun)} / ${n(d.op.outside)}`} isReadOnly data-testid="downtime-still" /></FormControl>}
          </SimpleGrid>
        </SectionLayout>

        <Text fontSize="sm" fontWeight="bold" mt={4} mb={1}>Steps</Text>
        <Box overflowX="auto">
          <Table size="sm" data-testid="downtime-steps" style={{ width: "100%", minWidth: "max-content" }}>
            <Thead><Tr><Th {...th}>Step</Th><Th {...th}>When</Th><Th {...th}>Note</Th></Tr></Thead>
            <Tbody>{steps.map(([what, at, note]) => <Tr key={what} color={at ? undefined : "gray.400"}><Td {...td}>{what}</Td><Td {...td}>{when(at)}</Td><Td {...td}>{note || "-"}</Td></Tr>)}</Tbody>
          </Table>
        </Box>

        {(d.affected || []).length > 0 && (
          <>
            <Text fontSize="sm" fontWeight="bold" mt={4} mb={1}>{`Other jobs on this machine (${d.affected.length})`}</Text>
            <Box overflowX="auto">
              <Table size="sm" data-testid="downtime-affected" style={{ width: "100%", minWidth: "max-content" }}>
                <Thead><Tr><Th {...th}>Work Order</Th><Th {...th}>Operation</Th><Th {...th}>Product</Th><Th {...th}>Quantity</Th><Th {...th}>Planned start</Th><Th {...th}>Due</Th><Th {...th}>State</Th></Tr></Thead>
                <Tbody>{d.affected.map((a) => (
                  <Tr key={`${a.woId}-${a.seq}`} data-testid="downtime-affected-row">
                    <Td {...td}><Link color="blue.500" title="Open it to move it to another machine" onClick={() => navigate(`/admin/manufacturing/shop-floor/${a.woId}`)}>{a.woNumber}</Link></Td>
                    <Td {...td}>{`${a.seq} ${a.label}`}</Td><Td {...td}>{a.productName || "-"}</Td><Td {...td}>{`${n(a.quantity)} ${a.unit}`}</Td><Td {...td}>{when(a.startsAt)}</Td><Td {...td}>{formatDate(a.due)}</Td><Td {...td}>{a.state}</Td>
                  </Tr>
                ))}</Tbody>
              </Table>
            </Box>
          </>
        )}

        {d.jobWork.length > 0 && (
          <>
            <Text fontSize="sm" fontWeight="bold" mt={4} mb={1}>Job work made from it</Text>
            <HStack spacing={3} flexWrap="wrap">
              {d.jobWork.map((j) => (
                <HStack key={idOf(j)} spacing={1}>
                  <Link fontSize="0.8rem" color="blue.500" onClick={() => navigate(`/admin/manufacturing/job-work/view/${idOf(j)}`)}>{`${j.number || "Draft"}: ${n(j.quantity)}`}</Link>
                  <Tag size="sm" variant="solid" bg={jwoColour(j.status)} color="white">{j.status}</Tag>
                </HStack>
              ))}
            </HStack>
          </>
        )}
      </FormLayout>

      <ButtonsLayout>
        {d.next && (
          <Tooltip label={noRight} isDisabled={!noRight} shouldWrapChildren hasArrow>
            <CustomButton onClick={() => setAsk("step")} isDisabled={!!noRight} style={btn} data-testid="downtime-next">{d.next.label}</CustomButton>
          </Tooltip>
        )}
        {/* PDF page 17: a failed test sends it back to repair */}
        {d.back && (
          <Tooltip label={noRight} isDisabled={!noRight} shouldWrapChildren hasArrow>
            <CustomButton designType={3} onClick={() => setAsk("back")} isDisabled={!!noRight} style={btn} data-testid="downtime-back">{d.back.label}</CustomButton>
          </Tooltip>
        )}
        {d.op && ["open", "under_repair"].includes(d.status) && (
          <Tooltip label={jwWhy} isDisabled={!jwWhy} shouldWrapChildren hasArrow>
            <CustomButton designType={3} onClick={goJobWork} isDisabled={!!jwWhy} style={btn} data-testid="downtime-jobwork">Job work</CustomButton>
          </Tooltip>
        )}
        {d.status === "open" && may && <CustomButton designType={3} onClick={() => setAsk("cancel")} style={btn} data-testid="downtime-cancel">Cancel</CustomButton>}
        <CustomButton designType={3} onClick={() => navigate("/admin/manufacturing/downtime")} style={btn}>Close page</CustomButton>
      </ButtonsLayout>

      <ReasonDialog
        isOpen={ask === "step"}
        title={`${d.next?.label}: ${d.machineName}`}
        prompt={d.next?.action === "release" ? "The machine takes cards and runs again; the operation it stopped asks its first sheet again where its process asks one." : ""}
        placeholder={d.next?.action === "test" ? "How it was tested" : "Note (optional)"}
        confirmLabel={d.next?.label}
        colorScheme="blue"
        minLength={d.next?.action === "test" ? 5 : 0}
        onClose={() => setAsk(null)}
        onConfirm={async (note) => { const res = await apiClient.post(`/downtime/${id}/${d.next.action}`, { note: note || null }); setAsk(null); if (res?.data) setD(res.data); }}
      />
      <ReasonDialog
        isOpen={ask === "back"}
        title={`Failed test: ${d.machineName}`}
        prompt="It goes back under repair and is tested again."
        placeholder="What failed in the test"
        confirmLabel="Send to repair"
        colorScheme="red"
        onClose={() => setAsk(null)}
        onConfirm={async (note) => { const res = await apiClient.post(`/downtime/${id}/${d.back.action}`, { note }); setAsk(null); if (res?.data) setD(res.data); }}
      />
      <ReasonDialog
        isOpen={ask === "cancel"}
        title={`Cancel ${d.number}?`}
        placeholder="Why it is cancelled (entered by mistake)"
        confirmLabel="Cancel it"
        onClose={() => setAsk(null)}
        onConfirm={async (reason) => { const res = await apiClient.post(`/downtime/${id}/cancel`, { reason }); setAsk(null); if (res?.data) setD(res.data); }}
      />
      {d.op && <JobWorkDialog isOpen={ask === "jobwork"} onClose={() => setAsk(null)} woId={d.op.woId} seq={d.op.seq} downtimeId={id} />}
    </Box>
  );
}
