import { useState } from "react";
import { Button } from "@chakra-ui/react";
import { useUser } from "../../../../Admin/context/UserContext";
import ListingLayout from "../../../../Admin/layouts/ListingLayout";
import PageHeader from "../../../../Admin/components/PageHeader";
import { Helmet } from "react-helmet";
import EmbossBlockUpdateForm from "./EmbossBlockUpdateForm";
const serverUrl = import.meta.env.VITE_SERVER_URL;

export default function EmbossBlock() {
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
        <title>Emboss Block | Parthoffset</title>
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
            name: "CLIENT NAME",
            render: (row) => {
              if (!row.clientName) return <span style={{ color: "#aaa", fontSize: "12px" }}>-</span>;
              if (typeof row.clientName === "object") return row.clientName.clientName || "-";
              return <span style={{ color: "#aaa", fontSize: "12px" }}>Deleted Client</span>;
            }
          },
          {
            name: "VENDOR NAME",
            render: (row) => {
              if (!row.vendorName) return <span style={{ color: "#aaa", fontSize: "12px" }}>-</span>;
              if (typeof row.vendorName === "object") return row.vendorName.vendorName || "-";
              return <span style={{ color: "#aaa", fontSize: "12px" }}>Deleted Vendor</span>;
            }
          },
          { name: "TOOL CODE", value: "toolCode" },
          { name: "TOOL NAME", value: "toolName" },
          {
            name: "STATUS",
            render: (row) => {
              const v = row.status;
              const color = v === 0 ? "#275B9B" : v === 1 ? "#1BC5BD" : "red";
              const label = v === 0 ? "Inactive" : v === 1 ? "Active" : "Deleted";
              return <span style={{ color, fontSize: "12px", fontWeight: 500 }}>{label}</span>;
            }
          },
        ]}
        url={`${serverUrl}/emboss-block/?join=clientName,vendorName`}
        updateurl={"/emboss-block/update"}
        createurl={"/emboss-block/create"}
        deleteurl={`${serverUrl}/emboss-block`}
        deleteMessage={
          "Deleting this emboss block will cause errors in the backend. Do you want to proceed ? "
        }
        selectedRows={selectedRows}
        setSelectedRows={setSelectedRows}
        reload={reload}
        query={query}
        searchFields={["toolCode", "toolName", "clientName.clientName", "vendorName.vendorName"]}
        setQuery={setQuery}
        filters={filters}
        setFilters={setFilters}
        createPermission={permission?.includes("embossBlock_create")}
        updatePermission={permission?.includes("embossBlock_update")}
        deletePermission={permission?.includes("embossBlock_delete")}
        viewPermission={true}
        ViewComponent={EmbossBlockUpdateForm}
      />
    </>
  );
}
