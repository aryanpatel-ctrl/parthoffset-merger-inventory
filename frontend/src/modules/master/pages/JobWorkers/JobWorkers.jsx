import { useEffect, useState } from "react";
import { Helmet } from "react-helmet";
import { Badge, Box, HStack, Input, Select, SimpleGrid, Text, Wrap, WrapItem } from "@chakra-ui/react";
import ListingLayout from "../../../../Admin/layouts/ListingLayout";
import apiClient from "../../../../api/client";
import { usePermission } from "../../../../hooks/usePermission";
import { useDocAction } from "../../../../shared/doc/useFlowDoc";
import ErpDialog from "../../../../shared/erp/ErpDialog";
import { StatusBadge, StatusTabs } from "../../../manufacturing/components/JobSheetParts";

const TABS = {
  all: { label: "All", color: "#275B9B", statuses: ["active", "inactive"] },
  active: { label: "Active", color: "#1BC5BD", statuses: ["active"] },
  inactive: { label: "Inactive", color: "#4A5568", statuses: ["inactive"] },
};
const FIELDS = [
  ["name", "Name *"], ["phone", "Phone"], ["contactName", "Contact person"], ["email", "Email"],
  ["gstRegistrationType", "GST registration"], ["gstin", "GSTIN"],
  ["address", "Address"], ["city", "City"], ["state", "State"], ["pincode", "PIN code"],
];
const EMPTY = { ...Object.fromEntries(FIELDS.map(([k]) => [k, ""])), gstRegistrationType: "unregistered", mode: "new", supplierId: "" };
const idOf = (x) => (x ? x._id ?? x.id ?? x : "");

const Field = ({ label, children }) => (
  <Box><Text fontSize="xs" color="fg.muted" mb={1}>{label}</Text>{children}</Box>
);

/**
 * Master › Job Workers (owner 2026-12-03): the job workers a step goes Outward to, their own list (no process set up
 * anywhere: the step's Operation Card asks In house or Outward). Each is a supplier underneath (its challans, orders and
 * GST need one): added new here, or an existing supplier added to the list; made inactive, never deleted. With each,
 * the processes it ran for us and its open orders. Kept with the supplier rights
 */
export default function JobWorkers() {
  const { hasPermission } = usePermission();
  const mayAdd = hasPermission("supplier_create");
  const mayChange = hasPermission("supplier_update");
  const { busy, act } = useDocAction();
  const [query, setQuery] = useState("");
  const [filters, setFilters] = useState([{ columnName: "", searchType: "", searchValue: "" }]);
  const [tab, setTab] = useState("active");
  const [reload, setReload] = useState(0);
  const [form, setForm] = useState(null);
  const [found, setFound] = useState([]);
  const set = (k, v) => setForm((f) => ({ ...f, [k]: v }));
  // Suppliers not on the list yet, to add one (searched as typed)
  useEffect(() => {
    if (!form || form._id || form.mode !== "existing") return undefined;
    let live = true;
    const t = setTimeout(() => {
      apiClient.get(`/job-worker/suppliers?q=${encodeURIComponent(form.search ?? "")}`).then((res) => live && setFound(res.data ?? [])).catch(() => live && setFound([]));
    }, 250);
    return () => { live = false; clearTimeout(t); };
  }, [form?.mode, form?.search, form?._id]); // eslint-disable-line react-hooks/exhaustive-deps

  const registered = form?.gstRegistrationType === "registered";
  const problems = !form ? [] : form.mode === "existing" && !form._id ? [!form.supplierId ? "Choose the supplier" : ""].filter(Boolean) : [
    !form.name.trim() ? "Give the job worker's name" : "",
    registered && !form.gstin.trim() ? "A registered job worker needs its GSTIN" : "",
    !registered && form.gstin.trim() ? "An unregistered job worker has no GSTIN: choose Registered or clear it" : "",
    form.phone.trim() && !/^[0-9+\- ]{6,15}$/.test(form.phone.trim()) ? "The phone is digits (6 to 15)" : "",
    form.pincode.trim() && !/^[1-9][0-9]{5}$/.test(form.pincode.trim()) ? "The PIN code is 6 digits" : "",
  ].filter(Boolean);
  const save = async () => {
    const body = form.mode === "existing" && !form._id ? { supplierId: form.supplierId }
      : Object.fromEntries(FIELDS.map(([k]) => [k, form[k].trim() === "" ? null : form[k].trim()]));
    const done = await act(() => (form._id ? apiClient.put(`/job-worker/${form._id}`, body) : apiClient.post("/job-worker", body)),
      { title: "Saved", message: form._id ? `${form.name} saved` : "Added to the Job Workers list" }, "Not saved");
    if (done) { setForm(null); setReload((k) => k + 1); }
  };
  const setStatus = async (r, status) => {
    if (await act(() => apiClient.post(`/job-worker/${r._id}/status`, { status }), { title: "Saved", message: `${r.name} is ${status ? "active" : "inactive"}` }, "Not saved")) setReload((k) => k + 1);
  };

  return (
    <>
      <Helmet><title>Job Workers | Parthoffset</title></Helmet>
      <ListingLayout
        url="/job-worker"
        jobSheetStyle
        searchFields={["name"]}
        preFilters={{ workerStatus: { $in: TABS[tab].statuses } }}
        query={query}
        setQuery={setQuery}
        filters={filters}
        setFilters={setFilters}
        status="all"
        reload={reload}
        columns={[
          { name: "Job Worker", value: "name", render: (r) => <Text as="span" fontWeight="semibold" data-testid={`job-worker-${r.code}`}>{r.name}</Text> },
          { name: "Code", value: "code", sortValue: null, render: (r) => <Text as="span" fontSize="xs" color="fg.subtle">{r.code}</Text> },
          { name: "Processes done for us", value: "processes", sortValue: null, render: (r) => ((r.processes ?? []).length ? (
            <Wrap spacing={1}>{r.processes.map((p) => <WrapItem key={p}><Badge fontSize="10px" textTransform="none" variant="subtle" colorScheme="blue">{p}</Badge></WrapItem>)}</Wrap>
          ) : <Text as="span" fontSize="xs" color="fg.subtle">None yet</Text>) },
          { name: "City", value: "city", sortValue: null, render: (r) => r.city || "-" },
          { name: "Phone", value: "phone", sortValue: null, render: (r) => r.phone || "-" },
          { name: "GSTIN", value: "gstin", sortValue: null, render: (r) => r.gstin || <Text as="span" fontSize="xs" color="fg.subtle">Unregistered</Text> },
          { name: "Open orders", value: "openOrders", sortValue: null, render: (r) => (r.openOrders ? <Badge colorScheme="orange" variant="subtle" fontSize="10px">{r.openOrders}</Badge> : "-") },
          { name: "Status", value: "workerStatus", sortValue: null, render: (r) => <StatusBadge tabs={TABS} status={r.status === 1 ? "active" : "inactive"} /> },
        ]}
        extraButtons={<StatusTabs tabs={TABS} tab={tab} onTab={setTab} testId="job-worker-tabs" />}
        createPermission={mayAdd}
        onCreateClick={() => setForm({ ...EMPTY })}
        updatePermission={mayChange}
        onEditClick={(r) => setForm({ ...EMPTY, ...Object.fromEntries(FIELDS.map(([k]) => [k, r[k] === null || r[k] === undefined ? "" : String(r[k])])), mode: "new", _id: idOf(r) })}
        deletePermission={false}
        viewPermission={false}
        actionsWidth={mayChange ? "160px" : null}
        renderExtraActions={mayChange ? (r) => (
          <Text as="button" type="button" fontSize="xs" color={r.status === 1 ? "indicator.red.fg" : "fg.link"} onClick={() => setStatus(r, r.status === 1 ? 0 : 1)} data-testid={`job-worker-status-${r.code}`}>
            {r.status === 1 ? "Deactivate" : "Activate"}
          </Text>
        ) : null}
        moduleName="job-workers"
      />
      <ErpDialog isOpen={!!form} onClose={() => setForm(null)} title={form?._id ? form.name || "Job Worker" : "New Job Worker"} testId="job-worker-form" onSave={save} busy={busy} size="2xl" problems={problems}>
        {() => form && (
          <Box display="grid" gap={4}>
            {!form._id && (
              <HStack spacing={2}>
                {[["new", "A new job worker"], ["existing", "A supplier we already have"]].map(([k, l]) => (
                  <Box key={k} as="button" type="button" onClick={() => set("mode", k)} px={3} py={1.5} borderRadius="md" fontSize="sm" border="1px solid"
                    borderColor={form.mode === k ? "blue.400" : "border.default"} bg={form.mode === k ? "blue.50" : "white"} fontWeight={form.mode === k ? "600" : "normal"} data-testid={`job-worker-mode-${k}`}>{l}</Box>
                ))}
              </HStack>
            )}
            {form.mode === "existing" && !form._id ? (
              <SimpleGrid columns={{ base: 1, md: 2 }} spacing={3}>
                <Field label="Search suppliers"><Input size="sm" value={form.search ?? ""} onChange={(e) => set("search", e.target.value)} placeholder="Name or code" aria-label="Search suppliers" /></Field>
                <Field label="Supplier *">
                  <Select size="sm" value={form.supplierId} onChange={(e) => set("supplierId", e.target.value)} placeholder={found.length ? "Choose" : "None found"} aria-label="Supplier">
                    {found.map((s) => <option key={idOf(s)} value={idOf(s)}>{`${s.name} (${s.code})${s.city ? ` · ${s.city}` : ""}`}</option>)}
                  </Select>
                </Field>
              </SimpleGrid>
            ) : (
              <SimpleGrid columns={{ base: 1, md: 2 }} spacing={3}>
                {FIELDS.map(([k, l]) => (
                  <Field key={k} label={l}>
                    {k === "gstRegistrationType" ? (
                      <Select size="sm" value={form.gstRegistrationType} onChange={(e) => set("gstRegistrationType", e.target.value)} aria-label="GST registration">
                        <option value="unregistered">Unregistered</option><option value="registered">Registered</option><option value="composition">Composition</option>
                      </Select>
                    ) : <Input size="sm" value={form[k]} onChange={(e) => set(k, e.target.value)} aria-label={l.replace(" *", "")} data-testid={`job-worker-${k}`} isDisabled={k === "gstin" && !["registered", "composition"].includes(form.gstRegistrationType)} />}
                  </Field>
                ))}
              </SimpleGrid>
            )}
          </Box>
        )}
      </ErpDialog>
    </>
  );
}
