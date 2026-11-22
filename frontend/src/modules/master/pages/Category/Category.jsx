import { Helmet } from "react-helmet";
import ListingLayout from "../../../../Admin/layouts/ListingLayout";
import { useUser } from "../../../../Admin/context/UserContext";
import { useState } from "react";
import CategoryUpdateForm from "./CategoryUpdateForm";
import ActiveInactiveTabs from "../../../../Admin/components/ActiveInactiveTabs";
import ActivateRowButton from "../../../../Admin/components/ActivateRowButton";
import { categoryService } from "../../../../api/services";

const serverUrl = import.meta.env.VITE_SERVER_URL;

export default function Category() {
  const { permission, isSuperAdmin } = useUser();

  const [selectedRows, setSelectedRows] = useState([]);
  const [reload, setReload] = useState(0);
  const [query, setQuery] = useState("");
  const [filters, setFilters] = useState([
    { columnName: "", searchType: "", searchValue: "" },
  ]);
  const [statusTab, setStatusTab] = useState("active");

  const preFilters = statusTab === "inactive" ? { status: { $ne: 1 } } : {};

  const columns = [
    { name: "Category Name", value: "name" },
    { name: "Code", value: "code" },
    {
      name: "Mapped Paper Types",
      value: (row) => {
        if (
          !row.allowedPaperTypes ||
          !Array.isArray(row.allowedPaperTypes) ||
          row.allowedPaperTypes.length === 0
        ) {
          return "-";
        }
        return row.allowedPaperTypes
          .map((p) => (typeof p === "object" ? p.name || p.paperType || p.title : p))
          .filter(Boolean)
          .join(", ");
      },
    },
    {
      name: "Used In Orders",
      value: (row) => (row.usedInOrders !== undefined ? row.usedInOrders : 0),
    },
    { name: "Status", value: "status" },
  ];

  return (
    <>
      <Helmet>
        <title>Category & Paper Type | Parthoffset</title>
      </Helmet>
      <ListingLayout
        moduleName="category"
        status={statusTab === "inactive" ? "deleted" : "all"}
        preFilters={preFilters}
        extraButtons={<ActiveInactiveTabs tab={statusTab} onTab={setStatusTab} testId="category-tabs" />}
        columns={columns}
        url={`${serverUrl}/category`}
        updateurl={"/category/update"}
        createurl={"/category/create"}
        deleteurl={`${serverUrl}/category`}
        deleteMessage={
          "This category will be deactivated and can no longer be chosen on new products. Do you want to proceed?"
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
        createPermission={isSuperAdmin || permission?.includes("category_create") || permission?.includes("Category_paper_type_create")}
        updatePermission={isSuperAdmin || permission?.includes("category_update") || permission?.includes("Category_paper_type_update")}
        deletePermission={isSuperAdmin || permission?.includes("category_update") || permission?.includes("Category_paper_type_update")}
        viewPermission={true}
        ViewComponent={CategoryUpdateForm}
        hideDeleteCondition={(row) => Number(row.status) !== 1}
        renderExtraActions={(row) =>
          Number(row.status) === 0 && (isSuperAdmin || permission?.includes("category_update") || permission?.includes("Category_paper_type_update")) ? (
            <ActivateRowButton row={row} noun="Category" activate={(id) => categoryService.update(id, { status: 1 })} onDone={() => setReload((n) => n + 1)} />
          ) : null
        }
      />
    </>
  );
}
