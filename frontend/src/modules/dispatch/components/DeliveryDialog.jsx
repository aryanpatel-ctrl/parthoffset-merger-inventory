import { useEffect, useState } from "react";
import { Box, Button, FormControl, FormLabel, Input, SimpleGrid, Table, Tbody, Td, Text, Textarea, Th, Thead, Tr } from "@chakra-ui/react";
import apiClient from "../../../api/client";
import ErpDialog from "../../../shared/erp/ErpDialog";
import { ReasonDialog } from "../../../shared/doc";
import { useDocAction } from "../../../shared/doc/useFlowDoc";
import AttachmentsPanel from "../../inventory/components/AttachmentsPanel";

const n = (v) => (v === "" || v == null ? 0 : Number(v));
const whole = (v) => v === "" || (Number.isInteger(Number(v)) && Number(v) >= 0);
const nowLocal = () => {
  const d = new Date();
  const p = (x) => String(x).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
};
const shown = (local) => (local ? new Date(local).toLocaleString("en-IN", { day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" }) : "-");

/**
 * A challan's invoice and delivery (owner 2026-12-21, plan.txt steps 37-38: proof of delivery and the invoice
 * reference). The invoice from the accounts software (its number and date) is kept at any time. Confirm delivery says
 * when it arrived, who received it, and per line the pieces damaged or short (a note says what happened); the signed
 * challan or a photo goes in Proof of delivery. Delivered, it shows what arrived; a delivery confirmed by mistake is
 * undone with a reason. Short pieces are still owed on their order when the setting says so
 */
export default function DeliveryDialog({ dispatchId, challanNo, mayEdit, onClose, onChanged }) {
  const [info, setInfo] = useState(null);
  const [form, setForm] = useState(null);
  const [undoing, setUndoing] = useState(false);
  const { busy, act } = useDocAction();

  const load = async () => {
    const res = await act(() => apiClient.get(`/dispatch/${dispatchId}/delivery`), null, "Can't open the delivery");
    if (!res?.data) return onClose();
    const d = res.data;
    setInfo(d);
    setForm({
      invoiceNo: d.invoiceNo || "", invoiceDate: d.invoiceDate || d.today,
      deliveredAt: nowLocal(), receivedBy: "", note: "",
      lines: Object.fromEntries(d.lines.map((l) => [l._id ?? l.id, { damaged: "", short: "" }])),
    });
    return undefined;
  };
  useEffect(() => { load(); }, [dispatchId]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!info || !form) return null;

  const delivered = info.delivered;
  const set = (k, v) => setForm((f) => ({ ...f, [k]: v }));
  const setLine = (id, k, v) => setForm((f) => ({ ...f, lines: { ...f.lines, [id]: { ...f.lines[id], [k]: v } } }));
  const idOf = (l) => l._id ?? l.id;
  const invoiceChanged = form.invoiceNo.trim() !== (info.invoiceNo || "") || (form.invoiceNo.trim() && form.invoiceDate !== (info.invoiceDate || ""));
  const anyLoss = info.lines.some((l) => n(form.lines[idOf(l)].damaged) + n(form.lines[idOf(l)].short) > 0);
  const lineProblems = info.lines.map((l) => {
    const f = form.lines[idOf(l)];
    if (!whole(f.damaged) || !whole(f.short)) return `${l.productName}: damaged and short are whole numbers`;
    if (n(f.damaged) + n(f.short) > l.sent) return `${l.productName}: damaged and short are more than the ${l.sent} sent`;
    return "";
  });
  const problems = delivered ? [] : [
    !form.receivedBy.trim() ? "Who received it? (Received by)" : "",
    !form.deliveredAt ? "When was it delivered? (Delivered on)" : "",
    anyLoss && !form.note.trim() ? "Pieces came damaged or short: say what happened (Note)" : "",
    ...lineProblems,
  ];
  const saveInvoice = () => act(() => apiClient.put(`/dispatch/${dispatchId}/invoice`, { invoiceNo: form.invoiceNo.trim(), invoiceDate: form.invoiceNo.trim() ? form.invoiceDate : null }),
    { title: "Invoice saved", message: form.invoiceNo.trim() ? `Invoice ${form.invoiceNo.trim()} kept on challan ${challanNo}` : `Challan ${challanNo} has no invoice now` }, "Invoice not saved");
  const confirm = async () => {
    if (invoiceChanged && !(await saveInvoice())) return;
    const lines = info.lines.map((l) => ({ lineId: idOf(l), damaged: n(form.lines[idOf(l)].damaged), short: n(form.lines[idOf(l)].short) }));
    const done = await act(() => apiClient.post(`/dispatch/${dispatchId}/deliver`, { deliveredAt: form.deliveredAt, receivedBy: form.receivedBy.trim(), note: form.note.trim(), lines }),
      { title: "Delivered", message: `Challan ${challanNo} delivered to ${form.receivedBy.trim()}` }, "Not confirmed");
    if (done) { onChanged?.(); onClose(); }
  };
  const saveOnly = async () => {
    if (!invoiceChanged) return onClose();
    if (await saveInvoice()) { onChanged?.(); onClose(); }
    return undefined;
  };

  return (
    <>
      <ErpDialog isOpen onClose={onClose} size="3xl" scroll testId="delivery-dialog" busy={busy}
        title={`Delivery of challan ${challanNo}`}
        prompt={delivered ? `Delivered ${shown(delivered.atLocal)}, received by ${delivered.receivedBy}.` : `${info.clientName}: say when it arrived and who received it.`}
        saveLabel={delivered || !mayEdit ? "Save" : "Confirm delivery"} showSave={mayEdit} cancelLabel="Close"
        problems={problems} onSave={delivered ? saveOnly : confirm}
        footerLeft={mayEdit && (delivered
          ? <Button size="sm" variant="ghost" colorScheme="red" onClick={() => setUndoing(true)} data-testid="delivery-undo">Undo delivery…</Button>
          : invoiceChanged ? <Button size="sm" variant="outline" isLoading={busy} onClick={async () => { if (await saveInvoice()) { onChanged?.(); load(); } }} data-testid="delivery-save-invoice">Save invoice only</Button> : null)}>
        {(tried) => (
          <Box>
            <Text fontSize="sm" fontWeight="600" mb={2}>Invoice</Text>
            <SimpleGrid columns={2} spacing={3} mb={4}>
              <FormControl>
                <FormLabel fontSize="sm">Invoice number</FormLabel>
                <Input size="sm" value={form.invoiceNo} maxLength={60} isReadOnly={!mayEdit} placeholder="From the accounts software" onChange={(e) => set("invoiceNo", e.target.value)} data-testid="delivery-invoice-no" />
              </FormControl>
              <FormControl>
                <FormLabel fontSize="sm">Invoice date</FormLabel>
                <Input size="sm" type="date" value={form.invoiceDate} isReadOnly={!mayEdit} isDisabled={!form.invoiceNo.trim()} min={info.challanDate} onChange={(e) => set("invoiceDate", e.target.value)} data-testid="delivery-invoice-date" />
              </FormControl>
            </SimpleGrid>

            <Text fontSize="sm" fontWeight="600" mb={2}>Delivery</Text>
            {!delivered && (
              <SimpleGrid columns={2} spacing={3} mb={3}>
                <FormControl isRequired isInvalid={tried && !form.deliveredAt}>
                  <FormLabel fontSize="sm">Delivered on</FormLabel>
                  <Input size="sm" type="datetime-local" value={form.deliveredAt} max={nowLocal()} isReadOnly={!mayEdit} onChange={(e) => set("deliveredAt", e.target.value)} data-testid="delivery-at" />
                </FormControl>
                <FormControl isRequired isInvalid={tried && !form.receivedBy.trim()}>
                  <FormLabel fontSize="sm">Received by</FormLabel>
                  <Input size="sm" value={form.receivedBy} maxLength={120} isReadOnly={!mayEdit} placeholder="Name at the customer's" onChange={(e) => set("receivedBy", e.target.value)} data-testid="delivery-received-by" />
                </FormControl>
              </SimpleGrid>
            )}
            {delivered && (
              <SimpleGrid columns={3} spacing={3} mb={3} fontSize="sm">
                <Box><Text color="fg.muted" fontSize="xs">Delivered on</Text><Text>{shown(delivered.atLocal)}</Text></Box>
                <Box><Text color="fg.muted" fontSize="xs">Received by</Text><Text>{delivered.receivedBy}</Text></Box>
                <Box><Text color="fg.muted" fontSize="xs">Confirmed by</Text><Text>{delivered.confirmedBy || "-"}</Text></Box>
              </SimpleGrid>
            )}
            <Table size="sm" mb={3} data-testid="delivery-lines">
              <Thead><Tr><Th>Product</Th><Th>Batch</Th><Th isNumeric>Sent</Th><Th isNumeric>Damaged</Th><Th isNumeric>Short</Th><Th isNumeric>Delivered</Th>{delivered && <Th isNumeric>Back</Th>}</Tr></Thead>
              <Tbody>
                {info.lines.map((l, i) => {
                  const f = form.lines[idOf(l)];
                  const bad = tried && !!lineProblems[i];
                  return (
                    <Tr key={idOf(l)}>
                      <Td fontSize="sm">{l.productName}<Text fontSize="xs" color="fg.muted">{l.sobNo || l.orderNo}</Text></Td>
                      <Td fontSize="sm">{l.batchNo || "-"}</Td>
                      <Td isNumeric fontSize="sm">{l.sent.toLocaleString("en-IN")}</Td>
                      {delivered ? (
                        <>
                          <Td isNumeric fontSize="sm">{l.damaged || "-"}</Td>
                          <Td isNumeric fontSize="sm">{l.short ? `${l.short}${l.shortOwed ? " (owed)" : ""}` : "-"}</Td>
                          <Td isNumeric fontSize="sm" fontWeight="600">{l.delivered.toLocaleString("en-IN")}</Td>
                          <Td isNumeric fontSize="sm">{l.returned || "-"}</Td>
                        </>
                      ) : (
                        <>
                          <Td isNumeric><Input size="xs" w="5.5rem" type="number" min={0} step={1} value={f.damaged} placeholder="0" isReadOnly={!mayEdit} isInvalid={bad} aria-label={`${l.productName} damaged`} onChange={(e) => setLine(idOf(l), "damaged", e.target.value)} /></Td>
                          <Td isNumeric><Input size="xs" w="5.5rem" type="number" min={0} step={1} value={f.short} placeholder="0" isReadOnly={!mayEdit} isInvalid={bad} aria-label={`${l.productName} short`} onChange={(e) => setLine(idOf(l), "short", e.target.value)} /></Td>
                          <Td isNumeric fontSize="sm" fontWeight="600">{Math.max(0, l.sent - n(f.damaged) - n(f.short)).toLocaleString("en-IN")}</Td>
                        </>
                      )}
                    </Tr>
                  );
                })}
              </Tbody>
            </Table>
            {!delivered && (
              <FormControl isRequired={anyLoss} isInvalid={tried && anyLoss && !form.note.trim()} mb={3}>
                <FormLabel fontSize="sm">Note</FormLabel>
                <Textarea size="sm" rows={2} maxLength={2000} value={form.note} isReadOnly={!mayEdit} placeholder={info.shortOwed ? "What happened (short pieces stay to dispatch on their order)" : "What happened"} onChange={(e) => set("note", e.target.value)} data-testid="delivery-note" />
              </FormControl>
            )}
            {delivered?.note && <Text fontSize="sm" mb={3}><Text as="span" color="fg.muted">Note: </Text>{delivered.note}</Text>}
            <Text fontSize="sm" fontWeight="600" mb={1}>Proof of delivery</Text>
            <Text fontSize="xs" color="fg.muted" mb={2}>The signed challan or a photo of it.</Text>
            <AttachmentsPanel docType="dsp" docId={dispatchId} canEdit={mayEdit} />
          </Box>
        )}
      </ErpDialog>
      <ReasonDialog isOpen={undoing} title={`Undo the delivery of challan ${challanNo}?`} prompt="It shows as on its way again; its short pieces are no longer owed."
        placeholder="Why (e.g. confirmed on the wrong challan)" confirmLabel="Undo delivery" colorScheme="red" closeLabel="Keep it" busy={busy}
        onConfirm={async (reason) => {
          const done = await act(() => apiClient.post(`/dispatch/${dispatchId}/undo-delivery`, { reason }), { title: "Delivery undone", message: `Challan ${challanNo} is on its way again` }, "Not undone");
          setUndoing(false);
          if (done) { onChanged?.(); load(); }
        }}
        onClose={() => setUndoing(false)} />
    </>
  );
}
