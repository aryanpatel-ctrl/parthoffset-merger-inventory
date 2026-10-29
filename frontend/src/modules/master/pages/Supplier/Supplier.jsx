import { useState } from "react";
import { Button } from "@chakra-ui/react";
import { useUser } from "../../../../Admin/context/UserContext";
import ListingLayout from "../../../../Admin/layouts/ListingLayout";
import PageHeader from "../../../../Admin/components/PageHeader";
import SupplierUpdateForm from "./SupplierUpdateForm";
import { Helmet } from "react-helmet";
const serverUrl = import.meta.env.VITE_SERVER_URL;

const ITEM_TYPE_LABELS = {
  paper: "Paper",
  ink: "Ink & Chemicals",
  films: "Films",
  packing: "Packing Material",
  other: "Other",
};

export default function Supplier() {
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
        <title>Supplier | Parthoffset</title>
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
          {name:"Supplier ID", value:"supplierCode"},
          { name: "Supplier Name", value: "supplierName" },
          {
            name: "Item Type",
            value: (row) => {
              const itemType = row?.itemTypes?.[0];
              return itemType ? ITEM_TYPE_LABELS[itemType] || itemType : "-";
            },
          },
          { name: "Supplier Email", value: "email" },
          { name: "Status", value: "status" },
        ]}
        url={`${serverUrl}/supplier/`}
        updateurl={"/supplier/update"}
        createurl={"/supplier/create"}
        deleteurl={`${serverUrl}/supplier`}
        deleteMessage={
          "Deleting this supplier will cause errors in the backend. Do you want to proceed ? "
        }
        selectedRows={selectedRows}
        setSelectedRows={setSelectedRows}
        reload={reload}
        query={query}
        searchFields={["supplierName", "email"]}
        setQuery={setQuery}
        filters={filters}
        setFilters={setFilters}
        createPermission={permission?.includes("supplier_create")}
        updatePermission={permission?.includes("supplier_update")}
        deletePermission={permission?.includes("supplier_delete")}
        viewPermission={true}
        ViewComponent={SupplierUpdateForm}
      />
    </>
  );
}
