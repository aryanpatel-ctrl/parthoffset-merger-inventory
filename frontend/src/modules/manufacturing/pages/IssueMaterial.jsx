import { useState } from "react";
import { Helmet } from "react-helmet";
import { Box, Button, HStack, Text } from "@chakra-ui/react";
import ListingLayout from "../../../Admin/layouts/ListingLayout";
import { usePermission } from "../../../hooks/usePermission";
import { formatDate } from "../../../shared/doc/format.js";

const serverUrl = import.meta.env.VITE_SERVER_URL;

/** One tab per status (owner 2026-11-17: the tabs a Material Issue needs, no status dropdown), each in its colour */
const TABS = {
  all: { label: "All", color: "#275B9B", statuses: ["draft", "issued", "partially_returned", "returned"] },
  draft: { label: "Draft", color: "#EE9D01", statuses: ["draft"] },
  issued: { label: "Issued", color: "#1BC5BD", statuses: ["issued"] },
  partially_returned: { label: "Partly returned", color: "#805AD5", statuses: ["partially_returned"] },
  returned: { label: "Returned", color: "#3182CE", statuses: ["returned"] },
  cancelled: { label: "Cancelled", color: "#4A5568", statuses: ["cancelled"] },
};

/** An issue's status as the Job Sheet list shows its own: a solid badge in the status's colour */
function StatusBadge({ status }) {
  const t = TABS[status] ?? { label: status, color: "#718096" };
  return (
    <Box as="span" display="inline-block" bg={t.color} color="white" fontSize="xs" fontWeight="600" px={2.5} py={0.5} borderRadius="md" whiteSpace="nowrap" data-status={status}>
      {t.label}
    </Box>
  );
}

/**
 * 2 Issue Material (owner 2026-11-17: as Work Orders, the Job Sheet Preparation list; Material Issue moved here from
 * Stores, so every issue is listed, a job's or another MR's). A Work
 * Order's Send for material issue makes its draft here; the store opens it (Edit), checks what goes and presses Issue.
 * The search box, one tab per status, the table, and each row's Actions: View (the issue) and Edit (a draft only).
 * Create: more material for a job already on the floor
 */
export default function IssueMaterial() {
  const { hasPermission } = usePermission();
  const [query, setQuery] = useState("");
  const [filters, setFilters] = useState([{ columnName: "", searchType: "", searchValue: "" }]);
  const [tab, setTab] = useState("all");

  return (
    <>
      <Helmet><title>Issue Material | Parthoffset</title></Helmet>
      <ListingLayout
        url={`${serverUrl}/inventory/material-issue`}
        viewurl="/inventory/material-issue"
        updateurl="/inventory/material-issue/edit"
        createurl="/inventory/material-issue/new"
        searchFields={["issueNumber"]}
        preFilters={{ issueStatus: { $in: TABS[tab].statuses } }}
        query={query}
        setQuery={setQuery}
        filters={filters}
        setFilters={setFilters}
        status="all"
        columns={[
          { name: "Issue No", value: "issueNumber", sortValue: null, render: (r) => <Text as="span" fontWeight="semibold" data-testid={`issue-${r.issueNumber}`}>{r.issueNumber}</Text> },
          { name: "Job Card No", value: "jobCardNo", sortValue: null, render: (r) => <Text as="span" data-testid={`issue-job-${r.jobCard?.jobCardNo ?? ""}`}>{r.jobCard?.jobCardNo || "-"}</Text> },
          { name: "MR", value: "mrNo", sortValue: null, render: (r) => r.materialRequisition?.requisitionNo || "-" },
          { name: "Items", value: "itemCount", sortValue: null, render: (r) => String((r.items ?? []).length) },
          { name: "Issued To", value: "issuedToName", sortValue: null, render: (r) => r.issuedTo?.name || "-" },
          { name: "Date", value: "issueDate", sortValue: null, render: (r) => (r.issueDate ? formatDate(r.issueDate) : "-") },
          { name: "Issue Status", value: "issueStatus", sortValue: null, render: (r) => <StatusBadge status={r.issueStatus} /> },
        ]}
        extraButtons={
          <HStack spacing={0} bg="gray.50" p="2px" borderRadius="md" border="1px solid" borderColor="#4C585B" data-testid="issue-tabs">
            {Object.entries(TABS).map(([key, t]) => (
              <Button key={key} size="xs" variant="ghost" borderRadius="sm" bg={tab === key ? t.color : "transparent"} color={tab === key ? "white" : t.color}
                boxShadow={tab === key ? "xs" : "none"} onClick={() => setTab(key)} _hover={{ bg: tab === key ? t.color : "gray.100" }}
                fontWeight="700" px={2.5} h="22px" fontSize="11px" aria-pressed={tab === key}>
                {t.label}
              </Button>
            ))}
          </HStack>
        }
        createPermission={hasPermission("materialIssue_create")}
        updatePermission={hasPermission("materialIssue_update")}
        deletePermission={false}
        viewPermission
        disableEditCondition={(r) => r.issueStatus !== "draft"}
        jobSheetStyle
        moduleName="issueMaterial"
      />
    </>
  );
}
