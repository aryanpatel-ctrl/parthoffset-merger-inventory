import { useEffect, useState } from "react";
import { Helmet } from "react-helmet";
import {
  Box, FormControl, Input, Modal, ModalBody, ModalCloseButton, ModalContent, ModalFooter, ModalHeader, ModalOverlay, Select, SimpleGrid, Spinner, Stack, Text, Textarea,
} from "@chakra-ui/react";
import { useQueryClient } from "@tanstack/react-query";
import ListingLayout from "../../../../Admin/layouts/ListingLayout";
import { CustomButton, CustomFormLabel } from "../../../../shared/components/forms";
import apiClient from "../../../../api/client";
import { useCustomToast } from "../../../../hooks/useCustomToast";
import { usePermission } from "../../../../hooks/usePermission";
import { StatusBadge, StatusTabs } from "../../../manufacturing/components/JobSheetParts";
import CustomAlertDialog from "../../../../Admin/components/CustomAlertDialog";
import MasterHistory from "../../components/MasterHistory";
import { PAYMENT_TERMS_KEY, usePaymentTermOptions } from "./usePaymentTermsTemplates";

const PATH = "/inventory/payment-terms";
const small = { height: "1.25rem", fontSize: "0.7rem" };
const main = { height: "1.5rem", fontSize: "0.75rem" };
const TABS = {
  all: { label: "All", color: "#275B9B", statuses: ["active", "inactive"] },
  active: { label: "Enabled", color: "#1BC5BD", statuses: ["active"] },
  inactive: { label: "Disabled", color: "#4A5568", statuses: ["inactive"] },
};
const stateOf = (r) => (r.status === 1 ? "active" : "inactive");
const WORDS = { paymentTermName: "Payment Term Name", invoicePortion: "Invoice Portion (%)", dueDateBasedOn: "Due Date Based On", creditDays: "Credit Days", creditMonths: "Credit Months", description: "Description", status: "Status" };
const DUE_FALLBACK = ["Day(s) after invoice date", "Day(s) after the end of the invoice month", "Month(s) after the end of the invoice month"];

const Field = ({ label, children }) => (
  <Box>
    <Text fontSize="xs" color="gray.500" fontWeight="600">{label}</Text>
    <Text fontSize="sm">{children === 0 ? "0" : children || "-"}</Text>
  </Box>
);

/** One Payment Term, read only (the list's View): its fields and its change history */
function PaymentTermView({ id }) {
  const [row, setRow] = useState(null);
  const [error, setError] = useState(null);
  useEffect(() => {
    let live = true;
    apiClient.get(`${PATH}/${id}`)
      .then((res) => { if (live) setRow(res.data); })
      .catch((err) => { if (live) setError(err.response?.data?.message || err.message || "Could not open the Payment Term"); });
    return () => { live = false; };
  }, [id]);
  if (error) return <Text fontSize="sm" color="red.500">{error}</Text>;
  if (!row) return <Spinner size="sm" />;
  return (
    <Stack spacing={5} data-testid="payment-term-view">
      <SimpleGrid columns={{ base: 1, md: 2 }} spacing={4}>
        <Field label="Payment Term Name">{row.paymentTermName}</Field>
        <Field label="Invoice Portion (%)">{row.invoicePortion}</Field>
        <Field label="Due Date Based On">{row.dueDateBasedOn}</Field>
        <Field label="Credit Days">{row.creditDays}</Field>
        <Field label="Credit Months">{row.creditMonths}</Field>
        <Field label="Means">{row.dueWords}</Field>
        <Field label="In templates">{row.templates}</Field>
        <Field label="Status">{row.status === 1 ? "Enabled" : "Disabled"}</Field>
        <Field label="Description">{row.description}</Field>
      </SimpleGrid>
      <MasterHistory history={row.history} words={WORDS} />
    </Stack>
  );
}

/**
 * Payment Term (ERPNext; report 2026-12-01): one way of paying a part of a bill: its name, default Invoice Portion, Due
 * Date Based On, Credit Days / Months. A Payment Terms Template's rows are made of them. Disabled, never deleted.
 * Rights: paymentTerm_read, paymentTerm_create, paymentTerm_update
 */
export default function PaymentTerms() {
  const { showSuccess, showError } = useCustomToast();
  const { hasPermission } = usePermission();
  const queryClient = useQueryClient();
  const { dueDateBasedOn } = usePaymentTermOptions();
  const dueChoices = dueDateBasedOn.length ? dueDateBasedOn : DUE_FALLBACK;
  const mayAdd = hasPermission("paymentTerm_create");
  const mayChange = hasPermission("paymentTerm_update");
  const [query, setQuery] = useState("");
  const [filters, setFilters] = useState([{ columnName: "", searchType: "", searchValue: "" }]);
  const [tab, setTab] = useState("active");
  const [reload, setReload] = useState(0);
  const [form, setForm] = useState(null);
  const [saving, setSaving] = useState(false);
  const set = (key, value) => setForm((f) => ({ ...f, [key]: value }));

  const send = async (action, words) => {
    setSaving(true);
    try {
      await action();
      showSuccess("Saved", words);
      setForm(null);
      setReload((n) => n + 1);
      queryClient.invalidateQueries({ queryKey: PAYMENT_TERMS_KEY });
    } catch (err) {
      showError("Not saved", err.response?.data?.message || err.message || "Could not save the Payment Term");
    } finally {
      setSaving(false);
    }
  };
  const save = () => {
    const body = {
      paymentTermName: form.paymentTermName, invoicePortion: form.invoicePortion === "" ? 100 : Number(form.invoicePortion), dueDateBasedOn: form.dueDateBasedOn,
      creditDays: form.creditDays === "" ? 0 : Number(form.creditDays), creditMonths: form.creditMonths === "" ? 0 : Number(form.creditMonths), description: form.description || null,
    };
    return send(() => (form.id ? apiClient.put(`${PATH}/${form.id}`, body) : apiClient.post(PATH, body)), `Payment Term ${form.paymentTermName} is saved`);
  };
  const setStatus = (r, status, reason) => send(() => apiClient.post(`${PATH}/${r._id}/status`, { status, ...(reason ? { reason } : {}) }), `${r.paymentTermName} is ${status ? "enabled" : "disabled"}`);
  const months = form && form.dueDateBasedOn === "Month(s) after the end of the invoice month";

  return (
    <>
      <Helmet><title>Payment Term | Parthoffset</title></Helmet>
      <ListingLayout
        url={PATH}
        jobSheetStyle
        searchFields={["paymentTermName"]}
        preFilters={{ termStatus: { $in: TABS[tab].statuses } }}
        query={query}
        setQuery={setQuery}
        filters={filters}
        setFilters={setFilters}
        status="all"
        reload={reload}
        columns={[
          { name: "Payment Term Name", value: "paymentTermName", render: (r) => <Text as="span" fontWeight="semibold">{r.paymentTermName}</Text> },
          { name: "Invoice Portion (%)", value: "invoicePortion", render: (r) => r.invoicePortion },
          { name: "Due Date Based On", value: "dueDateBasedOn", render: (r) => r.dueDateBasedOn },
          { name: "Credit Days", value: "creditDays", render: (r) => r.creditDays ?? 0 },
          { name: "Credit Months", value: "creditMonths", render: (r) => r.creditMonths ?? 0 },
          { name: "Status", value: "status", render: (r) => <StatusBadge tabs={TABS} status={stateOf(r)} /> },
        ]}
        extraButtons={<StatusTabs tabs={TABS} tab={tab} onTab={setTab} testId="payment-term-tabs" />}
        createPermission={mayAdd}
        onCreateClick={() => setForm({ paymentTermName: "", invoicePortion: "100", dueDateBasedOn: dueChoices[0], creditDays: "", creditMonths: "", description: "" })}
        updatePermission={mayChange}
        onEditClick={(r) => setForm({ id: r._id, paymentTermName: r.paymentTermName, invoicePortion: String(r.invoicePortion ?? 100), dueDateBasedOn: r.dueDateBasedOn, creditDays: r.creditDays ?? "", creditMonths: r.creditMonths ?? "", description: r.description || "" })}
        deletePermission={false}
        viewPermission
        ViewComponent={PaymentTermView}
        actionsWidth={mayChange ? "160px" : null}
        renderExtraActions={mayChange ? (r) => (
          r.status === 1 ? (
            <CustomAlertDialog
              button={<CustomButton variant="outline" style={small} isDisabled={saving}>Disable</CustomButton>}
              title={`Disable ${r.paymentTermName}`}
              description={`${r.paymentTermName} will no longer be put on new Payment Terms Templates. The ${r.templates ?? 0} template${r.templates === 1 ? "" : "s"} that have it keep it.`}
              confirmFunction={(reason) => setStatus(r, 0, reason)}
              confirmButton="Disable"
              cancelButton="Close"
              moduleName="paymentTerm"
              deactivating
              confirmColorScheme="blue"
            />
          ) : <CustomButton variant="outline" style={small} isDisabled={saving} onClick={() => setStatus(r, 1)}>Enable</CustomButton>
        ) : null}
        moduleName="payment-terms"
      />

      <Modal isOpen={!!form} onClose={() => setForm(null)}>
        <ModalOverlay />
        {form && (
          <ModalContent>
            <ModalHeader fontSize="md">{form.id ? `Payment Term ${form.paymentTermName}` : "New Payment Term"}</ModalHeader>
            <ModalCloseButton isDisabled={saving} />
            <ModalBody>
              <SimpleGrid columns={2} spacing={3}>
                <FormControl isRequired gridColumn="span 2">
                  <CustomFormLabel>Payment Term Name</CustomFormLabel>
                  <Input size="sm" aria-label="Payment Term Name" value={form.paymentTermName} placeholder="Net 30 days" onChange={(e) => set("paymentTermName", e.target.value)} />
                </FormControl>
                <FormControl isRequired>
                  <CustomFormLabel>Invoice Portion (%)</CustomFormLabel>
                  <Input size="sm" aria-label="Invoice Portion" value={form.invoicePortion} inputMode="decimal" onChange={(e) => set("invoicePortion", e.target.value.replace(/[^0-9.]/g, "").slice(0, 6))} />
                </FormControl>
                <FormControl isRequired>
                  <CustomFormLabel>Due Date Based On</CustomFormLabel>
                  <Select size="sm" aria-label="Due Date Based On" value={form.dueDateBasedOn} onChange={(e) => set("dueDateBasedOn", e.target.value)}>
                    {dueChoices.map((d) => <option key={d} value={d}>{d}</option>)}
                  </Select>
                </FormControl>
                <FormControl isDisabled={months}>
                  <CustomFormLabel>Credit Days</CustomFormLabel>
                  <Input size="sm" aria-label="Credit Days" value={form.creditDays} inputMode="numeric" placeholder="0" onChange={(e) => set("creditDays", e.target.value.replace(/[^0-9]/g, "").slice(0, 3))} />
                </FormControl>
                <FormControl isDisabled={!months}>
                  <CustomFormLabel>Credit Months</CustomFormLabel>
                  <Input size="sm" aria-label="Credit Months" value={form.creditMonths} inputMode="numeric" placeholder="0" onChange={(e) => set("creditMonths", e.target.value.replace(/[^0-9]/g, "").slice(0, 2))} />
                </FormControl>
                <FormControl gridColumn="span 2">
                  <CustomFormLabel>Description</CustomFormLabel>
                  <Textarea size="sm" rows={2} aria-label="Description" value={form.description} onChange={(e) => set("description", e.target.value)} />
                </FormControl>
              </SimpleGrid>
            </ModalBody>
            <ModalFooter><CustomButton onClick={save} isLoading={saving} style={main} isDisabled={!form.paymentTermName.trim()}>Save</CustomButton></ModalFooter>
          </ModalContent>
        )}
      </Modal>
    </>
  );
}
