import { useState, useEffect } from "react";
import { useMayEditCompleted } from "../../../shared/roleRules";
import { useLocation } from "react-router-dom";
import { HStack, Button } from "@chakra-ui/react";
import { useUser } from "../../../Admin/context/UserContext";
import ListingLayout from "../../../Admin/layouts/ListingLayout";
import { Helmet } from "react-helmet";
import { formatDateForDisplay as formatDate } from "../../../utils/dateHelpers";

import DieDrawingForm from "./DieDrawingUpdateForm";
import { getSobIdDisplayForDieDrawing } from "../../../utils/dataUtils";

export default function DieDrawing() {
  const mayEditCompletedStep = useMayEditCompleted("step");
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
        preFilters.dieDrawingStatus = { $nin: ["complete", "done", "Done", "Complete"] };
    } else if (statusTab === "completed") {
        preFilters.status = 1;
        preFilters.dieDrawingStatus = { $in: ["complete", "done", "Done", "Complete"] };
    }

    return (
        <>

            {/* die drawing */}
            <Helmet>
                <title>Die Drawing | Parthoffset</title>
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
                    { name: "JOB SHEET NO", value: ["jobCardNo", "jobCardNo"] },
                    {
                name: "SOB ID",
                sortValue: ["jobCardNo", "artWorkDetails"],
                render: (row) => getSobIdDisplayForDieDrawing(row?.jobCardNo),
            },

                    {
                        name: "Reference ID",
                        value: "reference",
                        render: (row) => {
                            if (row.reference && row.reference !== "JobSheetPreparation" && row.reference !== "JobSheetComplete") {
                                return row.reference;
                            }
                            return "-";
                        }
                    },
                    { name: "PAPER SIZE", value: ["jobCardNo", "jobPaperSize"] },
                    {
                        name: "Sent Date",
                        value: "sendingDate",
                        render: (row) => formatDate(row.sendingDate || row.createdAt) || "-",
                    },
                    {
                        name: "Approval Date",
                        value: "receivedApprovalDate",
                        render: (row) => {
                            const dateVal =
                                row.correctionInformation?.receivedApprovalDate ||
                                row.plateTimestamps?.approvalRejectionDate ||
                                (["complete", "done"].includes((row.dieDrawingStatus || "").toLowerCase()) ? row.updatedAt : null);
                            return formatDate(dateVal) || "-";
                        },
                    },
                    {
                        name: "TYPE",
                        render: (row) => {
                            const m = row.mode;
                            if (!m || m.toLowerCase() === "auto") return "-";
                            return m.charAt(0).toUpperCase() + m.slice(1);
                        }
                    },
                    {
                        name: "Die Drawing Status",
                        value: "dieDrawingStatus",
                        width: "140px",
                        render: (row) => {
                            if (row.stage === 3) return <span data-testid="list-qc-to-do" style={{ color: "#FFA800", fontSize: "11px", fontWeight: "bold" }}>QC to do</span>;
                            let color = "";
                            const s = (row.dieDrawingStatus || "pending").toLowerCase();
                            switch (s) {
                                case "pending": color = "#FFA800"; break;
                                case "complete": color = "#1BC5BD"; break;
                                default: color = "#6c757d";
                            }
                            const label = s.charAt(0).toUpperCase() + s.slice(1);
                            return (
                                <span style={{ color, fontSize: "11px", cursor: "pointer", transition: "all 0.2s ease-in-out" }}
                                    className="hover:underline hover:opacity-80">
                                    {label}
                                </span>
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
                url="/die-drawing?join=jobCardNo"
                updateurl={"/die-drawing/update"}
                createurl={"/die-drawing/create"}
                deleteurl={statusTab === 'pending' ? "/die-drawing/cancel-pending" : "/die-drawing"}
                deleteMessage={statusTab === 'pending' ? "Cancel this pending die drawing job?" : "Deleting this die drawing record may affect related records. Proceed?"}
                selectedRows={selectedRows}
                setSelectedRows={setSelectedRows}
                reload={reload}
                query={query}
                searchFields={[
                    "jobCardNo.jobCardNo",
                    "jobCardNo.jobPaperSize",
                    "mode",
                    "reference",
                    "dieDrawingStatus",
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
                updatePermission={permission?.includes("dieDrawing_update")}
                deletePermission={permission?.includes("dieDrawing_delete")}
                hideDeleteCondition={() => statusTab === "completed"}
                viewPermission={permission?.includes("dieDrawing_read")}
                disableEditCondition={(row) => {
                    // Owner 2026-11-21: a completed step is changed by who holds completedStep_edit (never a role's name)
                    if (mayEditCompletedStep) return false;
                    return (row.dieDrawingStatus || "").toLowerCase() === "complete";
                }}
                ViewComponent={DieDrawingForm}
                moduleName="dieDrawing"
            />
        </>
    );
}
