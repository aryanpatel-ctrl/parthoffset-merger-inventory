import React, { useState, useRef } from "react";
import { useMasterData } from "../../../Admin/context/MasterDataContext";
import { Helmet } from "react-helmet";
import ListingLayout from "../../../Admin/layouts/ListingLayout";
import {
  Box,
  Heading,
  Select,
  Button,
  AlertDialog,
  AlertDialogBody,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogContent,
  AlertDialogOverlay,
  useDisclosure,
  Tooltip,
  Text,
  Tag,
  Badge,
  Flex,
  Avatar,
  HStack,
  VStack,
  Modal,
  ModalOverlay,
  ModalContent,
  ModalHeader,
  ModalBody,
  ModalFooter,
  ModalCloseButton,
  Menu,
  MenuButton,
  MenuList,
  MenuItem,
  MenuGroup,
  MenuDivider,
} from "@chakra-ui/react";
import { useStyledToast as useToast } from "../../../hooks/useCustomToast";
import { RepeatIcon, ChevronDownIcon } from "@chakra-ui/icons";
import { useApiCall } from "../../../Admin/context/ApiCallContext";
import { useUser } from "../../../Admin/context/UserContext";
import { formatDateForDisplay as formatDate } from "../../../utils/dateHelpers";
import { capitalizeStatus } from "../../../utils";
import { getSobIdDisplayForDieDrawing, getCoatingPlateSobIdDisplay, getSobIdDisplay } from "../../../utils/dataUtils";
import { useMultipleDropdowns } from "../../../hooks/useDropdownData";

/** The Coating master's coatings (set by the page from the app shell's preload): whether a coating needs its own plate */
let masterCoatings = [];

const serverUrl = import.meta.env.VITE_SERVER_URL;

// Helper to check for approved artwork statuses matching original logic
const isApprovedArtwork = (s) => {
  const low = String(s || "").toLowerCase().trim();
  return ["approved", "done", "complete", "completed"].includes(low);
};

const getProductUps = (row) => {
  const validVal = (v) => v !== undefined && v !== null && v !== "" && v !== 0 && v !== "0" && v !== "-";

  if (row?.mode === "repeat") {
    if (validVal(row?.upsFoilsFront)) return row.upsFoilsFront;
    if (validVal(row?.upsFoilsBack)) return row.upsFoilsBack;
    if (validVal(row?.upsEmboss)) return row.upsEmboss;
    if (validVal(row?.ups)) return row.ups;
  }

  const j = row?.jobCardNo;
  if (j && typeof j === 'object') {
    const targetProdId = typeof row.productId === 'object' ? row.productId?._id : row.productId;
    const targetArtId = typeof row.artWorkId === 'object' ? row.artWorkId?._id : row.artWorkId;
    const targetSobNo = typeof row.artWorkId === 'object' ? row.artWorkId?.sobNo : row.sobNo;
    const targetProdName = typeof row.productId === 'object' ? row.productId?.productName : row.productName;

    const details = j?.artWorkDetails || [];
    const extractFromDetail = (d) => {
      if (!d) return null;
      if (validVal(d.ups)) return d.ups;
      if (Array.isArray(d.artWorkBatches)) {
        for (const b of d.artWorkBatches) {
          if (validVal(b?.ups)) return b.ups;
        }
      }
      if (Array.isArray(d.batches)) {
        for (const b of d.batches) {
          if (validVal(b?.ups)) return b.ups;
        }
      }
      if (Array.isArray(d.batchDetails)) {
        for (const b of d.batchDetails) {
          if (validVal(b?.ups)) return b.ups;
        }
      }
      if (validVal(d.noOfUps)) return d.noOfUps;
      if (validVal(d.upsQuantity)) return d.upsQuantity;
      return null;
    };

    const matchedDetail = details.find((d) => {
      const dProdId = typeof d.productId === 'object' ? d.productId?._id : d.productId;
      const dArtId = typeof d.artWorkId === 'object' ? d.artWorkId?._id : d.artWorkId;
      if (targetProdId && dProdId && String(dProdId) === String(targetProdId)) return true;
      if (targetArtId && dArtId && String(dArtId) === String(targetArtId)) return true;
      if (targetSobNo && (d.sobNo === targetSobNo || d.salesOrderBookingId?.sobNo === targetSobNo)) return true;
      if (targetProdName && (d.productName === targetProdName || d.productId?.productName === targetProdName)) return true;
      return false;
    });

    const matchedUps = extractFromDetail(matchedDetail);
    if (matchedUps) return matchedUps;

    for (const d of details) {
      const u = extractFromDetail(d);
      if (u) return u;
    }

    const artWorks = Array.isArray(j?.artWork) ? j.artWork : [];
    for (const aw of artWorks) {
      if (validVal(aw?.ups)) return aw.ups;
      if (validVal(aw?.noOfUps)) return aw.noOfUps;
      if (Array.isArray(aw?.artWorkBatches)) {
        for (const b of aw.artWorkBatches) {
          if (validVal(b?.ups)) return b.ups;
        }
      }
    }

    if (validVal(j?.ups)) return j.ups;
    if (validVal(j?.noOfUps)) return j.noOfUps;
    if (validVal(j?.totalUps)) return j.totalUps;
  }

  if (validVal(row?.ups)) return row.ups;
  if (validVal(row?.upsFoilsFront)) return row.upsFoilsFront;
  if (validVal(row?.upsFoilsBack)) return row.upsFoilsBack;
  if (validVal(row?.upsEmboss)) return row.upsEmboss;
  if (validVal(row?.noOfUps)) return row.noOfUps;
  if (validVal(row?.totalUps)) return row.totalUps;

  const rowAw = row.artWorkId;
  if (typeof rowAw === 'object' && rowAw !== null) {
    if (validVal(rowAw.ups)) return rowAw.ups;
    if (validVal(rowAw.noOfUps)) return rowAw.noOfUps;
  }

  const rowProd = row.productId;
  if (typeof rowProd === 'object' && rowProd !== null) {
    if (validVal(rowProd.ups)) return rowProd.ups;
  }

  return "-";
};

const isObjectIdStr = (val) => typeof val === "string" && /^[0-9a-fA-F]{24}$/.test(val.trim());

const getCleanJcNo = (val) => {
  if (!val) return null;
  if (typeof val === "string") {
    const trimmed = val.trim();
    if (trimmed !== "" && !isObjectIdStr(trimmed)) return trimmed;
    return null;
  }
  if (typeof val === "object" && val !== null) {
    if (val.jobCardNo) {
      const cleaned = getCleanJcNo(val.jobCardNo);
      if (cleaned) return cleaned;
    }
    if (val.pendingJobCardNo && typeof val.pendingJobCardNo === "string" && !isObjectIdStr(val.pendingJobCardNo)) {
      return val.pendingJobCardNo;
    }
    if (val.jobCardNumber && typeof val.jobCardNumber === "string" && !isObjectIdStr(val.jobCardNumber)) {
      return val.jobCardNumber;
    }
    if (Array.isArray(val.artWorkDetails) && val.artWorkDetails.length > 0) {
      for (const d of val.artWorkDetails) {
        const cleaned = getCleanJcNo(d?.jobCardNo);
        if (cleaned) return cleaned;
      }
    }
  }
  return null;
};

const extractJobCardNo = (item, row) => {
  let jc = getCleanJcNo(item?.jobCardNo) ||
           getCleanJcNo(item?.jobCardNo?.jobCardNo) ||
           getCleanJcNo(row?.jobCardNo) ||
           getCleanJcNo(row?.jobCardNo?.jobCardNo) ||
           (row?.pendingJobCardNo && !isObjectIdStr(row.pendingJobCardNo) ? row.pendingJobCardNo : null) ||
           (row?.jobCardNumber && !isObjectIdStr(row.jobCardNumber) ? row.jobCardNumber : null);

  if (!jc && Array.isArray(row?.jobCardNos) && row.jobCardNos.length > 0) {
    const jcNos = row.jobCardNos
      .map((j) => getCleanJcNo(j))
      .filter(Boolean);
    if (jcNos.length > 0) jc = [...new Set(jcNos)].join(", ");
  }

  if (!jc && row?.artWorkId && typeof row.artWorkId === "object") {
    jc = getCleanJcNo(row.artWorkId.jobCardNo);
  }

  return jc || "-";
};

const getDraftItems = (row) => {
  const rawItems = (Array.isArray(row.selectedFoilIds) && row.selectedFoilIds.length > 0)
    ? row.selectedFoilIds
    : ((Array.isArray(row.selectedEmbossIds) && row.selectedEmbossIds.length > 0) ? row.selectedEmbossIds : []);

  if (rawItems.length > 0) {
    const seenItemIds = new Set();
    const items = [];
    rawItems.forEach((i) => {
      if (!i) return;
      const iId = String(i._id || i.id || i);
      if (!seenItemIds.has(iId)) {
        seenItemIds.add(iId);
        items.push(i);
      }
    });

    const list = [];
    items.forEach((item, idx) => {
      if (!item || typeof item !== "object") return;
      const jcName = extractJobCardNo(item, row);
      const sobNo = item.sobNo || item.artWorkId?.sobNo || item.artWorkId?.salesOrderBookingId?.sobNo || row.sobNo || row.artWorkId?.sobNo || "-";
      const prodName = item.productName || item.productId?.productName || item.artWorkId?.productName || item.artWorkId?.product?.productName || row.productName || row.productId?.productName || "-";
      const itemUps = item.upsFoilsFront || item.upsFoilsBack || item.ups || item.upsEmboss || row.upsFoilsFront || row.upsFoilsBack || row.ups || row.upsEmboss || getProductUps(row) || "-";
      const itemRef = item.referenceId || item.referenceFront || item.referenceBack || item.reference || (idx === 0 ? (row.referenceId || row.referenceFront || row.referenceBack || row.reference || "") : "");
      
      let embType = "-";
      if (item.embossType) {
        embType = Array.isArray(item.embossType) ? item.embossType.join(", ") : item.embossType;
      } else if (row.embossType) {
        embType = Array.isArray(row.embossType) ? row.embossType.join(", ") : row.embossType;
      }

      list.push({
        jobCardNo: jcName,
        sobNo: sobNo,
        productName: prodName,
        ups: itemUps,
        reference: itemRef,
        embossType: embType
      });
    });

    if (list.length > 0) return list;
  }

  // Fallback for single record or job card details
  const jcNo = extractJobCardNo(null, row);
  const sobNo = row.sobNo || row.artWorkId?.sobNo || row.artWorkId?.salesOrderBookingId?.sobNo || row.jobCardNo?.artWorkDetails?.[0]?.sobNo || "-";
  const prodName = row.productName || row.productId?.productName || row.artWorkId?.productName || row.artWorkId?.product?.productName || row.jobCardNo?.artWorkDetails?.[0]?.productName || "-";
  const itemUps = row.upsFoilsFront || row.upsFoilsBack || row.ups || row.upsEmboss || getProductUps(row) || "-";
  const itemRef = row.referenceId || row.referenceFront || row.referenceBack || row.reference || "-";
  let embType = "-";
  if (row.embossType) {
    embType = Array.isArray(row.embossType) ? row.embossType.join(", ") : row.embossType;
  }

  return [{
    jobCardNo: jcNo,
    sobNo: sobNo,
    productName: prodName,
    ups: itemUps,
    reference: itemRef,
    embossType: embType
  }];
};

// Sleek interactive cancellation component/helper (returns mainValue directly)
const renderCancelledRecordInfo = (mainValue) => {
  if (React.isValidElement(mainValue)) {
    return mainValue;
  }
  return <Text fontWeight="semibold" fontSize="xs">{mainValue}</Text>;
};

// Columns configuration map matching original modules
const MODULES_CONFIG = {
  "order-received": {
    label: "Order Received",
    url: "/order-received",
    searchFields: ["orderNo", "poNo", "client.clientName", "client.clientCode", "clientName", "product.productName", "products.productName", "productName", "category.name"],
    columns: [
      { name: "Order No", value: "orderNo", render: (row) => renderCancelledRecordInfo(row.orderNo || "-", row) },
      { name: "Date", value: "date", render: (row) => formatDate(row.date) },
      { name: "Client", value: ["client", "clientName"] },
      { name: "Product", value: ["product", "productName"] },
      { name: "PO", value: "poNo" },
      { name: "Category", value: ["category", "name"] },
      { name: "Qty", value: "totalQuantity" },
      {
        name: "OR Status",
        value: "orderReceivedStatus",
        render: (row) => (
          <span style={{ fontWeight: 500, color: row.orderReceivedStatus === "complete" ? "#1BC5BD" : "#FFA800" }}>
            {capitalizeStatus(row.orderReceivedStatus)}
          </span>
        ),
      },
    ],
  },
  "purchase-order": {
    label: "Purchase Order",
    url: "/inventory/purchase-order",
    searchFields: ["poNumber", "supplier.vendorName", "vendorName", "remarks"],
    columns: [
      { name: "PO Number", value: "poNumber", render: (row) => renderCancelledRecordInfo(row.poNumber || "-", row) },
      { name: "Supplier", value: ["supplier", "vendorName"] },
      { name: "Date", value: "date", render: (row) => formatDate(row.date) },
      { name: "Total Amount", value: "totalAmount" },
      {
        name: "Status",
        value: "status",
        render: (row) => {
          let color = row.status === 1 ? "green" : row.status === 2 ? "blue" : "gray";
          return <Badge colorScheme={color}>{row.status === 1 ? "Active" : row.status === 2 ? "Completed" : "Cancelled"}</Badge>;
        }
      },
    ],
  },
  "grn": {
    label: "Goods Receipt Note",
    url: "/inventory/grn",
    searchFields: ["grnNumber", "poId.poNumber", "poNumber", "supplier.vendorName", "vendorName", "remarks"],
    columns: [
      { name: "GRN Number", value: "grnNumber", render: (row) => renderCancelledRecordInfo(row.grnNumber || "-", row) },
      { name: "PO Reference", value: ["poId", "poNumber"] },
      { name: "Supplier", value: ["supplier", "vendorName"] },
      { name: "Receipt Date", value: "receiptDate", render: (row) => formatDate(row.receiptDate) },
      { name: "GRN Status", value: "grnStatus", render: (row) => <Badge>{row.grnStatus || "Pending"}</Badge> },
    ],
  },
  "vendor-rfq": {
    label: "Vendor RFQ",
    url: "/inventory/rfq",
    searchFields: ["rfqNumber", "remarks"],
    columns: [
      { name: "RFQ Number", value: "rfqNumber", render: (row) => renderCancelledRecordInfo(row.rfqNumber || "-", row) },
      { name: "Date", value: "date", render: (row) => formatDate(row.date) },
      { name: "Status", value: "status", render: (row) => <Badge>{row.status === 1 ? "Active" : "Cancelled"}</Badge> },
    ],
  },
  "material-requisition": {
    label: "Material Requisition",
    url: "/inventory/material-requisition",
    searchFields: ["requisitionNumber", "department.name", "remarks"],
    columns: [
      { name: "Requisition Number", value: "requisitionNumber", render: (row) => renderCancelledRecordInfo(row.requisitionNumber || "-", row) },
      { name: "Date", value: "date", render: (row) => formatDate(row.date) },
      { name: "Department", value: ["department", "name"] },
      { name: "Status", value: "status", render: (row) => <Badge>{row.status === 1 ? "Active" : "Cancelled"}</Badge> },
    ],
  },
  "material-issue": {
    label: "Material Issue",
    url: "/inventory/material-issue",
    searchFields: ["issueNumber", "requisitionId.requisitionNumber", "remarks"],
    columns: [
      { name: "Issue Number", value: "issueNumber", render: (row) => renderCancelledRecordInfo(row.issueNumber || "-", row) },
      { name: "Date", value: "date", render: (row) => formatDate(row.date) },
      { name: "Requisition Ref", value: ["requisitionId", "requisitionNumber"] },
      { name: "Status", value: "status", render: (row) => <Badge>{row.status === 1 ? "Active" : "Cancelled"}</Badge> },
    ],
  },
  "stock-adjustment": {
    label: "Stock Adjustment",
    url: "/inventory/stock-adjustment",
    searchFields: ["adjustmentNumber", "reason", "remarks"],
    columns: [
      { name: "Adjustment Number", value: "adjustmentNumber", render: (row) => renderCancelledRecordInfo(row.adjustmentNumber || "-", row) },
      { name: "Date", value: "date", render: (row) => formatDate(row.date) },
      { name: "Reason", value: "reason" },
      { name: "Status", value: "status", render: (row) => <Badge>{row.status === 1 ? "Active" : "Cancelled"}</Badge> },
    ],
  },
  "jobwork-outward": {
    label: "Job Work Outward",
    url: "/inventory/job-work-outward",
    searchFields: ["outwardNumber", "vendor.vendorName", "vendorName", "remarks"],
    columns: [
      { name: "Outward Number", value: "outwardNumber", render: (row) => renderCancelledRecordInfo(row.outwardNumber || "-", row) },
      { name: "Date", value: "date", render: (row) => formatDate(row.date) },
      { name: "Vendor", value: ["vendor", "vendorName"] },
    ],
  },
  "jobwork-inward": {
    label: "Job Work Inward",
    url: "/inventory/job-work-inward",
    searchFields: ["inwardNumber", "vendor.vendorName", "vendorName", "remarks"],
    columns: [
      { name: "Inward Number", value: "inwardNumber", render: (row) => renderCancelledRecordInfo(row.inwardNumber || "-", row) },
      { name: "Date", value: "date", render: (row) => formatDate(row.date) },
      { name: "Vendor", value: ["vendor", "vendorName"] },
    ],
  },
  "purchase-return": {
    label: "Purchase Return",
    url: "/inventory/purchase-return",
    searchFields: ["returnNumber", "supplier.vendorName", "vendorName", "remarks"],
    columns: [
      { name: "Return Number", value: "returnNumber", render: (row) => renderCancelledRecordInfo(row.returnNumber || "-", row) },
      { name: "Date", value: "date", render: (row) => formatDate(row.date) },
      { name: "Supplier", value: ["supplier", "vendorName"] },
    ],
  },
  "debit-note": {
    label: "Debit Note",
    url: "/inventory/debit-note",
    searchFields: ["debitNoteNumber", "remarks"],
    columns: [
      { name: "Debit Note Number", value: "debitNoteNumber", render: (row) => renderCancelledRecordInfo(row.debitNoteNumber || "-", row) },
      { name: "Date", value: "date", render: (row) => formatDate(row.date) },
      { name: "Amount", value: "totalAmount" },
    ],
  },
  "client": {
    label: "Client",
    url: "/client",
    searchFields: ["clientName", "clientCode", "email", "phone"],
    columns: [
      { name: "Client Name", value: "clientName", render: (row) => renderCancelledRecordInfo(row.clientName || "-", row) },
      { name: "Client Code", value: "clientCode" },
      { name: "Email", value: "email" },
      { name: "Phone", value: "phone" },
    ],
  },
  "vendor": {
    label: "Vendor",
    url: "/vendor",
    searchFields: ["vendorName", "vendorCode", "email", "phone"],
    columns: [
      { name: "Vendor Name", value: "vendorName", render: (row) => renderCancelledRecordInfo(row.vendorName || "-", row) },
      { name: "Vendor Code", value: "vendorCode" },
      { name: "Email", value: "email" },
      { name: "Phone", value: "phone" },
    ],
  },
  "product": {
    label: "Product",
    url: "/product",
    searchFields: ["productName", "productCode", "client.clientName", "category.name"],
    columns: [
      { name: "Product Name", value: "productName", render: (row) => renderCancelledRecordInfo(row.productName || "-", row) },
      { name: "Product Code", value: "productCode" },
      { name: "Category", value: ["category", "name"] },
    ],
  },
  "department": {
    label: "Department",
    url: "/department",
    searchFields: ["departmentName", "departmentCode", "name"],
    columns: [
      { name: "Department Name", value: "departmentName", render: (row) => renderCancelledRecordInfo(row.departmentName || "-", row) },
      { name: "Department Code", value: "departmentCode" },
    ],
  },
  "machine": {
    label: "Machine",
    url: "/machine",
    searchFields: ["machineName", "machineCode", "machineIdentifier"],
    columns: [
      { name: "Machine Name", value: "machineName", render: (row) => renderCancelledRecordInfo(row.machineName || "-", row) },
      { name: "Machine Code", value: "machineCode" },
    ],
  },
  "paper": {
    label: "Paper",
    url: "/paper",
    searchFields: ["name", "quality", "mill"],
    columns: [
      { name: "Paper Name", value: "name", render: (row) => renderCancelledRecordInfo(row.name || "-", row) },
    ],
  },
  "category": {
    label: "Category",
    url: "/category",
    searchFields: ["name", "code"],
    columns: [
      { name: "Category Name", value: "name", render: (row) => renderCancelledRecordInfo(row.name || "-", row) },
      { name: "Category Code", value: "code" },
    ],
  },
  "paper-type": {
    label: "Paper Type",
    url: "/paper-type",
    searchFields: ["name", "code"],
    columns: [
      { name: "Paper Type Name", value: "name", render: (row) => renderCancelledRecordInfo(row.name || "-", row) },
      { name: "Paper Type Code", value: "code" },
    ],
  },
  "supplier": {
    label: "Supplier",
    url: "/supplier",
    searchFields: ["supplierName", "supplierCode", "email", "phone"],
    columns: [
      { name: "Supplier Name", value: "supplierName", render: (row) => renderCancelledRecordInfo(row.supplierName || "-", row) },
      { name: "Supplier Code", value: "supplierCode" },
    ],
  },
  "ink-and-chemical": {
    label: "Ink & Chemical",
    url: "/ink-and-chemical",
    searchFields: ["name", "code", "materialName", "itemCode"],
    columns: [
      { name: "Name", value: "name", render: (row) => renderCancelledRecordInfo(row.name || "-", row) },
      { name: "Code", value: "code" },
    ],
  },
  "offset-die": {
    label: "Offset Die",
    url: "/offset-die",
    searchFields: ["name", "code", "toolCode", "toolName"],
    columns: [
      { name: "Name", value: "name", render: (row) => renderCancelledRecordInfo(row.name || "-", row) },
      { name: "Code", value: "code" },
    ],
  },
  "foils-block": {
    label: "Foils Block",
    url: "/foils-block",
    searchFields: ["name", "code", "toolCode", "toolName"],
    columns: [
      { name: "Name", value: "name", render: (row) => renderCancelledRecordInfo(row.name || "-", row) },
      { name: "Code", value: "code" },
    ],
  },
  "emboss-block": {
    label: "Emboss Block",
    url: "/emboss-block",
    searchFields: ["name", "code", "toolCode", "toolName"],
    columns: [
      { name: "Name", value: "name", render: (row) => renderCancelledRecordInfo(row.name || "-", row) },
      { name: "Code", value: "code" },
    ],
  },
  "designation": {
    label: "Designation",
    url: "/designation",
    searchFields: ["designationName", "name"],
    columns: [
      { name: "Designation Name", value: "designationName", render: (row) => renderCancelledRecordInfo(row.designationName || "-", row) },
    ],
  },
  "user": {
    label: "User",
    url: "/user",
    searchFields: ["name", "userName", "email"],
    columns: [
      { name: "Name", value: "name", render: (row) => renderCancelledRecordInfo(row.name || row.userName || "-", row) },
      { name: "Email", value: "email" },
    ],
  },
  "role": {
    label: "Role",
    url: "/role",
    searchFields: ["roleName"],
    columns: [
      { name: "Role Name", value: "roleName", render: (row) => renderCancelledRecordInfo(row.roleName || "-", row) },
    ],
  },
  "permission": {
    label: "Permission",
    url: "/permission",
    searchFields: ["permissionName"],
    columns: [
      { name: "Permission Name", value: "permissionName", render: (row) => renderCancelledRecordInfo(row.permissionName || "-", row) },
    ],
  },
  "sales-order-booking": {
    label: "Sales Order Booking",
    url: "/sales-order-booking",
    searchFields: ["sobNo", "orderNo", "poNo", "client.clientName", "clientName", "product.productName", "productName", "category.name"],
    columns: [
      { name: "SOB No", value: "sobNo", render: (row) => renderCancelledRecordInfo(row.sobNo, row) },
      { name: "Order No", value: "orderNo" },
      { name: "Date", value: "date", render: (row) => formatDate(row.date) },
      { name: "Client", value: ["client", "clientName"] },
      { name: "Product", value: ["product", "productName"] },
      { name: "Category", value: ["category", "name"] },
      { name: "Quantity", value: "totalQuantity" },
      {
        name: "SOB Status",
        value: "salesOrderBookingStatus",
        render: (row) => {
          let color = "";
          switch (row.salesOrderBookingStatus?.toLowerCase()) {
            case "pending":
              color = "#FFA800";
              break;
            case "complete":
              color = "#1BC5BD";
              break;
            case "done":
              color = "#0073e9";
              break;
            default:
              color = "#6c757d";
          }
          return (
            <span style={{ color, fontWeight: 500 }}>
              {capitalizeStatus(row.salesOrderBookingStatus)}
            </span>
          );
        },
      },
    ],
  },
  "art-work": {
    label: "Art Work",
    url: "/art-work",
    searchFields: ["artWorkNumber", "artWorkNo", "sobNo", "client.clientName", "clientName", "product.productName", "productName", "category.name", "cancelReason", "salesOrderBookingId.artWorkNumber", "salesOrderBookingId.sobNo"],
    columns: [
      { name: "Art Work No", render: (row) => renderCancelledRecordInfo(row.artWorkNumber || "-", row) },
      { name: "Sob No", value: "sobNo" },
      { name: "Date", value: "date", render: (row) => formatDate(row.date) },
      { name: "Client", value: ["client", "clientName"] },
      { name: "Product", value: ["product", "productName"] },
      { name: "Category", value: ["category", "name"] },
      { name: "Quantity", value: "totalQuantity" },
      {
        name: "Art Work Status",
        value: "artWorkStatus",
        render: (row) => {
          let content = capitalizeStatus(row.artWorkStatus) || "-";
          let bg = "#6c757d"; // default gray

          switch (row.artWorkStatus?.toLowerCase()) {
            case "approved":
              bg = "#1BC5BD"; // green
              break;
            case "pending":
              bg = "#FFA800";
              break;
            case "approval_pending":
              bg = "#9857FF";
              break;
            case "correction_required":
            case "need_correction":
            case "rejected":
              bg = "#E53E3E"; // red
              break;
            case "done":
            case "complete":
              bg = "#0073e9"; // blue
              break;
            default:
              bg = "#6c757d";
          }

          return (
            <Flex justify="flex-start" align="center" w="100%">
              <Tag size="sm" variant="solid" bg={bg} color="white">
                {content}
              </Tag>
            </Flex>
          );
        },
      },
      {
        name: "Cancellation Reason",
        value: "cancelReason",
        render: (row) => (
          <Text fontSize="xs" fontWeight="500" color="gray.700">
            {row.cancelReason || row.cancellationReason || "-"}
          </Text>
        ),
      },
    ],
  },
  "job-sheet-preparation": {
    label: "Job Sheet Preparation",
    url: "/job-sheet-preparation",
    searchFields: ["jobCardNo", "artWorkDetails.sobNo", "artWorkDetails.productName", "artWorkDetails.artWorkNo", "artWorkDetails.artWorkNumber", "category.name", "paperType.name"],
    columns: [
      { name: "Job Card No", value: "jobCardNo", render: (row) => renderCancelledRecordInfo(row.jobCardNo || "-", row) },
      {
        name: "SOB ID",
        value: (row) => {
          const details = row.artWorkDetails || [];
          const sobNos = [...new Set(details.map((d) => d.sobNo).filter(Boolean))];
          return sobNos.join(", ") || "-";
        },
      },
      {
        name: "Category",
        value: "category.name",
        render: (row) => row.category?.name || "-",
      },
      {
        name: "Paper",
        value: "paperType.name",
        render: (row) =>
          row.paperType?.name ||
          (row.paperTypes?.length ? row.paperTypes.map((pt) => pt.name).join(", ") : "-"),
      },
      {
        name: "GSM",
        value: "gsm",
        render: (row) => {
          const details = row.artWorkDetails || [];
          const gsms = [...new Set(details.map((d) => d.gsm).filter(Boolean))];
          return gsms.length > 0 ? gsms.join(", ") : "-";
        },
      },
      {
        name: "Artwork Status",
        value: (row) => {
          const details =
            Array.isArray(row.artWork) && typeof row.artWork[0] === "object"
              ? row.artWork
              : row.artWorkDetails || [];
          const total = details.length || 0;
          const readyCount = details.filter((aw) => isApprovedArtwork(aw.artWorkStatus)).length || 0;
          return `${readyCount}/${total}`;
        },
      },
      {
        name: "Job Sheet Status",
        value: "jobSheetStatus",
        render: (row) => {
          let color = "";
          const s = (row.jobSheetStatus || "pending").toLowerCase();
          switch (s) {
            case "pending":
              color = "#FFA800";
              break;
            case "complete":
              color = "#1BC5BD";
              break;
            default:
              color = "#6c757d";
          }
          return (
            <span style={{ color, fontSize: "11px", fontWeight: 600 }}>
              {s.toUpperCase()}
            </span>
          );
        },
      },
      {
        name: "Job Card Flag",
        value: "jobCardFlag",
        render: (row) => {
          let color = "";
          const s = (row.jobCardFlag || "pending").toLowerCase();
          switch (s) {
            case "pending":
              color = "#FFA800";
              break;
            case "done":
              color = "#1BC5BD";
              break;
            default:
              color = "#6c757d";
          }
          return (
            <span style={{ color, fontSize: "11px", fontWeight: 600 }}>
              {s.toUpperCase()}
            </span>
          );
        },
      },
    ],
  },
  "job-card-generate": {
    label: "Job Card Scheduling",
    url: "/job-card-generate",
    join: "jobCardNo,category,paperType,updatedBy",
    searchFields: ["jobCardNo.jobCardNo", "artWorkDetails.sobNo", "artWorkDetails.productName", "category.name", "paperType.name"],
    columns: [
      {
        name: "Jobcard Number",
        value: ["jobCardNo", "jobCardNo"],
        render: (row) => renderCancelledRecordInfo(row.jobCardNo?.jobCardNo || "-", row),
      },
      {
        name: "SOB ID",
        value: (row) => {
          const details = row.artWorkDetails || [];
          const sobNos = [...new Set(details.map((d) => d.sobNo).filter(Boolean))];
          return sobNos.join(", ") || "-";
        },
      },
      { name: "Category", value: ["category", "name"] },
      { name: "Paper Type", value: ["paperType", "name"] },
      { name: "Date", value: "date", render: (row) => formatDate(row.date) },
      {
        name: "Job Card Status",
        value: "jobCardStatus",
        render: (row) => {
          const s = (row.jobCardStatus || "pending").toLowerCase();
          const color = s === "complete" ? "green" : "orange";
          return (
            <Badge colorScheme={color} variant="subtle" fontSize="10px" px={2} py={0.5} borderRadius="full">
              {capitalizeStatus(s)}
            </Badge>
          );
        },
      },
    ],
  },
  "die-drawing": {
    label: "Die Drawing",
    url: "/die-drawing",
    join: "jobCardNo,updatedBy",
    searchFields: ["jobCardNo.jobCardNo", "jobCardNo.artWorkDetails.sobNo", "jobCardNo.artWork.salesOrderBookingId.sobNo", "reference"],
    columns: [
      { name: "JOB CARD NO", value: ["jobCardNo", "jobCardNo"], render: (row) => renderCancelledRecordInfo(row.jobCardNo?.jobCardNo || row.jobCardNo || "-", row) },
      {
        name: "SOB ID",
        render: (row) => getSobIdDisplayForDieDrawing(row.jobCardNo),
      },
      {
        name: "Reference ID",
        value: "reference",
        render: (row) => {
          if (
            row.reference &&
            row.reference !== "JobSheetPreparation" &&
            row.reference !== "JobSheetComplete"
          ) {
            return row.reference;
          }
          return "-";
        },
      },
      { name: "PAPER SIZE", value: ["jobCardNo", "jobPaperSize"] },
      {
        name: "Sent Date",
        value: "sendingDate",
        render: (row) => formatDate(row.sendingDate) || "-",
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
        },
      },
      {
        name: "Die Drawing Status",
        value: "dieDrawingStatus",
        render: (row) => {
          let statusVal = row.dieDrawingStatus;
          if (!statusVal || statusVal.toLowerCase() === "cancelled") {
            statusVal = row.previousStatus || "pending";
          }
          let color = "";
          const s = statusVal.toLowerCase();
          if (s === "pending") {
            color = "#FFA800";
          } else if (s === "complete" || s === "done") {
            color = "#1BC5BD";
          } else if (s.startsWith("sent")) {
            color = "#0073e9";
          } else {
            color = "#6c757d";
          }
          return (
            <span
              style={{
                color,
                fontSize: "11px",
                fontWeight: 500,
              }}
            >
              {capitalizeStatus(statusVal)}
            </span>
          );
        },
      },
    ],
  },
  "foils": {
    label: "Foils",
    url: "/foils",
    join: "productId,artWorkId,jobCardNo,jobCardNos,vendorName,selectedFoilIds,updatedBy",
    searchFields: ["jobCardNo.jobCardNo", "artWorkId.artWorkNumber", "artWorkId.artWorkNo", "artWorkId.sobNo", "artWorkId.poNo", "productId.productName", "artWorkId.salesOrderBookingId.sobNo", "jobCardNos.jobCardNo", "selectedFoilIds.sobNo", "selectedFoilIds.productName"],
    columns: [
      {
        name: "Job Card No",
        render: (row) => {
          const draftItems = getDraftItems(row);
          if (draftItems && draftItems.length > 1) {
            const renderContent = (
              <div style={{ display: "flex", flexDirection: "column", gap: "6px" }}>
                {draftItems.map((item, idx) => (
                  <div key={idx} style={{ minHeight: "22px", display: "flex", alignItems: "center" }}>
                    {item.jobCardNo}
                  </div>
                ))}
              </div>
            );
            return renderCancelledRecordInfo(renderContent, row);
          }
          const jcNo = (draftItems?.[0]?.jobCardNo && draftItems[0].jobCardNo !== "-") ? draftItems[0].jobCardNo : extractJobCardNo(null, row);
          return renderCancelledRecordInfo(jcNo, row);
        },
      },
      {
        name: "SOB ID",
        render: (row) => {
          const draftItems = getDraftItems(row);
          if (draftItems && draftItems.length > 1) {
            return (
              <div style={{ display: "flex", flexDirection: "column", gap: "6px" }}>
                {draftItems.map((item, idx) => (
                  <div key={idx} style={{ minHeight: "22px", display: "flex", alignItems: "center" }}>
                    <span
                      style={{
                        display: "inline-block",
                        padding: "2px 8px",
                        borderRadius: "12px",
                        fontSize: "0.75rem",
                        fontWeight: 500,
                        backgroundColor: "#f3e8ff",
                        color: "#7e22ce",
                        whiteSpace: "nowrap",
                      }}
                    >
                      {item.sobNo}
                    </span>
                  </div>
                ))}
              </div>
            );
          }
          const sobDisplay = draftItems?.[0]?.sobNo || row.sobNo || row.artWorkId?.sobNo || "-";
          return (
            <span
              style={{
                display: "inline-block",
                padding: "2px 8px",
                borderRadius: "12px",
                fontSize: "0.75rem",
                fontWeight: 500,
                backgroundColor: "#f3e8ff",
                color: "#7e22ce",
                whiteSpace: "nowrap",
              }}
            >
              {sobDisplay}
            </span>
          );
        },
      },
      {
        name: "Reference ID",
        render: (row) => {
          const draftItems = getDraftItems(row);
          if (draftItems && draftItems.length > 1) {
            return (
              <div style={{ display: "flex", flexDirection: "column", gap: "6px" }}>
                {draftItems.map((item, idx) => (
                  <div key={idx} style={{ minHeight: "22px", display: "flex", alignItems: "center" }}>
                    {item.reference || "-"}
                  </div>
                ))}
              </div>
            );
          }
          const ref = draftItems?.[0]?.reference || row.referenceId || row.referenceFront || row.referenceBack || row.reference;
          if (ref && ref !== "JobSheetPreparation" && ref !== "JobSheetComplete") return ref;
          return "-";
        },
      },
      {
        name: "PO No",
        value: ["artWorkId", "poNo"],
        render: (row) => row.artWorkId?.poNo || "-",
      },
      { name: "Date", value: "date", render: (row) => formatDate(row.date) || "-" },
      {
        name: "Product",
        render: (row) => {
          const draftItems = getDraftItems(row);
          if (draftItems && draftItems.length > 1) {
            return (
              <div style={{ display: "flex", flexDirection: "column", gap: "6px" }}>
                {draftItems.map((item, idx) => (
                  <div key={idx} style={{ minHeight: "22px", display: "flex", alignItems: "center" }}>
                    {item.productName}
                  </div>
                ))}
              </div>
            );
          }
          return draftItems?.[0]?.productName || row.productName || row.productId?.productName || row.artWorkId?.productName || "-";
        },
      },
      {
        name: "Foils Status",
        value: "foilsStatus",
        render: (row) => {
          let color = "";
          const s = (row.previousStatus || row.foilsStatus || "pending").toLowerCase();
          switch (s) {
            case "pending":
            case "cancelled":
              color = "#FFA800";
              break;
            case "draft":
              color = "#7F56D9";
              break;
            case "complete":
            case "completed":
              color = "#1BC5BD";
              break;
            default:
              color = "#718096";
          }
          const displayStatus = s === "cancelled" ? "PENDING" : s.toUpperCase();
          return (
            <span style={{ color, fontSize: "11px", fontWeight: 600 }}>
              {displayStatus}
            </span>
          );
        },
      },
    ],
  },
  "emboss": {
    label: "Emboss",
    url: "/emboss",
    join: "productId,artWorkId,jobCardNo,jobCardNos,vendorId,designerId,selectedEmbossIds,updatedBy",
    searchFields: ["jobCardNo.jobCardNo", "artWorkId.artWorkNumber", "artWorkId.artWorkNo", "artWorkId.sobNo", "artWorkId.poNo", "productId.productName", "artWorkId.salesOrderBookingId.sobNo", "jobCardNos.jobCardNo", "selectedEmbossIds.sobNo", "selectedEmbossIds.productName"],
    columns: [
      {
        name: "Job Card No",
        render: (row) => {
          const draftItems = getDraftItems(row);
          if (draftItems && draftItems.length > 1) {
            const renderContent = (
              <div style={{ display: "flex", flexDirection: "column", gap: "6px" }}>
                {draftItems.map((item, idx) => (
                  <div key={idx} style={{ minHeight: "22px", display: "flex", alignItems: "center" }}>
                    {item.jobCardNo}
                  </div>
                ))}
              </div>
            );
            return renderCancelledRecordInfo(renderContent, row);
          }
          const jcNo = (draftItems?.[0]?.jobCardNo && draftItems[0].jobCardNo !== "-") ? draftItems[0].jobCardNo : extractJobCardNo(null, row);
          return renderCancelledRecordInfo(jcNo, row);
        },
      },
      {
        name: "SOB ID",
        render: (row) => {
          const draftItems = getDraftItems(row);
          if (draftItems && draftItems.length > 1) {
            return (
              <div style={{ display: "flex", flexDirection: "column", gap: "6px" }}>
                {draftItems.map((item, idx) => (
                  <div key={idx} style={{ minHeight: "22px", display: "flex", alignItems: "center" }}>
                    <span
                      style={{
                        display: "inline-block",
                        padding: "2px 8px",
                        borderRadius: "12px",
                        fontSize: "0.75rem",
                        fontWeight: 500,
                        backgroundColor: "#f3e8ff",
                        color: "#7e22ce",
                        whiteSpace: "nowrap",
                      }}
                    >
                      {item.sobNo}
                    </span>
                  </div>
                ))}
              </div>
            );
          }
          const sobDisplay = draftItems?.[0]?.sobNo || row.sobNo || row.artWorkId?.sobNo || "-";
          return (
            <span
              style={{
                display: "inline-block",
                padding: "2px 8px",
                borderRadius: "12px",
                fontSize: "0.75rem",
                fontWeight: 500,
                backgroundColor: "#f3e8ff",
                color: "#7e22ce",
                whiteSpace: "nowrap",
              }}
            >
              {sobDisplay}
            </span>
          );
        },
      },
      {
        name: "Reference ID",
        render: (row) => {
          const draftItems = getDraftItems(row);
          if (draftItems && draftItems.length > 1) {
            return (
              <div style={{ display: "flex", flexDirection: "column", gap: "6px" }}>
                {draftItems.map((item, idx) => (
                  <div key={idx} style={{ minHeight: "22px", display: "flex", alignItems: "center" }}>
                    {item.reference || "-"}
                  </div>
                ))}
              </div>
            );
          }
          const ref = draftItems?.[0]?.reference || row.referenceId || row.referenceFront || row.referenceBack || row.reference;
          if (ref && ref !== "JobSheetPreparation" && ref !== "JobSheetComplete") return ref;
          return "-";
        },
      },
      {
        name: "PO No",
        value: ["artWorkId", "poNo"],
        render: (row) => row.artWorkId?.poNo || "-",
      },
      { name: "Date", value: "date", render: (row) => formatDate(row.date) || "-" },
      {
        name: "Product",
        render: (row) => {
          const draftItems = getDraftItems(row);
          if (draftItems && draftItems.length > 1) {
            return (
              <div style={{ display: "flex", flexDirection: "column", gap: "6px" }}>
                {draftItems.map((item, idx) => (
                  <div key={idx} style={{ minHeight: "22px", display: "flex", alignItems: "center" }}>
                    {item.productName}
                  </div>
                ))}
              </div>
            );
          }
          return draftItems?.[0]?.productName || row.productName || row.productId?.productName || row.artWorkId?.productName || "-";
        },
      },
      {
        name: "Emboss Type",
        render: (row) => {
          const renderEmbossType = (val) => {
             if (Array.isArray(val) && val.length > 0) {
               return val.join(", ");
             }
             if (typeof val === "string" && val.trim() !== "") {
               return val;
             }
             return "-";
          };

          const draftItems = getDraftItems(row);
          if (draftItems && draftItems.length > 1) {
            return (
              <div style={{ display: "flex", flexDirection: "column", gap: "6px" }}>
                {draftItems.map((item, idx) => (
                  <div key={idx} style={{ minHeight: "22px", display: "flex", alignItems: "center" }}>
                    {renderEmbossType(item.embossType)}
                  </div>
                ))}
              </div>
            );
          }
          return renderEmbossType(draftItems?.[0]?.embossType || row.embossType);
        },
      },
      {
        name: "Emboss Status",
        value: "embossStatus",
        render: (row) => {
          let color = "";
          const s = (row.previousStatus || row.embossStatus || "pending").toLowerCase();
          switch (s) {
            case "pending":
            case "cancelled":
              color = "#FFA800";
              break;
            case "draft":
              color = "#7F56D9";
              break;
            case "complete":
            case "completed":
              color = "#1BC5BD";
              break;
            default:
              color = "#718096";
          }
          const displayStatus = s === "cancelled" ? "PENDING" : s.toUpperCase();
          return (
            <span style={{ color, fontSize: "11px", fontWeight: 600 }}>
              {displayStatus}
            </span>
          );
        },
      },
    ],
  },
  "coating-plate": {
    label: "Coating Plate",
    url: "/coating-plate",
    join: "jobCardNo,updatedBy",
    searchFields: ["jobCardNo.jobCardNo", "jobCardNo.artWorkDetails.sobNo", "jobCardNo.artWorkDetails.productName"],
    columns: [
      { name: "Job Card No", value: ["jobCardNo", "jobCardNo"], render: (row) => renderCancelledRecordInfo(row.jobCardNo?.jobCardNo || row.jobCardNo || "-", row) },
      {
        name: "SOB ID",
        render: (row) => getCoatingPlateSobIdDisplay(row.jobCardNo, masterCoatings),
      },
      {
        name: "Extra Plates",
        value: "noOfExtraPlates",
        render: (row) => (row.extraPlate ? row.noOfExtraPlates : "-"),
      },
      {
        name: "Plate Size",
        render: (row) => {
          // Owner 2026-11-21: its machine by id (an older record by its name)
          const machineName = row.coatingPlateMachine;
          const machine = globalMachines.find((m) => row.coatingPlateMachineId && m._id === row.coatingPlateMachineId) || globalMachines.find(
            (m) => m.machineName === machineName || m.machineIdentifier === machineName
          );
          if (!machine) return "-";
          const len = machine.plateSizeLength || "";
          const wid = machine.plateSizeWidth || "";
          if (len && wid) return `${len} x ${wid}`;
          return len || wid || "-";
        },
      },
      {
        name: "Coating Plate Status",
        value: "coatingPlateStatus",
        render: (row) => {
          let statusVal = row.coatingPlateStatus;
          if (!statusVal || statusVal.toLowerCase() === "cancelled") {
            statusVal = row.previousStatus || "pending";
          }
          let color = "";
          const s = statusVal.toLowerCase();
          if (s === "pending") {
            color = "#FFA800";
          } else if (s === "complete" || s === "done") {
            color = "#1BC5BD";
          } else if (s.startsWith("sent")) {
            color = "#0073e9";
          } else {
            color = "#6c757d";
          }
          return (
            <span style={{ color, fontSize: "11px", fontWeight: 500 }}>
              {capitalizeStatus(statusVal)}
            </span>
          );
        },
      },
    ],
  },
  "printing-plate": {
    label: "Printing Plate",
    url: "/printing-plate",
    join: "jobCardNo,updatedBy",
    searchFields: ["jobCardNo.jobCardNo", "jobCardNo.artWorkDetails.sobNo", "jobCardNo.artWorkDetails.productName"],
    columns: [
      { name: "Job Card No", value: ["jobCardNo", "jobCardNo"], render: (row) => renderCancelledRecordInfo(row.jobCardNo?.jobCardNo || row.jobCardNo || "-", row) },
      {
        name: "SOB ID",
        render: (row) => getSobIdDisplay(row.jobCardNo),
      },
      {
        name: "Extra Plates",
        value: "noOfExtraPlates",
        render: (row) => (row.extraPlate ? row.noOfExtraPlates : "-"),
      },
      {
        name: "Plate Size",
        render: (row) => {
          // Owner 2026-11-21: its machine by id (an older record by its name)
          const machineName = row.printingPlateMachine;
          const machine = globalMachines.find((m) => row.printingPlateMachineId && m._id === row.printingPlateMachineId) || globalMachines.find(
            (m) => m.machineName === machineName || m.machineIdentifier === machineName
          );
          if (!machine) return "-";
          const len = machine.plateSizeLength || "";
          const wid = machine.plateSizeWidth || "";
          if (len && wid) return `${len} x ${wid}`;
          return len || wid || "-";
        },
      },
      { name: "Date", value: "date", render: (row) => formatDate(row.date) || "-" },
      {
        name: "Printing Plate Status",
        value: "printingPlateStatus",
        render: (row) => {
          let statusVal = row.printingPlateStatus;
          if (!statusVal || statusVal.toLowerCase() === "cancelled") {
            statusVal = row.previousStatus || "pending";
          }
          let color = "";
          const s = statusVal.toLowerCase();
          if (s === "pending") {
            color = "#FFA800";
          } else if (s === "complete" || s === "done") {
            color = "#1BC5BD";
          } else if (s.startsWith("sent")) {
            color = "#0073e9";
          } else {
            color = "#6c757d";
          }
          return (
            <span style={{ color, fontSize: "11px", fontWeight: 500 }}>
              {capitalizeStatus(statusVal)}
            </span>
          );
        },
      },
    ],
  },
};

let globalMachines = [];

export default function CancelledRecords() {
  masterCoatings = useMasterData().get("coatings");
  const { data: dropdowns = {} } = useMultipleDropdowns({
    machines: { endpoint: "/machine", params: { status: 1, limit: 500 } },
  });
  globalMachines = dropdowns.machines || [];

  const [selectedModule, setSelectedModule] = useState("order-received");
  const [query, setQuery] = useState("");
  const [reloadKey, setReloadKey] = useState(0);
  const [isRevoking, setIsRevoking] = useState(false);
  const toast = useToast();
  const { callApi } = useApiCall();
  const { user, isSuperAdmin } = useUser();


  // Modal State for Viewing Record details
  const [viewingRecord, setViewingRecord] = useState(null);

  // Confirmation Alert State
  const { isOpen, onOpen, onClose } = useDisclosure();
  const [selectedRow, setSelectedRow] = useState(null);
  const cancelRef = useRef();

  const triggerRevokeConfirm = React.useCallback((row) => {
    setSelectedRow(row);
    onOpen();
  }, [onOpen]);

  const handleModuleChange = (e) => {
    setSelectedModule(e.target.value);
    setQuery("");
    setReloadKey((prev) => prev + 1);
  };

  const currentConfig = MODULES_CONFIG[selectedModule];
  // Owner 2026-11-21: Revoke reopens a record through its own update, so its module's update right (never a role's name)
  const moduleUpdateRight = `${String(currentConfig?.url || "").replace(/^\//, "").replace(/-/g, "").toLowerCase()}_update`;
  const isAuthorizedToRevoke = !!isSuperAdmin || (user?.permissions || []).some((p) => String(p).toLowerCase() === moduleUpdateRight);

  // Dynamically append the "VIEW" and "ACTIONS" columns before the actions column
  const columnsWithView = React.useMemo(() => {
    if (!currentConfig) return [];
    const cols = [...currentConfig.columns];
    cols.push({
      name: "VIEW",
      render: (row) => (
        <Button
          colorScheme="blue"
          size="xs"
          fontSize="11px"
          fontWeight="600"
          h="26px"
          onClick={() => setViewingRecord(row)}
        >
          View
        </Button>
      ),
    });
    if (isAuthorizedToRevoke) {
      cols.push({
        name: "ACTIONS",
        render: (row) => (
          <Tooltip label={`Restore to ${currentConfig.label}`} hasArrow placement="top">
            <Button
              leftIcon={<RepeatIcon />}
              colorScheme="blue"
              bg="#275B9B"
              color="white"
              size="xs"
              fontSize="11px"
              fontWeight="600"
              h="24px"
              px={3}
              borderRadius="md"
              _hover={{ bg: "#1E477A" }}
              _active={{ bg: "#163559" }}
              onClick={() => triggerRevokeConfirm(row)}
            >
              Revoke
            </Button>
          </Tooltip>
        ),
      });
    }
    return cols;
  }, [currentConfig, isAuthorizedToRevoke, triggerRevokeConfirm]);

  const handleRevokeConfirm = async () => {
    if (isRevoking || !selectedRow || !selectedModule) return;
    const config = MODULES_CONFIG[selectedModule];
    if (!config) return;

    setIsRevoking(true);
    const requestBody = { status: 1, isRevoked: true };
    if (selectedModule === "foils") {
      requestBody.foilsStatus = (selectedRow.foilsStatus && selectedRow.foilsStatus !== "cancelled") ? selectedRow.foilsStatus : (selectedRow.previousStatus || "pending");
    } else if (selectedModule === "emboss") {
      requestBody.embossStatus = (selectedRow.embossStatus && selectedRow.embossStatus !== "cancelled") ? selectedRow.embossStatus : (selectedRow.previousStatus || "pending");
    } else if (selectedModule === "die-drawing") {
      requestBody.dieDrawingStatus = (selectedRow.dieDrawingStatus && selectedRow.dieDrawingStatus !== "cancelled") ? selectedRow.dieDrawingStatus : (selectedRow.previousStatus || "pending");
    } else if (selectedModule === "printing-plate") {
      requestBody.printingPlateStatus = (selectedRow.printingPlateStatus && selectedRow.printingPlateStatus !== "cancelled") ? selectedRow.printingPlateStatus : (selectedRow.previousStatus || "pending");
    } else if (selectedModule === "coating-plate") {
      requestBody.coatingPlateStatus = (selectedRow.coatingPlateStatus && selectedRow.coatingPlateStatus !== "cancelled") ? selectedRow.coatingPlateStatus : (selectedRow.previousStatus || "pending");
    } else if (selectedModule === "job-card-generate") {
      requestBody.jobCardStatus = (selectedRow.jobCardStatus && selectedRow.jobCardStatus !== "cancelled") ? selectedRow.jobCardStatus : (selectedRow.previousStatus || "pending");
    } else if (selectedModule === "art-work") {
      requestBody.artWorkStatus = (selectedRow.artWorkStatus && selectedRow.artWorkStatus !== "cancelled") ? selectedRow.artWorkStatus : (selectedRow.previousStatus || "pending");
    }

    try {
      const response = await callApi({
        url: `${serverUrl}${config.url}/${selectedRow._id}`,
        method: "PUT",
        body: JSON.stringify(requestBody),
        showSuccessToast: false,
      });

      if (response && response.status) {
        const toastId = "revoke-success-toast";
        if (!toast.isActive(toastId)) {
          toast({
            id: toastId,
            title: "Success",
            description: "Record restored successfully.",
            status: "success",
            duration: 3000,
            isClosable: true,
            position: "top-right",
          });
        }
        // Force ListingLayout reload to remove the restored row
        setReloadKey((prev) => prev + 1);
      } else {
        toast({
          title: "Error",
          description: response?.message || "Failed to restore record.",
          status: "error",
          duration: 3000,
          isClosable: true,
          position: "top-right",
        });
      }
    } catch (error) {
      console.error("Error restoring record:", error);
      toast({
        title: "Error",
        description: error.message || "Failed to restore record.",
        status: "error",
        duration: 3000,
        isClosable: true,
        position: "top-right",
      });
    } finally {
      setIsRevoking(false);
      onClose();
      setSelectedRow(null);
    }
  };

  const renderViewModal = () => {
    if (!viewingRecord) return null;

    const rawReason = viewingRecord.cancelReason || viewingRecord.reason || viewingRecord.editReasons || viewingRecord.cancellationReason;
    const cancelReason =
      rawReason && String(rawReason).trim() && String(rawReason).trim() !== "No reason provided"
        ? String(rawReason).trim()
        : "No reason specified";
    
    // Extract cancelled by details from populated updatedBy field
    const cancelledByUser = viewingRecord.updatedBy;
    const cancelledByName = cancelledByUser
      ? (cancelledByUser.name || cancelledByUser.userName || cancelledByUser.email)
      : "System / Unknown";
    
    const photoUrl = import.meta.env.VITE_PHOTO_URL;
    const avatarUrl = cancelledByUser?.profileImage 
      ? `${photoUrl}/${cancelledByUser.profileImage}` 
      : undefined;

    // Use 24-hour format: HH:mm instead of hh:mm A
    const cancelledAtStr = viewingRecord.updatedAt 
      ? new Date(viewingRecord.updatedAt).toLocaleString("en-IN", {
          day: "2-digit",
          month: "short",
          year: "numeric",
          hour: "2-digit",
          minute: "2-digit",
          hour12: false // 24-hour time format
        })
      : "-";

    return (
      <Modal isOpen={viewingRecord !== null} onClose={() => setViewingRecord(null)} isCentered size="md">
        <ModalOverlay />
        <ModalContent borderRadius="lg" overflow="hidden">
          <ModalHeader bg="red.50" color="red.700" fontWeight="bold" fontSize="md" py={4}>
            Cancellation Details
          </ModalHeader>
          <ModalCloseButton color="red.700" top="12px" />
          <ModalBody p={6}>
            <VStack align="stretch" spacing={5}>
              <Box>
                <Text fontSize="xs" color="gray.400" fontWeight="bold" textTransform="uppercase" letterSpacing="wider">
                  Reason
                </Text>
                <Text fontSize="sm" fontWeight="medium" color="gray.700" mt={1.5} whiteSpace="normal">
                  {cancelReason}
                </Text>
              </Box>
              
              <Box>
                <Text fontSize="xs" color="gray.400" fontWeight="bold" textTransform="uppercase" letterSpacing="wider" mb={2}>
                  Cancelled By
                </Text>
                <HStack spacing={3} bg="gray.50" p={3} borderRadius="md" borderWidth="1px" borderColor="gray.100">
                  <Avatar size="sm" src={avatarUrl} name={cancelledByName} />
                  <VStack align="flex-start" spacing={0.5}>
                    <Text fontSize="sm" fontWeight="semibold" color="gray.700">
                      {cancelledByName}
                    </Text>
                    <Text fontSize="xs" color="gray.400">
                      {cancelledByUser?.email || ""}
                    </Text>
                  </VStack>
                </HStack>
              </Box>
              
              <Box>
                <Text fontSize="xs" color="gray.400" fontWeight="bold" textTransform="uppercase" letterSpacing="wider">
                  Cancelled At
                </Text>
                <Text fontSize="sm" fontWeight="medium" color="gray.700" mt={1.5}>
                  {cancelledAtStr}
                </Text>
              </Box>
            </VStack>
          </ModalBody>
          <ModalFooter borderTopWidth="1px" borderColor="gray.100" py={3}>
            <Button onClick={() => setViewingRecord(null)} size="sm">
              Close
            </Button>
          </ModalFooter>
        </ModalContent>
      </Modal>
    );
  };

  const renderSelectModuleDropdown = () => (
    <Box w="220px">
      <Menu>
        <MenuButton
          as={Button}
          rightIcon={<ChevronDownIcon color="#275B9B" />}
          width="100%"
          textAlign="left"
          size="xs"
          h="26px"
          bg="white"
          border="1px solid"
          borderColor="#4C585B"
          fontSize="11px"
          fontWeight="600"
          color="gray.700"
          _hover={{ borderColor: "#275B9B", bg: "blue.50" }}
          _active={{ bg: "blue.50" }}
        >
          {selectedModule ? MODULES_CONFIG[selectedModule]?.label : "Select Module"}
        </MenuButton>
        <MenuList maxH="340px" overflowY="auto" zIndex={10} py={1} shadow="lg" borderColor="gray.200">
          <MenuItem
            onClick={() => handleModuleChange({ target: { value: "" } })}
            color="gray.500"
            fontSize="xs"
            fontWeight="500"
          >
            Select Module
          </MenuItem>
          <MenuDivider />

          {[
            {
              title: "Order Modules",
              items: ["order-received", "sales-order-booking"],
            },
            {
              title: "Production & Job Card",
              items: ["art-work", "job-sheet-preparation", "job-card-generate"],
            },
            {
              title: "Process Approval",
              items: ["die-drawing", "foils", "emboss", "coating-plate", "printing-plate"],
            },
            {
              title: "Master Modules",
              items: [
                "user",
                "department",
                "designation",
                "supplier",
                "vendor",
                "client",
                "product",
                "machine",
                "category",
                "paper-type",
              ],
            },
            {
              title: "Material Masters",
              items: [
                "paper",
                "ink-and-chemical",
                "offset-die",
                "foils-block",
                "emboss-block",
              ],
            },
            {
              title: "Roles & Permissions",
              items: ["role", "permission"],
            },
            {
              title: "Inventory Modules",
              items: [
                "purchase-order",
                "grn",
                "vendor-rfq",
                "material-requisition",
                "material-issue",
                "stock-adjustment",
                "jobwork-inward",
                "jobwork-outward",
                "purchase-return",
                "debit-note",
              ],
            },
          ].map((group, groupIdx) => (
            <React.Fragment key={groupIdx}>
              {groupIdx > 0 && <MenuDivider />}
              <MenuGroup
                title={group.title}
                color="#275B9B"
                fontSize="10px"
                fontWeight="800"
                textTransform="uppercase"
                letterSpacing="0.6px"
              >
                {group.items.map((key) => {
                  const cfg = MODULES_CONFIG[key];
                  if (!cfg) return null;
                  return (
                    <MenuItem
                      key={key}
                      onClick={() => handleModuleChange({ target: { value: key } })}
                      fontWeight={selectedModule === key ? "700" : "400"}
                      fontSize="xs"
                      pl={5}
                      color={selectedModule === key ? "#275B9B" : "gray.700"}
                      bg={selectedModule === key ? "blue.50" : "transparent"}
                      _hover={{ bg: "#275B9B", color: "white" }}
                    >
                      {cfg.label}
                    </MenuItem>
                  );
                })}
              </MenuGroup>
            </React.Fragment>
          ))}
        </MenuList>
      </Menu>
    </Box>
  );

  return (
    <>
      <Helmet>
        <title>Cancelled Records | Parthoffset</title>
      </Helmet>

      {selectedModule && currentConfig ? (
        <ListingLayout
          key={`${selectedModule}_${reloadKey}`}
          url={`${serverUrl}${currentConfig.url}${currentConfig.url.includes("?") ? "&" : "?"}join=${currentConfig.join || "updatedBy"}`}
          columns={columnsWithView}
          preFilters={{ status: { $ne: 1 } }} // Show all soft-deleted / cancelled records
          status="deleted"
          query={query}
          setQuery={setQuery}
          searchFields={currentConfig.searchFields || []}
          actionsShow={false}
          moduleName="CancelledRecords"
          extraButtonsRight={renderSelectModuleDropdown()}
        />
      ) : (
        <ListingLayout
          columns={[]}
          query={query}
          setQuery={setQuery}
          extraButtonsRight={renderSelectModuleDropdown()}
          showEmpty={true}
          actionsShow={false}
        />
      )}

      {/* Viewing Record Modal */}
      {renderViewModal()}

      {/* Confirmation Dialog */}
      <AlertDialog isOpen={isOpen} leastDestructiveRef={cancelRef} onClose={onClose} isCentered>
        <AlertDialogOverlay bg="blackAlpha.500" backdropFilter="blur(2px)">
          <AlertDialogContent borderRadius="xl" shadow="xl">
            <AlertDialogHeader fontSize="md" fontWeight="bold" borderBottom="1px solid" borderColor="gray.100" py={3} color="#275B9B">
              Restore Cancelled Record
            </AlertDialogHeader>

            <AlertDialogBody py={4} fontSize="xs" color="gray.700">
              Are you sure you want to restore this cancelled record? The record will be restored to{" "}
              <strong style={{ color: "#275B9B" }}>{currentConfig?.label}</strong>?
            </AlertDialogBody>

            <AlertDialogFooter borderTop="1px solid" borderColor="gray.100" py={2.5} bg="gray.50" borderBottomRadius="xl">
              <Button ref={cancelRef} onClick={onClose} size="xs" variant="outline">
                Cancel
              </Button>
              <Button
                colorScheme="blue"
                bg="#275B9B"
                color="white"
                onClick={handleRevokeConfirm}
                isLoading={isRevoking}
                isDisabled={isRevoking}
                ml={3}
                size="xs"
                fontWeight="600"
                _hover={{ bg: "#1E477A" }}
              >
                Yes, Restore
              </Button>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialogOverlay>
      </AlertDialog>
    </>
  );
}
