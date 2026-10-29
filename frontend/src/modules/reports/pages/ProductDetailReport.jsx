import React, { useState, useEffect, useRef } from "react";
import { useLocation, useNavigate, Navigate } from "react-router-dom";
import { Helmet } from "react-helmet";
import html2canvas from "html2canvas";
import { jsPDF } from "jspdf";
import {
  Box,
  Flex,
  Heading,
  Text,
  Badge,
  HStack,
  VStack,
  Button,
  IconButton,
  Grid,
  SimpleGrid,
  Icon,
  Tooltip,
} from "@chakra-ui/react";
import {
  FiChevronLeft,
  FiArrowLeft,
  FiDownload,
  FiPrinter,
  FiShoppingCart,
  FiUser,
  FiPackage,
  FiTag,
  FiTrendingUp,
  FiClock,
  FiFileText,
  FiCheckCircle,
  FiHash,
  FiTruck,
  FiLayers,
} from "react-icons/fi";
import { BiBrush } from "react-icons/bi";
import { useUser } from "../../../Admin/context/UserContext";
import apiClient from "../../../api/client";

export default function ProductDetailReport() {
  const location = useLocation();
  const navigate = useNavigate();
  const { user, isSuperAdmin } = useUser();
  const loggedInUserName = user?.name || user?.userName || user?.username || "Admin";

  const isAdmin = user?.roles?.some((role) => {
    const name = typeof role === "object" ? role?.roleName : role;
    return name && (name.toLowerCase().trim() === "admin" || name.toLowerCase().trim() === "super admin");
  });
  const isAdminOrSuperAdmin = Boolean(isSuperAdmin || isAdmin);

  const [isExporting, setIsExporting] = useState(false);
  const reportContentRef = useRef(null);

  // Selected product passed from table click, or fallback mock
  const product = location.state?.product || {
    id: "sample-1",
    productName: "Bhoomi Pharma Box — 250ml",
    productCode: "PRD-2025-00142",
    orderId: "ORD-8821",
    sobNo: "SOB-4521",
    orderMode: "Email",
    designer: "Ankit Desai",
    signature: "Rajesh Sharma",
    jobSheetNo: "JS-4521",
    jobCardNo: "JC-4521",
    paperType: "Art Card",
    paperSpec: "300 GSM Art Card",
    client: "Bhoomi",
    category: "Box",
    qty: 50000,
    currentStage: "Job Card",
    stageProgress: { step: 5, total: 5 },
    daysElapsed: "14 days",
    dueDate: "Jun 10, 2025",
    orderPlacedDate: "2025-05-18T10:00:00.000Z",
    status: "On Track",
  };

  const [loadedProducts, setLoadedProducts] = useState(
    Array.isArray(product.products) && product.products.length > 0 ? product.products : []
  );

  const storageKey = `pdr_product_idx_${product.id || product.orderId || product.jobSheetNo || "current"}`;
  const [selectedProductIndex, setSelectedProductIndex] = useState(() => {
    try {
      const saved = sessionStorage.getItem(storageKey);
      if (saved !== null) {
        const parsed = parseInt(saved, 10);
        if (!isNaN(parsed) && parsed >= 0) return parsed;
      }
    } catch (e) {}
    return location.state?.selectedProductIndex || 0;
  });

  const handleSelectProduct = (idx) => {
    setSelectedProductIndex(idx);
    try {
      sessionStorage.setItem(storageKey, String(idx));
    } catch (e) {}
  };

  const allProductsList = (Array.isArray(loadedProducts) && loadedProducts.length > 0)
    ? loadedProducts
    : (Array.isArray(product.products) && product.products.length > 0)
      ? product.products
      : [];

  const activeProduct = (allProductsList.length > 0 && allProductsList[selectedProductIndex])
    ? allProductsList[selectedProductIndex]
    : product;

  const currentStep = product.stageProgress?.step || 1;
  const isSobDone = activeProduct?.isSobCompleted !== undefined
    ? activeProduct.isSobCompleted === true
    : product.isSobCompleted === true;
  const isArtworkDone = activeProduct?.isArtworkCompleted !== undefined
    ? activeProduct.isArtworkCompleted === true
    : product.isArtworkCompleted === true;
  const isJobSheetGenerated = Boolean(
    product.isJobSheetGenerated !== false &&
    product.jobSheetStatus !== "pending_creation" &&
    product.jobSheetStatusDisplay !== "Pending Creation" &&
    product.jobSheetStatusDisplay !== "Not Generated" &&
    ((product.jobSheetId && product.jobSheetId !== "-") ||
     (product.jobSheetNo && product.jobSheetNo !== "-"))
  );
  const isJobCardGenerated = Boolean(
    (activeProduct?.isJobCardGenerated !== undefined ? activeProduct.isJobCardGenerated : product.isJobCardGenerated) !== false &&
    (activeProduct?.jobCardStatus || product.jobCardStatus) !== "pending_generation" &&
    (activeProduct?.jobCardStatusDisplay || product.jobCardStatusDisplay) !== "Pending Generation" &&
    (activeProduct?.jobCardStatusDisplay || product.jobCardStatusDisplay) !== "Not Generated" &&
    ((activeProduct?.jobCardId && activeProduct.jobCardId !== "-") ||
     (product.jobCardId && product.jobCardId !== "-") ||
     (activeProduct?.jobCardNo && activeProduct.jobCardNo !== "-") ||
     (product.jobCardNo && product.jobCardNo !== "-"))
  );
  const isJobCardDone = Boolean(
    activeProduct?.jobCardStatus
      ? (activeProduct.jobCardStatus === "complete" || activeProduct.jobCardStatus === "completed" || activeProduct.jobCardStatusDisplay === "Completed")
      : (product.jobCardStatus === "complete" || product.jobCardStatus === "completed" || product.jobCardStatusDisplay === "Completed")
  );
  const stageDates = {
    ...(product.stageDates || {}),
    ...(activeProduct?.stageDates || {}),
  };

  const [stageIds, setStageIds] = useState(activeProduct?.stageIds || product.stageIds || {});
  const [artworkStatus, setArtworkStatus] = useState(activeProduct?.artworkStatus || product.artworkStatus || "");

  // Sync / auto-fetch stage IDs if not present or incomplete in location.state.product
  useEffect(() => {
    const hasStage1 = Boolean(product.stageIds?.[1]);
    const hasStage2 = Boolean(product.stageIds?.[2]);
    const hasStage3 = Boolean(product.stageIds?.[3]);
    const hasStage4 = Boolean(product.stageIds?.[4]);
    const hasStage5 = Boolean(product.stageIds?.[5]);
    const hasStage6 = Boolean(product.stageIds?.[6]);

    const isSufficient = (
      (currentStep < 1 || hasStage1) &&
      (currentStep < 2 || hasStage2) &&
      (currentStep < 3 || hasStage3) &&
      (currentStep < 4 || hasStage4) &&
      (currentStep < 5 || hasStage5) &&
      (currentStep < 6 || hasStage6)
    );

    if (isSufficient && Object.values(product.stageIds || {}).filter(Boolean).length >= 1) {
      setStageIds(product.stageIds);
      return;
    }

    let isMounted = true;
    const fetchFreshStageIds = async () => {
      try {
        const queryTerm = product.orderId || product.sobNo || product.jobSheetNo || product.productCode || product.productName;
        if (!queryTerm || queryTerm === "-") return;
        const res = await apiClient.get(`/report-product-progress/list?search=${encodeURIComponent(queryTerm)}&limit=10`);
        const list = res?.data?.data || res?.data || [];
        const match = list.find(
          (p) =>
            String(p.id) === String(product.id) ||
            (product.sobNo && product.sobNo !== "-" && p.sobNo === product.sobNo) ||
            (product.orderId && product.orderId !== "-" && (p.orderId === product.orderId || p.orderNo === product.orderId))
        ) || list[0];

        if (isMounted) {
          if (match?.stageIds) setStageIds(match.stageIds);
          if (match?.artworkStatus) setArtworkStatus(match.artworkStatus);
          if (Array.isArray(match?.products) && match.products.length > 0) {
            setLoadedProducts(match.products);
          }
        }
      } catch (err) {
        console.error("Failed to load stage IDs:", err);
      }
    };

    fetchFreshStageIds();
    return () => {
      isMounted = false;
    };
  }, [product, currentStep]);

  const rawArtworkStatus = (
    activeProduct?.artworkStatus ||
    artworkStatus ||
    product.artworkStatus ||
    ""
  ).toLowerCase().trim();
  const artworkStatusLabel = isArtworkDone
    ? "Completed"
    : rawArtworkStatus === "rejected"
      ? "Rejected"
      : rawArtworkStatus === "approval_pending"
        ? "Pending Approval"
        : rawArtworkStatus === "correction_required"
          ? "Correction Required"
          : currentStep >= 3
            ? "Pending"
            : "Pending";

  // Helper date formatting strictly as DD-MM-YYYY
  const formatDDMMYYYY = (dateStr) => {
    if (!dateStr || dateStr === "-") return "-";
    if (/^\d{2}-\d{2}-\d{4}$/.test(dateStr)) return dateStr;
    const d = new Date(dateStr);
    if (isNaN(d.getTime())) return dateStr;
    const day = String(d.getDate()).padStart(2, "0");
    const month = String(d.getMonth() + 1).padStart(2, "0");
    const year = d.getFullYear();
    return `${day}-${month}-${year}`;
  };

  // Helper date formatting (standard DD-MM-YYYY across all details)
  const formatDate = (dateStr) => {
    return formatDDMMYYYY(dateStr);
  };

  // Helper relative / exact date formatting for real activities
  const formatActivityTime = (dateStr) => {
    if (!dateStr || dateStr === "-") return "-";
    const d = new Date(dateStr);
    if (isNaN(d.getTime())) return dateStr;
    const now = Date.now();
    const diffMs = now - d.getTime();
    const diffDays = Math.floor(diffMs / (1000 * 60 * 60 * 24));
    const formatted = formatDate(dateStr);
    if (diffDays <= 0) return `Today (${formatted})`;
    if (diffDays === 1) return `Yesterday (${formatted})`;
    return `${diffDays} days ago (${formatted})`;
  };

  const isDispatchDone = currentStep === 6 && (
    product.status === "Done" ||
    product.status === "Completed" ||
    product.dispatchStatus === "complete" ||
    product.dispatchStatus === "completed" ||
    product.dispatchStatus === "done" ||
    product.stageProgress?.isDone === true ||
    (Boolean(product.challanNo) && product.challanNo !== "-") ||
    (product.currentStage === "Dispatch" && product.dispatchStatus !== "pending_dispatch" && product.dispatchStatusDisplay !== "Pending Dispatch")
  );

  // Compute remaining days
  const calculateRemainingDays = () => {
    if (isDispatchDone) {
      return { text: "Done", isPositive: true };
    }
    if (!product.dueDate || product.dueDate === "-") return { text: "-", isPositive: true };

    let dueDateObj = null;
    if (typeof product.dueDate === "string" && /^\d{2}[-/]\d{2}[-/]\d{4}$/.test(product.dueDate.trim())) {
      const parts = product.dueDate.trim().split(/[-/]/);
      // DD-MM-YYYY: parts[0] = day, parts[1] = month, parts[2] = year
      dueDateObj = new Date(Number(parts[2]), Number(parts[1]) - 1, Number(parts[0]));
    } else {
      dueDateObj = new Date(product.dueDate);
    }

    if (!dueDateObj || isNaN(dueDateObj.getTime())) return { text: "-", isPositive: true };

    const today = new Date();
    const todayMidnight = new Date(today.getFullYear(), today.getMonth(), today.getDate()).getTime();
    const dueMidnight = new Date(dueDateObj.getFullYear(), dueDateObj.getMonth(), dueDateObj.getDate()).getTime();
    const diffDays = Math.round((dueMidnight - todayMidnight) / (1000 * 60 * 60 * 24));

    if (diffDays < 0) {
      return { text: `${Math.abs(diffDays)}d overdue`, isPositive: false };
    }
    if (diffDays === 0) {
      return { text: "Due today", isPositive: true };
    }
    return { text: `${diffDays} days`, isPositive: true };
  };

  const remainingDays = calculateRemainingDays();

  // Stage to ERP module view routes
  const STAGE_VIEW_ROUTES = {
    1: "/order-received/view",
    2: "/sales-order-booking/view",
    3: "/art-work/view",
    4: "/job-sheet-preparation/view",
    5: "/job-card-generate/view",
  };

  const STAGE_MODULE_ROUTES = {
    1: "/order-received",
    2: "/sales-order-booking",
    3: "/art-work",
    4: "/job-sheet-preparation",
    5: "/job-card-generate",
    6: "/dispatch",
  };

  const handleStageClick = (stageOrStep) => {
    const step = typeof stageOrStep === "object" ? stageOrStep.step : stageOrStep;
    const stageObj = typeof stageOrStep === "object" ? stageOrStep : ganttStages?.find((s) => s.step === step);

    if (stageObj) {
      const isCompleted = stageObj.status === "Completed";
      const isPendingDispatchStage = stageObj.step === 6 && (stageObj.status === "Pending Dispatch" || (!isDispatchDone && currentStep >= 6));
      const isJobCardPendingStage = stageObj.step === 5 && !isJobCardDone && currentStep >= 5;
      const isInProgress = stageObj.status === "In Progress" || stageObj.status === "Pending Approval" || stageObj.status === "Rejected" || stageObj.status === "Correction Required" || stageObj.status === "Not Generated" || isPendingDispatchStage || isJobCardPendingStage;
      const isSobPending = stageObj.step === 2 && !isSobDone && currentStep >= 2;
      const isArtworkPending = stageObj.step === 3 && !isArtworkDone && currentStep >= 3;
      const isUpcoming = !isCompleted && !isInProgress && !isSobPending && !isArtworkPending && !isPendingDispatchStage && !isJobCardPendingStage;

      // Do not redirect if stage is upcoming
      if (isUpcoming) {
        return;
      }
    } else if (step > currentStep) {
      // Fallback: stage has not been reached yet
      return;
    }

    const prefix = location.pathname.startsWith("/admin") ? "/admin" : "";

    // Dispatch stage: when in Pending Dispatch, the completed document is the Job Card
    if (step === 6) {
      const isPendingDispatch =
        !isDispatchDone ||
        product.dispatchStatus === "pending_dispatch" ||
        product.dispatchStatusDisplay === "Pending Dispatch" ||
        stageObj?.status === "Pending Dispatch";

      if (isPendingDispatch) {
        let targetJobCardId =
          activeProduct?.stageIds?.[5] ||
          stageIds?.[5] ||
          product.stageIds?.[5] ||
          activeProduct?.jobCardId ||
          product.jobCardId ||
          null;

        if (!targetJobCardId && product.id) {
          const rawId = String(product.id).split('_')[0];
          if (/^[0-9a-fA-F]{24}$/.test(rawId)) {
            targetJobCardId = rawId;
          }
        }
        if (targetJobCardId && String(targetJobCardId).includes('_')) {
          targetJobCardId = String(targetJobCardId).split('_')[0];
        }

        if (targetJobCardId) {
          navigate(`${prefix}/job-card-generate/view/${targetJobCardId}`);
          return;
        }

        const jcSearchTerm =
          product.jobCardNo && product.jobCardNo !== "-"
            ? product.jobCardNo
            : activeProduct?.sobNo && activeProduct.sobNo !== "-"
              ? activeProduct.sobNo
              : product.sobNo && product.sobNo !== "-"
                ? product.sobNo
                : "";
        navigate(`${prefix}/job-card-generate`, {
          state: {
            search: jcSearchTerm,
            filterText: jcSearchTerm,
          },
        });
        return;
      }

      const searchTerm =
        product.challanNo && product.challanNo !== "-"
          ? product.challanNo
          : activeProduct?.sobNo && activeProduct.sobNo !== "-"
            ? activeProduct.sobNo
            : product.sobNo && product.sobNo !== "-"
              ? product.sobNo
              : product.orderId && product.orderId !== "-"
                ? product.orderId
                : "";
      navigate(`${prefix}/dispatch`, {
        state: {
          search: searchTerm,
          filterText: searchTerm,
        },
      });
      return;
    }
    
    // When Job Card has not been generated yet (Stage 5 Not Generated),
    // the document that exists for this stage is the completed Job Sheet.
    let targetDocId = null;
    let viewRoute = null;

    if (step === 5 && !isJobCardGenerated) {
      targetDocId =
        activeProduct?.stageIds?.[4] ||
        product.jobSheetId ||
        stageIds?.[4] ||
        product.stageIds?.[4] ||
        product.id ||
        null;
      viewRoute = "/job-sheet-preparation/view";
    } else if (step === 4 && !isJobSheetGenerated) {
      targetDocId =
        activeProduct?.stageIds?.[3] ||
        product.artworkId ||
        stageIds?.[3] ||
        product.stageIds?.[3] ||
        null;
      viewRoute = "/art-work/view";
    } else {
      targetDocId =
        activeProduct?.stageIds?.[step] ||
        stageIds?.[step] ||
        product.stageIds?.[step] ||
        (step === currentStep ? product.id : null) ||
        null;
      viewRoute = STAGE_VIEW_ROUTES[step];
    }

    if (targetDocId && viewRoute) {
      navigate(`${prefix}${viewRoute}/${targetDocId}`);
      return;
    }

    const route = (step === 5 && !isJobCardGenerated) ? "/job-sheet-preparation" : STAGE_MODULE_ROUTES[step];
    if (route) {
      const searchTerm =
        product.orderId && product.orderId !== "-"
          ? product.orderId
          : product.sobNo && product.sobNo !== "-"
            ? product.sobNo
            : "";
      navigate(`${prefix}${route}`, {
        state: {
          search: searchTerm,
          filterText: searchTerm,
        },
      });
    }
  };

  // Print Handler - Prints via an isolated frame to print only the report without background shell pages
  const handlePrint = () => {
    if (!reportContentRef.current) {
      window.print();
      return;
    }

    try {
      // Create an invisible iframe for isolated printing
      const iframe = document.createElement("iframe");
      iframe.style.position = "fixed";
      iframe.style.right = "0";
      iframe.style.bottom = "0";
      iframe.style.width = "0";
      iframe.style.height = "0";
      iframe.style.border = "none";
      iframe.style.visibility = "hidden";

      document.body.appendChild(iframe);

      const iframeDoc = iframe.contentWindow.document;

      // Collect all stylesheet links and style tags from current document
      const headNodes = Array.from(document.querySelectorAll("link[rel='stylesheet'], style"))
        .map((node) => node.outerHTML)
        .join("\n");

      // Clone report content and remove any .no-print elements
      const clone = reportContentRef.current.cloneNode(true);
      clone.querySelectorAll(".no-print").forEach((el) => el.remove());

      const htmlContent = `
        <!DOCTYPE html>
        <html>
          <head>
            <title>${product.productName || "Product"} — Detail Report</title>
            ${headNodes}
            <style>
              @page {
                size: A4 portrait;
                margin: 8mm;
              }
              html, body {
                margin: 0 !important;
                padding: 0 !important;
                background: #ffffff !important;
                height: auto !important;
                min-height: 0 !important;
                overflow: visible !important;
                -webkit-print-color-adjust: exact !important;
                print-color-adjust: exact !important;
              }
              .print-content {
                position: static !important;
                width: 100% !important;
                margin: 0 !important;
                padding: 0 !important;
                background: #ffffff !important;
                height: auto !important;
                min-height: 0 !important;
              }
              .gantt-row-item * {
                line-height: normal !important;
                letter-spacing: normal !important;
              }
              .no-print {
                display: none !important;
              }
            </style>
          </head>
          <body>
            <div class="print-content">
              ${clone.innerHTML}
            </div>
          </body>
        </html>
      `;

      iframeDoc.open();
      iframeDoc.write(htmlContent);
      iframeDoc.close();

      const triggerPrint = () => {
        setTimeout(() => {
          iframe.contentWindow.focus();
          iframe.contentWindow.print();
          setTimeout(() => {
            if (document.body.contains(iframe)) {
              document.body.removeChild(iframe);
            }
          }, 1000);
        }, 250);
      };

      if (iframeDoc.fonts && iframeDoc.fonts.ready) {
        iframeDoc.fonts.ready.then(triggerPrint).catch(triggerPrint);
      } else {
        triggerPrint();
      }
    } catch (err) {
      console.error("Iframe print failed, falling back to window.print():", err);
      window.print();
    }
  };

  // Workable PDF export using html2canvas and jsPDF
  const handleExportPDF = async () => {
    if (!reportContentRef.current) return;
    setIsExporting(true);
    try {
      const canvas = await html2canvas(reportContentRef.current, {
        scale: 2,
        useCORS: true,
        logging: false,
        backgroundColor: "#FFFFFF",
        windowWidth: 1280,
        onclone: (clonedDoc) => {
          const style = clonedDoc.createElement("style");
          style.innerHTML = `
            .gantt-row-item * {
              line-height: normal !important;
              letter-spacing: normal !important;
            }
          `;
          clonedDoc.head.appendChild(style);
        },
        ignoreElements: (el) => el?.classList?.contains("no-print"),
      });

      const imgData = canvas.toDataURL("image/png");
      const pdf = new jsPDF({
        orientation: "portrait",
        unit: "mm",
        format: "a4",
      });

      const imgWidth = 210;
      const pageHeight = 297;
      const imgHeight = (canvas.height * imgWidth) / canvas.width;
      let heightLeft = imgHeight;
      let position = 0;

      pdf.addImage(imgData, "PNG", 0, position, imgWidth, imgHeight);
      heightLeft -= pageHeight;

      while (heightLeft > 0) {
        position -= pageHeight;
        pdf.addPage();
        pdf.addImage(imgData, "PNG", 0, position, imgWidth, imgHeight);
        heightLeft -= pageHeight;
      }

      const safeName = (product.productName || product.orderId || "Product")
        .replace(/[^a-zA-Z0-9_-]/g, "_")
        .slice(0, 40);
      pdf.save(`${safeName}_Report.pdf`);
    } catch (error) {
      console.error("PDF generation failed, falling back to print:", error);
      window.print();
    } finally {
      setIsExporting(false);
    }
  };

  // Helper to compute difference in days: 0-24h = 1d, 24-48h = 2d, 48-72h = 3d
  const calcDays = (fromStr, toStr) => {
    if (!fromStr) return 0;
    const fromDate = new Date(fromStr);
    if (isNaN(fromDate.getTime())) return 0;
    const toDate = toStr ? new Date(toStr) : new Date();
    if (isNaN(toDate.getTime())) return 0;

    const diffMs = Math.max(0, toDate.getTime() - fromDate.getTime());
    return Math.max(1, Math.ceil(diffMs / (1000 * 60 * 60 * 24)));
  };

  // Duration format: 0-24h = 1d, 24-48h = 2d, 48-72h = 3d
  const formatDuration24h = (fromStr, toStr, isLive = false) => {
    if (!fromStr) return "-";
    const fromDate = new Date(fromStr);
    if (isNaN(fromDate.getTime())) return "-";
    const toDate = toStr ? new Date(toStr) : new Date();
    if (isNaN(toDate.getTime())) return "-";

    const diffMs = Math.max(0, toDate.getTime() - fromDate.getTime());
    const days = Math.max(1, Math.ceil(diffMs / (1000 * 60 * 60 * 24)));
    const text = `${days}d`;

    if (isLive) {
      return `${text} so far`;
    }
    return text;
  };

  // 1. Order Received: strictly starts on the actual order placed date
  const s1Start = product.orderPlacedDate || stageDates.orderReceived || product.createdAt;
  const rawS1End = currentStep > 1 ? (stageDates.orderReceivedEnd || stageDates.sob || stageDates.artwork) : null;
  // Chronological rule: Order Received completion can never be earlier than order placed date
  const s1End = (s1Start && rawS1End && new Date(rawS1End).getTime() < new Date(s1Start).getTime())
    ? s1Start
    : rawS1End;
  const s1Days = currentStep > 1
    ? calcDays(s1Start, s1End)
    : currentStep === 1
      ? calcDays(s1Start, null)
      : 0;
  const s1Duration = currentStep > 1
    ? formatDuration24h(s1Start, s1End)
    : currentStep === 1
      ? formatDuration24h(s1Start, null, true)
      : "-";

  // 2. Sales Booking: can never start earlier than when order was received
  const rawS2Start = currentStep >= 2 ? (stageDates.sob || (currentStep === 2 ? (product.createdAt || product.stageDate) : null)) : null;
  const minS2Start = s1End || s1Start;
  const s2Start = (rawS2Start && minS2Start && new Date(rawS2Start).getTime() < new Date(minS2Start).getTime())
    ? minS2Start
    : rawS2Start;
  const rawS2End = isSobDone
    ? (stageDates.sobCompleted || stageDates.artwork || stageDates.jobSheet || stageDates.jobCard || s2Start)
    : currentStep > 2
      ? (stageDates.artwork || stageDates.jobSheet || stageDates.jobCard || s2Start)
      : null;
  const s2End = (s2Start && rawS2End && new Date(rawS2End).getTime() < new Date(s2Start).getTime())
    ? s2Start
    : rawS2End;
  const s2Days = (isSobDone || currentStep > 2)
    ? calcDays(s2Start, s2End)
    : currentStep === 2 && s2Start
      ? calcDays(s2Start, null)
      : 0;
  const s2Duration = (isSobDone || currentStep > 2)
    ? formatDuration24h(s2Start, s2End)
    : currentStep === 2 && s2Start
      ? formatDuration24h(s2Start, null, true)
      : "-";

  // 3. Artwork: can never start earlier than Sales Booking
  const minS3Start = s2End || s2Start || s1End || s1Start;
  const rawS3Start = currentStep >= 3 ? (stageDates.artwork || (currentStep === 3 ? (product.createdAt || product.stageDate) : minS3Start)) : null;
  const s3Start = (rawS3Start && minS3Start && new Date(rawS3Start).getTime() < new Date(minS3Start).getTime())
    ? minS3Start
    : (rawS3Start || minS3Start);
  const rawS3End = isArtworkDone
    ? (stageDates.artworkCompleted || stageDates.jobSheet || stageDates.jobCard || s3Start)
    : currentStep > 3
      ? (stageDates.jobSheet || stageDates.jobCard || s3Start)
      : null;
  const s3End = (s3Start && rawS3End && new Date(rawS3End).getTime() < new Date(s3Start).getTime())
    ? s3Start
    : rawS3End;
  const s3Days = (isArtworkDone || currentStep > 3)
    ? calcDays(s3Start, s3End)
    : currentStep >= 3 && s3Start
      ? calcDays(s3Start, null)
      : 0;
  const s3Duration = (isArtworkDone || currentStep > 3)
    ? formatDuration24h(s3Start, s3End)
    : currentStep >= 3 && s3Start
      ? formatDuration24h(s3Start, null, true)
      : "-";

  // 4. Jobsheet: can never start earlier than Artwork completion
  const minS4Start = s3End || s3Start || s2End || s1End || s1Start;
  const rawS4Start = currentStep >= 4 ? (stageDates.jobSheet || (currentStep === 4 ? (product.createdAt || product.stageDate) : minS4Start)) : null;
  const s4Start = (rawS4Start && minS4Start && new Date(rawS4Start).getTime() < new Date(minS4Start).getTime())
    ? minS4Start
    : (rawS4Start || minS4Start);
  const rawS4End = currentStep > 4
    ? (stageDates.jobSheetCompleted || stageDates.jobCard || (product.isJobCardGenerated === false ? product.stageDate : null) || s4Start)
    : null;
  const s4End = (s4Start && rawS4End && new Date(rawS4End).getTime() < new Date(s4Start).getTime())
    ? s4Start
    : rawS4End;
  const s4Days = currentStep > 4
    ? calcDays(s4Start, s4End)
    : currentStep === 4 && s4Start
      ? calcDays(s4Start, null)
      : 0;
  const s4Duration = currentStep > 4
    ? formatDuration24h(s4Start, s4End)
    : currentStep === 4 && s4Start
      ? formatDuration24h(s4Start, null, true)
      : "-";

  // 5. Jobcard: can never start earlier than Jobsheet completion! Before Jobsheet is completed, it does NOT start!
  const minS5Start = s4End || (currentStep >= 5 ? s4Start : null);
  const rawS5Start = currentStep >= 5
    ? (isJobCardGenerated
        ? (stageDates.jobCard || minS5Start)
        : (s4End || stageDates.jobSheetCompleted || product.stageDate || minS5Start))
    : null;
  const s5Start = (rawS5Start && minS5Start && new Date(rawS5Start).getTime() < new Date(minS5Start).getTime())
    ? minS5Start
    : (rawS5Start || minS5Start);
  const rawS5End = (isJobCardGenerated && isJobCardDone && currentStep > 5) ? (stageDates.dispatch || product.stageDate) : null;
  const s5End = (s5Start && rawS5End && new Date(rawS5End).getTime() < new Date(s5Start).getTime())
    ? s5Start
    : rawS5End;
  const s5Days = (currentStep > 5 && isJobCardDone)
    ? calcDays(s5Start, s5End || stageDates.dispatch || s5Start)
    : currentStep >= 5 && s5Start
      ? calcDays(s5Start, null)
      : 0;
  const s5Duration = (currentStep > 5 && isJobCardDone)
    ? formatDuration24h(s5Start, s5End || stageDates.dispatch || s5Start)
    : currentStep >= 5 && s5Start
      ? formatDuration24h(s5Start, null, true)
      : "-";

  // 6. Dispatch: can never start earlier than Jobcard completion
  const minS6Start = s5End || s5Start || s4End || s3End || s2End || s1End || s1Start;
  const rawS6Start = currentStep >= 6 ? (stageDates.dispatch || (currentStep === 6 ? (product.createdAt || product.stageDate) : minS6Start)) : null;
  const s6Start = (rawS6Start && minS6Start && new Date(rawS6Start).getTime() < new Date(minS6Start).getTime())
    ? minS6Start
    : (rawS6Start || minS6Start);
  const rawS6End = currentStep > 6 ? product.stageDate : null;
  const s6End = (s6Start && rawS6End && new Date(rawS6End).getTime() < new Date(s6Start).getTime())
    ? s6Start
    : rawS6End;
  const s6Days = currentStep >= 6 ? calcDays(s1Start, s6End || s6Start) : 0;
  const s6Duration = currentStep >= 6 ? (isDispatchDone ? "Done" : formatDuration24h(s1Start, s6End || s6Start)) : "-";

  const stagesData = [
    {
      step: 1,
      name: "Order Received",
      shortName: "Order Received",
      targetDays: "1 day",
      daysTaken: currentStep >= 1 ? s1Duration : "-",
      durationDays: s1Days,
      displayDuration: s1Duration,
      status: currentStep > 1 ? "Completed" : currentStep === 1 ? "In Progress" : "Pending",
      startDate: s1Start ? formatDate(s1Start) : "-",
      endDate: currentStep > 1 && s1End ? formatDate(s1End) : "-",
      icon: FiShoppingCart,
      details: [
        { label: "HANDLED BY", value: loggedInUserName },
        { label: "QTY CONFIRMED", value: `${Number((activeProduct?.qty != null ? activeProduct.qty : product.qty) || 0).toLocaleString()} units` },
        {
          label: "ORDER SOURCE",
          value: product.orderMode && product.orderMode !== "-" ? product.orderMode : "-",
        },
      ],
    },
    {
      step: 2,
      name: "Sales Booking",
      shortName: "Sales Booking",
      targetDays: "2 days",
      daysTaken: currentStep < 2 ? "-" : isSobDone ? s2Duration : currentStep === 2 ? s2Duration : "Pending",
      durationDays: s2Days,
      displayDuration: s2Duration,
      status: currentStep < 2 ? "Pending" : isSobDone ? "Completed" : currentStep === 2 ? "In Progress" : "Pending",
      startDate: currentStep >= 2 && s2Start ? formatDate(s2Start) : "-",
      endDate: isSobDone && s2End ? formatDate(s2End) : "-",
      icon: FiFileText,
      details: [
        {
          label: "SOB NUMBER",
          value:
            activeProduct?.sobNo && activeProduct.sobNo !== "-"
              ? activeProduct.sobNo
              : product.sobNo && product.sobNo !== "-"
                ? product.sobNo
                : product.orderId && String(product.orderId).toUpperCase().startsWith("SOB")
                  ? product.orderId
                  : "-",
        },
        { label: "", value: "" },
        { label: "ASSIGNED TO", value: loggedInUserName },
      ],
    },
    {
      step: 3,
      name: "Artwork",
      shortName: "Artwork",
      targetDays: "2–3 days",
      daysTaken: currentStep < 3 ? "-" : isArtworkDone ? s3Duration : artworkStatusLabel,
      durationDays: s3Days,
      displayDuration: s3Duration,
      status: currentStep < 3 ? "Pending" : isArtworkDone ? "Completed" : artworkStatusLabel,
      startDate: currentStep >= 3 && s3Start ? formatDate(s3Start) : "-",
      endDate: isArtworkDone && s3End ? formatDate(s3End) : "-",
      icon: BiBrush,
      details: [
        { label: "DESIGNER", value: product.designer && product.designer !== "-" ? product.designer : "-" },
        { label: "", value: "" },
        {
          label: "APPROVED BY",
          value:
            product.signature && product.signature !== "-"
              ? product.signature
              : isArtworkDone
                ? "Client"
                : "-",
        },
      ],
    },
    {
      step: 4,
      name: "Jobsheet",
      shortName: "Jobsheet Preparation",
      targetDays: "1 day",
      daysTaken: currentStep >= 4 ? s4Duration : "-",
      durationDays: s4Days,
      displayDuration: s4Duration,
      status: currentStep > 4 ? "Completed" : currentStep === 4 ? (!isJobSheetGenerated ? "Not Generated" : "In Progress") : "Pending",
      startDate: currentStep >= 4 && s4Start ? formatDate(s4Start) : "-",
      endDate: currentStep > 4 && s4End ? formatDate(s4End) : "-",
      icon: FiFileText,
      details: [
        {
          label: "JOBSHEET NO.",
          value:
            currentStep < 4
              ? "-"
              : !isJobSheetGenerated
              ? "Not Generated"
              : (product.jobSheetNo && product.jobSheetNo !== "-" ? product.jobSheetNo : "-"),
        },
        {
          label: "PAPER SPEC",
          value:
            product.paperSpec && product.paperSpec !== "-"
              ? product.paperSpec
              : product.paperType && product.paperType !== "-"
                ? product.paperType
                : "-",
        },
        { label: "PREPARED BY", value: loggedInUserName },
      ],
    },
    {
      step: 5,
      name: "Jobcard",
      shortName: "Jobcard Generation",
      targetDays: "1–2 days",
      daysTaken: currentStep < 5 ? "-" : s5Duration,
      durationDays: currentStep >= 5 ? s5Days : 0,
      displayDuration: currentStep >= 5 ? s5Duration : "-",
      status:
        currentStep < 5
          ? "Pending"
          : !isJobCardGenerated
            ? "Not Generated"
            : isJobCardDone
              ? "Completed"
              : "Pending",
      startDate: currentStep >= 5 && s5Start ? formatDate(s5Start) : "-",
      endDate: isJobCardDone && (s5End || stageDates.dispatch || stageDates.jobCard) ? formatDate(s5End || stageDates.dispatch || stageDates.jobCard) : "-",
      icon: FiPrinter,
      details: [
        {
          label: "JOBCARD NO.",
          value:
            currentStep < 5
              ? "-"
              : isJobCardGenerated && product.jobCardNo && product.jobCardNo !== "-"
                ? product.jobCardNo
                : isJobCardGenerated
                  ? product.jobCardNo || "-"
                  : "Not Generated",
        },
        { label: "", value: "" },
        { label: "HANDLED BY", value: currentStep >= 5 ? loggedInUserName : "-" },
      ],
    },
    {
      step: 6,
      name: "Dispatch",
      shortName: "Dispatch",
      targetDays: "1 day",
      daysTaken: currentStep >= 6 ? (isDispatchDone ? s6Duration : (product.dispatchStatus === "pending_dispatch" ? "Pending Dispatch" : s6Duration)) : "-",
      durationDays: s6Days,
      displayDuration: currentStep >= 6 ? (isDispatchDone ? s6Duration : (product.dispatchStatus === "pending_dispatch" ? "Pending Dispatch" : s6Duration)) : "-",
      status:
        currentStep >= 6
          ? (isDispatchDone
              ? "Completed"
              : (product.dispatchStatus === "pending_dispatch" || product.dispatchStatusDisplay === "Pending Dispatch")
                ? "Pending Dispatch"
                : "In Progress")
          : "Pending",
      startDate: currentStep >= 6 && s6Start ? formatDate(s6Start) : "-",
      endDate: isDispatchDone && (s6End || s6Start) ? formatDate(s6End || s6Start) : "-",
      icon: FiTruck,
      details: [
        {
          label: "CHALLAN NO.",
          value: product.challanNo && product.challanNo !== "-" ? product.challanNo : (product.dispatchStatus === "pending_dispatch" ? "Pending Dispatch" : "-"),
        },
        { label: "", value: "" },
        { label: "HANDLED BY", value: loggedInUserName },
      ],
    },
  ];

  const maxStageDuration = Math.max(3, ...stagesData.map((s) => s.durationDays || 0));

  // Cumulative Gantt calculations: time from Start (s1Start) to End of each stage
  const ganttS1Days = currentStep > 1 ? calcDays(s1Start, s1End) : (currentStep === 1 ? calcDays(s1Start, null) : 0);
  const ganttS1Duration = currentStep > 1 ? formatDuration24h(s1Start, s1End) : (currentStep === 1 ? formatDuration24h(s1Start, null, true) : "-");

  const ganttS2Days = (isSobDone || currentStep > 2) ? calcDays(s1Start, s2End) : (currentStep === 2 ? calcDays(s1Start, null) : 0);
  const ganttS2Duration = (isSobDone || currentStep > 2) ? formatDuration24h(s1Start, s2End) : (currentStep === 2 ? formatDuration24h(s1Start, null, true) : "-");

  const ganttS3Days = (isArtworkDone || currentStep > 3) ? calcDays(s1Start, s3End) : (currentStep >= 3 ? calcDays(s1Start, null) : 0);
  const ganttS3Duration = (isArtworkDone || currentStep > 3) ? formatDuration24h(s1Start, s3End) : (currentStep >= 3 ? formatDuration24h(s1Start, null, true) : "-");

  const ganttS4Days = currentStep > 4 ? calcDays(s1Start, s4End) : (currentStep === 4 ? calcDays(s1Start, null) : 0);
  const ganttS4Duration = currentStep > 4 ? formatDuration24h(s1Start, s4End) : (currentStep === 4 ? formatDuration24h(s1Start, null, true) : "-");

  const ganttS5Days = (currentStep > 5 && isJobCardDone)
    ? calcDays(s1Start, s5End || stageDates.dispatch || s5Start)
    : currentStep >= 5
      ? calcDays(s1Start, null)
      : 0;
  const ganttS5Duration = (currentStep > 5 && isJobCardDone)
    ? formatDuration24h(s1Start, s5End || stageDates.dispatch || s5Start)
    : currentStep >= 5
      ? formatDuration24h(s1Start, null, true)
      : "-";

  const ganttS6Days = currentStep >= 6 ? (isDispatchDone ? calcDays(s1Start, s6End || s6Start) : calcDays(s1Start, null)) : 0;
  const ganttS6Duration = currentStep >= 6 ? (isDispatchDone ? formatDuration24h(s1Start, s6End || s6Start) : formatDuration24h(s1Start, null, true)) : "-";

  // Dynamic Gantt Timeline calculations (all stages start from Order Start, bar width = elapsed time to stage end)
  const ganttStages = [
    {
      ...stagesData[0],
      offsetDays: 0,
      durationDays: Math.max(1, ganttS1Days),
      displayDuration: ganttS1Duration,
      meta: product.orderMode && product.orderMode !== "-" ? `Via ${product.orderMode}` : `${Number((activeProduct?.qty != null ? activeProduct.qty : product.qty) || 0).toLocaleString()} units`,
    },
    {
      ...stagesData[1],
      offsetDays: 0,
      durationDays: currentStep >= 2 ? Math.max(1, ganttS2Days) : 1,
      displayDuration: ganttS2Duration,
      meta: (activeProduct?.sobNo && activeProduct.sobNo !== "-") ? `SOB: ${activeProduct.sobNo}` : (product.sobNo && product.sobNo !== "-" ? `SOB: ${product.sobNo}` : (isSobDone ? "SOB Done" : "-")),
    },
    {
      ...stagesData[2],
      offsetDays: 0,
      durationDays: currentStep >= 3 ? Math.max(1, ganttS3Days) : 1,
      displayDuration: ganttS3Duration,
      meta: isArtworkDone
        ? (product.signature && product.signature !== "-" ? `Approved: ${product.signature}` : (product.designer && product.designer !== "-" ? `Designer: ${product.designer}` : "Approved"))
        : rawArtworkStatus === "rejected"
          ? (product.designer && product.designer !== "-" ? `Rejected (Designer: ${product.designer})` : "Rejected")
          : rawArtworkStatus === "approval_pending"
            ? (product.designer && product.designer !== "-" ? `Pending Approval (Designer: ${product.designer})` : "Pending Approval")
            : rawArtworkStatus === "correction_required"
              ? (product.designer && product.designer !== "-" ? `Correction Required (Designer: ${product.designer})` : "Correction Required")
              : (product.designer && product.designer !== "-" ? `Designer: ${product.designer}` : "Pending"),
    },
    {
      ...stagesData[3],
      offsetDays: 0,
      durationDays: currentStep >= 4 ? Math.max(1, ganttS4Days) : 1,
      displayDuration: ganttS4Duration,
      meta: product.jobSheetNo && product.jobSheetNo !== "-" ? `JS: ${product.jobSheetNo}` : (product.paperSpec && product.paperSpec !== "-" ? product.paperSpec : "-"),
    },
    {
      ...stagesData[4],
      offsetDays: 0,
      durationDays: currentStep >= 5 ? Math.max(1, ganttS5Days) : 1,
      displayDuration: currentStep >= 5 ? ganttS5Duration : "-",
      meta:
        currentStep < 5
          ? "-"
          : isJobCardGenerated && product.jobCardNo && product.jobCardNo !== "-"
            ? `JC: ${product.jobCardNo}`
            : "-",
    },
    {
      ...stagesData[5],
      offsetDays: 0,
      durationDays: currentStep >= 6 ? Math.max(1, ganttS6Days) : 1,
      displayDuration: currentStep >= 6 ? ganttS6Duration : "-",
      meta: product.challanNo && product.challanNo !== "-" ? `Challan: ${product.challanNo}` : (product.dispatchStatus === "pending_dispatch" ? "Pending Dispatch" : (currentStep >= 6 ? "Dispatch" : "-")),
    },
  ];

  const maxGanttDays = Math.max(1, ...ganttStages.map((s) => s.durationDays || 0));
  const dueDaysFromStart = (s1Start && product.dueDate) ? calcDays(s1Start, product.dueDate) : 0;
  const totalTimelineDays = Math.max(
    10,
    maxGanttDays,
    dueDaysFromStart,
    maxGanttDays + (remainingDays.isPositive ? Math.min(10, parseInt(remainingDays.text) || 3) : 2)
  );

  // Real Activity Log - derived strictly from actual stage dates and product progression
  const currentStepNum = currentStep || 1;

  const activities = [];

  // 1. Current Active Stage Entry (highlighted)
  const isDispatchedItem = currentStepNum >= 6;
  activities.push({
    title: isDispatchedItem ? (
      <>
        Dispatched via Challan {product.challanNo && product.challanNo !== "-" ? `(${product.challanNo})` : ""} for{" "}
        <Text as="span" fontWeight="700" color="#0F172A">
          {product.productName}
        </Text>
      </>
    ) : (
      <>
        {product.currentStage || "Order Received"} stage is currently in progress for{" "}
        <Text as="span" fontWeight="700" color="#0F172A">
          {product.productName}
        </Text>
      </>
    ),
    time: formatActivityTime(product.stageDate || product.orderPlacedDate),
    user: isDispatchedItem ? "Dispatch Team" : "Production Team",
    isCurrent: !isDispatchedItem,
  });

  // 2. Stage 5: Job Card (only if reached or generated)
  if (isJobCardGenerated) {
    const jcNo = product.jobCardNo && product.jobCardNo !== "-" ? product.jobCardNo : "Job Card";
    activities.push({
      title: `Job Card (${jcNo}) generated and assigned to production`,
      time: formatActivityTime(stageDates.jobCard || product.stageDate),
      user: loggedInUserName,
      isCurrent: false,
    });
  } else if (currentStepNum >= 5) {
    const jsNo = product.jobSheetNo && product.jobSheetNo !== "-" ? product.jobSheetNo : "Job Sheet";
    activities.push({
      title: `Job Sheet (${jsNo}) completed — Job Card not generated yet`,
      time: formatActivityTime(stageDates.jobSheet || product.stageDate),
      user: loggedInUserName,
      isCurrent: false,
    });
  }

  // 3. Stage 4: Jobsheet (only if reached or prepared)
  if (currentStepNum >= 4 || (product.jobSheetNo && product.jobSheetNo !== "-")) {
    const jsNo = product.jobSheetNo && product.jobSheetNo !== "-" ? product.jobSheetNo : "Job Sheet";
    const specInfo = product.paperSpec && product.paperSpec !== "-" ? ` with ${product.paperSpec}` : "";
    activities.push({
      title: `Job Sheet (${jsNo}) prepared and verified${specInfo}`,
      time: formatActivityTime(stageDates.jobSheet || product.stageDate),
      user: loggedInUserName,
      isCurrent: false,
    });
  }

  // 4. Stage 3: Artwork (only if reached or approved)
  if (
    currentStepNum >= 3 ||
    (product.signature && product.signature !== "-") ||
    (product.designer && product.designer !== "-")
  ) {
    const approvedUser = product.signature && product.signature !== "-" ? product.signature : "Client";
    const designerInfo = product.designer && product.designer !== "-" ? ` (Designer: ${product.designer})` : "";
    const awLogTitle = isArtworkDone
      ? `Artwork approved by client${designerInfo}`
      : rawArtworkStatus === "rejected"
        ? `Artwork was rejected by client${designerInfo}`
        : rawArtworkStatus === "approval_pending"
          ? `Artwork is pending client approval${designerInfo}`
          : rawArtworkStatus === "correction_required"
            ? `Artwork corrections requested by client${designerInfo}`
            : `Artwork preparation is in progress${designerInfo}`;

    activities.push({
      title: awLogTitle,
      time: formatActivityTime(stageDates.artwork || product.stageDate),
      user: isArtworkDone ? approvedUser : (product.designer && product.designer !== "-" ? product.designer : "Design Team"),
      isCurrent: false,
    });
  }

  // 5. Stage 2: SOB (only if reached or confirmed)
  if (currentStepNum >= 2 || (product.sobNo && product.sobNo !== "-")) {
    const sobNum = product.sobNo && product.sobNo !== "-" ? product.sobNo : "SOB";
    activities.push({
      title: (
        <>
          Sales Order Booking ({sobNum}) {isSobDone ? "confirmed for " : "is currently in progress for "}
          <Text as="span" fontWeight="700" color="#0F172A">
            {product.client}
          </Text>
        </>
      ),
      time: formatActivityTime(stageDates.sob || product.stageDate || product.createdAt || product.orderPlacedDate),
      user: loggedInUserName,
      isCurrent: false,
    });
  }

  // 6. Stage 1: Order Received (always present for every product record)
  activities.push({
    title: (
      <>
        {(product.orderId && !String(product.orderId).trim().toUpperCase().startsWith("SOB"))
          ? `Order ${product.orderId} received from `
          : (product.orderNo && !String(product.orderNo).trim().toUpperCase().startsWith("SOB"))
            ? `Order ${product.orderNo} received from `
            : "Order received from "}
        <Text as="span" fontWeight="700" color="#0F172A">
          {product.client}
        </Text>
      </>
    ),
    time: formatActivityTime(stageDates.orderReceived || product.createdAt || product.orderPlacedDate),
    user: loggedInUserName,
    isCurrent: false,
  });

  if (user && !isAdminOrSuperAdmin) {
    return <Navigate to="/admin/profile" replace />;
  }

  return (
    <>
      <Helmet>
        <title>{product.productName} — Product Detail | Parthoffset</title>
        <style type="text/css">{`
          @media print {
            @page {
              size: A4 portrait;
              margin: 8mm;
            }
            html, body {
              background: white !important;
              margin: 0 !important;
              padding: 0 !important;
              height: auto !important;
              min-height: 0 !important;
              overflow: visible !important;
            }
            /* Hide the application shell completely from layout flow */
            [area="sidebar"],
            [area="topbar"],
            nav,
            aside,
            header,
            footer,
            .sidebar,
            .navbar,
            .no-print {
              display: none !important;
            }
            #root,
            #root > div,
            .chakra-grid,
            .chakra-grid__item,
            main {
              display: block !important;
              height: auto !important;
              min-height: 0 !important;
              overflow: visible !important;
              margin: 0 !important;
              padding: 0 !important;
              border: none !important;
              box-shadow: none !important;
            }
            .print-content {
              position: static !important;
              width: 100% !important;
              margin: 0 !important;
              padding: 0 !important;
              background: white !important;
              height: auto !important;
              min-height: 0 !important;
            }
            .print-content,
            .print-content * {
              visibility: visible !important;
              -webkit-print-color-adjust: exact !important;
              print-color-adjust: exact !important;
            }
            .print-content > div {
              page-break-inside: avoid;
              break-inside: avoid;
            }
          }
        `}</style>
      </Helmet>

      <Box
        ref={reportContentRef}
        className="print-content"
        p={{ base: 2, md: 3 }}
        bg="white"
        w="100%"
      >
        {/* Header: Title + Action Buttons */}
        <Flex
          justify="space-between"
          align={{ base: "flex-start", sm: "center" }}
          direction={{ base: "column", sm: "row" }}
          gap={2}
          mb={2}
        >
          <HStack spacing={2.5} align="center">
            <Button
              leftIcon={<FiArrowLeft size={13} />}
              size="xs"
              h="28px"
              bg="#275B9B"
              color="white"
              fontWeight="600"
              fontSize="11px"
              borderRadius="md"
              px={2.5}
              boxShadow="0 1px 2px rgba(39, 91, 155, 0.25)"
              _hover={{ bg: "#1e477a", transform: "translateX(-1px)" }}
              _active={{ bg: "#16375e" }}
              transition="all 0.15s ease"
              aria-label="Back to Product-wise Progress Report"
              title="Back to Product-wise Progress Report"
              className="no-print"
              onClick={() => navigate("/admin/detailedproductwiseprogressreport")}
            >
              Back
            </Button>
            <Heading
              as="h1"
              fontSize={{ base: "16px", md: "18px" }}
              fontWeight="700"
              color="#3F4254"
              lineHeight="1.2"
            >
              {activeProduct?.productName || product.productName}
            </Heading>
          </HStack>

          <HStack spacing={2} className="no-print">
            {/* <Button
              onClick={handleExportPDF}
              isLoading={isExporting}
              loadingText="Exporting..."
              leftIcon={<FiDownload size={11} />}
              bg="#275B9B"
              color="white"
              fontSize="11px"
              fontWeight="600"
              h="28px"
              borderRadius="md"
              px={3}
              _hover={{ bg: "#1e477a" }}
              _active={{ bg: "#16375e" }}
            >
              Export PDF
            </Button> */}
            <Button
              onClick={handlePrint}
              leftIcon={<FiPrinter size={11} />}
              variant="outline"
              borderColor="#275B9B"
              color="#275B9B"
              bg="white"
              fontSize="11px"
              fontWeight="600"
              h="28px"
              borderRadius="md"
              px={3}
              _hover={{ bg: "#ECF4FF" }}
            >
              Print Report
            </Button>
          </HStack>
        </Flex>

        {/* Metadata Pills Row */}
        <Flex wrap="wrap" gap={1.5} mb={2.5} align="center">
          {/* Product Code / Order No */}
          {(activeProduct?.productCode && activeProduct.productCode !== "-"
            ? activeProduct.productCode
            : product.productCode && product.productCode !== "-"
              ? product.productCode
              : activeProduct?.orderNo && activeProduct.orderNo !== "-"
                ? activeProduct.orderNo
                : product.orderNo && product.orderNo !== "-"
                  ? product.orderNo
                  : null) ? (
            <Box
              bg="white"
              color="#4C585B"
              border="1px solid #E2E8F0"
              borderRadius="md"
              px={2}
              py="2px"
              fontSize="11px"
              fontWeight="600"
            >
              # {activeProduct?.productCode && activeProduct.productCode !== "-"
                ? activeProduct.productCode
                : product.productCode && product.productCode !== "-"
                  ? product.productCode
                  : (activeProduct?.orderNo || product.orderNo)}
            </Box>
          ) : null}

          {/* Order ID / SOB */}
          <Box
            bg="white"
            color="#4C585B"
            border="1px solid #E2E8F0"
            borderRadius="md"
            px={2}
            py="2px"
            fontSize="11px"
            fontWeight="600"
          >
            {activeProduct?.sobNo && activeProduct.sobNo !== "-" ? activeProduct.sobNo : (product.orderId || "-")}
          </Box>

          {/* Client */}
          <Box
            bg="white"
            color="#4C585B"
            border="1px solid #E2E8F0"
            borderRadius="md"
            px={2}
            py="2px"
            fontSize="11px"
            fontWeight="600"
          >
            {activeProduct?.client || product.client || "-"}
          </Box>

          {/* Category */}
          <Box
            bg="white"
            color="#4C585B"
            border="1px solid #E2E8F0"
            borderRadius="md"
            px={2}
            py="2px"
            fontSize="11px"
            fontWeight="600"
          >
            {activeProduct?.category || product.category || "Box"}
          </Box>

          {/* Status Badge */}
          <Badge
            bg={
              product.status === "Done" || product.status === "Completed"
                ? "#E8FFF3"
                : product.status === "Overdue"
                  ? "#FEE2E2"
                  : product.status === "At Risk"
                    ? "#FEF3C7"
                    : "#D1FAE5"
            }
            color={
              product.status === "Done" || product.status === "Completed"
                ? "#0BB783"
                : product.status === "Overdue"
                  ? "#DC2626"
                  : product.status === "At Risk"
                    ? "#D97706"
                    : "#059669"
            }
            border="1px solid"
            borderColor={
              product.status === "Done" || product.status === "Completed"
                ? "#B5F5D0"
                : product.status === "Overdue"
                  ? "#FECACA"
                  : product.status === "At Risk"
                    ? "#FDE68A"
                    : "#A7F3D0"
            }
            borderRadius="md"
            px={2}
            py="2px"
            fontSize="11px"
            fontWeight="600"
            textTransform="none"
          >
            {product.status || "On Track"}
          </Badge>

          {/* Artwork Status Badge */}
          <Badge
            bg={
              isArtworkDone || rawArtworkStatus === "approved"
                ? "#E8FFF3"
                : rawArtworkStatus === "rejected"
                  ? "#FFE2E5"
                  : rawArtworkStatus === "correction_required"
                    ? "#EEE5FF"
                    : "#FFF8DD"
            }
            color={
              isArtworkDone || rawArtworkStatus === "approved"
                ? "#1BC5BD"
                : rawArtworkStatus === "rejected"
                  ? "#F64E60"
                  : rawArtworkStatus === "correction_required"
                    ? "#8950FC"
                    : "#FFA800"
            }
            border="1px solid"
            borderColor={
              isArtworkDone || rawArtworkStatus === "approved"
                ? "#B5EEDB"
                : rawArtworkStatus === "rejected"
                  ? "#F64E60"
                  : rawArtworkStatus === "correction_required"
                    ? "#D7C3FB"
                    : "#FFE29A"
            }
            borderRadius="md"
            px={2}
            py="2px"
            fontSize="11px"
            fontWeight="600"
            textTransform="none"
          >
            Artwork: {artworkStatusLabel}
          </Badge>
        </Flex>

        {/* 4 Key Metric Cards */}
        <SimpleGrid columns={{ base: 1, sm: 2, lg: 4 }} spacing={2} mb={2.5}>
          {/* Card 1: ORDER DATE */}
          <Box
            bg="#F8FAFC"
            p="8px 12px"
            borderRadius="6px"
            border="1px solid #E2E8F0"
          >
            <Text fontSize="10px" fontWeight="700" color="#7E8299" letterSpacing="0.04em" mb={0.5}>
              ORDER DATE
            </Text>
            <Text fontSize="15px" fontWeight="700" color="#3F4254" lineHeight="1.2">
              {formatDate(product.orderPlacedDate || s1Start)}
            </Text>
          </Box>

          {/* Card 2: EXPECTED DELIVERY */}
          <Box
            bg="#F8FAFC"
            p="8px 12px"
            borderRadius="6px"
            border="1px solid #E2E8F0"
          >
            <Text fontSize="10px" fontWeight="700" color="#7E8299" letterSpacing="0.04em" mb={0.5}>
              EXPECTED DELIVERY
            </Text>
            <Text fontSize="15px" fontWeight="700" color="#FFA800" lineHeight="1.2">
              {formatDDMMYYYY(product.dueDate)}
            </Text>
          </Box>

          {/* Card 3: TOTAL DAYS ELAPSED */}
          <Box
            bg="#F8FAFC"
            p="8px 12px"
            borderRadius="6px"
            border="1px solid #E2E8F0"
          >
            <Text fontSize="10px" fontWeight="700" color="#7E8299" letterSpacing="0.04em" mb={0.5}>
              TOTAL DAYS ELAPSED
            </Text>
            <Text fontSize="15px" fontWeight="700" color="#3F4254" lineHeight="1.2">
              {(() => {
                if (isDispatchDone) {
                  const compDays = ganttS6Days || s6Days || calcDays(s1Start, s6End || s6Start);
                  if (compDays > 0) {
                    return compDays === 1 ? "1 day" : `${compDays} days`;
                  }
                  if (product.daysElapsed && product.daysElapsed !== "Done" && product.daysElapsed !== "-") {
                    return product.daysElapsed;
                  }
                  return "1 day";
                }
                const liveDays = calcDays(s1Start, null);
                if (liveDays > 0) {
                  return liveDays === 1 ? "1 day" : `${liveDays} days`;
                }
                if (product.daysElapsed && product.daysElapsed !== "Done" && product.daysElapsed !== "-") {
                  return product.daysElapsed;
                }
                return "0 days";
              })()}
            </Text>
          </Box>

          {/* Card 4: REMAINING DAYS */}
          <Box
            bg="#F8FAFC"
            p="8px 12px"
            borderRadius="6px"
            border="1px solid #E2E8F0"
          >
            <Text fontSize="10px" fontWeight="700" color="#7E8299" letterSpacing="0.04em" mb={0.5}>
              REMAINING DAYS
            </Text>
            <Text
              fontSize="15px"
              fontWeight="700"
              color={isDispatchDone ? "#1BC5BD" : remainingDays.isPositive ? "#1BC5BD" : "#F64E60"}
              lineHeight="1.2"
            >
              {isDispatchDone ? "Done" : remainingDays.text}
            </Text>
          </Box>
        </SimpleGrid>

        {/* Production Stage Timeline & Gantt Chart (Merged Compact Section) */}
        <Box
          bg="white"
          p={{ base: 2, md: 2.5 }}
          borderRadius="8px"
          border="1px solid #E2E8F0"
          mb={2.5}
        >
          {/* Header & Legend */}
          <Flex justify="space-between" align="center" mb={1.5} wrap="wrap" gap={2}>
            <HStack spacing={1.5}>
              <FiTrendingUp color="#275B9B" size={14} />
              <Heading as="h2" fontSize="13px" fontWeight="700" color="#3F4254">
                Production Stage Gantt Chart
              </Heading>
              <Badge bg="#ECF4FF" color="#275B9B" fontSize="9.5px" px={1.5} py="0.5px" borderRadius="md">
                {currentStep >= 6 && isDispatchDone ? "Stage 6/6 Completed" : `Stage ${currentStep}/6 Active`}
              </Badge>
              {allProductsList.length > 1 && (
                <Badge
                  bg="#E8FFF3"
                  color="#1BC5BD"
                  fontSize="9.5px"
                  px={2}
                  py="1px"
                  borderRadius="md"
                  fontWeight="600"
                >
                  Active: {activeProduct?.productName || product.productName} {activeProduct?.sobNo && activeProduct?.sobNo !== "-" ? `(${activeProduct.sobNo})` : ""}
                </Badge>
              )}
            </HStack>

            {/* Compact Legend */}
            <HStack spacing={2.5} fontSize="10px" color="#7E8299" fontWeight="500">
              <HStack spacing={1}>
                <Box w="6px" h="6px" borderRadius="full" bg="#1BC5BD" />
                <Text>Completed</Text>
              </HStack>
              <HStack spacing={1}>
                <Box w="6px" h="6px" borderRadius="full" bg="#FFA800" />
                <Text>In Progress</Text>
              </HStack>
              <HStack spacing={1}>
                <Box w="6px" h="6px" borderRadius="full" bg="#CBD5E1" />
                <Text>Pending</Text>
              </HStack>
            </HStack>
          </Flex>

          {/* Products in this Job Pill Selector Bar */}
          {allProductsList.length > 1 && (
            <Box mb={2.5} p={2} bg="#F8FAFC" borderRadius="6px" border="1px solid #E2E8F0">
              <Flex align="center" gap={1.5} mb={2}>
                <FiLayers color="#275B9B" size={13} />
                <Text fontSize="11px" fontWeight="700" color="#3F4254">
                  Products in this Job ({allProductsList.length}):
                </Text>
                <Text fontSize="11px" color="#7E8299">
                  Click a product to view its individual stages
                </Text>
              </Flex>
              <Flex wrap="wrap" gap={2}>
                {allProductsList.map((pItem, idx) => {
                  const isSelected = idx === selectedProductIndex;
                  const pQty = pItem.qty != null ? Number(pItem.qty).toLocaleString() : "";
                  const pSob = pItem.sobNo && pItem.sobNo !== "-" ? `(${pItem.sobNo})` : "";
                  return (
                    <Button
                      key={idx}
                      size="xs"
                      h="28px"
                      px={3}
                      borderRadius="md"
                      fontSize="11px"
                      fontWeight={isSelected ? "600" : "500"}
                      bg={isSelected ? "#183B70" : "white"}
                      color={isSelected ? "white" : "#3F4254"}
                      border="1px solid"
                      borderColor={isSelected ? "#183B70" : "#E2E8F0"}
                      leftIcon={<FiPackage size={12} color={isSelected ? "white" : "#64748B"} />}
                      _hover={{
                        bg: isSelected ? "#14315E" : "#F1F5F9",
                        borderColor: isSelected ? "#14315E" : "#CBD5E1",
                      }}
                      onClick={() => handleSelectProduct(idx)}
                    >
                      {pItem.productName} {pSob} {pQty ? `· ${pQty} qty` : ""}
                    </Button>
                  );
                })}
              </Flex>
            </Box>
          )}

          {/* Gantt Grid Container */}
          <Box overflowX="auto" w="100%">
            <Box minW="760px">
              {/* Timeline Header Track with Milestones */}
              <Flex
                borderBottom="1px solid #E2E8F0"
                pb={1}
                mb={1.5}
                fontSize="10px"
                fontWeight="600"
                color="#7E8299"
              >
                <Text w="300px" flexShrink={0} pl={1}>
                  STAGE &amp; DETAILS
                </Text>
                <Flex flex="1" justify="space-between" pr={2} pl={3}>
                  <Text>Order Placed ({formatDate(s1Start)})</Text>
                  <Text>Production Progress</Text>
                  <Text color={isDispatchDone ? "#059669" : (remainingDays.isPositive ? "#059669" : "#DC2626")}>
                    {isDispatchDone ? "Completed" : `Due: ${formatDDMMYYYY(product.dueDate)}`}
                  </Text>
                </Flex>
              </Flex>

              {/* 5 Compact Gantt Stage Rows */}
              <VStack spacing={1} align="stretch">
                {ganttStages.map((s) => {
                  const isCompleted = s.status === "Completed";
                  const isNotGenerated = s.step === 5 && s.status === "Not Generated";
                  const isPendingDispatch = s.step === 6 && (s.status === "Pending Dispatch" || (!isDispatchDone && currentStep === 6));
                  const isJobCardPending = s.step === 5 && !isJobCardDone && currentStep >= 5;
                  const isInProgress = (s.status === "In Progress" || s.status === "Pending Approval" || s.status === "Rejected" || s.status === "Correction Required" || isPendingDispatch || isNotGenerated) && s.status !== "Pending";
                  const isSobPending = s.step === 2 && !isSobDone && currentStep >= 2;
                  const isArtworkPending = s.step === 3 && !isArtworkDone && currentStep >= 3;
                  const isPending = (s.status === "Pending" || (s.step === 5 && currentStep < 5)) && !isSobPending && !isArtworkPending && !isPendingDispatch && !isJobCardPending;
                  const isUpcoming = isPending;
                  const StageIcon = s.icon;
                  const isStageActiveOrPending = isInProgress || isSobPending || isArtworkPending || isPendingDispatch || isJobCardPending;

                  const leftPct = Math.min(85, (s.offsetDays / totalTimelineDays) * 100);
                  const widthPct = Math.max(8, Math.min(100 - leftPct, (s.durationDays / totalTimelineDays) * 100));

                  return (
                    <Flex
                      key={s.step}
                      className="gantt-row-item"
                      align="center"
                      minH="44px"
                      py={1.5}
                      bg={isStageActiveOrPending ? "#FFFDF5" : "#FAFCFF"}
                      borderRadius="6px"
                      border="1px solid"
                      borderColor={isStageActiveOrPending ? "#FDE68A" : "#EDF2F7"}
                      px={2.5}
                      cursor={isUpcoming ? "default" : "pointer"}
                      transition="all 0.15s ease"
                      _hover={
                        isUpcoming
                          ? {}
                          : {
                            bg: isStageActiveOrPending ? "#FFF8DD" : isCompleted ? "#F0FDF4" : "#F8FAFC",
                            borderColor: isStageActiveOrPending ? "#FFA800" : isCompleted ? "#1BC5BD" : "#CBD5E1",
                            boxShadow: "0 1px 4px rgba(0,0,0,0.06)",
                          }
                      }
                      onClick={() => !isUpcoming && handleStageClick(s)}
                    >
                      {/* Left Info: Icon, Stage Name, Status, Key Details */}
                      <Flex w="300px" flexShrink={0} align="center" gap={2}>
                        <Flex
                          w="24px"
                          h="24px"
                          borderRadius="full"
                          bg={
                            isCompleted
                              ? "#E8FFF3"
                              : s.status === "Rejected"
                                ? "#FFE2E5"
                                : s.status === "Correction Required"
                                  ? "#EEE5FF"
                                  : isStageActiveOrPending
                                    ? "#FFF8DD"
                                    : "#F4F6F9"
                          }
                          color={
                            isCompleted
                              ? "#1BC5BD"
                              : s.status === "Rejected"
                                ? "#F64E60"
                                : s.status === "Correction Required"
                                  ? "#8950FC"
                                  : isStageActiveOrPending
                                    ? "#FFA800"
                                    : "#7E8299"
                          }
                          align="center"
                          justify="center"
                          flexShrink={0}
                        >
                          <StageIcon size={12} />
                        </Flex>

                        <Box flex="1" minW="0">
                          <HStack spacing={1.5} align="center" mb="2px">
                            <Text fontSize="11px" fontWeight="700" color="#3F4254" lineHeight="normal" whiteSpace="nowrap">
                              {s.shortName || s.name}
                            </Text>
                            <Badge
                              fontSize="9px"
                              px={1.5}
                              py="1px"
                              borderRadius="sm"
                              lineHeight="normal"
                              bg={
                                isCompleted
                                  ? "#E8FFF3"
                                  : s.status === "Rejected"
                                    ? "#FFE2E5"
                                    : s.status === "Correction Required"
                                      ? "#EEE5FF"
                                      : isStageActiveOrPending
                                        ? "#FFF8DD"
                                        : "#F4F6F9"
                              }
                              color={
                                isCompleted
                                  ? "#1BC5BD"
                                  : s.status === "Rejected"
                                    ? "#F64E60"
                                    : s.status === "Correction Required"
                                      ? "#8950FC"
                                      : isStageActiveOrPending
                                        ? "#FFA800"
                                        : "#7E8299"
                              }
                            >
                              {s.status}
                            </Badge>
                          </HStack>
                          <Text
                            fontSize="10px"
                            color="#7E8299"
                            lineHeight="1.35"
                            whiteSpace="normal"
                            wordBreak="break-word"
                          >
                            {s.meta !== "-" ? `${s.meta} · ` : ""}{s.startDate}{s.endDate !== "-" ? ` → ${s.endDate}` : ""}
                          </Text>
                        </Box>
                      </Flex>

                      {/* Right Horizontal Gantt Bar Track */}
                      <Box flex="1" position="relative" h="24px" bg="transparent" borderRadius="4px" ml={3} mr={1} overflow="hidden">
                        {/* Positioned Gantt Bar */}
                        <Tooltip
                          label={
                            isUpcoming
                              ? `${s.shortName || s.name} — Upcoming stage`
                              : `${s.name} · ${s.startDate}${s.endDate !== "-" ? ` to ${s.endDate}` : ""} (${s.displayDuration})`
                          }
                          fontSize="10px"
                          hasArrow
                        >
                          <Flex
                            position="absolute"
                            left={`${leftPct}%`}
                            w={`${widthPct}%`}
                            minW="max-content"
                            maxW={`${Math.max(15, 100 - leftPct)}%`}
                            h="100%"
                            borderRadius="4px"
                            bg={
                              isCompleted
                                ? "#1BC5BD"
                                : s.step === 3 && rawArtworkStatus === "rejected"
                                  ? "#F64E60"
                                  : s.step === 3 && rawArtworkStatus === "correction_required"
                                    ? "#8950FC"
                                    : isStageActiveOrPending
                                      ? "#FFA800"
                                      : "#E2E8F0"
                            }
                            align="center"
                            px={2.5}
                            gap={1.5}
                            color={isPending ? "#7E8299" : "white"}
                            fontSize="10px"
                            fontWeight="700"
                            lineHeight="normal"
                            justify={isCompleted ? "space-between" : "flex-start"}
                            transition="all 0.2s"
                            cursor={isUpcoming ? "default" : "pointer"}
                            boxShadow={isStageActiveOrPending ? "0 0 6px rgba(255,168,0,0.4)" : "none"}
                            _hover={isUpcoming ? {} : { opacity: 0.9, transform: "scale(1.01)" }}
                            onClick={(e) => {
                              e.stopPropagation();
                              if (!isUpcoming) handleStageClick(s);
                            }}
                          >
                            <Text lineHeight="normal" whiteSpace="nowrap">
                              {isCompleted
                                ? s.displayDuration
                                : isNotGenerated
                                  ? "Not Generated"
                                  : isJobCardPending
                                    ? "Pending"
                                    : s.step === 3 && rawArtworkStatus === "rejected"
                                      ? "Rejected"
                                      : s.step === 3 && rawArtworkStatus === "approval_pending"
                                        ? "Pending Approval"
                                        : s.step === 3 && rawArtworkStatus === "correction_required"
                                          ? "Correction"
                                          : (isSobPending || isArtworkPending)
                                            ? "Pending"
                                            : isPendingDispatch
                                              ? (s.displayDuration && s.displayDuration !== "-" ? s.displayDuration : "Pending Dispatch")
                                              : isInProgress
                                                ? s.displayDuration
                                                : "Upcoming"}
                            </Text>
                            {isCompleted && <FiCheckCircle size={11} />}
                          </Flex>
                        </Tooltip>
                      </Box>
                    </Flex>
                  );
                })}
              </VStack>
            </Box>
          </Box>
        </Box>

        {/* Activity Log */}
        <Box
          bg="white"
          p={{ base: 4, md: 5 }}
          borderRadius="8px"
          border="1px solid #E2E8F0"
        >
          <HStack spacing={2} mb={4}>
            <FiClock color="#275B9B" size={17} />
            <Heading as="h2" fontSize="15px" fontWeight="700" color="#3F4254">
              Activity Log
            </Heading>
          </HStack>

          <VStack spacing={3.5} align="stretch">
            {activities.map((act, idx) => (
              <Flex key={idx} align="flex-start" gap={3}>
                <Box
                  w="7px"
                  h="7px"
                  borderRadius="full"
                  bg={act.isCurrent ? "#FFA800" : "#1BC5BD"}
                  mt="5px"
                  flexShrink={0}
                />
                <Box flex="1">
                  <Text fontSize="12px" fontWeight="500" color="#3F4254" lineHeight="1.4">
                    {act.title}
                  </Text>
                </Box>
              </Flex>
            ))}
          </VStack>
        </Box>
      </Box>
    </>
  );
}
