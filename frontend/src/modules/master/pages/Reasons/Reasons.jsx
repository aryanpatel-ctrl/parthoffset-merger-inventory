import { useEffect, useState } from "react";
import { Helmet } from "react-helmet";
import {
  Checkbox, FormControl, Input, Modal, ModalBody, ModalCloseButton, ModalContent, ModalFooter, ModalHeader, ModalOverlay, Select,
  SimpleGrid, Text,
} from "@chakra-ui/react";
import ListingLayout from "../../../../Admin/layouts/ListingLayout";
import { CustomButton, CustomFormLabel, CustomSelect } from "../../../../shared/components/forms";
import apiClient from "../../../../api/client";
import { useCustomToast } from "../../../../hooks/useCustomToast";
import { usePermission } from "../../../../hooks/usePermission";
import { StatusBadge, StatusTabs } from "../../../manufacturing/components/JobSheetParts";

const serverUrl = import.meta.env.VITE_SERVER_URL;
const PATH = "/inventory/reasons";
const small = { height: "1.25rem", fontSize: "0.7rem" };
const main = { height: "1.5rem", fontSize: "0.75rem" };

/** The tabs (owner 2026-11-17: the Job Sheet Preparation list on the Setup masters; the Inactive tab in place of Show inactive) */
const TABS = {
  all: { label: "All", color: "#275B9B", statuses: ["active", "inactive"] },
  active: { label: "Active", color: "#1BC5BD", statuses: ["active"] },
  inactive: { label: "Inactive", color: "#4A5568", statuses: ["inactive"] },
};
const stateOf = (r) => (r.status === 1 ? "active" : "inactive");

/**
 * The reasons an entry gives: per kind a code, its words, and whether the entry must add a note. The whole company's.
 * The Job Sheet Preparation list (owner 2026-11-17): the kind on the left (as Job Sheet's All Categories), the search
 * box, the tabs, and each row's Actions: View (the reason, read only) and Edit (its form); Deactivate / Activate beside them
 */
export default function Reasons() {
  const { showSuccess, showError } = useCustomToast();
  const { hasPermission } = usePermission();
  const mayAdd = hasPermission("reason_create");
  const mayChange = hasPermission("reason_update");
  const [query, setQuery] = useState("");
  const [filters, setFilters] = useState([{ columnName: "", searchType: "", searchValue: "" }]);
  const [tab, setTab] = useState("active");
  const [reload, setReload] = useState(0);
  const [kinds, setKinds] = useState([]);
  const [kind, setKind] = useState("");
  const [form, setForm] = useState(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    apiClient.get(`${PATH}/options`).then((res) => setKinds(res.data.kinds)).catch((err) => showError("Error", err.message || "Could not load the reason kinds"));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const set = (key, value) => setForm((f) => ({ ...f, [key]: value }));
  const send = async (action, words) => {
    setSaving(true);
    try {
      const res = await action();
      showSuccess("Saved", words(res.data));
      setForm(null);
      setReload((n) => n + 1);
    } catch (err) {
      showError("Not saved", err.message || "Could not save the reason");
    } finally {
      setSaving(false);
    }
  };
  const save = () => {
    const { id, was, ...v } = form;
    if (!id) return send(() => apiClient.post(PATH, v), (r) => `Reason ${r.code} saved`);
    // Nothing changed: nothing to save, and no word of a save
    if (v.label.trim() === was.label && v.needsNote === was.needsNote) return setForm(null);
    return send(() => apiClient.put(`${PATH}/${id}`, { label: v.label, needsNote: v.needsNote }), (r) => `Reason ${r.code} saved`);
  };
  const setStatus = (r, status) => send(() => apiClient.post(`${PATH}/${r._id}/status`, { status }), (saved) => `${saved.code} ${saved.status ? "is active" : "is inactive"}`);

  return (
    <>
      <Helmet><title>Reasons | Parthoffset</title></Helmet>
      <ListingLayout
        url={`${serverUrl}${PATH}${kind ? `?kind=${encodeURIComponent(kind)}` : ""}`}
        jobSheetStyle
        searchFields={["code", "label"]}
        preFilters={{ reasonStatus: { $in: TABS[tab].statuses } }}
        query={query}
        setQuery={setQuery}
        filters={filters}
        setFilters={setFilters}
        status="all"
        reload={reload}
        columns={[
          { name: "Kind", value: "kindLabel", sortValue: "kind", render: (r) => r.kindLabel || "-" },
          { name: "Code", value: "code", render: (r) => <Text as="span" fontWeight="semibold">{r.code}</Text> },
          { name: "Reason", value: "label", render: (r) => <Text as="span" noOfLines={1} maxW="20rem">{r.label}</Text> },
          { name: "Note needed", value: "needsNote", render: (r) => (r.needsNote ? "Yes" : "No") },
          { name: "Reason Status", value: "status", render: (r) => <StatusBadge tabs={TABS} status={stateOf(r)} /> },
        ]}
        extraButtonsLeft={
          <Select size="xs" fontSize="xs" w={{ base: "120px", lg: "150px" }} placeholder="All kinds" value={kind} onChange={(e) => setKind(e.target.value)}
            bg="white" borderRadius="md" borderColor="#4C585B" aria-label="Kind" data-testid="reasons-kind">
            {kinds.map((k) => <option key={k.code} value={k.code}>{k.label}</option>)}
          </Select>
        }
        extraButtons={<StatusTabs tabs={TABS} tab={tab} onTab={setTab} testId="reasons-tabs" />}
        createPermission={mayAdd}
        onCreateClick={() => setForm({ kind: "", code: "", label: "", needsNote: false })}
        updatePermission={mayChange}
        onEditClick={(r) => setForm({ id: r._id, kindLabel: r.kindLabel, code: r.code, label: r.label, needsNote: r.needsNote, was: r })}
        deletePermission={false}
        viewPermission
        actionsWidth={mayChange ? "160px" : null}
        renderExtraActions={mayChange ? (r) => (
          <CustomButton variant="outline" style={small} isDisabled={saving} onClick={() => setStatus(r, r.status === 1 ? 0 : 1)}>{r.status === 1 ? "Deactivate" : "Activate"}</CustomButton>
        ) : null}
        moduleName="reasons"
      />

      <Modal isOpen={!!form} onClose={() => setForm(null)}>
        <ModalOverlay />
        {form && (
          <ModalContent>
            <ModalHeader fontSize="md">{form.id ? `Change ${form.kindLabel} reason ${form.code}` : "Add reason"}</ModalHeader>
            <ModalCloseButton isDisabled={saving} />
            <ModalBody>
              <SimpleGrid columns={1} spacing={3}>
                <Text fontSize="sm" color="gray.600">A reason&apos;s kind and code stay once it is made, because entries keep them. To replace one, make a new reason and make the old one inactive.</Text>
                {!form.id && (
                  <>
                    <FormControl>
                      <CustomFormLabel>Kind</CustomFormLabel>
                      <CustomSelect placeholder="Choose the kind" value={form.kind} onChange={(e) => set("kind", e.target.value)}>
                        {kinds.map((k) => <option key={k.code} value={k.code}>{k.label}</option>)}
                      </CustomSelect>
                    </FormControl>
                    <FormControl><CustomFormLabel>Code</CustomFormLabel><Input size="sm" aria-label="Code" value={form.code} onChange={(e) => set("code", e.target.value.toUpperCase())} /></FormControl>
                  </>
                )}
                <FormControl><CustomFormLabel>Reason</CustomFormLabel><Input size="sm" aria-label="Reason" value={form.label} onChange={(e) => set("label", e.target.value)} /></FormControl>
                <Checkbox size="sm" isChecked={form.needsNote} onChange={(e) => set("needsNote", e.target.checked)}>The entry must add a note</Checkbox>
              </SimpleGrid>
            </ModalBody>
            <ModalFooter><CustomButton onClick={save} isLoading={saving} style={main}>Save</CustomButton></ModalFooter>
          </ModalContent>
        )}
      </Modal>
    </>
  );
}
