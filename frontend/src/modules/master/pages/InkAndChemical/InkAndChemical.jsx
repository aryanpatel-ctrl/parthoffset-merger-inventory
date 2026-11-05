import { useState } from "react";
import { Button } from "@chakra-ui/react";
import { useUser } from "../../../../Admin/context/UserContext";
import ListingLayout from "../../../../Admin/layouts/ListingLayout";
import PageHeader from "../../../../Admin/components/PageHeader";
import { Helmet } from "react-helmet";
import InkAndChemicalUpdateForm from "./InkAndChemicalUpdateForm";
import { stockSectionLabel } from "../../../inventory/stockSections";
const serverUrl = import.meta.env.VITE_SERVER_URL;

export default function InkAndChemical() {
  const { permission } = useUser();

  const [selectedRows, setSelectedRows] = useState([]);
  const [reload, setReload] = useState(0);
  const [query, setQuery] = useState("");
  const [filters, setFilters] = useState([
    { columnName: "", searchType: "", searchValue: "" },
  ]);
  const [statusTab, setStatusTab] = useState("active");

  const preFilters = statusTab === "deleted" ? { status: { $ne: 1 } } : {};

  return (
    <>
      <Helmet>
        <title>Ink And Chemical | Parthoffset</title>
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
          { name: "Material Name", value: "materialName" },
          { name: "Supplier Name", value: ["supplierName", "supplierName"] },
          { name: "Inventory", value: "stockSection", render: (row) => stockSectionLabel(row.stockSection) },
          { name: "Status", value: "status" },
        ]}
        url={`${serverUrl}/ink-and-chemical/?join=supplierName`}
        updateurl={"/ink-and-chemical/update"}
        createurl={"/ink-and-chemical/create"}
        deleteurl={`${serverUrl}/ink-and-chemical`}
        deleteMessage={
          "Deleting this Ink And Chemical will cause errors in the backend. Do you want to proceed ? "
        }
        selectedRows={selectedRows}
        setSelectedRows={setSelectedRows}
        reload={reload}
        query={query}
        searchFields={["_id", "materialName", "supplierName.supplierName"]}
        setQuery={setQuery}
        filters={filters}
        setFilters={setFilters}
        createPermission={permission?.includes("inkAndChemical_create")}
        updatePermission={permission?.includes("inkAndChemical_update")}
        deletePermission={permission?.includes("inkAndChemical_delete")}
        viewPermission={true}
        ViewComponent={InkAndChemicalUpdateForm}
      />
    </>
  );
}
