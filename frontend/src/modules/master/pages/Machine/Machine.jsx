import { useState } from "react";
import { Button } from "@chakra-ui/react";
import { useUser } from "../../../../Admin/context/UserContext";
import ListingLayout from "../../../../Admin/layouts/ListingLayout";
import PageHeader from "../../../../Admin/components/PageHeader";
import { Helmet } from "react-helmet";
import MachineUpdateForm from "./MachineUpdateForm";
const serverUrl = import.meta.env.VITE_SERVER_URL;

export default function Machine() {
  const { permission } = useUser();

  const [selectedRows, setSelectedRows] = useState([]);
  const [reload] = useState(0);
  const [query, setQuery] = useState("");
  const [filters, setFilters] = useState([
    { columnName: "", searchType: "", searchValue: "" },
  ]);
  const [statusTab, setStatusTab] = useState("active");

  const preFilters = statusTab === "deleted" ? { status: { $ne: 1 } } : {};

  return (
    <>
      <Helmet>
        <title>Machine | Parthoffset</title>
      </Helmet>
      {/* <PageHeader title="Permissions" subtitle="" pageTitle="Permissions" /> */}
      <ListingLayout
        status={statusTab === "deleted" ? "deleted" : "all"}
        preFilters={preFilters}
        extraButtons={
          <Button
            size="xs"
            variant={statusTab === "deleted" ? "solid" : "ghost"}
            bg={statusTab === "deleted" ? "#E53E3E" : "gray.50"}
            color={statusTab === "deleted" ? "white" : "gray.600"}
            border="1px solid"
            borderColor={statusTab === "deleted" ? "#E53E3E" : "#4C585B"}
            onClick={() => setStatusTab(statusTab === "deleted" ? "active" : "deleted")}
            _hover={{ bg: statusTab === "deleted" ? "#C53030" : "gray.100" }}
            fontWeight="700"
            px={3}
            h="22px"
            fontSize="11px"
          >
            Deleted
          </Button>
        }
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
          { name: "Steps", value: "stepNames", render: (row) => row?.stepNames || "-" },
          { name: "Under Department", value: "underDepartment" },
          { name: "Machine Speed", value: "machineSpeed" },
          { name: "Hours A Day", value: "capacityHoursPerDay", render: (row) => row?.capacityHoursPerDay || "-" },
          { name: "Status", value: "status" },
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
