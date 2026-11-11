import { useNavigate, useParams } from "react-router-dom";
import _ from "../../../utils/lodashLite";
import { useEffect, useState, useRef, useMemo } from "react";
import { Helmet } from "react-helmet";
import { designerOptionId } from "../utils/designerOption";
import {
  FormControl,
  FormErrorMessage,
  SimpleGrid,
  Menu,
  MenuButton,
  MenuList,
  MenuItem,
  Button,
  Input,
  InputGroup,
  InputRightElement,
  Portal,
  Text,
  Radio,
  RadioGroup,
  Stack,
  Checkbox,
  Flex,
  Box,
  useDisclosure,
  Divider,
  Badge,
  Textarea,
  Table,
  Thead,
  Tbody,
  Tr,
  Th,
  Td,
  TableContainer,
  Grid,
  GridItem,
  VStack,
  HStack,
  IconButton,
  Image,
  Modal,
  ModalOverlay,
  ModalContent,
  ModalHeader,
  ModalCloseButton,
  ModalBody,
} from "@chakra-ui/react";
import CustomVendorModel from "../../../shared/components/modals/CustomVendorModel";
import { CalendarIcon, ChevronDownIcon, DownloadIcon, DeleteIcon, CloseIcon } from "@chakra-ui/icons";
import { fileUpload } from "../../../Admin/utils/fileUpload";
import noImage from "../../../assets/noimage.png";
import InputMask from "react-input-mask";
import FormLayout from "../../../Admin/layouts/FormLayout";
import SectionLayout from "../../../Admin/layouts/SectionLayout";
import ButtonsLayout from "../../../Admin/layouts/ButtonsLayout";
import StepReceived from "../components/StepReceived";
import CustomFormLabel from "../../../shared/components/forms/CustomFormLabel";
import { CreatedInfoFields } from "../../../shared/components/forms";
import CustomInput from "../../../shared/components/forms/CustomInput";
import CustomSelect from "../../../shared/components/forms/CustomSelect";
import CustomButton from "../../../shared/components/forms/CustomButton";
import CustomMultiSelect from "../../../shared/components/forms/CustomMultiSelect";
import AutoResizeTextarea from "../../../components/common/AutoResizeTextarea";
import StatusSelect from "../../../Admin/components/StatusSelect";
import { foilsService } from "../../../api/services";
import { useMultipleDropdowns } from "../../../hooks/useDropdownData";
import { toDisplayDate, toStateDate, getToday } from "../../../utils/dateUtils";
import { useFormSubmit } from "../../../hooks/useFormSubmit";
import { useCustomToast } from "../../../hooks/useCustomToast";
import { useUser } from "../../../Admin/context/UserContext";


import { useLocation } from "react-router-dom";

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

export default function FoilsForm({ id: propId, isReadOnly = false, initialEditReasons, onClose, initialSelectedRows: propInitialSelectedRows = [] }) {
  const location = useLocation();
  const editReasons = initialEditReasons || location?.state?.editReasons;
  const initialSelectedRows = propInitialSelectedRows.length > 0 ? propInitialSelectedRows : (location?.state?.selectedRows || []);
  const { id: paramId } = useParams();
  const id = propId || paramId;
  const navigate = useNavigate();
  const { showSuccess, showError } = useCustomToast();
  const { user } = useUser();
  const { isOpen: isImageOpen, onOpen: onImageOpen, onClose: onImageClose } = useDisclosure();

  const today = getToday();
  const dateInputRef = useRef(null);
  const getJobCardLabel = (j) => {
    if (!j) return "-";

    let jobCardObj = null;
    if (typeof j === "string") {
      jobCardObj = (pendingJobCards || []).find(
        (p) => String(p?._id || "") === j || String(p?.jobCardNo?._id || p?.jobCardNo || "") === j || String(p?.pendingGroup?._id || "") === j
      ) || (selectedJobCardsData || []).find(
        (s) => String(s?._id || "") === j || String(s?.jobCardNo?._id || s?.jobCardNo || "") === j
      );
    } else if (typeof j === "object" && j !== null) {
      jobCardObj = j;
    }

    const target = jobCardObj || (typeof j === "object" ? j : null);

    let rawJc =
      getCleanJcNo(target?.jobCardNo) ||
      (target?.pendingJobCardNo && !isObjectIdStr(target.pendingJobCardNo) ? target.pendingJobCardNo : null) ||
      (target?.jobCardNumber && !isObjectIdStr(target.jobCardNumber) ? target.jobCardNumber : null) ||
      (typeof j === "string" && !isObjectIdStr(j) && j.length < 20 ? j : null);

    let jcNo = rawJc;
    if (!jcNo) {
      if (typeof target?.jobCardNo === "string" && isObjectIdStr(target.jobCardNo)) {
        jcNo = `Job-${target.jobCardNo.slice(-4).toUpperCase()}`;
      } else if (target?.jobCardNo?._id && isObjectIdStr(target.jobCardNo._id)) {
        jcNo = `Job-${String(target.jobCardNo._id).slice(-4).toUpperCase()}`;
      } else if (target?._id && isObjectIdStr(target._id)) {
        jcNo = `Job-${String(target._id).slice(-4).toUpperCase()}`;
      } else if (typeof j === "string" && isObjectIdStr(j)) {
        jcNo = `Job-${j.slice(-4).toUpperCase()}`;
      } else {
        jcNo = "-";
      }
    }
    if (typeof jcNo !== "string") jcNo = String(jcNo || "-");

    let productNames = [];
    let sobNos = [];

    if (target) {
      if (target.pendingSobNo) sobNos.push(target.pendingSobNo);
      if (target.pendingProductName) productNames.push(target.pendingProductName);

      if (sobNos.length === 0 || productNames.length === 0) {
        const artDetails = Array.isArray(target.artWorkDetails) ? target.artWorkDetails : [];
        const artWorks = Array.isArray(target.artWork) ? target.artWork : (target.artWork ? [target.artWork] : []);

        if (productNames.length === 0) {
          productNames = [
            ...artDetails.map((d) => d?.productName || d?.productId?.productName),
            ...artWorks.map((aw) => aw?.productName || aw?.product?.productName),
            target.productName,
            target.productId?.productName,
          ].filter(Boolean);
        }

        if (sobNos.length === 0) {
          sobNos = [
            ...artDetails.map((d) => d?.sobNo),
            ...artWorks.map((aw) => aw?.sobNo || aw?.salesOrderBookingId?.sobNo),
            target.sobNo,
            target.artWorkId?.sobNo,
            target.artWorkId?.salesOrderBookingId?.sobNo,
          ].filter(Boolean);
        }
      }
    }

    const prodStr = [...new Set(productNames)].join(", ");
    const sobStr = [...new Set(sobNos)].join(", ");

    const extras = [sobStr, prodStr].filter(Boolean).join(" - ");
    return extras ? `${jcNo} (${extras})` : jcNo;
  };
  const [foils, setFoils] = useState({
    status: "1",
    foilsStatus: "draft",
    plateStatus: "Not Sent",
    foilsFront: false,
    foilsBack: false,
    modeFront: "new",
    modeBack: "new",
    referenceId: "",
    sendForBlockMaking: "",
    upsFoilsFront: "",
    upsFoilsBack: "",
    date: "",
    foilsImage: "",
  });
  const [errors, setErrors] = useState({});
  const [loading, setLoading] = useState(false);

  const [rowUpsValues, setRowUpsValues] = useState({});
  const [rowReferenceIds, setRowReferenceIds] = useState({});
  const [pendingJobCards, setPendingJobCards] = useState([]);
  const [pendingJobCardsLoading, setPendingJobCardsLoading] = useState(false);
  const [selectedJobCardIds, setSelectedJobCardIds] = useState([]);
  const serverUrl = import.meta.env.VITE_SERVER_URL;
  const photoUrl = import.meta.env.VITE_PHOTO_URL || `${(serverUrl || '').replace(/\/(admin|api)\/?$/, '')}/uploads`;
  const zoomLevels = [1, 1.25, 1.5, 1.75, 2, 2.5, 3];
  const [zoomIdx, setZoomIdx] = useState(0);

  useEffect(() => {
    if (!isImageOpen) return;

    const handleKeyDown = (e) => {
      if (e.ctrlKey || e.metaKey) {
        if (e.key === "+" || e.key === "=" || e.code === "NumpadAdd") {
          e.preventDefault();
          setZoomIdx((prev) => Math.min(zoomLevels.length - 1, prev + 1));
        } else if (e.key === "-" || e.code === "NumpadSubtract") {
          e.preventDefault();
          setZoomIdx((prev) => Math.max(0, prev - 1));
        } else if (e.key === "0") {
          e.preventDefault();
          setZoomIdx(0);
        }
      }
    };

    const handleWheel = (e) => {
      if (e.ctrlKey || e.metaKey) {
        e.preventDefault();
        if (e.deltaY < 0) {
          setZoomIdx((prev) => Math.min(zoomLevels.length - 1, prev + 1));
        } else if (e.deltaY > 0) {
          setZoomIdx((prev) => Math.max(0, prev - 1));
        }
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    window.addEventListener("wheel", handleWheel, { passive: false });
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
      window.removeEventListener("wheel", handleWheel);
    };
  }, [isImageOpen, zoomLevels.length]);

  useEffect(() => {
    if (!id) {
      const fetchPendingJobCards = async () => {
        setPendingJobCardsLoading(true);
        try {
          const pendingFilter = encodeURIComponent(
            JSON.stringify({
              $or: [
                { foilsStatus: "pending" },
                { foilsStatus: null },
                { foilsStatus: "" },
                { foilsStatus: { $exists: false } },
              ],
              status: 1,
            })
          );
          const foilsRes = await fetch(`${serverUrl}/foils?filter=${pendingFilter}&join=productId,artWorkId,jobCardNo,jobCardNos&limit=500`, {
            headers: {
              Authorization: `Bearer ${localStorage.getItem("admin_accessToken")}`,
            },
          });
          const foilsJson = await foilsRes.json();

          const pendingMap = new Map();
          if (foilsJson.status && foilsJson.data) {
            const list = Array.isArray(foilsJson.data.data) ? foilsJson.data.data : (Array.isArray(foilsJson.data) ? foilsJson.data : []);
            list.forEach((item) => {
              const s = (item.foilsStatus || "").toLowerCase();
              if (s && s !== "pending") return;

              const itemArt = item.artWorkId && typeof item.artWorkId === "object" ? item.artWorkId : null;
              const itemProd = item.productId && typeof item.productId === "object" ? item.productId : null;
              const itemJc = item.jobCardNo && typeof item.jobCardNo === "object" ? item.jobCardNo : null;

              const matchedSob = itemArt?.sobNo || itemArt?.salesOrderBookingId?.sobNo || item.sobNo || "";
              const matchedProd = itemArt?.productName || itemArt?.product?.productName || itemProd?.productName || item.productName || item.pendingProductName || "";

              let jcNo =
                getCleanJcNo(item.jobCardNo) ||
                (item.pendingJobCardNo && !isObjectIdStr(item.pendingJobCardNo) ? item.pendingJobCardNo : null) ||
                (item.jobCardNumber && !isObjectIdStr(item.jobCardNumber) ? item.jobCardNumber : null) ||
                getCleanJcNo(item.artWorkId) ||
                getCleanJcNo(item.productId) ||
                (Array.isArray(item.jobCardNos) && item.jobCardNos.length > 0 ? item.jobCardNos.map(getCleanJcNo).filter(Boolean).join(", ") : null) ||
                (item.artWorkId?.jobCardNo ? getCleanJcNo(item.artWorkId.jobCardNo) : null);

              if (!jcNo) {
                if (typeof item.jobCardNo === "string" && isObjectIdStr(item.jobCardNo)) {
                  jcNo = `Job-${item.jobCardNo.slice(-4).toUpperCase()}`;
                } else if (itemJc?._id && isObjectIdStr(itemJc._id)) {
                  jcNo = `Job-${String(itemJc._id).slice(-4).toUpperCase()}`;
                } else if (item._id && isObjectIdStr(item._id)) {
                  jcNo = `Job-${String(item._id).slice(-4).toUpperCase()}`;
                } else {
                  jcNo = "-";
                }
              }

              const realJcId = itemJc?._id ? String(itemJc._id) : (typeof item.jobCardNo === "string" && item.jobCardNo.length > 10 ? String(item.jobCardNo) : String(item._id));
              const groupKey = (jcNo && jcNo !== "-") ? jcNo.toLowerCase().trim() : (itemJc?._id ? String(itemJc._id) : String(item._id));

              const jcObj = itemJc ? { ...itemJc } : { _id: realJcId, jobCardNo: jcNo };
              const rawDetails = Array.isArray(jcObj.artWorkDetails) ? jcObj.artWorkDetails : [];
              let matchedDetail = matchedSob
                ? rawDetails.find((d) => String(d.sobNo || d.salesOrderBookingId?.sobNo || "") === String(matchedSob))
                : null;

              if (matchedDetail) {
                matchedDetail = { ...matchedDetail, _pendingRecordId: item._id };
              } else {
                matchedDetail = {
                  _pendingRecordId: item._id,
                  sobNo: matchedSob,
                  productName: matchedProd,
                  artWorkId: item.artWorkId,
                  productId: item.productId,
                };
              }

              if (pendingMap.has(groupKey)) {
                const existing = pendingMap.get(groupKey);
                const existingSobs = (existing.pendingSobNo || "").split(", ").filter(Boolean);
                if (matchedSob && !existingSobs.includes(matchedSob)) {
                  existingSobs.push(matchedSob);
                }
                existing.pendingSobNo = existingSobs.join(", ");

                const existingProds = (existing.pendingProductName || "").split(", ").filter(Boolean);
                if (matchedProd && !existingProds.includes(matchedProd)) {
                  existingProds.push(matchedProd);
                }
                existing.pendingProductName = existingProds.join(", ");

                existing.artWorkDetails.push(matchedDetail);
                existing.pendingRecordIds.push(item._id);
              } else {
                pendingMap.set(groupKey, {
                  ...jcObj,
                  _id: realJcId,
                  realJobCardId: realJcId,
                  _pendingRecordId: item._id,
                  jobCardNo: jcNo,
                  pendingSobNo: matchedSob,
                  pendingProductName: matchedProd,
                  artWorkDetails: [matchedDetail],
                  pendingRecordIds: [item._id],
                  artWorkId: item.artWorkId || jcObj.artWorkId,
                  productId: item.productId || jcObj.productId,
                });
              }
            });
          }
          setPendingJobCards(Array.from(pendingMap.values()));
        } catch (err) {
          console.error("Failed to fetch pending job cards:", err);
        } finally {
          setPendingJobCardsLoading(false);
        }
      };
      fetchPendingJobCards();
    }
  }, [id, serverUrl]);

  useEffect(() => {
    if (!id && initialSelectedRows && initialSelectedRows.length > 0) {
      const initialIds = initialSelectedRows.map((r) => String(r._id)).filter(Boolean);
      if (pendingJobCards.length > 0) {
        const matchedGroupIds = pendingJobCards
          .filter((j) => {
            const pIds = (j.pendingRecordIds || [j._id]).map(String);
            return initialIds.some((iId) => pIds.includes(iId)) || initialIds.includes(String(j._id));
          })
          .map((j) => String(j._id));

        if (matchedGroupIds.length > 0) {
          setSelectedJobCardIds([...new Set(matchedGroupIds)]);
          return;
        }
      }
      setSelectedJobCardIds([...new Set(initialIds)]);
    }
  }, [id, initialSelectedRows, pendingJobCards]);

  const selectedJobCardsData = useMemo(() => {
    if (id) return [];
    const selectedParentIds = new Set();
    (selectedJobCardIds || []).forEach((idVal) => {
      const idStr = String(idVal);
      if (idStr.includes("__sub_")) {
        selectedParentIds.add(idStr.split("__sub_")[0]);
      } else {
        selectedParentIds.add(idStr);
      }
    });

    const fromPending = pendingJobCards.filter((j) => {
      if (!j) return false;
      const cId = String(j._id || j.id || "");
      const cJcNo = typeof j.jobCardNo === "object" && j.jobCardNo !== null ? String(j.jobCardNo.jobCardNo || j.jobCardNo._id || "") : String(j.jobCardNo || "");
      return selectedParentIds.has(cId) || (cJcNo && selectedParentIds.has(cJcNo));
    });
    const fromInitial = (initialSelectedRows || []).map((r) => {
      if (typeof r.jobCardNo === "object" && r.jobCardNo !== null) return r.jobCardNo;
      return null;
    }).filter(Boolean);

    const map = new Map();
    [...fromInitial, ...fromPending].forEach((j) => {
      if (j && j._id) map.set(String(j._id), j);
    });

    return Array.from(map.values());
  }, [id, selectedJobCardIds, pendingJobCards, initialSelectedRows]);

  const extractUps = (d, j) => {
    const validVal = (v) => v !== undefined && v !== null && v !== "" && v !== 0 && v !== "0" && v !== "-";

    if (validVal(d?.upsEmboss)) return d.upsEmboss;
    if (validVal(d?.upsFoilsFront)) return d.upsFoilsFront;
    if (validVal(d?.upsFoilsBack)) return d.upsFoilsBack;
    if (validVal(d?.ups)) return d.ups;

    const dArtId = String(d?.artWorkId?._id || d?.artWorkId || d?._id || "");
    const dSob = String(d?.artWorkId?.sobNo || d?.artWorkId?.salesOrderBookingId?.sobNo || d?.sobNo || "");
    const dProd = String(d?.productName || d?.productId?.productName || "");

    if (Array.isArray(j?.artWorkDetails) && j.artWorkDetails.length > 0) {
      const matchedDetail = j.artWorkDetails.find((detail) => {
        const detailArtId = String(detail?.artWorkId?._id || detail?.artWorkId || detail?._id || "");
        const detailSob = String(detail?.sobNo || detail?.salesOrderBookingId?.sobNo || "");
        const detailProd = String(detail?.productName || detail?.productId?.productName || "");

        if (dArtId && detailArtId && dArtId === detailArtId) return true;
        if (dSob && detailSob && dSob === detailSob) return true;
        if (dProd && detailProd && dProd === detailProd) return true;
        return false;
      }) || j.artWorkDetails[0];

      if (matchedDetail) {
        if (validVal(matchedDetail.ups)) return matchedDetail.ups;
        if (validVal(matchedDetail.upsQuantity)) return matchedDetail.upsQuantity;
        if (validVal(matchedDetail.noOfUps)) return matchedDetail.noOfUps;
        if (validVal(matchedDetail.totalUps)) return matchedDetail.totalUps;
        if (Array.isArray(matchedDetail.artWorkBatches) && matchedDetail.artWorkBatches.length > 0) {
          for (const b of matchedDetail.artWorkBatches) {
            if (validVal(b?.ups)) return b.ups;
          }
        }
        if (Array.isArray(matchedDetail.batches) && matchedDetail.batches.length > 0) {
          for (const b of matchedDetail.batches) {
            if (validVal(b?.ups)) return b.ups;
          }
        }
        if (typeof matchedDetail.artWorkId === "object" && matchedDetail.artWorkId) {
          if (validVal(matchedDetail.artWorkId.ups)) return matchedDetail.artWorkId.ups;
          if (validVal(matchedDetail.artWorkId.noOfUps)) return matchedDetail.artWorkId.noOfUps;
        }
      }
    }

    if (Array.isArray(d?.artWorkBatches) && d.artWorkBatches.length > 0) {
      for (const b of d.artWorkBatches) {
        if (validVal(b?.ups)) return b.ups;
      }
    }

    if (Array.isArray(d?.batches) && d.batches.length > 0) {
      for (const b of d.batches) {
        if (validVal(b?.ups)) return b.ups;
      }
    }

    if (validVal(d?.upsQuantity)) return d.upsQuantity;
    if (validVal(d?.noOfUps)) return d.noOfUps;
    if (validVal(d?.totalUps)) return d.totalUps;

    const aw = d?.artWorkId;
    if (typeof aw === "object" && aw !== null) {
      if (validVal(aw.ups)) return aw.ups;
      if (validVal(aw.noOfUps)) return aw.noOfUps;
    }

    const prod = d?.productId;
    if (typeof prod === "object" && prod !== null) {
      if (validVal(prod.ups)) return prod.ups;
    }

    if (validVal(j?.ups)) return j.ups;
    if (validVal(j?.noOfUps)) return j.noOfUps;
    if (validVal(j?.totalUps)) return j.totalUps;

    return "-";
  };

  const getJobCardRows = () => {
    const rows = [];
    const finalizeRows = (rList) => {
      const seenKeys = new Set();
      const validSobsByJc = new Set();
      rList.forEach((r) => {
        if (r.sobNo && r.sobNo !== "-") {
          validSobsByJc.add(String(r.jobCardNo || ""));
        }
      });

      const uniqueList = [];
      rList.forEach((r) => {
        const jcNo = String(r.jobCardNo || "");
        const sob = String(r.sobNo || "");
        const artId = String(r.artWorkId?._id || r.artWorkId || "");
        const prodId = String(r.productId?._id || r.productId || "");
        const pId = String(r.pendingRecordId || "");

        if (sob === "-" && validSobsByJc.has(jcNo)) {
          return;
        }

        const key = `${jcNo}_${sob}_${artId}_${prodId}_${pId}`;
        if (!seenKeys.has(key)) {
          seenKeys.add(key);
          uniqueList.push(r);
        }
      });
      return uniqueList;
    };

    if (id) {
      const isPending = (foils.foilsStatus || "pending").toLowerCase() === "pending";
      let selectedItems = isPending
        ? [foils]
        : (Array.isArray(foils.selectedFoilIds) && foils.selectedFoilIds.length > 0
            ? foils.selectedFoilIds
            : (Array.isArray(foils.selectedEmbossIds) && foils.selectedEmbossIds.length > 0 ? foils.selectedEmbossIds : []));

      if (!id && (foils.foilsStatus || foils.embossStatus || "").toLowerCase() === "pending") {
        const curArtId = String(typeof foils.artWorkId === "object" ? foils.artWorkId?._id : (foils.artWorkId || ""));
        const curSob = String(typeof foils.artWorkId === "object" ? foils.artWorkId?.sobNo || foils.artWorkId?.salesOrderBookingId?.sobNo : (foils.sobNo || ""));
        if (curArtId || curSob) {
          const matchedSingle = selectedItems.filter((item) => {
            if (!item) return false;
            const iArtId = String(item.artWorkId?._id || item.artWorkId || item._id || "");
            const iSob = String(item.sobNo || item.artWorkId?.sobNo || item.artWorkId?.salesOrderBookingId?.sobNo || "");
            if (curArtId && iArtId && curArtId === iArtId) return true;
            if (curSob && iSob && curSob === iSob) return true;
            return false;
          });
          if (matchedSingle.length > 0) selectedItems = matchedSingle;
        }
      }

      if (selectedItems.length > 0) {
        // Find any shared populated jobCardNo object across all selected items or parent foils
        const sharedJcObj = selectedItems.find((item) => item && typeof item.jobCardNo === "object" && item.jobCardNo !== null && item.jobCardNo.jobCardNo)?.jobCardNo ||
          (typeof foils.jobCardNo === "object" && foils.jobCardNo !== null ? foils.jobCardNo : null);

        const sharedJcNo = sharedJcObj?.jobCardNo || (typeof foils.jobCardNo === "string" && foils.jobCardNo.length < 20 ? foils.jobCardNo : null);

        // Find any shared product name across all selected items or parent foils
        const sharedProdName = selectedItems.find((item) =>
          item && typeof item === "object" && (
            item.productName ||
            item.productId?.productName ||
            item.artWorkId?.product?.productName ||
            item.artWorkId?.productId?.productName
          )
        )?.artWorkId?.product?.productName ||
        selectedItems.find((item) => item?.productId?.productName)?.productId?.productName ||
        sharedJcObj?.artWorkDetails?.[0]?.productName ||
        sharedJcObj?.artWorkDetails?.[0]?.productId?.productName ||
        (typeof foils.productId === "object" ? foils.productId?.productName : null);

        selectedItems.forEach((child, idx) => {
          if (!child) return;
          const childObj = (typeof child === "object" && child !== null) ? child : {};
          const jcObj = (typeof childObj.jobCardNo === "object" && childObj.jobCardNo !== null)
            ? childObj.jobCardNo
            : (sharedJcObj || {});

          const art = (typeof childObj.artWorkId === "object" && childObj.artWorkId !== null) ? childObj.artWorkId : ((typeof foils.artWorkId === "object" && foils.artWorkId !== null) ? foils.artWorkId : null);
          const prod = (typeof childObj.productId === "object" && childObj.productId !== null) ? childObj.productId : ((typeof foils.productId === "object" && foils.productId !== null) ? foils.productId : null);

          let sobNo = art?.sobNo || art?.salesOrderBookingId?.sobNo || childObj?.sobNo || childObj?.artWorkId?.sobNo || childObj?.artWorkId?.salesOrderBookingId?.sobNo || foils.artWorkId?.sobNo || foils.artWorkId?.salesOrderBookingId?.sobNo;
          if ((!sobNo || sobNo === "-") && jcObj.artWorkDetails) {
            const matchedDetail = jcObj.artWorkDetails.find((d) =>
              d && (
                (prod && String(d.productId?._id || d.productId || "") === String(prod._id || prod)) ||
                (art && String(d.artWorkId?._id || d.artWorkId || "") === String(art._id || art)) ||
                (sobNo && String(d.sobNo || d.salesOrderBookingId?.sobNo || "") === String(sobNo))
              )
            ) || jcObj.artWorkDetails[idx] || jcObj.artWorkDetails[0];
            sobNo = matchedDetail?.sobNo || matchedDetail?.salesOrderBookingId?.sobNo;
          }
          if (!sobNo) sobNo = jcObj.sobNo || jcObj.salesOrderBookingId?.sobNo || "-";

          let prodName =
            prod?.productName ||
            childObj.productName ||
            childObj.productId?.productName ||
            art?.productName ||
            art?.product?.productName ||
            art?.productId?.productName ||
            childObj.artWorkId?.productName ||
            childObj.artWorkId?.product?.productName ||
            childObj.artWorkId?.productId?.productName ||
            sharedProdName ||
            (typeof foils.productId === "object" ? foils.productId?.productName : null) ||
            foils.productName ||
            foils.artWorkId?.productName ||
            foils.artWorkId?.product?.productName ||
            foils.artWorkId?.productId?.productName;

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

          const rawJc =
            (childObj.jobCardNo && typeof childObj.jobCardNo === "object" ? childObj.jobCardNo.jobCardNo : (typeof childObj.jobCardNo === "string" && childObj.jobCardNo.length < 20 && !/^[a-f\d]{24}$/i.test(childObj.jobCardNo) ? childObj.jobCardNo : null)) ||
            childObj.pendingJobCardNo ||
            childObj.jobCardNumber ||
            (typeof jcObj.jobCardNo === "string" && jcObj.jobCardNo.length < 20 && !/^[a-f\d]{24}$/i.test(jcObj.jobCardNo) ? jcObj.jobCardNo : (jcObj?.jobCardNo && typeof jcObj.jobCardNo === "object" ? jcObj.jobCardNo.jobCardNo : null)) ||
            sharedJcNo ||
            (typeof foils.jobCardNo === "object" && foils.jobCardNo !== null ? foils.jobCardNo.jobCardNo : (typeof foils.jobCardNo === "string" && foils.jobCardNo.length < 20 && !/^[a-f\d]{24}$/i.test(foils.jobCardNo) ? foils.jobCardNo : null)) ||
            (Array.isArray(foils.jobCardNos) && foils.jobCardNos.length > 0 ? (typeof foils.jobCardNos[0] === "object" ? foils.jobCardNos[0]?.jobCardNo : (typeof foils.jobCardNos[0] === "string" && foils.jobCardNos[0].length < 20 && !/^[a-f\d]{24}$/i.test(foils.jobCardNos[0]) ? foils.jobCardNos[0] : null)) : null);

          const jcNo = (rawJc && typeof rawJc === "string" && rawJc.trim() !== "" && rawJc !== "[object Object]") ? rawJc : (sharedJcNo || "-");

          const childSavedUps = childObj.upsFoilsFront || childObj.upsFoilsBack || childObj.ups || (idx === 0 ? (foils.upsFoilsFront || foils.upsFoilsBack || foils.ups) : null);
          const ups = (childSavedUps && childSavedUps !== "-") ? String(childSavedUps).trim() : "";

          rows.push({
            jobCardNo: jcNo,
            productName: prodName,
            sobNo: sobNo,
            ups: ups,
            childSavedUps: childSavedUps,
            reference: childObj.referenceFront || childObj.referenceBack || childObj.reference || childObj.referenceId || (idx === 0 ? (foils.referenceId || foils.referenceFront || foils.referenceBack || foils.reference || "") : ""),
            artWorkId: art?._id || art || childObj.artWorkId,
            productId: prod?._id || prod || childObj.productId,
            jobCardObj: jcObj,
            detailObj: childObj,
            childId: childObj._id || child,
          });
        });
        return finalizeRows(rows);
      }

      const allJcs = Array.isArray(foils.jobCardNos) && foils.jobCardNos.length > 0
        ? foils.jobCardNos
        : (foils.jobCardNo ? [foils.jobCardNo] : []);

      if (allJcs.length > 0) {
        allJcs.forEach((j) => {
          const jcObj = typeof j === "object" && j !== null ? j : {};
          const jcNo = jcObj.jobCardNo || (typeof j === "string" && j.length < 20 ? j : null) || (typeof foils.jobCardNo === "object" && foils.jobCardNo !== null ? foils.jobCardNo?.jobCardNo : null) || "-";
          const details = jcObj.artWorkDetails || [];
          if (details.length > 0) {
            const currentSob = foils.sobNo || (typeof foils.artWorkId === "object" ? foils.artWorkId?.sobNo || foils.artWorkId?.salesOrderBookingId?.sobNo : null);
            const currentArtId = String(typeof foils.artWorkId === "object" ? foils.artWorkId?._id : (foils.artWorkId || ""));
            const currentProdId = String(typeof foils.productId === "object" ? foils.productId?._id : (foils.productId || ""));

            let targetDetails = details;
            if (currentArtId || currentSob) {
              const matched = details.filter((d) => {
                if (!d) return false;
                const dArtId = String(d.artWorkId?._id || d.artWorkId || d._id || "");
                const dSob = String(d.sobNo || d.salesOrderBookingId?.sobNo || "");
                if (currentArtId && dArtId && currentArtId === dArtId) return true;
                if (currentSob && dSob && currentSob === dSob) return true;
                return false;
              });
              if (matched.length > 0) targetDetails = matched;
            } else if (currentProdId) {
              const matchedProd = details.filter((d) => {
                if (!d) return false;
                const dProdId = String(d.productId?._id || d.productId || "");
                return dProdId && dProdId === currentProdId;
              });
              if (matchedProd.length === 1) targetDetails = matchedProd;
            }

            targetDetails.forEach((d, idx) => {
              rows.push({
                jobCardNo: jcNo,
                productName: d.productName || d.productId?.productName || (typeof foils.productId === "object" ? foils.productId?.productName : null) || foils.productName || "-",
                sobNo: d.sobNo || d.salesOrderBookingId?.sobNo || (typeof foils.artWorkId === "object" ? foils.artWorkId?.sobNo || foils.artWorkId?.salesOrderBookingId?.sobNo : null) || "-",
                ups: d.upsFoilsFront || d.upsFoilsBack || d.ups || (foils.upsFoilsFront || foils.upsFoilsBack || foils.ups) || "",
                childSavedUps: d.upsFoilsFront || d.upsFoilsBack || d.ups || (foils.upsFoilsFront || foils.upsFoilsBack || foils.ups),
                reference: idx === 0 ? (foils.referenceId || foils.referenceFront || foils.referenceBack || foils.reference || "") : (d.reference || ""),
                artWorkId: d.artWorkId || d._id || foils.artWorkId,
                productId: d.productId?._id || d.productId || foils.productId,
                jobCardObj: jcObj,
                detailObj: d,
                childId: d._id,
              });
            });
          } else {
            rows.push({
              jobCardNo: jcNo,
              productName: (typeof foils.productId === "object" ? foils.productId?.productName : null) || foils.productName || "-",
              sobNo: (typeof foils.artWorkId === "object" ? foils.artWorkId?.sobNo || foils.artWorkId?.salesOrderBookingId?.sobNo : null) || "-",
              ups: (foils.upsFoilsFront || foils.upsFoilsBack || foils.ups) || "",
              childSavedUps: foils.upsFoilsFront || foils.upsFoilsBack || foils.ups,
              reference: foils.referenceId || foils.referenceFront || foils.referenceBack || foils.reference || "",
              artWorkId: typeof foils.artWorkId === "object" ? foils.artWorkId?._id : foils.artWorkId,
              productId: typeof foils.productId === "object" ? foils.productId?._id : foils.productId,
              jobCardObj: jcObj,
              detailObj: {},
              childId: id,
            });
          }
        });
        return finalizeRows(rows);
      }
    }

    if (initialSelectedRows && Array.isArray(initialSelectedRows) && initialSelectedRows.length > 0) {
      initialSelectedRows.forEach((r, idx) => {
        const jc = r.jobCardNo && typeof r.jobCardNo === "object" ? r.jobCardNo : null;
        const jcId = jc?._id ? String(jc._id) : (typeof r.jobCardNo === "string" ? String(r.jobCardNo) : String(r._id));
        
        // Find matching job card object from selectedJobCardsData if r.jobCardNo was only an ID
        const matchedJcObj = jc || selectedJobCardsData.find((j) => String(j._id || j.jobCardNo || "") === jcId || String(j._id || "") === String(r.jobCardNo || "")) || (typeof foils.jobCardNo === "object" && foils.jobCardNo !== null ? foils.jobCardNo : null);

        const rawJcNo =
          matchedJcObj?.jobCardNo ||
          jc?.jobCardNo ||
          (typeof r.jobCardNo === "string" && r.jobCardNo.length < 20 && !/^[a-f\d]{24}$/i.test(r.jobCardNo) ? r.jobCardNo : null) ||
          r.pendingJobCardNo ||
          r.jobCardNumber ||
          (typeof foils.jobCardNo === "object" && foils.jobCardNo !== null ? foils.jobCardNo.jobCardNo : (typeof foils.jobCardNo === "string" && foils.jobCardNo.length < 20 && !/^[a-f\d]{24}$/i.test(foils.jobCardNo) ? foils.jobCardNo : null)) ||
          (Array.isArray(foils.jobCardNos) && foils.jobCardNos.length > 0 ? (typeof foils.jobCardNos[0] === "object" ? foils.jobCardNos[0]?.jobCardNo : (typeof foils.jobCardNos[0] === "string" && foils.jobCardNos[0].length < 20 && !/^[a-f\d]{24}$/i.test(foils.jobCardNos[0]) ? foils.jobCardNos[0] : null)) : null);

        const jcNo = (rawJcNo && typeof rawJcNo === "string" && rawJcNo.trim() !== "" && rawJcNo !== "[object Object]") ? rawJcNo : "-";

        const details = matchedJcObj?.artWorkDetails || [];
        const artWorks = Array.isArray(matchedJcObj?.artWork) ? matchedJcObj.artWork : [];

        const rArtId = String(r.artWorkId?._id || r.artWorkId || "");
        const rSob = String(r.artWorkId?.sobNo || r.artWorkId?.salesOrderBookingId?.sobNo || r.sobNo || "");
        const rProdId = String(r.productId?._id || r.productId || "");

        let matchedDetail = details.find((d) => {
          if (!d) return false;
          const dArtId = String(d.artWorkId?._id || d.artWorkId || d._id || "");
          const dSob = String(d.sobNo || d.salesOrderBookingId?.sobNo || "");
          const dProdId = String(d.productId?._id || d.productId || "");
          if (rArtId && dArtId && rArtId === dArtId) return true;
          if (rSob && dSob && rSob === dSob) return true;
          if (rProdId && dProdId && rProdId === dProdId) return true;
          return false;
        });

        if (!matchedDetail && artWorks.length > 0) {
          matchedDetail = artWorks.find((aw) => {
            const awArtId = String(aw._id || aw);
            const awSob = String(aw.sobNo || aw.salesOrderBookingId?.sobNo || "");
            if (rArtId && awArtId && rArtId === awArtId) return true;
            if (rSob && awSob && rSob === awSob) return true;
            return false;
          });
        }

        const prodName =
          matchedDetail?.productName ||
          matchedDetail?.productId?.productName ||
          matchedDetail?.product?.productName ||
          r.productId?.productName ||
          r.artWorkId?.productName ||
          r.artWorkId?.product?.productName ||
          r.artWorkId?.productId?.productName ||
          r.productName ||
          (Array.isArray(foils.selectedFoilIds) && foils.selectedFoilIds[idx] && typeof foils.selectedFoilIds[idx] === "object" ? foils.selectedFoilIds[idx]?.artWorkId?.product?.productName || foils.selectedFoilIds[idx]?.productId?.productName : null) ||
          (typeof foils.productId === "object" ? foils.productId?.productName : null) ||
          "-";

        const sobNo =
          matchedDetail?.sobNo ||
          matchedDetail?.salesOrderBookingId?.sobNo ||
          rSob ||
          (Array.isArray(foils.selectedFoilIds) && foils.selectedFoilIds[idx] && typeof foils.selectedFoilIds[idx] === "object" ? foils.selectedFoilIds[idx]?.artWorkId?.sobNo || foils.selectedFoilIds[idx]?.artWorkId?.salesOrderBookingId?.sobNo : null) ||
          details[0]?.sobNo ||
          matchedJcObj?.sobNo ||
          "-";

        const childSavedUps = r.upsFoilsFront || r.upsFoilsBack || r.ups || matchedDetail?.upsFoilsFront || matchedDetail?.upsFoilsBack || matchedDetail?.ups || null;
        const ups = (childSavedUps && childSavedUps !== "-") ? String(childSavedUps).trim() : "";

        rows.push({
          jobCardNo: jcNo,
          productName: prodName,
          sobNo: sobNo,
          ups: ups,
          childSavedUps: childSavedUps,
          artWorkId: matchedDetail?.artWorkId || matchedDetail?._id || r.artWorkId?._id || r.artWorkId || r._id,
          productId: matchedDetail?.productId?._id || matchedDetail?.productId || r.productId?._id || r.productId,
          jobCardObj: matchedJcObj || jc,
          detailObj: matchedDetail || r,
          pendingRecordId: r._id,
        });
      });

      const initialJcGroupIds = initialSelectedRows.map((r) => {
        const jc = r.jobCardNo;
        if (typeof jc === "object" && jc !== null) return String(jc._id || jc.jobCardNo || "");
        if (typeof jc === "string") return String(jc);
        return String(r._id || "");
      }).filter(Boolean);

      const getJcStr = (j) => {
        if (!j) return "-";
        if (typeof j === "string") return j;
        if (typeof j === "object" && j !== null) {
          if (typeof j.jobCardNo === "string") return j.jobCardNo;
          if (typeof j.jobCardNo === "object" && j.jobCardNo !== null && j.jobCardNo.jobCardNo) return j.jobCardNo.jobCardNo;
          if (j.jobCardNumber) return String(j.jobCardNumber);
          if (j.pendingJobCardNo) return String(j.pendingJobCardNo);
        }
        return "-";
      };

      selectedJobCardsData.forEach((j) => {
        if (!j) return;
        const jcId = String(j._id || j.jobCardNo?._id || j.jobCardNo || "");
        if (!initialJcGroupIds.includes(jcId) && !initialJcGroupIds.some(iId => iId === String(j._id))) {
          const details = j.artWorkDetails || [];
          const artWorks = Array.isArray(j.artWork) ? j.artWork : [];
          if (details.length > 0) {
            details.forEach((d, idx) => {
              rows.push({
                jobCardNo: getJcStr(j),
                productName: d.productName || d.productId?.productName || "-",
                sobNo: d.sobNo || d.salesOrderBookingId?.sobNo || "-",
                ups: d.upsFoilsFront || d.upsFoilsBack || d.ups || "",
                artWorkId: d.artWorkId || d._id,
                productId: d.productId?._id || d.productId,
                jobCardObj: j,
                detailObj: d,
                pendingRecordId: d._pendingRecordId || d.pendingRecordId || (j.pendingRecordIds && j.pendingRecordIds[idx]) || j.pendingRecordId,
              });
            });
          } else if (artWorks.length > 0) {
            artWorks.forEach((aw, idx) => {
              rows.push({
                jobCardNo: getJcStr(j),
                productName: aw.productName || aw.product?.productName || "-",
                sobNo: aw.sobNo || aw.salesOrderBookingId?.sobNo || "-",
                ups: aw.upsFoilsFront || aw.upsFoilsBack || aw.ups || "",
                artWorkId: aw._id || aw,
                productId: aw.product?._id || aw.product,
                jobCardObj: j,
                detailObj: aw,
                pendingRecordId: aw._pendingRecordId || aw.pendingRecordId || (j.pendingRecordIds && j.pendingRecordIds[idx]) || j.pendingRecordId,
              });
            });
          } else {
            rows.push({
              jobCardNo: getJcStr(j),
              productName: "-",
              sobNo: "-",
              ups: "",
              artWorkId: null,
              productId: j.productId?._id || j.productId,
              jobCardObj: j,
              detailObj: {},
              pendingRecordId: j.pendingRecordIds?.[0] || j.pendingRecordId,
            });
          }
        }
      });

      return finalizeRows(rows);
    }

    const getJcStr = (j) => {
      if (!j) return "-";
      if (typeof j === "string") return j;
      if (typeof j === "object" && j !== null) {
        if (typeof j.jobCardNo === "string") return j.jobCardNo;
        if (typeof j.jobCardNo === "object" && j.jobCardNo !== null && j.jobCardNo.jobCardNo) return j.jobCardNo.jobCardNo;
        if (j.jobCardNumber) return String(j.jobCardNumber);
        if (j.pendingJobCardNo) return String(j.pendingJobCardNo);
      }
      return "-";
    };

    selectedJobCardsData.forEach((j) => {
      if (!j) return;
      const parentId = String(j._id || j.id || "");
      const details = j.artWorkDetails || [];
      const artWorks = Array.isArray(j.artWork) ? j.artWork : [];

      const isParentDirectlySelected = selectedJobCardIds.some(
        (idVal) => String(idVal) === parentId
      );

      const activeSubIndices = new Set();
      selectedJobCardIds.forEach((idVal) => {
        const idStr = String(idVal);
        if (idStr.startsWith(`${parentId}__sub_`)) {
          const idxNum = parseInt(idStr.replace(`${parentId}__sub_`, ""), 10);
          if (!isNaN(idxNum)) activeSubIndices.add(idxNum);
        }
      });

      const isDetailSelected = (idx) => {
        if (isParentDirectlySelected) return true;
        if (activeSubIndices.size > 0) return activeSubIndices.has(idx);
        return true;
      };

      if (details.length > 0) {
        details.forEach((d, idx) => {
          if (!isDetailSelected(idx)) return;
          rows.push({
            jobCardNo: getJcStr(j),
            productName: d.productName || d.productId?.productName || "-",
            sobNo: d.sobNo || d.salesOrderBookingId?.sobNo || "-",
            ups: d.upsFoilsFront || d.upsFoilsBack || d.ups || "",
            artWorkId: d.artWorkId || d._id,
            productId: d.productId?._id || d.productId,
            jobCardObj: j,
            detailObj: d,
            pendingRecordId: d._pendingRecordId || d.pendingRecordId || (j.pendingRecordIds && j.pendingRecordIds[idx]) || j.pendingRecordId,
          });
        });
      } else if (artWorks.length > 0) {
        artWorks.forEach((aw, idx) => {
          if (!isDetailSelected(idx)) return;
          rows.push({
            jobCardNo: getJcStr(j),
            productName: aw.productName || aw.product?.productName || "-",
            sobNo: aw.sobNo || aw.salesOrderBookingId?.sobNo || "-",
            ups: aw.upsFoilsFront || aw.upsFoilsBack || aw.ups || "",
            artWorkId: aw._id || aw,
            productId: aw.product?._id || aw.product,
            jobCardObj: j,
            detailObj: aw,
            pendingRecordId: aw._pendingRecordId || aw.pendingRecordId || (j.pendingRecordIds && j.pendingRecordIds[idx]) || j.pendingRecordId,
          });
        });
      } else {
        rows.push({
          jobCardNo: getJcStr(j),
          productName: "-",
          sobNo: "-",
          ups: "",
          artWorkId: null,
          productId: j.productId?._id || j.productId,
          jobCardObj: j,
          detailObj: {},
          pendingRecordId: j.pendingRecordIds?.[0] || j.pendingRecordId,
        });
      }
    });
    return finalizeRows(rows);
  };

  const displayJobCardNos = useMemo(() => {
    if (!id) return "";
    const rows = getJobCardRows();
    const jcNos = rows.map((r) => r.jobCardNo).filter((no) => no && no !== "-");
    const uniqueJcNos = [...new Set(jcNos)];
    if (uniqueJcNos.length > 0) {
      return uniqueJcNos.join(", ");
    }
    const primary = typeof foils.jobCardNo === "object" ? foils.jobCardNo?.jobCardNo : foils.jobCardNo;
    return primary || "-";
  }, [id, foils.jobCardNo, foils.jobCardNos, foils.selectedFoilIds]);

  const autoProductName = useMemo(() => {
    if (id) {
      return typeof foils.productId === "object" ? foils.productId?.productName || "" : foils.productId || "";
    }
    const names = selectedJobCardsData.flatMap((j) => {
      const details = j.artWorkDetails || [];
      const artWorks = Array.isArray(j.artWork) ? j.artWork : [];
      return [
        ...details.map((d) => d.productName || d.productId?.productName),
        ...artWorks.map((aw) => aw.productName || aw.product?.productName),
      ];
    }).filter(Boolean);
    return [...new Set(names)].join(", ") || "";
  }, [id, foils.productId, selectedJobCardsData]);

  const autoSobNo = useMemo(() => {
    if (id) {
      return foils.artWorkId?.sobNo || foils.artWorkId?.salesOrderBookingId?.sobNo || foils.jobCardNo?.artWorkDetails?.[0]?.sobNo || "-";
    }
    const sobs = selectedJobCardsData.flatMap((j) => {
      const details = j.artWorkDetails || [];
      const artWorks = Array.isArray(j.artWork) ? j.artWork : [];
      return [
        ...details.map((d) => d.sobNo),
        ...artWorks.map((aw) => aw.sobNo || aw.salesOrderBookingId?.sobNo),
      ];
    }).filter(Boolean);
    return [...new Set(sobs)].join(", ") || "-";
  }, [id, foils.artWorkId, foils.jobCardNo, selectedJobCardsData]);

  const autoUps = useMemo(() => {
    if (id) {
      if (foils.ups && foils.ups !== "-") return String(foils.ups);
      if (foils.upsFoilsFront || foils.upsFoilsBack) return String(foils.upsFoilsFront || foils.upsFoilsBack);
    }
    return "";
  }, [id, foils.ups, foils.upsFoilsFront, foils.upsFoilsBack]);



  const renderJobCardDetailsTable = () => {
    if (!id && selectedJobCardIds.length === 0) return null;

    const rows = getJobCardRows();
    if (rows.length === 0) return null;

    return (
      <Box border="1px solid" borderColor="#E2E8F0" borderRadius="lg" overflow="hidden" boxShadow="0 1px 3px 0 rgba(0,0,0,0.04)" mt={2} mb={4}>
        <Table variant="simple" size="sm" style={{ borderCollapse: "collapse", width: "100%" }}>
          <Thead bg="#F8FAFC">
            <Tr borderBottom="1px solid #E2E8F0">
              {isRepeat && (
                <Th fontSize="11px" py={2.5} px={4} color="#475569" fontWeight="700" letterSpacing="0.05em" textTransform="uppercase">
                  Reference ID <Text as="span" color="red.500" fontWeight="bold">*</Text>
                </Th>
              )}
              <Th fontSize="11px" py={2.5} px={4} color="#475569" fontWeight="700" letterSpacing="0.05em" textTransform="uppercase">Job Card No</Th>
              <Th fontSize="11px" py={2.5} px={4} color="#475569" fontWeight="700" letterSpacing="0.05em" textTransform="uppercase">SOB ID</Th>
              <Th fontSize="11px" py={2.5} px={4} color="#475569" fontWeight="700" letterSpacing="0.05em" textTransform="uppercase">Product Name</Th>
              <Th fontSize="11px" py={2.5} px={4} color="#475569" fontWeight="700" letterSpacing="0.05em" textTransform="uppercase" width="110px">
                UPS <Text as="span" color="red.500" fontWeight="bold">*</Text>
              </Th>
            </Tr>
          </Thead>
          <Tbody>
            {rows.map((row, idx) => {
              const rKey = `row_${idx}`;
              const rRefId = rowReferenceIds[rKey] !== undefined 
                ? rowReferenceIds[rKey] 
                : (row.reference !== undefined && row.reference !== null && row.reference !== ""
                    ? row.reference 
                    : (idx === 0 || rows.length === 1 ? (foils.referenceId || foils.referenceFront || foils.referenceBack || foils.reference || "") : "")
                  );
              const savedUpsVal = id
                ? (
                    (row.childSavedUps && row.childSavedUps !== "-" ? String(row.childSavedUps).trim() : null) ||
                    (foils.upsFoilsFront && foils.upsFoilsFront !== "-" ? String(foils.upsFoilsFront).trim() : null) ||
                    (foils.upsFoilsBack && foils.upsFoilsBack !== "-" ? String(foils.upsFoilsBack).trim() : null) ||
                    (foils.ups && foils.ups !== "-" ? String(foils.ups).trim() : "")
                  )
                : "";
              const rRowUps = rowUpsValues[rKey] !== undefined ? rowUpsValues[rKey] : savedUpsVal;

              return (
                <Tr key={idx} bg={idx % 2 === 0 ? "white" : "#F8FAFC"} borderBottom={idx === rows.length - 1 ? "none" : "1px solid #EDF2F7"} _hover={{ bg: "#F1F5F9" }}>
                  {isRepeat && (
                    <Td fontSize="0.75rem" py={1.5} px={4} width="220px">
                      {(() => {
                        const isRefMissing = !String(rRefId || "").trim();
                        const refErrorMsg = errors[`reference_${idx}`] || (isRefMissing ? errors.referenceId : null);
                        const isInvalid = isRefMissing && !!refErrorMsg;
                        return (
                          <FormControl isInvalid={isInvalid}>
                            <CustomInput
                              placeholder="Enter Reference ID"
                              value={rRefId}
                              onChange={(e) => {
                                setRowReferenceIds((prev) => ({ ...prev, [rKey]: e.target.value }));
                                clearError(`reference_${idx}`);
                                clearError("referenceId");
                              }}
                              isReadOnly={isReadOnly}
                              style={{ height: "1.8rem", fontSize: "0.75rem" }}
                            />
                            {isInvalid && (
                              <FormErrorMessage fontSize="10px">
                                {refErrorMsg}
                              </FormErrorMessage>
                            )}
                          </FormControl>
                        );
                      })()}
                    </Td>
                  )}
                  <Td fontSize="0.75rem" py={2} px={4}>
                    <Text fontWeight="600" color="#2563EB">{row.jobCardNo}</Text>
                  </Td>
                  <Td fontSize="0.75rem" py={2} px={4}>
                    {row.sobNo !== "-" ? (
                      <Badge colorScheme="purple" variant="subtle" fontSize="11px" px={2} py={0.5} borderRadius="md">
                        {row.sobNo}
                      </Badge>
                    ) : "-"}
                  </Td>
                  <Td fontSize="0.75rem" py={2} px={4} color="#1E293B" fontWeight="500">{row.productName}</Td>
                  <Td fontSize="0.75rem" py={1.5} px={4} width="110px">
                    {/* Manual UPS input (compact size, empty initial value) */}
                    <FormControl isInvalid={(!rRowUps.trim() || (rRowUps.trim() && !/^[1-9]$/.test(rRowUps.trim()))) && !!errors.ups}>
                      <CustomInput
                        placeholder="UPS *"
                        value={rRowUps}
                        onChange={(e) => {
                          const raw = e.target.value;
                          const val = (raw.match(/[1-9]/g) || []).slice(0, 1).join("");
                          setRowUpsValues((prev) => ({ ...prev, [rKey]: val }));
                          if (val.trim()) clearError("ups");
                        }}
                        isReadOnly={isReadOnly}
                        style={{ height: "1.8rem", fontSize: "0.75rem", width: "70px", minWidth: "70px", maxWidth: "70px", textAlign: "center" }}
                      />
                      {(!rRowUps.trim() || (rRowUps.trim() && !/^[1-9]$/.test(rRowUps.trim()))) && errors.ups && (
                        <FormErrorMessage fontSize="10px">{errors.ups}</FormErrorMessage>
                      )}
                    </FormControl>
                  </Td>
                </Tr>
              );
            })}
          </Tbody>
        </Table>
      </Box>
    );
  };

  // Fetch dropdowns using centralized hook
  const { data: dropdowns, loading: dropdownsLoading, refetch: refetchDropdowns } = useMultipleDropdowns({
    vendors: { endpoint: "/vendor/dropdown", params: {} },
    allUsers: { endpoint: "/user/dropdown", params: {} },
  });
  const { vendors = [], allUsers = [] } = dropdowns;

  const users = useMemo(() => {
    const allDesigners = allUsers.filter((u) => u.roles?.some((r) => r.roleName === "Designer"));
    if (!isReadOnly && user && user.roles?.some((r) => r.roleName === "Designer")) {
      return allDesigners.filter((u) => u._id === user._id || u.name === user.name);
    }
    return allDesigners;
  }, [allUsers, user, isReadOnly]);
  const [isVendorOpen, setIsVendorOpen] = useState(false);
  const [newVendorName, setNewVendorName] = useState("");
  const [vendorMenuOpen, setVendorMenuOpen] = useState(false);
  const [vendorSearch, setVendorSearch] = useState("");
  const searchInputRef = useRef(null);
  const vendorMenuButtonRef = useRef(null);
  const itemRefs = useRef([]);

  const [initialFoils, setInitialFoils] = useState(null);
  const isRowUpsDirty = Object.keys(rowUpsValues).length > 0;
  const isRowRefDirty = Object.keys(rowReferenceIds).length > 0;
  const isFoilsDirty = initialFoils ? !_.isEqual(foils, initialFoils) : false;
  const isDirty = isFoilsDirty || isRowUpsDirty || isRowRefDirty;

  const normalizeComment = (c) => {
    if (!c) return "";
    if (Array.isArray(c)) return c.map(s => String(s).trim()).filter(Boolean).join(", ").toLowerCase();
    return String(c).split(",").map(s => s.trim()).filter(Boolean).join(", ").toLowerCase();
  };

  const displayPlateLogs = useMemo(() => {
    const logs = [...(foils.plateLogs || [])];
    const activeReasons = editReasons || location?.state?.editReasons || foils._editReasons;
    if (activeReasons && (Array.isArray(activeReasons) ? activeReasons.length > 0 : String(activeReasons).trim())) {
      const reasonsStr = Array.isArray(activeReasons) ? activeReasons.join(", ") : String(activeReasons);
      const targetNorm = normalizeComment(reasonsStr);
      const alreadyLogged = logs.some((log) => {
        if (log.action !== "Record Re-opened for Edit") return false;
        const logNorm = normalizeComment(log.comments);
        if (logNorm !== targetNorm) return false;
        if (log.timestamp) {
          const timeDiff = Math.abs(new Date().getTime() - new Date(log.timestamp).getTime());
          return timeDiff < 10000;
        }
        return false;
      });
      if (!alreadyLogged) {
        logs.push({
          action: "Record Re-opened for Edit",
          performedByName: user?.name || user?.userName || user?.username || "User",
          comments: reasonsStr,
          timestamp: new Date(),
        });
      }
    }
    return logs;
  }, [foils.plateLogs, foils._editReasons, editReasons, location?.state?.editReasons, user]);

  useEffect(() => {
    if (users.length > 0) {
      // A Repeat entry has no designer (its field is locked): never filled in, not even with the signed-in designer
      if (foils.modeFront === "repeat" || foils.modeBack === "repeat") return;
      if (foils.designerName || foils.designerId) {
        // The saved designer as the dropdown's value (a user id): the server keeps its name in designerName
        // (reported 2026-11-02: the Edit form cleared it, finding no user whose id was a name)
        const matched = designerOptionId(foils, users);
        if (matched) {
          if (foils.designerName !== matched) setFoils((prev) => ({ ...prev, designerName: matched }));
        } else if (!isReadOnly && !id) {
          setFoils((prev) => ({ ...prev, designerName: "" }));
        }
      } else if (user && !isReadOnly) {
        const loggedInDesigner = users.find((u) => u._id === user._id || u.name === user.name);
        if (loggedInDesigner) {
          setFoils((prev) => ({ ...prev, designerName: loggedInDesigner._id }));
        }
      }
    }
  }, [users, user, foils.designerName, foils.designerId, foils.modeFront, foils.modeBack, isReadOnly, id]);

  // ΓöÇΓöÇ KEY LOGIC ΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇ
  // True when the user has chosen "Repeat" mode. All non-status fields are
  // disabled; Status and Foils Status stay editable regardless.
  const isRepeat = foils.modeFront === "repeat" || foils.modeBack === "repeat";
  // ΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇ

  const filteredVendors = vendors.filter((v) =>
    v.vendorName && (v.vendorName || "").toLowerCase().includes(vendorSearch.toLowerCase())
  );

  useEffect(() => {
    if (vendorMenuOpen) {
      setTimeout(() => searchInputRef.current?.focus(), 0);
    }
  }, [vendorMenuOpen]);

  // Add New Vendor modal
  const vendorModal = useDisclosure();

  // Handler for new vendor created successfully
  const handleNewVendorSuccess = () => {
    refetchDropdowns();
    showSuccess("Success", "Vendor created successfully");
  };

  useEffect(() => {
    if (!id) return;
    const fetchFoils = async () => {
      try {
        const res = await foilsService.getById(id);
        if (res.status) {
          const data = res.data.data || res.data || {};
          const fType = String(data.foilType || "").toLowerCase();
          const hasFront = !!data.foilsFront && data.foilsFront !== "No" && data.foilsFront !== "false" && data.foilsFront !== false || fType.includes("front");
          const hasBack = !!data.foilsBack && data.foilsBack !== "No" && data.foilsBack !== "false" && data.foilsBack !== false || fType.includes("back");
          const isPendingStatus = (data.foilsStatus || "pending").toLowerCase() === "pending";
          const mappedData = {
            ...data,
            foilsStatus: (data.foilsStatus || "pending").toLowerCase(),
            foilsFront: hasFront || (!hasBack && !!data.foilType) || (!hasFront && !hasBack),
            foilsBack: hasBack,
            modeFront: isPendingStatus ? "new" : (data.modeFront || "new"),
            modeBack: isPendingStatus ? "new" : (data.modeBack || "new"),
            referenceId: isPendingStatus ? "" : (data.referenceFront || data.referenceBack || data.referenceId || data.reference || ""),
            sendForBlockMaking: isPendingStatus ? "No" : (data.sendForBlockMaking ? "Yes" : "No"),
            productId:
              data.productId && typeof data.productId === "object"
                ? data.productId
                : { _id: data.productId || "", productName: "" },
            vendorName: isPendingStatus ? "" : (
              data.vendorName && typeof data.vendorName === "object"
                ? data.vendorName._id
                : data.vendorName
            ),
            vendorLabel: isPendingStatus ? "" : (
              data.vendorName && typeof data.vendorName === "object"
                ? data.vendorName.vendorName
                : typeof data.vendorName === "string"
                  ? data.vendorName
                  : ""
            ),
            plateFileUrl: isPendingStatus ? "" : (data.plateFileUrl || ""),
            plateSize: isPendingStatus ? "" : (data.plateSize || ""),
            notes: isPendingStatus ? "" : (data.notes || ""),
            comments: isPendingStatus ? "" : (data.comments || ""),
            extraNotes: isPendingStatus ? "" : (data.extraNotes || ""),
            foilsFrontDesc: data.foilsFrontDesc || "",
            foilsBackDesc: data.foilsBackDesc || "",
            foilsColorFront:
              data.foilsColorFront ||
              data.artWorkId?.salesOrderBookingId?.foilsFrontSideDetails ||
              data.jobCardNo?.artWorkDetails?.find(
                (aw) =>
                  ((aw.artWorkNo || aw.artWorkNumber) &&
                    ((aw.artWorkNo || aw.artWorkNumber) === (data.artWorkId?.artWorkNumber || data.artWorkId?.artWorkNo) ||
                      (aw.artWorkNo || aw.artWorkNumber) === data.artWorkId)) ||
                  (aw.productId &&
                    (aw.productId?._id || aw.productId) ===
                    (data.artWorkId?.productId?._id ||
                      data.artWorkId?.productId ||
                      data.productId?._id ||
                      data.productId))
              )?.frontFoilsDetails ||
              (data.jobCardNo && typeof data.jobCardNo === "object"
                ? data.jobCardNo.foilsFrontSideDetails || data.jobCardNo.frontFoilsDetails
                : "") ||
              "",
            foilsColorBack:
              data.foilsColorBack ||
              data.artWorkId?.salesOrderBookingId?.foilsBackSideDetails ||
              data.jobCardNo?.artWorkDetails?.find(
                (aw) =>
                  ((aw.artWorkNo || aw.artWorkNumber) &&
                    ((aw.artWorkNo || aw.artWorkNumber) === (data.artWorkId?.artWorkNumber || data.artWorkId?.artWorkNo) ||
                      (aw.artWorkNo || aw.artWorkNumber) === data.artWorkId)) ||
                  (aw.productId &&
                    (aw.productId?._id || aw.productId) ===
                    (data.artWorkId?.productId?._id ||
                      data.artWorkId?.productId ||
                      data.productId?._id ||
                      data.productId))
              )?.backFoilsDetails ||
              (data.jobCardNo && typeof data.jobCardNo === "object"
                ? data.jobCardNo.foilsBackSideDetails || data.jobCardNo.backFoilsDetails
                : "") ||
              "",
            date: data.date ? data.date.split("T")[0] : (data.createdAt || data.jobCardNo?.createdAt || data.jobCardNo?.date ? String(data.createdAt || data.jobCardNo?.createdAt || data.jobCardNo?.date).split("T")[0] : ""),
            upsFoilsFront: data.upsFoilsFront || data.ups || "",
            upsFoilsBack: data.upsFoilsBack || data.ups || "",
            sendPlate: data.sendPlate || "No",
            plateStatus: data.plateStatus || "Not Sent",
            plateFileUrl: data.plateFileUrl || "",
            foilsImage: data.foilsImage || "",
            plateRequirements: "",
            vendorEmail: data.vendorName?.email || data.vendorName?.concernPersonEmail || "",
            emailRecipients: {
              sendToManual: false,
              sendToVendor: data.plateStatus === "Not Sent" ? true : !!(data.emailRecipients?.sendToVendor),
              manualEmail: "",
            },
            plateLogs: data.plateLogs || [],
            createdAt: data.createdAt,
            createdBy: data.createdBy || data.userId,
          };
          setFoils(_.cloneDeep(mappedData));
          setInitialFoils(_.cloneDeep(mappedData));
        }
      } catch (error) {
        console.error("Error fetching foils by id:", error);
      }
    };
    fetchFoils();
  }, [id]);

  const clearError = (field) => {
    setErrors((prev) => {
      if (!prev || !prev[field]) return prev;
      const updated = { ...prev };
      delete updated[field];
      return updated;
    });
  };

  const clearSendPlateError = (field) => {
    setSendPlateErrors((prev) => {
      if (!prev || !prev[field]) return prev;
      const updated = { ...prev };
      delete updated[field];
      return updated;
    });
  };

  const validate = (activeSendPlate = false) => {
    const newErrors = {};
    if (id && !foils.artWorkId && !foils.jobCardNo) newErrors.artWorkId = "Art Work ID is required.";
    if (!id && selectedJobCardIds.length === 0) newErrors.jobCardNo = "At least one Job Card No must be selected.";
    if (!isRepeat) {
      if (!foils.vendorName) newErrors.vendorName = "Vendor Name is required.";
      if (!foils.designerName) newErrors.designerName = "Designer Name is required.";
    } else {
      // Repeat mode: Reference ID is mandatory
      const formRows = getJobCardRows();
      let missingRef = false;
      formRows.forEach((row, idx) => {
        const rKey = `row_${idx}`;
        const rRefId = rowReferenceIds[rKey] !== undefined 
          ? rowReferenceIds[rKey] 
          : (row.reference !== undefined && row.reference !== null && row.reference !== ""
              ? row.reference 
              : (idx === 0 || formRows.length === 1 ? (foils.referenceId || foils.referenceFront || foils.referenceBack || foils.reference || "") : "")
            );
        if (!rRefId || !String(rRefId).trim()) {
          missingRef = true;
          newErrors[`reference_${idx}`] = "Reference ID is required for Repeat Job.";
        }
      });
      if (missingRef || formRows.length === 0) {
        newErrors.referenceId = "Reference ID is required for Repeat Job.";
      }
    }
    if (id && !foils.productId && !foils.jobCardNo) newErrors.productId = "Product is required.";
    if (!id && !foils.foilsFront && !foils.foilsBack && selectedJobCardIds.length === 0)
      newErrors.foils = "At least one Foil (Front/Back) must be selected.";

    // UPS is mandatory only when creating (not in update mode since fields are hidden)
    if (!id) {
      const effectiveFrontUps = String(foils.upsFoilsFront || foils.ups || "").trim();
      const effectiveBackUps = String(foils.upsFoilsBack || foils.ups || "").trim();

      if (foils.foilsFront) {
        if (!effectiveFrontUps) {
          newErrors.upsFoilsFront = "UPS Foils Front is required.";
        } else if (!/^\d+$/.test(effectiveFrontUps)) {
          newErrors.upsFoilsFront = "UPS Foils Front must be a valid number (e.g., 1, 2, 3).";
        }
      }
      if (foils.foilsBack) {
        if (!effectiveBackUps) {
          newErrors.upsFoilsBack = "UPS Foils Back is required.";
        } else if (!/^\d+$/.test(effectiveBackUps)) {
          newErrors.upsFoilsBack = "UPS Foils Back must be a valid number (e.g., 1, 2, 3).";
        }
      }
    }
    // UPS validation for all modes when creating/updating
    let missingUps = false;
    let invalidUps = false;
    let invalidUpsMsg = "";
    const formRows = getJobCardRows();
    formRows.forEach((row, idx) => {
      const rKey = `row_${idx}`;
      const savedUpsVal = id
        ? (
            (row.childSavedUps && row.childSavedUps !== "-" ? String(row.childSavedUps).trim() : null) ||
            (foils.upsFoilsFront && foils.upsFoilsFront !== "-" ? String(foils.upsFoilsFront).trim() : null) ||
            (foils.upsFoilsBack && foils.upsFoilsBack !== "-" ? String(foils.upsFoilsBack).trim() : null) ||
            (foils.ups && foils.ups !== "-" ? String(foils.ups).trim() : "")
          )
        : "";
      const val = rowUpsValues[rKey] !== undefined ? rowUpsValues[rKey] : savedUpsVal;
      if (!val || !val.trim()) {
        missingUps = true;
      } else if (!/^[1-9]$/.test(val.trim())) {
        invalidUps = true;
        invalidUpsMsg = "UPS must be a single digit from 1 to 9.";
      }
    });
    if (missingUps || formRows.length === 0) {
      newErrors.ups = "UPS is required.";
    } else if (invalidUps) {
      newErrors.ups = invalidUpsMsg;
    }

    if (!foils.status) newErrors.status = "Status is required.";

    // Trigger Send to Vendor validation when Send to Vendor = Yes
    if (activeSendPlate && !isRepeat) {
      const sendPlateValid = validateSendPlate();
      if (!sendPlateValid) {
        newErrors._sendPlate = "Please fill all mandatory Send to Vendor fields.";
      }
    } else {
      setSendPlateErrors({});
    }

    setErrors(newErrors);
    return newErrors; // Return errors object for useFormSubmit
  };

  const handleAddVendor = () => {
    if (!newVendorName.trim()) return;
    const newVendor = { _id: newVendorName, vendorName: newVendorName };
    setVendors([...vendors, newVendor]);
    setFoils({ ...foils, vendorName: newVendorName });
    setNewVendorName("");
    setIsVendorOpen(false);
  };

  // Clean helper for ObjectId fields
  const cleanId = (val) => {
    if (!val) return null;
    if (typeof val === "object") {
      const idVal = val._id || val.id || val.jobCardNo;
      if (idVal && typeof idVal === "string") return idVal.trim();
      return null;
    }
    if (typeof val === "string" && val.trim() !== "") {
      return val.trim();
    }
    return null;
  };

  // Transform form data for API
  const transformData = (data) => {
    const formRows = getJobCardRows();
    const items = formRows.map((row, idx) => {
      const rKey = `row_${idx}`;
      const savedUpsVal = id
        ? (
            (row.childSavedUps && row.childSavedUps !== "-" ? String(row.childSavedUps).trim() : null) ||
            (data?.upsFoilsFront && data?.upsFoilsFront !== "-" ? String(data.upsFoilsFront).trim() : null) ||
            (data?.upsFoilsBack && data?.upsFoilsBack !== "-" ? String(data.upsFoilsBack).trim() : null) ||
            (data?.ups && data?.ups !== "-" ? String(data.ups).trim() : "")
          )
        : "";
      const rRowUps = rowUpsValues[rKey] !== undefined ? rowUpsValues[rKey] : savedUpsVal;
      const fFront = row.detailObj?.foilsFront || row.detailObj?.foilType || data?.foilsFront || data?.foilType || "";
      const fBack = row.detailObj?.foilsBack || data?.foilsBack || "";
      const rRefId = rowReferenceIds[rKey] !== undefined 
        ? rowReferenceIds[rKey] 
        : (row.reference !== undefined && row.reference !== null && row.reference !== ""
            ? row.reference 
            : (idx === 0 || formRows.length === 1 ? (data?.referenceId || data?.referenceFront || data?.referenceBack || data?.reference || "") : "")
          );
      return {
        _id: cleanId(row.pendingRecordId) || cleanId(row.childId) || cleanId(row.detailObj?._id),
        jobCardNo: cleanId(row.jobCardObj?._id || row.jobCardNo),
        productId: cleanId(row.productId),
        artWorkId: cleanId(row.artWorkId),
        foilsFront: fFront,
        foilsBack: fBack,
        foilType: fFront,
        ups: rRowUps,
        upsFoilsFront: rRowUps,
        reference: rRefId,
        referenceFront: rRefId,
        referenceBack: rRefId,
        referenceId: rRefId,
      };
    });

    const firstRowUps = items[0]?.upsFoilsFront || items[0]?.upsFoilsBack || items[0]?.ups || data.upsFoilsFront || data.upsFoilsBack || data.ups || "";
    const firstRowRef = items[0]?.reference || items[0]?.referenceFront || items[0]?.referenceId || data?.referenceId || data?.referenceFront || data?.referenceBack || data?.reference || "";

    const payload = {
      ...data,
      foilsStatus: data.foilsStatus || "draft",
      _editReasons: editReasons || data._editReasons,
      artWorkId: cleanId(data.artWorkId),
      jobCardNo: cleanId(data.jobCardNo),
      productId: cleanId(data.productId),
      vendorName: cleanId(data.vendorName),
      designerName: cleanId(data.designerName),
      userId: cleanId(data.userId),
      items: items,
      ups: firstRowUps,
      upsFoilsFront: firstRowUps,
      upsFoilsBack: firstRowUps,
      foilsFront: data.foilsFront === true ? "Yes" : data.foilsFront === false ? "" : data.foilsFront,
      foilsBack: data.foilsBack === true ? "Yes" : data.foilsBack === false ? "" : data.foilsBack,
      foilsColorFront: Array.isArray(data.foilsColorFront) ? data.foilsColorFront.join(", ") : data.foilsColorFront || "",
      foilsColorBack: Array.isArray(data.foilsColorBack) ? data.foilsColorBack.join(", ") : data.foilsColorBack || "",
      sendForBlockMaking: data.sendForBlockMaking === "Yes",
      status: Number(data.status || 1) || 1,
      mode: (data.modeFront === "repeat" || data.modeBack === "repeat" || data.mode === "repeat") ? "repeat" : "new",
      reference: firstRowRef,
      referenceId: firstRowRef,
      referenceFront: firstRowRef,
      referenceBack: firstRowRef,
    };
    if (payload.date === "") payload.date = null;
    if (!id) {
      delete payload.artWorkId;
    }
    return payload;
  };

  useEffect(() => {
    const active = editReasons || location?.state?.editReasons;
    if (active && (Array.isArray(active) ? active.length > 0 : String(active).trim())) {
      setFoils((prev) => ({ ...prev, _editReasons: active }));
    }
  }, [editReasons, location?.state?.editReasons]);

  const getTargetTab = (status) => {
    const s = String(status || "").toLowerCase().trim();
    if (s === "complete" || s === "sent" || s === "completed") return "complete";
    if (s === "pending") return "pending";
    return "draft";
  };

  // useFormSubmit hook for standardized form submission
  const { submit, isSubmitting } = useFormSubmit({
    createFn: foilsService.create,
    updateFn: foilsService.update,
    id,
    setSubmitting: setLoading,
    setErrors,
    validate: () => validate(),
    transformData,
    onSuccess: (res, msg) => {
      showSuccess("Success", msg);
      const targetTab = getTargetTab(foils.foilsStatus);
      if (onClose) onClose(targetTab);
      else navigate("/admin/foils", { state: { activeTab: targetTab } });
    },
    onError: (msg) => showError("Error", msg),
  });

  const handleSubmit = async (isSendPlateArg = false, stayOnPageArg = false, isFromSendPlateButtonArg = false) => {
    if (loading || isSubmitting || sendPlateLoading) return;
    const isEvent = isSendPlateArg && typeof isSendPlateArg === 'object' && (isSendPlateArg.nativeEvent || isSendPlateArg._reactName || isSendPlateArg.preventDefault);
    const isSendPlate = isEvent ? false : (typeof isSendPlateArg === 'boolean' ? isSendPlateArg : !!isSendPlateArg);
    const stayOnPage = isEvent ? false : !!stayOnPageArg;
    const isFromSendPlateButton = isEvent ? false : !!isFromSendPlateButtonArg;

    const isSend = isSendPlate || foils.sendPlate === "Yes";
    if (!id) {
      const newErrors = validate(isSend);
      if (Object.keys(newErrors).length > 0) {
        setErrors(newErrors);
        return;
      }
      if (selectedJobCardIds.length === 0) {
        setErrors({ jobCardNo: "At least one Job Card No must be selected." });
        return;
      }

      if (!isFromSendPlateButton) {
        setLoading(true);
      }
      try {
        const cleanId = (v) => {
          if (!v) return v;
          const s = typeof v === "object" && v !== null ? (v._id || v.id || "") : String(v);
          return s.includes("__sub_") ? s.split("__sub_")[0] : s;
        };

        const formRows = getJobCardRows();
        const firstRow = formRows[0];
        const primaryJcObj = firstRow?.jobCardObj;
        const primaryJcId = cleanId(primaryJcObj?._id || selectedJobCardIds[0]);
        const primaryProdId = cleanId(firstRow?.productId);
        const primaryArtWorkId = cleanId(firstRow?.artWorkId);
        const formRecordIds = formRows.map((r) => cleanId(r.pendingRecordId || r.childId || r.artWorkId || r.detailObj?._id)).filter(Boolean);
        const initialRecordIds = (initialSelectedRows || []).map((r) => cleanId(r._id)).filter(Boolean);
        const selectedRecordIds = [...new Set([...initialRecordIds, ...formRecordIds])];

        const formJcIds = formRows.map((r) => cleanId(r.jobCardObj?._id || r.jobCardNo)).filter(Boolean);
        const allJobCardIds = [...new Set([...selectedJobCardIds.map(cleanId), ...formJcIds])].filter(Boolean);

        const primaryRecordId = id || (selectedRecordIds.length > 0 ? selectedRecordIds[0] : null);
        const secondaryRecordIds = selectedRecordIds.length > 1 ? selectedRecordIds.slice(1) : (id && selectedRecordIds.length > 0 ? selectedRecordIds.filter(sId => String(sId) !== String(id)) : []);

        const items = formRows.map((row, idx) => {
          const rKey = `row_${idx}`;
          const rRowUps = rowUpsValues[rKey] !== undefined ? rowUpsValues[rKey] : "";
          const fFront = row.detailObj?.foilsFront || row.detailObj?.foilType || foils.foilsFront || foils.foilType || "";
          const fBack = row.detailObj?.foilsBack || foils.foilsBack || "";
          const rRefId = rowReferenceIds[rKey] !== undefined ? rowReferenceIds[rKey] : (row.reference || foils.referenceId || foils.referenceFront || foils.referenceBack || foils.reference || "");
          const rowJcObj = row.jobCardObj || {};
          const jcNoStr = row.jobCardNo || rowJcObj.jobCardNo || rowJcObj.pendingJobCardNo || "";
          const prodNameStr = row.productName || rowJcObj.pendingProductName || row.detailObj?.productName || "";
          return {
            _id: row.pendingRecordId || row.childId || row.artWorkId || row.detailObj?._id,
            jobCardNo: cleanId(rowJcObj.realJobCardId || rowJcObj._id || primaryJcId),
            pendingJobCardNo: typeof jcNoStr === "string" && jcNoStr !== "-" && !/^[a-f\d]{24}$/i.test(jcNoStr) ? jcNoStr : undefined,
            artWorkId: cleanId(row.artWorkId),
            productId: cleanId(row.productId),
            productName: prodNameStr !== "-" ? prodNameStr : undefined,
            sobNo: row.sobNo !== "-" ? row.sobNo : undefined,
            foilsFront: fFront,
            foilsBack: fBack,
            foilType: fFront,
            ups: rRowUps,
            upsFoilsFront: rRowUps,
            reference: rRefId,
            referenceFront: rRefId,
            referenceBack: rRefId,
            referenceId: rRefId,
          };
        });

        const firstRowRef = items[0]?.reference || items[0]?.referenceFront || items[0]?.referenceId || foils.referenceId || foils.referenceFront || foils.referenceBack || foils.reference || "";

        const payload = transformData({
          ...foils,
          sendPlate: (isSend || foils.sendPlate === "Yes") ? "Yes" : (foils.sendPlate || "No"),
          emailRecipients: (isSend || foils.sendPlate === "Yes")
            ? { ...foils.emailRecipients, sendToVendor: true }
            : foils.emailRecipients,
          foilsStatus: "draft",
          jobCardNo: primaryJcId,
          pendingJobCardNo: items[0]?.pendingJobCardNo || (typeof firstRow?.jobCardNo === "string" && firstRow.jobCardNo !== "-" ? firstRow.jobCardNo : undefined),
          jobCardNos: allJobCardIds,
          selectedFoilIds: selectedRecordIds,
          secondaryFoilIds: secondaryRecordIds,
          productId: primaryProdId,
          productName: items[0]?.productName || (firstRow?.productName !== "-" ? firstRow?.productName : undefined),
          artWorkId: primaryArtWorkId,
          items: items,
          ups: items[0]?.ups || "",
          upsFoilsFront: items[0]?.upsFoilsFront || "",
          upsFoilsBack: items[0]?.ups || "",
          reference: firstRowRef,
          referenceId: firstRowRef,
          referenceFront: firstRowRef,
          referenceBack: firstRowRef,
        });

        let createdId = null;
        if (primaryRecordId) {
          const updateRes = await foilsService.update(primaryRecordId, payload);
          const updatedObj = updateRes?.data?.data || updateRes?.data || updateRes;
          createdId = updatedObj?._id || primaryRecordId;
          for (let i = 1; i < items.length; i++) {
            const secItem = items[i];
            const secId = secondaryRecordIds[i - 1] || secItem._id;
            if (secId && typeof secId === "string" && /^[0-9a-fA-F]{24}$/.test(secId.trim())) {
              await foilsService.update(secId, {
                foilsStatus: "draft_child",
                upsFoilsFront: secItem.upsFoilsFront || secItem.ups,
                upsFoilsBack: secItem.upsFoilsBack || secItem.ups,
                ups: secItem.upsFoilsFront || secItem.ups,
                foilType: secItem.foilType || secItem.foilsFront,
                reference: secItem.reference || secItem.referenceId,
                referenceFront: secItem.referenceFront || secItem.reference,
              });
            }
          }
        } else {
          const createRes = await foilsService.create(payload);
          const createdObj = createRes?.data?.data || createRes?.data || createRes;
          createdId = createdObj?._id || createdObj?.id;
        }

        if ((isSend || foils.sendPlate === "Yes") && createdId && !isRepeat) {
            const rawFoilVId = typeof foils.vendorName === 'object' ? foils.vendorName?._id : foils.vendorName;
            const validFoilVId = (rawFoilVId && /^[a-f\d]{24}$/i.test(String(rawFoilVId)))
              ? String(rawFoilVId)
              : (vendors.find(v => v.vendorName === rawFoilVId || v.name === rawFoilVId)?._id || rawFoilVId);

            const sendPayload = {
              plateRequirements: foils.plateRequirements || "",
              plateFileUrl: foils.plateFileUrl || "",
              emailRecipients: (isSend || foils.sendPlate === "Yes")
                ? { ...foils.emailRecipients, sendToVendor: true }
                : foils.emailRecipients,
              vendorId: validFoilVId,
              vendorName: validFoilVId,
              designerName: foils.designerName,
              modeFront: foils.modeFront || "new",
              modeBack: foils.modeBack || "new",
              mode: foils.mode || "new",
            };
          await foilsService.sendPlate(createdId, sendPayload);
        }

        showSuccess("Success", isSend ? "Foils Plate sent to vendor successfully." : "Draft Foils entry created successfully");

        if (stayOnPage && createdId) {
          try {
            const freshRes = await foilsService.getById(createdId);
            const freshData = freshRes?.data?.data || freshRes?.data || freshRes;
            if (freshData) {
              setFoils((prev) => ({
                ...prev,
                ...freshData,
                _id: createdId,
                id: createdId,
              }));
            }
          } catch (e) {
            setFoils((prev) => ({ ...prev, _id: createdId, id: createdId }));
          }
          return createdId;
        }

        const targetTab = getTargetTab("draft");
        if (onClose) onClose(targetTab);
        else navigate("/admin/foils", { state: { activeTab: targetTab } });
      } catch (err) {
        console.error("Error creating Foils entry:", err);
        showError("Error", err?.message || "Failed to create Foils entry");
      } finally {
        setLoading(false);
      }
    } else {
      submit(foils);
    }
  };

  const [sendPlateErrors, setSendPlateErrors] = useState({});
  const [sendPlateLoading, setSendPlateLoading] = useState(false);

  const validateSendPlate = () => {
    const newErrors = {};
    let hasTopErrors = false;
    const topErrors = {};

    if (!foils.designerName) {
      topErrors.designerName = "Designer Name must be selected.";
      hasTopErrors = true;
    }
    if (!foils.vendorName) {
      topErrors.vendorName = "Vendor Name must be selected.";
      hasTopErrors = true;
    }

    setErrors((prev) => {
      const updated = { ...prev, ...topErrors };
      if (!topErrors.designerName) delete updated.designerName;
      if (!topErrors.vendorName) delete updated.vendorName;
      return updated;
    });

    if (!foils.emailRecipients?.sendToManual && !foils.emailRecipients?.sendToVendor) {
      newErrors.emailRecipients = "Select at least one recipient (Vendor or Any Other(CC)).";
    }

    if (foils.emailRecipients?.sendToManual) {
      const manualEmailVal = (foils.emailRecipients?.manualEmail || "").trim();
      const emailRegexStrict = /^[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}$/i;
      if (!manualEmailVal) {
        newErrors.manualEmail = "Email address is required when Any Other(CC) is selected.";
      } else if (!emailRegexStrict.test(manualEmailVal)) {
        newErrors.manualEmail = "Invalid email address.";
      } else if (foils.emailRecipients?.sendToVendor) {
        const vendorId = typeof foils.vendorName === 'object' ? foils.vendorName?._id : foils.vendorName;
        const selectedVendorFromList = vendors.find((v) => v._id === vendorId);
        const defaultEmail =
          (typeof foils.vendorName === 'object' ? (foils.vendorName?.email || foils.vendorName?.concernPersonEmail) : null) ||
          selectedVendorFromList?.email ||
          selectedVendorFromList?.concernPersonEmail || "";
        const currentVendorEmail = (foils.vendorEmail !== undefined ? foils.vendorEmail : defaultEmail || "").trim().toLowerCase();
        if (currentVendorEmail && manualEmailVal.toLowerCase() === currentVendorEmail) {
          newErrors.manualEmail = "Duplicate email address.";
        }
      }
    }

    if (!foils.foilsImage) {
      newErrors.foilsImage = "Foils Image is required.";
    }



    const driveUrl = foils.plateFileUrl?.trim();
    if (!driveUrl) {
      newErrors.plateFileUrl = "Google Drive file link is required.";
    } else if (!/https?:\/\/(?:www\.)?drive\.google\.com\//i.test(driveUrl)) {
      newErrors.plateFileUrl = "Please enter a valid Google Drive file link.";
    }

    setSendPlateErrors(newErrors);
    return Object.keys(newErrors).length === 0 && !hasTopErrors;
  };

  // Auto-clear emailRecipients error when a valid vendor email is available
  useEffect(() => {
    if (!foils.emailRecipients?.sendToVendor) return;
    if (!sendPlateErrors.emailRecipients) return;
    const vendorId = typeof foils.vendorName === 'object' ? foils.vendorName?._id : foils.vendorName;
    if (!vendorId) {
      if (sendPlateErrors.emailRecipients?.includes("This vendor has no registered email")) {
        clearSendPlateError("emailRecipients");
      }
      return;
    }
    const selectedVendorFromList = vendors.find((v) => v._id === vendorId);
    const vendorEmail =
      foils.vendorEmail ||
      (typeof foils.vendorName === 'object' ? (foils.vendorName?.email || foils.vendorName?.concernPersonEmail) : null) ||
      selectedVendorFromList?.email ||
      selectedVendorFromList?.concernPersonEmail;
    if (vendorEmail) {
      clearSendPlateError("emailRecipients");
    }
  }, [foils.vendorName, foils.emailRecipients, sendPlateErrors.emailRecipients, vendors]);

  const handleSendPlate = async () => {
    if (loading || isSubmitting || sendPlateLoading) return;
    if (!validateSendPlate()) return;
    setSendPlateLoading(true);
    try {
      if (!id) {
        setFoils((prev) => ({
          ...prev,
          sendPlate: "Yes",
          emailRecipients: { ...prev.emailRecipients, sendToVendor: true },
        }));
        await handleSubmit(true, true, true);
        return;
      }
      const isResend = foils.plateStatus && foils.plateStatus !== "Not Sent";
      const rawFoilVId2 = typeof foils.vendorName === 'object' ? foils.vendorName?._id : foils.vendorName;
      const validFoilVId2 = (rawFoilVId2 && /^[a-f\d]{24}$/i.test(String(rawFoilVId2)))
        ? String(rawFoilVId2)
        : (vendors.find(v => v.vendorName === rawFoilVId2 || v.name === rawFoilVId2)?._id || rawFoilVId2);

      const payload = {
        plateRequirements: foils.plateRequirements || "",
        emailRecipients: foils.emailRecipients,
        plateFileUrl: foils.plateFileUrl,
        foilsImage: foils.foilsImage,
        vendorName: validFoilVId2,
        vendorId: validFoilVId2,
        designerName: foils.designerName,
        modeFront: foils.modeFront || "new",
        modeBack: foils.modeBack || "new",
        mode: foils.mode || "new",
      };

      const res = await foilsService.sendPlate(id, payload);

      const newLogs = res.data?.plateLogs || [];
      const lastLog = newLogs[newLogs.length - 1];
      const isFailed = lastLog && lastLog.action === "Email Delivery Failure";
      if (!isFailed) {
        showSuccess("Success", isResend ? "Email resent to vendor successfully." : "Foils Plate sent to vendor successfully.");
      }
      const resVendorId =
        (typeof res.data?.vendorName === 'object' ? res.data?.vendorName?._id : res.data?.vendorName) ||
        (typeof res.data?.vendorId === 'object' ? res.data?.vendorId?._id : res.data?.vendorId);

      const resVendorLabel =
        (typeof res.data?.vendorName === 'object' ? res.data?.vendorName?.vendorName : res.data?.vendorName) ||
        (typeof res.data?.vendorId === 'object' ? res.data?.vendorId?.vendorName : null);

      setFoils((prev) => ({
        ...prev,
        vendorName: resVendorId || prev.vendorName,
        vendorLabel: resVendorLabel || prev.vendorLabel,
        plateStatus: res.data?.plateStatus || prev.plateStatus,
        sendPlate: res.data?.sendPlate || prev.sendPlate,
        plateFileUrl: res.data?.plateFileUrl || prev.plateFileUrl,
        plateRequirements: "",
        vendorEmail: res.data?.vendorName?.email || res.data?.vendorName?.concernPersonEmail || prev.vendorEmail,
        emailRecipients: {
          sendToManual: false,
          sendToVendor: res.data?.plateStatus === "Not Sent" ? true : !!(res.data?.emailRecipients?.sendToVendor),
          manualEmail: "",
        },
        plateLogs: res.data?.plateLogs || prev.plateLogs,
      }));
    } catch (err) {
      showError("Error", err?.data?.message || err?.message || "Failed to send foils plate.");
    } finally {
      setSendPlateLoading(false);
    }
  };

  const getPlateStatusColor = (status) => {
    switch (status) {
      case "Sent to Vendor": return "blue";
      case "Viewed": return "purple";
      default: return "gray";
    }
  };

  const formatDisplayDateTime = (dateString) => {
    if (!dateString) return "";
    const d = new Date(dateString);
    if (isNaN(d.getTime())) return "";
    const day = String(d.getDate()).padStart(2, "0");
    const month = String(d.getMonth() + 1).padStart(2, "0");
    const year = d.getFullYear();
    const hours = String(d.getHours()).padStart(2, "0");
    const minutes = String(d.getMinutes()).padStart(2, "0");
    return `${day}/${month}/${year} ${hours}:${minutes}`;
  };



  return (
    <>
      <Helmet>
        <title>{`${isReadOnly ? "View" : id ? "Update" : "Create"} Foils | Parthoffset`}</title>
      </Helmet>

        {/* Foils Image Preview Modal with Print & Zoom */}
        <Modal isOpen={isImageOpen} onClose={() => { setZoomIdx(0); onImageClose(); }} size="full">
          <ModalOverlay />
          <ModalContent bg="gray.900" h="100vh" display="flex" flexDirection="column" overflow="hidden">
            <ModalHeader color="white">Foils Image Preview</ModalHeader>
            <HStack position="absolute" top={3} right={3} spacing={3}>
              <Button size="sm" isDisabled={zoomIdx <= 0} onClick={() => setZoomIdx(prev => Math.max(0, prev - 1))} title="Zoom Out" variant="outline" color="white" borderColor="gray.600" _hover={{ bg: "whiteAlpha.200" }} minW="32px" p={0}>-</Button>
              <Box color="white" fontSize="sm" fontWeight="bold" minW="46px" textAlign="center" userSelect="none">{Math.round(zoomLevels[zoomIdx] * 100)}%</Box>
              <Button size="sm" isDisabled={zoomIdx >= zoomLevels.length - 1} onClick={() => setZoomIdx(prev => Math.min(zoomLevels.length - 1, prev + 1))} title="Zoom In" variant="outline" color="white" borderColor="gray.600" _hover={{ bg: "whiteAlpha.200" }} minW="32px" p={0}>+</Button>
              <Box w="1px" h="20px" bg="gray.600" mx={1} />
              <Button
                size="sm"
                colorScheme="blue"
                onClick={() => {
                  if (!foils.foilsImage) return;
                  const imageUrl = `${photoUrl}/${foils.foilsImage}`;
                  const printWindow = window.open('', '_blank');
                  printWindow.document.write(`
                    <html>
                      <head><title>Foils Image</title></head>
                      <body style="margin:0;display:flex;justify-content:center;align-items:center;min-height:100vh;background:#000;">
                        <img src="${imageUrl}" style="max-width:100%;max-height:100vh;" onload="window.print();" />
                      </body>
                    </html>
                  `);
                  printWindow.document.close();
                }}
              >
                Print
              </Button>
              <IconButton
                aria-label="Close"
                icon={<CloseIcon />}
                size="sm"
                variant="ghost"
                color="white"
                _hover={{ bg: "whiteAlpha.200" }}
                onClick={() => { setZoomIdx(0); onImageClose(); }}
              />
            </HStack>
            <ModalBody
              p={0}
              flex={1}
              display="flex"
              flexDirection="column"
              alignItems="center"
              overflow="hidden"
            >
              <Box
                w="100%"
                h="100%"
                display="flex"
                flexDirection="column"
                alignItems={zoomIdx === 0 ? "center" : "flex-start"}
                p={4}
                overflow="auto"
                userSelect="none"
                css={{
                  "&::-webkit-scrollbar": { width: "10px", height: "10px" },
                  "&::-webkit-scrollbar-track": { background: "rgba(255,255,255,0.05)" },
                  "&::-webkit-scrollbar-thumb": { background: "rgba(255,255,255,0.2)", borderRadius: "5px" },
                  "&::-webkit-scrollbar-thumb:hover": { background: "rgba(255,255,255,0.3)" }
                }}
              >
                <Box
                  w={`${zoomLevels[zoomIdx] * 100}%`}
                  maxW={zoomIdx === 0 ? "1100px" : "none"}
                  transition="width 0.15s ease-out"
                  position="relative"
                >
                  <Image
                    src={foils.foilsImage ? `${photoUrl}/${foils.foilsImage}` : noImage}
                    fallbackSrc={noImage}
                    alt="Foils Image Preview"
                    objectFit="contain"
                    w="100%"
                    h="auto"
                    display="block"
                  />
                </Box>
              </Box>
            </ModalBody>
          </ModalContent>
        </Modal>

      {/* foils update form */}
      <FormLayout>
        {/* New / Repeat Radio */}
        <RadioGroup
          onChange={(val) => {
            const updates = { modeFront: val, modeBack: val, referenceId: "" };
            updates.plateRequirements = initialFoils?.plateRequirements || "";
            updates.plateFileUrl = initialFoils?.plateFileUrl || "";
            updates.emailRecipients = initialFoils?.emailRecipients || { sendToManual: false, sendToVendor: false, manualEmail: "" };

            if (val === "repeat") {
              updates.sendForBlockMaking = "";
              updates.vendorName = "";
              updates.vendorLabel = "";
              updates.date = "";
              updates.designerName = "";
              updates.upsFoilsFront = "";
              updates.foilsFrontDesc = "";
              updates.upsFoilsBack = "";
              updates.foilsBackDesc = "";
              updates.status = "1";
              if (!id) updates.foilsStatus = "pending";
            } else if (val === "new") {
              // Avoid carrying repeat UPS values into New mode
              updates.upsFoilsFront = "";
              updates.upsFoilsBack = "";
            }
            setErrors({}); // Clear validation messages when switching modes
            setFoils({ ...foils, ...updates });
          }}
          value={isRepeat ? "repeat" : "new"}
          isDisabled={isReadOnly || Boolean(id)}
          mb={4}
        >
          <Stack direction="row" spacing={4} alignItems="center" color="gray.500" fontWeight="medium" fontSize="sm">
            <Radio value="new" size="sm" colorScheme="blue" isDisabled={isReadOnly || Boolean(id)}>New</Radio>
            <Radio value="repeat" size="sm" colorScheme="blue" isDisabled={isReadOnly || Boolean(id)}>Repeat</Radio>
          </Stack>
        </RadioGroup>



        <Box mb={6}>
          <SectionLayout>
            <VStack align="stretch" spacing={3} w="100%">
              {/* Job Card No Selection Field */}
              <FormControl isRequired={!id} isInvalid={errors.jobCardNo} maxW={{ base: "100%", md: "480px" }}>
                <CustomFormLabel>Job Card No</CustomFormLabel>
                {!id ? (
                  <CustomMultiSelect
                    placeholder={pendingJobCardsLoading ? "Loading Job Cards..." : "Select Job Card No"}
                    isLoading={pendingJobCardsLoading}
                    noOptionsMessage="No pending Job Cards available"
                    options={(pendingJobCards || []).filter(Boolean).map((j) => {
                      const parentId = String(j._id || j.id || "");
                      const details = Array.isArray(j.artWorkDetails) && j.artWorkDetails.length > 0
                        ? j.artWorkDetails
                        : (Array.isArray(j.artWork) ? j.artWork : []);
                      const jcNo = j.jobCardNo || j.pendingJobCardNo || j.jobCardNumber || (typeof j.jobCardNo === "object" ? j.jobCardNo?.jobCardNo : "") || "";
                      const jcPrefix = jcNo && jcNo !== "-" ? `${jcNo} - ` : "";

                      const subOptions = details.length > 1
                        ? details.map((d, idx) => {
                            const sobName = d.sobNo || d.salesOrderBookingId?.sobNo || `SOB-${idx + 1}`;
                            const prodName = d.productName || d.productId?.productName || d.product?.productName || "";
                            const label = prodName ? `${jcPrefix}${sobName} (${prodName})` : `${jcPrefix}${sobName}`;
                            return {
                              value: `${parentId}__sub_${idx}`,
                              label: label,
                              parentValue: parentId,
                            };
                          })
                        : undefined;

                      return {
                        value: parentId,
                        label: getJobCardLabel(j),
                        subOptions: subOptions,
                      };
                    })}
                    customDisplayLabel={(val) => {
                      if (!val) return "-";
                      const valStr = String(val);

                      if (valStr.includes("__sub_")) {
                        const parts = valStr.split("__sub_");
                        const pId = parts[0];
                        const sIdx = parseInt(parts[1], 10);
                        const card = (pendingJobCards || []).find((c) => String(c._id || c.id || "") === pId);
                        if (card && card.artWorkDetails && card.artWorkDetails[sIdx]) {
                          const d = card.artWorkDetails[sIdx];
                          const jcNo = card.jobCardNo || card.pendingJobCardNo || card.jobCardNumber || (typeof card.jobCardNo === "object" ? card.jobCardNo?.jobCardNo : "") || "";
                          const jcPrefix = jcNo && jcNo !== "-" ? `${jcNo} - ` : "";
                          const sobName = d.sobNo || d.salesOrderBookingId?.sobNo || "SOB";
                          const prodName = d.productName || d.productId?.productName || "";
                          return prodName ? `${jcPrefix}${sobName} (${prodName})` : `${jcPrefix}${sobName}`;
                        }
                      }

                      const foundData = (selectedJobCardsData || []).find((card) => {
                        if (!card) return false;
                        const cId = String(card._id || "");
                        const cJcNo = typeof card.jobCardNo === "object" && card.jobCardNo !== null ? String(card.jobCardNo.jobCardNo || card.jobCardNo._id || "") : String(card.jobCardNo || "");
                        return cId === valStr || (cJcNo && cJcNo === valStr);
                      });
                      if (foundData) {
                        const lbl = getJobCardLabel(foundData);
                        if (lbl && lbl !== "-") return lbl;
                      }

                      const foundInitial = (initialSelectedRows || []).find((r) => {
                        if (!r) return false;
                        if (String(r._id || "") === valStr) return true;
                        const jc = r.jobCardNo;
                        if (typeof jc === "object" && jc !== null && (String(jc._id || "") === valStr || String(jc.jobCardNo || "") === valStr)) return true;
                        if (typeof jc === "string" && String(jc) === valStr) return true;
                        return false;
                      });
                      if (foundInitial) {
                        const lbl = getJobCardLabel(foundInitial);
                        if (lbl && lbl !== "-") return lbl;
                      }

                      const foundPending = (pendingJobCards || []).find((card) => {
                        if (!card) return false;
                        const cId = String(card._id || "");
                        const cJcNo = typeof card.jobCardNo === "object" && card.jobCardNo !== null ? String(card.jobCardNo.jobCardNo || card.jobCardNo._id || "") : String(card.jobCardNo || "");
                        return cId === valStr || (cJcNo && cJcNo === valStr);
                      });
                      if (foundPending) {
                        const lbl = getJobCardLabel(foundPending);
                        if (lbl && lbl !== "-") return lbl;
                      }

                      if (typeof val === "string" && val.length < 20) return val;
                      return "-";
                    }}
                    value={selectedJobCardIds}
                    onChange={(selected) => {
                      setSelectedJobCardIds(selected);
                      clearError("jobCardNo");
                    }}
                    style={{ height: "1.5rem", fontSize: "0.75rem" }}
                  />
                ) : (
                  <CustomInput
                    placeholder="Job Card No"
                    value={displayJobCardNos}
                    isReadOnly={true}
                    isDisabled={isReadOnly}
                    style={{
                      height: "1.5rem", fontSize: "0.75rem",
                      backgroundColor: "#E2E8F0", color: "black", cursor: "not-allowed",
                    }}
                  />
                )}
                {errors.jobCardNo && <FormErrorMessage>{errors.jobCardNo}</FormErrorMessage>}
              </FormControl>

              {/* Selected Job Cards Compact Details Table */}
              {renderJobCardDetailsTable()}

              <SimpleGrid columns={{ base: 1, md: 4 }} spacing={4} w="100%" mt={2}>


              {/* Vendor Name ΓÇö disabled when repeat */}
              <FormControl isRequired={!isRepeat} isInvalid={errors.vendorName}>
                <CustomFormLabel>Vendor Name</CustomFormLabel>
                <Menu
                  isOpen={vendorMenuOpen && !isRepeat}
                  onClose={() => { setVendorMenuOpen(false); setVendorSearch(""); }}
                  isLazy
                  matchWidth
                >
                  <MenuButton
                    ref={vendorMenuButtonRef}
                    as={Button}
                    isDisabled={isReadOnly || isRepeat}   // ΓåÉ disabled on repeat
                    width="100%"
                    bg="transparent"
                    _hover={{ bg: "transparent" }}
                    _active={{ bg: "transparent" }}
                    _expanded={{ bg: "transparent" }}
                    _disabled={{
                      opacity: 1, color: "black", bg: "gray.50",
                      cursor: "not-allowed", borderColor: "#e2e8f0",
                    }}
                    rightIcon={<ChevronDownIcon color="gray.500" />}
                    onClick={() => !isReadOnly && !isRepeat && setVendorMenuOpen((p) => !p)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault();
                        !isReadOnly && !isRepeat && setVendorMenuOpen(true);
                      }
                    }}
                    borderRadius="md"
                    size="xs"
                    border={errors.vendorName ? "1px solid red" : "1px solid #e2e8f0"}
                    boxShadow={errors.vendorName ? "0px 0px 0px 1px #E53E3E" : ""}
                    h="1.5rem"
                    textAlign="left"
                    justifyContent="flex-start"
                    fontWeight="normal"
                    fontSize="0.75rem"
                    color={foils.vendorName ? "black" : "gray.400"}
                    px={3}
                  >
                    <Text noOfLines={1} flex={1} textAlign="left">
                      {vendors.find((o) => o._id === (typeof foils.vendorName === 'object' ? foils.vendorName?._id : foils.vendorName))?.vendorName ||
                        foils.vendorLabel ||
                        "Select Vendor Name"}
                    </Text>
                  </MenuButton>
                  <Portal>
                    <MenuList
                      p={2} zIndex={1600} maxH="300px" overflowY="auto" minW="260px"
                      sx={{
                        "&::-webkit-scrollbar": { width: "4px" },
                        "&::-webkit-scrollbar-thumb": { background: "#CBD5E0", borderRadius: "10px" },
                      }}
                    >
                      <Input
                        ref={searchInputRef}
                        placeholder="Search vendor..."
                        size="xs" mb={2} borderRadius="md"
                        value={vendorSearch}
                        autoFocus
                        onClick={(e) => e.stopPropagation()}
                        onChange={(e) => setVendorSearch(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === "Tab") {
                            vendorMenuButtonRef.current?.focus();
                            setVendorMenuOpen(false);
                          } else if (e.key === "ArrowDown") {
                            e.preventDefault(); e.stopPropagation();
                            if (filteredVendors.length > 0) itemRefs.current[0]?.focus();
                          } else if (e.key === "Enter") {
                            if (filteredVendors.length > 0) {
                              const selected = filteredVendors[0];
                              setFoils((prev) => ({ ...prev, vendorName: selected._id, vendorLabel: selected.vendorName, vendorEmail: selected.vendorEmail || selected.email || "" }));
                              clearError("vendorName");
                              setVendorMenuOpen(false); setVendorSearch("");
                            }
                          }
                        }}
                      />
                      <MenuItem fontSize="xs" color="blue.500" fontWeight="medium"
                        _hover={{ bg: "#275B9B", color: "white" }}
                        _focus={{ bg: "#275B9B", color: "white" }}
                        onClick={() => { setVendorMenuOpen(false); vendorModal.onOpen(); }}
                        onKeyDown={(e) => {
                          if (e.key === "Enter" || e.key === " ") {
                            e.preventDefault();
                            setVendorMenuOpen(false);
                            vendorModal.onOpen();
                          }
                        }}
                      >
                        ➕ Add New Vendor
                      </MenuItem>
                      {filteredVendors.length === 0 && vendorSearch && (
                        <Box p={2}><Text fontSize="xs" color="gray.500">No vendors found</Text></Box>
                      )}
                      {filteredVendors.map((v, index) => (
                        <MenuItem
                          key={v._id}
                          ref={(el) => (itemRefs.current[index] = el)}
                          fontSize="xs" borderRadius="sm"
                          bg={v._id === foils.vendorName ? "blue.50" : undefined}
                          fontWeight={v._id === foils.vendorName ? "semibold" : "normal"}
                          color={v._id === foils.vendorName ? "blue.700" : "inherit"}
                          _hover={{ bg: "#275B9B", color: "white" }}
                          _focus={{ bg: "#275B9B", color: "white" }}
                          onClick={() => {
                            setFoils((prev) => ({ ...prev, vendorName: v._id, vendorLabel: v.vendorName, vendorEmail: v.vendorEmail || v.email || "" }));
                            clearError("vendorName");
                            setVendorMenuOpen(false); setVendorSearch("");
                          }}
                          onKeyDown={(e) => {
                            if (e.key === "Enter" || e.key === " ") {
                              e.preventDefault();
                              setFoils((prev) => ({ ...prev, vendorName: v._id, vendorLabel: v.vendorName, vendorEmail: v.vendorEmail || v.email || "" }));
                              clearError("vendorName");
                              setVendorMenuOpen(false); setVendorSearch("");
                            } else if (e.key === "ArrowDown") {
                              e.preventDefault();
                              if (index < filteredVendors.length - 1) itemRefs.current[index + 1]?.focus();
                            } else if (e.key === "ArrowUp") {
                              e.preventDefault();
                              if (index === 0) searchInputRef.current?.focus();
                              else itemRefs.current[index - 1]?.focus();
                            }
                          }}
                        >
                          <Box>
                            <Text>{v.vendorName}</Text>
                            {(v.vendorEmail || v.email) && (
                              <Text fontSize="10px" opacity={0.8} mt="-2px">
                                {v.vendorEmail || v.email}
                              </Text>
                            )}
                          </Box>
                        </MenuItem>
                      ))}
                    </MenuList>
                  </Portal>
                </Menu>
                {errors.vendorName && <FormErrorMessage>{errors.vendorName}</FormErrorMessage>}
              </FormControl>

              {/* Designer Name ΓÇö disabled when repeat */}
              <FormControl isRequired={!isRepeat} isInvalid={errors.designerName}>
                <CustomFormLabel>Designer Name</CustomFormLabel>
                <CustomSelect isLoading={dropdownsLoading}
                  placeholder="Select Designer Name"
                  value={foils.designerName || ""}
                  onChange={(e) => {
                    setFoils((prev) => ({ ...prev, designerName: e.target.value }));
                    if (e.target.value) clearError("designerName");
                  }}
                  isReadOnly={isReadOnly || isRepeat}   // ΓåÉ disabled on repeat
                  isDisabled={isRepeat}
                  style={{ height: "1.5rem", fontSize: "0.75rem" }}
                >
                  {users.map((u) => (
                    <option key={u._id} value={u._id}>{u.name}</option>
                  ))}
                </CustomSelect>
                {errors.designerName && <FormErrorMessage>{errors.designerName}</FormErrorMessage>}
              </FormControl>

              {!id || isReadOnly ? (
                <FormControl>
                  <CustomFormLabel>Date</CustomFormLabel>
                  <InputGroup>
                    <InputMask
                      mask="99/99/9999"
                      value={toDisplayDate(foils.date)}
                      onChange={(e) => {
                        const stateVal = toStateDate(e.target.value);
                        setFoils({ ...foils, date: stateVal });
                      }}
                      disabled={isReadOnly || isRepeat}
                    >
                      {(inputProps) => (
                        <CustomInput
                          {...inputProps}
                          placeholder="DD/MM/YYYY"
                          isReadOnly={isReadOnly || isRepeat}
                          style={{ height: "1.5rem", fontSize: "0.75rem" }}
                          onKeyDown={(e) => {
                            if (inputProps.onKeyDown) inputProps.onKeyDown(e);
                            if (e.key === "Enter" && !isReadOnly && !isRepeat) {
                              e.preventDefault();
                              dateInputRef.current?.showPicker();
                            }
                          }}
                        />
                      )}
                    </InputMask>
                    <InputRightElement h="1.5rem">
                      <Box
                        onClick={() => !isReadOnly && !isRepeat && dateInputRef.current?.showPicker()}
                        tabIndex={-1}
                        aria-hidden="true"
                        cursor={isReadOnly || isRepeat ? "default" : "pointer"}
                        display="flex"
                        alignItems="center"
                        justifyContent="center"
                        h="100%"
                        px={2}
                      >
                        <CalendarIcon color="gray.600" focusable={false} w="0.75rem" h="0.75rem" />
                      </Box>
                      <input
                        type="date"
                        ref={dateInputRef}
                        value={foils.date || ""}
                        max={today}
                        tabIndex={-1}
                        aria-hidden="true"
                        style={{
                          position: "absolute",
                          top: 0,
                          left: 0,
                          opacity: 0,
                          width: "100%",
                          height: "100%",
                          cursor: "pointer",
                          pointerEvents: "none",
                          zIndex: -1,
                        }}
                        onChange={(e) => setFoils({ ...foils, date: e.target.value })}
                      />
                    </InputRightElement>
                  </InputGroup>
                </FormControl>
              ) : null}

              {/* Foil Front fields ΓÇö Color only (read-only) */}
              {foils.foilsFront && (
                <>
                  <FormControl>
                    <CustomFormLabel>Foils Color Front</CustomFormLabel>
                    <CustomInput
                      placeholder="Foils Color Front"
                      value={foils.foilsColorFront || ""}
                      isReadOnly={true}
                      isDisabled={isReadOnly}
                      style={{
                        height: "1.5rem", fontSize: "0.75rem",
                        backgroundColor: "#E2E8F0", color: "black", cursor: "not-allowed",
                      }}
                    />
                  </FormControl>
                </>
              )}

              {/* Foil Back fields ΓÇö Color only (read-only) */}
              {foils.foilsBack && (
                <>
                  <FormControl>
                    <CustomFormLabel>Foils Color Back</CustomFormLabel>
                    <CustomInput
                      placeholder="Foils Color Back"
                      value={foils.foilsColorBack || ""}
                      isReadOnly={true}
                      isDisabled={isReadOnly}
                      style={{
                        height: "1.5rem", fontSize: "0.75rem",
                        backgroundColor: "#E2E8F0", color: "black", cursor: "not-allowed",
                      }}
                    />
                  </FormControl>
                </>
              )}

              {/* Status ΓÇö ALWAYS editable regardless of repeat/new */}
              <StatusSelect
                formData={foils}
                setFormData={setFoils}
                errors={errors}
                isReadOnly={isReadOnly}   // ΓåÉ Passing isRepeat here
              />

              {/* Foils Status ΓÇö ALWAYS visible regardless of repeat/new */}
              <FormControl>
                <CustomFormLabel>Foils Status</CustomFormLabel>
                <CustomSelect
                  value={foils.foilsStatus || "draft"}
                  onChange={(e) => setFoils((prev) => ({ ...prev, foilsStatus: e.target.value }))}
                  isReadOnly={isReadOnly}
                  style={{ height: "1.5rem", fontSize: "0.75rem" }}
                >
                  {foils.foilsStatus === "pending" && <option value="pending" disabled>Pending</option>}
                  <option value="draft">Draft</option>
                  <option value="complete">Complete</option>
                </CustomSelect>
              </FormControl>

              {/* === NEW: Send Plate dropdown === */}
              {!isRepeat && (
                <FormControl w="max-content">
                  <CustomFormLabel fontSize="sm" fontWeight="bold" whiteSpace="nowrap">
                    Send Foil to Vendor
                  </CustomFormLabel>
                  <CustomSelect
                    value={foils.sendPlate || "No"}
                    onChange={(e) =>
                      setFoils((prev) => ({ ...prev, sendPlate: e.target.value, emailRecipients: { ...prev.emailRecipients, sendToVendor: e.target.value === "Yes" } }))
                    }
                    isReadOnly={isReadOnly || (foils.plateStatus && foils.plateStatus !== "Not Sent")}
                    style={{ height: "1.5rem", fontSize: "0.8rem", fontWeight: "bold" }}
                  >
                    <option value="No">No</option>
                    <option value="Yes">Yes</option>
                  </CustomSelect>
                </FormControl>
              )}
              {id && (
                <CreatedInfoFields
                  createdAt={foils.createdAt}
                  createdBy={foils.createdBy || foils.userId}
                  colSpan={2}
                />
              )}
            </SimpleGrid>
          </VStack>
        </SectionLayout>
        </Box>

        {/* ================================================================
            NEW SECTION: Send Plate to Vendor
        ================================================================= */}
        {foils.sendPlate === "Yes" && !isRepeat && (
          <Box mb={8}>
            <Divider mt={4} mb={0} />
            <Flex justify="space-between" align="center" mt={2} mb={2}>
              <Text fontSize="md" fontWeight="bold" color={"#4C585B"}>
                Send Foils to Vendor
              </Text>
              {foils.plateStatus !== "Not Sent" && (
                <Badge colorScheme={getPlateStatusColor(foils.plateStatus)} fontSize="0.7rem" px={2} py={1}>
                  {foils.plateStatus}
                </Badge>
              )}
            </Flex>

            {/* Step 1: Send Plate to Vendor */}
            <SectionLayout>
              <VStack spacing={4} align="stretch" w="100%">
                <Grid templateColumns="repeat(24, 1fr)" gap={4} w="100%">
                  <GridItem gridColumn={{ base: "span 24", md: "span 12" }}>
                    <VStack spacing={3} align="stretch">
                      <FormControl isInvalid={sendPlateErrors.plateRequirements}>
                        <CustomFormLabel>Requirements</CustomFormLabel>
                        <AutoResizeTextarea
                          placeholder="Enter requirements/instructions for the vendor..."
                          value={foils.plateRequirements}
                          onChange={(e) => {
                            setFoils((prev) => ({ ...prev, plateRequirements: e.target.value }));
                            if (e.target.value.trim()) clearSendPlateError("plateRequirements");
                          }}
                          fontSize="0.75rem"
                          isDisabled={isReadOnly}
                          rows={2}
                        />
                        {sendPlateErrors.plateRequirements && (
                          <FormErrorMessage>{sendPlateErrors.plateRequirements}</FormErrorMessage>
                        )}
                      </FormControl>

                        {/* ---- Foils Image Upload (Required) ---- */}
                        <FormControl isRequired isInvalid={!!sendPlateErrors.foilsImage}>
                          <CustomFormLabel>Foils Image</CustomFormLabel>
                          <HStack spacing={2} align="center">
                            <Box
                              w="80px"
                              h="60px"
                              border="1px solid #CBD5E0"
                              borderRadius="md"
                              overflow="hidden"
                              cursor={foils.foilsImage ? "pointer" : "copy"}
                              onClick={() => {
                                if (foils.foilsImage) {
                                  onImageOpen();
                                  return;
                                }
                                if (isReadOnly) return;
                                document.getElementById("foilsImageInput")?.click();
                              }}
                              bg="gray.50"
                              title={foils.foilsImage ? "Click to preview" : "Click to select image"}
                            >
                              <Image
                                src={foils.foilsImage ? `${photoUrl}/${foils.foilsImage}` : noImage}
                                fallbackSrc={noImage}
                                alt="Foils Image"
                                objectFit="cover"
                                w="100%"
                                h="100%"
                              />
                            </Box>
                            {!isReadOnly && (
                              <HStack spacing={1}>
                                {foils.foilsImage && (
                                  <Button
                                    size="xs"
                                    onClick={() => document.getElementById("foilsImageInput")?.click()}
                                    colorScheme="blue"
                                    variant="outline"
                                    fontSize="0.75rem"
                                    p={2}
                                    height="1.5rem"
                                  >
                                    Change
                                  </Button>
                                )}
                                {foils.foilsImage && (
                                  <IconButton
                                    aria-label="Remove"
                                    icon={<DeleteIcon />}
                                    size="xs"
                                    colorScheme="red"
                                    variant="ghost"
                                    h="1.5rem"
                                    minW="1.5rem"
                                    onClick={() => {
                                      setFoils({ ...foils, foilsImage: "" });
                                      const fileInput = document.getElementById("foilsImageInput");
                                      if (fileInput) fileInput.value = "";
                                    }}
                                  />
                                )}
                              </HStack>
                            )}
                          </HStack>
                          <Text fontSize="10px" color="gray.500" mt={1}>
                            Image size must be less than 2MB.
                          </Text>
                          <Input
                            id="foilsImageInput"
                            type="file"
                            accept="image/*"
                            display="none"
                            onChange={async (e) => {
                              const file = e.target.files[0];
                              if (!file) return;
                              if (file.size > 2 * 1024 * 1024) {
                                showError("File too large", "Image size must be less than 2MB.");
                                return;
                              }
                              try {
                                const uploaded = await fileUpload(file, "foils");
                                setFoils((prev) => ({ ...prev, foilsImage: uploaded[0] }));
                                clearSendPlateError("foilsImage");
                              } catch (err) {
                                console.error("Error uploading foils image", err);
                                showError("Upload failed", err?.message || "Failed to upload image.");
                              }
                              e.target.value = null;
                            }}
                          />
                          {sendPlateErrors.foilsImage && (
                            <FormErrorMessage>{sendPlateErrors.foilsImage}</FormErrorMessage>
                          )}
                        </FormControl>

                        <FormControl isInvalid={sendPlateErrors.plateFileUrl}>
                          <CustomFormLabel>
                            Google Drive Link (.cdr / .pdf) <Text as="span" color="red.500">*</Text>
                          </CustomFormLabel>
                          <HStack spacing={3}>
                            <CustomInput
                              type="url"
                              placeholder="Paste Google Drive link here (.cdr or .pdf)"
                              value={foils.plateFileUrl || ""}
                              onChange={(e) => {
                                const val = e.target.value;
                                setFoils((prev) => ({ ...prev, plateFileUrl: val }));
                                if (val.trim() && /https?:\/\/(?:www\.)?drive\.google\.com\//i.test(val.trim())) {
                                  clearSendPlateError("plateFileUrl");
                                }
                              }}
                              isReadOnly={isReadOnly}
                              style={{ height: "1.5rem", fontSize: "0.75rem" }}
                            />
                            {!isReadOnly && (() => {
                              const lastSendLog = [...(foils.plateLogs || [])]
                                .reverse()
                                .find((log) => (log.action && log.action.includes("Sent to Vendor")) || log.action === "Email Delivery Failure");
                              const isFailed = lastSendLog?.action === "Email Delivery Failure";
                              const isNotSentYet = !lastSendLog;
                              const showSendButton = isNotSentYet || isFailed;
                              if (!showSendButton) return null;
                              const buttonLabel = isFailed ? "Resend Email" : "Send Foils to Vendor";
                              return (
                                <Button
                                  type="button"
                                  size="sm"
                                  colorScheme={isFailed ? "teal" : "blue"}
                                  isLoading={sendPlateLoading}
                                  isDisabled={sendPlateLoading || loading || isSubmitting}
                                  onClick={handleSendPlate}
                                  minW="140px"
                                  flexShrink={0}
                                >
                                  {buttonLabel}
                                </Button>
                              );
                            })()}
                          </HStack>
                          {sendPlateErrors.plateFileUrl && (
                            <FormErrorMessage>{sendPlateErrors.plateFileUrl}</FormErrorMessage>
                          )}
                        </FormControl>
                    </VStack>
                  </GridItem>

                  <GridItem gridColumn={{ base: "span 24", md: "span 12" }}>
                    <FormControl isInvalid={sendPlateErrors.emailRecipients} mb={(foils.emailRecipients?.sendToVendor || foils.emailRecipients?.sendToManual) ? 2 : 0}>
                      <CustomFormLabel>
                        Email Recipients <Text as="span" color="red.500">*</Text>
                      </CustomFormLabel>

                      <SimpleGrid columns={{ base: 1, md: 2 }} spacing={4}>
                        <VStack align="stretch" spacing={1.5}>
                          <Checkbox
                            size="sm"
                            isChecked={foils.emailRecipients?.sendToVendor}
                            isDisabled={isReadOnly}
                            onChange={(e) => {
                              setFoils((prev) => ({
                                ...prev,
                                emailRecipients: { ...prev.emailRecipients, sendToVendor: e.target.checked },
                              }));
                              clearSendPlateError("emailRecipients");
                            }}
                          >
                            Vendor Email
                          </Checkbox>
                          {foils.emailRecipients?.sendToVendor && (
                            (() => {
                              const vendorId = typeof foils.vendorName === 'object' ? foils.vendorName?._id : foils.vendorName;
                              const selectedVendorFromList = vendors.find((v) => v._id === vendorId);
                              const vendorEmail =
                                foils.vendorEmail ||
                                selectedVendorFromList?.email ||
                                selectedVendorFromList?.concernPersonEmail;
                              const hasVendor = !!vendorId && vendorId !== "";

                              return (
                                <Box>
                                  {!hasVendor ? (
                                    <Text fontSize="xs" color="red.500">
                                      Please select a Vendor Name from the top dropdown first.
                                    </Text>
                                  ) : vendorEmail ? (
                                    <FormControl>
                                      <CustomInput
                                        value={vendorEmail}
                                        isReadOnly={true}
                                        style={{ height: "1.5rem", fontSize: "0.75rem", backgroundColor: "#F7FAFC", color: "#2F855A", fontWeight: "bold" }}
                                      />
                                    </FormControl>
                                  ) : null}
                                </Box>
                              );
                            })()
                          )}
                        </VStack>

                        <VStack align="stretch" spacing={1.5}>
                          <Checkbox
                            size="sm"
                            isChecked={foils.emailRecipients?.sendToManual}
                            isDisabled={isReadOnly}
                            onChange={(e) => {
                              setFoils((prev) => ({
                                ...prev,
                                emailRecipients: { ...prev.emailRecipients, sendToManual: e.target.checked },
                              }));
                              clearSendPlateError("emailRecipients");
                            }}
                          >
                            Any Other(CC)
                          </Checkbox>
                          {foils.emailRecipients?.sendToManual && (
                            <FormControl isInvalid={!!sendPlateErrors.manualEmail}>
                              <CustomInput
                                type="email"
                                placeholder="Enter email address"
                                value={foils.emailRecipients?.manualEmail || ""}
                                onChange={(e) => {
                                  const val = e.target.value;
                                  setFoils((prev) => ({
                                    ...prev,
                                    emailRecipients: { ...prev.emailRecipients, manualEmail: val },
                                  }));
                                  const emailRegexStrict = /^[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}$/i;
                                  if (val.trim() && emailRegexStrict.test(val.trim())) {
                                    clearSendPlateError("manualEmail");
                                    clearSendPlateError("emailRecipients");
                                  }
                                }}
                                onBlur={() => {
                                  const manualEmailVal = (foils.emailRecipients?.manualEmail || "").trim();
                                  const emailRegexStrict = /^[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}$/i;
                                  if (manualEmailVal && !emailRegexStrict.test(manualEmailVal)) {
                                    setSendPlateErrors((prev) => ({ ...prev, manualEmail: "Invalid email address." }));
                                  } else if (!manualEmailVal) {
                                    setSendPlateErrors((prev) => ({ ...prev, manualEmail: "Email address is required when Any Other(CC) is selected." }));
                                  } else {
                                    const vendorId = typeof foils.vendorName === 'object' ? foils.vendorName?._id : foils.vendorName;
                                    const selectedVendorFromList = vendors.find((v) => v._id === vendorId);
                                    const defaultEmail =
                                      (typeof foils.vendorName === 'object' ? (foils.vendorName?.email || foils.vendorName?.concernPersonEmail) : null) ||
                                      selectedVendorFromList?.email ||
                                      selectedVendorFromList?.concernPersonEmail || "";
                                    const currentVendorEmail = (foils.vendorEmail !== undefined ? foils.vendorEmail : defaultEmail || "").trim().toLowerCase();
                                    if (foils.emailRecipients?.sendToVendor && currentVendorEmail && manualEmailVal.toLowerCase() === currentVendorEmail) {
                                      setSendPlateErrors((prev) => ({ ...prev, manualEmail: "Duplicate email address." }));
                                    }
                                  }
                                }}
                                isReadOnly={isReadOnly}
                                style={{ height: "1.5rem", fontSize: "0.75rem" }}
                              />
                              {sendPlateErrors.manualEmail && (
                                <FormErrorMessage>{sendPlateErrors.manualEmail}</FormErrorMessage>
                              )}
                            </FormControl>
                          )}
                        </VStack>
                      </SimpleGrid>

                      {sendPlateErrors.emailRecipients && (
                        <FormErrorMessage>{sendPlateErrors.emailRecipients}</FormErrorMessage>
                      )}
                    </FormControl>
                  </GridItem>
                </Grid>
              </VStack>
            </SectionLayout>

          </Box>
        )}

        {/* Plate History & Tracking */}
        {(id || foils._id) && displayPlateLogs.length > 0 && (
          <>
            <Divider mt={6} mb={2} />
            <Text fontSize="md" fontWeight="bold" color={"#4C585B"} mb={4}>
              History & Tracking
            </Text>
            {(() => {
              const uniquePlateLogs = (displayPlateLogs || []).filter((log, idx, arr) => {
                if (log.action === "Email Delivery Failure") return true;
                const normComment = normalizeComment(log.comments);
                const logTime = log.timestamp ? new Date(log.timestamp).getTime() : 0;
                const firstIdx = arr.findIndex((l) => {
                  if (l.action !== log.action) return false;
                  if (normalizeComment(l.comments) !== normComment) return false;
                  const lTime = l.timestamp ? new Date(l.timestamp).getTime() : 0;
                  if (logTime && lTime) {
                    return Math.abs(logTime - lTime) < 300000;
                  }
                  return true;
                });
                return firstIdx === idx;
              });

              if (uniquePlateLogs.length === 0) return null;

              return (
                <Box overflowX="auto" bg="white" borderRadius="md" shadow="sm" border="1px solid" borderColor="gray.200" p={2}>
                  <Table size="sm" variant="simple">
                    <Thead bg="gray.50">
                      <Tr>
                        <Th fontSize="10px">Date & Time</Th>
                        <Th fontSize="10px">Action</Th>
                        <Th fontSize="10px">User</Th>
                        <Th fontSize="10px">Details / Comments</Th>
                      </Tr>
                    </Thead>
                    <Tbody>
                      {uniquePlateLogs.map((log, i) => {
                        let badgeColor = "gray";
                        if (log.action === "Sent to Vendor") badgeColor = "blue";
                        else if (log.action.includes("Viewed") || log.action.includes("Downloaded")) badgeColor = "purple";
                        else if (log.action.includes("Edit") || log.action.includes("Re-opened")) badgeColor = "orange";
                        else if (log.action === "Approved") badgeColor = "green";
                        else if (log.action === "Rejected" || log.action.includes("Failure")) badgeColor = "red";

                        return (
                          <Tr key={i}>
                            <Td fontSize="xs" whiteSpace="nowrap" color="gray.600">
                              {formatDisplayDateTime(log.timestamp)}
                            </Td>
                            <Td>
                              <Badge colorScheme={badgeColor} fontSize="2xs" px={2} py={0.5} borderRadius="full">
                                {log.action}
                              </Badge>
                            </Td>
                            <Td fontSize="xs" fontWeight="medium" color="gray.700">
                              {log.performedByName || log.performedByRole || "User"}
                            </Td>
                            <Td fontSize="xs" color="gray.700" whiteSpace="normal" minW="200px" maxW="400px">
                              {log.comments ? (
                                <Box
                                  as="pre"
                                  whiteSpace="pre-wrap"
                                  wordBreak="break-word"
                                  fontFamily="inherit"
                                  fontSize="xs"
                                  color="gray.700"
                                  m={0}
                                  p={0}
                                >
                                  {log.comments}
                                </Box>
                              ) : "-"}
                            </Td>
                          </Tr>
                        );
                      })}
                    </Tbody>
                  </Table>
                </Box>
              );
            })()}
          </>
        )}

        {/* Buttons */}
        <StepReceived
          path="foils"
          id={id}
          words="foil block"
          plateStatus={foils.plateStatus}
          vendor={foils.vendorName}
          isReadOnly={isReadOnly}
          onChange={(doc) => setFoils((prev) => ({ ...prev, plateStatus: doc?.plateStatus, foilsStatus: doc?.foilsStatus }))}
        />
        <ButtonsLayout>
          {!isReadOnly ? (
            <>
              <CustomButton
                onClick={() => handleSubmit()}
                isLoading={loading || isSubmitting}
                isDisabled={loading || isSubmitting || sendPlateLoading || (id ? !isDirty : false)}
                style={{ height: "1.5rem", fontSize: "0.75rem" }}
              >
                {id ? "Update" : "Create +"}
              </CustomButton>
              <CustomButton
                designType={3}
                isDisabled={loading || isSubmitting || sendPlateLoading}
                onClick={() => {
                  if (onClose) onClose();
                  else {
                    const currentStatus = foils.foilsStatus || "draft";
                    const tabMap = { draft: "draft", complete: "complete", pending: "pending" };
                    navigate("/admin/foils", { state: { activeTab: tabMap[currentStatus] || "draft" } });
                  }
                }}
                style={{ height: "1.5rem", fontSize: "0.75rem" }}
              >
                Cancel
              </CustomButton>
            </>
          ) : (
            <CustomButton designType={3} onClick={onClose} style={{ height: "1.5rem", fontSize: "0.75rem" }}>
              Close
            </CustomButton>
          )}
        </ButtonsLayout>
      </FormLayout>

      {/* Add New Vendor Modal */}
      <CustomVendorModel
        isOpen={vendorModal.isOpen}
        onClose={vendorModal.onClose}
        onSuccess={handleNewVendorSuccess}
      />
    </>
  );
}
