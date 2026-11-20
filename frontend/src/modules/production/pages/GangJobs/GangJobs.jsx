/**
 * The Gang Jobs list, in the old lists' look (owner 2026-11-10: the employees know the old screens; the Gang Job, the one
 * new step, uses the same list as Job Sheet Preparation and Job Card Scheduling, ListingLayout, not a list of its own).
 * A Gang Job is the decision that the products on one complete Job Sheet share one print run. Above the list: the complete
 * sheets of several products still waiting for theirs, each with Make Gang Job. Then the list: search, a status filter
 * (Draft, Waiting for Approval, Approved: No Job Cards Yet, Job Cards Made, Cancelled), the columns Gang Job No, Job Sheet,
 * Date, Client, Products, Status and Print Run; View opens its page, where it is sent, approved and its Job Cards made.
 */
import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Helmet } from "react-helmet";
import { Box, Button, Flex, HStack, Link, Text } from "@chakra-ui/react";
import apiClient from "../../../../api/client";
import { API_BASE_URL } from "../../../../config/constants";
import ListingLayout from "../../../../Admin/layouts/ListingLayout";
import CustomButton from "../../../../shared/components/forms/CustomButton";
import { usePermission } from "../../../../hooks/usePermission";
import { useCustomToast } from "../../../../hooks/useCustomToast";
import { formatDateForDisplay as formatDate } from "../../../../utils/dateHelpers";

// The list's tabs (owner 2026-11-18: as the ArtWork and Job Sheet lists, no status dropdown): a Gang Job's status, the
// approved ones split by whether their Job Cards are made
const TABS = [
  { value: "", label: "All", color: "#275B9B" },
  { value: "draft", label: "Draft", color: "#DD6B20" },
  { value: "pending_approval", label: "Waiting for Approval", color: "#9857FF" },
  { value: "approved_no_card", label: "Approved", color: "#B7791F" },
  { value: "card_made", label: "Job Cards Made", color: "#1BC5BD" },
  { value: "cancelled", label: "Cancelled", color: "#E53E3E" },
];
// A status as a solid badge, as every list shows one
const STATUS_WORD = {
  draft: { label: "Draft", color: "#FFA800" },
  pending_approval: { label: "Waiting for Approval", color: "#9857FF" },
  approved: { label: "Approved", color: "#1BC5BD" },
  cancelled: { label: "Cancelled", color: "#E53E3E" },
};
const badge = (text, color) => <Box as="span" display="inline-block" bg={color} color="white" fontSize="11px" fontWeight="600" px={2} py={0.5} borderRadius="md" whiteSpace="nowrap">{text}</Box>;
const word = (text, color) => <span style={{ color, fontSize: "11px", fontWeight: 500 }}>{text}</span>;

export default function GangJobs() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { hasPermission } = usePermission();
  const { showSuccess, showError } = useCustomToast();
  const mayChange = hasPermission("jobSheetPreparation_update");
  const [status, setStatus] = useState("");
  const [query, setQuery] = useState("");
  const [selectedRows, setSelectedRows] = useState([]);
  const [filters, setFilters] = useState([]);
  const [reload, setReload] = useState(0);
  const [making, setMaking] = useState(null);
  const sheets = useQuery({ queryKey: ["gang-sheets"], queryFn: async () => (await apiClient.get("/gang-jobs/sheets"))?.data ?? [], enabled: mayChange, staleTime: 15_000 });
  const waitingSheets = Array.isArray(sheets.data) ? sheets.data : [];

  const make = async (sheet) => {
    setMaking(sheet._id);
    try {
      const made = await apiClient.post("/gang-jobs", { jobSheetId: sheet._id });
      showSuccess("Saved", `${sheet.number}: its Gang Job is made`);
      queryClient.invalidateQueries({ queryKey: ["gang-sheets"] });
      setReload((n) => n + 1);
      if (made?.data?._id) navigate(`/admin/gang-jobs/view/${made.data._id}`);
    } catch (err) {
      showError("Not made", err?.message || "Not made");
    } finally {
      setMaking(null);
    }
  };

  return (
    <>
      <Helmet><title>Gang Jobs | Parthoffset</title></Helmet>
      <Flex direction="column" h="100%" minH="0">

      {mayChange && !!waitingSheets.length && (
        <Box mx={3} mt={2} p={2} border="1px solid #CBD5E1" borderRadius="md" bg="#F7FAFC" data-testid="gang-to-make">
          <Text fontSize="sm" fontWeight="bold" color="#275B9B" mb={2}>
            {`${waitingSheets.length} complete Job ${waitingSheets.length === 1 ? "Sheet waits" : "Sheets wait"} for a Gang Job`}
          </Text>
          <Flex gap={2} wrap="wrap">
            {waitingSheets.map((s) => (
              <HStack key={s._id} spacing={2} bg="white" border="1px solid #CBD5E1" borderRadius="md" px={2} py={1} data-testid={`to-make-${s.number}`}>
                <Text fontSize="xs">{`${s.number} · ${s.products} products`}</Text>
                <CustomButton style={{ height: "1.5rem", fontSize: "0.75rem" }} isLoading={making === s._id} isDisabled={!!making && making !== s._id} onClick={() => make(s)}>
                  Make Gang Job
                </CustomButton>
              </HStack>
            ))}
          </Flex>
        </Box>
      )}

      <Box data-testid="gang-list" flex="1" minH="0">
        <ListingLayout
          columns={[
            { name: "Gang Job No", value: "number", width: "110px", render: (r) => <Text fontSize="11px" fontWeight={600} data-testid={`gang-${r.number}`}>{r.number}</Text> },
            {
              name: "Job Sheet", value: "sheetNumber", width: "110px", render: (r) => (r.sheetId
                ? <Link fontSize="11px" color="blue.600" href={`/admin/job-sheet-preparation/view/${r.sheetId}`} onClick={(e) => { e.preventDefault(); e.stopPropagation(); navigate(`/admin/job-sheet-preparation/view/${r.sheetId}`); }}>{r.sheetNumber}</Link>
                : r.sheetNumber),
            },
            { name: "Date", value: "createdAt", width: "85px", render: (r) => formatDate(r.createdAt) },
            { name: "Client", value: (r) => (r.clientNames || []).join(", "), render: (r) => <Text fontSize="11px" noOfLines={2} maxW="18rem" whiteSpace="normal" title={(r.clientNames || []).join(", ")}>{(r.clientNames || []).join(", ") || "-"}</Text> },
            {
              name: "Products", value: "products", render: (r) => (
                <Text fontSize="11px" noOfLines={2} maxW="18rem" whiteSpace="normal" title={(r.productNames || []).join(", ")}>{`${r.products} products: ${(r.productNames || []).join(", ")}`}</Text>
              ),
            },
            {
              name: "Gang Job Status", value: "status", width: "130px", render: (r) => {
                const w = STATUS_WORD[r.status] || { label: r.status, color: "#6c757d" };
                return badge(w.label, w.color);
              },
            },
            {
              name: "Print Run", value: "printRunNumber", width: "100px", render: (r) => (r.printRunId
                ? <Link fontSize="11px" color="blue.600" href={`/admin/job-card-generate/view/${r.printRunId}`} onClick={(e) => { e.preventDefault(); e.stopPropagation(); navigate(`/admin/job-card-generate/view/${r.printRunId}`); }}>{r.printRunNumber}</Link>
                : r.status === "approved" ? word("Make its Job Cards", "#B7791F") : "-"),
            },
          ]}
          url={`${API_BASE_URL}/gang-jobs`}
          selectedRows={selectedRows}
          setSelectedRows={setSelectedRows}
          reload={reload}
          query={query}
          setQuery={setQuery}
          searchFields={["number", "sheetNumber"]}
          filters={filters}
          setFilters={setFilters}
          status={status || "all"}
          showStatus={false}
          extraButtons={
            <HStack spacing={0} bg="gray.50" p="2px" borderRadius="md" border="1px solid" borderColor="#4C585B" data-testid="gang-tabs" role="tablist" aria-label="Gang Job status">
              {TABS.map((t) => (
                <Button key={t.value || "all"} role="tab" aria-selected={status === t.value} size="xs" variant="ghost" borderRadius="sm" bg={status === t.value ? "white" : "transparent"} color={status === t.value ? t.color : "gray.600"}
                  boxShadow={status === t.value ? "xs" : "none"} onClick={() => setStatus(t.value)} _hover={{ bg: status === t.value ? "white" : "gray.100" }} fontWeight="700" px={2.5} h="22px" fontSize="11px">
                  {t.label}
                </Button>
              ))}
            </HStack>
          }
          createPermission={false}
          updatePermission={false}
          deletePermission={false}
          viewPermission={true}
          viewurl="/gang-jobs/view"
          moduleName="gangJobs"
        />
      </Box>
      </Flex>
    </>
  );
}
