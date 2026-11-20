import { useState } from "react";
import { Text } from "@chakra-ui/react";
import { useUser } from "../../../../Admin/context/UserContext";
import ListingLayout from "../../../../Admin/layouts/ListingLayout";
import { Helmet } from "react-helmet";
import MachineUpdateForm from "./MachineUpdateForm";
import { StatusBadge, StatusTabs } from "../../../manufacturing/components/JobSheetParts";
const serverUrl = import.meta.env.VITE_SERVER_URL;

/**
 * A machine's tabs (owner 2026-11-17: as the Job Sheet list, one per status, no Deleted toggle). The master list reads
 * its status only: Active the machines in use, Inactive the ones deactivated
 */
const TABS = {
  active: { label: "Active", color: "#1BC5BD", statuses: [1] },
  inactive: { label: "Inactive", color: "#4A5568", statuses: [0] },
};
const machineStatus = (row) => (Number(row?.status) === 1 ? "active" : "inactive");

export default function Machine() {
  const { permission } = useUser();

  const [selectedRows, setSelectedRows] = useState([]);
  const [reload] = useState(0);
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
        status={tab === "inactive" ? "deleted" : "all"}
        extraButtons={<StatusTabs tabs={TABS} tab={tab} onTab={setTab} testId="machine-tabs" />}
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
                "pasting machine": "Pesting Machine",
                "pesting machine": "Pesting Machine",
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
              return words.length ? <Text as="span" noOfLines={2} maxW="16rem" title={words.join(", ")}>{words.join(", ")}</Text> : "-";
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
          "Deleting this machine will cause errors in the backend. Do you want to proceed ? "
        }
        selectedRows={selectedRows}
        setSelectedRows={setSelectedRows}
        reload={reload}
        query={query}
        searchFields={["machineIdentifier", "machineName", "machineType", "underDepartment", "machineSpeed"]}
        setQuery={setQuery}
        filters={filters}
        setFilters={setFilters}
        createPermission={permission?.includes("machine_create")}
        updatePermission={permission?.includes("machine_update")}
        deletePermission={permission?.includes("machine_delete")}
        viewPermission={true}
        ViewComponent={MachineUpdateForm}
      />
    </>
  );
}
