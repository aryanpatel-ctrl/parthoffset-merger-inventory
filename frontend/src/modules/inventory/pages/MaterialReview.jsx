import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { useListSearchParams } from "../../../Admin/layouts/listUrlMemory";
import { Box, Button, HStack, Text, VStack } from "@chakra-ui/react";

import ListingLayout from "../../../Admin/layouts/ListingLayout";
import { INVENTORY_LISTS, reviewTabOf } from "../listConfigs";
import { qk, useStatsQuery } from "../../../api/query";
import { materialRequisitionService } from "../../../api/services/inventoryModule.service";
import { formatDateForDisplay as formatDate } from "../../../utils/dateHelpers";
import JobCardDetailsPopup from "../../process_approval/components/JobCardDetailsPopup";
import { getSobNumbers, isAwaitingReview, isApprovedOpen, mrItemsAsAsked } from "../utils/materialRequisition";
import { usePermission } from "../../../hooks/usePermission";
import { StatusIndicator, urgencyOf, plural, reviewIndicatorOf, reviewCountsText } from "../../../shared/doc";
import ReviewItemsTable from "../components/mr/ReviewItemsTable";

// List endpoint, search fields and cache key, shared with the sidebar prefetch
const LIST = INVENTORY_LISTS.review;

// Review tabs map 1:1 to the backend review scopes (drafts are never part of review). The approver decides on
// the MR page (stock, Job Card notice and Approve / Reject there); this list only lists.
// Shown as buttons right after the search bar, as on the MR list (user decision 2026-10-22): no "All" button; with none
// chosen the list shows every MR in review ("all"), and clicking the chosen button again goes back to that
// Four statuses from the items inside (user decision 2026-10-23); every MR is under exactly one button:
// Pending review (nothing decided) · In process (any mix: on hold, an open rejection, waiting again) · Approved
// (every item approved; a rejection the requester accepted no longer counts) · Rejected (every item rejected)
const REVIEW_TABS = [
  { key: "pending", label: "Pending review", statKey: "pending" },
  { key: "in_process", label: "In process", statKey: "inProcess" },
  { key: "approved", label: "Approved", statKey: "approved" },
  { key: "rejected", label: "Rejected", statKey: "rejected" },
];

// Urgency as text (not a pill): Normal plain, High orange, Critical red
const UrgencyText = ({ urgency }) => {
  const u = urgencyOf(urgency);
  return <Text as="span" color={u.color ? `indicator.${u.color}.fg` : "fg.muted"}>{u.label}</Text>;
};

const DEPARTMENT_LABELS = {
  "pre-press": "Pre-Press",
  printing: "Printing",
  "post-press": "Post-Press",
  packing: "Packing",
  other: "Other",
};

export default function MaterialReview() {
  const { hasPermission } = usePermission();
  const navigate = useNavigate();

  // The tab is part of the URL (?tab=pending), so Back / reload / reopening keeps it
  const [searchParams, setSearchParams] = useListSearchParams();
  const activeTab = reviewTabOf(searchParams);
  const [selectedRows, setSelectedRows] = useState([]);
  const [query, setQuery] = useState("");
  const [filters, setFilters] = useState([{ columnName: "", searchType: "", searchValue: "" }]);

  const [jobCardPopupId, setJobCardPopupId] = useState(null);

  const { data: stats } = useStatsQuery(qk.inventory.mr, materialRequisitionService.getReviewStats, {
    key: qk.inventory.mr.extra("reviewStats"),
  });

  // Switching tabs starts from page 1 (the list keeps its page in the URL)
  // toggle: the status buttons (the chosen one again clears it); the KPI cards always choose theirs
  const changeTab = (tab, toggle = false) => {
    setSelectedRows([]);
    const next = new URLSearchParams(window.location.search);
    // Always written, also for the default tab: a bare URL means "reopen the remembered tab" (listUrlMemory).
    // The chosen button again: back to every MR in review
    next.set("tab", toggle && tab === activeTab ? "all" : tab);
    next.delete("page");
    setSearchParams(next, { replace: true });
  };


  const columns = [
    {
      name: "MR number",
      value: "requisitionNo",
      render: (row) => (
        <Text
          as="button"
          type="button"
          fontWeight="medium"
          color="fg.default"
          textDecoration="underline"
          textDecorationColor="border.strong"
          _hover={{ textDecorationColor: "currentColor" }}
          onClick={() => navigate(`/admin/inventory/review/${row._id}`)}
        >
          {row.requisitionNo || "-"}
        </Text>
      ),
    },
    {
      name: "Job Card",
      value: ["jobCard", "jobCardNo", "jobCardNo"],
      render: (row) => {
        const jobCardNo = row.jobCard?.jobCardNo?.jobCardNo;
        if (!jobCardNo || !row.jobCard?._id) return "-";
        return (
          <Text
            as="button"
            type="button"
            color="fg.default"
            textDecoration="underline"
            onClick={() => setJobCardPopupId(row.jobCard._id)}
          >
            {jobCardNo}
          </Text>
        );
      },
    },
    {
      name: "SOB No.",
      render: (row) => getSobNumbers(row),
    },
    {
      name: "Department",
      value: "requestingDepartment",
      render: (row) => DEPARTMENT_LABELS[row.requestingDepartment] || row.department?.name || row.requestingDepartment || "-",
    },
    {
      name: "Customer",
      value: "customerName",
      render: (row) =>
        row.customerName ||
        row.jobCard?.artWorkDetails?.[0]?.clientName ||
        row.jobCard?.jobCardNo?.artWorkDetails?.[0]?.clientName ||
        "-",
    },
    {
      name: "Items",
      // As asked: a substitute accepted later is folded back on its line (as the MR list counts them)
      render: (row) => plural(mrItemsAsAsked(row.items).length, "item"),
    },
    {
      name: "Urgency",
      value: "urgencyLevel",
      render: (row) => <UrgencyText urgency={row.urgencyLevel} />,
    },
    {
      name: "Status",
      value: "mrStatus",
      // The review status from the items inside, and how many items have each decision
      render: (row) => (
        <VStack align="start" spacing={0.5}>
          <StatusIndicator docType="mr" doc={row} indicator={reviewIndicatorOf(row)} />
          {reviewCountsText(row) && <Text fontSize="xs" color="fg.muted" whiteSpace="nowrap">{reviewCountsText(row)}</Text>}
        </VStack>
      ),
    },
    {
      name: "Required by",
      value: "requiredDate",
      render: (row) => formatDate(row.requiredDate),
    },
  ];

  return (
    <Box display="flex" flexDirection="column" h="100%">


      <Box flex="1" minH={0}>
        <ListingLayout
          key={activeTab}
          columns={columns}
          url={LIST.url(searchParams)}
          // Status buttons right after the search bar (as on the MR list)
          extraButtons={(
            <HStack spacing={2} flexWrap="wrap" role="group" aria-label="Review status">
              {REVIEW_TABS.map((tab) => {
                const count = stats?.[tab.statKey];
                return (
                  <Button
                    key={tab.key}
                    size="xs"
                    colorScheme="blue"
                    variant={activeTab === tab.key ? "solid" : "outline"}
                    aria-pressed={activeTab === tab.key}
                    onClick={() => changeTab(tab.key, true)}
                  >
                    {tab.label}
                    {count !== undefined && count !== null ? ` (${count})` : ""}
                  </Button>
                );
              })}
            </HStack>
          )}
          // Rows open the MR in review mode (/inventory/review/:id): the only place the decision is taken
          viewurl="/inventory/review"
          // ">" before the ID: the MR's items with their decisions, under the row (user request 2026-10-23)
          renderRowDetails={(row) => <ReviewItemsTable mr={row} />}
          rowLabel={(row) => row.requisitionNo}
          selectedRows={selectedRows}
          setSelectedRows={setSelectedRows}
          query={query}
          searchFields={LIST.searchFields}
          setQuery={setQuery}
          filters={filters}
          setFilters={setFilters}
          createPermission={false}
          // The pencil, as on the MR and RFQ lists (user request 2026-10-23): opens the review in edit mode; greyed
          // out on an MR with nothing left to decide or send (rejected, cancelled, done)
          updateurl="/inventory/review/edit"
          updatePermission={hasPermission("materialRequisition_approve")}
          disableEditCondition={(row) => !(isAwaitingReview(row) || isApprovedOpen(row))}
          deletePermission={false}
          viewPermission={true}
          showStatus={false}
          compactActions={true}
          queryKey={LIST.queryKey}
          invalidateOnChange="mr"
          moduleName={LIST.moduleName}
          urlState
        />
      </Box>

      <JobCardDetailsPopup
        isOpen={!!jobCardPopupId}
        onClose={() => setJobCardPopupId(null)}
        jobCardId={jobCardPopupId}
      />
    </Box>
  );
}
