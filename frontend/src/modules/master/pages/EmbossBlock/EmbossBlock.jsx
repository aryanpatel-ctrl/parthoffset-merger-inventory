import { useState } from "react";
import { useUser } from "../../../../Admin/context/UserContext";
import ListingLayout from "../../../../Admin/layouts/ListingLayout";
import ActiveInactiveTabs from "../../../../Admin/components/ActiveInactiveTabs";
import ActivateRowButton from "../../../../Admin/components/ActivateRowButton";
import apiClient from "../../../../api/client";
import { Helmet } from "react-helmet";
import EmbossBlockUpdateForm from "./EmbossBlockUpdateForm";

export default function EmbossBlock() {
  const { permission } = useUser();

  const [selectedRows, setSelectedRows] = useState([]);
  const [reload, setReload] = useState(0);
  const [query, setQuery] = useState("");
  const [filters, setFilters] = useState([
    { columnName: "", searchType: "", searchValue: "" },
  ]);
  const [statusTab, setStatusTab] = useState("active");

  const preFilters = statusTab === "inactive" ? { status: { $ne: 1 } } : {};
  const mayChange = permission?.includes("embossBlock_update");

  return (
    <>
      <Helmet>
        <title>Emboss Block | Parthoffset</title>
      </Helmet>
      <ListingLayout
        moduleName="embossBlock"
        status={statusTab === "inactive" ? "deleted" : "all"}
        preFilters={preFilters}
        extraButtons={<ActiveInactiveTabs tab={statusTab} onTab={setStatusTab} testId="emboss-block-tabs" />}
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
        url="/emboss-block/?join=clientName,vendorName"
        updateurl={"/emboss-block/update"}
        createurl={"/emboss-block/create"}
        deleteurl="/emboss-block"
        deleteMessage={
          "This emboss block will be deactivated and can no longer be chosen on new jobs. Do you want to proceed?"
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
        hideDeleteCondition={(row) => Number(row.status) !== 1}
        renderExtraActions={(row) =>
          Number(row.status) !== 1 && mayChange ? (
            <ActivateRowButton row={row} noun="Emboss Block" activate={(id) => apiClient.put(`/emboss-block/${id}`, { status: 1 })} onDone={() => setReload((n) => n + 1)} />
          ) : null
        }
      />
    </>
  );
}
