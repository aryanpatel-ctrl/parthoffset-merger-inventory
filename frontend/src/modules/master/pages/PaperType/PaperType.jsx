import { Helmet } from "react-helmet";
import ListingLayout from "../../../../Admin/layouts/ListingLayout";
import { useUser } from "../../../../Admin/context/UserContext";
import { useState } from "react";
import PaperTypeUpdateForm, { getPaperTypeCodePreview } from "./PaperTypeUpdateForm";
import ActiveInactiveTabs from "../../../../Admin/components/ActiveInactiveTabs";
import ActivateRowButton from "../../../../Admin/components/ActivateRowButton";
import { paperTypeService } from "../../../../api/services";

const serverUrl = import.meta.env.VITE_SERVER_URL;

export default function PaperType() {
  const { permission, isSuperAdmin } = useUser();

  const [selectedRows, setSelectedRows] = useState([]);
  const [reload, setReload] = useState(0);
  const [query, setQuery] = useState("");
  const [filters, setFilters] = useState([
    { columnName: "", searchType: "", searchValue: "" },
  ]);
  const [statusTab, setStatusTab] = useState("active");

  const columns = [
    {
      name: "Paper Type Name",
      value: "name",
      render: (row) => row.name || "-",
    },
    {
      name: "Code",
      render: (row) => row.code || getPaperTypeCodePreview(row.name) || "-",
    },
    {
      name: "Status",
      render: (row) => {
        const v = row.status;
        const color = v === 0 ? "#275B9B" : v === 1 ? "#1BC5BD" : "red";
        const label = v === 0 ? "Inactive" : v === 1 ? "Active" : "Deleted";
        return (
          <span style={{ color, fontSize: "12px", fontWeight: 500 }}>
            {label}
          </span>
        );
      },
    },
  ];

  return (
    <>
      <Helmet>
        <title>Paper Type | Parthoffset</title>
      </Helmet>
      <ListingLayout
        moduleName="paperType"
        status={statusTab === "inactive" ? "deleted" : "all"}
        preFilters={statusTab === "inactive" ? { status: { $ne: 1 } } : {}}
        extraButtons={<ActiveInactiveTabs tab={statusTab} onTab={setStatusTab} testId="paper-type-tabs" />}
        columns={columns}
        url={`${serverUrl}/paper-type`}
        updateurl={"/paper-type/update"}
        createurl={"/paper-type/create"}
        deleteurl={`${serverUrl}/paper-type`}
        deleteMessage={
          "This paper type will be deactivated and can no longer be chosen on new categories. Do you want to proceed?"
        }
        showId={true}
        selectedRows={selectedRows}
        setSelectedRows={setSelectedRows}
        reload={reload}
        query={query}
        searchFields={["name", "code"]}
        setQuery={setQuery}
        filters={filters}
        setFilters={setFilters}
        createPermission={isSuperAdmin || permission?.includes("paperType_create")}
        updatePermission={isSuperAdmin || permission?.includes("paperType_update")}
        deletePermission={isSuperAdmin || permission?.includes("paperType_update")}
        viewPermission={true}
        ViewComponent={PaperTypeUpdateForm}
        hideDeleteCondition={(row) => Number(row.status) !== 1}
        renderExtraActions={(row) =>
          Number(row.status) === 0 && (isSuperAdmin || permission?.includes("paperType_update")) ? (
            <ActivateRowButton row={row} noun="Paper Type" activate={(id) => paperTypeService.update(id, { status: 1 })} onDone={() => setReload((n) => n + 1)} />
          ) : null
        }
      />
    </>
  );
}
