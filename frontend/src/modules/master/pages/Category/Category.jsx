import { Helmet } from "react-helmet";
import { Button } from "@chakra-ui/react";
import ListingLayout from "../../../../Admin/layouts/ListingLayout";
import { useUser } from "../../../../Admin/context/UserContext";
import { useState } from "react";
import CategoryUpdateForm from "./CategoryUpdateForm";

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

  const preFilters = statusTab === "deleted" ? { status: { $ne: 1 } } : {};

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
        columns={columns}
        url={`${serverUrl}/category`}
        updateurl={"/category/update"}
        createurl={"/category/create"}
        deleteurl={`${serverUrl}/category`}
        deleteMessage={
          "Deleting this category will affect related orders and product mappings. Do you want to proceed?"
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
        deletePermission={isSuperAdmin || permission?.includes("category_delete") || permission?.includes("Category_paper_type_delete")}
        viewPermission={true}
        ViewComponent={CategoryUpdateForm}
      />
    </>
  );
}
