import { Helmet } from "react-helmet";
import ListingLayout from "../../../../Admin/layouts/ListingLayout";
import { useUser } from "../../../../Admin/context/UserContext";
import { useState } from "react";
import PaperTypeUpdateForm, { getPaperTypeCodePreview } from "./PaperTypeUpdateForm";

const serverUrl = import.meta.env.VITE_SERVER_URL;

export default function PaperType() {
  const { permission, isSuperAdmin } = useUser();

  const [selectedRows, setSelectedRows] = useState([]);
  const [reload, setReload] = useState(0);
  const [query, setQuery] = useState("");
  const [filters, setFilters] = useState([
    { columnName: "", searchType: "", searchValue: "" },
  ]);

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
        columns={columns}
        url={`${serverUrl}/paper-type`}
        updateurl={"/paper-type/update"}
        createurl={"/paper-type/create"}
        deleteurl={`${serverUrl}/paper-type`}
        deleteMessage={
          "Deleting this paper type will affect related products and categories. Do you want to proceed?"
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
        deletePermission={isSuperAdmin || permission?.includes("paperType_delete")}
        viewPermission={true}
        ViewComponent={PaperTypeUpdateForm}
      />
    </>
  );
}
