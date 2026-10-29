import { useState, useEffect } from "react";
import {
  Modal,
  ModalOverlay,
  ModalContent,
  ModalHeader,
  ModalBody,
  ModalCloseButton,
  Box,
  Text,
  Tabs,
  TabList,
  TabPanels,
  Tab,
  TabPanel,
  SimpleGrid,
  Badge,
  Spinner,
  Alert,
  AlertIcon,
  Table,
  Thead,
  Tbody,
  Tr,
  Th,
  Td,
  TableContainer,
  HStack,
  VStack,
  Progress,
  Divider,
  Icon,
  Link,
  Tooltip,
  Accordion,
  AccordionItem,
  AccordionButton,
  AccordionPanel,
  AccordionIcon,
  Button,
} from "@chakra-ui/react";
import {
  FiCheck,
  FiClock,
  FiCircle,
  FiMinus,
  FiExternalLink,
  FiPackage,
  FiFileText,
  FiShoppingCart,
  FiTruck,
  FiCheckCircle,
} from "react-icons/fi";
import { useNavigate } from "react-router-dom";
import { createPortal } from "react-dom";
import { Helmet } from "react-helmet";
import { FiPrinter } from "react-icons/fi";
import JobCardPrintView, { resolveJobCardPaperTypes } from "./JobCardPrintView";
import { jobCardService, coatingService, laminationService, inkAndChemicalService } from "../../../api/services";
import { materialRequisitionService } from "../../../api/services/inventoryModule.service";
import { formatDateForDisplay as formatDate } from "../../../utils/dateHelpers";
import { useCustomToast } from "../../../hooks/useCustomToast";

// Helper to format currency
const formatCurrency = (amount) => {
  if (!amount && amount !== 0) return "-";
  return new Intl.NumberFormat("en-IN", {
    style: "currency",
    currency: "INR",
    maximumFractionDigits: 0,
  }).format(amount);
};

// Helper to get Job Card Number from nested structure
const getJobCardNumber = (jobCard) => {
  if (!jobCard) return "-";
  if (typeof jobCard.jobCardNo === "object" && jobCard.jobCardNo?.jobCardNo) {
    return jobCard.jobCardNo.jobCardNo;
  }
  if (typeof jobCard.jobCardNo === "string") {
    return jobCard.jobCardNo;
  }
  if (jobCard.jobCardNumber) {
    return jobCard.jobCardNumber;
  }
  return "-";
};

// Status colors
const STATUS_COLORS = {
  pending: { bg: "orange.50", color: "orange.600", label: "Pending" },
  stock_available: { bg: "green.50", color: "green.600", label: "Stock Available" },
  stock_shortfall: { bg: "red.50", color: "red.600", label: "Stock Shortfall" },
  complete: { bg: "teal.50", color: "teal.600", label: "Complete" },
  draft: { bg: "gray.50", color: "gray.600", label: "Draft" },
  pending_approval: { bg: "yellow.50", color: "yellow.600", label: "Pending Approval" },
  under_review: { bg: "blue.50", color: "blue.600", label: "Under Review" },
  approved: { bg: "green.50", color: "green.600", label: "Approved" },
  partially_fulfilled: { bg: "blue.50", color: "blue.700", label: "Partially Fulfilled" },
  fulfilled: { bg: "teal.50", color: "teal.700", label: "Fulfilled" },
  rejected: { bg: "red.50", color: "red.600", label: "Rejected" },
  cancelled: { bg: "gray.100", color: "gray.700", label: "Cancelled" },
  sent: { bg: "blue.50", color: "blue.600", label: "Sent" },
  received: { bg: "teal.50", color: "teal.600", label: "Received" },
  posted: { bg: "green.50", color: "green.600", label: "Posted" },
  issued: { bg: "green.50", color: "green.600", label: "Issued" },
  qc_passed: { bg: "green.50", color: "green.600", label: "QC Passed" },
  qc_failed: { bg: "red.50", color: "red.600", label: "QC Failed" },
};

// Progress Step Component
const ProgressStep = ({ step, isLast }) => {
  const getIcon = () => {
    switch (step.icon) {
      case "check":
        return FiCheck;
      case "pending":
        return FiClock;
      case "empty":
        return FiCircle;
      default:
        return FiMinus;
    }
  };

  const getColor = () => {
    switch (step.status) {
      case "complete":
        return "green.500";
      case "pending":
        return "orange.500";
      case "not_started":
        return "gray.300";
      default:
        return "gray.400";
    }
  };

  const IconComponent = getIcon();

  return (
    <HStack spacing={0} flex={1}>
      <VStack spacing={0} align="center">
        <Box
          w="24px"
          h="24px"
          borderRadius="full"
          bg={step.status === "complete" ? "green.500" : step.status === "pending" ? "orange.100" : "gray.100"}
          display="flex"
          alignItems="center"
          justifyContent="center"
        >
          <Icon
            as={IconComponent}
            color={step.status === "complete" ? "white" : getColor()}
            boxSize={3}
          />
        </Box>
        <Text fontSize="9px" color="gray.600" textAlign="center" mt={1} maxW="60px" lineHeight="1.2">
          {step.name}
        </Text>
        {step.count !== undefined && step.count > 0 && (
          <Badge size="xs" colorScheme={step.status === "complete" ? "green" : "gray"} fontSize="8px">
            {step.count}
          </Badge>
        )}
      </VStack>
      {!isLast && (
        <Box
          flex={1}
          h="2px"
          bg={step.status === "complete" ? "green.500" : "gray.200"}
          mx={1}
          mt="-20px"
        />
      )}
    </HStack>
  );
};

// Info Field Component
const InfoField = ({ label, value, highlight }) => (
  <Box>
    <Text fontSize="10px" color="gray.500" mb={0.5}>
      {label}
    </Text>
    <Text fontSize="12px" fontWeight={highlight ? "semibold" : "normal"} color={highlight ? "blue.600" : "gray.800"}>
      {value || "-"}
    </Text>
  </Box>
);

// Status Badge Component
const StatusBadge = ({ status }) => {
  const config = STATUS_COLORS[status?.toLowerCase()] || STATUS_COLORS.pending;
  return (
    <Badge bg={config.bg} color={config.color} fontSize="10px" px={2} py={0.5} borderRadius="full">
      {config.label}
    </Badge>
  );
};

export default function JobCardDetailsPopup({ isOpen, onClose, jobCardId }) {
  const navigate = useNavigate();
  const { showSuccess, showError } = useCustomToast();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [data, setData] = useState(null);
  const [coatings, setCoatings] = useState([]);
  const [laminations, setLaminations] = useState([]);
  const [inkAndChemicals, setInkAndChemicals] = useState([]);
  const [creatingMR, setCreatingMR] = useState(false);

  useEffect(() => {
    if (isOpen && jobCardId) {
      fetchDetails();
      fetchMasterData();
    }
  }, [isOpen, jobCardId]);

  const fetchMasterData = async () => {
    try {
      const [c, l, i] = await Promise.all([
        coatingService.list({ status: 1, limit: 1000 }),
        laminationService.list({ status: 1, limit: 1000 }),
        inkAndChemicalService.list({ status: 1, limit: 1000 })
      ]);
      if (c.status) setCoatings(c.data?.data?.data || c.data?.data || []);
      if (l.status) setLaminations(l.data?.data?.data || l.data?.data || []);
      if (i.status) setInkAndChemicals(i.data?.data?.data || i.data?.data || []);
    } catch (err) {
      console.error("Error fetching master data:", err);
    }
  };

  const fetchDetails = async () => {
    setLoading(true);
    setError(null);
    try {
      const response = await jobCardService.getFullDetails(jobCardId);
      if (response.status && response.data) {
        setData(response.data);
      } else {
        setError("Failed to load job card details");
      }
    } catch (err) {
      console.error("Error fetching job card details:", err);
      setError(err.message || "Failed to load job card details");
    } finally {
      setLoading(false);
    }
  };

  const applyPrintValueBoxing = () => {
    const root = document.getElementById("jobCardPrintArea");
    if (!root) return () => {};

    const nodes = root.querySelectorAll("input, select, textarea, [data-print-value]");

    const hasPrintValue = (raw) => {
      if (raw === null || raw === undefined) return false;
      const str = String(raw).trim();
      if (!str) return false;

      const lowered = str.toLowerCase();
      if (lowered === "-" || lowered === "no" || lowered === "notselected" || lowered === "not selected") return false;

      // Mask placeholder-ish values like __/__/____
      if (!/[0-9a-z]/i.test(str)) return false;
      if (!/[0-9]/.test(str) && str.includes("_")) return false;

      return true;
    };

    nodes.forEach((el) => {
      let value = "";
      if (el instanceof HTMLInputElement || el instanceof HTMLSelectElement || el instanceof HTMLTextAreaElement) {
        value = el.value;
      } else {
        value = el.textContent || "";
      }

      el.setAttribute("data-has-value", hasPrintValue(value) ? "true" : "false");
    });

    return () => {
      nodes.forEach((el) => el.removeAttribute("data-has-value"));
    };
  };

  const handlePrint = () => {
    const cleanupBoxing = applyPrintValueBoxing();
    window.print();
    cleanupBoxing();
  };

  const handleNavigate = (path, id) => {
    onClose();
    navigate(`${path}?viewId=${id}`);
  };

  const calculateCoatingPlates = (side) => {
    if (!jobCard) return 0;
    const items = jobCard.artworkDetails || jobCard.artWorkDetails || jobCard.products || [];
    if (!Array.isArray(items)) return 0;

    const uniqueNames = new Set();
    items.forEach((item) => {
      const coatingArray = side === "front"
        ? (item.frontCoating || item.front?.frontCoating || [])
        : (item.backCoating || item.back?.backCoating || []);

      if (Array.isArray(coatingArray)) {
        coatingArray.forEach((c) => {
          if (!c) return;
          let name = "";
          if (typeof c === "object") {
            name = c.materialName || c.name || "";
          } else if (typeof c === "string") {
            const found = (coatings || []).find((x) => x._id === c || x.id === c);
            if (found) {
              name = found.materialName || found.name || "";
            } else {
              name = c;
            }
          }
          if (name.trim()) {
            uniqueNames.add(name.trim().toLowerCase());
          }
        });
      }
    });

    let count = 0;
    uniqueNames.forEach((name) => {
      const normalized = name.replace(/[^a-z0-9]/g, "");
      if (normalized === "dripoff" || normalized === "uvmatte" || normalized === "uvgloss") {
        count++;
      }
    });
    return count;
  };

  const handleCreateMR = async () => {
    if (!jobCardId) return;

    setCreatingMR(true);
    try {
      const response = await materialRequisitionService.createSimpleFromJobCard(jobCardId, {
        urgencyLevel: "normal",
        remarks: "Auto-generated from Job Card after MR rejection",
      });

      if (response?.status || response?.data) {
        const mrData = response.data?.data || response.data;
        showSuccess("Success", `Material Requisition ${mrData?.requisitionNo || ""} created successfully`);
        onClose();
        navigate(`/admin/inventory/material-requisition/edit/${mrData?._id}`);
      } else {
        showError("Error", "Failed to create Material Requisition");
      }
    } catch (err) {
      showError("Error", err.message || "Failed to create Material Requisition");
    } finally {
      setCreatingMR(false);
    }
  };    

  if (!isOpen) return null;

  const { jobCard, materialRequisitions = [], materialIssues = [], financials = {}, progress = {}, summary = {} } = data || {};
  const latestMR = materialRequisitions[0] || null;
  const canCreateReplacementMR = latestMR?.mrStatus === "rejected";
  // Rejections now keep the Job Card linked so the same MR is revised; older rejections unlinked it
  const canStartNewMR = canCreateReplacementMR && jobCard && !jobCard.mrCreated;

  return (
    <>
      <Helmet>
        <style>{`
          @media print {
            /* Hide EVERYTHING by default (keep root/portal containers intact) */
            body *:not(#root):not(#root *):not(.job-card-print-only):not(.job-card-print-only *) {
              visibility: hidden !important;
              display: none !important;
            }

            /* Restore the shell structure for the print view only */
            html, body, #root, #root > div, .chakra-grid, 
            .chakra-grid__item[area="main"], 
            .chakra-grid__item[area="main"] > .chakra-box,
            .chakra-grid__item[area="main"] > .chakra-box > .chakra-box {
              display: block !important;
              visibility: visible !important;
              height: auto !important;
              width: 100% !important;
              margin: 0 !important;
              padding: 0 !important;
              overflow: visible !important;
              background: transparent !important;
              border: none !important;
              box-shadow: none !important;
              position: static !important;
            }

            /* Explicitly SHOW the print-only container and all its children */
            .job-card-print-only,
            .job-card-print-only * {
              visibility: visible !important;
            }

            .job-card-print-only {
              display: block !important;
              position: static !important;
              width: 100% !important;
              height: auto !important;
              margin: 0 !important;
              padding: 0 !important;
              overflow: visible !important;
            }

            .job-card-print-only table { display: table !important; }
            .job-card-print-only thead { display: table-header-group !important; }
            .job-card-print-only tbody { display: table-row-group !important; }
            .job-card-print-only tr { display: table-row !important; }
            .job-card-print-only th,
            .job-card-print-only td { display: table-cell !important; }
            .job-card-print-only img { display: inline-block !important; }

            /* Ensure everything else is hidden */
            [area="sidebar"], 
            [area="topbar"],
            .chakra-modal__content-container,
            .chakra-modal__overlay {
              display: none !important;
              visibility: hidden !important;
            }
          }

          @media screen {
            /* Screen: hide print-only design */
            .job-card-print-only {
              display: none !important;
            }
          }
        `}</style>
      </Helmet>
      <Modal isOpen={isOpen} onClose={onClose} size="6xl" scrollBehavior="inside">
        <ModalOverlay bg="blackAlpha.300" backdropFilter="blur(2px)" />
        <ModalContent maxH="90vh">
          <ModalHeader pb={2} borderBottom="1px solid" borderColor="gray.200">
            <HStack justify="space-between" align="center">
              <HStack spacing={3}>
                <Icon as={FiPackage} color="blue.500" />
                <Text fontSize="lg">Job Card: {jobCard ? getJobCardNumber(jobCard) : "-"}</Text>
                {jobCard && <StatusBadge status={jobCard.jobCardStatus} />}
              </HStack>
              <HStack spacing={2} mr={8}>
                {/* Print Job Card button has been temporarily removed per user request */}
              </HStack>
            </HStack>
          </ModalHeader>
          <ModalCloseButton />

        <ModalBody py={4}>
          {loading ? (
            <Box textAlign="center" py={10}>
              <Spinner size="lg" color="blue.500" />
              <Text mt={3} color="gray.500">Loading job card details...</Text>
            </Box>
          ) : error ? (
            <Alert status="error" borderRadius="md">
              <AlertIcon />
              {error}
            </Alert>
          ) : (
            <Box>
              {/* Progress Timeline */}
              {progress.steps && (
                <Box mb={4} p={3} bg="gray.50" borderRadius="md">
                  <HStack justify="space-between" mb={2}>
                    <Text fontSize="12px" fontWeight="semibold" color="gray.700">
                      Progress Timeline
                    </Text>
                    <HStack spacing={2}>
                      <Text fontSize="11px" color="gray.600">
                        {progress.completedSteps}/{progress.totalSteps} steps
                      </Text>
                      <Badge colorScheme={progress.percentage === 100 ? "green" : "blue"}>
                        {progress.percentage}%
                      </Badge>
                    </HStack>
                  </HStack>
                  <Progress
                    value={progress.percentage}
                    size="sm"
                    colorScheme={progress.percentage === 100 ? "green" : "blue"}
                    borderRadius="full"
                    mb={3}
                  />
                  <HStack spacing={0} justify="space-between" overflowX="auto" pb={2}>
                    {progress.steps.map((step, idx) => (
                      <ProgressStep
                        key={idx}
                        step={step}
                        isLast={idx === progress.steps.length - 1}
                      />
                    ))}
                  </HStack>
                </Box>
              )}

              {/* Tabs */}
              <Tabs variant="enclosed" size="sm" colorScheme="blue">
                <TabList>
                  <Tab fontSize="11px"><Icon as={FiPackage} mr={1} /> Info</Tab>
                  <Tab fontSize="11px"><Icon as={FiFileText} mr={1} /> Materials ({summary.totalMaterialItems || 0})</Tab>
                  <Tab fontSize="11px">
                    MR ({summary.totalMRs || 0})
                  </Tab>
                  <Tab fontSize="11px">
                    <Icon as={FiShoppingCart} mr={1} /> PO ({summary.totalPOs || 0})
                  </Tab>
                  <Tab fontSize="11px">
                    <Icon as={FiTruck} mr={1} /> GRN ({summary.totalGRNs || 0})
                  </Tab>
                  <Tab fontSize="11px">
                    <Icon as={FiCheckCircle} mr={1} /> Issues ({summary.totalIssues || 0})
                  </Tab>
                </TabList>

                <TabPanels>
                  {/* Tab 1: Info */}
                  <TabPanel px={0}>
                    <SimpleGrid columns={{ base: 1, md: 2 }} spacing={4}>
                      {/* Job Card Information */}
                      <Box p={3} bg="white" borderRadius="md" border="1px solid" borderColor="gray.200">
                        <Text fontSize="12px" fontWeight="semibold" mb={3} color="blue.600">
                          Job Card Information
                        </Text>
                        <SimpleGrid columns={2} spacing={3}>
                          <InfoField label="Job Card No" value={getJobCardNumber(jobCard)} highlight />
                          <InfoField label="Date" value={formatDate(jobCard?.date)} />
                          <InfoField label="Category" value={jobCard?.category?.categoryName || jobCard?.category?.name || "-"} />
                          <InfoField label="SOB ID" value={jobCard?.artWorkDetails?.[0]?.sobNo || "-"} />
                          <InfoField label="Job Type" value={(() => {
                            const val = String(jobCard?.artWorkDetails?.[0]?.artWork || jobCard?.artWorkDetails?.[0]?.jobType || "").toLowerCase();
                            return val === "repeat" || val === "repeat job" ? "Repeat Job" : "New Job";
                          })()} />
                          <InfoField label="Status" value={<StatusBadge status={jobCard?.jobCardStatus} />} />
                          <InfoField label="Client" value={jobCard?.artWorkDetails?.[0]?.clientName || jobCard?.jobCardNo?.artWorkDetails?.[0]?.clientName || "-"} />
                          <InfoField label="Product" value={jobCard?.artWorkDetails?.[0]?.productName || "-"} />
                          <InfoField label="Order Qty" value={jobCard?.artWorkDetails?.[0]?.orderQuantity || "-"} />
                        </SimpleGrid>
                      </Box>

                      {/* Paper Details */}
                      <Box p={3} bg="white" borderRadius="md" border="1px solid" borderColor="gray.200">
                        <Text fontSize="12px" fontWeight="semibold" mb={3} color="blue.600">
                          Paper Details
                        </Text>
                        <SimpleGrid columns={2} spacing={3}>
                          <InfoField
                            label="Paper Type"
                            value={resolveJobCardPaperTypes(jobCard)}
                          />
                          <InfoField label="GSM" value={jobCard?.gsm || jobCard?.artWorkDetails?.[0]?.gsm || "-"} />
                          <InfoField label="Quality" value={jobCard?.quality || "-"} />
                          <InfoField label="Mill" value={jobCard?.mill || "-"} />
                          <InfoField 
                            label="Paper Size (Inch)" 
                            value={jobCard?.sheetSize || "-"} 
                          />
                          <InfoField 
                            label="Paper Size (CM)" 
                            value={(() => {
                              if (!jobCard?.sheetSize) return "-";
                              const parts = jobCard.sheetSize.toLowerCase().split("x");
                              const l = Number(parts[0]);
                              const w = Number(parts[1]);
                              if (isNaN(l) || isNaN(w)) return "-";
                              return `${(l * 2.54).toFixed(2)} x ${(w * 2.54).toFixed(2)}`;
                            })()} 
                          />
                          <InfoField label="Paper Cut" value={jobCard?.paperCut || "-"} />
                          <InfoField label="Paper Sheet Qty" value={jobCard?.totalSheet || "-"} />
                          <InfoField label="Job Sheet Qty" value={jobCard?.jobSheetQuantity || "-"} />
                          <InfoField label="Extra Sheet" value={jobCard?.wastage || "-"} />
                          <InfoField label="Total Job Sheet Qty" value={jobCard?.totalJobSheetQty || (Number(jobCard?.jobSheetQuantity || 0) + Number(jobCard?.wastage || 0)) || "-"} />                        </SimpleGrid>
                      </Box>

                      {/* Printing Details */}
                      <Box p={3} bg="white" borderRadius="md" border="1px solid" borderColor="gray.200">
                        <Text fontSize="12px" fontWeight="semibold" mb={3} color="blue.600">
                          Printing Details
                        </Text>
                        <SimpleGrid columns={2} spacing={3}>
                          <InfoField
                            label="Front Colors"
                            value={(() => {
                              const colors = jobCard?.printingFrontSide?.colors || jobCard?.artWorkDetails?.[0]?.printingFrontSide?.colors;
                              if (!colors) return "-";
                              const activeColors = [];
                              if (colors.c) activeColors.push("C");
                              if (colors.m) activeColors.push("M");
                              if (colors.y) activeColors.push("Y");
                              if (colors.k) activeColors.push("K");
                              if (colors.pantone) activeColors.push("Pantone");
                              return activeColors.length > 0 ? activeColors.join(", ") : "-";
                            })()}
                          />
                          <InfoField
                            label="Back Colors"
                            value={(() => {
                              const colors = jobCard?.printingBackSide?.colors || jobCard?.artWorkDetails?.[0]?.printingBackSide?.colors;
                              if (!colors) return "-";
                              const activeColors = [];
                              if (colors.c) activeColors.push("C");
                              if (colors.m) activeColors.push("M");
                              if (colors.y) activeColors.push("Y");
                              if (colors.k) activeColors.push("K");
                              if (colors.pantone) activeColors.push("Pantone");
                              return activeColors.length > 0 ? activeColors.join(", ") : "-";
                            })()}
                          />
                           <InfoField label="Front Plates" value={jobCard?.frontPlates || "-"} />
                          <InfoField label="Back Plates" value={jobCard?.backPlates || "-"} />
                          <InfoField label="Front Coating Plates" value={calculateCoatingPlates("front")} />
                          <InfoField label="Back Coating Plates" value={calculateCoatingPlates("back")} />
                          <InfoField
                            label="Front Coating"
                            value={jobCard?.frontCoating?.[0]?.coatingName || jobCard?.frontCoating?.[0]?.name || (jobCard?.artWorkDetails?.[0]?.frontCoating?.length > 0 ? "Yes" : "-")}
                          />
                          <InfoField
                            label="Back Coating"
                            value={jobCard?.backCoating?.[0]?.coatingName || jobCard?.backCoating?.[0]?.name || (jobCard?.artWorkDetails?.[0]?.backCoating?.length > 0 ? "Yes" : "-")}
                          />
                          <InfoField
                            label="Front Lamination"
                            value={jobCard?.frontLamination || jobCard?.artWorkDetails?.[0]?.frontLamination || "-"}
                          />
                          <InfoField
                            label="Back Lamination"
                            value={jobCard?.backLamination || jobCard?.artWorkDetails?.[0]?.backLamination || "-"}
                          />
                          <InfoField
                            label="Front UV"
                            value={jobCard?.frontUv || jobCard?.artWorkDetails?.[0]?.frontUv || "-"}
                          />
                          <InfoField
                            label="Back UV"
                            value={jobCard?.backUv || jobCard?.artWorkDetails?.[0]?.backUv || "-"}
                          />
                          <InfoField
                            label="Emboss"
                            value={jobCard?.emboss || jobCard?.artWorkDetails?.[0]?.emboss || "-"}
                          />
                          <InfoField
                            label="Die Cut"
                            value={jobCard?.dieCut || jobCard?.artWorkDetails?.[0]?.dieCut || "-"}
                          />
                          <InfoField
                            label="Die Cut + Emboss"
                            value={jobCard?.dieCutEmboss || jobCard?.artWorkDetails?.[0]?.dieCutEmboss || "-"}
                          />
                          <InfoField
                            label="Cutting"
                            value={jobCard?.cutting || jobCard?.artWorkDetails?.[0]?.cutting || "-"}
                          />
                          <InfoField
                            label="Folding"
                            value={jobCard?.folding || jobCard?.artWorkDetails?.[0]?.folding || "-"}
                          />
                          <InfoField
                            label="Binding"
                            value={jobCard?.binding || jobCard?.artWorkDetails?.[0]?.binding || "-"}
                          />
                          <InfoField
                            label="Front Foils"
                            value={(() => {
                              const foils = jobCard?.frontFoils || jobCard?.artWorkDetails?.[0]?.frontFoils;
                              const details = jobCard?.frontFoilsDetails || jobCard?.artWorkDetails?.[0]?.frontFoilsDetails;
                              if (!foils || foils === "no") return "-";
                              const detailText = Array.isArray(details) ? details.join(", ") : details;
                              return detailText ? `${foils} (${detailText})` : foils;
                            })()}
                          />
                          <InfoField
                            label="Back Foils"
                            value={(() => {
                              const foils = jobCard?.backFoils || jobCard?.artWorkDetails?.[0]?.backFoils;
                              const details = jobCard?.backFoilsDetails || jobCard?.artWorkDetails?.[0]?.backFoilsDetails;
                              if (!foils || foils === "no") return "-";
                              const detailText = Array.isArray(details) ? details.join(", ") : details;
                              return detailText ? `${foils} (${detailText})` : foils;
                            })()}
                          />
                        </SimpleGrid>
                      </Box>

                      {/* Stock Verification */}
                      <Box p={3} bg="white" borderRadius="md" border="1px solid" borderColor="gray.200">
                        <Text fontSize="12px" fontWeight="semibold" mb={3} color="blue.600">
                          Stock Verification
                        </Text>
                        <SimpleGrid columns={2} spacing={3}>
                          <InfoField
                            label="Verification Result"
                            value={(() => {
                              // Check jobCardStatus first as it's more reliable
                              const status = jobCard?.jobCardStatus;
                              const verificationResult = jobCard?.stockVerificationResult;

                              if (status === "stock_available" || verificationResult === "all_available") {
                                return <Badge colorScheme="green">Stock Available</Badge>;
                              } else if (status === "stock_shortfall" || verificationResult === "partial_shortfall") {
                                return <Badge colorScheme="orange">Stock Shortfall</Badge>;
                              } else if (status === "complete") {
                                return <Badge colorScheme="teal">Complete</Badge>;
                              } else {
                                return <Badge colorScheme="gray">Not Verified</Badge>;
                              }
                            })()}
                          />
                          <InfoField
                            label="Verified By"
                            value={jobCard?.stockVerifiedBy?.name || jobCard?.stockVerifiedBy?.userName || (jobCard?.jobCardStatus === "stock_available" ? "Via MR Approval" : "-")}
                          />
                          <InfoField
                            label="Verified At"
                            value={formatDate(jobCard?.stockVerifiedAt) || (jobCard?.jobCardStatus === "stock_available" ? formatDate(jobCard?.updatedAt) : "-")}
                          />
                          <InfoField label="Remarks" value={jobCard?.stockRemarks || "-"} />
                        </SimpleGrid>
                      </Box>

                      {/* Financial Summary */}
                      <Box p={3} bg="blue.50" borderRadius="md" border="1px solid" borderColor="blue.200" gridColumn={{ md: "span 2" }}>
                        <Text fontSize="12px" fontWeight="semibold" mb={3} color="blue.700">
                          Financial Summary
                        </Text>
                        <SimpleGrid columns={{ base: 2, md: 4 }} spacing={4}>
                          <Box textAlign="center" p={2} bg="white" borderRadius="md">
                            <Text fontSize="10px" color="gray.500">Total PO Amount</Text>
                            <Text fontSize="14px" fontWeight="bold" color="blue.600">
                              {formatCurrency(financials.totalPOGrandTotal)}
                            </Text>
                          </Box>
                          <Box textAlign="center" p={2} bg="white" borderRadius="md">
                            <Text fontSize="10px" color="gray.500">Total Tax</Text>
                            <Text fontSize="14px" fontWeight="bold" color="orange.600">
                              {formatCurrency(financials.totalPOTax)}
                            </Text>
                          </Box>
                          <Box textAlign="center" p={2} bg="white" borderRadius="md">
                            <Text fontSize="10px" color="gray.500">GRN Value</Text>
                            <Text fontSize="14px" fontWeight="bold" color="green.600">
                              {formatCurrency(financials.totalGRNValue)}
                            </Text>
                          </Box>
                          <Box textAlign="center" p={2} bg="white" borderRadius="md">
                            <Text fontSize="10px" color="gray.500">Issued Value</Text>
                            <Text fontSize="14px" fontWeight="bold" color="teal.600">
                              {formatCurrency(financials.totalIssuedValue)}
                            </Text>
                          </Box>
                        </SimpleGrid>
                      </Box>
                    </SimpleGrid>
                  </TabPanel>

                  {/* Tab 2: Materials */}
                  <TabPanel px={0}>
                    <Box p={3} bg="white" borderRadius="md" border="1px solid" borderColor="gray.200">
                      {(() => {
                        // Get materials from MR if shortfallItems is empty
                        const shortfallItems = jobCard?.shortfallItems || [];
                        const mrItems = materialRequisitions.flatMap(mr => mr.items || []);
                        const hasShortfall = shortfallItems.length > 0;
                        const displayItems = hasShortfall ? shortfallItems : mrItems;
                        const itemsWithPending = hasShortfall
                          ? shortfallItems.filter(i => i.shortfall > 0).length
                          : mrItems.filter(i => (i.quantity - (i.issuedQty || 0)) > 0).length;
                        const itemsOK = hasShortfall
                          ? shortfallItems.filter(i => i.shortfall === 0).length
                          : mrItems.filter(i => (i.quantity - (i.issuedQty || 0)) === 0).length;

                        return (
                          <>
                            <HStack justify="space-between" mb={3}>
                              <Text fontSize="12px" fontWeight="semibold" color="blue.600">
                                Material Requirements {!hasShortfall && mrItems.length > 0 && "(from MR)"}
                              </Text>
                              <HStack>
                                <Badge colorScheme="green" fontSize="10px">
                                  {itemsOK} OK
                                </Badge>
                                <Badge colorScheme="orange" fontSize="10px">
                                  {itemsWithPending} Pending
                                </Badge>
                              </HStack>
                            </HStack>
                            <TableContainer>
                              <Table size="sm" variant="simple">
                                <Thead bg="gray.50">
                                  <Tr>
                                    <Th fontSize="10px">Type</Th>
                                    <Th fontSize="10px">Item</Th>
                                    <Th fontSize="10px" isNumeric>Required</Th>
                                    <Th fontSize="10px" isNumeric>Issued</Th>
                                    <Th fontSize="10px" isNumeric>Pending</Th>
                                    <Th fontSize="10px">Status</Th>
                                  </Tr>
                                </Thead>
                                <Tbody>
                                  {displayItems.length === 0 ? (
                                    <Tr>
                                      <Td colSpan={6} textAlign="center" py={4}>
                                        <Text color="gray.500" fontSize="11px">No material requirements found</Text>
                                      </Td>
                                    </Tr>
                                  ) : (
                                    displayItems.map((item, idx) => {
                                      // For shortfall items
                                      if (hasShortfall) {
                                        return (
                                          <Tr key={idx}>
                                            <Td>
                                              <Badge colorScheme={item.itemType === "paper" ? "blue" : "purple"} fontSize="9px">
                                                {item.itemType}
                                              </Badge>
                                            </Td>
                                            <Td fontSize="11px">{item.itemName || "-"}</Td>
                                            <Td isNumeric fontSize="11px">{item.required || 0} {item.unit}</Td>
                                            <Td isNumeric fontSize="11px">{item.available || 0} {item.unit}</Td>
                                            <Td isNumeric fontSize="11px" color={item.shortfall > 0 ? "red.600" : "green.600"}>
                                              {item.shortfall > 0 ? item.shortfall : "0"} {item.unit}
                                            </Td>
                                            <Td>
                                              {item.shortfall > 0 ? (
                                                <Badge colorScheme="red" fontSize="9px">Shortfall</Badge>
                                              ) : (
                                                <Badge colorScheme="green" fontSize="9px">OK</Badge>
                                              )}
                                            </Td>
                                          </Tr>
                                        );
                                      }
                                      // For MR items
                                      const pending = (item.quantity || 0) - (item.issuedQty || 0);
                                      return (
                                        <Tr key={idx}>
                                          <Td>
                                            <Badge colorScheme={item.itemType === "paper" ? "blue" : "purple"} fontSize="9px">
                                              {item.itemType}
                                            </Badge>
                                          </Td>
                                          <Td fontSize="11px">{item.item?.paperName || item.item?.inkName || item.item?.materialName || item.itemName || "-"}</Td>
                                          <Td isNumeric fontSize="11px">{item.quantity || 0} {item.unit}</Td>
                                          <Td isNumeric fontSize="11px">{item.issuedQty || 0} {item.unit}</Td>
                                          <Td isNumeric fontSize="11px" color={pending > 0 ? "orange.600" : "green.600"}>
                                            {pending} {item.unit}
                                          </Td>
                                          <Td>
                                            {pending > 0 ? (
                                              <Badge colorScheme="orange" fontSize="9px">Pending</Badge>
                                            ) : (
                                              <Badge colorScheme="green" fontSize="9px">Issued</Badge>
                                            )}
                                          </Td>
                                        </Tr>
                                      );
                                    })
                                  )}
                                </Tbody>
                              </Table>
                            </TableContainer>
                          </>
                        );
                      })()}
                    </Box>
                  </TabPanel>

                  {/* Tab 3: MR */}
                  <TabPanel px={0}>
                    {canCreateReplacementMR && (
                      <Alert status="error" borderRadius="md" mb={3} alignItems="start">
                        <AlertIcon mt={0.5} />
                        <Box flex="1">
                          <Text fontSize="12px" fontWeight="semibold">
                            Latest MR was rejected
                          </Text>
                          <Text fontSize="11px" mt={1}>
                            {latestMR.rejectionReason || "No rejection reason provided."}
                          </Text>
                          <Text fontSize="10px" color="gray.600" mt={1}>
                            {latestMR.rejectedAt ? formatDate(latestMR.rejectedAt) : "-"}
                            {latestMR.rejectedBy?.name ? ` by ${latestMR.rejectedBy.name}` : ""}
                          </Text>
                        </Box>
                        <VStack spacing={1} align="stretch">
                          <Button
                            size="xs"
                            colorScheme="red"
                            onClick={() => {
                              onClose();
                              navigate(`/admin/inventory/material-requisition/edit/${latestMR._id}`);
                            }}
                          >
                            Revise & Resubmit
                          </Button>
                          {canStartNewMR && (
                            <Button
                              size="xs"
                              colorScheme="red"
                              variant="outline"
                              isLoading={creatingMR}
                              onClick={handleCreateMR}
                            >
                              Create New MR
                            </Button>
                          )}
                        </VStack>
                      </Alert>
                    )}
                    {materialRequisitions.length === 0 ? (
                      <Alert status="info" borderRadius="md">
                        <AlertIcon />
                        <Text fontSize="12px">No Material Requisitions created yet</Text>
                      </Alert>
                    ) : (
                      <Accordion allowMultiple defaultIndex={[0]}>
                        {materialRequisitions.map((mr, idx) => (
                          <AccordionItem key={mr._id} border="1px solid" borderColor="gray.200" borderRadius="md" mb={2}>
                            <AccordionButton _hover={{ bg: "gray.50" }}>
                              <HStack flex={1} justify="space-between">
                                <HStack>
                                  <Text fontSize="12px" fontWeight="semibold">
                                    {mr.requisitionNo || mr.mrNumber}
                                  </Text>
                                  <StatusBadge status={mr.mrStatus} />
                                </HStack>
                                <HStack spacing={3}>
                                  <Text fontSize="10px" color="gray.500">
                                    {formatDate(mr.createdAt)}
                                  </Text>
                                  <Link
                                    color="blue.500"
                                    fontSize="10px"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      handleNavigate("/admin/inventory/material-requisition", mr._id);
                                    }}
                                  >
                                    <HStack spacing={1}>
                                      <Text>View</Text>
                                      <Icon as={FiExternalLink} boxSize={3} />
                                    </HStack>
                                  </Link>
                                </HStack>
                              </HStack>
                              <AccordionIcon />
                            </AccordionButton>
                            <AccordionPanel pb={4}>
                              <SimpleGrid columns={3} spacing={3} mb={3}>
                                <InfoField label="Created By" value={mr.createdBy?.name || mr.createdBy?.userName} />
                                <InfoField label="Urgency" value={mr.urgencyLevel} />
                                <InfoField label="Items" value={`${mr.items?.length || 0} items`} />
                              </SimpleGrid>
                              {mr.mrStatus === "rejected" && (
                                <Alert status="error" borderRadius="md" mb={3} alignItems="start">
                                  <AlertIcon mt={0.5} />
                                  <Box>
                                    <Text fontSize="11px" fontWeight="semibold">Rejection Reason</Text>
                                    <Text fontSize="11px" mt={1}>
                                      {mr.rejectionReason || "No rejection reason provided."}
                                    </Text>
                                    <Text fontSize="10px" color="gray.600" mt={1}>
                                      {mr.rejectedAt ? formatDate(mr.rejectedAt) : "-"}
                                      {mr.rejectedBy?.name ? ` by ${mr.rejectedBy.name}` : ""}
                                    </Text>
                                  </Box>
                                </Alert>
                              )}
                              <TableContainer>
                                <Table size="sm" variant="simple">
                                  <Thead bg="gray.50">
                                    <Tr>
                                      <Th fontSize="9px">Item</Th>
                                      <Th fontSize="9px" isNumeric>Qty</Th>
                                      <Th fontSize="9px" isNumeric>Issued</Th>
                                      <Th fontSize="9px" isNumeric>Pending</Th>
                                    </Tr>
                                  </Thead>
                                  <Tbody>
                                    {(mr.items || []).map((item, iIdx) => (
                                      <Tr key={iIdx}>
                                        <Td fontSize="10px">{item.item?.paperName || item.item?.inkName || item.itemName || "-"}</Td>
                                        <Td isNumeric fontSize="10px">{item.quantity || 0}</Td>
                                        <Td isNumeric fontSize="10px">{item.issuedQty || 0}</Td>
                                        <Td isNumeric fontSize="10px" color={(item.quantity - (item.issuedQty || 0)) > 0 ? "orange.600" : "green.600"}>
                                          {item.quantity - (item.issuedQty || 0)}
                                        </Td>
                                      </Tr>
                                    ))}
                                  </Tbody>
                                </Table>
                              </TableContainer>

                              {/* POs under this MR */}
                              {(mr.purchaseOrders || []).length > 0 && (
                                <Box mt={3} p={2} bg="blue.50" borderRadius="md">
                                  <Text fontSize="10px" fontWeight="semibold" mb={2} color="blue.700">
                                    Purchase Orders ({mr.purchaseOrders.length})
                                  </Text>
                                  {mr.purchaseOrders.map((po, poIdx) => (
                                    <HStack key={poIdx} justify="space-between" p={2} bg="white" borderRadius="md" mb={1}>
                                      <HStack>
                                        <Text fontSize="11px" fontWeight="medium">{po.poNumber}</Text>
                                        <StatusBadge status={po.poStatus} />
                                      </HStack>
                                      <HStack>
                                        <Text fontSize="10px" color="gray.600">{po.supplier?.supplierName}</Text>
                                        <Text fontSize="10px" fontWeight="semibold" color="blue.600">
                                          {formatCurrency(po.grandTotal || po.totalAmount)}
                                        </Text>
                                        <Link
                                          color="blue.500"
                                          fontSize="10px"
                                          onClick={() => handleNavigate("/admin/inventory/purchase-order", po._id)}
                                        >
                                          <Icon as={FiExternalLink} boxSize={3} />
                                        </Link>
                                      </HStack>
                                    </HStack>
                                  ))}
                                </Box>
                              )}
                            </AccordionPanel>
                          </AccordionItem>
                        ))}
                      </Accordion>
                    )}
                  </TabPanel>

                  {/* Tab 4: PO */}
                  <TabPanel px={0}>
                    {(() => {
                      const allPOs = materialRequisitions.flatMap(mr => mr.purchaseOrders || []);
                      if (allPOs.length === 0) {
                        return (
                          <Alert status="info" borderRadius="md">
                            <AlertIcon />
                            <Text fontSize="12px">No Purchase Orders created yet</Text>
                          </Alert>
                        );
                      }
                      return (
                        <TableContainer>
                          <Table size="sm" variant="simple">
                            <Thead bg="gray.50">
                              <Tr>
                                <Th fontSize="10px">PO Number</Th>
                                <Th fontSize="10px">Supplier</Th>
                                <Th fontSize="10px">Items</Th>
                                <Th fontSize="10px" isNumeric>Amount</Th>
                                <Th fontSize="10px">Status</Th>
                                <Th fontSize="10px">Action</Th>
                              </Tr>
                            </Thead>
                            <Tbody>
                              {allPOs.map((po, idx) => (
                                <Tr key={idx}>
                                  <Td fontSize="11px" fontWeight="medium">{po.poNumber}</Td>
                                  <Td fontSize="11px">{po.supplier?.supplierName || "-"}</Td>
                                  <Td fontSize="11px">{po.items?.length || 0}</Td>
                                  <Td isNumeric fontSize="11px" fontWeight="semibold" color="blue.600">
                                    {formatCurrency(po.grandTotal || po.totalAmount)}
                                  </Td>
                                  <Td><StatusBadge status={po.poStatus} /></Td>
                                  <Td>
                                    <Link
                                      color="blue.500"
                                      fontSize="10px"
                                      onClick={() => handleNavigate("/admin/inventory/purchase-order", po._id)}
                                    >
                                      <HStack spacing={1}>
                                        <Text>View</Text>
                                        <Icon as={FiExternalLink} boxSize={3} />
                                      </HStack>
                                    </Link>
                                  </Td>
                                </Tr>
                              ))}
                            </Tbody>
                          </Table>
                        </TableContainer>
                      );
                    })()}
                  </TabPanel>

                  {/* Tab 5: GRN */}
                  <TabPanel px={0}>
                    {(() => {
                      const allGRNs = materialRequisitions.flatMap(mr =>
                        (mr.purchaseOrders || []).flatMap(po => po.grns || [])
                      );
                      if (allGRNs.length === 0) {
                        return (
                          <Alert status="info" borderRadius="md">
                            <AlertIcon />
                            <Text fontSize="12px">No Goods Receipt Notes created yet</Text>
                          </Alert>
                        );
                      }
                      return (
                        <TableContainer>
                          <Table size="sm" variant="simple">
                            <Thead bg="gray.50">
                              <Tr>
                                <Th fontSize="10px">GRN Number</Th>
                                <Th fontSize="10px">Supplier</Th>
                                <Th fontSize="10px">Date</Th>
                                <Th fontSize="10px">Items</Th>
                                <Th fontSize="10px">Status</Th>
                                <Th fontSize="10px">Action</Th>
                              </Tr>
                            </Thead>
                            <Tbody>
                              {allGRNs.map((grn, idx) => (
                                <Tr key={idx}>
                                  <Td fontSize="11px" fontWeight="medium">{grn.grnNumber}</Td>
                                  <Td fontSize="11px">{grn.supplier?.supplierName || "-"}</Td>
                                  <Td fontSize="11px">{formatDate(grn.receiptDate || grn.createdAt)}</Td>
                                  <Td fontSize="11px">{grn.items?.length || 0}</Td>
                                  <Td><StatusBadge status={grn.grnStatus} /></Td>
                                  <Td>
                                    <Link
                                      color="blue.500"
                                      fontSize="10px"
                                      onClick={() => handleNavigate("/admin/inventory/grn", grn._id)}
                                    >
                                      <HStack spacing={1}>
                                        <Text>View</Text>
                                        <Icon as={FiExternalLink} boxSize={3} />
                                      </HStack>
                                    </Link>
                                  </Td>
                                </Tr>
                              ))}
                            </Tbody>
                          </Table>
                        </TableContainer>
                      );
                    })()}
                  </TabPanel>

                  {/* Tab 6: Material Issues */}
                  <TabPanel px={0}>
                    {materialIssues.length === 0 ? (
                      <Alert status="info" borderRadius="md">
                        <AlertIcon />
                        <Text fontSize="12px">No Material Issues created yet</Text>
                      </Alert>
                    ) : (
                      <TableContainer>
                        <Table size="sm" variant="simple">
                          <Thead bg="gray.50">
                            <Tr>
                              <Th fontSize="10px">Issue Number</Th>
                              <Th fontSize="10px">Date</Th>
                              <Th fontSize="10px">Issued To</Th>
                              <Th fontSize="10px">Items</Th>
                              <Th fontSize="10px">Status</Th>
                              <Th fontSize="10px">Action</Th>
                            </Tr>
                          </Thead>
                          <Tbody>
                            {materialIssues.map((issue, idx) => (
                              <Tr key={idx}>
                                <Td fontSize="11px" fontWeight="medium">{issue.issueNumber}</Td>
                                <Td fontSize="11px">{formatDate(issue.issueDate || issue.createdAt)}</Td>
                                <Td fontSize="11px">{issue.issuedTo?.name || issue.issuedTo?.userName || "-"}</Td>
                                <Td fontSize="11px">{issue.items?.length || 0}</Td>
                                <Td><StatusBadge status={issue.issueStatus} /></Td>
                                <Td>
                                  <Link
                                    color="blue.500"
                                    fontSize="10px"
                                    onClick={() => handleNavigate("/admin/inventory/material-issue", issue._id)}
                                  >
                                    <HStack spacing={1}>
                                      <Text>View</Text>
                                      <Icon as={FiExternalLink} boxSize={3} />
                                    </HStack>
                                  </Link>
                                </Td>
                              </Tr>
                            ))}
                          </Tbody>
                        </Table>
                      </TableContainer>
                    )}
                  </TabPanel>
                </TabPanels>
              </Tabs>
            </Box>
          )}
        </ModalBody>
      </ModalContent>
    </Modal>

    {jobCard && createPortal(
      <JobCardPrintView
        jobCard={jobCard}
        coatings={coatings}
        laminations={laminations}
        inkAndChemicals={inkAndChemicals}
      />,
      document.body
    )}
    </>
  );
}
