import { useCallback, useEffect, useMemo, useState } from "react";
import { Helmet } from "react-helmet";
import {
  Box, Checkbox, Flex, FormControl, Input, Modal, ModalBody, ModalCloseButton, ModalContent, ModalFooter, ModalHeader, ModalOverlay, Select, Spinner,
  Table, Tbody, Td, Text, Th, Thead, Tr,
} from "@chakra-ui/react";
import apiClient from "../../../../api/client";
import { useCustomToast } from "../../../../hooks/useCustomToast";
import { invalidateDropdown } from "../../../../hooks/useDropdownData";
import { usePermission } from "../../../../hooks/usePermission";
import { CustomButton, CustomFormLabel, CustomMultiSelect } from "../../../../shared/components/forms";
import { StatusBadge, StatusTabs } from "../../../../shared/list/StatusParts";
import CustomAlertDialog from "../../../../Admin/components/CustomAlertDialog";
// A master list's rows: the one reader of every answer shape
import { rowsOf } from "../../../../api/rows";
import { ItemPick } from "../CoatingLamination/CoatingLamination";

const small = { height: "1.25rem", fontSize: "0.7rem" };
const main = { height: "1.5rem", fontSize: "0.75rem" };
const idOf = (x) => (x && typeof x === "object" ? x._id || x.id || "" : x || "");

/** The kinds, each its own master (its API path and rights) */
const KINDS = {
  lamination: { label: "Lamination", path: "/lamination", right: "lamination", color: "#3182CE" },
  coating: { label: "Coating", path: "/coating", right: "coating", color: "#805AD5" },
  binding: { label: "Binding", path: "/binding", right: "binding", color: "#DD6B20" },
  pesting: { label: "Pesting", path: "/pesting", right: "pesting", color: "#1BC5BD" },
  emboss_type: { label: "Emboss type", path: "/emboss-type", right: "emboss_type", color: "#D69E2E" },
  foil_type: { label: "Foil type", path: "/foil-type", right: "foil_type", color: "#B7791F" },
  box_style: { label: "Box style", path: "/box-style", right: "box_style", color: "#2F855A" },
  nvz: { label: "NVZ area", path: "/nvz-area", right: "nvz", color: "#C53030" },
  label_type: { label: "Label type", path: "/label-type", right: "label_type", color: "#2B6CB0" },
  prepress_check: { label: "Prepress check", path: "/prepress-check", right: "prepress_check", color: "#6B46C1" },
};
const STATE = { active: { label: "Active", color: "#1BC5BD" }, inactive: { label: "Inactive", color: "#4A5568" } };
/** A pasting's glue as so many side seams, in words */
const glueWords = (f) => (f === null || f === undefined || f === "" ? "Not set" : Number(f) === 0 ? "No glue" : `${f} × side seam`);
const ROLES = { "": "On its own", base: "Base (a finish may go over it, e.g. Silver)", finish: "Finish (over a base, or alone, e.g. Thermal)" };

/**
 * Process Options (owner 2026-11-21: "all the thing from the master, not anything hard coded"): what the order's
 * Process Selection offers, kind by kind: laminations, coatings, bindings, pestings, emboss types and foil types, and the box styles (SOB, product) and the
 * ArtWork's NVZ areas. The order form
 * offers exactly the active ones here; an option may be for some categories only (none: every category), a lamination
 * says whether it is a base or a finish over one, a coating whether it needs its own plate
 */
export default function ProcessOptions() {
  const { showSuccess, showError } = useCustomToast();
  const { hasPermission } = usePermission();
  const [kind, setKind] = useState("lamination");
  const [shown, setShown] = useState("active");
  const [rows, setRows] = useState(null);
  const [categories, setCategories] = useState([]);
  const [form, setForm] = useState(null);
  const [saving, setSaving] = useState(false);
  const k = KINDS[kind];
  const mayAdd = hasPermission(`${k.right}_create`);
  const mayChange = hasPermission(`${k.right}_update`);

  // The list's Active tab is the active rows only and its "deleted" the inactive ones: both asked, so an option made
  // inactive stays here to be made active again
  const load = useCallback(() => {
    setRows(null);
    Promise.all([apiClient.get(`${k.path}?status=1&limit=500`), apiClient.get(`${k.path}?status=deleted&limit=500`).catch(() => null)])
      .then(([active, inactive]) => setRows([...rowsOf(active), ...rowsOf(inactive)]))
      .catch((err) => { setRows([]); showError("Not loaded", err.message); });
  }, [k.path]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { load(); }, [load]);
  // Every category, to name the ones an option is for (an inactive one too); only active ones are offered
  useEffect(() => {
    Promise.all([apiClient.get("/category?status=1&limit=500"), apiClient.get("/category?status=deleted&limit=500").catch(() => null)])
      .then(([active, inactive]) => setCategories([...rowsOf(active), ...rowsOf(inactive)]))
      .catch(() => setCategories([]));
  }, []);

  const categoryName = (id) => {
    const c = categories.find((x) => idOf(x) === id);
    return c ? `${c.name}${Number(c.status) === 1 ? "" : " (inactive)"}` : "A removed category";
  };
  const list = useMemo(() => (rows || []).filter((r) => (shown === "active" ? r.status === 1 : r.status !== 1)), [rows, shown]);
  const tabs = Object.fromEntries(Object.entries(KINDS).map(([key, v]) => [key, { label: v.label, color: v.color }]));
  const stateTabs = {
    active: { ...STATE.active, label: `Active (${(rows || []).filter((r) => r.status === 1).length})` },
    inactive: { ...STATE.inactive, label: `Inactive (${(rows || []).filter((r) => r.status !== 1).length})` },
  };

  const save = async () => {
    setSaving(true);
    try {
      const body = {
        name: form.name, categoryIds: form.categoryIds,
        ...(kind === "lamination" ? { role: form.role || null } : {}), ...(kind === "coating" ? { needsPlate: form.needsPlate } : {}),
        ...(kind === "pesting" ? { glueFactor: form.glueFactor === "" ? null : form.glueFactor, glueItemId: form.glueItemId || null } : {}),
      };
      if (form.id) await apiClient.put(`${k.path}/${form.id}`, body);
      else await apiClient.post(k.path, body);
      invalidateDropdown(k.path); // the forms keep these lists for 5 minutes: the next one opened shows the change
      showSuccess("Saved", `${k.label} ${form.name.trim()} is saved.`);
      setForm(null);
      load();
    } catch (err) {
      showError("Not saved", err.message);
    } finally {
      setSaving(false);
    }
  };
  // Made inactive with a reason from Master › Reasons (record cancelled); made active again with none
  const setStatus = async (row, status, reason) => {
    try {
      await apiClient.put(`${k.path}/${idOf(row)}`, { status, ...(reason ? { reason } : {}) });
      invalidateDropdown(k.path);
      showSuccess(status === 1 ? "Made active" : "Made inactive", status === 1 ? `${row.name} is offered on orders again.` : `${row.name} is no longer offered on new orders.`);
      load();
    } catch (err) {
      showError("Not changed", err.message);
    }
  };

  return (
    <Box p={4} bg="bg.surface" borderRadius="md">
      <Helmet><title>Process Options | Parthoffset</title></Helmet>
      <Flex gap={2} mb={3} align="center" wrap="wrap">
        <StatusTabs tabs={tabs} tab={kind} onTab={(t) => { setKind(t); setShown("active"); }} testId="option-kinds" />
        <StatusTabs tabs={stateTabs} tab={shown} onTab={setShown} testId="option-states" />
        <Box flex="1" />
        {mayAdd && <CustomButton style={main} onClick={() => setForm({ id: null, name: "", role: "", needsPlate: false, glueFactor: "", glueItemId: "", glueItemName: "", categoryIds: [] })}>{`Add ${k.label.toLowerCase()}`}</CustomButton>}
      </Flex>
      <Text fontSize="xs" color="gray.500" mb={2}>
        The order&apos;s Process Selection offers exactly the active options here. An option for some categories only is offered on their orders; one with no category on every order.
      </Text>
      {!rows ? <Spinner size="sm" /> : (
        <Box overflowX="auto">
          <Table size="sm" data-testid="process-options">
            <Thead bg="#E8F0FE">
              <Tr>
                <Th>{k.label}</Th>
                {kind === "lamination" && <Th>Combines as</Th>}
                {kind === "coating" && <Th>Own plate</Th>}
                {kind === "pesting" && <Th>Glue</Th>}
                {kind === "pesting" && <Th>Glue item</Th>}
                <Th>For categories</Th><Th>Status</Th><Th>Actions</Th>
              </Tr>
            </Thead>
            <Tbody>
              {list.length === 0 && <Tr><Td colSpan={6} color="gray.500" fontSize="sm">{shown === "active" ? `No ${k.label.toLowerCase()} yet: the order form offers none.` : "None inactive."}</Td></Tr>}
              {list.map((r) => (
                <Tr key={idOf(r)} data-testid={`option-${r.name}`}>
                  <Td fontWeight="semibold">{r.name}</Td>
                  {kind === "lamination" && <Td fontSize="xs">{r.role === "base" ? "Base" : r.role === "finish" ? "Finish" : "On its own"}</Td>}
                  {kind === "coating" && <Td fontSize="xs">{r.needsPlate ? "Yes" : "No"}</Td>}
                  {kind === "pesting" && <Td fontSize="xs" data-testid="option-glue">{glueWords(r.glueFactor)}</Td>}
                  {kind === "pesting" && <Td fontSize="xs">{r.glueItemName || "-"}</Td>}
                  <Td fontSize="xs" maxW="18rem">{(r.categoryIds || []).length ? r.categoryIds.map(categoryName).join(", ") : "Every category"}</Td>
                  <Td><StatusBadge tabs={STATE} status={r.status === 1 ? "active" : "inactive"} /></Td>
                  <Td whiteSpace="nowrap">
                    {mayChange && r.status === 1 && (
                      <CustomButton variant="outline" style={small} aria-label={`Edit ${r.name}`}
                        onClick={() => setForm({ id: idOf(r), name: r.name, role: r.role || "", needsPlate: !!r.needsPlate, glueFactor: r.glueFactor ?? "", glueItemId: idOf(r.glueItemId), glueItemName: r.glueItemName || "", categoryIds: r.categoryIds || [] })}>Edit</CustomButton>
                    )}
                    {mayChange && r.status !== 1 && <CustomButton ml={1} variant="outline" style={small} onClick={() => setStatus(r, 1)}>Activate</CustomButton>}
                    {mayChange && r.status === 1 && (
                      <CustomAlertDialog
                        button={<CustomButton ml={1} variant="outline" style={small}>Deactivate</CustomButton>}
                        title={`Deactivate ${r.name}`}
                        description={`${r.name} will no longer be offered on new orders. Orders that have it keep it.`}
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
        <Modal isOpen onClose={() => setForm(null)} size="lg">
          <ModalOverlay />
          <ModalContent data-testid="process-option-form">
            <ModalHeader fontSize="md">{form.id ? `Edit ${form.name}` : `Add ${k.label.toLowerCase()}`}</ModalHeader>
            <ModalCloseButton />
            <ModalBody>
              <FormControl isRequired mb={3}>
                <CustomFormLabel>Name</CustomFormLabel>
                <Input size="sm" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} aria-label="Name" />
              </FormControl>
              {kind === "lamination" && (
                <FormControl mb={3}>
                  <CustomFormLabel>Combines as</CustomFormLabel>
                  <Select size="sm" value={form.role} onChange={(e) => setForm({ ...form, role: e.target.value })} aria-label="Combines as">
                    {Object.entries(ROLES).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                  </Select>
                  <Text fontSize="xs" color="gray.500" mt={1}>On the order: a base and finishes over it may be chosen together; any other lamination is chosen alone.</Text>
                </FormControl>
              )}
              {kind === "coating" && (
                <Checkbox size="sm" mb={3} isChecked={form.needsPlate} onChange={(e) => setForm({ ...form, needsPlate: e.target.checked })}>Needs its own coating plate</Checkbox>
              )}
              {kind === "pesting" && (
                <Flex gap={3} mb={3}>
                  <FormControl flex="1">
                    <CustomFormLabel>Glue (× one side seam)</CustomFormLabel>
                    <Input size="sm" type="number" min={0} max={10} step="0.1" value={form.glueFactor} placeholder="Not set"
                      onChange={(e) => setForm({ ...form, glueFactor: e.target.value })} aria-label="Glue" />
                    <Text fontSize="xs" color="gray.500" mt={1}>0 no glue, 1 a side seam, 2.2 a crash-lock (side seam and two bottom tracks)</Text>
                  </FormControl>
                  <FormControl flex="1">
                    <CustomFormLabel>Glue item</CustomFormLabel>
                    <ItemPick value={form.glueItemId} name={form.glueItemName} label="Glue item" onChange={(v, nm) => setForm({ ...form, glueItemId: v, glueItemName: nm })} />
                  </FormControl>
                </Flex>
              )}
              <FormControl data-testid="option-categories">
                <CustomFormLabel>For categories</CustomFormLabel>
                <CustomMultiSelect placeholder="Every category" value={form.categoryIds} hideSelectAll
                  options={categories.filter((c) => Number(c.status) === 1 || form.categoryIds.includes(idOf(c))).map((c) => ({ value: idOf(c), label: categoryName(idOf(c)) }))}
                  onChange={(v) => setForm({ ...form, categoryIds: Array.isArray(v) ? v.filter(Boolean) : [] })} />
                <Text fontSize="xs" color="gray.500" mt={1}>None: offered on every order. Some: offered only on orders of those categories.</Text>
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
