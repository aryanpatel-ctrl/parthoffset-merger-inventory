import { useCallback, useEffect, useState } from "react";
import { Box, FormControl, HStack, Image, Link, Modal, ModalBody, ModalCloseButton, ModalContent, ModalFooter, ModalHeader, ModalOverlay, Select, SimpleGrid, Table, Tbody, Td, Text, Th, Thead, Tooltip, Tr } from "@chakra-ui/react";
import apiClient from "../../../api/client";
import CustomFormLabel from "../../../shared/components/forms/CustomFormLabel";
import CustomInput from "../../../shared/components/forms/CustomInput";
import CustomButton from "../../../shared/components/forms/CustomButton";
import { useDocAction } from "../../../shared/doc/useFlowDoc";
import { useCustomToast } from "../../../hooks/useCustomToast";
import { copied } from "../copyLink";
import { fetchStoredFile } from "../../../hooks/useStoredFile";

const th = { px: "4px", py: "4px", fontSize: "0.75rem", border: "1px solid #4C585B", whiteSpace: "normal", textAlign: "left", lineHeight: "1.2" };
const td = { px: "4px", py: "2px", fontSize: "0.75rem", border: "1px solid #4C585B", whiteSpace: "normal", textAlign: "left" };
const btn = { height: "1.5rem", fontSize: "0.75rem" };
const idOf = (x) => x?._id ?? x?.id;
const when = (v) => (v ? new Date(v).toLocaleString("en-IN", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" }) : "-");
const KINDS = { first_sheet: "First sheet", machine: "Machine broken", tool: "Tool problem", left_over: "Material left over" };

/** The link copied; shown to copy by hand where the browser does not let a page copy */
export function CopyLinkDialog({ link, onClose }) {
  return (
    <Modal isOpen={!!link} onClose={onClose} isCentered>
      <ModalOverlay />
      <ModalContent>
        <ModalHeader fontSize="md">{`${link?.name || ""}'s link`}</ModalHeader>
        <ModalCloseButton />
        <ModalBody>
          <CustomInput value={link?.url || ""} isReadOnly onFocus={(e) => e.target.select()} data-testid="op-link-url" />
          {link?.copied && <Text fontSize="xs" color="green.600" mt={1}>Copied</Text>}
        </ModalBody>
        <ModalFooter><CustomButton designType={3} onClick={onClose} style={btn}>Close</CustomButton></ModalFooter>
      </ModalContent>
    </Modal>
  );
}

/**
 * The operation on the operator's phone (owner 2026-12-26): Send to operator gives it to them (their one link goes on
 * WhatsApp the first time; every next job shows on it by itself), Copy link, Stop link, and what they told from the
 * phone with its photo: the first sheet, a machine broken, a plate or die problem and material left over, answered here
 */
export default function OperatorPhone({ woId, seq, c, may, onChange }) {
  const { busy, act } = useDocAction();
  const { showSuccess, showError } = useCustomToast();
  const [panel, setPanel] = useState(null);
  const [open, setOpen] = useState(false);
  const [personId, setPersonId] = useState("");
  const [link, setLink] = useState(null);
  const [picture, setPicture] = useState(null);
  const path = `/shop-floor/${woId}/${seq}/operator`;
  const load = useCallback(() => apiClient.get(path).then((res) => setPanel(res.data)).catch(() => setPanel(null)), [path]);
  // Read again with the operation: whatever changed it may have changed this
  useEffect(() => { load(); }, [load, c]);
  if (!panel) return null;

  const holder = panel.holder;
  const people = c.start?.people || [];
  const answerIt = (answer, id, words) => act(() => apiClient.post(`${path}/reports/${id}`, { answer }), words, "Not saved").then((res) => { if (res?.data) onChange(res.data); });
  const send = async (resend) => {
    const res = await act(() => apiClient.post(`${path}/send`, { personId: personId || idOf(holder), resend }), null, "Not sent");
    if (res?.data) { showSuccess("Given to the operator", res.message); setPanel(res.data); setOpen(false); onChange(null); }
  };
  const copy = async () => {
    const res = await act(() => apiClient.post(`${path}/copy`, {}), "Link ready", "No link");
    if (res?.data) { setLink(await copied(res.data)); load(); }
  };
  const stop = async () => { if (await act(() => apiClient.post(`${path}/stop`, {}), "Link stopped", "Not stopped")) load(); };
  const back = async () => { const res = await act(() => apiClient.post(`${path}/back`, {}), "Back to the operator", "Not changed"); if (res?.data) onChange(res.data); };
  const photo = async (path) => { const url = await fetchStoredFile(path).catch(() => null); if (url) setPicture(url); else showError("No photo", "The photo could not be read"); };
  const linkWord = !holder ? "-" : !panel.link ? "Not sent yet" : panel.link.over ? "Its days are over: use Copy link" : panel.link.openedAt ? `Opened ${when(panel.link.openedAt)}` : panel.message ? { sent: `Sent ${when(panel.message.at)}, not opened`, queued: "Going on WhatsApp", failed: "WhatsApp failed: use Copy link", skipped: "Not sent: use Copy link" }[panel.message.status] || "Sent" : "Not sent: use Copy link";
  const finished = c.run?.status === "done";
  if (finished && !panel.reports.length) return null;

  return (
    <Box data-testid="op-phone">
      <Text fontSize="sm" fontWeight="bold" mt={4} mb={1}>Operator&apos;s phone</Text>
      <SimpleGrid columns={{ base: 1, sm: 2, md: 3, lg: 5 }} spacing={5} w="100%">
        <FormControl><CustomFormLabel>Given to</CustomFormLabel><CustomInput value={holder?.name || "Nobody yet"} isReadOnly data-testid="op-phone-holder" /></FormControl>
        <FormControl><CustomFormLabel>Mobile</CustomFormLabel><CustomInput value={holder ? holder.mobile || "None (Master › Employees)" : "-"} isReadOnly /></FormControl>
        <FormControl><CustomFormLabel>Link</CustomFormLabel><CustomInput value={linkWord} isReadOnly title={panel.message?.error || ""} data-testid="op-phone-link" /></FormControl>
        {holder && panel.link?.expiresAt && <FormControl><CustomFormLabel>Link works until</CustomFormLabel><CustomInput value={panel.link.over ? `${when(panel.link.expiresAt)} (over)` : when(panel.link.expiresAt)} isReadOnly color={panel.link.over ? "red.600" : undefined} data-testid="op-phone-until" /></FormControl>}
        {(panel.countDue || panel.operatorDoneAt) && <FormControl><CustomFormLabel>Now</CustomFormLabel><CustomInput value={panel.countDue ? "Its count is still to come" : `Finished ${when(panel.operatorDoneAt)}: with QC`} isReadOnly data-testid="op-phone-now" /></FormControl>}
      </SimpleGrid>
      {may && !finished && (
        <HStack mt={2} spacing={2} flexWrap="wrap">
          <Tooltip label={panel.sendWhy || ""} isDisabled={!panel.sendWhy} shouldWrapChildren hasArrow>
            <CustomButton onClick={() => { setPersonId(idOf(holder) || idOf(people.find((p) => !p.why)) || ""); setOpen(true); }} isDisabled={!!panel.sendWhy} style={btn} data-testid="op-phone-send">{holder ? "Change operator" : "Send to operator"}</CustomButton>
          </Tooltip>
          {holder && !panel.sendWhy && <CustomButton designType={3} onClick={() => { setPersonId(""); send(true); }} isLoading={busy} style={btn} data-testid="op-phone-resend">Send link on WhatsApp</CustomButton>}
          {holder && <CustomButton designType={3} onClick={copy} isLoading={busy} style={btn} data-testid="op-phone-copy">Copy link</CustomButton>}
          {holder && panel.link && <CustomButton designType={3} onClick={stop} isLoading={busy} style={btn} data-testid="op-phone-stop">Stop link</CustomButton>}
          {panel.operatorDoneAt && <CustomButton designType={3} onClick={back} isLoading={busy} style={btn} data-testid="op-phone-back">Back to the operator</CustomButton>}
        </HStack>
      )}
      {panel.reports.length > 0 && (
        <Box overflowX="auto" mt={2}>
          <Table size="sm" data-testid="op-phone-reports" style={{ width: "100%" }}>
            <Thead><Tr><Th {...th}>When</Th><Th {...th}>From the phone</Th><Th {...th}>Details</Th><Th {...th}>By</Th><Th {...th}>Photo</Th><Th {...th}>Status</Th><Th {...th}></Th></Tr></Thead>
            <Tbody>
              {panel.reports.map((r) => (
                <Tr key={idOf(r)}>
                  <Td {...td}>{when(r.at)}</Td><Td {...td}>{KINDS[r.kind]}</Td>
                  <Td {...td}>{r.kind === "first_sheet" ? (r.points || []).map((m) => `${m.parameter}: ${m.value}${m.pass ? "" : " ✗"}`).join(", ") + (r.note ? ` · ${r.note}` : "")
                    : r.kind === "tool" ? [r.note, r.toolCode].filter(Boolean).join(" ") : r.kind === "left_over" ? `${r.quantity} ${r.uom || ""} ${r.itemName || ""}` : c.run?.machineName || "-"}</Td>
                  <Td {...td}>{r.by}</Td>
                  <Td {...td}>{r.photo ? <Link color="blue.500" onClick={() => photo(r.photo)} data-testid="op-report-photo">Photo</Link> : "-"}</Td>
                  <Td {...td} color={r.status === "done" ? undefined : "red.600"}>{r.kind === "first_sheet" ? (r.status === "open" ? (r.result === "rejected" ? "Rejected: waits for you" : "OK, waits for QC") : r.result === "approved" ? "OK" : "Not OK") : r.kind === "machine" ? "Breakdown entry made"
                    : r.status === "new_needed" ? "Damaged: a new one is needed" : r.status === "open" ? (r.kind === "tool" ? "To check" : "To take back") : "Answered"}</Td>
                  <Td {...td}>
                    {may && r.status === "open" && r.kind === "first_sheet" && r.result === "rejected" && <CustomButton onClick={() => answerIt("recheck", idOf(r), "The operator may check a new first sheet")} isLoading={busy} style={btn} data-testid="op-report-recheck">Fixed, check again</CustomButton>}
                    {may && r.status !== "done" && r.kind === "tool" && (
                      <HStack spacing={1}>
                        <CustomButton onClick={() => answerIt("ready", idOf(r), "The operator may start again")} isLoading={busy} style={btn} data-testid="op-report-ready">Ready, start again</CustomButton>
                        {r.status === "open" && <CustomButton designType={3} onClick={() => answerIt("damaged", idOf(r), "Marked damaged in Tooling")} isLoading={busy} style={btn} data-testid="op-report-damaged">Damaged</CustomButton>}
                      </HStack>
                    )}
                    {may && r.status === "open" && r.kind === "left_over" && (
                      <HStack spacing={1}>
                        <CustomButton onClick={() => answerIt("returned", idOf(r), "Back into the store")} isLoading={busy} style={btn} data-testid="op-report-returned">Back in store</CustomButton>
                        <CustomButton designType={3} onClick={() => answerIt("none", idOf(r), "Nothing came back")} isLoading={busy} style={btn} data-testid="op-report-none">Nothing came back</CustomButton>
                      </HStack>
                    )}
                  </Td>
                </Tr>
              ))}
            </Tbody>
          </Table>
        </Box>
      )}

      <Modal isOpen={open} onClose={() => setOpen(false)} isCentered>
        <ModalOverlay />
        <ModalContent>
          <ModalHeader fontSize="md">Send to operator</ModalHeader>
          <ModalCloseButton />
          <ModalBody>
            <FormControl><CustomFormLabel>Operator</CustomFormLabel>
              <Select size="sm" fontSize="0.8rem" value={personId} onChange={(e) => setPersonId(e.target.value)} aria-label="Send to" data-testid="op-phone-person">
                <option value="">Choose</option>
                {people.map((p) => <option key={idOf(p)} value={idOf(p)} disabled={!!p.why} title={p.why || ""}>{p.why ? `${p.name} (not authorised)` : p.name}</option>)}
              </Select></FormControl>
          </ModalBody>
          <ModalFooter><CustomButton onClick={() => send(false)} isDisabled={!personId} isLoading={busy} style={btn} data-testid="op-phone-confirm">Send</CustomButton></ModalFooter>
        </ModalContent>
      </Modal>
      <Modal isOpen={!!picture} onClose={() => setPicture(null)} size="xl" isCentered>
        <ModalOverlay />
        <ModalContent><ModalHeader fontSize="md">From the operator</ModalHeader><ModalCloseButton /><ModalBody pb={4}><Image src={picture || ""} alt="" maxH="75vh" mx="auto" data-testid="op-photo-shown" /></ModalBody></ModalContent>
      </Modal>
      <CopyLinkDialog link={link} onClose={() => setLink(null)} />
    </Box>
  );
}
