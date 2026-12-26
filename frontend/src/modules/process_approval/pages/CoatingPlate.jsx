import { useState, useEffect } from "react";
import { useMayEditCompleted } from "../../../shared/roleRules";
import { useMasterData } from "../../../Admin/context/MasterDataContext";
import { useLocation } from "react-router-dom";
import { HStack, Button, Tooltip } from "@chakra-ui/react";
import { useUser } from "../../../Admin/context/UserContext";
import ListingLayout from "../../../Admin/layouts/ListingLayout";
import { Helmet } from "react-helmet";
import CoatingPlateUpdateForm from "./CoatingPlateUpdateForm";
import { useMultipleDropdowns } from "../../../hooks/useDropdownData";
import { getCoatingPlateSobIdDisplay } from "../../../utils/dataUtils";

export default function CoatingPlate() {
  const mayEditCompletedStep = useMayEditCompleted("step");
  const coatings = useMasterData().get("coatings");
  const { permission } = useUser();
  const location = useLocation();
  const [selectedRows, setSelectedRows] = useState([]);
  const [reload] = useState(0);
  const [query, setQuery] = useState("");
  const [filters, setFilters] = useState([
    { columnName: "", searchType: "", searchValue: "" },
  ]);
  const initialTab = (location.state?.activeTab === "complete" || location.state?.activeTab === "completed" || location.state?.activeTab === "sent") ? "completed" : "pending";
  const [statusTab, setStatusTab] = useState(initialTab);

  useEffect(() => {
    if (location.state?.activeTab) {
      const target = (location.state.activeTab === "complete" || location.state.activeTab === "completed" || location.state.activeTab === "sent") ? "completed" : "pending";
      setStatusTab(target);
    }
  }, [location.state?.activeTab]);

  const preFilters = {};
  if (statusTab === "deleted") {
    preFilters.status = 2;
  } else if (statusTab === "pending") {
    preFilters.status = 1;
    preFilters.coatingPlateStatus = { $nin: ["complete", "done", "Done", "Complete"], $not: { $regex: "^Sent", $options: "i" } };
  } else if (statusTab === "completed") {
    preFilters.status = 1;
    preFilters.coatingPlateStatus = { $regex: "^(Sent|complete|done)", $options: "i" };
  }

  const { data: dropdowns } = useMultipleDropdowns({
    machines: { endpoint: "/machine", params: { limit: 500 } },
  });
  const { machines = [] } = dropdowns;

  // coating plate
  return (
    <>
      <Helmet>
        <title>Coating Plate | Parthoffset</title>
      </Helmet>

      <ListingLayout
        status={statusTab === "deleted" ? "deleted" : "all"}
        preFilters={preFilters}
        extraButtons={
          <HStack spacing={0} bg="gray.50" p="2px" borderRadius="md" border="1px solid" borderColor="#4C585B">
            <Button
              size="xs"
              variant="ghost"
              borderRadius="sm"
              bg={statusTab === "pending" ? "white" : "transparent"}
              color={statusTab === "pending" ? "#FFA800" : "gray.600"}
              boxShadow={statusTab === "pending" ? "xs" : "none"}
              onClick={() => setStatusTab("pending")}
              _hover={{ bg: statusTab === "pending" ? "white" : "gray.100" }}
              fontWeight="700"
              px={2.5}
              h="22px"
              fontSize="11px"
            >
              Pending
            </Button>
            <Button
              size="xs"
              variant="ghost"
              borderRadius="sm"
              bg={statusTab === "completed" ? "white" : "transparent"}
              color={statusTab === "completed" ? "#1BC5BD" : "gray.600"}
              boxShadow={statusTab === "completed" ? "xs" : "none"}
              onClick={() => setStatusTab("completed")}
              _hover={{ bg: statusTab === "completed" ? "white" : "gray.100" }}
              fontWeight="700"
              px={2.5}
              h="22px"
              fontSize="11px"
            >
              Completed
            </Button>
          </HStack>
        }
        columns={[
          { name: "Job Sheet No", value: ["jobCardNo", "jobCardNo"] },
          {
            name: "SOB ID",
            sortValue: ["jobCardNo", "artWorkDetails"],
            render: (row) => getCoatingPlateSobIdDisplay(row?.jobCardNo, coatings),
          },
          {
            // The old team's Plate Type: each coating that needs a plate, with its plates
            name: "Plate Type",
            value: "plateType",
            render: (row) => (
              <span style={{ color: "#275B9B", fontWeight: 600, fontSize: "11px" }}>
                {row.coatingPlates?.length
                  ? `Coating Plate - ${row.coatingPlates.map((c) => `${c.name} (${c.noOfPlate})`).join(", ")}`
                  : row.plateType || "Coating Plate"}
              </span>
            ),
          },

          {
            name: "Extra Plates",
            value: "noOfExtraPlates",
            render: (row) => (row.extraPlate ? row.noOfExtraPlates : "-"),
          },
          {
            name: "Plate Size",
            render: (row) => {
              const machineName = typeof row.coatingPlateMachine === "string" ? row.coatingPlateMachine.trim() : "";
              if (!machineName) return "-";
              const machine = machines.find(m => (m.machineName && m.machineName === machineName) || (m.machineIdentifier && m.machineIdentifier === machineName));
              if (!machine) return "-";
              const len = machine.plateSizeLength || "";
              const wid = machine.plateSizeWidth || "";
              if (len && wid) return `${len} x ${wid}`;
              return len || wid || "-";
            }
          },
          {
            name: "Coating Plate Status",
            value: "coatingPlateStatus",
            width: "200px",
            render: (row) => {
              if (row.stage === 3) return <span data-testid="list-qc-to-do" style={{ color: "#FFA800", fontSize: "11px", fontWeight: "bold" }}>QC to do</span>;
              const rawStatus = (row.coatingPlateStatus || "pending").toString();
              if (rawStatus.toLowerCase() === "complete" || rawStatus.toLowerCase() === "done") {
                return (
                  <span style={{ color: "#1BC5BD", fontSize: "11px", fontWeight: "bold" }}>
                    Complete
                  </span>
                );
              }
              const sentLogsCount = (row.plateLogs || []).filter(log => log.action && (/sent\s+to\s+vendor/i.test(log.action) || /^Sent\s+\d+$/i.test(log.action))).length;
              if (sentLogsCount === 0) {
                return <span style={{ color: "#FFA800", fontSize: "11px", fontWeight: "bold" }}>Pending</span>;
              }
              const sentBadges = Array.from({ length: sentLogsCount }, (_, i) => `Sent ${i + 1}`);
              return (
                <Tooltip label={`Plate sent to vendor ${sentLogsCount} time(s)`} hasArrow placement="top">
                  <div className="flex flex-wrap gap-1 items-center">
                    {sentBadges.map((label) => (
                      <span key={label} style={{ color: "#38A169", fontSize: "11px", fontWeight: "bold", backgroundColor: "#E6FFFA", padding: "1px 6px", borderRadius: "4px" }}>
                        {label}
                      </span>
                    ))}
                  </div>
                </Tooltip>
              );
            },
          },
          {
            name: "Status",
            width: "120px",
            render: (row) => {
              const v = row.status;
              const color = v === 0 ? "#275B9B" : v === 1 ? "#1BC5BD" : "red";
              const label = v === 0 ? "Inactive" : v === 1 ? "Active" : "Deleted";
              return <span style={{ color, fontSize: "12px", fontWeight: 500 }}>{label}</span>;
            }
          },
        ]}
        url="/coating-plate?join=jobCardNo"
        updateurl={"/coating-plate/update"}
        createurl={"/coating-plate/create"}
        deleteurl={statusTab === 'pending' ? "/coating-plate/cancel-pending" : "/coating-plate"}
        deleteMessage={statusTab === 'pending' ? "Cancel this pending coating plate job?" : "Deleting this coating plate record may affect related records. Proceed?"}
        selectedRows={selectedRows}
        setSelectedRows={setSelectedRows}
        reload={reload}
        query={query}
        searchFields={[
          "jobCardNo.jobCardNo",
          "jobCardNo.jobPaperSize",
          "coatingPlateStatus",
          "jobCardNo.artWorkDetails.artWorkNo",
          "jobCardNo.artWorkDetails.artWorkNumber",
          "jobCardNo.artWork.artWorkNo",
          "jobCardNo.artWork.artWorkNumber",
          "jobCardNo.artWork.salesOrderBookingId.artWorkNumber",
        ]}
        setQuery={setQuery}
        filters={filters}
        setFilters={setFilters}
        createPermission={false}
        updatePermission={permission?.includes("coatingPlate_update")}
        deletePermission={permission?.includes("coatingPlate_delete")}
        hideDeleteCondition={() => statusTab === "completed"}
        viewPermission={true}
        disableEditCondition={(row) => {
          // Owner 2026-11-21: a completed step is changed by who holds completedStep_edit (never a role's name)
          if (mayEditCompletedStep) return false;
          const s = (row.coatingPlateStatus || "").toLowerCase();
          return s === "complete" || /^sent\s+\d+$/i.test(s);
        }}
        ViewComponent={CoatingPlateUpdateForm}
        moduleName="coatingPlate"
      />
    </>
  );
}
