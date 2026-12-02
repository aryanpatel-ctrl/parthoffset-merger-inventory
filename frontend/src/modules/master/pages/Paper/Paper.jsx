import { useEffect, useState } from "react";
import { useUser } from "../../../../Admin/context/UserContext";
import ListingLayout from "../../../../Admin/layouts/ListingLayout";
import { Helmet } from "react-helmet";
import PaperUpdateForm from "./PaperUpdateForm";
import ActiveInactiveTabs from "../../../../Admin/components/ActiveInactiveTabs";
import ActivateRowButton from "../../../../Admin/components/ActivateRowButton";
import { paperService } from "../../../../api/services";
import { HStack, Select } from "@chakra-ui/react";
import apiClient from "../../../../api/client";
import { ItemGroupFilter } from "../../components/ItemMasterFields";

export default function Paper() {
  const { permission } = useUser();

  const [selectedRows, setSelectedRows] = useState([]);
  const [reload, setReload] = useState(0);
  const [query, setQuery] = useState("");
  const [filters, setFilters] = useState([
    { columnName: "", searchType: "", searchValue: "" },
  ]);
  const [statusTab, setStatusTab] = useState("active");
  // Master › Item Groups (report 2026-12-01): the papers of a group's whole branch
  const [group, setGroup] = useState("");
  // Its template (ERPNext: the variants of one paper family, quality × GSM × mill)
  const [template, setTemplate] = useState("");
  const [templates, setTemplates] = useState([]);
  useEffect(() => {
    let live = true;
    apiClient.get("/inventory/item-templates?page=1&limit=500").then((res) => { if (live) setTemplates(res?.data?.data || []); }).catch(() => { if (live) setTemplates([]); });
    return () => { live = false; };
  }, []);
  const asked = [group ? `itemGroup=${group}` : "", template ? `template=${template}` : ""].filter(Boolean).join("&");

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
        extraButtons={(
          <HStack spacing={2}>
            <ItemGroupFilter itemType="paper" value={group} onChange={setGroup} />
            <Select size="sm" w="220px" bg="white" aria-label="Template" value={template} onChange={(e) => setTemplate(e.target.value)} data-testid="paper-template-filter">
              <option value="">All templates</option>
              {templates.map((t) => <option key={t._id} value={t._id}>{t.name}</option>)}
            </Select>
            <ActiveInactiveTabs tab={statusTab} onTab={setStatusTab} testId="paper-tabs" />
          </HStack>
        )}
        columns={[
          { name: "Quality", value: "quality" },
          { name: "GSM", value: "gsm" },
          { name: "Mill", value: "mill" },
          { name: "Finish", value: "finish" },
          { name: "Status", value: "status" },
        ]}
        url={asked ? `/paper/?${asked}` : "/paper/"}
        updateurl={"/paper/update"}
        createurl={"/paper/create"}
        deleteurl="/paper"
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
