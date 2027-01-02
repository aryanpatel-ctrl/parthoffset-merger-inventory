import { useEffect, useMemo, useState, useRef } from "react";
import { useLocation } from "react-router-dom";
import { Helmet } from "react-helmet";
import {
  Box, FormControl, FormErrorMessage, Input, Modal, ModalBody, ModalCloseButton, ModalContent, ModalFooter, ModalHeader, ModalOverlay, SimpleGrid,
  Table, Tbody, Td, Text, Th, Thead, Tooltip, Tr,
} from "@chakra-ui/react";
import ListingLayout from "../../../../Admin/layouts/ListingLayout";
import { CustomButton, CustomFormLabel, CustomSelect } from "../../../../shared/components/forms";
import apiClient from "../../../../api/client";
import { useCustomToast } from "../../../../hooks/useCustomToast";
import { getErrorMessage } from "../../../../api/query";
import { printLabels } from "../../../../shared/scan/printLabels";
import { usePermission } from "../../../../hooks/usePermission";
import MasterPick from "../../components/MasterPick";
import { StatusBadge, StatusTabs } from "../../../../shared/list/StatusParts";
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
// The tool cycle (the PDF: Inspect > Ready > Issued > Returned > Inspect): its condition, in a colour
const CONDITION = {
  inspect: { label: "To Inspect", color: "#D69E2E" }, ready: { label: "Ready", color: "#38A169" }, issued: { label: "Issued", color: "#3182CE" },
  damaged: { label: "Damaged", color: "#E53E3E" }, retired: { label: "Retired", color: "#4A5568" },
  // Its life is used up: refurbished (a new life) or allowed some uses more, before the next job takes it
  refurbish: { label: "Refurbish Required", color: "#DD6B20" },
};
// The one next step of each condition (a retired tool is brought back with Activate)
const NEXT = {
  ready: { action: "issue", label: "Issue", title: "Issue" },
  issued: { action: "return", label: "Return", title: "Return" },
  inspect: { action: "inspect", label: "Inspect", title: "Inspect" },
  damaged: { action: "repaired", label: "Repaired", title: "Repaired" },
  refurbish: { action: "life", label: "Refurbish", title: "Refurbish" },
};
// Its present life against its limit: 3,000 / 5,000 (no limit: the uses alone)
const lifeWords = (r) => (r.life?.limit ? `${(r.life.used ?? 0).toLocaleString("en-IN")} / ${r.life.limit.toLocaleString("en-IN")}` : "No limit");
const FIELDS = ["name", "clientId", "productId", "artworkNumber", "supplierId", "ups", "dieType", "reference", "remark", "revision", "location", "maxUses"];
const blank = (kind) => ({ kind, code: "", name: "", clientId: "", productId: "", artworkNumber: "", supplierId: "", ups: "", dieType: "", reference: "", remark: "", revision: "", location: "", maxUses: "" });
const when = (v) => (v ? new Date(v).toLocaleString("en-IN", { day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" }) : "-");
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
  limit("revision", "Revision", 30);
  limit("location", "Location", 100);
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
  // Past its life only by who may authorise it
  const mayAllowLife = hasPermission("tool_life_allow");
  // Opened from Tooling Requests' Inspect tool: the list searched to that tool
  const location = useLocation();
  const [query, setQuery] = useState(location.state?.q || "");
  const [filters, setFilters] = useState([{ columnName: "", searchType: "", searchValue: "" }]);
  const [tab, setTab] = useState("all");
  const [reload, setReload] = useState(0);
  const [choices, setChoices] = useState({ kinds: [], products: [], clients: [], vendors: [] });
  const TABS = useMemo(() => tabsOf(choices.kinds), [choices.kinds]);
  const [form, setForm] = useState(null);
  // A move of the tool cycle being entered (Issue / Return / Inspect / Repaired), and the open tool's history
  const [move, setMove] = useState(null);
  const [history, setHistory] = useState([]);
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
        const [options, vendors] = await Promise.all([apiClient.get(`${PATH}/options`), apiClient.get("/vendor/dropdown")]);
        setChoices((c) => ({ ...c, kinds: options.data.kinds, vendors: vendors.data || [] }));
      } catch (err) {
        showError("Error", err.message || "Could not load the lists to choose from");
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Every product and client only for the form (long lists), once, when it is first opened
  const formLists = useRef(null);
  const loadFormLists = () => {
    formLists.current ??= Promise.all([apiClient.get("/product/dropdown"), apiClient.get("/client/dropdown")])
      .then(([products, clients]) => setChoices((c) => ({ ...c, products: products.data || [], clients: clients.data || [] })))
      .catch((err) => { formLists.current = null; showError("Error", err.message || "Could not load the lists to choose from"); });
    return formLists.current;
  };
  const formOpen = !!form;
  useEffect(() => {
    if (formOpen) loadFormLists();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [formOpen]);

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
        [/The life is/i, "maxUses"],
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
      const [{ data: t }] = await Promise.all([apiClient.get(`${PATH}/${r._id}`), loadFormLists()]);
      const values = Object.fromEntries(FIELDS.map((k) => [k, t[k] === null || t[k] === undefined ? "" : String(t[k])]));
      setForm({ id: t._id, kind: t.kind, kindLabel: t.kindLabel, code: t.code, madeBy: t.madeBy, condition: t.condition, usageCount: t.usageCount, life: t.life, issuedTo: t.issuedTo, ...values, was: values });
      setHistory([]);
      apiClient.get(`${PATH}/${r._id}/moves`).then((res) => setHistory(Array.isArray(res?.data) ? res.data : [])).catch(() => setHistory([]));
    } catch (err) {
      showError("Error", err.message || "Could not open the tool");
    }
  };
  const save = () => {
    const found = checkTool(form);
    setErrors(found);
    if (Object.keys(found).length) return undefined;
    const { id, was, kind, code } = form;
    const value = (k) => (k === "ups" || k === "maxUses" ? (form[k] === "" ? null : Number(form[k])) : form[k] === "" ? null : form[k]);
    if (!id) return send(() => apiClient.post(PATH, { kind, code, ...Object.fromEntries(FIELDS.map((k) => [k, value(k)])) }), (t) => `${t.kindLabel} ${t.code} saved`);
    const changes = Object.fromEntries(FIELDS.filter((k) => form[k] !== was[k]).map((k) => [k, value(k)]));
    if (!Object.keys(changes).length) return setForm(null);
    return send(() => apiClient.put(`${PATH}/${id}`, changes), (t) => `${t.kindLabel} ${t.code} saved`);
  };
  // Made inactive with a reason from Master › Reasons (record cancelled); made active again with none
  const setStatus = (r, status, reason) => send(() => apiClient.post(`${PATH}/${r._id}/status`, { status, ...(reason ? { reason } : {}) }), (t) => `${t.kindLabel} ${t.code} ${t.status ? "is active" : "is inactive"}`);
  const kindLabel = (k) => choices.kinds.find((x) => x.value === k)?.label || k;
  // The next step of the cycle: the move's boxes; Damaged and Repaired say why
  const openMove = (r) => setMove({ tool: r, action: NEXT[r.condition].action, result: "inspect_ok", lifeResult: "refurbished", issuedTo: "", docNumber: "", supplierId: "", uses: "1", note: "", error: "" });
  const moveAction = (m) => (m.action === "inspect" ? m.result : m.action === "life" ? m.lifeResult : m.action);
  const moveNeedsNote = (m) => ["inspect_damaged", "repaired", "refurbished", "allow_use"].includes(moveAction(m));
  const sendMove = async () => {
    const m = move;
    const action = moveAction(m);
    if (moveNeedsNote(m) && !m.note.trim()) return setMove({ ...m, error: "Say why." });
    if (action === "issue" && !m.issuedTo.trim() && !m.docNumber.trim() && !m.supplierId) return setMove({ ...m, error: "Say what it is issued to: the operation, its job or the vendor." });
    if (["return", "allow_use"].includes(action) && !(Number.isInteger(Number(m.uses)) && Number(m.uses) >= 1)) return setMove({ ...m, error: "Uses are a whole number from 1." });
    setSaving(true);
    try {
      const body = { action, note: m.note.trim() || null };
      if (action === "issue") Object.assign(body, { issuedTo: m.issuedTo.trim() || null, docNumber: m.docNumber.trim() || null, supplierId: m.supplierId || null });
      if (["return", "allow_use"].includes(action)) body.uses = Number(m.uses);
      const res = await apiClient.post(`${PATH}/${m.tool._id}/move`, body);
      showSuccess("Saved", `${res.data.kindLabel} ${res.data.code} is ${CONDITION[res.data.condition]?.label.toLowerCase() || res.data.condition}`);
      setMove(null);
      setReload((n) => n + 1);
    } catch (err) {
      setMove({ ...m, error: String(err?.message || "Could not save the move") });
    } finally {
      setSaving(false);
    }
    return undefined;
  };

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
          { name: "Code", value: "code", sortValue: null, render: (r) => <Text as="span" data-testid={`tool-${r.code}`}>{r.code}</Text> },
          { name: "Name", value: "name", sortValue: null, render: (r) => <Text as="span" noOfLines={1} maxW="14rem">{r.name}</Text> },
          { name: "Kind", value: "kind", sortValue: null, render: (r) => r.kindLabel || kindLabel(r.kind) },
          { name: "Client", value: "clientName", sortValue: null, render: (r) => <Text as="span" noOfLines={1} maxW="11rem">{r.clientName || "-"}</Text> },
          { name: "Product", value: "productName", sortValue: null, render: (r) => <Text as="span" noOfLines={1} maxW="12rem">{r.productName || "-"}</Text> },
          { name: "Design No.", value: "artworkNumber", sortValue: null, render: (r) => r.artworkNumber || "-" },
          { name: "UPS", value: "ups", sortValue: null, render: (r) => r.ups ?? "-" },
          { name: "Vendor", value: "supplierName", sortValue: null, render: (r) => r.supplierName || "-" },
          { name: "Made By", value: "madeBy", sortValue: null, render: (r) => r.madeBy || "By hand" },
          { name: "Condition", value: "condition", sortValue: null, render: (r) => (
            <Tooltip label={r.condition === "issued" && r.issuedTo ? `Issued to ${r.issuedTo}` : ""} isDisabled={!(r.condition === "issued" && r.issuedTo)} hasArrow>
              <span><StatusBadge tabs={CONDITION} status={r.condition} /></span>
            </Tooltip>
          ) },
          { name: "Uses", value: "usageCount", sortValue: null, render: (r) => r.usageCount ?? 0 },
          { name: "Life Used", value: "life", sortValue: null, render: (r) => lifeWords(r) },
          { name: "Tool Status", value: (r) => r.status, sortValue: null, render: (r) => <StatusBadge tabs={STATE} status={r.status === 1 ? "active" : "inactive"} /> },
        ]}
        extraButtons={<StatusTabs tabs={TABS} tab={tab} onTab={setTab} testId="tools-tabs" />}
        createPermission={mayAdd}
        onCreateClick={() => { setErrors({}); setForm(blank(TABS[tab].statuses[0] && TABS[tab].statuses[0] !== "inactive" ? TABS[tab].statuses[0] : (choices.kinds[0]?.value || "printing_plate"))); }}
        updatePermission={mayChange}
        onEditClick={(r) => openChange(r)}
        deletePermission={false}
        actionsWidth={mayChange ? "290px" : null}
        renderExtraActions={mayChange ? (r) => (r.status === 1 ? (
          <>
          <CustomButton variant="outline" style={small} onClick={() => printLabels({ title: `${r.code} label`, labels: [{ code: r.code, title: `${r.kindLabel || kindLabel(r.kind)} ${r.code}`, lines: [r.name, r.location ? `Kept at ${r.location}` : null] }] }).catch((e) => showError("Not printed", getErrorMessage(e, "The label could not be made")))} data-testid={`tool-label-${r.code}`}>Label</CustomButton>
          {NEXT[r.condition] && <CustomButton variant="outline" style={small} isDisabled={saving} onClick={() => openMove(r)} data-testid={`tool-next-${r.code}`}>{NEXT[r.condition].label}</CustomButton>}
          <Tooltip label={r.condition === "issued" ? `${r.code} is issued: return it first` : ""} isDisabled={r.condition !== "issued"} shouldWrapChildren hasArrow>
          <CustomAlertDialog
            button={<CustomButton variant="outline" style={small} isDisabled={saving || r.condition === "issued"}>Deactivate</CustomButton>}
            title={`Deactivate ${r.code}`}
            description={`${r.kindLabel || kindLabel(r.kind)} ${r.code} will no longer be chosen for new jobs (worn out or lost).`}
            confirmFunction={(reason) => setStatus(r, 0, reason)}
            confirmButton="Deactivate"
            cancelButton="Close"
            moduleName="tool"
            deactivating
            confirmColorScheme="blue"
          />
          </Tooltip>
          </>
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
                <FormControl isInvalid={!!errors.revision}>
                  <CustomFormLabel>Revision</CustomFormLabel>
                  <Input size="sm" aria-label="Revision" placeholder="e.g. Rev 2" maxLength={30} value={form.revision} onChange={(e) => set("revision", e.target.value)} />
                  {errors.revision && <FormErrorMessage>{errors.revision}</FormErrorMessage>}
                </FormControl>
                <FormControl isInvalid={!!errors.location}>
                  <CustomFormLabel>Location</CustomFormLabel>
                  <Input size="sm" aria-label="Location" placeholder="e.g. Die rack 3" maxLength={100} value={form.location} onChange={(e) => set("location", e.target.value)} />
                  {errors.location && <FormErrorMessage>{errors.location}</FormErrorMessage>}
                </FormControl>
                <FormControl isInvalid={!!errors.maxUses}>
                  <CustomFormLabel>Life (uses before refurbishing)</CustomFormLabel>
                  <Input size="sm" aria-label="Life" inputMode="numeric" placeholder="No limit" value={form.maxUses} onChange={(e) => set("maxUses", e.target.value.replace(/[^0-9]/g, "").slice(0, 9))} />
                  {errors.maxUses && <FormErrorMessage>{errors.maxUses}</FormErrorMessage>}
                </FormControl>
                <FormControl isInvalid={!!errors.remark} gridColumn={{ md: "span 2" }}>
                  <CustomFormLabel>Remark</CustomFormLabel>
                  <Input size="sm" aria-label="Remark" maxLength={500} value={form.remark} onChange={(e) => set("remark", e.target.value)} />
                  {errors.remark && <FormErrorMessage>{errors.remark}</FormErrorMessage>}
                </FormControl>
              </SimpleGrid>
              {form.id && (
                <Box mt={4} data-testid="tool-history">
                  <Text fontSize="sm" fontWeight="600" mb={1}>
                    History · {CONDITION[form.condition]?.label || form.condition} · {form.usageCount ?? 0} uses{form.life?.limit ? ` · life ${lifeWords(form)}` : ""}
                  </Text>
                  <Box overflowX="auto" maxH="14rem" overflowY="auto">
                    <Table size="sm">
                      <Thead><Tr><Th>When</Th><Th>Move</Th><Th>Now</Th><Th>To</Th><Th>Uses</Th><Th>Note</Th><Th>By</Th></Tr></Thead>
                      <Tbody>
                        {history.length ? history.map((h) => (
                          <Tr key={h._id || h.id}>
                            <Td fontSize="xs" whiteSpace="nowrap">{when(h.at)}</Td>
                            <Td fontSize="xs">{h.label}</Td>
                            <Td fontSize="xs">{h.conditionLabel}</Td>
                            <Td fontSize="xs">{h.issuedTo || h.docNumber || h.supplierName || "-"}</Td>
                            <Td fontSize="xs">{h.uses ?? "-"}</Td>
                            <Td fontSize="xs">{h.note || "-"}</Td>
                            <Td fontSize="xs">{h.byName || "-"}</Td>
                          </Tr>
                        )) : <Tr><Td colSpan={7} fontSize="xs">No moves yet</Td></Tr>}
                      </Tbody>
                    </Table>
                  </Box>
                </Box>
              )}
            </ModalBody>
            <ModalFooter><CustomButton onClick={save} isLoading={saving} style={main}>Save</CustomButton></ModalFooter>
          </ModalContent>
        )}
      </Modal>

      <Modal isOpen={!!move} onClose={() => setMove(null)} size="md">
        <ModalOverlay />
        {move && (
          <ModalContent>
            <ModalHeader fontSize="md">{NEXT[move.tool.condition]?.title} {move.tool.code}</ModalHeader>
            <ModalCloseButton isDisabled={saving} />
            <ModalBody>
              <SimpleGrid columns={1} spacing={3}>
                {move.action === "issue" && (
                  <>
                    <FormControl>
                      <CustomFormLabel>Issued to (operation)</CustomFormLabel>
                      <Input size="sm" aria-label="Issued to" placeholder="e.g. Die cutting, Bobst 1" maxLength={200} value={move.issuedTo} onChange={(e) => setMove({ ...move, issuedTo: e.target.value, error: "" })} />
                    </FormControl>
                    <FormControl>
                      <CustomFormLabel>Job No.</CustomFormLabel>
                      <Input size="sm" aria-label="Job No." placeholder="e.g. 261213-B" maxLength={30} value={move.docNumber} onChange={(e) => setMove({ ...move, docNumber: e.target.value, error: "" })} />
                    </FormControl>
                    <FormControl>
                      <CustomFormLabel>Vendor (sent outside)</CustomFormLabel>
                      <CustomSelect isSearchable placeholder="In the factory" value={move.supplierId} onChange={(e) => setMove({ ...move, supplierId: e.target.value, error: "" })}>
                        {choices.vendors.map((v) => <option key={v._id} value={v._id}>{v.vendorName}</option>)}
                      </CustomSelect>
                    </FormControl>
                  </>
                )}
                {move.action === "return" && (
                  <FormControl isRequired>
                    <CustomFormLabel>Uses</CustomFormLabel>
                    <Input size="sm" aria-label="Uses" inputMode="numeric" value={move.uses} onChange={(e) => setMove({ ...move, uses: e.target.value.replace(/[^0-9]/g, "").slice(0, 7), error: "" })} />
                  </FormControl>
                )}
                {move.action === "life" && (
                  <>
                    <FormControl isRequired>
                      <CustomFormLabel>What was done</CustomFormLabel>
                      <CustomSelect aria-label="What was done" value={move.lifeResult} onChange={(e) => setMove({ ...move, lifeResult: e.target.value, error: "" })}>
                        <option value="refurbished">Refurbished: a new life starts</option>
                        {mayAllowLife && <option value="allow_use">Allow use past its life</option>}
                      </CustomSelect>
                    </FormControl>
                    {move.lifeResult === "allow_use" && (
                      <FormControl isRequired>
                        <CustomFormLabel>Uses more</CustomFormLabel>
                        <Input size="sm" aria-label="Uses more" inputMode="numeric" value={move.uses} onChange={(e) => setMove({ ...move, uses: e.target.value.replace(/[^0-9]/g, "").slice(0, 7), error: "" })} />
                      </FormControl>
                    )}
                  </>
                )}
                {move.action === "inspect" && (
                  <FormControl isRequired>
                    <CustomFormLabel>Result</CustomFormLabel>
                    <CustomSelect aria-label="Result" value={move.result} onChange={(e) => setMove({ ...move, result: e.target.value, error: "" })}>
                      <option value="inspect_ok">OK: Ready</option>
                      <option value="inspect_damaged">Damaged: blocked</option>
                    </CustomSelect>
                  </FormControl>
                )}
                <FormControl isRequired={moveNeedsNote(move)} isInvalid={!!move.error}>
                  <CustomFormLabel>{moveNeedsNote(move) ? "Why" : "Note"}</CustomFormLabel>
                  <Input size="sm" aria-label="Note" maxLength={500} value={move.note} onChange={(e) => setMove({ ...move, note: e.target.value, error: "" })} />
                  {move.error && <FormErrorMessage>{move.error}</FormErrorMessage>}
                </FormControl>
              </SimpleGrid>
            </ModalBody>
            <ModalFooter><CustomButton onClick={sendMove} isLoading={saving} style={main} data-testid="tool-move-save">Save</CustomButton></ModalFooter>
          </ModalContent>
        )}
      </Modal>
    </>
  );
}
