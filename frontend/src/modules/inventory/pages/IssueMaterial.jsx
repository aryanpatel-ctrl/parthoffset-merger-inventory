import { useState } from "react";
import { Helmet } from "react-helmet";
import { Box, Button, HStack, Text } from "@chakra-ui/react";
import ListingLayout from "../../../Admin/layouts/ListingLayout";
import { usePermission } from "../../../hooks/usePermission";
import { formatDate } from "../../../shared/doc/format.js";

/** One tab per status (owner 2026-11-17: the tabs a Material Issue needs, no status dropdown), each in its colour */
const TABS = {
  all: { label: "All", color: "#275B9B", statuses: ["draft", "issued", "partially_returned", "returned"] },
  draft: { label: "Draft", color: "#FFA800", statuses: ["draft"] },
  issued: { label: "Issued", color: "#1BC5BD", statuses: ["issued"] },
  partially_returned: { label: "Partly returned", color: "#9857FF", statuses: ["partially_returned"] },
  returned: { label: "Returned", color: "#0073e9", statuses: ["returned"] },
  cancelled: { label: "Cancelled", color: "#6c757d", statuses: ["cancelled"] },
};

/** An issue's status as the Job Sheet list shows its own: a solid badge in the status's colour */
function StatusBadge({ status }) {
  const t = TABS[status] ?? { label: status, color: "#6c757d" };
  return (
    <Box as="span" display="inline-block" bg={t.color} color="white" fontSize="xs" fontWeight="600" px={2.5} py={0.5} borderRadius="md" whiteSpace="nowrap" data-status={status}>
      {t.label}
    </Box>
  );
}

/**
 * Issue Material (owner 2026-11-17: as Work Orders, the Job Sheet Preparation list; every issue is listed, a job's
 * or another MR's). Owner 2026-12-25: a Manufacturing page (step 4 of its menu), no longer under Stores. A Work
 * Order's Send for material issue makes its draft here; the store opens it (Edit), checks what goes and presses Issue.
 * The search box, one tab per status, the table, and each row's Actions: View (the issue) and Edit (a draft only).
 * No Create: each slip comes from its operation's card (or another MR's Issue button)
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
        url="/inventory/material-issue"
        viewurl="/manufacturing/material-issue"
        updateurl="/manufacturing/material-issue/edit"
        searchFields={["issueNumber"]}
        preFilters={{ issueStatus: { $in: TABS[tab].statuses } }}
        query={query}
        setQuery={setQuery}
        filters={filters}
        setFilters={setFilters}
        status="all"
        columns={[
          { name: "Issue No", value: "issueNumber", sortValue: null, render: (r) => <Text as="span" data-testid={`issue-${r.issueNumber}`}>{r.issueNumber}</Text> },
          // What it is for: the work order operation (its Send for material issue), or the MR of another issue
          { name: "For", value: "forWhat", sortValue: null, render: (r) => (r.workOrder
            ? <Text as="span" data-testid={`issue-for-${r.issueNumber}`}>{`${r.workOrder.number} · ${r.workOrder.seq} ${r.workOrder.operation}`}</Text>
            : r.materialRequisition?.requisitionNo || "-") },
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
        // No Create (owner 2026-12-25): a slip is made by its operation's Send for material issue (its Shop Floor card),
        // or by an MR's own Issue button
        createPermission={false}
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
