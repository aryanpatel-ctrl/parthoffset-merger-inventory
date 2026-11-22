import { useState } from "react";
import { useUser } from "../../../../Admin/context/UserContext";
import ListingLayout from "../../../../Admin/layouts/ListingLayout";
import { Helmet } from "react-helmet";
import PaperUpdateForm from "./PaperUpdateForm";
import ActiveInactiveTabs from "../../../../Admin/components/ActiveInactiveTabs";
import ActivateRowButton from "../../../../Admin/components/ActivateRowButton";
import { paperService } from "../../../../api/services";
const serverUrl = import.meta.env.VITE_SERVER_URL;

export default function Paper() {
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
        <title>Paper | Parthoffset</title>
      </Helmet>
      <ListingLayout
        moduleName="paper"
        status={statusTab === "inactive" ? "deleted" : "all"}
        preFilters={preFilters}
        extraButtons={<ActiveInactiveTabs tab={statusTab} onTab={setStatusTab} testId="paper-tabs" />}
        columns={[
          { name: "Quality", value: "quality" },
          { name: "GSM", value: "gsm" },
          { name: "Mill", value: "mill" },
          { name: "Finish", value: "finish" },
          { name: "Status", value: "status" },
        ]}
        url={`${serverUrl}/paper/`}
        updateurl={"/paper/update"}
        createurl={"/paper/create"}
        deleteurl={`${serverUrl}/paper`}
        deleteMessage={
          "This paper will be deactivated and can no longer be chosen on new requisitions. Do you want to proceed?"
        }
        selectedRows={selectedRows}
        setSelectedRows={setSelectedRows}
        reload={reload}
        query={query}
        searchFields={["quality", "mill", "finish"]}
        setQuery={setQuery}
        filters={filters}
        setFilters={setFilters}
        createPermission={permission?.includes("paper_create")}
        updatePermission={permission?.includes("paper_update")}
        deletePermission={permission?.includes("paper_update")}
        viewPermission={true}
        ViewComponent={PaperUpdateForm}
        hideDeleteCondition={(row) => Number(row.status) !== 1}
        renderExtraActions={(row) =>
          Number(row.status) === 0 && permission?.includes("paper_update") ? (
            <ActivateRowButton row={row} noun="Paper" activate={(id) => paperService.update(id, { status: 1 })} onDone={() => setReload((n) => n + 1)} />
          ) : null
        }
      />
    </>
  );
}
