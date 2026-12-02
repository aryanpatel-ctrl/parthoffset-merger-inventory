import { useEffect, useState } from "react";
import { Helmet } from "react-helmet";
import {
  Box, Checkbox, FormControl, IconButton, Input, Modal, ModalBody, ModalCloseButton, ModalContent, ModalFooter, ModalHeader, ModalOverlay, Select, SimpleGrid, Spinner, Stack,
  Table, Tbody, Td, Text, Textarea, Th, Thead, Tr,
} from "@chakra-ui/react";
import { FiX } from "react-icons/fi";
import { useQueryClient } from "@tanstack/react-query";
import ListingLayout from "../../../../Admin/layouts/ListingLayout";
import { CustomButton, CustomFormLabel } from "../../../../shared/components/forms";
import apiClient from "../../../../api/client";
import { useCustomToast } from "../../../../hooks/useCustomToast";
import { usePermission } from "../../../../hooks/usePermission";
import { StatusBadge, StatusTabs } from "../../../manufacturing/components/JobSheetParts";
import CustomAlertDialog from "../../../../Admin/components/CustomAlertDialog";
import { ENUMS_QUERY_KEY } from "../../../inventory/hooks/useInventoryEnums";
import MasterHistory from "../../components/MasterHistory";
import { PAYMENT_TERMS_TEMPLATES_KEY, usePaymentTermOptions } from "./usePaymentTermsTemplates";

const PATH = "/inventory/payment-terms-templates";
const small = { height: "1.25rem", fontSize: "0.7rem" };
const main = { height: "1.5rem", fontSize: "0.75rem" };
const cell = { fontSize: "0.75rem", py: 1, px: 1 };
const TABS = {
  all: { label: "All", color: "#275B9B", statuses: ["active", "inactive"] },
  active: { label: "Enabled", color: "#1BC5BD", statuses: ["active"] },
  inactive: { label: "Disabled", color: "#4A5568", statuses: ["inactive"] },
};
const stateOf = (r) => (r.status === 1 ? "active" : "inactive");
const WORDS = { templateName: "Template Name", code: "Code", allocatePaymentBasedOnPaymentTerms: "Allocate Payment Based On Payment Terms", description: "Description", terms: "Payment Terms", status: "Status" };
const MONTHS = "Month(s) after the end of the invoice month";

/** One Payment Terms Template, read only (the list's View): its Payment Terms rows and its change history */
function TemplateView({ id }) {
  const [row, setRow] = useState(null);
  const [error, setError] = useState(null);
  useEffect(() => {
    let live = true;
    apiClient.get(`${PATH}/${id}`)
      .then((res) => { if (live) setRow(res.data); })
      .catch((err) => { if (live) setError(err.response?.data?.message || err.message || "Could not open the Payment Terms Template"); });
    return () => { live = false; };
  }, [id]);
  if (error) return <Text fontSize="sm" color="red.500">{error}</Text>;
  if (!row) return <Spinner size="sm" />;
  return (
    <Stack spacing={5} data-testid="payment-terms-template-view">
      <SimpleGrid columns={{ base: 1, md: 2 }} spacing={4}>
        {[["Template Name", row.templateName], ["Code", row.code], ["Allocate Payment Based On Payment Terms", row.allocatePaymentBasedOnPaymentTerms ? "Yes" : "No"],
          ["Used by", `${row.suppliers} supplier${row.suppliers === 1 ? "" : "s"}, ${row.clients} client${row.clients === 1 ? "" : "s"}`], ["Status", row.status === 1 ? "Enabled" : "Disabled"], ["Description", row.description]]
          .map(([label, v]) => <Box key={label}><Text fontSize="xs" color="gray.500" fontWeight="600">{label}</Text><Text fontSize="sm">{v || "-"}</Text></Box>)}
      </SimpleGrid>
      <Box>
        <Text fontSize="sm" fontWeight="600" mb={1}>Payment Terms</Text>
        <Table size="sm">
          <Thead><Tr>{["No.", "Payment Term", "Description", "Due Date Based On", "Credit Days", "Credit Months", "Invoice Portion (%)"].map((h) => <Th key={h} {...cell}>{h}</Th>)}</Tr></Thead>
          <Tbody>
            {row.terms.map((t) => (
              <Tr key={t._id}><Td {...cell}>{t.lineNo}</Td><Td {...cell}>{t.paymentTerm}</Td><Td {...cell}>{t.description || "-"}</Td><Td {...cell}>{t.dueDateBasedOn}</Td>
                <Td {...cell}>{t.creditDays}</Td><Td {...cell}>{t.creditMonths}</Td><Td {...cell}>{t.invoicePortion}</Td></Tr>
            ))}
          </Tbody>
        </Table>
      </Box>
      <MasterHistory history={row.history} words={WORDS} />
    </Stack>
  );
}

/**
 * Payment Terms Template (ERPNext; report 2026-12-01): the terms a supplier, a client, an RFQ and a PO take: its name and
 * its Payment Terms rows (each a Payment Term, its Description, Due Date Based On, Credit Days / Months and Invoice
 * Portion; the portions add up to 100%). The code is what documents and suppliers keep: it stays. Disabled, never
 * deleted. Rights: paymentTermsTemplate_read, paymentTermsTemplate_create, paymentTermsTemplate_update
 */
export default function PaymentTermsTemplates() {
  const { showSuccess, showError } = useCustomToast();
  const { hasPermission } = usePermission();
  const queryClient = useQueryClient();
  const { terms, dueDateBasedOn } = usePaymentTermOptions();
  const mayAdd = hasPermission("paymentTermsTemplate_create");
  const mayChange = hasPermission("paymentTermsTemplate_update");
  const [query, setQuery] = useState("");
  const [filters, setFilters] = useState([{ columnName: "", searchType: "", searchValue: "" }]);
  const [tab, setTab] = useState("active");
  const [reload, setReload] = useState(0);
  const [form, setForm] = useState(null);
  const [saving, setSaving] = useState(false);
  const set = (key, value) => setForm((f) => ({ ...f, [key]: value }));
  const setRow = (i, key, value) => setForm((f) => ({ ...f, terms: f.terms.map((r, n) => (n === i ? { ...r, [key]: value } : r)) }));
  // A Payment Term picked fills the row from it (ERPNext fetches its fields), the row's own changes after that stay
  const pickTerm = (i, id) => {
    const t = terms.find((x) => x._id === id);
    setForm((f) => ({ ...f, terms: f.terms.map((r, n) => (n === i ? (t ? { paymentTermId: id, paymentTermName: t.paymentTermName, description: t.description || "", dueDateBasedOn: t.dueDateBasedOn, creditDays: String(t.creditDays), creditMonths: String(t.creditMonths), invoicePortion: String(t.invoicePortion) } : { ...r, paymentTermId: "" }) : r)) }));
  };
  const total = form ? Math.round(form.terms.reduce((s, r) => s + (Number(r.invoicePortion) || 0) * 100, 0)) / 100 : 0;

  const send = async (action, words) => {
    setSaving(true);
    try {
      await action();
      showSuccess("Saved", words);
      setForm(null);
      setReload((n) => n + 1);
      queryClient.invalidateQueries({ queryKey: PAYMENT_TERMS_TEMPLATES_KEY });
      queryClient.invalidateQueries({ queryKey: ENUMS_QUERY_KEY });
    } catch (err) {
      showError("Not saved", err.response?.data?.message || err.message || "Could not save the Payment Terms Template");
    } finally {
      setSaving(false);
    }
  };
  const save = () => {
    const body = {
      templateName: form.templateName, allocatePaymentBasedOnPaymentTerms: form.allocatePaymentBasedOnPaymentTerms, description: form.description || null,
      terms: form.terms.map((r) => ({
        paymentTermId: r.paymentTermId, description: r.description || null, dueDateBasedOn: r.dueDateBasedOn, invoicePortion: Number(r.invoicePortion),
        creditDays: r.creditDays === "" ? 0 : Number(r.creditDays), creditMonths: r.creditMonths === "" ? 0 : Number(r.creditMonths),
      })),
    };
    return send(() => (form.id ? apiClient.put(`${PATH}/${form.id}`, body) : apiClient.post(PATH, { ...body, ...(form.code ? { code: form.code } : {}) })), `Payment Terms Template ${form.templateName} is saved`);
  };
  const setStatus = (r, status, reason) => send(() => apiClient.post(`${PATH}/${r._id}/status`, { status, ...(reason ? { reason } : {}) }), `${r.templateName} is ${status ? "enabled" : "disabled"}`);
  const openForm = (r) => setForm(r ? {
    id: r._id, code: r.code, templateName: r.templateName, allocatePaymentBasedOnPaymentTerms: !!r.allocatePaymentBasedOnPaymentTerms, description: r.description || "",
    terms: r.terms.map((t) => ({ paymentTermId: t.paymentTermId, paymentTermName: t.paymentTerm, description: t.description || "", dueDateBasedOn: t.dueDateBasedOn, creditDays: String(t.creditDays), creditMonths: String(t.creditMonths), invoicePortion: String(t.invoicePortion) })),
  } : { code: "", templateName: "", allocatePaymentBasedOnPaymentTerms: false, description: "", terms: [{ paymentTermId: "", description: "", dueDateBasedOn: dueDateBasedOn[0] || "Day(s) after invoice date", creditDays: "", creditMonths: "", invoicePortion: "100" }] });

  return (
    <>
      <Helmet><title>Payment Terms Template | Parthoffset</title></Helmet>
      <ListingLayout
        url={PATH}
        jobSheetStyle
        searchFields={["templateName", "code"]}
        preFilters={{ templateStatus: { $in: TABS[tab].statuses } }}
        query={query}
        setQuery={setQuery}
        filters={filters}
        setFilters={setFilters}
        status="all"
        reload={reload}
        columns={[
          { name: "Template Name", value: "templateName", render: (r) => <Text as="span" fontWeight="semibold">{r.templateName}</Text> },
          { name: "Payment Terms", value: "scheduleWords", render: (r) => r.scheduleWords || "-" },
          { name: "Code", value: "code", render: (r) => r.code },
          { name: "Suppliers", value: "suppliers", render: (r) => r.suppliers ?? 0 },
          { name: "Clients", value: "clients", render: (r) => r.clients ?? 0 },
          { name: "Status", value: "status", render: (r) => <StatusBadge tabs={TABS} status={stateOf(r)} /> },
        ]}
        extraButtons={<StatusTabs tabs={TABS} tab={tab} onTab={setTab} testId="payment-terms-template-tabs" />}
        createPermission={mayAdd}
        onCreateClick={() => openForm(null)}
        updatePermission={mayChange}
        onEditClick={(r) => apiClient.get(`${PATH}/${r._id}`).then((res) => openForm(res.data)).catch((err) => showError("Not opened", err.response?.data?.message || err.message || "Could not open the template"))}
        deletePermission={false}
        viewPermission
        ViewComponent={TemplateView}
        actionsWidth={mayChange ? "160px" : null}
        renderExtraActions={mayChange ? (r) => (
          r.status === 1 ? (
            <CustomAlertDialog
              button={<CustomButton variant="outline" style={small} isDisabled={saving}>Disable</CustomButton>}
              title={`Disable ${r.templateName}`}
              description={`${r.templateName} will no longer be offered on suppliers, clients, RFQs and POs. The ${r.suppliers ?? 0} supplier${r.suppliers === 1 ? "" : "s"}, ${r.clients ?? 0} client${r.clients === 1 ? "" : "s"} and the documents that have it keep it.`}
              confirmFunction={(reason) => setStatus(r, 0, reason)}
              confirmButton="Disable"
              cancelButton="Close"
              moduleName="paymentTermsTemplate"
              deactivating
              confirmColorScheme="blue"
            />
          ) : <CustomButton variant="outline" style={small} isDisabled={saving} onClick={() => setStatus(r, 1)}>Enable</CustomButton>
        ) : null}
        moduleName="payment-terms-templates"
      />

      <Modal isOpen={!!form} onClose={() => setForm(null)} size="4xl">
        <ModalOverlay />
        {form && (
          <ModalContent>
            <ModalHeader fontSize="md">{form.id ? `Payment Terms Template ${form.templateName}` : "New Payment Terms Template"}</ModalHeader>
            <ModalCloseButton isDisabled={saving} />
            <ModalBody>
              <SimpleGrid columns={{ base: 1, md: 2 }} spacing={3}>
                <FormControl isRequired>
                  <CustomFormLabel>Template Name</CustomFormLabel>
                  <Input size="sm" aria-label="Template Name" value={form.templateName} placeholder="50% advance, 50% in 30 days" onChange={(e) => set("templateName", e.target.value)} />
                </FormControl>
                <FormControl>
                  <CustomFormLabel>Code</CustomFormLabel>
                  <Input size="sm" aria-label="Code" value={form.code} isDisabled={!!form.id} placeholder="Made from the name"
                    onChange={(e) => set("code", e.target.value.toLowerCase().replace(/[^a-z0-9_-]/g, "").slice(0, 20))} />
                  <Text fontSize="xs" color="gray.600" mt={1}>{form.id ? "The code stays: suppliers and documents keep it." : "Lower-case letters, digits and _; empty: made from the name."}</Text>
                </FormControl>
                <FormControl gridColumn={{ md: "span 2" }}>
                  <Checkbox size="sm" isChecked={form.allocatePaymentBasedOnPaymentTerms} onChange={(e) => set("allocatePaymentBasedOnPaymentTerms", e.target.checked)}>
                    <Text fontSize="xs">Allocate Payment Based On Payment Terms</Text>
                  </Checkbox>
                </FormControl>
              </SimpleGrid>
              <Text fontSize="sm" fontWeight="600" mt={4} mb={1}>Payment Terms</Text>
              <Box overflowX="auto">
                <Table size="sm" data-testid="template-terms">
                  <Thead><Tr>{["No.", "Payment Term", "Description", "Due Date Based On", "Credit Days", "Credit Months", "Invoice Portion (%)", ""].map((h) => <Th key={h} {...cell}>{h}</Th>)}</Tr></Thead>
                  <Tbody>
                    {form.terms.map((r, i) => (
                      <Tr key={i}>
                        <Td {...cell}>{i + 1}</Td>
                        <Td {...cell} minW="9rem">
                          <Select size="xs" aria-label={`Row ${i + 1} Payment Term`} value={r.paymentTermId} onChange={(e) => pickTerm(i, e.target.value)}>
                            <option value="">Choose</option>
                            {r.paymentTermId && !terms.some((t) => t._id === r.paymentTermId) && <option value={r.paymentTermId}>{r.paymentTermName} (disabled)</option>}
                            {terms.map((t) => <option key={t._id} value={t._id}>{t.paymentTermName}</option>)}
                          </Select>
                        </Td>
                        <Td {...cell} minW="8rem"><Input size="xs" aria-label={`Row ${i + 1} Description`} value={r.description} onChange={(e) => setRow(i, "description", e.target.value)} /></Td>
                        <Td {...cell} minW="12rem">
                          <Select size="xs" aria-label={`Row ${i + 1} Due Date Based On`} value={r.dueDateBasedOn} onChange={(e) => setRow(i, "dueDateBasedOn", e.target.value)}>
                            {dueDateBasedOn.map((d) => <option key={d} value={d}>{d}</option>)}
                          </Select>
                        </Td>
                        <Td {...cell}><Input size="xs" w="4rem" aria-label={`Row ${i + 1} Credit Days`} isDisabled={r.dueDateBasedOn === MONTHS} value={r.creditDays} onChange={(e) => setRow(i, "creditDays", e.target.value.replace(/[^0-9]/g, "").slice(0, 3))} /></Td>
                        <Td {...cell}><Input size="xs" w="4rem" aria-label={`Row ${i + 1} Credit Months`} isDisabled={r.dueDateBasedOn !== MONTHS} value={r.creditMonths} onChange={(e) => setRow(i, "creditMonths", e.target.value.replace(/[^0-9]/g, "").slice(0, 2))} /></Td>
                        <Td {...cell}><Input size="xs" w="4.5rem" aria-label={`Row ${i + 1} Invoice Portion`} value={r.invoicePortion} onChange={(e) => setRow(i, "invoicePortion", e.target.value.replace(/[^0-9.]/g, "").slice(0, 6))} /></Td>
                        <Td {...cell}>
                          <IconButton size="xs" variant="ghost" aria-label={`Remove row ${i + 1}`} icon={<FiX />} isDisabled={form.terms.length === 1}
                            onClick={() => set("terms", form.terms.filter((_, n) => n !== i))} />
                        </Td>
                      </Tr>
                    ))}
                  </Tbody>
                </Table>
              </Box>
              <Box display="flex" justifyContent="space-between" alignItems="center" mt={2}>
                <CustomButton variant="outline" style={small}
                  onClick={() => set("terms", [...form.terms, { paymentTermId: "", description: "", dueDateBasedOn: dueDateBasedOn[0] || "Day(s) after invoice date", creditDays: "", creditMonths: "", invoicePortion: String(Math.max(0, Math.round((100 - total) * 100) / 100) || "") }])}>
                  Add Row
                </CustomButton>
                <Text fontSize="xs" color={total === 100 ? "gray.600" : "red.500"}>Invoice Portions: {total}% (they add up to 100%)</Text>
              </Box>
              <FormControl mt={3}>
                <CustomFormLabel>Description</CustomFormLabel>
                <Textarea size="sm" rows={2} aria-label="Description" value={form.description} onChange={(e) => set("description", e.target.value)} />
              </FormControl>
            </ModalBody>
            <ModalFooter>
              <CustomButton onClick={save} isLoading={saving} style={main} isDisabled={!form.templateName.trim() || total !== 100 || form.terms.some((r) => !r.paymentTermId)}>Save</CustomButton>
            </ModalFooter>
          </ModalContent>
        )}
      </Modal>
    </>
  );
}
