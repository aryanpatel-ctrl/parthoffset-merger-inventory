import { useState } from "react";
import { useUser } from "../../../../Admin/context/UserContext";
import ListingLayout from "../../../../Admin/layouts/ListingLayout";
import { Helmet } from "react-helmet";
import InkAndChemicalUpdateForm from "./InkAndChemicalUpdateForm";
import ActiveInactiveTabs from "../../../../Admin/components/ActiveInactiveTabs";
import ActivateRowButton from "../../../../Admin/components/ActivateRowButton";
import { inkAndChemicalService } from "../../../../api/services";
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

  const preFilters = statusTab === "inactive" ? { status: { $ne: 1 } } : {};

  return (
    <>
      <Helmet>
        <title>Ink And Chemical | Parthoffset</title>
      </Helmet>
      <ListingLayout
        moduleName="inkAndChemical"
        status={statusTab === "inactive" ? "deleted" : "all"}
        preFilters={preFilters}
        extraButtons={<ActiveInactiveTabs tab={statusTab} onTab={setStatusTab} testId="ink-tabs" />}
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
          "This ink or chemical will be deactivated and can no longer be chosen on new requisitions. Do you want to proceed?"
        }
        selectedRows={selectedRows}
        setSelectedRows={setSelectedRows}
        reload={reload}
        query={query}
        searchFields={["materialName", "itemCode"]}
        setQuery={setQuery}
        filters={filters}
        setFilters={setFilters}
        createPermission={permission?.includes("inkAndChemical_create")}
        updatePermission={permission?.includes("inkAndChemical_update")}
        deletePermission={permission?.includes("inkAndChemical_update")}
        viewPermission={true}
        ViewComponent={InkAndChemicalUpdateForm}
        hideDeleteCondition={(row) => Number(row.status) !== 1}
        renderExtraActions={(row) =>
          Number(row.status) === 0 && permission?.includes("inkAndChemical_update") ? (
            <ActivateRowButton row={row} noun="Ink and chemical" activate={(id) => inkAndChemicalService.update(id, { status: 1 })} onDone={() => setReload((n) => n + 1)} />
          ) : null
        }
      />
    </>
  );
}
