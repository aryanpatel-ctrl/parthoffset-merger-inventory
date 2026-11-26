import { useEffect, useMemo, useState } from "react";
import { Helmet } from "react-helmet";
import {
  Badge, Box, Button, Flex, FormControl, IconButton, Input, Modal, ModalBody, ModalCloseButton, ModalContent, ModalFooter, ModalHeader, ModalOverlay,
  SimpleGrid, Table, Tbody, Td, Text, Textarea, Th, Thead, Tr, VStack,
} from "@chakra-ui/react";
import { FiChevronDown, FiChevronRight } from "react-icons/fi";
import { CustomButton, CustomFormLabel, CustomSelect } from "../../../../shared/components/forms";
import AttachmentsPanel from "../../../inventory/components/AttachmentsPanel";
import { usePermission } from "../../../../hooks/usePermission";
import { useRemoteSearch, mergeById } from "../../../../hooks/useRemoteSearch";
import apiClient from "../../../../api/client";
import { useCustomToast } from "../../../../hooks/useCustomToast";
import { ListReport, ListStatus, RowLink, useListReport } from "../../../../shared/list";
import { ReasonDialog } from "../../../../shared/doc";
import { formatDate } from "../../../../shared/doc/format.js";
import { dayInIndia } from "../../../../utils/dateUtils";

const PATH = "/customer-pos";
const small = { height: "1.25rem", fontSize: "0.7rem" };
const LIMIT = 20;
const TIMING = { "On Track": "green", "At Risk": "orange", Overdue: "red", Done: "gray" };
const number = (v) => Number(v).toLocaleString("en-IN");
const money = (v) => `₹${Number(v).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const stageWords = (o) => (o.status === "cancelled" ? "Cancelled" : o.status === "not_ordered" ? "Not ordered yet" : o.done ? "Dispatched" : o.stage || "");
const TABS = [
  { key: "received", label: "To accept", query: "status=received", count: (c) => c?.byStatus?.received, tone: "orange" },
  { key: "accepted", label: "Accepted", query: "status=accepted", count: (c) => c?.byStatus?.accepted, tone: "green" },
  { key: "cancelled", label: "Cancelled", query: "status=cancelled", count: (c) => c?.byStatus?.cancelled, tone: "red" },
  { key: "all", label: "All", query: "", count: (c) => c?.total, tone: "blue" },
];
const tabOf = (asked) => (TABS.some((t) => t.key === asked) ? asked : "all");
const NO_LINE = { productId: "", paperTypeId: "", quantity: "", rate: "", deliveryDate: "", artworkNumber: "" };
const blank = (plantId) => ({ plantId, clientId: "", orderModeId: "", poNo: "", poDate: dayInIndia(), requestedDelivery: "", notes: "", lines: [NO_LINE] });

/**
 * One customer PO with all its products (owner 2026-11-09: clarity over complexity, action-oriented): tabs by status with
 * their counts; each PO its client's PO number first, its totals, and one action, Accept, while it waits; Change and
 * Cancel in its menu. Each product is its own Order, SOB and Job Sheet row, so a PO is read here and never treated as one
 * job: its products open below it, each Order opening its own page. Totals leave cancelled Orders out. An Order with no
 * PO number is only on the Orders list.
 */
export default function CustomerPos() {
  const { showSuccess, showError } = useCustomToast();
  const { hasPermission } = usePermission();
  const mayAdd = hasPermission("orderreceivedreport_create");
  const mayChange = hasPermission("orderreceivedreport_update");
  const [choices, setChoices] = useState({ plants: [], orderModes: [], clients: [] });
  const [form, setForm] = useState(null);
  const [cancelling, setCancelling] = useState(null);
  const [saving, setSaving] = useState(false);
  // The one PO being accepted: its own button spins, the others wait
  const [accepting, setAccepting] = useState(null);
  const [clientsFound, setClientsFound] = useState([]);
  const { found: foundProducts, search: searchProducts } = useRemoteSearch(`${PATH}/products`, useMemo(() => ({ clientId: form?.clientId }), [form?.clientId]));
  const [open, setOpen] = useState({});
  const report = useListReport({ name: "customer-pos", path: PATH, countsPath: `${PATH}/counts`, tabs: TABS, tabOf, limit: LIMIT, initial: "all" });
  useEffect(() => {
    apiClient.get(`${PATH}/options`).then((res) => setChoices(res.data)).catch((err) => showError("Error", err.message || "Could not load the lists"));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const searchClients = async (term) => {
    const res = await apiClient.get(`${PATH}/options?search=${encodeURIComponent(term)}`);
    setClientsFound(res.data.clients);
    return res.data.clients.map((c) => String(c._id));
  };
  const set = (k, v) => setForm((f) => ({ ...f, [k]: v }));
  const setLine = (i, v) => setForm((f) => ({ ...f, lines: f.lines.map((l, n) => (n === i ? { ...l, ...v } : l)) }));
  const done = async (action, words, failed) => {
    setSaving(true);
    try {
      const result = await action();
      showSuccess("Saved", words);
      setForm(null);
      setCancelling(null);
      report.refetch();
      return result;
    } catch (err) {
      showError(failed, err.response?.data?.message || err.message || "Could not save the customer PO");
      return null;
    } finally {
      setSaving(false);
    }
  };
  const save = async () => {
    const { id, known: _known, ...body } = form;
    if (id) return done(() => apiClient.put(`${PATH}/${id}`, body), "Customer PO saved", "Not saved");
    // A new PO: shown at once under To accept, its products and its PO file box open below it
    const made = await done(() => apiClient.post(PATH, body), "Customer PO saved. Attach its PO file below", "Not saved");
    const madeId = made?.data?._id;
    if (madeId) {
      setOpen((o) => ({ ...o, [madeId]: true }));
      if (report.tab !== "received" && report.tab !== "all") report.setTab("received");
    }
    return made;
  };
  const accept = async (r) => {
    setAccepting(r._id);
    try {
      await done(() => apiClient.post(`${PATH}/${r._id}/accept`, {}), `${r.number} accepted: its Orders are made`, "Not accepted");
    } finally {
      setAccepting(null);
    }
  };
  // Cancelled with a reason (the server's refusal shows in the dialog)
  const cancelPo = async (reason) => {
    await apiClient.post(`${PATH}/${cancelling._id}/cancel`, { reason });
    showSuccess("Saved", `${cancelling.number} cancelled`);
    setCancelling(null);
    report.refetch();
  };

  const keyOf = (r) => r._id;
  /** A received PO back on the form: its saved lines, their products known to the picker */
  const change = async (r) => {
    try {
      const { data } = await apiClient.get(`${PATH}/${r._id}`);
      setForm({
        id: data._id, plantId: data.plantId, clientId: data.clientId, orderModeId: data.orderModeId, poNo: data.poNo, poDate: data.poDate, requestedDelivery: data.requestedDelivery, notes: data.notes,
        known: data.lines.map((l) => ({ _id: l.productId, name: l.productName, code: l.productCode })), lines: data.lines.map((l) => ({ productId: l.productId, paperTypeId: l.paperTypeId || "", quantity: l.quantity, rate: l.rate, deliveryDate: l.deliveryDate, artworkNumber: l.artworkNumber || "" })),
      });
      setClientsFound([{ _id: data.clientId, name: data.clientName }]);
    } catch (err) {
      showError("Error", err.message || "Could not open the customer PO");
    }
  };
  const toggle = (r) => setOpen((o) => ({ ...o, [keyOf(r)]: !o[keyOf(r)] }));

  // The form's running totals: pieces, and the value of the lines that give a rate (the others take the product's)
  const totals = useMemo(() => {
    const lines = form?.lines ?? [];
    const pieces = lines.reduce((t, l) => t + (Number(l.quantity) || 0), 0);
    const priced = lines.filter((l) => l.rate !== "" && l.rate !== null && l.rate !== undefined && Number(l.quantity) > 0);
    return { pieces, value: priced.reduce((t, l) => t + Number(l.quantity) * Number(l.rate), 0), unpriced: lines.filter((l) => Number(l.quantity) > 0).length - priced.length };
  }, [form?.lines]);

  const columns = [
    {
      key: "open", header: "", w: "2rem", render: (r) => {
        const isOpen = !!open[keyOf(r)];
        return <IconButton size="xs" variant="ghost" aria-label={isOpen ? "Hide products" : "Show products"} aria-expanded={isOpen} icon={isOpen ? <FiChevronDown /> : <FiChevronRight />} onClick={(e) => { e.stopPropagation(); toggle(r); }} />;
      },
    },
    {
      key: "po", header: "Customer PO", sort: "poNo", render: (r) => (
        <>
          <Text fontWeight="semibold" color="fg.heading">{r.poNo}</Text>
          <Text fontSize="xs" color="fg.subtle">{r.number}</Text>
        </>
      ),
    },
    { key: "client", header: "Client", sort: "client", render: (r) => r.clientName },
    {
      key: "poDate", header: "PO date", sort: "poDate", render: (r) => (
        <Text as="span" whiteSpace="nowrap">
          {r.poDate ? formatDate(r.poDate) : ""}
          {r.datesDiffer && <Badge ml={2} colorScheme="orange" textTransform="none" fontWeight="normal">Dates differ</Badge>}
        </Text>
      ),
    },
    { key: "products", header: "Products", render: (r) => r.products },
    { key: "pieces", header: "Pieces", isNumeric: true, render: (r) => number(r.totalQuantity) },
    {
      key: "value", header: "Value", isNumeric: true, render: (r) => (
        <Text as="span" whiteSpace="nowrap">
          {money(r.totalValue)}
          {r.unpriced > 0 && <Badge ml={2} colorScheme="orange" textTransform="none" fontWeight="normal">{`${r.unpriced} with no rate`}</Badge>}
        </Text>
      ),
    },
    { key: "due", header: "First due", sort: "delivery", render: (r) => <Text whiteSpace="nowrap">{r.firstDueOn ? formatDate(r.firstDueOn) : ""}</Text> },
    { key: "status", header: "PO Status", sort: "status", render: (r) => <ListStatus type="cpo" doc={r} /> },
  ];

  return (
    <>
      <Helmet><title>Customer POs | Parthoffset</title></Helmet>
      <ListReport
        report={report} testId="cpo-list" tabs={TABS} tabsLabel="Customer POs by status"
        search={{ placeholder: "Search PO, client, product or order", label: "Search customer POs" }}
        actions={mayAdd && <Button size="xs" h="1.75rem" px={3} bg="#275B9B" color="white" _hover={{ bg: "#1f4a7f" }} onClick={() => setForm(blank(choices.plants[0]?._id || ""))}>Add customer PO</Button>}
        columns={columns} rowTestId={(r) => `po-${r.poNo}`} onRowClick={toggle}
        rowActions={(r) => r.status === "received" && mayAdd && <Button size="xs" variant="primary" isLoading={accepting === r._id} isDisabled={!!accepting && accepting !== r._id} onClick={() => accept(r)}>Accept</Button>}
        rowMenu={(r) => [
          { label: "Change", onClick: () => change(r), hidden: r.status !== "received" || !mayChange },
          { label: "Cancel PO", danger: true, onClick: () => setCancelling(r), hidden: r.status === "cancelled" || !mayChange },
        ]}
        below={(r) => open[keyOf(r)] && (
          <>
            <Table size="sm" data-testid={`orders-${r.poNo}`} bg="bg.page" border="1px solid" borderColor="border.default">
              <Thead><Tr>{["Order", "Product", "Pieces", "Due", "Stage", "Timing"].map((h) => <Th key={h} isNumeric={h === "Pieces"}>{h}</Th>)}</Tr></Thead>
              <Tbody>
                {r.orders.map((o, n) => (
                  <Tr key={o._id || n}>
                    <Td>{o._id ? <RowLink to={`/admin/order-received/view/${o._id}`}>{o.number || "Open"}</RowLink> : <Text color="fg.subtle">—</Text>}</Td>
                    <Td>
                      <Text>{o.productName}</Text>
                      {o.artworkNumber && <Text fontSize="xs" color="fg.subtle">{`Artwork ${o.artworkNumber}`}</Text>}
                    </Td>
                    <Td isNumeric>{number(o.quantity)}</Td>
                    <Td whiteSpace="nowrap">{o.dueOn ? formatDate(o.dueOn) : ""}</Td>
                    <Td>{stageWords(o)}</Td>
                    <Td>{o.timing && <Badge colorScheme={TIMING[o.timing] || "gray"} textTransform="none" fontWeight="normal">{o.timing}</Badge>}</Td>
                  </Tr>
                ))}
              </Tbody>
            </Table>
            <Box mt={2}><AttachmentsPanel docType="cpo" docId={r._id} canEdit={mayChange && r.status !== "cancelled"} isCancelled={r.status === "cancelled"} /></Box>
          </>
        )}
        empty={() => "No customer POs here. An Order with no PO number is on the Orders list."}
      />

      <Modal isOpen={!!form} onClose={() => setForm(null)} size="4xl">
        <ModalOverlay />
        {form && (
          <ModalContent>
            <ModalHeader fontSize="md">{form.id ? "Change customer PO" : "Add customer PO"}</ModalHeader>
            <ModalCloseButton isDisabled={saving} />
            <ModalBody>
              <VStack alignItems="stretch" spacing={3}>
                <SimpleGrid columns={{ base: 1, md: 3 }} spacing={3}>
                  <FormControl data-testid="po-client">
                    <CustomFormLabel>Client</CustomFormLabel>
                    <CustomSelect isSearchable onSearch={searchClients} placeholder="Search client" value={form.clientId} onChange={(e) => setForm((f) => ({ ...f, clientId: e.target.value, lines: f.lines.map((l) => ({ ...l, productId: "" })) }))}>
                      {mergeById(choices.clients, clientsFound).map((c) => <option key={c._id} value={c._id}>{c.name}</option>)}
                    </CustomSelect>
                  </FormControl>
                  <FormControl><CustomFormLabel>Customer's PO number</CustomFormLabel><Input size="sm" aria-label="PO number" value={form.poNo} onChange={(e) => set("poNo", e.target.value)} /></FormControl>
                  <FormControl><CustomFormLabel>PO date</CustomFormLabel><Input size="sm" type="date" aria-label="PO date" value={form.poDate || ""} onChange={(e) => set("poDate", e.target.value)} /></FormControl>
                  <FormControl data-testid="po-mode">
                    <CustomFormLabel>Came by</CustomFormLabel>
                    <CustomSelect placeholder="Choose" value={form.orderModeId} onChange={(e) => set("orderModeId", e.target.value)}>
                      {choices.orderModes.map((m) => <option key={m._id} value={m._id}>{m.name}</option>)}
                    </CustomSelect>
                  </FormControl>
                  <FormControl><CustomFormLabel>Requested delivery</CustomFormLabel><Input size="sm" type="date" aria-label="Requested delivery" value={form.requestedDelivery || ""} onChange={(e) => set("requestedDelivery", e.target.value)} /></FormControl>
                  {/* The plant only where there is a choice */}
                  {choices.plants.length > 1 && (
                    <FormControl data-testid="po-plant">
                      <CustomFormLabel>Plant</CustomFormLabel>
                      <CustomSelect value={form.plantId} onChange={(e) => set("plantId", e.target.value)}>
                        {choices.plants.map((p) => <option key={p._id} value={p._id}>{p.name}</option>)}
                      </CustomSelect>
                    </FormControl>
                  )}
                </SimpleGrid>
                <Box overflowX="auto">
                <Table size="sm">
                  <Thead><Tr>{["Product", "Paper type", "Pieces", "Rate", "Artwork no.", "Delivery", ""].map((h) => <Th key={h}>{h}</Th>)}</Tr></Thead>
                  <Tbody>
                    {form.lines.map((l, i) => (
                      <Tr key={i}>
                        <Td minW="18rem" data-testid={`po-line-${i + 1}-product`}>
                          <CustomSelect isSearchable onSearch={searchProducts} isDisabled={!form.clientId} placeholder={form.clientId ? "Search product" : "Choose the client first"} value={l.productId} onChange={(e) => setLine(i, { productId: e.target.value })}>
                            {mergeById(form.known || [], foundProducts).map((p) => <option key={p._id} value={p._id}>{`${p.name}${p.code ? ` (${p.code})` : ""}`}</option>)}
                          </CustomSelect>
                        </Td>
                        <Td minW="9rem" data-testid={`po-line-${i + 1}-paper`}>
                          <CustomSelect placeholder="Choose" value={l.paperTypeId} onChange={(e) => setLine(i, { paperTypeId: e.target.value })}>
                            {(choices.paperTypes || []).map((p) => <option key={p._id} value={p._id}>{p.name}</option>)}
                          </CustomSelect>
                        </Td>
                        <Td><Input size="xs" w="6rem" type="number" min="1" aria-label={`Line ${i + 1} pieces`} value={l.quantity} onChange={(e) => setLine(i, { quantity: e.target.value })} /></Td>
                        <Td><Input size="xs" w="5rem" type="number" min="0" placeholder="Product's" aria-label={`Line ${i + 1} rate`} value={l.rate ?? ""} onChange={(e) => setLine(i, { rate: e.target.value })} /></Td>
                        {/* The client's artwork number, as on their PO (owner 2026-11-26: its Order and SOB carry it, not typed again) */}
                        <Td><Input size="xs" w="8rem" maxLength={20} placeholder="As on their PO" aria-label={`Line ${i + 1} artwork number`} value={l.artworkNumber ?? ""} onChange={(e) => setLine(i, { artworkNumber: e.target.value })} /></Td>
                        <Td><Input size="xs" w="9rem" type="date" aria-label={`Line ${i + 1} delivery`} value={l.deliveryDate || ""} onChange={(e) => setLine(i, { deliveryDate: e.target.value })} /></Td>
                        <Td>{form.lines.length > 1 && <CustomButton variant="outline" style={small} aria-label={`Remove line ${i + 1}`} onClick={() => set("lines", form.lines.filter((_, n) => n !== i))}>Remove</CustomButton>}</Td>
                      </Tr>
                    ))}
                  </Tbody>
                </Table>
                </Box>
                <Flex justify="space-between" align="center" gap={3} wrap="wrap">
                  <CustomButton variant="outline" style={{ ...small, flexShrink: 0, minWidth: "5.5rem" }} onClick={() => set("lines", [...form.lines, NO_LINE])}>Add product</CustomButton>
                  <Text fontSize="sm" color="fg.muted" data-testid="po-totals">
                    {`${number(totals.pieces)} pieces · ${money(totals.value)}`}
                    {totals.unpriced > 0 ? ` + ${totals.unpriced} at the product's rate` : ""}
                  </Text>
                </Flex>
                <Text fontSize="xs" color="fg.subtle">A product not listed is added in the Product master first. An empty rate takes the product's. Once saved, the PO opens under the list to attach its file.</Text>
                <FormControl><CustomFormLabel>Notes</CustomFormLabel><Textarea size="sm" rows={2} aria-label="Notes" value={form.notes || ""} onChange={(e) => set("notes", e.target.value)} /></FormControl>
              </VStack>
            </ModalBody>
            <ModalFooter><Button size="sm" variant="primary" isLoading={saving} onClick={save}>Save</Button></ModalFooter>
          </ModalContent>
        )}
      </Modal>

      <ReasonDialog
        isOpen={!!cancelling} title={cancelling ? `Cancel ${cancelling.poNo} (${cancelling.number})?` : ""} prompt="Its Orders not made yet are dropped. Say why."
        placeholder="Why is it cancelled?" confirmLabel="Cancel this PO" closeLabel="Keep it" onConfirm={cancelPo} onClose={() => setCancelling(null)}
      />
    </>
  );
}
