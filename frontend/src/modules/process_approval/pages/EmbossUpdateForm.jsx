import _ from "../../../utils/lodashLite";
import { useEffect, useState, useRef, useMemo } from "react";
import { Helmet } from "react-helmet";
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
  Portal,
  Text,
  Box,
  Flex,
  Radio,
  RadioGroup,
  Stack,
  useDisclosure,
  Checkbox,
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
  InputGroup,
  InputRightElement,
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
import { ChevronDownIcon, DownloadIcon, CalendarIcon, DeleteIcon, CloseIcon } from "@chakra-ui/icons";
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
import AutoResizeTextarea from "../../../components/common/AutoResizeTextarea";
import CustomMultiSelect from "../../../shared/components/forms/CustomMultiSelect";
import CustomDateTimePicker from "../../../shared/components/forms/CustomDateTimePicker";
import StatusSelect from "../../../Admin/components/StatusSelect";
import { embossService } from "../../../api/services";
import { useFormState } from "../../../hooks/useFormState.jsx";
import { useMultipleDropdowns } from "../../../hooks/useDropdownData";
import { useFormData } from "../../../hooks/useFormData";
import { useFormSubmit } from "../../../hooks/useFormSubmit";
import { useUser } from "../../../Admin/context/UserContext";
import { getToday, toDisplayDate, toStateDate } from "../../../utils/dateUtils";

const EMBOSS_TYPE_OPTIONS = ["Brand Name", "Brail", "Picture"];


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

export default function EmbossForm({ id: propId, isReadOnly = false, initialEditReasons, onClose, initialSelectedRows: propInitialSelectedRows = [] }) {
  const location = useLocation();
  const editReasons = initialEditReasons || location?.state?.editReasons;
  const initialSelectedRows = propInitialSelectedRows.length > 0 ? propInitialSelectedRows : (location?.state?.selectedRows || []);
  const {
    id,
    navigate,
    loading, setLoading,
    errors, setErrors,
    showSuccess, showError,
  } = useFormState({ propId, isReadOnly });
  const { isOpen: isImageOpen, onOpen: onImageOpen, onClose: onImageClose } = useDisclosure();
  const { user } = useUser();

  const [emboss, setEmboss] = useState({
    status: "1",
    embossStatus: "draft",
    plateStatus: "Not Sent",
    mode: "new",
    sendForBlock: "",
    embossType: [],
    date: "",
    embossImage: "",
  });

  const [rowEmbossTypes, setRowEmbossTypes] = useState({});
  const [rowUpsValues, setRowUpsValues] = useState({});
  const [rowReferenceIds, setRowReferenceIds] = useState({});
  const [pendingJobCards, setPendingJobCards] = useState([]);
  const [pendingJobCardsLoading, setPendingJobCardsLoading] = useState(false);
  const [selectedJobCardIds, setSelectedJobCardIds] = useState([]);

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
                { embossStatus: "pending" },
                { embossStatus: null },
                { embossStatus: "" },
                { embossStatus: { $exists: false } },
              ],
              status: 1,
            })
          );
          const embossRes = await fetch(`${serverUrl}/emboss?filter=${pendingFilter}&join=productId,artWorkId,jobCardNo,jobCardNos&limit=500`, {
            headers: {
              Authorization: `Bearer ${localStorage.getItem("admin_accessToken")}`,
            },
          });
          const embossJson = await embossRes.json();

          const pendingMap = new Map();
          if (embossJson.status && embossJson.data) {
            const list = Array.isArray(embossJson.data.data) ? embossJson.data.data : (Array.isArray(embossJson.data) ? embossJson.data : []);
            list.forEach((item) => {
              const s = (item.embossStatus || "").toLowerCase();
              if (s && s !== "pending") return;

              const itemArt = typeof item.artWorkId === "object" ? item.artWorkId : null;
              const itemProd = typeof item.productId === "object" ? item.productId : null;
              const itemJc = typeof item.jobCardNo === "object" ? item.jobCardNo : null;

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
  }, [id, pendingJobCards, selectedJobCardIds, initialSelectedRows]);

  const autoProductName = useMemo(() => {
    if (id) {
      return typeof emboss.productId === "object" ? emboss.productId?.productName || "" : emboss.productId || "";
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
  }, [id, emboss?.productId, selectedJobCardsData]);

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
      const isPending = (emboss.embossStatus || "pending").toLowerCase() === "pending";
      let selectedItems = isPending
        ? [emboss]
        : (Array.isArray(emboss.selectedEmbossIds) && emboss.selectedEmbossIds.length > 0
            ? emboss.selectedEmbossIds
            : (Array.isArray(emboss.selectedFoilIds) && emboss.selectedFoilIds.length > 0 ? emboss.selectedFoilIds : []));

      if (!id && (emboss.embossStatus || emboss.foilsStatus || "").toLowerCase() === "pending") {
        const curArtId = String(typeof emboss.artWorkId === "object" ? emboss.artWorkId?._id : (emboss.artWorkId || ""));
        const curSob = String(typeof emboss.artWorkId === "object" ? emboss.artWorkId?.sobNo || emboss.artWorkId?.salesOrderBookingId?.sobNo : (emboss.sobNo || ""));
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
        // Find any shared populated jobCardNo object across all selected items or parent emboss
        const sharedJcObj = selectedItems.find((item) => item && typeof item.jobCardNo === "object" && item.jobCardNo !== null && item.jobCardNo.jobCardNo)?.jobCardNo ||
          (typeof emboss.jobCardNo === "object" && emboss.jobCardNo !== null ? emboss.jobCardNo : null);

        const sharedJcNo = sharedJcObj?.jobCardNo || (typeof emboss.jobCardNo === "string" && emboss.jobCardNo.length < 20 ? emboss.jobCardNo : null);

        // Find any shared product name across all selected items or parent emboss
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
        (typeof emboss.productId === "object" ? emboss.productId?.productName : null);

        selectedItems.forEach((child, idx) => {
          if (!child) return;
          const childObj = (typeof child === "object" && child !== null) ? child : {};
          const jcObj = (typeof childObj.jobCardNo === "object" && childObj.jobCardNo !== null)
            ? childObj.jobCardNo
            : (sharedJcObj || {});

          const art = (typeof childObj.artWorkId === "object" && childObj.artWorkId !== null) ? childObj.artWorkId : ((typeof emboss.artWorkId === "object" && emboss.artWorkId !== null) ? emboss.artWorkId : null);
          const prod = (typeof childObj.productId === "object" && childObj.productId !== null) ? childObj.productId : ((typeof emboss.productId === "object" && emboss.productId !== null) ? emboss.productId : null);

          let sobNo = art?.sobNo || art?.salesOrderBookingId?.sobNo || childObj?.sobNo || childObj?.artWorkId?.sobNo || childObj?.artWorkId?.salesOrderBookingId?.sobNo || emboss.artWorkId?.sobNo || emboss.artWorkId?.salesOrderBookingId?.sobNo;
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
            childObj.productName ||
            childObj.productId?.productName ||
            art?.productName ||
            art?.product?.productName ||
            art?.productId?.productName ||
            childObj.artWorkId?.productName ||
            childObj.artWorkId?.product?.productName ||
            childObj.artWorkId?.productId?.productName ||
            sharedProdName ||
            (typeof emboss.productId === "object" ? emboss.productId?.productName : null) ||
            emboss.productName ||
            emboss.artWorkId?.productName ||
            emboss.artWorkId?.product?.productName ||
            emboss.artWorkId?.productId?.productName;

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
            (typeof emboss.jobCardNo === "object" && emboss.jobCardNo !== null ? emboss.jobCardNo.jobCardNo : (typeof emboss.jobCardNo === "string" && emboss.jobCardNo.length < 20 && !/^[a-f\d]{24}$/i.test(emboss.jobCardNo) ? emboss.jobCardNo : null)) ||
            (Array.isArray(emboss.jobCardNos) && emboss.jobCardNos.length > 0 ? (typeof emboss.jobCardNos[0] === "object" ? emboss.jobCardNos[0]?.jobCardNo : (typeof emboss.jobCardNos[0] === "string" && emboss.jobCardNos[0].length < 20 && !/^[a-f\d]{24}$/i.test(emboss.jobCardNos[0]) ? emboss.jobCardNos[0] : null)) : null);

          const jcNo = (rawJc && typeof rawJc === "string" && rawJc.trim() !== "" && rawJc !== "[object Object]") ? rawJc : (sharedJcNo || "-");

          const childSavedUps = childObj.upsEmboss || childObj.ups || (idx === 0 ? (emboss.upsEmboss || emboss.ups) : null);
          const ups = (childSavedUps && childSavedUps !== "-") ? String(childSavedUps).trim() : "";
          const childRef = childObj.reference || childObj.referenceId || (idx === 0 ? (emboss.reference || emboss.referenceId || "") : "");
          const embType = Array.isArray(childObj.embossType) && childObj.embossType.length > 0
            ? childObj.embossType
            : (typeof childObj.embossType === "string" && childObj.embossType
                ? [childObj.embossType]
                : (Array.isArray(emboss.embossType) ? emboss.embossType : (typeof emboss.embossType === "string" && emboss.embossType ? [emboss.embossType] : [])));

          rows.push({
            jobCardNo: jcNo,
            productName: prodName,
            sobNo: sobNo,
            ups: ups,
            childSavedUps: childSavedUps,
            reference: childRef,
            artWorkId: childObj.artWorkId?._id || childObj.artWorkId || emboss.artWorkId?._id || emboss.artWorkId,
            productId: childObj.productId?._id || childObj.productId || emboss.productId?._id || emboss.productId,
            jobCardObj: jcObj,
            detailObj: childObj,
            embossType: embType,
            childId: childObj._id || child,
          });
        });
        return rows;
      }

      const allJcs = Array.isArray(emboss.jobCardNos) && emboss.jobCardNos.length > 0
        ? emboss.jobCardNos
        : (emboss.jobCardNo ? [emboss.jobCardNo] : []);

      if (allJcs.length > 0) {
        allJcs.forEach((j) => {
          if (!j) return;
          const jcObj = (typeof j === "object" && j !== null) ? j : {};
          const jcNo = jcObj.jobCardNo || (typeof j === "string" && j.length < 20 ? j : null) || (typeof emboss.jobCardNo === "object" && emboss.jobCardNo !== null ? emboss.jobCardNo?.jobCardNo : null) || "-";
          const details = jcObj.artWorkDetails || [];
          const artWorks = Array.isArray(jcObj.artWork) ? jcObj.artWork : [];

          if (details.length > 0) {
            const currentSob = emboss.sobNo || (typeof emboss.artWorkId === "object" ? emboss.artWorkId?.sobNo || emboss.artWorkId?.salesOrderBookingId?.sobNo : null);
            const currentArtId = String(typeof emboss.artWorkId === "object" ? emboss.artWorkId?._id : (emboss.artWorkId || ""));
            const currentProdId = String(typeof emboss.productId === "object" ? emboss.productId?._id : (emboss.productId || ""));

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
              if (!d) return;
              const childSavedUps = idx === 0 ? (emboss.upsEmboss || emboss.ups) : (d.upsEmboss || d.ups);
              const ups = (childSavedUps && childSavedUps !== "-") ? String(childSavedUps).trim() : "";
              const childRef = idx === 0 ? (emboss.reference || emboss.referenceId || "") : (d.reference || "");
              const embType = Array.isArray(emboss.embossType) && emboss.embossType.length > 0 ? emboss.embossType : (typeof emboss.embossType === "string" && emboss.embossType ? [emboss.embossType] : []);

              rows.push({
                jobCardNo: jcNo,
                productName: d.productName || d.productId?.productName || "-",
                sobNo: d.sobNo || d.salesOrderBookingId?.sobNo || "-",
                ups: ups,
                childSavedUps: childSavedUps,
                reference: childRef,
                artWorkId: d.artWorkId || d._id || emboss.artWorkId,
                productId: d.productId?._id || d.productId || emboss.productId,
                jobCardObj: jcObj,
                detailObj: d,
                embossType: embType,
                childId: d._id,
              });
            });
          } else if (artWorks.length > 0) {
            artWorks.forEach((aw, idx) => {
              if (!aw) return;
              const childSavedUps = idx === 0 ? (emboss.upsEmboss || emboss.ups) : (aw.upsEmboss || aw.ups);
              const ups = (childSavedUps && childSavedUps !== "-") ? String(childSavedUps).trim() : "";
              const childRef = idx === 0 ? (emboss.reference || emboss.referenceId || "") : (aw.reference || "");
              const embType = Array.isArray(emboss.embossType) && emboss.embossType.length > 0 ? emboss.embossType : (typeof emboss.embossType === "string" && emboss.embossType ? [emboss.embossType] : []);

              rows.push({
                jobCardNo: jcNo,
                productName: aw.productName || aw.product?.productName || "-",
                sobNo: aw.sobNo || aw.salesOrderBookingId?.sobNo || "-",
                ups: ups,
                childSavedUps: childSavedUps,
                reference: childRef,
                artWorkId: aw._id || aw || emboss.artWorkId,
                productId: aw.product?._id || aw.product || emboss.productId,
                jobCardObj: jcObj,
                detailObj: aw,
                embossType: embType,
                childId: aw._id,
              });
            });
          } else {
            const childSavedUps = emboss.upsEmboss || emboss.ups;
            const ups = (childSavedUps && childSavedUps !== "-") ? String(childSavedUps).trim() : "";
            const childRef = emboss.reference || emboss.referenceId || "";
            const embType = Array.isArray(emboss.embossType) && emboss.embossType.length > 0 ? emboss.embossType : (typeof emboss.embossType === "string" && emboss.embossType ? [emboss.embossType] : []);

            rows.push({
              jobCardNo: jcNo,
              productName: typeof emboss.productId === "object" ? emboss.productId?.productName || "-" : "-",
              sobNo: typeof emboss.artWorkId === "object" ? emboss.artWorkId?.sobNo || "-" : "-",
              ups: ups,
              childSavedUps: childSavedUps,
              reference: childRef,
              artWorkId: emboss.artWorkId?._id || emboss.artWorkId,
              productId: emboss.productId?._id || emboss.productId,
              jobCardObj: jcObj,
              detailObj: {},
              embossType: embType,
              childId: id,
            });
          }
        });
        return rows;
      }
    }

    if (initialSelectedRows && Array.isArray(initialSelectedRows) && initialSelectedRows.length > 0) {
      initialSelectedRows.forEach((r, idx) => {
        const jc = r.jobCardNo && typeof r.jobCardNo === "object" ? r.jobCardNo : null;
        const jcId = jc?._id ? String(jc._id) : (typeof r.jobCardNo === "string" ? String(r.jobCardNo) : String(r._id));

        const matchedJcObj = jc || selectedJobCardsData.find((j) => String(j._id || j.jobCardNo || "") === jcId || String(j._id || "") === String(r.jobCardNo || "")) || (typeof emboss.jobCardNo === "object" && emboss.jobCardNo !== null ? emboss.jobCardNo : null);

        const rawJcNo =
          matchedJcObj?.jobCardNo ||
          jc?.jobCardNo ||
          (typeof r.jobCardNo === "string" && r.jobCardNo.length < 20 && !/^[a-f\d]{24}$/i.test(r.jobCardNo) ? r.jobCardNo : null) ||
          r.pendingJobCardNo ||
          r.jobCardNumber ||
          (typeof emboss.jobCardNo === "object" && emboss.jobCardNo !== null ? emboss.jobCardNo.jobCardNo : (typeof emboss.jobCardNo === "string" && emboss.jobCardNo.length < 20 && !/^[a-f\d]{24}$/i.test(emboss.jobCardNo) ? emboss.jobCardNo : null)) ||
          (Array.isArray(emboss.jobCardNos) && emboss.jobCardNos.length > 0 ? (typeof emboss.jobCardNos[0] === "object" ? emboss.jobCardNos[0]?.jobCardNo : (typeof emboss.jobCardNos[0] === "string" && emboss.jobCardNos[0].length < 20 && !/^[a-f\d]{24}$/i.test(emboss.jobCardNos[0]) ? emboss.jobCardNos[0] : null)) : null);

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
          (Array.isArray(emboss.selectedEmbossIds) && emboss.selectedEmbossIds[idx] && typeof emboss.selectedEmbossIds[idx] === "object" ? emboss.selectedEmbossIds[idx]?.artWorkId?.product?.productName || emboss.selectedEmbossIds[idx]?.productId?.productName : null) ||
          (typeof emboss.productId === "object" ? emboss.productId?.productName : null) ||
          "-";

        const sobNo =
          matchedDetail?.sobNo ||
          matchedDetail?.salesOrderBookingId?.sobNo ||
          rSob ||
          (Array.isArray(emboss.selectedEmbossIds) && emboss.selectedEmbossIds[idx] && typeof emboss.selectedEmbossIds[idx] === "object" ? emboss.selectedEmbossIds[idx]?.artWorkId?.sobNo || emboss.selectedEmbossIds[idx]?.artWorkId?.salesOrderBookingId?.sobNo : null) ||
          details[0]?.sobNo ||
          matchedJcObj?.sobNo ||
          "-";

        const childSavedUps = r.upsEmboss || r.ups || matchedDetail?.upsEmboss || matchedDetail?.ups || null;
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
                ups: d.upsEmboss || d.ups || "",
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
                ups: aw.upsEmboss || aw.ups || "",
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
            ups: d.upsEmboss || d.ups || "",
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
            ups: aw.upsEmboss || aw.ups || "",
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
    const primary = typeof emboss.jobCardNo === "object" ? emboss.jobCardNo?.jobCardNo : emboss.jobCardNo;
    return primary || "-";
  }, [id, emboss.jobCardNo, emboss.jobCardNos, emboss.selectedEmbossIds]);

  const autoSobNo = useMemo(() => {
    if (id) {
      return emboss.artWorkId?.sobNo || emboss.artWorkId?.salesOrderBookingId?.sobNo || emboss.jobCardNo?.artWorkDetails?.[0]?.sobNo || "-";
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
  }, [id, emboss?.artWorkId, emboss?.jobCardNo, selectedJobCardsData]);

  const autoUps = useMemo(() => {
    if (id) {
      if (emboss.upsEmboss && emboss.upsEmboss !== "-") return String(emboss.upsEmboss);
      if (emboss.ups && emboss.ups !== "-") return String(emboss.ups);
    }
    return "";
  }, [id, emboss?.upsEmboss, emboss?.ups]);



  const renderJobCardDetailsTable = () => {
    if (!id && selectedJobCardIds.length === 0) return null;

    const rows = getJobCardRows();
    if (rows.length === 0) return null;

    return (
      <Box border="1px solid" borderColor="#E2E8F0" borderRadius="lg" overflow="hidden" boxShadow="0 1px 3px 0 rgba(0,0,0,0.04)" mt={2} mb={4}>
        <Table variant="simple" size="sm" style={{ borderCollapse: "collapse", width: "100%" }}>
          <Thead bg="#F8FAFC">
            <Tr borderBottom="1px solid #E2E8F0">
              {emboss.mode === "repeat" && (
                <Th fontSize="11px" py={2.5} px={4} color="#475569" fontWeight="700" letterSpacing="0.05em" textTransform="uppercase">
                  Reference ID <Text as="span" color="red.500" fontWeight="bold">*</Text>
                </Th>
              )}
              <Th fontSize="11px" py={2.5} px={4} color="#475569" fontWeight="700" letterSpacing="0.05em" textTransform="uppercase">Job Card No</Th>
              <Th fontSize="11px" py={2.5} px={4} color="#475569" fontWeight="700" letterSpacing="0.05em" textTransform="uppercase">SOB ID</Th>
              <Th fontSize="11px" py={2.5} px={4} color="#475569" fontWeight="700" letterSpacing="0.05em" textTransform="uppercase">Product Name</Th>
              <Th fontSize="11px" py={2.5} px={4} color="#475569" fontWeight="700" letterSpacing="0.05em" textTransform="uppercase">
                EMBOSS TYPE <Text as="span" color="red.500" fontWeight="bold">*</Text>
              </Th>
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
                    : (idx === 0 || rows.length === 1 ? (emboss.reference || emboss.referenceId || "") : "")
                  );
              const rawRowTypes = rowEmbossTypes[rKey] !== undefined
                ? rowEmbossTypes[rKey]
                : (Array.isArray(row.embossType) && row.embossType.length > 0
                    ? row.embossType
                    : (Array.isArray(emboss.embossType) ? emboss.embossType : (typeof emboss.embossType === "string" && emboss.embossType ? [emboss.embossType] : [])));
              const rValues = Array.isArray(rawRowTypes) ? rawRowTypes : (typeof rawRowTypes === "string" && rawRowTypes ? [rawRowTypes] : []);
              const rLabel = rValues.length ? rValues.join(", ") : "Select Emboss Type";
              const savedUpsVal = id
                ? (
                    (row.childSavedUps && row.childSavedUps !== "-" ? String(row.childSavedUps).trim() : null) ||
                    (emboss.upsEmboss && emboss.upsEmboss !== "-" ? String(emboss.upsEmboss).trim() : null) ||
                    (emboss.ups && emboss.ups !== "-" ? String(emboss.ups).trim() : "")
                  )
                : "";
              const rRowUps = rowUpsValues[rKey] !== undefined ? rowUpsValues[rKey] : savedUpsVal;

              const toggleRowOption = (option) => {
                if (isEmbossTypeDisabled) return;
                setRowEmbossTypes((prev) => {
                  const existing = prev[rKey] !== undefined
                    ? prev[rKey]
                    : (Array.isArray(row.embossType) ? [...row.embossType] : []);
                  const next = existing.includes(option)
                    ? existing.filter((item) => item !== option)
                    : [...existing, option];
                  return { ...prev, [rKey]: next };
                });
                clearError("embossType");
              };

              return (
                <Tr key={idx} bg={idx % 2 === 0 ? "white" : "#F8FAFC"} borderBottom={idx === rows.length - 1 ? "none" : "1px solid #EDF2F7"} _hover={{ bg: "#F1F5F9" }}>
                  {emboss.mode === "repeat" && (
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
                  <Td fontSize="0.75rem" py={1.5} px={4} minW="auto" w="max-content">
                    <FormControl isInvalid={!rValues.length && !!errors.embossType} isRequired={emboss.mode !== "repeat"}>
                      <Menu closeOnSelect={false} matchWidth>
                        <MenuButton
                          ref={embossTypeMenuButtonRef}
                          as={Button}
                          isDisabled={isEmbossTypeDisabled}
                          tabIndex={isEmbossTypeDisabled ? -1 : 0}
                          onKeyDown={handleEmbossTypeButtonKeyDown}
                          width="fit-content"
                          minW="130px"
                          maxW="280px"
                          size="xs"
                          variant="outline"
                          borderColor={!rValues.length && errors.embossType ? "red.500" : "#CBD5E1"}
                          boxShadow={!rValues.length && errors.embossType ? "0 0 0 1px #E53E3E" : "none"}
                          rightIcon={<ChevronDownIcon color="gray.500" />}
                          textAlign="left"
                          fontWeight="normal"
                          borderRadius="md"
                          h="1.6rem"
                          px={2.5}
                          bg={isEmbossTypeDisabled ? "#F8FAFC" : "white"}
                          color={rValues.length || isEmbossTypeDisabled ? "black" : "gray.400"}
                          _hover={{ bg: isEmbossTypeDisabled ? "#F8FAFC" : "white" }}
                          _active={{ bg: isEmbossTypeDisabled ? "#F8FAFC" : "white" }}
                        >
                          <Text isTruncated fontSize="0.75rem" textAlign="left">
                            {rLabel}
                          </Text>
                        </MenuButton>
                        {!isEmbossTypeDisabled && (
                          <Portal>
                            <MenuList zIndex={1600} minW="200px" p={1} onKeyDown={handleEmbossTypeMenuKeyDown}>
                              <MenuItem
                                key="select-placeholder"
                                ref={(el) => (embossTypeItemRefs.current[0] = el)}
                                fontSize="xs"
                                minH="28px"
                                borderRadius="sm"
                                closeOnSelect={false}
                                tabIndex={0}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setRowEmbossTypes((prev) => ({ ...prev, [rKey]: [] }));
                                  clearError("embossType");
                                }}
                              >
                                Select Emboss Type
                              </MenuItem>
                              {EMBOSS_TYPE_OPTIONS.map((option, index) => {
                                const isChecked = rValues.includes(option);
                                return (
                                  <MenuItem
                                    key={option}
                                    ref={(el) => (embossTypeItemRefs.current[index + 1] = el)}
                                    fontSize="xs"
                                    minH="28px"
                                    borderRadius="sm"
                                    closeOnSelect={false}
                                    tabIndex={0}
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      toggleRowOption(option);
                                    }}
                                  >
                                    <Checkbox
                                      isChecked={isChecked}
                                      pointerEvents="none"
                                      size="sm"
                                      mr={2}
                                    />
                                    {option}
                                  </MenuItem>
                                );
                              })}
                            </MenuList>
                          </Portal>
                        )}
                      </Menu>
                      {!rValues.length && errors.embossType && (
                        <FormErrorMessage fontSize="10px">{errors.embossType}</FormErrorMessage>
                      )}
                    </FormControl>
                  </Td>
                <Td fontSize="0.75rem" py={1.5} px={4} width="110px">
                  {/* Manual UPS input (compact size, empty initial value) */}
                  {(() => {
                    const isUpsMissing = !String(rRowUps || "").trim();
                    const isUpsInvalidFormat = String(rRowUps || "").trim() && !/^[1-9]$/.test(String(rRowUps || "").trim());
                    const upsErrorMsg = errors[`ups_${idx}`] || ((isUpsMissing || isUpsInvalidFormat) ? (errors.upsEmboss || errors.ups) : null);
                    const isInvalid = (isUpsMissing || isUpsInvalidFormat) && !!upsErrorMsg;
                    return (
                      <FormControl isInvalid={isInvalid}>
                        <CustomInput
                          placeholder="UPS *"
                          value={rRowUps}
                          onChange={(e) => {
                            const raw = e.target.value;
                            const val = (raw.match(/[1-9]/g) || []).slice(0, 1).join("");
                            setRowUpsValues((prev) => ({ ...prev, [rKey]: val }));
                            clearError(`ups_${idx}`);
                            clearError("upsEmboss");
                            clearError("ups");
                          }}
                          isReadOnly={isReadOnly}
                          style={{ height: "1.8rem", fontSize: "0.75rem", width: "70px", minWidth: "70px", maxWidth: "70px", textAlign: "center" }}
                        />
                        {isInvalid && (
                          <FormErrorMessage fontSize="10px">{upsErrorMsg}</FormErrorMessage>
                        )}
                      </FormControl>
                    );
                  })()}
                </Td>
              </Tr>
            );
          })}
          </Tbody>
        </Table>
      </Box>
    );
  };

  // Fetch dropdowns using centralized hook with caching
  const { data: dropdowns, loading: dropdownsLoading, refetch: refetchDropdowns } = useMultipleDropdowns({
    vendors: { endpoint: "/vendor/dropdown", params: {} },
    allUsers: { endpoint: "/user/dropdown", params: {} },
  });

  // Add New Vendor modal
  const vendorModal = useDisclosure();

  // Handler for new vendor created successfully
  const handleNewVendorSuccess = () => {
    refetchDropdowns();
    showSuccess("Success", "Vendor created successfully");
  };

  const { vendors = [], allUsers = [] } = dropdowns;

  // Filter users to only designers
  const users = useMemo(() => {
    const allDesigners = allUsers.filter((u) => u.roles?.some((r) => r.roleName === "Designer"));
    if (!isReadOnly && user && user.roles?.some((r) => r.roleName === "Designer")) {
      return allDesigners.filter((u) => u._id === user._id || u.name === user.name);
    }
    return allDesigners;
  }, [allUsers, user, isReadOnly]);

  const today = getToday();

  const formatForInput = (utcString) => {
    if (!utcString) return "";
    const d = new Date(utcString);
    if (isNaN(d.getTime())) return "";
    const pad = (n) => String(n).padStart(2, "0");
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  };

  const formatForServer = (localString) => {
    if (!localString) return null;
    const d = new Date(localString + "T00:00:00");
    if (isNaN(d.getTime())) return null;
    return d.toISOString();
  };


  const [isVendorOpen, setIsVendorOpen] = useState(false);
  const [newVendorName, setNewVendorName] = useState("");
  const [vendorMenuOpen, setVendorMenuOpen] = useState(false);
  const [embossTypeMenuOpen, setEmbossTypeMenuOpen] = useState(false);
  const [vendorSearch, setVendorSearch] = useState("");
  const searchInputRef = useRef(null);
  const vendorMenuButtonRef = useRef(null);
  const embossTypeMenuButtonRef = useRef(null);
  const sendForBlockRef = useRef(null);
  const itemRefs = useRef([]);
  const embossTypeItemRefs = useRef([]);
  const dateInputRef = useRef(null);

  const [initialEmboss, setInitialEmboss] = useState(null);
  const isRowUpsDirty = Object.keys(rowUpsValues).length > 0;
  const isRowRefDirty = Object.keys(rowReferenceIds).length > 0;
  const isRowEmbossTypeDirty = Object.keys(rowEmbossTypes).length > 0;
  const isEmbossDirty = initialEmboss ? !_.isEqual(emboss, initialEmboss) : false;
  const isDirty = isEmbossDirty || isRowUpsDirty || isRowRefDirty || isRowEmbossTypeDirty;

  const normalizeComment = (c) => {
    if (!c) return "";
    if (Array.isArray(c)) return c.map(s => String(s).trim()).filter(Boolean).join(", ").toLowerCase();
    return String(c).split(",").map(s => s.trim()).filter(Boolean).join(", ").toLowerCase();
  };

  const displayPlateLogs = useMemo(() => {
    const logs = [...(emboss.plateLogs || [])];
    const activeReasons = editReasons || emboss._editReasons;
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
  }, [emboss.plateLogs, emboss._editReasons, editReasons, user]);

  useEffect(() => {
    if (users.length > 0) {
      // A Repeat entry has no designer (its field is locked): never filled in again from designerId or the signed-in
      // designer (it was then saved and listed as the Repeat entry's designer, reported 2026-11-02)
      if (emboss.mode === "repeat") return;
      const currentVal = emboss.designerName;
      const currentIdVal = typeof emboss.designerId === 'object' ? emboss.designerId?._id : emboss.designerId;
      const targetVal = currentVal || currentIdVal;

      if (targetVal) {
        if (typeof targetVal === 'object') {
          const matchedId = targetVal._id || targetVal.id;
          if (matchedId && emboss.designerName !== matchedId) {
            setEmboss((prev) => ({ ...prev, designerName: matchedId, designerId: matchedId }));
          }
          return;
        }
        const matchedUser = users.find((u) => String(u._id) === String(targetVal) || u.name === targetVal || u.userName === targetVal);
        if (matchedUser) {
          if (emboss.designerName !== matchedUser._id) {
            setEmboss((prev) => ({ ...prev, designerName: matchedUser._id, designerId: matchedUser._id }));
          }
        } else if (!isReadOnly && !id) {
          setEmboss((prev) => ({ ...prev, designerName: "" }));
        }
      } else if (user && !isReadOnly && !id) {
        const loggedInDesigner = users.find((u) => u._id === user._id || u.name === user.name);
        if (loggedInDesigner) {
          setEmboss((prev) => ({ ...prev, designerName: loggedInDesigner._id, designerId: loggedInDesigner._id }));
        }
      }
    }
  }, [users, user, emboss.designerName, emboss.designerId, emboss.mode, isReadOnly, id]);

  const filteredVendors = vendors.filter((v) =>
    v.vendorName && (v.vendorName || "").toLowerCase().includes(vendorSearch.toLowerCase())
  );

  const embossTypeValues = Array.isArray(emboss.embossType) ? emboss.embossType : [];
  const isEmbossTypeDisabled = isReadOnly;
  const embossTypeLabel = embossTypeValues.length ? embossTypeValues.join(", ") : (isEmbossTypeDisabled ? "-" : "Select Emboss Type");

  const toggleEmbossType = (option) => {
    if (isEmbossTypeDisabled) return;
    setEmboss((prev) => {
      const current = Array.isArray(prev.embossType) ? prev.embossType : [];
      const next = current.includes(option)
        ? current.filter((item) => item !== option)
        : [...current, option];
      if (next.length > 0) clearError("embossType");
      return { ...prev, embossType: next };
    });
  };

  const openEmbossTypeMenu = () => {
    if (isEmbossTypeDisabled) return;
    setEmbossTypeMenuOpen(true);
    setTimeout(() => embossTypeItemRefs.current[0]?.focus(), 0);
  };

  const handleEmbossTypeButtonKeyDown = (e) => {
    if (isEmbossTypeDisabled) return;
    if (["Enter", " ", "ArrowDown"].includes(e.key)) {
      e.preventDefault();
      openEmbossTypeMenu();
    } else if (e.key === "Tab") {
      setEmbossTypeMenuOpen(false);
    }
  };

  const handleEmbossTypeMenuKeyDown = (e) => {
    const currentIndex = embossTypeItemRefs.current.indexOf(document.activeElement);
    const totalItems = EMBOSS_TYPE_OPTIONS.length + 1; // 1 placeholder + 4 options

    if (e.key === "Tab") {
      e.preventDefault();
      setEmbossTypeMenuOpen(false);
      const nextFocus = e.shiftKey ? embossTypeMenuButtonRef.current : sendForBlockRef.current;
      setTimeout(() => nextFocus?.focus(), 0);
      return;
    }

    if (e.key === "Escape") {
      e.preventDefault();
      setEmbossTypeMenuOpen(false);
      embossTypeMenuButtonRef.current?.focus();
      return;
    }

    if (e.key === "ArrowDown") {
      e.preventDefault();
      const nextIndex = currentIndex < totalItems - 1 ? currentIndex + 1 : 0;
      embossTypeItemRefs.current[nextIndex]?.focus();
      return;
    }

    if (e.key === "ArrowUp") {
      e.preventDefault();
      const previousIndex = currentIndex > 0 ? currentIndex - 1 : totalItems - 1;
      embossTypeItemRefs.current[previousIndex]?.focus();
      return;
    }

    if (["Enter", " "].includes(e.key) && currentIndex >= 0) {
      e.preventDefault();
      e.stopPropagation();
      if (currentIndex === 0) {
        setEmboss((prev) => ({ ...prev, embossType: [] }));
      } else {
        toggleEmbossType(EMBOSS_TYPE_OPTIONS[currentIndex - 1]);
      }
    }
  };

  useEffect(() => {
    if (vendorMenuOpen) {
      setTimeout(() => {
        searchInputRef.current?.focus();
      }, 0);
    }
  }, [vendorMenuOpen]);

  // Use centralized form data loading hook
  useFormData({
    id,
    fetchFn: embossService.getById,
    setLoading,
    setFormData: (data) => {
      const isPendingStatus = (data.embossStatus || "pending").toLowerCase() === "pending";
      const updated = {
        ...data,
          embossStatus: (data.embossStatus || "pending").toLowerCase(),
          productId:
            data.productId && typeof data.productId === "object"
              ? data.productId
              : { _id: data.productId || "", productName: "" },

          artWorkId:
            data.artWorkId && typeof data.artWorkId === "object"
              ? data.artWorkId
              : { _id: data.artWorkId || "", artWorkNo: "" },

          jobCardNo:
            data.jobCardNo && typeof data.jobCardNo === "object"
              ? data.jobCardNo
              : { _id: data.jobCardNo || "", jobCardNo: "" },

          vendorName: isPendingStatus ? "" : (data.vendorId && typeof data.vendorId === "object" ? data.vendorId._id : data.vendorId || ""),
          vendorLabel: isPendingStatus ? "" : (data.vendorId && typeof data.vendorId === "object" ? data.vendorId.vendorName : data.vendorName || ""),
          mode: isPendingStatus ? "new" : (data.mode || "new"),
          sendForBlock: isPendingStatus ? "No" : (data.sendForBlock ? "Yes" : "No"),
          embossType: Array.isArray(data.embossType)
            ? data.embossType
            : (typeof data.embossType === "string" && data.embossType.trim() ? [data.embossType] : []),
          reference: isPendingStatus ? "" : (data.reference || ""),
          designerName:
            (data.designerId && typeof data.designerId === "object"
              ? data.designerId._id
              : (data.designerId || (data.designerName && typeof data.designerName === "object" ? data.designerName._id : data.designerName) || "")),
          designerId:
            (data.designerId && typeof data.designerId === "object"
              ? data.designerId._id
              : (data.designerId || "")),
          upsEmboss: data.upsEmboss || "",
          date: formatForInput(data.date),
          sendPlate: data.sendPlate || "No",
          plateStatus: data.plateStatus || "Not Sent",
          plateFileUrl: isPendingStatus ? "" : (data.plateFileUrl || ""),
          embossImage: data.embossImage || "",
          plateRequirements: isPendingStatus ? "" : (data.plateRequirements || ""),
          vendorEmail: isPendingStatus ? "" : (data.vendorId?.email || data.vendorId?.concernPersonEmail || ""),
          notes: isPendingStatus ? "" : (data.notes || ""),
          comments: isPendingStatus ? "" : (data.comments || ""),
          extraNotes: isPendingStatus ? "" : (data.extraNotes || ""),
          emailRecipients: {
            sendToManual: false,
            sendToVendor: data.plateStatus === "Not Sent" ? true : !!(data.emailRecipients?.sendToVendor),
            manualEmail: "",
          },
          plateLogs: data.plateLogs || [],
        };
      setEmboss(_.cloneDeep(updated));
      setInitialEmboss(_.cloneDeep(updated));
    },
    enabled: !!id,
  });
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

  // Validation
  const validate = (options = {}) => {
    const newErrors = {};
    if (id && emboss.mode !== "repeat" && !emboss.artWorkId) newErrors.artWorkId = "Art Work ID is required.";
    if (!id && selectedJobCardIds.length === 0) newErrors.jobCardNo = "At least one Job Card No must be selected.";
    if (emboss.mode !== "repeat") {
      if (id) {
        const embossTypeValues = Array.isArray(emboss.embossType) ? emboss.embossType : [];
        if (embossTypeValues.length === 0) newErrors.embossType = "Emboss Type is required.";
      } else {
        const rows = getJobCardRows();
        let missing = false;
        rows.forEach((row, idx) => {
          const rKey = `row_${idx}`;
          const val = rowEmbossTypes[rKey] !== undefined
            ? rowEmbossTypes[rKey]
            : (Array.isArray(row.embossType) ? row.embossType : (Array.isArray(emboss.embossType) ? emboss.embossType : []));
          if (!Array.isArray(val) || val.length === 0) {
            missing = true;
          }
        });
        if (missing || rows.length === 0) {
          newErrors.embossType = "Emboss Type is required.";
        }
      }
      if (id && !emboss.artWorkId) newErrors.artWorkId = "Art Work ID is required.";
      if (id && !emboss.productId) newErrors.productId = "Product is required.";

      if (!emboss.vendorName) newErrors.vendorName = "Vendor Name is required.";
      if (!emboss.designerName)
        newErrors.designerName = "Designer Name is required.";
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
              : (idx === 0 || formRows.length === 1 ? (emboss.reference || emboss.referenceId || "") : "")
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
            (emboss.upsEmboss && emboss.upsEmboss !== "-" ? String(emboss.upsEmboss).trim() : null) ||
            (emboss.ups && emboss.ups !== "-" ? String(emboss.ups).trim() : "")
          )
        : "";
      const val = rowUpsValues[rKey] !== undefined ? rowUpsValues[rKey] : savedUpsVal;
      if (!val || !val.trim()) {
        missingUps = true;
      } else if (!/^[1-9]$/.test(val.trim())) {
        invalidUps = true;
        invalidUpsMsg = "UPS Emboss must be a single digit from 1 to 9.";
      }
    });
    if (missingUps || formRows.length === 0) {
      newErrors.upsEmboss = "UPS is required.";
    } else if (invalidUps) {
      newErrors.upsEmboss = invalidUpsMsg;
    }

    if (!emboss.status)
      newErrors.status = "Status is required.";

    // Trigger Send to Vendor validation when Send to Vendor = Yes
    const sendPlateOverride = (options && typeof options === 'object' && !options.nativeEvent && !options._reactName)
      ? options.sendPlateOverride
      : (typeof options === 'string' ? options : undefined);
    const currentSendPlate = sendPlateOverride !== undefined ? sendPlateOverride : emboss.sendPlate;
    if (!id && currentSendPlate === "Yes" && emboss.mode !== "repeat") {
      const sendPlateValid = validateSendPlate();
      if (!sendPlateValid) {
        newErrors._sendPlate = "Please fill all mandatory Send to Vendor fields.";
      }
    } else {
      setSendPlateErrors({});
    }

    setErrors(newErrors);
    return newErrors;
  };

  const handleAddVendor = () => {
    if (!newVendorName.trim()) return;
    const newVendor = { _id: newVendorName, vendorName: newVendorName };
    // Note: This adds to local state but vendors comes from hook, so this won't persist
    setEmboss({ ...emboss, vendorName: newVendorName });
    setNewVendorName("");
    setIsVendorOpen(false);
  };

  useEffect(() => {
    if (editReasons && Array.isArray(editReasons) && editReasons.length > 0) {
      setEmboss((prev) => ({ ...prev, _editReasons: editReasons }));
    }
  }, [editReasons]);

  const getTargetTab = (status) => {
    const s = String(status || "").toLowerCase().trim();
    if (s === "complete" || s === "sent" || s === "completed") return "complete";
    if (s === "pending") return "pending";
    return "draft";
  };

  // useFormSubmit hook for standardized form submission
  const { submit, isSubmitting } = useFormSubmit({
    createFn: embossService.create,
    updateFn: embossService.update,
    id,
    setSubmitting: setLoading,
    setErrors,
    validate: () => validate(),
    transformData: (data) => {
      const formRows = getJobCardRows();
      const items = formRows.map((row, idx) => {
        const rKey = `row_${idx}`;
        const savedUpsVal = id
          ? (
              (row.childSavedUps && row.childSavedUps !== "-" ? String(row.childSavedUps).trim() : null) ||
              (data?.upsEmboss && data?.upsEmboss !== "-" ? String(data.upsEmboss).trim() : null) ||
              (data?.ups && data?.ups !== "-" ? String(data.ups).trim() : "")
            )
          : "";
        const rRowUps = rowUpsValues[rKey] !== undefined ? rowUpsValues[rKey] : savedUpsVal;
        const types = rowEmbossTypes[rKey] !== undefined
          ? rowEmbossTypes[rKey]
          : (Array.isArray(row.embossType) ? row.embossType : []);
        const rRefId = rowReferenceIds[rKey] !== undefined 
          ? rowReferenceIds[rKey] 
          : (row.reference !== undefined && row.reference !== null && row.reference !== ""
              ? row.reference 
              : (idx === 0 || formRows.length === 1 ? (data?.reference || data?.referenceId || "") : "")
            );
        return {
          _id: row.pendingRecordId || row.childId || row.artWorkId || row.detailObj?._id,
          jobCardNo: row.jobCardObj?._id || row.jobCardNo,
          productId: row.productId,
          artWorkId: row.artWorkId,
          embossType: Array.isArray(types) ? types : (types ? [types] : []),
          ups: rRowUps,
          upsEmboss: rRowUps,
          reference: rRefId,
          referenceId: rRefId,
        };
      });

      const firstRowTypes = items[0]?.embossType || (Array.isArray(data.embossType) ? data.embossType : []);
      const firstRowUps = items[0]?.upsEmboss || items[0]?.ups || data.upsEmboss || data.ups || "";
      const firstRowRef = items[0]?.reference || items[0]?.referenceId || data?.referenceId || data?.reference || "";

      const extractId = (val) => {
        if (!val) return null;
        if (typeof val === "object") {
          const idVal = val._id || val.id;
          if (idVal && typeof idVal === "string" && /^[0-9a-fA-F]{24}$/.test(idVal.trim())) return idVal.trim();
          return null;
        }
        if (typeof val === "string" && /^[0-9a-fA-F]{24}$/.test(val.trim())) {
          return val.trim();
        }
        return null;
      };
      const extractIdArray = (arr) => (Array.isArray(arr) ? arr.map(item => extractId(item)).filter(Boolean) : []);

      const designerCandidate = data.designerName || data.designerId;
      const resolvedDesignerId = extractId(designerCandidate) || extractId(data.designerId);
      const resolvedDesignerObj = users.find((u) => String(u._id) === String(resolvedDesignerId));
      const resolvedDesignerName = resolvedDesignerObj?.name || (typeof data.designerName === "string" && !/^[0-9a-fA-F]{24}$/.test(data.designerName) ? data.designerName : (data.designerName?.name || ""));
      const vendorCandidate = data.vendorName || data.vendorId;
      const resolvedVendorId = extractId(vendorCandidate) || extractId(data.vendorId);
      const resolvedVendorObj = vendors.find((v) => String(v._id) === String(resolvedVendorId));
      const resolvedVendorName = resolvedVendorObj?.vendorName || data.vendorLabel || (typeof data.vendorName === "string" && !/^[0-9a-fA-F]{24}$/.test(data.vendorName) ? data.vendorName : "");

      const payload = {
        ...data,
        embossStatus: data.embossStatus || "draft",
        _editReasons: editReasons || data._editReasons,
        artWorkId: extractId(data.artWorkId),
        jobCardNo: extractId(data.jobCardNo),
        productId: extractId(data.productId),
        userId: extractId(data.userId) || (user?._id ? extractId(user._id) : null),
        vendorName: resolvedVendorName,
        vendorId: resolvedVendorId,
        designerId: resolvedDesignerId,
        designerName: resolvedDesignerName,
        selectedEmbossIds: extractIdArray(data.selectedEmbossIds),
        secondaryEmbossIds: extractIdArray(data.secondaryEmbossIds),
        jobCardNos: extractIdArray(data.jobCardNos),
        mode: data.mode || "new",
        sendForBlockMaking: data.sendForBlock === "Yes",
        embossType: firstRowTypes,
        ups: firstRowUps,
        upsEmboss: firstRowUps,
        reference: firstRowRef,
        referenceId: firstRowRef,
        referenceFront: firstRowRef,
        referenceBack: firstRowRef,
        items: items,
        status: Number(data.status || 1) || 1,
        date: formatForServer(data.date),
      };
      if (!payload.designerId) delete payload.designerId;
      if (!payload.designerName) delete payload.designerName;
      if (!payload.userId) delete payload.userId;
      if (!payload.vendorId) delete payload.vendorId;
      if (!payload.artWorkId) delete payload.artWorkId;
      if (!payload.productId) delete payload.productId;
      if (!payload.jobCardNo) delete payload.jobCardNo;
      if (!id) {
        delete payload.artWorkId;
      }
      return payload;
    },
    onSuccess: (res, msg) => {
      showSuccess("Success", msg);
      const targetTab = getTargetTab(emboss.embossStatus);
      if (onClose) onClose(targetTab);
      else navigate("/admin/emboss", { state: { activeTab: targetTab } });
    },
    onError: (msg) => showError("Error", msg),
  });

  const handleSubmit = async (options = {}) => {
    if (loading || isSubmitting || sendPlateLoading) return;

    const isEvent = options && typeof options === 'object' && (options.nativeEvent || options._reactName || options.preventDefault);
    const opts = isEvent ? {} : (typeof options === 'object' && options !== null ? options : { sendPlateOverride: options });

    const isSendPlateOverride = opts.sendPlateOverride;
    const stayOnPage = !!opts.stayOnPage;
    const sendPlateMode = isSendPlateOverride !== undefined ? isSendPlateOverride : emboss.sendPlate;
    const isFromSendPlateButton = !!opts.isFromSendPlateButton;
    if (!id) {
      const newErrors = validate({ sendPlateOverride: sendPlateMode });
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
          const types = rowEmbossTypes[rKey] !== undefined ? rowEmbossTypes[rKey] : (Array.isArray(row.embossType) ? row.embossType : []);
          const rRefId = rowReferenceIds[rKey] !== undefined ? rowReferenceIds[rKey] : (row.reference || emboss.reference || emboss.referenceId || "");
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
            embossType: Array.isArray(types) ? types : (types ? [types] : []),
            ups: rRowUps,
            upsEmboss: rRowUps,
            reference: rRefId,
            referenceId: rRefId,
          };
        });

        const firstRowTypes = items[0]?.embossType || (Array.isArray(emboss.embossType) ? emboss.embossType : []);
        const firstRowUps = items[0]?.upsEmboss || items[0]?.ups || emboss.upsEmboss || emboss.ups || "";
        const firstRowRef = items[0]?.reference || items[0]?.referenceId || emboss.reference || emboss.referenceId || "";

        const payload = {
          ...emboss,
          sendPlate: sendPlateMode === "Yes" ? "Yes" : (emboss.sendPlate || "No"),
          embossStatus: "draft",
          _editReasons: editReasons || emboss._editReasons,
          artWorkId: primaryArtWorkId,
          jobCardNo: primaryJcId,
          pendingJobCardNo: items[0]?.pendingJobCardNo || (typeof firstRow?.jobCardNo === "string" && firstRow.jobCardNo !== "-" ? firstRow.jobCardNo : undefined),
          jobCardNos: allJobCardIds,
          selectedEmbossIds: selectedRecordIds,
          secondaryEmbossIds: secondaryRecordIds,
          productId: primaryProdId,
          productName: items[0]?.productName || (firstRow?.productName !== "-" ? firstRow?.productName : undefined),
          userId: user?._id || user,
          mode: emboss.mode || "new",
          vendorId: emboss.vendorName || null,
          vendorName: emboss.vendorName || null,
          sendForBlockMaking: emboss.sendForBlock === "Yes",
          embossType: firstRowTypes,
          items: items,
          upsEmboss: firstRowUps,
          ups: firstRowUps,
          reference: firstRowRef,
          referenceId: firstRowRef,
          status: Number(emboss.status || 1),
          date: formatForServer(emboss.date),
        };

        let createdId = null;
        if (primaryRecordId) {
          const updateRes = await embossService.update(primaryRecordId, payload);
          const updatedObj = updateRes?.data?.data || updateRes?.data || updateRes;
          createdId = updatedObj?._id || primaryRecordId;
          for (let i = 1; i < items.length; i++) {
            const secItem = items[i];
            const secId = secondaryRecordIds[i - 1] || secItem._id;
            if (secId && typeof secId === "string" && /^[0-9a-fA-F]{24}$/.test(secId.trim())) {
              await embossService.update(secId, {
                embossStatus: "draft_child",
                upsEmboss: secItem.upsEmboss || secItem.ups,
                ups: secItem.upsEmboss || secItem.ups,
                embossType: secItem.embossType,
                reference: secItem.reference || secItem.referenceId,
              });
            }
          }
        } else {
          const createRes = await embossService.create(payload);
          const createdObj = createRes?.data?.data || createRes?.data || createRes;
          createdId = createdObj?._id || createdObj?.id;
        }

        if ((sendPlateMode === "Yes" || emboss.sendPlate === "Yes") && createdId && emboss.mode !== "repeat") {
          const resolvedVId = (typeof emboss.vendorName === 'object' ? emboss.vendorName?._id : emboss.vendorName);
          const validVendorId = (resolvedVId && /^[a-f\d]{24}$/i.test(String(resolvedVId)))
            ? String(resolvedVId)
            : (vendors.find(v => v.vendorName === resolvedVId || v.name === resolvedVId)?._id || resolvedVId);

          const sendPayload = {
            plateRequirements: emboss.plateRequirements || "",
            plateFileUrl: emboss.plateFileUrl || "",
            embossImage: emboss.embossImage || "",
            emailRecipients: emboss.emailRecipients,
            vendorId: validVendorId,
            vendorName: validVendorId,
            vendorEmail: emboss.vendorEmail,
            designerName: emboss.designerName,
            mode: emboss.mode || "new",
          };
          await embossService.sendPlate(createdId, sendPayload);
        }

        showSuccess("Success", sendPlateMode === "Yes" ? "Emboss Plate sent to vendor successfully!" : "Draft Emboss entry created successfully");

        if (stayOnPage && createdId) {
          try {
            const freshRes = await embossService.getById(createdId);
            const freshData = freshRes?.data?.data || freshRes?.data || freshRes;
            if (freshData) {
              setEmboss((prev) => ({
                ...prev,
                ...freshData,
                _id: createdId,
                id: createdId,
              }));
            }
          } catch (e) {
            setEmboss((prev) => ({ ...prev, _id: createdId, id: createdId }));
          }
          return createdId;
        }

        const targetTab = getTargetTab("draft");
        if (onClose) onClose(targetTab);
        else navigate("/admin/emboss", { state: { activeTab: targetTab } });
      } catch (err) {
        console.error("Error creating Emboss entry:", err);
        showError("Error", err?.message || "Failed to create Emboss entry");
      } finally {
        setLoading(false);
      }
    } else {
      submit(emboss);
    }
  };

  const [sendPlateErrors, setSendPlateErrors] = useState({});
  const [sendPlateLoading, setSendPlateLoading] = useState(false);
  const [isEmailSentSuccess, setIsEmailSentSuccess] = useState(false);

  const validateSendPlate = () => {
    const newErrors = {};
    let hasTopErrors = false;
    const topErrors = {};

    if (!emboss.designerName) {
      topErrors.designerName = "Designer Name must be selected.";
      hasTopErrors = true;
    }
    if (!emboss.vendorName) {
      topErrors.vendorName = "Vendor Name must be selected.";
      hasTopErrors = true;
    }

    setErrors((prev) => {
      const updated = { ...prev, ...topErrors };
      if (!topErrors.designerName) delete updated.designerName;
      if (!topErrors.vendorName) delete updated.vendorName;
      return updated;
    });

    if (!emboss.emailRecipients?.sendToManual && !emboss.emailRecipients?.sendToVendor) {
      newErrors.emailRecipients = "Select at least one recipient (Vendor or Any Other(CC)).";
    }

    if (emboss.emailRecipients?.sendToManual) {
      const manualEmailVal = (emboss.emailRecipients?.manualEmail || "").trim();
      const emailRegexStrict = /^[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}$/i;
      if (!manualEmailVal) {
        newErrors.manualEmail = "Email address is required when Any Other(CC) is selected.";
      } else if (!emailRegexStrict.test(manualEmailVal)) {
        newErrors.manualEmail = "Invalid email address.";
      } else if (emboss.emailRecipients?.sendToVendor) {
        const vendorId = typeof emboss.vendorName === 'object' ? emboss.vendorName?._id : emboss.vendorName;
        const selectedVendorFromList = vendors.find((v) => v._id === vendorId);
        const defaultEmail =
          (typeof emboss.vendorName === 'object' ? (emboss.vendorName?.email || emboss.vendorName?.concernPersonEmail) : null) ||
          selectedVendorFromList?.email ||
          selectedVendorFromList?.concernPersonEmail || "";
        const currentVendorEmail = (emboss.vendorEmail !== undefined ? emboss.vendorEmail : defaultEmail || "").trim().toLowerCase();
        if (currentVendorEmail && manualEmailVal.toLowerCase() === currentVendorEmail) {
          newErrors.manualEmail = "Duplicate email address.";
        }
      }
    }

    if (!emboss.embossImage) {
      newErrors.embossImage = "Emboss Image is required.";
    }

    const driveUrl = emboss.plateFileUrl?.trim();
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
    if (!emboss.emailRecipients?.sendToVendor) return;
    if (!sendPlateErrors.emailRecipients) return;
    const vendorId = typeof emboss.vendorName === 'object' ? emboss.vendorName?._id : emboss.vendorName;
    if (!vendorId) {
      if (sendPlateErrors.emailRecipients?.includes("This vendor has no registered email")) {
        clearSendPlateError("emailRecipients");
      }
      return;
    }
    const selectedVendorFromList = vendors.find((v) => v._id === vendorId);
    const vendorEmail =
      emboss.vendorEmail ||
      (typeof emboss.vendorName === 'object' ? (emboss.vendorName?.email || emboss.vendorName?.concernPersonEmail) : null) ||
      selectedVendorFromList?.email ||
      selectedVendorFromList?.concernPersonEmail;
    if (vendorEmail) {
      clearSendPlateError("emailRecipients");
    }
  }, [emboss.vendorName, emboss.emailRecipients, sendPlateErrors.emailRecipients, vendors]);

  const handleSendPlate = async () => {
    if (loading || isSubmitting || sendPlateLoading) return;
    if (!validateSendPlate()) return;
    setSendPlateLoading(true);
    try {
      if (!id) {
        setEmboss((prev) => ({
          ...prev,
          sendPlate: "Yes",
          emailRecipients: {
            ...prev.emailRecipients,
            sendToVendor: prev.emailRecipients?.sendToVendor ?? true,
          },
        }));
        await handleSubmit({ sendPlateOverride: "Yes", stayOnPage: true, isFromSendPlateButton: true });
        return;
      }
      const isResend = emboss.plateStatus && emboss.plateStatus !== "Not Sent";
      const rawVId = typeof emboss.vendorName === 'object' ? emboss.vendorName?._id : emboss.vendorName;
      const validVId = (rawVId && /^[a-f\d]{24}$/i.test(String(rawVId)))
        ? String(rawVId)
        : (vendors.find(v => v.vendorName === rawVId || v.name === rawVId)?._id || rawVId);

      const payload = {
        plateRequirements: emboss.plateRequirements || "",
        emailRecipients: emboss.emailRecipients,
        plateFileUrl: emboss.plateFileUrl,
        embossImage: emboss.embossImage,
        vendorName: validVId,
        vendorId: validVId,
        vendorEmail: emboss.vendorEmail,
        designerName: emboss.designerName,
      };

      const res = await embossService.sendPlate(id, payload);

      const newLogs = res.data?.plateLogs || [];
      const lastLog = newLogs[newLogs.length - 1];
      const isFailed = lastLog && lastLog.action === "Email Delivery Failure";
      if (!isFailed) {
        showSuccess("Success", isResend ? "Email resent to vendor successfully." : "Plate sent to vendor successfully.");
        setIsEmailSentSuccess(true);
      }
      const resVendorId =
        (typeof res.data?.vendorId === 'object' ? res.data?.vendorId?._id : res.data?.vendorId) ||
        (typeof res.data?.vendorName === 'object' ? res.data?.vendorName?._id : res.data?.vendorName);

      const resVendorLabel =
        (typeof res.data?.vendorId === 'object' ? res.data?.vendorId?.vendorName : null) ||
        (typeof res.data?.vendorName === 'object' ? res.data?.vendorName?.vendorName : res.data?.vendorName);

      setEmboss((prev) => ({
        ...prev,
        vendorName: resVendorId || prev.vendorName,
        vendorLabel: resVendorLabel || prev.vendorLabel,
        plateStatus: res.data?.plateStatus || prev.plateStatus,
        sendPlate: res.data?.sendPlate || prev.sendPlate,
        plateFileUrl: res.data?.plateFileUrl || prev.plateFileUrl,
        plateRequirements: "",
        vendorEmail: res.data?.vendorId?.email || res.data?.vendorId?.concernPersonEmail || prev.vendorEmail,
        emailRecipients: {
          sendToManual: false,
          sendToVendor: res.data?.plateStatus === "Not Sent" ? true : !!(res.data?.emailRecipients?.sendToVendor),
          manualEmail: "",
        },
        plateLogs: res.data?.plateLogs || prev.plateLogs,
      }));
    } catch (err) {
      showError(err?.data?.message || err?.message || "Failed to send emboss plate.");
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

  const getDirectDownloadLink = (url) => {
    if (!url) return "";
    const match = url.match(/\/d\/(.+?)\/|\?id=(.+)$/);
    if (match) {
      const fileId = match[1] || match[2];
      return `https://drive.google.com/uc?export=download&id=${fileId}`;
    }
    return url;
  };

  return (
    <>
      <Helmet>
        <title>
          {isReadOnly ? "View" : id ? "Update" : "Create"} Emboss | Parthoffset
        </title>
      </Helmet>
        {/* Emboss Image Preview Modal with Print & Zoom */}
        <Modal isOpen={isImageOpen} onClose={() => { setZoomIdx(0); onImageClose(); }} size="full">
          <ModalOverlay />
          <ModalContent bg="gray.900" h="100vh" display="flex" flexDirection="column" overflow="hidden">
            <ModalHeader color="white">Emboss Image Preview</ModalHeader>
            <HStack position="absolute" top={3} right={3} spacing={3}>
              <Button size="sm" isDisabled={zoomIdx <= 0} onClick={() => setZoomIdx(prev => Math.max(0, prev - 1))} title="Zoom Out" variant="outline" color="white" borderColor="gray.600" _hover={{ bg: "whiteAlpha.200" }} minW="32px" p={0}>-</Button>
              <Box color="white" fontSize="sm" fontWeight="bold" minW="46px" textAlign="center" userSelect="none">{Math.round(zoomLevels[zoomIdx] * 100)}%</Box>
              <Button size="sm" isDisabled={zoomIdx >= zoomLevels.length - 1} onClick={() => setZoomIdx(prev => Math.min(zoomLevels.length - 1, prev + 1))} title="Zoom In" variant="outline" color="white" borderColor="gray.600" _hover={{ bg: "whiteAlpha.200" }} minW="32px" p={0}>+</Button>
              <Box w="1px" h="20px" bg="gray.600" mx={1} />
              <Button
                size="sm"
                colorScheme="blue"
                onClick={() => {
                  if (!emboss.embossImage) return;
                  const imageUrl = `${photoUrl}/${emboss.embossImage}`;
                  const printWindow = window.open('', '_blank');
                  printWindow.document.write(`
                    <html>
                      <head><title>Emboss Image</title></head>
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
                    src={emboss.embossImage ? `${photoUrl}/${emboss.embossImage}` : noImage}
                    fallbackSrc={noImage}
                    alt="Emboss Image Preview"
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
      <FormLayout>
        {/* Mode Selection */}
        <FormControl mb={4}>
          <RadioGroup
            onChange={(val) => {
              setErrors({});
              if (val === "new") {
                setEmboss((prev) => ({
                  ...prev,
                  mode: "new",
                  reference: "",
                  plateRequirements: initialEmboss?.plateRequirements || "",
                  plateFileUrl: initialEmboss?.plateFileUrl || "",
                  emailRecipients: initialEmboss?.emailRecipients || { sendToManual: false, sendToVendor: false, manualEmail: "" },
                }));
              } else if (val === "repeat") {
                setEmboss((prev) => ({
                  ...prev,
                  mode: "repeat",
                  reference: "",
                  sendForBlock: "",
                  vendorName: "",
                  vendorLabel: "",
                  date: "",
                  upsEmboss: "",
                  designerName: "",
                  designerId: "",
                  embossType: [],
                  status: "1",
                  embossStatus: id ? prev.embossStatus : "pending",
                  plateRequirements: initialEmboss?.plateRequirements || "",
                  plateFileUrl: initialEmboss?.plateFileUrl || "",
                  emailRecipients: initialEmboss?.emailRecipients || { sendToManual: false, sendToVendor: false, manualEmail: "" },
                }));
              }
            }}
            value={emboss.mode}
            isDisabled={isReadOnly || Boolean(id)}
          >
            <Stack direction="row" spacing={4} alignItems="center" color="gray.500" fontWeight="medium" fontSize="sm">
              <Radio value="new" size="sm" colorScheme="blue" isDisabled={isReadOnly || Boolean(id)}>New</Radio>
              <Radio value="repeat" size="sm" colorScheme="blue" isDisabled={isReadOnly || Boolean(id)}>Repeat</Radio>
            </Stack>
          </RadioGroup>
        </FormControl>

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
                  isDisabled={isReadOnly || emboss.mode === "repeat"}
                  style={{
                    height: "1.5rem",
                    fontSize: "0.75rem",
                    backgroundColor: (isReadOnly || emboss.mode === "repeat") ? "#F7FAFC" : "#E2E8F0",
                    color: "black",
                    cursor: "not-allowed",
                  }}
                />
              )}
              {errors.jobCardNo && <FormErrorMessage>{errors.jobCardNo}</FormErrorMessage>}
            </FormControl>

            {/* Selected Job Cards Compact Details Table */}
            {renderJobCardDetailsTable()}

            <SimpleGrid columns={{ base: 1, md: 4 }} spacing={4} w="100%" mt={2}>



            <FormControl isRequired isInvalid={errors.vendorName}>
              <CustomFormLabel>Vendor Name</CustomFormLabel>
              <Menu
                isOpen={vendorMenuOpen}
                onClose={() => {
                  setVendorMenuOpen(false);
                  setVendorSearch("");
                }}
                isLazy
                matchWidth
              >
                <MenuButton
                  ref={vendorMenuButtonRef}
                  as={Button}
                  isDisabled={isReadOnly || emboss.mode === "repeat"}
                  width="100%"
                  bg="transparent"
                  _hover={{ bg: "transparent" }}
                  _active={{ bg: "transparent" }}
                  _expanded={{ bg: "transparent" }}
                  _disabled={{
                    opacity: 1,
                    color: "black",
                    bg: "gray.50",
                    cursor: "not-allowed",
                    borderColor: "#e2e8f0",
                  }}
                  rightIcon={<ChevronDownIcon color="gray.500" />}
                  onClick={() => !(isReadOnly || emboss.mode === "repeat") && setVendorMenuOpen((p) => !p)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      !(isReadOnly || emboss.mode === "repeat") && setVendorMenuOpen(true);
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
                  color={emboss.vendorName ? "black" : "gray.400"}
                  px={3}
                >
                  <Text noOfLines={1} flex={1} textAlign="left">
                    {vendors.find((o) => o._id === (typeof emboss.vendorName === 'object' ? emboss.vendorName?._id : emboss.vendorName))?.vendorName ||
                      emboss.vendorLabel ||
                      "Select Vendor Name"}
                  </Text>
                </MenuButton>
                <Portal>
                  <MenuList
                    p={2}
                    zIndex={1600}
                    maxH="300px"
                    overflowY="auto"
                    minW="260px"
                    sx={{
                      "&::-webkit-scrollbar": { width: "4px" },
                      "&::-webkit-scrollbar-thumb": {
                        background: "#CBD5E0",
                        borderRadius: "10px",
                      },
                    }}
                  >
                    <Input
                      ref={searchInputRef}
                      placeholder="Search vendor..."
                      size="xs"
                      mb={2}
                      borderRadius="md"
                      value={vendorSearch}
                      autoFocus
                      onClick={(e) => e.stopPropagation()}
                      onChange={(e) => setVendorSearch(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Tab") {
                          vendorMenuButtonRef.current?.focus();
                          setVendorMenuOpen(false);
                        } else if (e.key === "ArrowDown") {
                          e.preventDefault();
                          e.stopPropagation();
                          if (filteredVendors.length > 0) {
                            itemRefs.current[0]?.focus();
                          }
                          } else if (e.key === "Enter") {
                            if (filteredVendors.length > 0) {
                              const selected = filteredVendors[0];
                              setEmboss((prev) => ({ ...prev, vendorName: selected._id, vendorLabel: selected.vendorName, vendorEmail: selected.vendorEmail || selected.email || "" }));
                              clearError("vendorName");
                              setVendorMenuOpen(false);
                              setVendorSearch("");
                            }
                          }
                      }}
                    />
                    <MenuItem
                      fontSize="xs"
                      color="blue.500"
                      fontWeight="medium"
                      _hover={{ bg: "#275B9B", color: "white" }}
                      _focus={{ bg: "#275B9B", color: "white" }}
                      onClick={() => {
                        setVendorMenuOpen(false);
                        vendorModal.onOpen();
                      }}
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
                      <Box p={2}>
                        <Text fontSize="xs" color="gray.500">No vendors found</Text>
                      </Box>
                    )}
                    {filteredVendors.map((v, index) => (
                      <MenuItem
                        key={v._id}
                        ref={(el) => (itemRefs.current[index] = el)}
                        fontSize="xs"
                        borderRadius="sm"
                        bg={v._id === emboss.vendorName ? "blue.50" : undefined}
                        fontWeight={v._id === emboss.vendorName ? "semibold" : "normal"}
                        color={v._id === emboss.vendorName ? "blue.700" : "inherit"}
                        _hover={{ bg: "#275B9B", color: "white" }}
                        _focus={{ bg: "#275B9B", color: "white" }}
                        onClick={() => {
                          setEmboss((prev) => ({ ...prev, vendorId: v._id, vendorName: v._id, vendorLabel: v.vendorName, vendorEmail: v.vendorEmail || v.email || "" }));
                          clearError("vendorName");
                          setVendorMenuOpen(false);
                          setVendorSearch("");
                        }}
                        onKeyDown={(e) => {
                          if (e.key === "Enter" || e.key === " ") {
                            e.preventDefault();
                            setEmboss((prev) => ({ ...prev, vendorId: v._id, vendorName: v._id, vendorLabel: v.vendorName, vendorEmail: v.vendorEmail || v.email || "" }));
                            clearError("vendorName");
                            setVendorMenuOpen(false);
                            setVendorSearch("");
                          } else if (e.key === "ArrowDown") {
                            e.preventDefault();
                            if (index < filteredVendors.length - 1) {
                              itemRefs.current[index + 1]?.focus();
                            }
                          } else if (e.key === "ArrowUp") {
                            e.preventDefault();
                            if (index === 0) {
                              searchInputRef.current?.focus();
                            } else {
                              itemRefs.current[index - 1]?.focus();
                            }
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
              {errors.vendorName && (
                <FormErrorMessage>{errors.vendorName}</FormErrorMessage>
              )}
            </FormControl>






            <FormControl isRequired isInvalid={errors.designerName}>
              <CustomFormLabel>Designer Name</CustomFormLabel>
              <CustomSelect isLoading={dropdownsLoading}
                placeholder="Select Designer Name"
                value={emboss.designerName || ""}
                onChange={(e) => {
                  const val = e.target.value;
                  setEmboss((prev) => ({
                    ...prev,
                    designerName: val,
                    designerId: val,
                  }));
                  if (val) clearError("designerName");
                }}
                isReadOnly={isReadOnly || emboss.mode === "repeat"}
                style={{ height: "1.5rem", fontSize: "0.75rem" }}
              >
                {users.map((u) => (
                  <option key={u._id} value={u._id}>
                    {u.name}
                  </option>
                ))}
              </CustomSelect>
              {errors.designerName && (
                <FormErrorMessage>{errors.designerName}</FormErrorMessage>
              )}
            </FormControl>

            {!id || isReadOnly ? (
              <FormControl>
                <CustomFormLabel>Date</CustomFormLabel>
                <InputGroup>
                  <InputMask
                    mask="99/99/9999"
                    value={toDisplayDate(emboss.date)}
                    onChange={(e) => {
                      const stateVal = toStateDate(e.target.value);
                      setEmboss({ ...emboss, date: stateVal });
                    }}
                    disabled={isReadOnly || emboss.mode === "repeat"}
                  >
                    {(inputProps) => (
                      <CustomInput
                        {...inputProps}
                        placeholder="DD/MM/YYYY"
                        isReadOnly={isReadOnly || emboss.mode === "repeat"}
                        style={{ height: "1.5rem", fontSize: "0.75rem" }}
                        onKeyDown={(e) => {
                          if (inputProps.onKeyDown) inputProps.onKeyDown(e);
                          if (e.key === "Enter" && !isReadOnly && emboss.mode !== "repeat") {
                            e.preventDefault();
                            dateInputRef.current?.showPicker();
                          }
                        }}
                      />
                    )}
                  </InputMask>
                  <InputRightElement h="1.5rem">
                    <Box
                      onClick={() => !isReadOnly && emboss.mode !== "repeat" && dateInputRef.current?.showPicker()}
                      tabIndex={-1}
                      aria-hidden="true"
                      cursor={(isReadOnly || emboss.mode === "repeat") ? "default" : "pointer"}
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
                      value={emboss.date || ""}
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
                      onChange={(e) => setEmboss({ ...emboss, date: e.target.value })}
                    />
                  </InputRightElement>
                </InputGroup>
              </FormControl>
            ) : null}

            <FormControl>
              <CustomFormLabel>Emboss Status</CustomFormLabel>
              <CustomSelect
                value={emboss.embossStatus && emboss.embossStatus !== "pending" ? emboss.embossStatus : "draft"}
                onChange={(e) =>
                  setEmboss({
                    ...emboss,
                    embossStatus: e.target.value,
                  })
                }
                isReadOnly={isReadOnly}
                style={{ height: "1.5rem", fontSize: "0.75rem" }}
              >
                <option value="draft">Draft</option>
                <option value="complete">Complete</option>
              </CustomSelect>
            </FormControl>

            {/* 🔹 Global StatusSelect */}
            <StatusSelect
              formData={emboss}
              setFormData={setEmboss}
              errors={errors}
              isReadOnly={isReadOnly}
            />

            {/* === NEW: Send Plate dropdown === */}
            {emboss.mode !== "repeat" && (
              <FormControl w="max-content">
                <CustomFormLabel fontSize="sm" fontWeight="bold" whiteSpace="nowrap">
                  Send Emboss to Vendor
                </CustomFormLabel>
                <CustomSelect
                  value={emboss.sendPlate || "No"}
                  onChange={(e) =>
                    setEmboss((prev) => ({ 
                      ...prev, 
                      sendPlate: e.target.value,
                      emailRecipients: {
                        ...prev.emailRecipients,
                        sendToVendor: e.target.value === "Yes",
                      }
                    }))
                  }
                  isReadOnly={isReadOnly || (emboss.plateStatus && emboss.plateStatus !== "Not Sent")}
                  style={{ height: "1.5rem", fontSize: "0.8rem", fontWeight: "bold" }}
                >
                  <option value="No">No</option>
                  <option value="Yes">Yes</option>
                </CustomSelect>
              </FormControl>
            )}
            {id && (
              <CreatedInfoFields
                createdAt={emboss.createdAt}
                createdBy={emboss.createdBy || emboss.userId}
                colSpan={2}
              />
            )}
          </SimpleGrid>
        </VStack>
      </SectionLayout>

        {/* ================================================================
            NEW SECTION: Send Plate to Vendor
        ================================================================= */}
        {emboss.sendPlate === "Yes" && emboss.mode !== "repeat" && (
          <>
            <Divider mt={4} mb={0} />
            <Flex justify="space-between" align="center" mt={2} mb={2}>
              <Text fontSize="md" fontWeight="bold" color={"#4C585B"}>
                Send Emboss to Vendor
              </Text>
              {emboss.plateStatus !== "Not Sent" && (
                <Badge colorScheme={getPlateStatusColor(emboss.plateStatus)} fontSize="0.7rem" px={2} py={1}>
                  {emboss.plateStatus}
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
                          value={emboss.plateRequirements}
                          onChange={(e) => {
                            setEmboss((prev) => ({ ...prev, plateRequirements: e.target.value }));
                            setIsEmailSentSuccess(false);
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

                        {/* ---- Emboss Image Upload (Required) ---- */}
                        <FormControl isRequired isInvalid={!!sendPlateErrors.embossImage}>
                          <CustomFormLabel>Emboss Image</CustomFormLabel>
                          <HStack spacing={2} align="center">
                            <Box
                              w="80px"
                              h="60px"
                              border="1px solid #CBD5E0"
                              borderRadius="md"
                              overflow="hidden"
                              cursor={emboss.embossImage ? "pointer" : "copy"}
                              onClick={() => {
                                if (emboss.embossImage) {
                                  onImageOpen();
                                  return;
                                }
                                if (isReadOnly) return;
                                document.getElementById("embossImageInput")?.click();
                              }}
                              bg="gray.50"
                              title={emboss.embossImage ? "Click to preview" : "Click to select image"}
                            >
                              <Image
                                src={emboss.embossImage ? `${photoUrl}/${emboss.embossImage}` : noImage}
                                fallbackSrc={noImage}
                                alt="Emboss Image"
                                objectFit="cover"
                                w="100%"
                                h="100%"
                              />
                            </Box>
                            {!isReadOnly && (
                              <HStack spacing={1}>
                                {emboss.embossImage && (
                                  <Button
                                    size="xs"
                                    onClick={() => document.getElementById("embossImageInput")?.click()}
                                    colorScheme="blue"
                                    variant="outline"
                                    fontSize="0.75rem"
                                    p={2}
                                    height="1.5rem"
                                  >
                                    Change
                                  </Button>
                                )}
                                {emboss.embossImage && (
                                  <IconButton
                                    aria-label="Remove"
                                    icon={<DeleteIcon />}
                                    size="xs"
                                    colorScheme="red"
                                    variant="ghost"
                                    h="1.5rem"
                                    minW="1.5rem"
                                    onClick={() => {
                                      setEmboss({ ...emboss, embossImage: "" });
                                      const fileInput = document.getElementById("embossImageInput");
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
                            id="embossImageInput"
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
                                const uploaded = await fileUpload(file, "emboss");
                                setEmboss((prev) => ({ ...prev, embossImage: uploaded[0] }));
                                clearSendPlateError("embossImage");
                              } catch (err) {
                                console.error("Error uploading emboss image", err);
                                showError("Upload failed", err?.message || "Failed to upload image.");
                              }
                              e.target.value = null;
                            }}
                          />
                          {sendPlateErrors.embossImage && (
                            <FormErrorMessage>{sendPlateErrors.embossImage}</FormErrorMessage>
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
                              value={emboss.plateFileUrl || ""}
                              onChange={(e) => {
                                const val = e.target.value;
                                setEmboss((prev) => ({ ...prev, plateFileUrl: val }));
                                setIsEmailSentSuccess(false);
                                if (val.trim() && /https?:\/\/(?:www\.)?drive\.google\.com\//i.test(val.trim())) {
                                  clearSendPlateError("plateFileUrl");
                                }
                              }}
                              isReadOnly={isReadOnly}
                              style={{ height: "1.5rem", fontSize: "0.75rem" }}
                            />
                            {!isReadOnly && (() => {
                              const lastSendLog = [...(emboss.plateLogs || [])]
                                .reverse()
                                .find((log) => (log.action && log.action.includes("Sent to Vendor")) || log.action === "Email Delivery Failure");
                              const isFailed = lastSendLog?.action === "Email Delivery Failure";
                              const isNotSentYet = !lastSendLog;
                              const showSendButton = (isNotSentYet || isFailed) && !isEmailSentSuccess;
                              if (!showSendButton) return null;
                              const buttonLabel = isFailed ? "Resend Email" : "Send Emboss to Vendor";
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
                    <FormControl isInvalid={sendPlateErrors.emailRecipients} mb={(emboss.emailRecipients?.sendToVendor || emboss.emailRecipients?.sendToManual) ? 2 : 0}>
                      <CustomFormLabel>
                        Email Recipients <Text as="span" color="red.500">*</Text>
                      </CustomFormLabel>

                      <SimpleGrid columns={{ base: 1, md: 2 }} spacing={4}>
                        <VStack align="stretch" spacing={1.5}>
                          <Checkbox
                            size="sm"
                            isChecked={emboss.emailRecipients?.sendToVendor}
                            isDisabled={isReadOnly}
                            onChange={(e) => {
                              setEmboss((prev) => ({
                                ...prev,
                                emailRecipients: { ...prev.emailRecipients, sendToVendor: e.target.checked },
                              }));
                              clearSendPlateError("emailRecipients");
                            }}
                          >
                            Vendor Email
                          </Checkbox>
                          {emboss.emailRecipients?.sendToVendor && (
                            (() => {
                              const vendorId = typeof emboss.vendorName === 'object' ? emboss.vendorName?._id : emboss.vendorName;
                              const selectedVendorFromList = vendors.find((v) => v._id === vendorId);
                              const vendorEmail =
                                emboss.vendorEmail ||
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
                            isChecked={emboss.emailRecipients?.sendToManual}
                            isDisabled={isReadOnly}
                            onChange={(e) => {
                              setEmboss((prev) => ({
                                ...prev,
                                emailRecipients: { ...prev.emailRecipients, sendToManual: e.target.checked },
                              }));
                              clearSendPlateError("emailRecipients");
                            }}
                          >
                            Any Other(CC)
                          </Checkbox>
                          {emboss.emailRecipients?.sendToManual && (
                            <FormControl isInvalid={!!sendPlateErrors.manualEmail}>
                              <CustomInput
                                type="email"
                                placeholder="Enter email address"
                                value={emboss.emailRecipients?.manualEmail || ""}
                                onChange={(e) => {
                                  const val = e.target.value;
                                  setEmboss((prev) => ({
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
                                  const manualEmailVal = (emboss.emailRecipients?.manualEmail || "").trim();
                                  const emailRegexStrict = /^[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}$/i;
                                  if (manualEmailVal && !emailRegexStrict.test(manualEmailVal)) {
                                    setSendPlateErrors((prev) => ({ ...prev, manualEmail: "Invalid email address." }));
                                  } else if (!manualEmailVal) {
                                    setSendPlateErrors((prev) => ({ ...prev, manualEmail: "Email address is required when Any Other(CC) is selected." }));
                                  } else {
                                    const vendorId = typeof emboss.vendorName === 'object' ? emboss.vendorName?._id : emboss.vendorName;
                                    const selectedVendorFromList = vendors.find((v) => v._id === vendorId);
                                    const defaultEmail =
                                      (typeof emboss.vendorName === 'object' ? (emboss.vendorName?.email || emboss.vendorName?.concernPersonEmail) : null) ||
                                      selectedVendorFromList?.email ||
                                      selectedVendorFromList?.concernPersonEmail || "";
                                    const currentVendorEmail = (emboss.vendorEmail !== undefined ? emboss.vendorEmail : defaultEmail || "").trim().toLowerCase();
                                    if (emboss.emailRecipients?.sendToVendor && currentVendorEmail && manualEmailVal.toLowerCase() === currentVendorEmail) {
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

            {/* Step 2: Vendor Response Tracking */}
            {/* Plate History & Tracking */}
            {(id || emboss._id) && displayPlateLogs.length > 0 && (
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
                                  {log.performedByName || log.performedByRole || "System"}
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
          </>
        )}

        {/* Buttons */}
        <StepReceived
          path="emboss"
          id={id}
          words="emboss block"
          plateStatus={emboss.plateStatus}
          vendor={emboss.vendorName}
          isReadOnly={isReadOnly}
          onChange={(doc) => setEmboss((prev) => ({ ...prev, plateStatus: doc?.plateStatus, embossStatus: doc?.embossStatus }))}
        />
        <ButtonsLayout>
          {!isReadOnly ? (
            <>
              <CustomButton
                onClick={() => handleSubmit()}
                isDisabled={loading || isSubmitting || sendPlateLoading || (id ? !isDirty : false)}
                isLoading={loading || isSubmitting}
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
                    const currentStatus = emboss.embossStatus || "draft";
                    const tabMap = { draft: "draft", complete: "complete", pending: "pending" };
                    navigate("/admin/emboss", { state: { activeTab: tabMap[currentStatus] || "draft" } });
                  }
                }}
                style={{ height: "1.5rem", fontSize: "0.75rem" }}
              >
                Cancel
              </CustomButton>
            </>
          ) : (
            <CustomButton
              designType={3}
              onClick={onClose}
              style={{ height: "1.5rem", fontSize: "0.75rem" }}
            >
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
