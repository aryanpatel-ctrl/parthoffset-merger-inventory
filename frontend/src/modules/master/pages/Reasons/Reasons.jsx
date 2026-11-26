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
/** The documents a reason is for, in words; none: every one */
const documentWords = (appliesTo, documents) => (appliesTo?.length ? appliesTo.map((v) => documents.find((d) => d.value === v)?.label || v).join(", ") : "Every document");

/**
 * The reasons an entry gives: per kind a code, its words, whether the entry must add a note or name who, and the
 * documents it is offered on (owner 2026-11-21: every reason list a form offers is here, none typed in the code). The whole company's.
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
  // The documents a reason can be limited to (a cancel reason: an order's, a PO's …)
  const [documents, setDocuments] = useState([]);
  const [kind, setKind] = useState("");
  const [form, setForm] = useState(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    apiClient.get(`${PATH}/options`).then((res) => { setKinds(res.data.kinds); setDocuments(res.data.documents || []); }).catch((err) => showError("Error", err.message || "Could not load the reason kinds"));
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
    const sameDocuments = [...v.appliesTo].sort().join() === [...(was.appliesTo || [])].sort().join();
    if (v.label.trim() === was.label && v.needsNote === was.needsNote && v.needsPerson === !!was.needsPerson && sameDocuments) return setForm(null);
    return send(() => apiClient.put(`${PATH}/${id}`, { label: v.label, needsNote: v.needsNote, needsPerson: v.needsPerson, appliesTo: v.appliesTo }), (r) => `Reason ${r.code} saved`);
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
          { name: "For documents", value: "appliesTo", render: (r) => <Text as="span" noOfLines={1} maxW="14rem">{documentWords(r.appliesTo, documents)}</Text> },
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
        onCreateClick={() => setForm({ kind: kind || "", code: "", label: "", needsNote: false, needsPerson: false, appliesTo: [] })}
        updatePermission={mayChange}
        onEditClick={(r) => setForm({ id: r._id, kindLabel: r.kindLabel, code: r.code, label: r.label, needsNote: r.needsNote, needsPerson: !!r.needsPerson, appliesTo: r.appliesTo || [], was: r })}
        deletePermission={false}
        viewPermission
        actionsWidth={mayChange ? "160px" : null}
        renderExtraActions={mayChange ? (r) => (
          <CustomButton variant="outline" style={small} isDisabled={saving} onClick={() => setStatus(r, r.status === 1 ? 0 : 1)}>{r.status === 1 ? "Deactivate" : "Activate"}</CustomButton>
        ) : null}
        moduleName="reasons"
      />

      <Modal isOpen={!!form} onClose={() => setForm(null)} size="lg">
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
                <Checkbox size="sm" isChecked={form.needsPerson} onChange={(e) => set("needsPerson", e.target.checked)}>The entry must name who (a user is chosen with it)</Checkbox>
                <FormControl>
                  <CustomFormLabel>For documents</CustomFormLabel>
                  <Text fontSize="xs" color="gray.600" mb={1}>None ticked: offered on every document. &quot;Any other document&quot;: on those with no reasons of their own.</Text>
                  <SimpleGrid columns={2} spacingX={3} spacingY={1} data-testid="reason-documents">
                    {documents.map((d) => (
                      <Checkbox key={d.value} size="sm" isChecked={form.appliesTo.includes(d.value)}
                        onChange={(e) => set("appliesTo", e.target.checked ? [...form.appliesTo, d.value] : form.appliesTo.filter((x) => x !== d.value))}>{d.label}</Checkbox>
                    ))}
                  </SimpleGrid>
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
