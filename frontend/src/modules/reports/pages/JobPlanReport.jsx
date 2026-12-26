import { useState } from "react";
import { Helmet } from "react-helmet";
import { Box, Button, Flex, FormControl, FormErrorMessage, HStack } from "@chakra-ui/react";
import ListingLayout from "../../../Admin/layouts/ListingLayout";
import CustomFormLabel from "../../../shared/components/forms/CustomFormLabel";
import CustomInput from "../../../shared/components/forms/CustomInput";
import { formatDate } from "../../../shared/doc/format.js";
import { StatusBadge, StatusTabs } from "../../../shared/list/StatusParts";
import JobTypeBadge from "../../manufacturing/components/JobTypeBadge";
import { PLAN_TABS } from "../../manufacturing/planWords";
import { useReportDownload } from "../reportHelpers";

const btn = { height: "1.7rem", fontSize: "0.75rem" };

/**
 * The Job Plan report (owner 2026-12-26, in place of the old Job Card's): every plan made between two days, by status,
 * with its Job Sheet, SOB, reference, category, paper type and GSM; Download gives the same rows as Excel
 */
export default function JobPlanReport() {
  const [tab, setTab] = useState("all");
  const [query, setQuery] = useState("");
  const [filters, setFilters] = useState([{ columnName: "", searchType: "", searchValue: "" }]);
  const [dates, setDates] = useState({ from: "", to: "" });
  // The dates the list is read with: Search takes them, Reset clears them
  const [asked, setAsked] = useState({ from: "", to: "" });
  const downloadReport = useReportDownload();
  const wrong = dates.from && dates.to && dates.from > dates.to ? "To Date is before From Date" : "";
  const ask = (d) => new URLSearchParams(Object.entries(d).filter(([, v]) => v)).toString();
  const params = ask(asked);
  const download = () => downloadReport(`/job-plan/export?${ask({ ...asked, status: tab === "all" ? "" : tab, q: query.trim() })}`, "Job_Plan_Report.xlsx");
  return (
    <Flex direction="column" h="100%" minH="0" data-testid="job-plan-report">
      <Helmet><title>Job Plan Report | Parthoffset</title></Helmet>
      <Box p={4} bg="white" borderRadius="xl" boxShadow="sm" mb={2} flexShrink={0}>
        <HStack spacing={4} align="flex-start" wrap="wrap">
          <FormControl maxW="160px"><CustomFormLabel>From Date</CustomFormLabel>
            <CustomInput type="date" value={dates.from} onChange={(e) => setDates((d) => ({ ...d, from: e.target.value }))} aria-label="From Date" /></FormControl>
          <FormControl maxW="160px" isInvalid={!!wrong}><CustomFormLabel>To Date</CustomFormLabel>
            <CustomInput type="date" value={dates.to} onChange={(e) => setDates((d) => ({ ...d, to: e.target.value }))} aria-label="To Date" />
            <FormErrorMessage fontSize="0.65rem">{wrong}</FormErrorMessage></FormControl>
          <HStack pt={5}>
            <Button colorScheme="blue" onClick={() => setAsked(dates)} isDisabled={!!wrong} style={btn} data-testid="report-search">Search</Button>
            <Button variant="outline" onClick={() => { setDates({ from: "", to: "" }); setAsked({ from: "", to: "" }); setQuery(""); }} style={btn}>Reset</Button>
            <Button colorScheme="gray" onClick={download} style={btn} data-testid="report-download">Download</Button>
          </HStack>
        </HStack>
      </Box>
      <Box flex="1" minH="0">
        <ListingLayout
          // The list reads its address once: other dates start it again at page 1
          key={params}
          url={`/job-plan${params ? `?${params}` : ""}`}
          searchFields={["number"]}
          preFilters={{ status: { $in: PLAN_TABS[tab].statuses } }}
          query={query}
          setQuery={setQuery}
          filters={filters}
          setFilters={setFilters}
          status="all"
          jobSheetStyle
          columns={[
            { name: "Job Plan No", value: "number" },
            { name: "Created Date", value: "createdAt", render: (p) => (p.createdAt ? formatDate(p.createdAt) : "-") },
            { name: "Job Sheet No", value: "jobSheetNumber", render: (p) => p.jobSheetNumber || "-" },
            { name: "SOB ID", value: "sobNumber", render: (p) => p.sobNumber || "-" },
            { name: "Reference ID", value: "referenceId", render: (p) => p.referenceId || "-" },
            { name: "Job", value: "jobType", render: (p) => <JobTypeBadge type={p.jobType} /> },
            { name: "Product", value: "productName", render: (p) => p.productName || "-" },
            { name: "Customer", value: "clientName", render: (p) => p.clientName || "-" },
            { name: "Category", value: "categoryName", render: (p) => p.categoryName || "-" },
            { name: "Paper Type", value: "paperTypeName", render: (p) => p.paperTypeName || "-" },
            { name: "GSM", value: "gsm", render: (p) => p.gsm || "-" },
            { name: "Status", value: "status", render: (p) => <StatusBadge tabs={PLAN_TABS} status={p.status} /> },
          ]}
          extraButtons={<StatusTabs tabs={PLAN_TABS} tab={tab} onTab={setTab} testId="job-plan-report-tabs" />}
          createPermission={false}
          updatePermission={false}
          deletePermission={false}
          viewPermission
          viewurl="/job-plan/view"
          moduleName="jobPlanReport"
        />
      </Box>
    </Flex>
  );
}
