import { useEffect, useState } from "react";
import { Helmet } from "react-helmet";
import { Input, Select, SimpleGrid, Text, Textarea } from "@chakra-ui/react";
import ListingLayout from "../../../Admin/layouts/ListingLayout";
import apiClient from "../../../api/client";
import { usePermission } from "../../../hooks/usePermission";
import { useDocAction } from "../../../shared/doc/useFlowDoc";
import { formatDate } from "../../../shared/doc/format.js";
import ErpDialog from "../../../shared/erp/ErpDialog";
import { StatusBadge, StatusTabs } from "../../manufacturing/components/JobSheetParts";
import { Field } from "./Vehicles";

/** ERPNext's Driver Status */
const TABS = {
  all: { label: "All", color: "#275B9B", statuses: ["Active", "Suspended", "Left"] },
  Active: { label: "Active", color: "#1BC5BD", statuses: ["Active"] },
  Suspended: { label: "Suspended", color: "#DD6B20", statuses: ["Suspended"] },
  Left: { label: "Left", color: "#4A5568", statuses: ["Left"] },
};
const FIELDS = [
  ["fullName", "Full Name"], ["driverStatus", "Status"], ["transporterId", "Transporter"], ["cellNumber", "Cellphone Number"],
  ["licenseNumber", "License Number"], ["issuingDate", "Issuing Date", "date"], ["expiryDate", "Expiry Date", "date"], ["address", "Address"],
];
const EMPTY = { ...Object.fromEntries(FIELDS.map(([k]) => [k, ""])), driverStatus: "Active" };

/**
 * Master › Driver (ERPNext: Driver, owner 2026-12-02): who drives a Delivery Trip, per company. Full Name, Status (Active
 * / Suspended / Left: only an Active one goes on a trip), Transporter (a supplier, for a hired truck's driver),
 * Cellphone Number, License Number with its Issuing and Expiry Date (an expired license is shown red), Address
 */
export default function Drivers() {
  const { hasPermission } = usePermission();
  const mayWrite = hasPermission("dispatch_create");
  const { busy, act } = useDocAction();
  const [query, setQuery] = useState("");
  const [filters, setFilters] = useState([{ columnName: "", searchType: "", searchValue: "" }]);
  const [tab, setTab] = useState("Active");
  const [reload, setReload] = useState(0);
  const [form, setForm] = useState(null);
  const [transporters, setTransporters] = useState([]);
  useEffect(() => { if (form && !transporters.length) apiClient.get("/driver/transporters").then((res) => setTransporters(res.data || [])).catch(() => {}); }, [form, transporters.length]);
  const set = (k, v) => setForm((f) => ({ ...f, [k]: v }));
  const today = new Date().toISOString().slice(0, 10);
  const save = async () => {
    const body = Object.fromEntries(FIELDS.map(([k]) => [k, form[k] === "" ? null : form[k]]));
    const done = await act(() => (form._id ? apiClient.put(`/driver/${form._id}`, body) : apiClient.post("/driver", body)), { title: "Saved", message: `Driver ${form.fullName} saved` }, "Not saved");
    if (done) { setForm(null); setReload((n) => n + 1); }
  };

  return (
    <>
      <Helmet><title>Driver | Parthoffset</title></Helmet>
      <ListingLayout
        url="/driver"
        jobSheetStyle
        searchFields={["fullName"]}
        preFilters={{ driverStatus: { $in: TABS[tab].statuses } }}
        query={query}
        setQuery={setQuery}
        filters={filters}
        setFilters={setFilters}
        status="all"
        reload={reload}
        columns={[
          { name: "Full Name", value: "fullName", render: (r) => <Text as="span" fontWeight="semibold" data-testid={`driver-${r.fullName}`}>{r.fullName}</Text> },
          { name: "Cellphone Number", value: "cellNumber", sortValue: null, render: (r) => r.cellNumber || "-" },
          { name: "Transporter", value: "transporterName", sortValue: null, render: (r) => r.transporterName || "-" },
          { name: "License Number", value: "licenseNumber", sortValue: null, render: (r) => r.licenseNumber || "-" },
          { name: "License Expiry", value: "expiryDate", sortValue: null, render: (r) => (r.expiryDate ? <Text as="span" color={r.expiryDate < today ? "indicator.red.fg" : undefined}>{`${formatDate(r.expiryDate)}${r.expiryDate < today ? " (expired)" : ""}`}</Text> : "-") },
          { name: "Driver Status", value: "driverState", sortValue: null, render: (r) => <StatusBadge tabs={TABS} status={r.driverStatus} /> },
        ]}
        extraButtons={<StatusTabs tabs={TABS} tab={tab} onTab={setTab} testId="driver-tabs" />}
        createPermission={mayWrite}
        onCreateClick={() => setForm({ ...EMPTY })}
        updatePermission={mayWrite}
        onEditClick={(r) => setForm({ ...EMPTY, ...Object.fromEntries(FIELDS.map(([k]) => [k, r[k] === null || r[k] === undefined ? "" : String(r[k])])), _id: r._id })}
        deletePermission={false}
        viewPermission={false}
        moduleName="drivers"
      />
      <ErpDialog isOpen={!!form} onClose={() => setForm(null)} title={form?._id ? `Driver ${form.fullName}` : "New Driver"} testId="driver-form" onSave={save} busy={busy} size="2xl"
        saveDisabled={!form?.fullName?.trim()}>
        {form && (
          <SimpleGrid columns={{ base: 1, md: 2 }} spacing={3}>
            {FIELDS.map(([k, label, type]) => (
              <Field key={k} label={`${label}${["fullName", "driverStatus"].includes(k) ? " *" : ""}`}>
                {k === "driverStatus" ? (
                  <Select size="sm" value={form.driverStatus} onChange={(e) => set("driverStatus", e.target.value)}>{["Active", "Suspended", "Left"].map((s) => <option key={s} value={s}>{s}</option>)}</Select>
                ) : k === "transporterId" ? (
                  <Select size="sm" value={form.transporterId} onChange={(e) => set("transporterId", e.target.value)} placeholder="-">{transporters.map((s) => <option key={s._id} value={s._id}>{s.name}</option>)}</Select>
                ) : k === "address" ? (
                  <Textarea size="sm" rows={2} value={form.address} onChange={(e) => set("address", e.target.value)} />
                ) : <Input size="sm" type={type || "text"} value={form[k]} onChange={(e) => set(k, e.target.value)} data-testid={`driver-${k}`} />}
              </Field>
            ))}
          </SimpleGrid>
        )}
      </ErpDialog>
    </>
  );
}
