import { useState } from "react";
import { Text } from "@chakra-ui/react";
import { useUser } from "../../../../Admin/context/UserContext";
import ListingLayout from "../../../../Admin/layouts/ListingLayout";
import { Helmet } from "react-helmet";
import MachineUpdateForm from "./MachineUpdateForm";
import ActivateRowButton from "../../../../Admin/components/ActivateRowButton";
import { machineService } from "../../../../api/services";
import { StatusBadge } from "../../../manufacturing/components/JobSheetParts";
import ActiveInactiveTabs, { ACTIVE_INACTIVE_TABS as TABS } from "../../../../Admin/components/ActiveInactiveTabs";
const serverUrl = import.meta.env.VITE_SERVER_URL;

const machineStatus = (row) => (Number(row?.status) === 1 ? "active" : "inactive");

export default function Machine() {
  const { permission } = useUser();

  const [selectedRows, setSelectedRows] = useState([]);
  const [reload, setReload] = useState(0);
  const [query, setQuery] = useState("");
  const [filters, setFilters] = useState([
    { columnName: "", searchType: "", searchValue: "" },
  ]);
  const [tab, setTab] = useState("active");

  return (
    <>
      <Helmet>
        <title>Machine | Parthoffset</title>
      </Helmet>
      <ListingLayout
        moduleName="machine"
        status={tab === "inactive" ? "deleted" : "all"}
        extraButtons={<ActiveInactiveTabs tab={tab} onTab={setTab} testId="machine-tabs" />}
        columns={[
          {
            name: "Machine Name",
            value: "machineName",
            render: (row) => row?.machineName || row?.machineIdentifier || "-",
          },
          {
            name: "Machine Type",
            value: "machineType",
            render: (row) => {
              const val = (row?.machineType || row?.machineName || "").trim();
              const normalized = val.toLowerCase();
              const map = {
                "printing machine": "Printing Machine",
                "plate making machine": "Plate Making Machine",
                "die cuting machine": "Die Cutting Machine",
                "lamination machine": "Lamination Machine",
                "pasting machine": "Pasting Machine",
                "pesting machine": "Pasting Machine",
                "coating machine": "Coating Machine"
              };
              if (map[normalized]) return map[normalized];
              return val.split(' ').map((w) => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase()).join(' ');
            },
          },
          //   { name: "Plate Type", value: "plateType" },
          // The processes it does (owner 2026-11-19: what Production Planning offers it for)
          {
            name: "Processes",
            value: "operationKinds",
            sortValue: null,
            render: (row) => {
              const words = (row?.operationKinds || []).map((k) => k.replace(/_/g, " ").replace(/^\w/, (c) => c.toUpperCase()));
              return words.length ? <Text as="span" noOfLines={2} maxW="16rem">{words.join(", ")}</Text> : "-";
            },
          },
          { name: "Under Department", value: "underDepartment" },
          { name: "Machine Speed", value: "machineSpeed" },
          { name: "Hours A Day", value: "capacityHoursPerDay", render: (row) => row?.capacityHoursPerDay || "-" },
          // Read through a function: a column whose value is "status" is hidden by the list on its Inactive (deleted) tab
          { name: "Machine Status", value: (row) => row?.status, sortValue: "status", render: (row) => <StatusBadge tabs={TABS} status={machineStatus(row)} /> },
        ]}
        url={`${serverUrl}/machine/`}
        updateurl={"/machine/update"}
        createurl={"/machine/create"}
        deleteurl={`${serverUrl}/machine`}
        deleteMessage={
          "This machine will be deactivated and can no longer be chosen on new work. Do you want to proceed?"
        }
        selectedRows={selectedRows}
        setSelectedRows={setSelectedRows}
        reload={reload}
        query={query}
        searchFields={["machineIdentifier", "machineName", "machineType", "underDepartment"]}
        setQuery={setQuery}
        filters={filters}
        setFilters={setFilters}
        createPermission={permission?.includes("machine_create")}
        updatePermission={permission?.includes("machine_update")}
        deletePermission={permission?.includes("machine_update")}
        viewPermission={true}
        ViewComponent={MachineUpdateForm}
        hideDeleteCondition={(row) => Number(row.status) !== 1}
        renderExtraActions={(row) =>
          Number(row.status) === 0 && permission?.includes("machine_update") ? (
            <ActivateRowButton row={row} noun="Machine" activate={(id) => machineService.update(id, { status: 1 })} onDone={() => setReload((n) => n + 1)} />
          ) : null
        }
      />
    </>
  );
}
