import { useState, useEffect } from "react";
import { useLocation } from "react-router-dom";
import { useUser } from "../../../Admin/context/UserContext";
import ListingLayout from "../../../Admin/layouts/ListingLayout";
import { Helmet } from "react-helmet";
import { formatDateForDisplay as formatDate } from "../../../utils/dateHelpers";
import {
  Flex,
  Box,
  Tr,
  Td,
  Modal,
  ModalOverlay,
  ModalContent,
  ModalHeader,
  ModalBody,
  ModalCloseButton,
} from "@chakra-ui/react";
import { BiPlus } from "react-icons/bi";
import CustomButton from "../../../shared/components/forms/CustomButton";
import EmbossForm from "./EmbossUpdateForm";
import { useMultipleDropdowns } from "../../../hooks/useDropdownData";
import { getApprovalDate } from "../utils/processApprovalHelpers";

const serverUrl = import.meta.env.VITE_SERVER_URL;

const StatusTabs = ({ activeTab, onTabChange }) => {
  const tabs = [
    { label: "Pending", value: "pending" },
    { label: "Draft", value: "draft" },
    { label: "Sent", value: "complete" },
  ];

  return (
    <Flex
      border="1px solid"
      borderColor="#E2E8F0"
      borderRadius="full"
      p="3px"
      bg="white"
      align="center"
      h="34px"
      w={{ base: "100%", md: "auto" }}
    >
      {tabs.map((tab) => {
        const isActive = activeTab === tab.value;
        const activeBg =
          tab.value === "complete"
            ? "linear-gradient(135deg, #1BC5BD 0%, #0BB783 100%)"
            : tab.value === "draft"
            ? "linear-gradient(135deg, #7F56D9 0%, #9E77ED 100%)"
            : "linear-gradient(135deg, #275B9B 0%, #38B2AC 100%)";

        return (
          <Box
            key={tab.value}
            onClick={() => onTabChange(tab.value)}
            px={{ base: 3, md: 5 }}
            h="100%"
            borderRadius="full"
            display="flex"
            alignItems="center"
            justifyContent="center"
            fontSize="xs"
            fontWeight="600"
            cursor="pointer"
            transition="all 0.2s ease"
            bg={isActive ? activeBg : "transparent"}
            color={isActive ? "white" : "#4A5568"}
            _hover={!isActive ? { color: "#2D3748", bg: "#F7FAFC" } : {}}
            textAlign="center"
          >
            {tab.label}
          </Box>
        );
      })}
    </Flex>
  );
};

const getProductUps = (row) => {
  const validVal = (v) => v !== undefined && v !== null && v !== "" && v !== 0 && v !== "0" && v !== "-";

  if (row?.mode === "repeat") {
    if (validVal(row?.upsEmboss)) return row.upsEmboss;
    if (validVal(row?.upsFoilsFront)) return row.upsFoilsFront;
    if (validVal(row?.upsFoilsBack)) return row.upsFoilsBack;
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
    if (Array.isArray(val.artWork) && val.artWork.length > 0) {
      for (const aw of val.artWork) {
        const cleaned = getCleanJcNo(aw?.jobCardNo);
        if (cleaned) return cleaned;
      }
    }
  }
  return null;
};

const getItemPoNo = (item, parentRow) => {
  if (!item) return "-";
  const art = typeof item.artWorkId === "object" && item.artWorkId !== null ? item.artWorkId : (typeof parentRow?.artWorkId === "object" ? parentRow.artWorkId : null);
  const jc = typeof item.jobCardNo === "object" && item.jobCardNo !== null ? item.jobCardNo : (typeof parentRow?.jobCardNo === "object" ? parentRow.jobCardNo : null);
  
  const po = item.poNo ||
    art?.poNo ||
    art?.salesOrderBookingId?.poNo ||
    jc?.artWorkDetails?.[0]?.poNo ||
    jc?.artWorkDetails?.[0]?.artWorkId?.poNo ||
    parentRow?.poNo ||
    parentRow?.artWorkId?.poNo ||
    "-";
  return po && po !== "" ? po : "-";
};

export default function Emboss() {
  const { permission, user, isSuperAdmin } = useUser();
  const location = useLocation();

  const resolveTab = (t) => {
    if (!t) return "pending";
    const lower = String(t).toLowerCase();
    if (lower === "complete" || lower === "completed" || lower === "sent") return "complete";
    if (lower === "draft") return "draft";
    return "pending";
  };

  const [activeTab, setActiveTab] = useState(resolveTab(location.state?.activeTab));

  useEffect(() => {
    if (location.state?.activeTab) {
      setActiveTab(resolveTab(location.state.activeTab));
    }
  }, [location.state?.activeTab]);
  const [reload, setReload] = useState(0);
  const [query, setQuery] = useState("");
  const [filters, setFilters] = useState([{ columnName: "", searchType: "", searchValue: "" }]);
  const [isCreateModalOpen, setIsCreateModalOpen] = useState(false);

  const { data: dropdowns } = useMultipleDropdowns({
    allUsers: { endpoint: "/user/dropdown", params: {} },
    vendors: { endpoint: "/vendor/dropdown", params: {} },
  });
  const allUsers = dropdowns?.allUsers || [];
  const vendors = dropdowns?.vendors || [];

  const getDesignerName = (d, fallbackObj) => {
    // Only the entry's designer: a Repeat entry has none ("-"); userId / createdBy / updatedBy are who sent or edited it,
    // shown here as the designer before (reported 2026-11-02)
    const val = d || fallbackObj?.designerName || fallbackObj?.designerId;
    if (!val) return "-";
    if (typeof val === "object") {
      return val.name || val.userName || val.username || "-";
    }
    const found = allUsers.find((u) => String(u._id) === String(val));
    if (found) return found.name || found.userName || found.username || val;
    return val;
  };

  const getVendorName = (v, label, fallbackObj) => {
    const isPending = activeTab === "pending" || (fallbackObj?.foilsStatus || fallbackObj?.embossStatus || "").toLowerCase() === "pending";
    if (isPending) return "-";
    if (label) return label;
    const val = v || fallbackObj?.vendorName || fallbackObj?.vendorId || fallbackObj?.vendor;
    if (!val) return "-";
    if (typeof val === "object") {
      return val.vendorName || val.name || "-";
    }
    const found = vendors.find((vend) => String(vend._id) === String(val));
    if (found) return found.vendorName || found.name || val;
    return val;
  };

  const preFilters =
    activeTab === "pending"
      ? { $or: [{ embossStatus: "pending" }, { embossStatus: null }, { embossStatus: "" }, { embossStatus: { $exists: false } }], status: 1 }
      : { embossStatus: activeTab, status: 1 };

  const renderExpandedRow = (row) => {
    const vendorName = getVendorName(row.vendorName || row.vendorId, row.vendorLabel, row);
    const designerName = getDesignerName(row.designerName, row);
    const draftItems = getDraftItems(row);

    if (draftItems && draftItems.length > 0) {
      return (
        <>
          <Tr bg="gray.100">
            <Td borderLeft="3px solid #38B2AC" borderBottom="none"></Td>
            <Td color="gray.700" fontSize="10px" textTransform="uppercase" fontStyle="italic" fontWeight="bold" borderBottom="none" py={1} px={2}>JOB CARD NO</Td>
            <Td color="gray.700" fontSize="10px" textTransform="uppercase" fontStyle="italic" fontWeight="bold" borderBottom="none" py={1} px={2}>SOB ID</Td>
            <Td color="gray.700" fontSize="10px" textTransform="uppercase" fontStyle="italic" fontWeight="bold" borderBottom="none" py={1} px={2}>UPS</Td>
            <Td color="gray.700" fontSize="10px" textTransform="uppercase" fontStyle="italic" fontWeight="bold" borderBottom="none" py={1} px={2}>VENDOR NAME</Td>
            <Td color="gray.700" fontSize="10px" textTransform="uppercase" fontStyle="italic" fontWeight="bold" borderBottom="none" py={1} px={2}>DESIGNER NAME</Td>
            <Td color="gray.700" fontSize="10px" textTransform="uppercase" fontStyle="italic" fontWeight="bold" borderBottom="none" py={1} px={2}>PRODUCT NAME</Td>
            <Td colSpan={4} borderBottom="none"></Td>
          </Tr>
          {draftItems.map((item, idx) => {
            const itemVendor = getVendorName(item.vendorName || item.vendorId || row.vendorName || row.vendorId, item.vendorLabel || row.vendorLabel, row);
            const itemDesigner = getDesignerName(item.designerName || row.designerName, row);
            return (
              <Tr key={idx} bg="gray.50" _hover={{ bg: "gray.100" }}>
                <Td borderLeft="3px solid #38B2AC" borderBottom="none"></Td>
                <Td py={1} px={2} fontSize="12px" color="black" borderBottom="none">{item.jobCardNo}</Td>
                <Td py={1} px={2} fontSize="12px" color="black" borderBottom="none">{item.sobNo}</Td>
                <Td py={1} px={2} fontSize="12px" color="black" borderBottom="none">{item.ups || getProductUps(row)}</Td>
                <Td py={1} px={2} fontSize="12px" color="black" borderBottom="none">{itemVendor}</Td>
                <Td py={1} px={2} fontSize="12px" color="black" borderBottom="none">{itemDesigner}</Td>
                <Td py={1} px={2} fontSize="12px" color="black" borderBottom="none">{item.productName}</Td>
                <Td colSpan={4} borderBottom="none"></Td>
              </Tr>
            );
          })}
        </>
      );
    }

    const sobNo =
      (row.sobNo && row.sobNo !== "-") ? row.sobNo :
      (row.artWorkId?.sobNo ||
      row.artWorkId?.salesOrderBookingId?.sobNo ||
      row.jobCardNo?.artWorkDetails?.[0]?.sobNo ||
      "-");
    const productName =
      row.productId?.productName ||
      row.productName ||
      row.artWorkId?.productName ||
      row.artWorkId?.product?.productName ||
      row.artWorkId?.productId?.productName ||
      "-";
    const jobCardNoStr =
      getCleanJcNo(row.jobCardNo) ||
      (typeof row.jobCardNo === "string" && row.jobCardNo.length < 20 ? row.jobCardNo : null) ||
      row.pendingJobCardNo ||
      row.jobCardNumber ||
      "-";
    const upsVal = getProductUps(row);

    return (
      <>
        <Tr bg="gray.100">
          <Td borderLeft="3px solid #38B2AC" borderBottom="none"></Td>
          <Td color="gray.700" fontSize="10px" textTransform="uppercase" fontStyle="italic" fontWeight="bold" borderBottom="none" py={1} px={2}>JOB CARD NO</Td>
          <Td color="gray.700" fontSize="10px" textTransform="uppercase" fontStyle="italic" fontWeight="bold" borderBottom="none" py={1} px={2}>SOB ID</Td>
          <Td color="gray.700" fontSize="10px" textTransform="uppercase" fontStyle="italic" fontWeight="bold" borderBottom="none" py={1} px={2}>UPS</Td>
          <Td color="gray.700" fontSize="10px" textTransform="uppercase" fontStyle="italic" fontWeight="bold" borderBottom="none" py={1} px={2}>VENDOR NAME</Td>
          <Td color="gray.700" fontSize="10px" textTransform="uppercase" fontStyle="italic" fontWeight="bold" borderBottom="none" py={1} px={2}>DESIGNER NAME</Td>
          <Td color="gray.700" fontSize="10px" textTransform="uppercase" fontStyle="italic" fontWeight="bold" borderBottom="none" py={1} px={2}>PRODUCT NAME</Td>
          <Td colSpan={4} borderBottom="none"></Td>
        </Tr>
        <Tr bg="gray.50" _hover={{ bg: "gray.100" }}>
          <Td borderLeft="3px solid #38B2AC" borderBottom="none"></Td>
          <Td py={1} px={2} fontSize="12px" color="black" borderBottom="none">{jobCardNoStr}</Td>
          <Td py={1} px={2} fontSize="12px" color="black" borderBottom="none">{sobNo}</Td>
          <Td py={1} px={2} fontSize="12px" color="black" borderBottom="none">{upsVal}</Td>
          <Td py={1} px={2} fontSize="12px" color="black" borderBottom="none">{vendorName}</Td>
          <Td py={1} px={2} fontSize="12px" color="black" borderBottom="none">{designerName}</Td>
          <Td py={1} px={2} fontSize="12px" color="black" borderBottom="none">{productName}</Td>
          <Td colSpan={4} borderBottom="none"></Td>
        </Tr>
      </>
    );
  };

  const getDraftItems = (row) => {
    const isPending = activeTab === "pending" || (row.foilsStatus || row.embossStatus || "").toLowerCase() === "pending";
    if (isPending) return null;
    const rawItems = !isPending && Array.isArray(row.selectedEmbossIds) && row.selectedEmbossIds.length > 0
      ? row.selectedEmbossIds
      : (!isPending && Array.isArray(row.selectedFoilIds) && row.selectedFoilIds.length > 0 ? row.selectedFoilIds : []);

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

    if (items.length > 0) {
      // Shared fallbacks across all sibling items or parent row
      const sharedJcObj = items.find((i) => i && typeof i.jobCardNo === "object" && i.jobCardNo !== null && i.jobCardNo.jobCardNo)?.jobCardNo ||
        (typeof row.jobCardNo === "object" && row.jobCardNo !== null ? row.jobCardNo : null);

      const sharedJcNo = getCleanJcNo(sharedJcObj) || getCleanJcNo(row.jobCardNo) ||
        (Array.isArray(row.jobCardNos) && row.jobCardNos.length > 0 ? getCleanJcNo(row.jobCardNos[0]) : null);

      const sharedProdName = items.find((i) =>
        i && typeof i === "object" && (
          i.productName ||
          i.productId?.productName ||
          i.artWorkId?.product?.productName ||
          i.artWorkId?.productId?.productName
        )
      )?.artWorkId?.product?.productName ||
      items.find((i) => i?.productId?.productName)?.productId?.productName ||
      sharedJcObj?.artWorkDetails?.[0]?.productName ||
      sharedJcObj?.artWorkDetails?.[0]?.productId?.productName ||
      (typeof row.productId === "object" ? row.productId?.productName : null);

      const list = [];
      items.forEach((item, idx) => {
        if (!item) return;
        const itemObj = (typeof item === "object" && item !== null) ? item : {};
        const jcObj = (typeof itemObj.jobCardNo === "object" && itemObj.jobCardNo !== null)
          ? itemObj.jobCardNo
          : ((typeof row.jobCardNo === "object" && row.jobCardNo !== null) ? row.jobCardNo : (sharedJcObj || {}));

        const pluralJc = (Array.isArray(itemObj.jobCardNos) && itemObj.jobCardNos.length > 0 ? itemObj.jobCardNos : (Array.isArray(row.jobCardNos) && row.jobCardNos.length > 0 ? row.jobCardNos : []));
        const pluralJcStr = pluralJc.map(j => getCleanJcNo(j)).filter(Boolean).join(", ");

        const jcName = getCleanJcNo(itemObj.jobCardNo) ||
          getCleanJcNo(jcObj) ||
          getCleanJcNo(row.jobCardNo) ||
          (pluralJcStr || null) ||
          sharedJcNo ||
          "-";

        const art = (typeof itemObj.artWorkId === "object" && itemObj.artWorkId !== null) ? itemObj.artWorkId : ((typeof row.artWorkId === "object" && row.artWorkId !== null) ? row.artWorkId : null);
        const prod = (typeof itemObj.productId === "object" && itemObj.productId !== null) ? itemObj.productId : ((typeof row.productId === "object" && row.productId !== null) ? row.productId : null);

        let sobNo = art?.sobNo || art?.salesOrderBookingId?.sobNo || itemObj?.sobNo || itemObj?.artWorkId?.sobNo || itemObj?.artWorkId?.salesOrderBookingId?.sobNo || row.artWorkId?.sobNo || row.artWorkId?.salesOrderBookingId?.sobNo;
        if ((!sobNo || sobNo === "-") && jcObj.artWorkDetails) {
          const matchedDetail = jcObj.artWorkDetails.find((d) =>
            d && (
              (prod && String(d.productId?._id || d.productId || "") === String(prod._id || prod)) ||
              (art && String(d.artWorkId?._id || d.artWorkId || "") === String(art._id || art))
            )
          ) || jcObj.artWorkDetails[idx] || jcObj.artWorkDetails[0];
          sobNo = matchedDetail?.sobNo || matchedDetail?.salesOrderBookingId?.sobNo;
        }
        if (!sobNo) sobNo = jcObj.sobNo || jcObj.salesOrderBookingId?.sobNo || "-";

        let prodName =
          prod?.productName ||
          itemObj.productName ||
          itemObj.productId?.productName ||
          art?.productName ||
          art?.product?.productName ||
          art?.productId?.productName ||
          itemObj.artWorkId?.productName ||
          itemObj.artWorkId?.product?.productName ||
          itemObj.artWorkId?.productId?.productName ||
          sharedProdName ||
          (typeof row.productId === "object" ? row.productId?.productName : null) ||
          row.productName ||
          row.artWorkId?.productName ||
          row.artWorkId?.product?.productName ||
          row.artWorkId?.productId?.productName;

        if ((!prodName || prodName === "-") && jcObj.artWorkDetails) {
          const matchedDetail = jcObj.artWorkDetails.find((d) =>
            d && (
              (prod && String(d.productId?._id || d.productId || "") === String(prod._id || prod)) ||
              (art && String(d.artWorkId?._id || d.artWorkId || "") === String(art._id || art)) ||
              (sobNo && String(d.sobNo || d.salesOrderBookingId?.sobNo || "") === String(sobNo))
            )
          ) || jcObj.artWorkDetails[idx] || jcObj.artWorkDetails[0];
          prodName = matchedDetail?.productName || matchedDetail?.productId?.productName || matchedDetail?.product?.productName;
        }
        if (!prodName) prodName = sharedProdName || "-";

        let itemUps = itemObj.upsEmboss || itemObj.upsFoilsFront || itemObj.upsFoilsBack || itemObj.ups || (idx === 0 ? (row.upsEmboss || row.upsFoilsFront || row.upsFoilsBack || row.ups) : null);
        if ((!itemUps || itemUps === "-") && !isPending) {
          itemUps = getProductUps(row);
        }
        if (!itemUps || itemUps === "-") itemUps = "";

        let itemRef = isPending ? "-" : (itemObj.reference || itemObj.referenceFront || itemObj.referenceBack || itemObj.referenceId || row.reference || row.referenceId || "-");

        let itemPo = itemObj.poNo ||
          art?.poNo ||
          art?.salesOrderBookingId?.poNo ||
          itemObj.artWorkId?.poNo ||
          itemObj.artWorkId?.salesOrderBookingId?.poNo;

        if ((!itemPo || itemPo === "-") && jcObj.artWorkDetails) {
          const matchedDetail = jcObj.artWorkDetails.find((d) =>
            d && (
              (prod && String(d.productId?._id || d.productId || "") === String(prod._id || prod)) ||
              (art && String(d.artWorkId?._id || d.artWorkId || "") === String(art._id || art)) ||
              (sobNo && String(d.sobNo || d.salesOrderBookingId?.sobNo || "") === String(sobNo))
            )
          ) || jcObj.artWorkDetails[idx] || jcObj.artWorkDetails[0];
          itemPo = matchedDetail?.poNo || matchedDetail?.artWorkId?.poNo || matchedDetail?.salesOrderBookingId?.poNo;
        }

        if (!itemPo) itemPo = (typeof row.artWorkId === "object" ? row.artWorkId?.poNo : null) || row.poNo || "-";

        let embType = "-";
        if (itemObj.embossType) {
          if (Array.isArray(itemObj.embossType)) {
            embType = itemObj.embossType.join(", ") || "-";
          } else if (typeof itemObj.embossType === "string") {
            embType = itemObj.embossType;
          }
        } else if (itemObj.foilType) {
          embType = itemObj.foilType;
        } else if (row.embossType) {
          if (Array.isArray(row.embossType)) {
            embType = row.embossType.join(", ") || "-";
          } else if (typeof row.embossType === "string") {
            embType = row.embossType;
          }
        }

        list.push({
          jobCardNo: jcName || "-",
          sobNo: sobNo || "-",
          productName: prodName || "-",
          embossType: embType || "-",
          ups: itemUps || "-",
          reference: itemRef,
          poNo: itemPo || "-",
        });
      });

      if (list.length > 0) return list;
    }

    const allJobCards = Array.isArray(row.jobCardNos) && row.jobCardNos.length > 0
      ? row.jobCardNos
      : (row.jobCardNo ? [row.jobCardNo] : []);

    if (allJobCards.length > 0) {
      const list = [];
      allJobCards.forEach((j) => {
        if (!j) return;
        const jcObj = (typeof j === "object" && j !== null) ? j : {};
        const jcName = getCleanJcNo(j) || getCleanJcNo(row.jobCardNo) || (typeof row.jobCardNo === "string" && row.jobCardNo.length < 20 ? row.jobCardNo : null) || row.pendingJobCardNo || row.jobCardNumber || "-";
        const details = jcObj.artWorkDetails || [];

        if (details.length > 0) {
          const rowArtId = String(row.artWorkId?._id || row.artWorkId || "");
          const rowSob = String(row.artWorkId?.sobNo || row.artWorkId?.salesOrderBookingId?.sobNo || row.sobNo || "");
          const rowProdId = String(row.productId?._id || row.productId || "");

          let matchedDetails = [];
          if (rowArtId || rowSob) {
            const found = details.filter((d) => {
              if (!d) return false;
              const dArtId = String(d.artWorkId?._id || d.artWorkId || d._id || "");
              const dSob = String(d.sobNo || d.salesOrderBookingId?.sobNo || "");
              if (rowArtId && dArtId && rowArtId === dArtId) return true;
              if (rowSob && dSob && rowSob === dSob) return true;
              return false;
            });
            if (found.length > 0) matchedDetails = found;
          }
          if (matchedDetails.length === 0 && rowProdId) {
            const foundProd = details.filter((d) => {
              if (!d) return false;
              const dProdId = String(d.productId?._id || d.productId || "");
              return dProdId && dProdId === rowProdId;
            });
            if (foundProd.length > 0) matchedDetails = foundProd;
          }
          if (matchedDetails.length === 0) {
            matchedDetails = [
              {
                sobNo: rowSob !== "-" ? rowSob : (details[0]?.sobNo || "-"),
                productName: row.productName || row.productId?.productName || details[0]?.productName || "-",
                ups: row.upsEmboss || row.ups || details[0]?.ups || "-",
                reference: row.reference || row.referenceId || details[0]?.reference || ""
              }
            ];
          }

          matchedDetails.forEach((d, idx) => {
            if (!d) return;
            const sobNo = d.sobNo || d.salesOrderBookingId?.sobNo || rowSob || "-";
            const prodName = d.productName || d.productId?.productName || row.productName || row.productId?.productName || "-";
            const itemUps = idx === 0 ? (row.upsEmboss || row.ups) : (d.upsEmboss || d.ups || "-");
            const itemRef = idx === 0 ? (row.reference || row.referenceId || "") : (d.reference || "");
            let embType = "-";
            if (row.embossType) {
              embType = Array.isArray(row.embossType) ? row.embossType.join(", ") : row.embossType;
            }

            list.push({
              jobCardNo: jcName,
              sobNo: sobNo,
              productName: prodName,
              embossType: embType || "-",
              ups: itemUps || "-",
              reference: itemRef,
            });
          });
        }
      });
      if (list.length > 0) return list;
    }

    return null;
  };

  return (
    <>
      <Helmet>
        <title>Emboss | Parthoffset</title>
      </Helmet>

      <ListingLayout
        columns={[
          {
            name: "Job Card No",
            render: (row) => {
              const draftItems = getDraftItems(row);
              const draftJcNo = draftItems && draftItems.length > 0 ? draftItems[0].jobCardNo : null;
              if (activeTab === "pending") {
                const directNo =
                  getCleanJcNo(row.jobCardNo) ||
                  (row.pendingJobCardNo && !isObjectIdStr(row.pendingJobCardNo) ? row.pendingJobCardNo : null) ||
                  (row.jobCardNumber && !isObjectIdStr(row.jobCardNumber) ? row.jobCardNumber : null) ||
                  getCleanJcNo(row.artWorkId) ||
                  getCleanJcNo(row.productId) ||
                  (Array.isArray(row.jobCardNos) && row.jobCardNos.length > 0 ? row.jobCardNos.map(getCleanJcNo).filter(Boolean).join(", ") : null) ||
                  (row.artWorkId?.jobCardNo ? getCleanJcNo(row.artWorkId.jobCardNo) : null);
                if (directNo) return directNo;

                const fallbackItems = getDraftItems(row);
                if (fallbackItems && fallbackItems.length > 0) {
                  const fallbackJc = fallbackItems.map(i => i.jobCardNo).filter(j => j && j !== "-");
                  if (fallbackJc.length > 0) return [...new Set(fallbackJc)].join(", ");
                }
                if (typeof row.jobCardNo === "string" && isObjectIdStr(row.jobCardNo)) {
                  return `Job-${row.jobCardNo.slice(-4).toUpperCase()}`;
                }
                if (row._id && isObjectIdStr(row._id)) {
                  return `Job-${String(row._id).slice(-4).toUpperCase()}`;
                }
                return "-";
              }
              const draftItemsMain = getDraftItems(row);
              if (draftItemsMain && draftItemsMain.length > 1) {
                return (
                  <div style={{ display: "flex", flexDirection: "column", gap: "6px" }}>
                    {draftItemsMain.map((item, idx) => (
                      <span key={idx} style={{ whiteSpace: "nowrap", fontWeight: 600, minHeight: "22px", display: "flex", alignItems: "center" }}>
                        {item.jobCardNo}
                      </span>
                    ))}
                  </div>
                );
              }
              if (draftItemsMain && draftItemsMain.length === 1) {
                return draftItemsMain[0].jobCardNo;
              }

              if (row.jobCardNos && Array.isArray(row.jobCardNos) && row.jobCardNos.length > 0) {
                const jcNos = row.jobCardNos.map((j) => getCleanJcNo(j)).filter(Boolean);
                if (jcNos.length > 0) return [...new Set(jcNos)].join(", ");
              }
              return getCleanJcNo(row.jobCardNo) || "-";
            },
          },
          {
            name: "SOB ID",
            render: (row) => {
              if (activeTab === "pending") {
                const directSob =
                  row.artWorkId?.sobNo ||
                  row.artWorkId?.salesOrderBookingId?.sobNo ||
                  row.sobNo ||
                  row.salesOrderBookingId?.sobNo;
                if (directSob && directSob !== "-") return directSob;

                const items = Array.isArray(row.selectedEmbossIds) && row.selectedEmbossIds.length > 0
                  ? row.selectedEmbossIds
                  : (Array.isArray(row.selectedFoilIds) && row.selectedFoilIds.length > 0 ? row.selectedFoilIds : []);
                if (items.length > 0 && items[0]) {
                  const itemSob = items[0].sobNo || items[0].artWorkId?.sobNo || items[0].artWorkId?.salesOrderBookingId?.sobNo;
                  if (itemSob && itemSob !== "-") return itemSob;
                }

                const details = row.jobCardNo?.artWorkDetails || [];
                const artIdStr = String(row.artWorkId?._id || row.artWorkId || "");
                if (artIdStr && details.length > 0) {
                  const matched = details.find(
                    (d) => d && String(d.artWorkId?._id || d.artWorkId || d._id || "") === artIdStr
                  );
                  if (matched && matched.sobNo) return matched.sobNo;
                }

                return details[0]?.sobNo || "-";
              }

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
              if (draftItems && draftItems.length === 1) {
                return draftItems[0].sobNo;
              }

              return row.artWorkId?.sobNo || row.artWorkId?.salesOrderBookingId?.sobNo || row.sobNo || "-";
            },
          },
          ...(activeTab !== "pending"
            ? [
                {
                  name: "UPS",
                  render: (row) => {
                    const draftItems = getDraftItems(row);
                    if (draftItems && draftItems.length > 1) {
                      return (
                        <div style={{ display: "flex", flexDirection: "column", gap: "6px" }}>
                          {draftItems.map((item, idx) => (
                            <div key={idx} style={{ minHeight: "22px", display: "flex", alignItems: "center" }}>
                              {item.ups || getProductUps(row)}
                            </div>
                          ))}
                        </div>
                      );
                    }
                    if (draftItems && draftItems.length === 1) {
                      return draftItems[0].ups || getProductUps(row);
                    }
                    return getProductUps(row);
                  },
                },
              ]
            : []),
          {
            name: "Reference ID",
            value: "reference",
            render: (row) => {
              if (activeTab !== "pending") {
                const draftItems = getDraftItems(row);
                if (draftItems && draftItems.length > 1) {
                  return (
                    <div style={{ display: "flex", flexDirection: "column", gap: "6px" }}>
                      {draftItems.map((item, idx) => {
                        const ref = item.reference || item.referenceId || row.reference || row.referenceId;
                        const validRef = ref && ref !== "JobSheetPreparation" && ref !== "JobSheetComplete" ? ref : "-";
                        return (
                          <div key={idx} style={{ minHeight: "22px", display: "flex", alignItems: "center" }}>
                            {validRef}
                          </div>
                        );
                      })}
                    </div>
                  );
                }
                if (draftItems && draftItems.length === 1) {
                  const ref = draftItems[0].reference || draftItems[0].referenceId || row.reference || row.referenceId;
                  if (ref && ref !== "JobSheetPreparation" && ref !== "JobSheetComplete") return ref;
                  return "-";
                }
              }
              const ref = row.reference || row.referenceId;
              if (ref && ref !== "JobSheetPreparation" && ref !== "JobSheetComplete") {
                return ref;
              }
              return "-";
            },
          },
          ...(activeTab !== "draft"
            ? [
                {
                  name: "PO No",
                  value: "poNo",
                  render: (row) => {
                    if (activeTab !== "pending") {
                      const draftItems = getDraftItems(row);
                      if (draftItems && draftItems.length > 1) {
                        return (
                          <div style={{ display: "flex", flexDirection: "column", gap: "6px" }}>
                            {draftItems.map((item, idx) => (
                              <div key={idx} style={{ minHeight: "22px", display: "flex", alignItems: "center" }}>
                                {item.poNo || getItemPoNo(item, row)}
                              </div>
                            ))}
                          </div>
                        );
                      }
                      if (draftItems && draftItems.length === 1) {
                        return draftItems[0].poNo || getItemPoNo(draftItems[0], row);
                      }
                    }
                    return getItemPoNo(row, row);
                  },
                },
              ]
            : []),
          { name: "Date", value: "date", render: (row) => formatDate(row.date || row.createdAt || row.updatedAt) || "-" },
          {
            name: "Product",
            render: (row) => {
              if (activeTab === "pending") {
                const directProd =
                  row.productId?.productName ||
                  row.productName ||
                  row.artWorkId?.productName ||
                  row.artWorkId?.product?.productName;
                if (directProd) return directProd;

                const details = row.jobCardNo?.artWorkDetails || [];
                const artIdStr = String(row.artWorkId?._id || row.artWorkId || "");
                if (artIdStr && details.length > 0) {
                  const matched = details.find(
                    (d) => String(d.artWorkId?._id || d.artWorkId || d._id) === artIdStr
                  );
                  if (matched && (matched.productName || matched.productId?.productName)) {
                    return matched.productName || matched.productId?.productName;
                  }
                }

                return details[0]?.productName || details[0]?.productId?.productName || "-";
              }

              const draftItems = getDraftItems(row);
              if (draftItems && draftItems.length > 1) {
                return (
                  <div style={{ display: "flex", flexDirection: "column", gap: "6px" }}>
                    {draftItems.map((item, idx) => (
                      <span key={idx} style={{ whiteSpace: "nowrap", minHeight: "22px", display: "flex", alignItems: "center" }}>
                        {item.productName}
                      </span>
                    ))}
                  </div>
                );
              }
              if (draftItems && draftItems.length === 1) {
                return draftItems[0].productName;
              }

              return row.productId?.productName || row.productName || row.artWorkId?.product?.productName || "-";
            },
          },
          {
            name: "Emboss Type",
            value: "embossType",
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

              if (activeTab === "pending") {
                return renderEmbossType(row.embossType);
              }
              const draftItems = getDraftItems(row);
              if (draftItems && draftItems.length > 1) {
                return (
                  <div style={{ display: "flex", flexDirection: "column", gap: "6px" }}>
                    {draftItems.map((item, idx) => (
                      <span key={idx} style={{ whiteSpace: "nowrap", minHeight: "22px", display: "flex", alignItems: "center" }}>
                        {renderEmbossType(item.embossType)}
                      </span>
                    ))}
                  </div>
                );
              }
              if (draftItems && draftItems.length === 1) {
                return renderEmbossType(draftItems[0].embossType);
              }

              return renderEmbossType(row.embossType);
            },
          },
          {
            name: "Emboss Status",
            value: "embossStatus",
            width: "140px",
            render: (row) => {
              let color = "";
              const s = (row.embossStatus || "pending").toLowerCase();
              switch (s) {
                case "pending": color = "#FFA800"; break;
                case "draft": color = "#7F56D9"; break;
                case "complete": color = "#1BC5BD"; break;
                default: color = "#718096";
              }
              return (
                <span
                  style={{
                    backgroundColor: `${color}15`,
                    color,
                    padding: "3px 8px",
                    borderRadius: "4px",
                    fontSize: "11px",
                    fontWeight: 600,
                    textTransform: "capitalize",
                  }}
                >
                  {s}
                </span>
              );
            },
          },
          {
            name: "Status",
            value: "status",
            render: (row) => {
              const v = typeof row === "object" ? row.status : row;
              const color = v === 0 ? "#275B9B" : v === 1 ? "#1BC5BD" : "red";
              const label = v === 0 ? "Inactive" : v === 1 ? "Active" : "Deleted";
              return <span style={{ color, fontSize: "12px", fontWeight: 500 }}>{label}</span>;
            },
          },
        ]}
        url={`${serverUrl}/emboss?join=productId,artWorkId,jobCardNo,jobCardNos,vendorName,selectedEmbossIds`}
        updateurl={"/emboss/update"}
        createurl={"/emboss/create"}
        deleteurl={activeTab === 'pending' ? `${serverUrl}/emboss/cancel-pending` : `${serverUrl}/emboss`}
        disableDeleteCondition={(row) => activeTab === 'complete' || (row.embossStatus || '').toLowerCase() === 'complete' || (row.embossStatus || '').toLowerCase() === 'completed' || (row.embossStatus || '').toLowerCase() === 'sent'}
        deleteMessage={activeTab === 'pending' ? "Cancel this pending emboss job?" : "Deleting this emboss record may affect related records. Proceed?"}
        showCheckbox={false}
        expandableRows={true}
        expandableRowsDirect={true}
        isRowExpandable={(row) => {
          const items = getDraftItems(row);
          return Boolean(items && items.length > 1);
        }}
        renderExpandedRow={renderExpandedRow}
        reload={reload}
        query={query}
        searchFields={[
          "jobCardNo.jobCardNo",
          "artWorkId.artWorkNumber",
          "artWorkId.artWorkNo",
          "artWorkId.sobNo",
          "artWorkId.poNo",
          "productId.productName",
          "reference",
          "embossStatus",
        ]}
        setQuery={setQuery}
        filters={filters}
        setFilters={setFilters}
        preFilters={preFilters}
        extraButtons={
          <StatusTabs activeTab={activeTab} onTabChange={(tab) => { setActiveTab(tab); }} />
        }
        createPermission={activeTab === "pending" && (permission?.includes("emboss_create") || isSuperAdmin || true)}
        updatePermission={activeTab !== "pending" && (permission?.includes("emboss_update") || isSuperAdmin || true)}
        deletePermission={permission?.includes("emboss_delete") || isSuperAdmin || true}
        ViewComponent={EmbossForm}
        moduleName="emboss"
      />
    </>
  );
}
