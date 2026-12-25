import { useCallback, useEffect, useMemo, useState } from "react";
import { Helmet } from "react-helmet";
import {
  Box, Flex, FormControl, Input, Modal, ModalBody, ModalCloseButton, ModalContent, ModalFooter, ModalHeader, ModalOverlay, Select, SimpleGrid, Spinner,
  Table, Tbody, Td, Text, Th, Thead, Tr,
} from "@chakra-ui/react";
import apiClient from "../../../../api/client";
import { rowsOf } from "../../../../api/rows";
import { useCustomToast } from "../../../../hooks/useCustomToast";
import { usePermission } from "../../../../hooks/usePermission";
import { mergeById, useRemoteSearch } from "../../../../hooks/useRemoteSearch";
import { CustomButton, CustomFormLabel, CustomMultiSelect, CustomSelect } from "../../../../shared/components/forms";
import { StatusBadge, StatusTabs } from "../../../../shared/list/StatusParts";
import CustomAlertDialog from "../../../../Admin/components/CustomAlertDialog";

const small = { height: "1.25rem", fontSize: "0.7rem" };
const main = { height: "1.5rem", fontSize: "0.75rem" };
const idOf = (x) => (x && typeof x === "object" ? x._id || x.id || "" : x || "");
const th = { fontSize: "xs" };
// The house style capitalises every heading word (theme: th, !important); a unit keeps its own case (µm, not Μm)
const unitOf = (unit) => <Box as="span" textTransform="none">{`(${unit})`}</Box>;
const MATERIAL_ITEMS = "/master-items/material-options";
const STATE = { active: { label: "Active", color: "#1BC5BD" }, inactive: { label: "Inactive", color: "#4A5568" } };
const COVERS = { full: "The whole sheet", outside_gloss: "The sheet less its gloss (drip-off primer)" };

/**
 * The two masters of the owner's coating and lamination document (owner 2026-12-12, "everything from the PDF"): its
 * coating table and its lamination film table, each row with the stock item the MR asks and the Process Options
 * (Coating / Lamination) whose jobs take it. A job's coating and film Kg are worked out from these, as its ink is
 */
const TABS = {
  coating: {
    label: "Coating", path: "/coating-standard", right: "coating", optionPath: "/coating", color: "#805AD5",
    formula: "Kg = sheets × sheet m² × g/m² (coated or uncoated board) ÷ 1000 × (1 + wastage %) + dead-load Kg once a job; drain-back % of the dead-load is expected back after the job",
    blank: { name: "", covers: "full", coatedGsm: "", uncoatedGsm: "", wastagePct: "", deadLoadKg: "", drainRecoveryPct: "", itemId: "", optionIds: [] },
    figures: [
      ["coatedGsm", "Coated board", "g/m²"], ["uncoatedGsm", "Uncoated / Kraft", "g/m²"], ["wastagePct", "Wastage", "%"], ["deadLoadKg", "Dead-load", "Kg"], ["drainRecoveryPct", "Drain-back", "%"],
    ],
    items: [["itemId", "itemName", "Stock item"]],
  },
  film: {
    label: "Lamination film", path: "/lamination-film", right: "lamination", optionPath: "/lamination", color: "#3182CE",
    formula: "Film Kg = sheets × film m² × µm × g/cm³ ÷ 1000 × (1 + spoilage %) + setup Kg once a job; film m² = the narrowest roll 10–20 mm wider than the sheet's feeding side × its other side (no roll widths: the sheet's area). Wet glue Kg = sheets × sheet m² × g/m² ÷ 1000",
    blank: { name: "", microns: "", density: "", spoilagePct: "", setupKg: "", wetGlueGsm: "", rollWidthsMm: "", filmItemId: "", glueItemId: "", optionIds: [] },
    figures: [
      ["microns", "Thickness", "µm"], ["density", "Density", "g/cm³"], ["spoilagePct", "Spoilage", "%"], ["setupKg", "Setup threading", "Kg"], ["wetGlueGsm", "Wet glue (0: thermal)", "g/m²"],
    ],
    items: [["filmItemId", "filmItemName", "Film item"], ["glueItemId", "glueItemName", "Glue item"]],
    lists: [["rollWidthsMm", "Roll widths", "mm", "e.g. 530, 635, 740"]],
  },
};

const fromRow = (tab, r) => {
  const t = TABS[tab];
  const out = { id: idOf(r), name: r.name, optionIds: (r.optionIds || []).map(idOf) };
  if (tab === "coating") out.covers = r.covers || "full";
  for (const [f] of t.figures) out[f] = r[f] ?? "";
  for (const [f] of t.lists || []) out[f] = (r[f] || []).join(", ");
  for (const [f, n] of t.items) { out[f] = idOf(r[f]); out[n] = r[n] || ""; }
  return out;
};

/** A stock item picked among the materials a job may use (Process Options' pasting glue uses it too) */
export function ItemPick({ value, name, onChange, label }) {
  const { found, search } = useRemoteSearch(MATERIAL_ITEMS, {}, 30);
  const [first, setFirst] = useState([]);
  useEffect(() => { apiClient.get(MATERIAL_ITEMS).then((res) => setFirst(rowsOf(res))).catch(() => setFirst([])); }, []);
  const items = mergeById(mergeById(value ? [{ _id: value, name: name || "Chosen item" }] : [], first), found);
  return (
    <CustomSelect isSearchable onSearch={search} placeholder={`Search ${label.toLowerCase()}`} value={value} aria-label={label}
      onChange={(e) => { const it = items.find((x) => String(x._id) === String(e.target.value)); onChange(e.target.value, it?.name || ""); }}>
      {items.map((it) => <option key={it._id} value={it._id}>{it.name}</option>)}
    </CustomSelect>
  );
}

export default function CoatingLamination() {
  const { showSuccess, showError } = useCustomToast();
  const { hasPermission } = usePermission();
  const [tab, setTab] = useState(hasPermission("coating_read") ? "coating" : "film");
  const [shown, setShown] = useState("active");
  const [rows, setRows] = useState(null);
  const [options, setOptions] = useState([]);
  const [form, setForm] = useState(null);
  const [saving, setSaving] = useState(false);
  const t = TABS[tab];
  const mayAdd = hasPermission(`${t.right}_create`);
  const mayChange = hasPermission(`${t.right}_update`);

  const load = useCallback(() => {
    setRows(null);
    Promise.all([apiClient.get(`${t.path}?status=1&limit=500`), apiClient.get(`${t.path}?status=deleted&limit=500`).catch(() => null)])
      .then(([active, inactive]) => setRows([...rowsOf(active), ...rowsOf(inactive)]))
      .catch((err) => { setRows([]); showError("Not loaded", err.message); });
  }, [t.path]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { load(); }, [load]);
  // The Coating (or Lamination) options of Master › Process Options a row may be for
  useEffect(() => {
    apiClient.get(`${t.optionPath}?status=1&limit=500`).then((res) => setOptions(rowsOf(res))).catch(() => setOptions([]));
  }, [t.optionPath]);

  const list = useMemo(() => (rows || []).filter((r) => (shown === "active" ? r.status === 1 : r.status !== 1)), [rows, shown]);
  const tabs = Object.fromEntries(Object.entries(TABS).filter(([, v]) => hasPermission(`${v.right}_read`)).map(([key, v]) => [key, { label: v.label, color: v.color }]));
  const stateTabs = {
    active: { ...STATE.active, label: `Active (${(rows || []).filter((r) => r.status === 1).length})` },
    inactive: { ...STATE.inactive, label: `Inactive (${(rows || []).filter((r) => r.status !== 1).length})` },
  };
  const optionWords = (r) => ((r.options || []).length ? r.options.map((o) => o.name).join(", ") : "None");

  const save = async () => {
    setSaving(true);
    try {
      const { id, ...body } = form;
      for (const [, n] of t.items) delete body[n];
      if (id) await apiClient.put(`${t.path}/${id}`, body);
      else await apiClient.post(t.path, body);
      showSuccess("Saved", `${t.label} ${form.name.trim()} is saved.`);
      setForm(null);
      load();
    } catch (err) {
      showError("Not saved", err.message);
    } finally {
      setSaving(false);
    }
  };
  const setStatus = async (row, status, reason) => {
    try {
      await apiClient.put(`${t.path}/${idOf(row)}`, { status, ...(reason ? { reason } : {}) });
      showSuccess(status === 1 ? "Made active" : "Made inactive", status === 1 ? `${row.name} is worked out for jobs again.` : `${row.name} is no longer worked out for jobs.`);
      load();
    } catch (err) {
      showError("Not changed", err.message);
    }
  };

  return (
    <Box p={4} bg="bg.surface" borderRadius="md">
      <Helmet><title>Coating & Lamination | Parthoffset</title></Helmet>
      <Flex gap={2} mb={3} align="center" wrap="wrap">
        <StatusTabs tabs={tabs} tab={tab} onTab={(x) => { setTab(x); setShown("active"); setForm(null); }} testId="finish-tabs" />
        <StatusTabs tabs={stateTabs} tab={shown} onTab={setShown} testId="finish-states" />
        <Box flex="1" />
        {mayAdd && <CustomButton style={main} onClick={() => setForm({ ...t.blank, optionIds: [] })}>{`Add ${t.label.toLowerCase()}`}</CustomButton>}
      </Flex>
      <Text fontSize="xs" color="gray.500" mb={2} data-testid="finish-formula">{t.formula}</Text>
      {!rows ? <Spinner size="sm" /> : (
        <Box overflowX="auto">
          <Table size="sm" data-testid="finish-standards">
            <Thead bg="#E8F0FE">
              <Tr>
                <Th sx={th}>{t.label}</Th>
                {tab === "coating" && <Th sx={th}>Covers</Th>}
                {t.figures.map(([f, label, unit]) => <Th key={f} sx={th} isNumeric>{label} {unitOf(unit)}</Th>)}
                {(t.lists || []).map(([f, label, unit]) => <Th key={f} sx={th}>{label} {unitOf(unit)}</Th>)}
                {t.items.map(([f, , label]) => <Th key={f} sx={th}>{label}</Th>)}
                <Th sx={th}>For process options</Th><Th sx={th}>Status</Th><Th sx={th}>Actions</Th>
              </Tr>
            </Thead>
            <Tbody>
              {list.length === 0 && <Tr><Td colSpan={12} color="gray.500" fontSize="sm">{shown === "active" ? `No ${t.label.toLowerCase()} yet.` : "None inactive."}</Td></Tr>}
              {list.map((r) => (
                <Tr key={idOf(r)} data-testid={`finish-${r.name}`}>
                  <Td fontWeight="semibold">{r.name}</Td>
                  {tab === "coating" && <Td fontSize="xs">{r.covers === "outside_gloss" ? "Less the gloss" : "Whole sheet"}</Td>}
                  {t.figures.map(([f]) => <Td key={f} isNumeric fontSize="sm">{r[f]}</Td>)}
                  {(t.lists || []).map(([f]) => <Td key={f} fontSize="sm" data-testid={`finish-${f}`} color={(r[f] || []).length ? undefined : "gray.500"}>{(r[f] || []).length ? r[f].join(", ") : "None"}</Td>)}
                  {t.items.map(([f, n]) => <Td key={f} fontSize="xs" color={r[n] ? undefined : "gray.500"}>{r[n] || "Not set"}</Td>)}
                  <Td fontSize="xs" maxW="14rem" color={(r.options || []).length ? undefined : "gray.500"}>{optionWords(r)}</Td>
                  <Td><StatusBadge tabs={STATE} status={r.status === 1 ? "active" : "inactive"} /></Td>
                  <Td whiteSpace="nowrap">
                    {mayChange && r.status === 1 && <CustomButton variant="outline" style={small} aria-label={`Edit ${r.name}`} onClick={() => setForm(fromRow(tab, r))}>Edit</CustomButton>}
                    {mayChange && r.status !== 1 && <CustomButton ml={1} variant="outline" style={small} onClick={() => setStatus(r, 1)}>Activate</CustomButton>}
                    {mayChange && r.status === 1 && (
                      <CustomAlertDialog
                        button={<CustomButton ml={1} variant="outline" style={small}>Deactivate</CustomButton>}
                        title={`Deactivate ${r.name}`}
                        description={`${r.name} will no longer be worked out for jobs. MRs already made keep their lines.`}
                        confirmFunction={(reason) => setStatus(r, 0, reason)}
                        confirmButton="Deactivate"
                        cancelButton="Close"
                        moduleName="processOption"
                        deactivating
                        confirmColorScheme="blue"
                      />
                    )}
                  </Td>
                </Tr>
              ))}
            </Tbody>
          </Table>
        </Box>
      )}

      {form && (
        <Modal isOpen onClose={() => setForm(null)} size="2xl">
          <ModalOverlay />
          <ModalContent data-testid="finish-form">
            <ModalHeader fontSize="md">{form.id ? `Edit ${form.name}` : `Add ${t.label.toLowerCase()}`}</ModalHeader>
            <ModalCloseButton />
            <ModalBody>
              <FormControl isRequired mb={3}>
                <CustomFormLabel>Name</CustomFormLabel>
                <Input size="sm" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} aria-label="Name" />
              </FormControl>
              {tab === "coating" && (
                <FormControl mb={3}>
                  <CustomFormLabel>Covers</CustomFormLabel>
                  <Select size="sm" value={form.covers} onChange={(e) => setForm({ ...form, covers: e.target.value })} aria-label="Covers">
                    {Object.entries(COVERS).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                  </Select>
                </FormControl>
              )}
              <SimpleGrid columns={{ base: 2, md: 3 }} spacing={3} mb={3}>
                {t.figures.map(([f, label, unit]) => (
                  <FormControl key={f} isRequired={["coatedGsm", "uncoatedGsm", "microns", "density"].includes(f)}>
                    <CustomFormLabel>{`${label} (${unit})`}</CustomFormLabel>
                    <Input size="sm" type="number" min="0" step="any" textAlign="right" aria-label={label} value={form[f]} onChange={(e) => setForm({ ...form, [f]: e.target.value })} />
                  </FormControl>
                ))}
              </SimpleGrid>
              {(t.lists || []).map(([f, label, unit, hint]) => (
                <FormControl key={f} mb={3}>
                  <CustomFormLabel>{`${label} (${unit})`}</CustomFormLabel>
                  <Input size="sm" placeholder={hint} aria-label={label} value={form[f]} onChange={(e) => setForm({ ...form, [f]: e.target.value })} />
                </FormControl>
              ))}
              <SimpleGrid columns={{ base: 1, md: t.items.length }} spacing={3} mb={3}>
                {t.items.map(([f, n, label]) => (
                  <FormControl key={f}>
                    <CustomFormLabel>{label}</CustomFormLabel>
                    <ItemPick value={form[f]} name={form[n]} label={label} onChange={(v, nm) => setForm({ ...form, [f]: v, [n]: nm })} />
                  </FormControl>
                ))}
              </SimpleGrid>
              <FormControl data-testid="finish-options">
                <CustomFormLabel>For process options</CustomFormLabel>
                <CustomMultiSelect placeholder={`Choose ${tab === "coating" ? "coatings" : "laminations"}`} value={form.optionIds} hideSelectAll
                  options={options.map((o) => ({ value: idOf(o), label: o.name }))}
                  onChange={(v) => setForm({ ...form, optionIds: Array.isArray(v) ? v.filter(Boolean) : [] })} />
              </FormControl>
            </ModalBody>
            <ModalFooter gap={2}>
              <CustomButton variant="outline" style={main} onClick={() => setForm(null)} isDisabled={saving}>Cancel</CustomButton>
              <CustomButton style={main} onClick={save} isLoading={saving} isDisabled={!form.name.trim()}>Save</CustomButton>
            </ModalFooter>
          </ModalContent>
        </Modal>
      )}
    </Box>
  );
}
