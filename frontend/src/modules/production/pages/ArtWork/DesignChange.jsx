import { useCallback, useEffect, useState } from "react";
import { Box, FormControl, HStack, Link, Modal, ModalBody, ModalCloseButton, ModalContent, ModalFooter, ModalHeader, ModalOverlay, Select, SimpleGrid, Table, Tag, Tbody, Td, Text, Th, Thead, Tooltip, Tr } from "@chakra-ui/react";
import apiClient from "../../../../api/client";
import CustomFormLabel from "../../../../shared/components/forms/CustomFormLabel";
import CustomInput from "../../../../shared/components/forms/CustomInput";
import CustomButton from "../../../../shared/components/forms/CustomButton";
import { useDocAction } from "../../../../shared/doc/useFlowDoc";
import { usePermission } from "../../../../hooks/usePermission";

const th = { px: "4px", py: "4px", fontSize: "0.75rem", border: "1px solid #4C585B", whiteSpace: "normal", textAlign: "left", lineHeight: "1.2" };
const td = { px: "4px", py: "2px", fontSize: "0.75rem", border: "1px solid #4C585B", whiteSpace: "normal", textAlign: "left" };
const btn = { height: "1.5rem", fontSize: "0.75rem" };
const when = (v) => (v ? new Date(v).toLocaleString("en-IN", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" }) : "");
const STATUS = { raised: ["Waits for a decision", "#FFA800"], approved: ["New version to make", "#9857FF"], rejected: ["Rejected", "#E53E3E"], verified: ["Done", "#1BC5BD"] };
const CAUSES = { client: "Client change", ours: "Our correction", spec: "Spec change" };
const words = (s) => String(s || "").replace(/_/g, " ");

/**
 * A change of a design that is approved already (owner 2027-01-01: also after its job has started). Raised with why; its
 * order goes on hold, so no next process starts; what is affected is listed: its Job Sheet, MR and work order, the
 * processes on the floor, its plates and dies. Approved, the ArtWork goes back for a new version; that one approved, it is
 * finished here with what happens to the old sheets and plates, and the order goes on
 */
export default function DesignChange({ id, status, onReload }) {
  const { hasPermission } = usePermission();
  const { busy, act } = useDocAction();
  const [list, setList] = useState(null);
  const [open, setOpen] = useState(false);
  const [f, setF] = useState({ cause: "client", reason: "", newFile: "", note: "", disposition: "" });
  const load = useCallback(() => apiClient.get(`/art-work/${id}/changes`).then((res) => setList(res.data || [])).catch(() => setList([])), [id]);
  useEffect(() => { load(); }, [load]);
  const approved = String(status || "").toLowerCase() === "approved";
  if (!list || (!approved && !list.length)) return null;

  const live = list.find((c) => c.status === "raised" || c.status === "approved");
  const set = (k) => (e) => setF((x) => ({ ...x, [k]: e.target.value }));
  const post = async (path, body, ok) => {
    const res = await act(() => apiClient.post(`/art-work/${id}/${path}`, body), ok, "Not done");
    if (res?.data) { setList(res.data); setF({ cause: "client", reason: "", newFile: "", note: "", disposition: "" }); }
    return res;
  };
  const noRight = (right) => (hasPermission(right) ? "" : "You do not have the right to do this");
  const mayDecide = noRight("artWork_changeApprove");
  const short = (v, what) => (v.trim().length < 5 ? what : "");
  const raiseWhy = noRight("artWork_change") || short(f.reason, "Say why the design changes");
  const verifyWhy = mayDecide || (!approved ? "Its new version is not approved yet" : "") || short(f.disposition, "Say what happens to the old sheets and plates");
  const button = (words_, why, go, testId, designType) => (
    <Tooltip label={why} isDisabled={!why} shouldWrapChildren hasArrow>
      <CustomButton designType={designType} onClick={go} isLoading={busy} isDisabled={!!why} style={btn} data-testid={testId}>{words_}</CustomButton>
    </Tooltip>
  );

  return (
    <>
      <CustomButton designType={live ? undefined : 3} onClick={() => { setOpen(true); load(); }} style={btn} data-testid="aw-change">{live ? `Design change: ${STATUS[live.status][0].toLowerCase()}` : "Design change"}</CustomButton>
      <Modal isOpen={open} onClose={() => setOpen(false)} size="3xl" scrollBehavior="inside" isCentered>
        <ModalOverlay />
        <ModalContent data-testid="aw-change-dialog">
          <ModalHeader fontSize="md">Design change</ModalHeader>
          <ModalCloseButton />
          <ModalBody>
            {!live && approved && (
              <SimpleGrid columns={2} spacing={3} mb={4}>
                <FormControl><CustomFormLabel>Why</CustomFormLabel>
                  <Select size="sm" fontSize="0.8rem" value={f.cause} onChange={set("cause")} aria-label="Cause" data-testid="aw-change-cause">{Object.entries(CAUSES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</Select></FormControl>
                <FormControl><CustomFormLabel>New file (link)</CustomFormLabel><CustomInput value={f.newFile} onChange={set("newFile")} maxLength={1000} placeholder="https://" aria-label="New file" /></FormControl>
                <FormControl gridColumn="span 2"><CustomFormLabel>What changes</CustomFormLabel><CustomInput value={f.reason} onChange={set("reason")} maxLength={500} aria-label="What changes" data-testid="aw-change-reason" /></FormControl>
              </SimpleGrid>
            )}
            {list.map((c) => (
              <Box key={c.label} mb={4} data-testid={`aw-change-${c.number}`}>
                <HStack spacing={2} mb={1} flexWrap="wrap">
                  <Text fontSize="sm" fontWeight="bold">{c.label}</Text>
                  <Tag size="sm" variant="solid" bg={STATUS[c.status][1]} color="white">{STATUS[c.status][0]}</Tag>
                  {c.newFile && <Link fontSize="0.75rem" color="blue.500" href={c.newFile} isExternal>New file</Link>}
                </HStack>
                <Text fontSize="0.8rem">{`${c.causeWords}: ${c.reason}`}</Text>
                <Text fontSize="0.75rem" color="gray.600">{[`From ${c.fromRevision}${c.toRevision ? ` to ${c.toRevision}` : ""}`, `asked by ${c.raisedBy || "-"} ${when(c.raisedAt)}`, c.decidedAt ? `${c.status === "rejected" ? "rejected" : "approved"} by ${c.decidedBy || "-"} ${when(c.decidedAt)}${c.decisionNote ? ` (${c.decisionNote})` : ""}` : null, c.verifiedAt ? `finished by ${c.verifiedBy || "-"} ${when(c.verifiedAt)}` : null].filter(Boolean).join(" · ")}</Text>
                {c.disposition && <Text fontSize="0.8rem">{`Old sheets and plates: ${c.disposition}`}</Text>}
                {(c.impact || []).length > 0 && (
                  <Table size="sm" mt={2} data-testid={`aw-change-impact-${c.number}`}>
                    <Thead><Tr><Th {...th}>Affected</Th><Th {...th}>Number</Th><Th {...th}>Now</Th></Tr></Thead>
                    <Tbody>{c.impact.map((x, i) => <Tr key={`${x.label}-${i}`} color={x.open ? undefined : "gray.500"}><Td {...td}>{x.docType}</Td><Td {...td}>{x.label}</Td><Td {...td}>{words(x.status)}</Td></Tr>)}</Tbody>
                  </Table>
                )}
              </Box>
            ))}
            {live?.status === "raised" && <FormControl><CustomFormLabel>Note (needed to reject)</CustomFormLabel><CustomInput value={f.note} onChange={set("note")} maxLength={500} aria-label="Decision note" data-testid="aw-change-note" /></FormControl>}
            {live?.status === "approved" && <FormControl><CustomFormLabel>What happens to the old sheets and plates</CustomFormLabel><CustomInput value={f.disposition} onChange={set("disposition")} maxLength={500} aria-label="Old sheets and plates" data-testid="aw-change-disposition" /></FormControl>}
          </ModalBody>
          <ModalFooter gap={2}>
            {!live && approved && button("Ask for the change", raiseWhy, () => post("change", { cause: f.cause, reason: f.reason.trim(), newFile: f.newFile.trim() || null }, "Change asked"), "aw-change-raise")}
            {live?.status === "raised" && button("Approve", mayDecide, async () => { if (await post("change/decide", { decision: "approved", note: f.note.trim() || null }, "Approved: make the new version")) onReload(); }, "aw-change-approve")}
            {live?.status === "raised" && button("Reject", mayDecide || short(f.note, "Say why it is rejected"), () => post("change/decide", { decision: "rejected", note: f.note.trim() }, "Rejected: the design stays"), "aw-change-reject", 3)}
            {live?.status === "approved" && button("Finish the change", verifyWhy, () => post("change/verify", { disposition: f.disposition.trim() }, "The change is finished"), "aw-change-verify")}
            <CustomButton designType={3} onClick={() => setOpen(false)} style={btn}>Close</CustomButton>
          </ModalFooter>
        </ModalContent>
      </Modal>
    </>
  );
}
