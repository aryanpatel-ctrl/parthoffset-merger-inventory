import { useEffect, useMemo, useState } from "react";
import { Helmet } from "react-helmet";
import {
  FormControl, FormErrorMessage, Input, Modal, ModalBody, ModalCloseButton, ModalContent, ModalFooter, ModalHeader, ModalOverlay, SimpleGrid, Text,
} from "@chakra-ui/react";
import ListingLayout from "../../../../Admin/layouts/ListingLayout";
import { CustomButton, CustomFormLabel, CustomSelect } from "../../../../shared/components/forms";
import apiClient from "../../../../api/client";
import { useCustomToast } from "../../../../hooks/useCustomToast";
import { usePermission } from "../../../../hooks/usePermission";
import MasterPick from "../../components/MasterPick";
import { StatusBadge, StatusTabs } from "../../../manufacturing/components/JobSheetParts";
import { EMOJI } from "../../../../utils/partyValidation";
import CustomAlertDialog from "../../../../Admin/components/CustomAlertDialog";

const PATH = "/inventory/tools";
const small = { height: "1.25rem", fontSize: "0.7rem" };
const main = { height: "1.5rem", fontSize: "0.75rem" };

/** A tab per kind (its active tools: the server's kinds, in their words) and one for the inactive ones; each in a colour */
const KIND_COLOURS = ["#3182CE", "#805AD5", "#DD6B20", "#1BC5BD", "#D69E2E", "#38A169", "#E53E3E"];
const tabsOf = (kinds) => ({
  all: { label: "All", color: "#275B9B", statuses: [] },
  ...Object.fromEntries(kinds.map((k, i) => [k.value, { label: k.label, color: KIND_COLOURS[i % KIND_COLOURS.length], statuses: [k.value] }])),
  inactive: { label: "Inactive", color: "#4A5568", statuses: ["inactive"] },
});
const STATE = { active: { label: "Active", color: "#1BC5BD" }, inactive: { label: "Inactive", color: "#4A5568" } };
const FIELDS = ["name", "clientId", "productId", "artworkNumber", "supplierId", "ups", "dieType", "reference", "remark"];
const blank = (kind) => ({ kind, code: "", name: "", clientId: "", productId: "", artworkNumber: "", supplierId: "", ups: "", dieType: "", reference: "", remark: "" });
// The server's tool rules, caught before sending (a blank optional box is fine)
const CODE = /^[A-Z0-9][A-Z0-9/_-]{0,29}$/;
const checkTool = (form) => {
  const found = {};
  const text = (k) => String(form[k] ?? "").trim();
  const limit = (k, label, max) => {
    if (text(k).length > max) found[k] = `${label} can be at most ${max} characters.`;
    else if (EMOJI.test(text(k))) found[k] = "Emojis are not allowed.";
  };
  if (!form.id) {
    if (!text("code")) found.code = "Code is required.";
    else if (!CODE.test(text("code").toUpperCase())) found.code = "Code: capital letters, digits, / _ or - (up to 30 characters).";
  }
  if (!text("name")) found.name = "Name is required.";
  else limit("name", "Name", 100);
  limit("artworkNumber", "Design No.", 50);
  limit("dieType", "Die Type", 50);
  limit("reference", "Reference", 100);
  limit("remark", "Remark", 500);
  if (!form.productId && !text("artworkNumber") && !found.artworkNumber) found.productId = "Choose its product and / or give the design number.";
  if (text("ups") && !(Number.isInteger(Number(text("ups"))) && Number(text("ups")) >= 1 && Number(text("ups")) <= 99999)) found.ups = "UPS is a whole number from 1 to 99999.";
  return found;
};
const idOf = (v) => (v && typeof v === "object" ? v._id || v.id || "" : v || "");

/**
 * The Tool master (Manufacturing › Setup, owner 2026-11-19: "die, plate, emboss block …"): every reusable tool in one
 * list, a tab per kind, one form for each. A tool is for a product and / or a design number, so a repeat order finds
 * it; a process needs its tools before it can start (the Process Master). The Job Sheet Preparation list: the search
 * box, the tabs, each row's Actions (Edit; Deactivate / Activate beside)
 */
export default function Tools() {
  const { showSuccess, showError } = useCustomToast();
  const { hasPermission } = usePermission();
  const mayAdd = hasPermission("machine_create");
  const mayChange = hasPermission("machine_update");
  const [query, setQuery] = useState("");
  const [filters, setFilters] = useState([{ columnName: "", searchType: "", searchValue: "" }]);
  const [tab, setTab] = useState("all");
  const [reload, setReload] = useState(0);
  const [choices, setChoices] = useState({ kinds: [], products: [], clients: [], vendors: [] });
  const TABS = useMemo(() => tabsOf(choices.kinds), [choices.kinds]);
  const [form, setForm] = useState(null);
  const [saving, setSaving] = useState(false);
  // Messages under the boxes (nothing is said until Save is pressed; a box's goes when it is edited)
  const [errors, setErrors] = useState({});
  // An offset die's type from Master › Reasons › Die type (report 2026-12-01)
  const [dieTypes, setDieTypes] = useState([]);
  const loadDieTypes = () => apiClient.get("/inventory/reasons?kind=die_type&pick=1")
    .then((res) => setDieTypes((Array.isArray(res?.data) ? res.data : []).map((r) => ({ value: r.label, label: r.label }))))
    .catch(() => setDieTypes([]));
  useEffect(() => { loadDieTypes(); }, []);
  const addDieType = async (label) => {
    try {
      const code = label.toUpperCase().replace(/[^A-Z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 20) || "OTHER";
      const res = await apiClient.post("/inventory/reasons", { kind: "die_type", code, label });
      await loadDieTypes();
      showSuccess("Die type added", `${res?.data?.label || label} is in Master › Reasons › Die type`);
      return res?.data?.label || label;
    } catch (err) {
      showError("Die type not added", err.response?.data?.message || err.message || "Could not add the die type");
      throw err;
    }
  };

  useEffect(() => {
    (async () => {
      try {
        const [options, products, clients, vendors] = await Promise.all([
          apiClient.get(`${PATH}/options`), apiClient.get("/product/dropdown"), apiClient.get("/client/dropdown"), apiClient.get("/vendor/dropdown"),
        ]);
        setChoices({ kinds: options.data.kinds, products: products.data || [], clients: clients.data || [], vendors: vendors.data || [] });
      } catch (err) {
        showError("Error", err.message || "Could not load the lists to choose from");
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const set = (key, value) => setForm((f) => {
    setErrors((e) => (e[key] || (key === "artworkNumber" && e.productId) || (key === "productId" && e.productId) ? { ...e, [key]: "", ...(key === "artworkNumber" || key === "productId" ? { productId: "" } : {}) } : e));
    const next = { ...f, [key]: value };
    // A product is its client's: choosing it sets the client
    if (key === "productId" && value) next.clientId = idOf(choices.products.find((p) => p._id === value)?.client) || f.clientId;
    // Another client: the product of the first one no longer fits (the server refuses it)
    if (key === "clientId" && value && f.productId && idOf(choices.products.find((p) => p._id === f.productId)?.client) !== value) next.productId = "";
    return next;
  });
  const products = useMemo(() => (form?.clientId ? choices.products.filter((p) => idOf(p.client) === form.clientId || p._id === form.productId) : choices.products), [choices.products, form?.clientId, form?.productId]);
  const send = async (action, words) => {
    setSaving(true);
    try {
      const res = await action();
      showSuccess("Saved", words(res.data));
      setForm(null);
      setReload((n) => n + 1);
    } catch (err) {
      // A refusal that belongs to one box is shown under it, not as a toast
      const message = String(err?.message || "Could not save the tool");
      const own = [
        [/already exists|code/i, "code"],
        [/Say what the .* is for/i, "productId"],
        [/UPS/i, "ups"],
        [/design number/i, "artworkNumber"],
        [/die type/i, "dieType"],
      ].find(([re]) => re.test(message));
      if (own) setErrors((e) => ({ ...e, [own[1]]: message }));
      else showError("Not saved", message);
    } finally {
      setSaving(false);
    }
  };
  const openChange = async (r) => {
    setErrors({});
    try {
      const { data: t } = await apiClient.get(`${PATH}/${r._id}`);
      const values = Object.fromEntries(FIELDS.map((k) => [k, t[k] === null || t[k] === undefined ? "" : String(t[k])]));
      setForm({ id: t._id, kind: t.kind, kindLabel: t.kindLabel, code: t.code, madeBy: t.madeBy, ...values, was: values });
    } catch (err) {
      showError("Error", err.message || "Could not open the tool");
    }
  };
  const save = () => {
    const found = checkTool(form);
    setErrors(found);
    if (Object.keys(found).length) return undefined;
    const { id, was, kind, code } = form;
    const value = (k) => (k === "ups" ? (form.ups === "" ? null : Number(form.ups)) : form[k] === "" ? null : form[k]);
    if (!id) return send(() => apiClient.post(PATH, { kind, code, ...Object.fromEntries(FIELDS.map((k) => [k, value(k)])) }), (t) => `${t.kindLabel} ${t.code} saved`);
    const changes = Object.fromEntries(FIELDS.filter((k) => form[k] !== was[k]).map((k) => [k, value(k)]));
    if (!Object.keys(changes).length) return setForm(null);
    return send(() => apiClient.put(`${PATH}/${id}`, changes), (t) => `${t.kindLabel} ${t.code} saved`);
  };
  // Made inactive with a reason from Master › Reasons (record cancelled); made active again with none
  const setStatus = (r, status, reason) => send(() => apiClient.post(`${PATH}/${r._id}/status`, { status, ...(reason ? { reason } : {}) }), (t) => `${t.kindLabel} ${t.code} ${t.status ? "is active" : "is inactive"}`);
  const kindLabel = (k) => choices.kinds.find((x) => x.value === k)?.label || k;

  return (
    <>
      <Helmet><title>Tools | Parthoffset</title></Helmet>
      <ListingLayout
        url={PATH}
        jobSheetStyle
        searchFields={["code", "name", "artworkNumber"]}
        preFilters={TABS[tab].statuses.length ? { toolTab: { $in: TABS[tab].statuses } } : {}}
        query={query}
        setQuery={setQuery}
        filters={filters}
        setFilters={setFilters}
        status="all"
        reload={reload}
        columns={[
          { name: "Code", value: "code", sortValue: null, render: (r) => <Text as="span" fontWeight="semibold" data-testid={`tool-${r.code}`}>{r.code}</Text> },
          { name: "Name", value: "name", sortValue: null, render: (r) => <Text as="span" noOfLines={1} maxW="14rem">{r.name}</Text> },
          { name: "Kind", value: "kind", sortValue: null, render: (r) => r.kindLabel || kindLabel(r.kind) },
          { name: "Client", value: "clientName", sortValue: null, render: (r) => <Text as="span" noOfLines={1} maxW="11rem">{r.clientName || "-"}</Text> },
          { name: "Product", value: "productName", sortValue: null, render: (r) => <Text as="span" noOfLines={1} maxW="12rem">{r.productName || "-"}</Text> },
          { name: "Design No.", value: "artworkNumber", sortValue: null, render: (r) => r.artworkNumber || "-" },
          { name: "UPS", value: "ups", sortValue: null, render: (r) => r.ups ?? "-" },
          { name: "Vendor", value: "supplierName", sortValue: null, render: (r) => r.supplierName || "-" },
          { name: "Made By", value: "madeBy", sortValue: null, render: (r) => r.madeBy || "By hand" },
          { name: "Tool Status", value: (r) => r.status, sortValue: null, render: (r) => <StatusBadge tabs={STATE} status={r.status === 1 ? "active" : "inactive"} /> },
        ]}
        extraButtons={<StatusTabs tabs={TABS} tab={tab} onTab={setTab} testId="tools-tabs" />}
        createPermission={mayAdd}
        onCreateClick={() => { setErrors({}); setForm(blank(TABS[tab].statuses[0] && TABS[tab].statuses[0] !== "inactive" ? TABS[tab].statuses[0] : (choices.kinds[0]?.value || "printing_plate"))); }}
        updatePermission={mayChange}
        onEditClick={(r) => openChange(r)}
        deletePermission={false}
        actionsWidth={mayChange ? "160px" : null}
        renderExtraActions={mayChange ? (r) => (r.status === 1 ? (
          <CustomAlertDialog
            button={<CustomButton variant="outline" style={small} isDisabled={saving}>Deactivate</CustomButton>}
            title={`Deactivate ${r.code}`}
            description={`${r.kindLabel || kindLabel(r.kind)} ${r.code} will no longer be chosen for new jobs (worn out or lost).`}
            confirmFunction={(reason) => setStatus(r, 0, reason)}
            confirmButton="Deactivate"
            cancelButton="Close"
            moduleName="tool"
            deactivating
            confirmColorScheme="blue"
          />
        ) : (
          <CustomButton variant="outline" style={small} isDisabled={saving} onClick={() => setStatus(r, 1)}>Activate</CustomButton>
        )) : null}
        moduleName="tools"
      />

      <Modal isOpen={!!form} onClose={() => setForm(null)} size="lg">
        <ModalOverlay />
        {form && (
          <ModalContent>
            <ModalHeader fontSize="md">{form.id ? `Change ${form.kindLabel} ${form.code}` : "Add a tool"}</ModalHeader>
            <ModalCloseButton isDisabled={saving} />
            <ModalBody>
              <SimpleGrid columns={{ base: 1, md: 2 }} spacing={3}>
                <Text fontSize="sm" color="gray.600" gridColumn={{ md: "span 2" }}>
                  {form.id
                    ? `Its kind and code stay. ${form.madeBy ? `Made by ${form.madeBy}.` : "Entered by hand."}`
                    : "A tool is for a product and / or a design number, so a repeat order finds it. Its kind and code stay once it is added."}
                </Text>
                {!form.id && (
                  <>
                    <FormControl isRequired>
                      <CustomFormLabel>Kind</CustomFormLabel>
                      <CustomSelect aria-label="Kind" value={form.kind} onChange={(e) => setForm((f) => ({ ...f, kind: e.target.value, dieType: e.target.value === "offset_die" ? f.dieType : "" }))}>
                        {choices.kinds.map((k) => <option key={k.value} value={k.value}>{k.label}</option>)}
                      </CustomSelect>
                    </FormControl>
                    <FormControl isRequired isInvalid={!!errors.code}>
                      <CustomFormLabel>Code</CustomFormLabel>
                      <Input size="sm" aria-label="Code" placeholder="e.g. PP-1024" maxLength={30} value={form.code} onChange={(e) => set("code", e.target.value.toUpperCase())} />
                      {errors.code && <FormErrorMessage>{errors.code}</FormErrorMessage>}
                    </FormControl>
                  </>
                )}
                <FormControl isRequired isInvalid={!!errors.name} gridColumn={{ md: "span 2" }}>
                  <CustomFormLabel>Name</CustomFormLabel>
                  <Input size="sm" aria-label="Name" maxLength={100} value={form.name} onChange={(e) => set("name", e.target.value)} />
                  {errors.name && <FormErrorMessage>{errors.name}</FormErrorMessage>}
                </FormControl>
                <FormControl>
                  <CustomFormLabel>Client</CustomFormLabel>
                  <CustomSelect isSearchable placeholder="No client" value={form.clientId} onChange={(e) => set("clientId", e.target.value)}>
                    {choices.clients.map((c) => <option key={c._id} value={c._id}>{c.clientName}</option>)}
                  </CustomSelect>
                </FormControl>
                <FormControl isInvalid={!!errors.productId}>
                  <CustomFormLabel>Product</CustomFormLabel>
                  <CustomSelect isSearchable placeholder="No product" value={form.productId} onChange={(e) => set("productId", e.target.value)}>
                    {products.map((p) => <option key={p._id} value={p._id}>{p.productName}</option>)}
                  </CustomSelect>
                  {errors.productId && <FormErrorMessage>{errors.productId}</FormErrorMessage>}
                </FormControl>
                <FormControl isInvalid={!!errors.artworkNumber}>
                  <CustomFormLabel>Design No.</CustomFormLabel>
                  <Input size="sm" aria-label="Design No." maxLength={50} value={form.artworkNumber} onChange={(e) => set("artworkNumber", e.target.value)} />
                  {errors.artworkNumber && <FormErrorMessage>{errors.artworkNumber}</FormErrorMessage>}
                </FormControl>
                <FormControl isInvalid={!!errors.ups}>
                  <CustomFormLabel>UPS</CustomFormLabel>
                  <Input size="sm" aria-label="UPS" inputMode="numeric" value={form.ups} onChange={(e) => set("ups", e.target.value.replace(/[^0-9]/g, "").slice(0, 5))} />
                  {errors.ups && <FormErrorMessage>{errors.ups}</FormErrorMessage>}
                </FormControl>
                <FormControl>
                  <CustomFormLabel>Vendor</CustomFormLabel>
                  <CustomSelect isSearchable placeholder="No vendor" value={form.supplierId} onChange={(e) => set("supplierId", e.target.value)}>
                    {choices.vendors.map((v) => <option key={v._id} value={v._id}>{v.vendorName}</option>)}
                  </CustomSelect>
                </FormControl>
                {form.kind === "offset_die" && (
                  <FormControl isInvalid={!!errors.dieType}>
                    <CustomFormLabel>Die Type</CustomFormLabel>
                    <MasterPick label="Die Type" value={form.dieType} options={dieTypes} canAdd={hasPermission("reason_create")} onAdd={addDieType} onChange={(label) => set("dieType", label)} />
                    {errors.dieType && <FormErrorMessage>{errors.dieType}</FormErrorMessage>}
                  </FormControl>
                )}
                <FormControl isInvalid={!!errors.reference}>
                  <CustomFormLabel>Reference</CustomFormLabel>
                  <Input size="sm" aria-label="Reference" placeholder="e.g. rack or drawer" maxLength={100} value={form.reference} onChange={(e) => set("reference", e.target.value)} />
                  {errors.reference && <FormErrorMessage>{errors.reference}</FormErrorMessage>}
                </FormControl>
                <FormControl isInvalid={!!errors.remark} gridColumn={{ md: "span 2" }}>
                  <CustomFormLabel>Remark</CustomFormLabel>
                  <Input size="sm" aria-label="Remark" maxLength={500} value={form.remark} onChange={(e) => set("remark", e.target.value)} />
                  {errors.remark && <FormErrorMessage>{errors.remark}</FormErrorMessage>}
                </FormControl>
              </SimpleGrid>
            </ModalBody>
            <ModalFooter><CustomButton onClick={save} isLoading={saving} style={main}>Save</CustomButton></ModalFooter>
          </ModalContent>
        )}
      </Modal>
    </>
  );
}
