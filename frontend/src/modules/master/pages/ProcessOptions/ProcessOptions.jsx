import { useCallback, useEffect, useMemo, useState } from "react";
import { Helmet } from "react-helmet";
import {
  Box, Checkbox, Flex, FormControl, Input, Modal, ModalBody, ModalCloseButton, ModalContent, ModalFooter, ModalHeader, ModalOverlay, Select, Spinner,
  Table, Tbody, Td, Text, Th, Thead, Tr,
} from "@chakra-ui/react";
import apiClient from "../../../../api/client";
import { useCustomToast } from "../../../../hooks/useCustomToast";
import { usePermission } from "../../../../hooks/usePermission";
import { CustomButton, CustomFormLabel, CustomMultiSelect } from "../../../../shared/components/forms";
import { StatusBadge, StatusTabs } from "../../../manufacturing/components/JobSheetParts";

const small = { height: "1.25rem", fontSize: "0.7rem" };
const main = { height: "1.5rem", fontSize: "0.75rem" };
const idOf = (x) => (x && typeof x === "object" ? x._id || x.id || "" : x || "");
/** A master list's rows ({ data: { data: [...], pagination } }, or a plain list) */
const rowsOf = (res) => (Array.isArray(res?.data) ? res.data : Array.isArray(res?.data?.data) ? res.data.data : []);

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
};
const STATE = { active: { label: "Active", color: "#1BC5BD" }, inactive: { label: "Inactive", color: "#4A5568" } };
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

  const load = useCallback(() => {
    setRows(null);
    apiClient.get(`${k.path}?status=all&limit=500`).then((res) => setRows(rowsOf(res))).catch((err) => { setRows([]); showError("Not loaded", err.message); });
  }, [k.path]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { load(); }, [load]);
  useEffect(() => { apiClient.get("/category?status=1&limit=500").then((res) => setCategories(rowsOf(res))).catch(() => setCategories([])); }, []);

  const categoryName = (id) => categories.find((c) => idOf(c) === id)?.name || "A removed category";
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
      };
      const res = form.id ? await apiClient.put(`${k.path}/${form.id}`, body) : await apiClient.post(k.path, body);
      showSuccess(res?.message || "Saved");
      setForm(null);
      load();
    } catch (err) {
      showError("Not saved", err.message);
    } finally {
      setSaving(false);
    }
  };
  const setStatus = async (row, status) => {
    try {
      await apiClient.put(`${k.path}/${idOf(row)}`, { status });
      showSuccess(`${row.name} ${status === 1 ? "made active" : "made inactive"}`);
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
        {mayAdd && <CustomButton style={main} onClick={() => setForm({ id: null, name: "", role: "", needsPlate: false, categoryIds: [] })}>{`Add ${k.label.toLowerCase()}`}</CustomButton>}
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
                  <Td fontSize="xs" maxW="18rem">{(r.categoryIds || []).length ? r.categoryIds.map(categoryName).join(", ") : "Every category"}</Td>
                  <Td><StatusBadge tabs={STATE} status={r.status === 1 ? "active" : "inactive"} /></Td>
                  <Td whiteSpace="nowrap">
                    {mayChange && r.status === 1 && (
                      <CustomButton variant="outline" style={small} aria-label={`Edit ${r.name}`}
                        onClick={() => setForm({ id: idOf(r), name: r.name, role: r.role || "", needsPlate: !!r.needsPlate, categoryIds: r.categoryIds || [] })}>Edit</CustomButton>
                    )}
                    {mayChange && <CustomButton ml={1} variant="outline" style={small} onClick={() => setStatus(r, r.status === 1 ? 0 : 1)}>{r.status === 1 ? "Deactivate" : "Activate"}</CustomButton>}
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
              <FormControl data-testid="option-categories">
                <CustomFormLabel>For categories</CustomFormLabel>
                <CustomMultiSelect placeholder="Every category" value={form.categoryIds} hideSelectAll
                  options={categories.map((c) => ({ value: idOf(c), label: c.name }))}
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
