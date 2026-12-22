import { useState } from "react";
import { Helmet } from "react-helmet";
import { Box, Input, Select, SimpleGrid, Text, Tooltip } from "@chakra-ui/react";
import { MdBlock, MdCheckCircle } from "react-icons/md";
import CustomIconButton from "../../../shared/components/forms/CustomIconButton";
import ListingLayout from "../../../Admin/layouts/ListingLayout";
import apiClient from "../../../api/client";
import { usePermission } from "../../../hooks/usePermission";
import { useDocAction } from "../../../shared/doc/useFlowDoc";
import { formatDate, formatNumber } from "../../../shared/doc/format.js";
import ErpDialog from "../../../shared/erp/ErpDialog";
import { StatusBadge, StatusTabs } from "../../manufacturing/components/JobSheetParts";

const TABS = {
  all: { label: "All", color: "#275B9B", statuses: ["active", "inactive"] },
  active: { label: "Active", color: "#1BC5BD", statuses: ["active"] },
  inactive: { label: "Inactive", color: "#4A5568", statuses: ["inactive"] },
};
/** ERPNext's Fuel Type */
const FUEL_TYPES = ["Petrol", "Diesel", "Natural Gas", "Electric"];
const FIELDS = [
  ["licensePlate", "License Plate"], ["make", "Make"], ["model", "Model"], ["fuelType", "Fuel Type"], ["chassisNo", "Chassis No"], ["color", "Color"],
  ["acquisitionDate", "Acquisition Date", "date"], ["lastOdometer", "Odometer Value (Last)", "number"], ["lastCarbonCheck", "Last Carbon Check (PUC)", "date"],
  ["insuranceCompany", "Insurance Company"], ["policyNo", "Policy No"], ["insuranceStartDate", "Insurance Start Date", "date"], ["insuranceEndDate", "Insurance End Date", "date"],
];
const EMPTY = Object.fromEntries(FIELDS.map(([k]) => [k, ""]));

export const Field = ({ label, children }) => (
  <Box><Text fontSize="xs" color="fg.muted" mb={1}>{label}</Text>{children}</Box>
);

/**
 * Master › Vehicle (ERPNext: Vehicle, owner 2026-12-02): the vehicles a Delivery Trip goes in, per company. License
 * Plate once (in capitals), Make, Model, Fuel Type, Chassis No, Color, Acquisition Date, Odometer Value (Last), Last
 * Carbon Check, insurance; made inactive, never deleted. Kept by whoever makes dispatches (dispatch_create)
 */
export default function Vehicles() {
  const { hasPermission } = usePermission();
  const mayWrite = hasPermission("dispatch_create");
  const { busy, act } = useDocAction();
  const [query, setQuery] = useState("");
  const [filters, setFilters] = useState([{ columnName: "", searchType: "", searchValue: "" }]);
  const [tab, setTab] = useState("active");
  const [reload, setReload] = useState(0);
  const [form, setForm] = useState(null);
  const set = (k, v) => setForm((f) => ({ ...f, [k]: v }));
  const save = async () => {
    const body = Object.fromEntries(FIELDS.map(([k, , type]) => [k, form[k] === "" ? null : type === "number" ? Number(form[k]) : form[k]]));
    const done = await act(() => (form._id ? apiClient.put(`/vehicle/${form._id}`, body) : apiClient.post("/vehicle", body)), { title: "Saved", message: `Vehicle ${String(form.licensePlate).toUpperCase()} saved` }, "Not saved");
    if (done) { setForm(null); setReload((n) => n + 1); }
  };
  const setStatus = async (r, status) => {
    if (await act(() => apiClient.post(`/vehicle/${r._id}/status`, { status }), { title: "Saved", message: `Vehicle ${r.licensePlate} is ${status ? "active" : "inactive"}` }, "Not saved")) setReload((n) => n + 1);
  };

  return (
    <>
      <Helmet><title>Vehicle | Parthoffset</title></Helmet>
      <ListingLayout
        url="/vehicle"
        jobSheetStyle
        searchFields={["licensePlate"]}
        preFilters={{ vehicleStatus: { $in: TABS[tab].statuses } }}
        query={query}
        setQuery={setQuery}
        filters={filters}
        setFilters={setFilters}
        status="all"
        reload={reload}
        columns={[
          { name: "License Plate", value: "licensePlate", render: (r) => <Text as="span" data-testid={`vehicle-${r.licensePlate}`}>{r.licensePlate}</Text> },
          { name: "Make", value: "make", sortValue: null, render: (r) => r.make || "-" },
          { name: "Model", value: "model", sortValue: null, render: (r) => r.model || "-" },
          { name: "Fuel Type", value: "fuelType", sortValue: null, render: (r) => r.fuelType || "-" },
          { name: "Odometer (Last)", value: "lastOdometer", sortValue: null, render: (r) => (r.lastOdometer === null || r.lastOdometer === undefined ? "-" : formatNumber(r.lastOdometer)) },
          { name: "Insurance End", value: "insuranceEndDate", sortValue: null, render: (r) => (r.insuranceEndDate ? formatDate(r.insuranceEndDate) : "-") },
          { name: "Vehicle Status", value: "vehicleStatus", sortValue: null, render: (r) => <StatusBadge tabs={TABS} status={r.status === 1 ? "active" : "inactive"} /> },
        ]}
        extraButtons={<StatusTabs tabs={TABS} tab={tab} onTab={setTab} testId="vehicle-tabs" />}
        createPermission={mayWrite}
        onCreateClick={() => setForm({ ...EMPTY })}
        updatePermission={mayWrite}
        onEditClick={(r) => setForm({ ...EMPTY, ...Object.fromEntries(FIELDS.map(([k]) => [k, r[k] === null || r[k] === undefined ? "" : String(r[k])])), _id: r._id })}
        deletePermission={false}
        viewPermission={false}
        actionsWidth={mayWrite ? "160px" : null}
        extraActionsInMenu
        renderExtraActions={mayWrite ? (r) => (
          <Tooltip label={r.status === 1 ? "Deactivate" : "Activate"} placement="top">
            <span>
              <CustomIconButton designType={1} size="xs" aria-label={r.status === 1 ? "Deactivate" : "Activate"} onClick={() => setStatus(r, r.status === 1 ? 0 : 1)} data-testid={`vehicle-status-${r.licensePlate}`}
                icon={r.status === 1 ? <MdBlock color="#E53E3E" /> : <MdCheckCircle color="#38A169" />} />
            </span>
          </Tooltip>
        ) : null}
        moduleName="vehicles"
      />
      <ErpDialog isOpen={!!form} onClose={() => setForm(null)} title={form?._id ? `Vehicle ${form.licensePlate}` : "New Vehicle"} testId="vehicle-form" onSave={save} busy={busy} size="2xl"
        saveDisabled={!form?.licensePlate?.trim()}>
        {form && (
          <SimpleGrid columns={{ base: 1, md: 2 }} spacing={3}>
            {FIELDS.map(([k, label, type]) => (
              <Field key={k} label={`${label}${k === "licensePlate" ? " *" : ""}`}>
                {k === "fuelType" ? (
                  <Select size="sm" value={form.fuelType} onChange={(e) => set("fuelType", e.target.value)} placeholder="-">{FUEL_TYPES.map((f) => <option key={f} value={f}>{f}</option>)}</Select>
                ) : <Input size="sm" type={type || "text"} value={form[k]} onChange={(e) => set(k, e.target.value)} data-testid={`vehicle-${k}`} />}
              </Field>
            ))}
          </SimpleGrid>
        )}
      </ErpDialog>
    </>
  );
}
