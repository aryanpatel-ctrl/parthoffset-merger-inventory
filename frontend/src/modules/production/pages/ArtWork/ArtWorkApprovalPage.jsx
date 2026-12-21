//artworkapproval.jsx

import { isThreeDimensional, processFormOf, useCategoryLookup } from "../../../../shared/categoryRules";
import { useState, useEffect, useRef, useMemo } from "react";
import { useLocation, useParams } from "react-router-dom";
import {
  Box,
  Button,
  ButtonGroup,
  Container,
  Flex,
  Heading,
  Text,
  Textarea,
  VStack,
  HStack,
  Image,
  Divider,
  Spinner,
  IconButton,
  Tooltip,
  Badge,
  Progress,
  Modal,
  ModalOverlay,
  ModalContent,
  ModalHeader,
  ModalBody,
  ModalFooter,
  ModalCloseButton,
  Tag,
  useDisclosure,
  Input,
  SimpleGrid,
  Slider,
  SliderTrack,
  SliderFilledTrack,
  SliderThumb,
  Popover,
  PopoverTrigger,
  PopoverContent,
  PopoverBody,
  PopoverArrow,
  Grid,
  GridItem,
  Menu,
  MenuButton,
  MenuList,
  MenuItem,
  MenuDivider
} from "@chakra-ui/react";
import { useStyledToast as useToast } from "../../../../hooks/useCustomToast";
import {
  FaEraser, FaCheck, FaTimes, FaExclamationTriangle,
  FaExternalLinkAlt, FaInfoCircle, FaChevronLeft, FaChevronRight, FaChevronDown,
  FaPencilAlt, FaUndo, FaFont, FaArrowsAlt, FaPen, FaShapes,
  FaSearchPlus, FaSearchMinus, FaExpand, FaCheckCircle, FaClock, FaTimesCircle, FaExclamationCircle,
  FaSquare, FaRegCircle, FaPaperPlane, FaPaperclip, FaPrint, FaDownload, FaHandPaper, FaPlus, FaMinus
} from "react-icons/fa";
import { FiTrash2 } from "react-icons/fi";
import { FaHighlighter } from "react-icons/fa6";
import { Helmet } from "react-helmet";
import { API_BASE_URL, PUBLIC_API_BASE_URL } from "../../../../config/constants";
import { formatDateTimeForDisplay, formatDateForDisplay, formatSize } from "../../../../utils/dateHelpers";
import Logo from "../../../../assets/defualtLogo.png";
// The PDF worker from our own build, never another site (owner 2026-11-09)
import pdfWorkerUrl from "pdfjs-dist/build/pdf.worker.min.js?url";

/**
 * The PDF and print libraries load only when they are used (owner 2026-11-09: the client's first open was 1.7 MB): the PDF
 * reader when a design is a PDF, the print copy's makers when the client downloads it. Its character maps and fonts are
 * ours too (public/pdfjs, copied from pdfjs-dist), fetched one file at a time only when a PDF needs one
 */
let pdfjsReady = null;
const loadPdfjs = () => (pdfjsReady ??= import("pdfjs-dist").then((m) => {
  const lib = m.getDocument ? m : m.default;
  lib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;
  return lib;
}));
const PDF_CMAPS = "/pdfjs/cmaps/";
const PDF_FONTS = "/pdfjs/standard_fonts/";
const loadJsPdf = () => import("jspdf").then((m) => m.jsPDF);
const loadHtml2canvas = () => import("html2canvas").then((m) => m.default);
const loadPdfRenderer = () => Promise.all([import("@react-pdf/renderer"), import("../../components/ArtworkPDF/ArtworkPDFTemplate")])
  .then(([renderer, template]) => ({ renderPdf: renderer.pdf, ArtworkPDFTemplate: template.ArtworkPDFTemplate }));
const drawMultiLineTextOnCanvas = (ctx, text, x, y, fontSize, maxW, align, color, lineSpacing) => {
  if (!text) return;
  const lines = text.split('\n');
  const finalLines = [];
  ctx.font = `bold ${fontSize}px Arial`;
  lines.forEach(line => {
    const words = line.split(' ');
    let currentLine = '';
    for (let i = 0; i < words.length; i++) {
      const word = words[i];
      const testLine = currentLine ? `${currentLine} ${word}` : word;
      const testWidth = ctx.measureText(testLine).width;
      if (testWidth > maxW) {
        if (currentLine) {
          finalLines.push(currentLine);
          currentLine = word;
          if (ctx.measureText(currentLine).width > maxW) {
            finalLines.push(currentLine);
            currentLine = '';
          }
        } else {
          finalLines.push(word);
          currentLine = '';
        }
      } else {
        currentLine = testLine;
      }
    }
    if (currentLine || words.length === 1 && words[0] === '') {
      finalLines.push(currentLine);
    }
  });
  ctx.fillStyle = color;
  ctx.textAlign = align || "center";
  ctx.textBaseline = "middle";
  ctx.strokeStyle = "white";
  ctx.lineWidth = fontSize / 10;
  const lineHeight = fontSize * (lineSpacing || 1.2);
  const totalHeight = finalLines.length * lineHeight;
  const startY = y - (totalHeight / 2) + (lineHeight / 2);
  finalLines.forEach((lineText, idx) => {
    if (lineText) {
      const lineY = startY + idx * lineHeight;
      ctx.strokeText(lineText, x, lineY);
      ctx.fillText(lineText, x, lineY);
    }
  });
};
const PEN_COLORS = [
  "#000000", "#ffffff", "#e5e7eb", "#9ca3af", "#4b5563", "#1f2937",
  "#db2777", "#dc2626", "#ea580c", "#d97706", "#facc15", "#84cc16",
  "#a3e635", "#22c55e", "#16a34a", "#06b6d4", "#3b82f6", "#6366f1",
  "#8b5cf6", "#a855f7", "#fef3c7", "#fde68a", "#b45309", "#78350f",
  "#fbcfe8", "#fef08a", "#d9f99d", "#86efac", "#bae6fd", "#c7d2fe"
];
const HIGHLIGHTER_COLORS = [
  "#facc15", "#22c55e", "#7dd3fc", "#ec4899", "#f97316", "#a855f7"
];
const extractFB = (str) => { if (!str || String(str).toUpperCase() === 'NO' || String(str).toUpperCase() === 'NONE') return { f: 'None', b: 'None' }; const s = String(str); if (!/F:/i.test(s) && !/B:/i.test(s)) return { f: s, b: 'None' }; let f = 'None'; let b = 'None'; let parts = s.split('|'); if (parts.length === 1) { const fIndex = s.toLowerCase().indexOf('f:'); const bIndex = s.toLowerCase().indexOf('b:'); if (fIndex !== -1 && bIndex !== -1) { if (fIndex < bIndex) { f = s.substring(fIndex + 2, bIndex).trim(); b = s.substring(bIndex + 2).trim(); } else { b = s.substring(bIndex + 2, fIndex).trim(); f = s.substring(fIndex + 2).trim(); } } else if (fIndex !== -1) { f = s.substring(fIndex + 2).trim(); } else if (bIndex !== -1) { b = s.substring(bIndex + 2).trim(); } } else { parts.forEach(part => { if (/F:/i.test(part)) f = part.replace(/.*?F:\s*/i, '').trim(); else if (/B:/i.test(part)) b = part.replace(/.*?B:\s*/i, '').trim(); }); } return { f: f.replace(/[\/|\s]+$/, '').replace(/^[\/|\s]+/, ''), b: b.replace(/[\/|\s]+$/, '').replace(/^[\/|\s]+/, '') }; };
const capitalizeFoil = (val) => {
  if (!val) return val;
  const s = String(val).trim();
  if (s.length === 0) return s;
  return s.charAt(0).toUpperCase() + s.slice(1);
};
const normalizeDecision = (decision) => String(decision || "").trim().toLowerCase();
const isApprovedDecision = (decision) => ["approve", "approved"].includes(normalizeDecision(decision));
const isRejectedDecision = (decision) => ["reject", "rejected"].includes(normalizeDecision(decision));
const isCorrectionDecision = (decision) => normalizeDecision(decision) === "need correction";
const getOutputDecisionLabel = (decision) => {
  if (isApprovedDecision(decision)) return "Approved";
  if (isRejectedDecision(decision)) return "Rejected";
  if (isCorrectionDecision(decision)) return "Need Correction";
  return decision || "";
};
const getOutputAuthLabel = (decision) => {
  if (isApprovedDecision(decision)) return "Approved by";
  if (isRejectedDecision(decision)) return "Rejected by";
  return "Reviewed by";
};
export default function ArtWorkApprovalPage() {
  const categoryOf = useCategoryLookup();
  const { id } = useParams();
  const location = useLocation();
  const [artWork, setArtWork] = useState(null);
  // The Foil type master's names come with the approval page itself: the client has no sign-in to read the master
  const foilTypeNames = useMemo(() => (artWork?.foilTypeNames || []).filter(Boolean).map((n) => String(n).trim().toLowerCase()), [artWork]);
  const [loading, setLoading] = useState(true);
  const [accessError, setAccessError] = useState("");
  const [imageLoading, setImageLoading] = useState(true);
  const [imageLoadError, setImageLoadError] = useState(false);
  const [pdfDoc, setPdfDoc] = useState(null);
  const [pdfLoading, setPdfLoading] = useState(false);
  const [zoomLoading, setZoomLoading] = useState(false);
  const [pageChangeLoading, setPageChangeLoading] = useState(false);
  const pageChangeTimeoutRef = useRef(null);
  const [notes, setNotes] = useState("");
  const [decision, setDecision] = useState(null);
  const [showJobDetails, setShowJobDetails] = useState(false);
  const [submittingDecision, setSubmittingDecision] = useState(null);
  const [selectedAction, setSelectedAction] = useState(null);
  const [signature, setSignature] = useState('');
  const [validationErrors, setValidationErrors] = useState({ signature: "", notes: "" });
  const validateSignature = (val) => {
    if (!val) return "";
    // Emoji and pictograms only (the old range \u2000-\u3300 also caught curly quotes, dashes and "..." that phones type by themselves)
    const emojiRegex = /[\u00a9\u00ae]|\p{Extended_Pictographic}/u;
    if (emojiRegex.test(val)) {
      return "Emojis are not allowed.";
    }
    // As TEAM's: emoji only (the server keeps a name of at most 100 characters)
    if (val.trim().length > 100) return "Maximum 100 characters allowed.";
    return "";
  };
  const validateNotes = (val) => {
    if (!val) return "";
    // Emoji and pictograms only (the old range \u2000-\u3300 also caught curly quotes, dashes and "..." that phones type by themselves)
    const emojiRegex = /[\u00a9\u00ae]|\p{Extended_Pictographic}/u;
    if (emojiRegex.test(val)) {
      return "Emojis are not allowed.";
    }
    if (val.length > 500) {
      return "Notes cannot exceed 500 characters.";
    }
    return "";
  };
  // Gallery State
  const [currentIndex, setCurrentIndex] = useState(0);
  const [allLinks, setAllLinks] = useState([]);
  const [linksComputed, setLinksComputed] = useState(false);
  const [annotations, setAnnotations] = useState([]); // Array of dataURLs
  const [clientAttachments, setClientAttachments] = useState([]); // Array of file paths
  const [uploadingFiles, setUploadingFiles] = useState(false);
  const [fileUploadError, setFileUploadError] = useState('');
  const [submittedSuccessfully, setSubmittedSuccessfully] = useState(false);
  const { isOpen: isAttachmentModalOpen, onOpen: onAttachmentModalOpen, onClose: onAttachmentModalClose } = useDisclosure();
  const { isOpen: isConfirmSkipModalOpen, onOpen: onConfirmSkipModalOpen, onClose: onConfirmSkipModalClose } = useDisclosure();
  // The signed copy given as a link (when the sender asked for it)
  const [attachmentLink, setAttachmentLink] = useState('');
  // Undo History
  const [history, setHistory] = useState([]);
  const [pathsByImage, setPathsByImage] = useState([]);
  const activePathRef = useRef(null);
  // Cache refs - declared early so computed vars below can safely reference them
  const pdfCacheRef = useRef({});
  const loadedImagesRef = useRef(new Set());
  const versionLinksCache = useRef({});
  const renderedPdfPageRef = useRef(""); // NEW: tracks which PDF page is ACTUALLY drawn on canvas
  // Once any content has been shown, never blank-out the view during version switching
  const hasEverShownContentRef = useRef(false);
  const urlParams = new URLSearchParams(location.search);
  const urlVersion = urlParams.get('version') ? parseInt(urlParams.get('version')) : null;
  const urlEntryId = urlParams.get('entryId');
  const urlToken = urlParams.get('token');
  const hasAnnotationImageParam = urlParams.has('image');
  const urlImageIndex = hasAnnotationImageParam ? parseInt(urlParams.get('image'), 10) : null;
  const [selectedViewingVersion, setSelectedViewingVersion] = useState(null);
  const [selectedViewingEntryId, setSelectedViewingEntryId] = useState(null);
  // The day the page is dated by: the form's View link says it (actionDate: when it was sent or decided), until
  // another version is picked here (TEAM's selectedViewingActionDate)
  const urlActionDate = urlParams.get('actionDate');
  const [viewActionDate, setViewActionDate] = useState(urlActionDate || null);
  const urlViewMode = urlParams.get('viewMode');
  // An entry by its id: the versions' _id is the entry's own id (the form's View sends the same one as entryId)
  const sameEntry = (v, entryId) => !!entryId && (v._id === entryId || v.id === entryId);
  const getSpecificVersionObj = (vNum, entryId = selectedViewingEntryId) => {
    if (!artWork || !artWork.versions) return null;
    const matches = artWork.versions.filter(v => v.versionNumber === vNum);
    if (matches.length === 0) return null;
    for (const wanted of [entryId, urlEntryId]) {
      const match = matches.find(v => sameEntry(v, wanted));
      if (match) return match;
    }
    // The signed-in preview names the entry it opened
    if (artWork.previewEntryNo) {
      const match = matches.find(v => v.entryNo === artWork.previewEntryNo);
      if (match) return match;
    }
    if (urlToken) {
      const match = matches.find(v => {
        if (v.approvalToken === urlToken) return true;
        if (v.approvalTokens && Array.isArray(v.approvalTokens)) {
          return v.approvalTokens.some(t => t.token === urlToken);
        }
        return false;
      });
      if (match) return match;
    }
    // Fallback: Return the LATEST entry for that version number
    return matches[matches.length - 1];
  };
  const currentVersionNum = artWork ? Number(artWork.currentVersion) : 0;
  const isExpiredLink = urlVersion && artWork && Number(urlVersion) !== currentVersionNum;
  const isViewingPast = selectedViewingVersion && artWork && Number(selectedViewingVersion) < currentVersionNum;
  const isCurrentSubmitted = Number(selectedViewingVersion) === currentVersionNum && decision;
  const isInternalPreviewMode = window.location.pathname.includes('/admin/production/art-work/preview');
  const isOldEntry = (() => {
    if (artWork && artWork.isReadOnlyLink && selectedViewingVersion === currentVersionNum) {
      return true;
    }
    if (!artWork || !artWork.versions || !selectedViewingVersion) return false;
    const activeEntries = artWork.versions.filter(v =>
      !!v.sentAt || (v.clientDecision && !["Pending", "pending", ""].includes(v.clientDecision))
    );
    const sameVersionEntries = activeEntries.filter(v => v.versionNumber === selectedViewingVersion);
    if (sameVersionEntries.length <= 1) return false;
    const currentVerObj = getSpecificVersionObj(selectedViewingVersion);
    if (!currentVerObj) return false;
    const latestEntryForThisVersion = sameVersionEntries[sameVersionEntries.length - 1];
    if (currentVerObj.approvalToken && latestEntryForThisVersion.approvalToken) {
      return currentVerObj.approvalToken !== latestEntryForThisVersion.approvalToken;
    }
    if (currentVerObj._id && latestEntryForThisVersion._id) {
      return currentVerObj._id !== latestEntryForThisVersion._id;
    }
    return false;
  })();
  const viewingVersionLabel = (() => {
    if (!selectedViewingVersion) return "";
    const isCurrent = selectedViewingVersion === currentVersionNum;
    if (isOldEntry) {
      return `V${selectedViewingVersion}`;
    }
    if (artWork && artWork.versions) {
      const activeEntries = artWork.versions.filter(v =>
        !!v.sentAt || (v.clientDecision && !["Pending", "pending", ""].includes(v.clientDecision))
      );
      const sameVersionEntries = activeEntries.filter(v => v.versionNumber === selectedViewingVersion);
      if (sameVersionEntries.length > 1 && isCurrent) {
        return `V${selectedViewingVersion}`;
      }
    }
    return `V${selectedViewingVersion}`;
  })();
  // If the user clicked an old link, the entire session is locked to static view to prevent submitting on an old token
  // Also lock to static view if the designer is just previewing internally or if user is a viewer
  const isStaticView = isInternalPreviewMode || isExpiredLink || isViewingPast || isCurrentSubmitted || isOldEntry || !!artWork?.isViewerMode;
  const viewingVerObj = isStaticView ? getSpecificVersionObj(selectedViewingVersion) : null;
  const isClientDecisionValid = Boolean(
    (viewingVerObj?.clientDecision && !['pending', 'sent to client', 'resent to client', ''].includes(String(viewingVerObj.clientDecision).toLowerCase().trim())) ||
    (selectedAction && !['pending', 'sent to client', 'resent to client', ''].includes(String(selectedAction).toLowerCase().trim())) ||
    (decision && !['pending', 'sent to client', 'resent to client', ''].includes(String(decision).toLowerCase().trim()))
  );
  const shouldShowClientDecisionDetails = urlViewMode !== 'designer' && isClientDecisionValid;
  const getFileIdFromLink = (link) => {
    if (!link) return null;
    const patterns = [
      /\/file\/d\/([a-zA-Z0-9_-]+)/i,
      /id=([a-zA-Z0-9_-]+)/i,
      /\/open\?id=([a-zA-Z0-9_-]+)/i,
      /\/d\/([a-zA-Z0-9_-]+)/i
    ];
    for (let p of patterns) {
      const m = link.match(p);
      if (m && m[1]) return m[1];
    }
    return null;
  };
  const getPdfUrl = () => {
    if (!artWork) return null;
    const verObj = getSpecificVersionObj(selectedViewingVersion || artWork.currentVersion);
    const dLinks = verObj?.googleDriveLinks?.length > 0
      ? verObj.googleDriveLinks
      : (artWork.googleDriveLinks || (artWork.googleDriveLink ? [artWork.googleDriveLink] : []));
    const fileLink = dLinks.find(link => link && !link.includes('/folders/'));
    const fileId = getFileIdFromLink(fileLink);
    if (fileId) {
      return `${getDynamicApiBaseUrl()}/api/public/art-work/raw/${fileId}`;
    }
    return null;
  };
  const currentPdfUrl = getPdfUrl();
  const shouldUseClientAnnotationImage =
    isStaticView &&
    viewingVerObj?.clientAnnotations?.length > 0 &&
    (!isInternalPreviewMode || hasAnnotationImageParam);
  const currentArtworkSource = shouldUseClientAnnotationImage
    ? (viewingVerObj.clientAnnotations[currentIndex] || viewingVerObj.clientAnnotations[0] || "")
    : (allLinks[currentIndex]?.url || "");
  // Check if current source is already in memory (pdf cache or image cache)
  const isCurrentSourceCached = (() => {
    if (!currentArtworkSource) return false;
    if (currentPdfUrl) {
      // For PDFs: "cached" should mean this exact page is ALREADY drawn on canvas,
      // not just that the PDF document object has been parsed.
      return renderedPdfPageRef.current === `${currentPdfUrl}::${currentIndex}`;
    }
    if (loadedImagesRef.current.has(currentArtworkSource)) return true;
    return false;
  })();
  // Only show spinner on the very first load (no content visible yet).
  // Never show overlay during version switching — old image stays visible.
  const shouldShowImageLoading = Boolean(currentArtworkSource) && (loading || imageLoading || pdfLoading) && !isCurrentSourceCached && !hasEverShownContentRef.current;
  useEffect(() => {
    if (!currentArtworkSource || loading) {
      if (!hasEverShownContentRef.current) setImageLoading(true);
      setImageLoadError(false);
      return;
    }
    const isImageCached = !currentPdfUrl && loadedImagesRef.current.has(currentArtworkSource);
    const isPdfPageAlreadyDrawn = currentPdfUrl && renderedPdfPageRef.current === `${currentPdfUrl}::${currentIndex}`;
    if (isImageCached || isPdfPageAlreadyDrawn) {
      setImageLoading(false);
    } else if (!hasEverShownContentRef.current) {
      setImageLoading(true);
    }
    setImageLoadError(false);
  }, [currentArtworkSource, loading, currentPdfUrl, currentIndex]);
  useEffect(() => {
    if (selectedViewingVersion) {
      const el = document.getElementById(`version-button-${selectedViewingVersion}`);
      if (el) {
        // Use setTimeout to ensure rendering is complete before scrolling
        setTimeout(() => {
          el.scrollIntoView({ behavior: 'smooth', inline: 'center', block: 'nearest' });
        }, 100);
      }
    }
  }, [selectedViewingVersion]);
  const buildVersionLinksAsync = async (versionNumber, entryId = selectedViewingEntryId) => {
    if (!artWork || !versionNumber) return [];
    const verObj = getSpecificVersionObj(versionNumber, entryId);
    const isCurrent = versionNumber === artWork.currentVersion;
    const links = [];
    const image = verObj?.artworkImage || (isCurrent ? artWork.artworkImage : null);
    if (image) links.push({ type: 'local', url: `${getDynamicPhotoUrl()}/${image}` });
    const pages = verObj?.artworkPages?.length > 0
      ? verObj.artworkPages
      : [];
    if (pages.length > 0) {
      pages.forEach((page, index) => {
        const url = `${getDynamicPhotoUrl()}/${page.imageUrl}`;
        links.push({ type: 'uploaded-page', url: url, fallbackUrl: url, original: page.imageUrl, pageIndex: index });
      });
    } else {
      const dLinks = verObj?.googleDriveLinks?.length > 0
        ? verObj.googleDriveLinks
        : (isCurrent ? (artWork.googleDriveLinks || (artWork.googleDriveLink ? [artWork.googleDriveLink] : [])) : []);
      for (const link of dLinks) {
        let fileId = null;
        const patterns = [/\/file\/d\/([a-zA-Z0-9_-]+)/i, /id=([a-zA-Z0-9_-]+)/i, /\/open\?id=([a-zA-Z0-9_-]+)/i, /\/d\/([a-zA-Z0-9_-]+)/i];
        for (let p of patterns) {
          const m = link.match(p);
          if (m && m[1]) {
            fileId = m[1];
            break;
          }
        }
        const thumbUrl = getGoogleDriveDirectLink(link);
        let rawUrl = thumbUrl;
        if (fileId && !rawUrl.includes('/raw/')) {
          rawUrl = `${getDynamicApiBaseUrl()}/api/public/art-work/raw/${fileId}`;
        }
        links.push({ type: 'drive', url: rawUrl, fallbackUrl: rawUrl, original: link });
      }
    }
    return links;
  };
  const resetVersionTransientState = () => {
    canvasSetupRef.current = { index: -1, width: 0, height: 0, sourceKey: "" };
    renderedPdfPageRef.current = "";
    setPageChangeLoading(false);
    if (pageChangeTimeoutRef.current) {
      clearTimeout(pageChangeTimeoutRef.current);
      pageChangeTimeoutRef.current = null;
    }
    setHistory([]);
    setPathsByImage([]);
    setActiveTextId(null);
    setTextInput({ x: 0, y: 0, value: "" });
    setDraggingId(null);
    setResizingId(null);
    setTextObjectsByImage([]);
    // Removed setImageSize reset to preserve scroll position during version swap
    const canvas = canvasRef.current;
    if (canvas) {
      const context = canvas.getContext("2d");
      context?.clearRect(0, 0, canvas.width, canvas.height);
    }
    const previewCanvas = previewCanvasRef.current;
    if (previewCanvas) {
      const previewContext = previewCanvas.getContext("2d");
      previewContext?.clearRect(0, 0, previewCanvas.width, previewCanvas.height);
    }
  };
  const applyVersionView = async (versionNumber, preferredIndex = currentIndex, entryId = null, actionDate = null) => {
    if (!artWork || !versionNumber) return;
    if (versionNumber === selectedViewingVersion && preferredIndex === currentIndex && entryId === selectedViewingEntryId) return;
    setViewActionDate(actionDate);
    if (selectedViewingVersion !== null && containerRef.current) {
      const scrollH = Math.max(1, containerRef.current.scrollHeight - containerRef.current.clientHeight);
      const scrollW = Math.max(1, containerRef.current.scrollWidth - containerRef.current.clientWidth);
      const stateKey = `V${selectedViewingVersion}-P${currentIndex}`;
      viewStatesRef.current[stateKey] = {
        zoom: zoomValueRef.current,
        top: containerRef.current.scrollTop,
        left: containerRef.current.scrollLeft,
        pctTop: containerRef.current.scrollTop / scrollH,
        pctLeft: containerRef.current.scrollLeft / scrollW
      };
    }
    const targetKey = `V${versionNumber}-P${preferredIndex}`;
    const savedState = viewStatesRef.current[targetKey];
    if (savedState) {
      setZoom(savedState.zoom);
      scrollPosRef.current = {
        type: 'absolute',
        top: savedState.top,
        left: savedState.left
      };
    } else {
      if (containerRef.current) {
        const scrollH = Math.max(1, containerRef.current.scrollHeight - containerRef.current.clientHeight);
        const scrollW = Math.max(1, containerRef.current.scrollWidth - containerRef.current.clientWidth);
        scrollPosRef.current = {
          type: 'percentage',
          pctTop: containerRef.current.scrollTop / scrollH,
          pctLeft: containerRef.current.scrollLeft / scrollW
        };
      }
    }
    setSelectedViewingEntryId(entryId);
    const verObj = getSpecificVersionObj(versionNumber, entryId);
    const versionIsPast = artWork && versionNumber < artWork.currentVersion;
    const versionIsCurrentSubmitted = versionNumber === artWork?.currentVersion && decision;
    const versionIsStatic = isInternalPreviewMode || isExpiredLink || versionIsPast || versionIsCurrentSubmitted || isOldEntry;
    const useVersionAnnotations =
      versionIsStatic &&
      verObj?.clientAnnotations?.length > 0 &&
      (!isInternalPreviewMode || hasAnnotationImageParam);
    // If we have cached links for this version, apply state SYNCHRONOUSLY first (zero-delay switch)
    const cacheKey = `${versionNumber}-${entryId || 'default'}`;
    if (versionLinksCache.current[cacheKey]) {
      const cachedLinks = versionLinksCache.current[cacheKey];
      const cachedAnnotations = useVersionAnnotations ? verObj.clientAnnotations : new Array(cachedLinks.length).fill(null);
      const imageCount = (useVersionAnnotations ? verObj.clientAnnotations.length : 0) || cachedLinks.length;
      const nextIndex = imageCount > 0
        ? Math.min(Math.max(Number.isInteger(urlImageIndex) ? urlImageIndex : preferredIndex, 0), imageCount - 1)
        : 0;
      resetVersionTransientState();
      setSelectedViewingVersion(versionNumber);
      setCurrentIndex(nextIndex);
      setAllLinks(cachedLinks);
      setAnnotations(cachedAnnotations);
      setLinksComputed(true);
      return;
    }
    // First time: build links async, then cache + set state
    const links = await buildVersionLinksAsync(versionNumber, entryId);
    versionLinksCache.current[cacheKey] = links; // Save to cache for instant future use
    const annotations = useVersionAnnotations ? verObj.clientAnnotations : new Array(links.length).fill(null);
    const imageCount = (useVersionAnnotations ? verObj.clientAnnotations.length : 0) || links.length;
    const nextIndex = imageCount > 0
      ? Math.min(Math.max(Number.isInteger(urlImageIndex) ? urlImageIndex : preferredIndex, 0), imageCount - 1)
      : 0;
    resetVersionTransientState();
    setSelectedViewingVersion(versionNumber);
    setCurrentIndex(nextIndex);
    setAllLinks(links);
    setAnnotations(annotations);
    setLinksComputed(true);
  };
  useEffect(() => {
    if (artWork && selectedViewingVersion === null) {
      // The entry opened: the preview's, the View's entryId, the link's own (its token); else the version asked or the current
      const opened = (artWork.previewEntryNo && artWork.versions.find(v => v.entryNo === artWork.previewEntryNo))
        || (urlEntryId && artWork.versions.find(v => sameEntry(v, urlEntryId)))
        || (urlToken && artWork.versions.find(v => v.approvalToken === urlToken))
        || null;
      applyVersionView(
        opened?.versionNumber || urlVersion || artWork.currentVersion,
        Number.isInteger(urlImageIndex) ? urlImageIndex : 0,
        opened?._id || urlEntryId,
        urlActionDate
      );
    }
  }, [artWork, selectedViewingVersion, urlToken, urlVersion, urlImageIndex, urlEntryId, urlActionDate]);
  // Handle cases where static view flags change but version hasn't
  useEffect(() => {
    if (artWork && selectedViewingVersion && linksComputed) {
      const verObj = getSpecificVersionObj(selectedViewingVersion);
      const versionIsPast = selectedViewingVersion < artWork.currentVersion;
      const versionIsCurrentSubmitted = selectedViewingVersion === artWork.currentVersion && decision;
      const versionIsStatic = isInternalPreviewMode || isExpiredLink || versionIsPast || versionIsCurrentSubmitted || isOldEntry;
      const useVersionAnnotations =
        versionIsStatic &&
        verObj?.clientAnnotations?.length > 0 &&
        (!isInternalPreviewMode || hasAnnotationImageParam);
      if (useVersionAnnotations && annotations !== verObj.clientAnnotations) {
        setAnnotations(verObj.clientAnnotations);
        const maxIndex = Math.max(0, verObj.clientAnnotations.length - 1);
        if (currentIndex > maxIndex) setCurrentIndex(maxIndex);
      }
    }
  }, [artWork, selectedViewingVersion, isStaticView, urlImageIndex, hasAnnotationImageParam, isInternalPreviewMode, decision, linksComputed]);
  const [tool, setTool] = useState(null);
  const [brushColor, setBrushColor] = useState("#FF0000");
  const [penSize, setPenSize] = useState(4);
  const [highlighterSize, setHighlighterSize] = useState(4);
  const [textSize, setTextSize] = useState(12);
  const [shapeSize, setShapeSize] = useState(4);
  const [eraserSize, setEraserSize] = useState(10);
  const strokeWidth = tool === 'text' ? textSize
    : tool === 'highlighter' ? highlighterSize
      : ['rectangle', 'circle'].includes(tool) ? shapeSize
        : tool === 'eraser' ? eraserSize
          : penSize;
  const STROKE_PRESETS = { S: 2, M: 4, L: 8, XL: 14 };
  const [isDrawing, setIsDrawing] = useState(false);
  const [textObjectsByImage, setTextObjectsByImage] = useState([]);
  const [submittedData, setSubmittedData] = useState(null);
  const [activeTextId, setActiveTextId] = useState(null);
  const [draggingId, setDraggingId] = useState(null);
  const [resizingId, setResizingId] = useState(null);
  const [resizeStartSize, setResizeStartSize] = useState(0);
  const [resizeStartPctW, setResizeStartPctW] = useState(0.35);
  const [resizeStartPos, setResizeStartPos] = useState({ x: 0, y: 0 });
  const [dragOffset, setDragOffset] = useState({ x: 0, y: 0 });
  useEffect(() => {
    if (isDrawing || draggingId !== null || resizingId !== null) {
      const handleGlobalMove = (e) => {
        if (draggingId !== null || resizingId !== null) {
          handleGlobalMouseMove(e);
        }
        if (isDrawing) {
          draw({ nativeEvent: e });
        }
      };
      const handleGlobalUp = (e) => {
        if (isDrawing) {
          stopDrawing({ nativeEvent: e });
        }
        handleGlobalMouseUp();
      };
      window.addEventListener("mousemove", handleGlobalMove);
      window.addEventListener("touchmove", handleGlobalMove, { passive: false });
      window.addEventListener("mouseup", handleGlobalUp);
      window.addEventListener("touchend", handleGlobalUp);
      return () => {
        window.removeEventListener("mousemove", handleGlobalMove);
        window.removeEventListener("touchmove", handleGlobalMove);
        window.removeEventListener("mouseup", handleGlobalUp);
        window.removeEventListener("touchend", handleGlobalUp);
      };
    }
  }, [isDrawing, draggingId, resizingId, currentIndex]);
  const activeInputRef = useRef(null);
  const [textInput, setTextInput] = useState({ x: 0, y: 0, value: "" });
  useEffect(() => {
    if (activeTextId && activeInputRef.current) {
      setTimeout(() => {
        const textarea = activeInputRef.current;
        if (textarea) {
          textarea.focus();
          textarea.style.height = 'auto';
          textarea.style.height = `${textarea.scrollHeight}px`;
          const len = textarea.value.length;
          textarea.setSelectionRange(len, len);
        }
      }, 50);
    }
  }, [activeTextId]);
  useEffect(() => {
    if (activeTextId && activeInputRef.current) {
      const textarea = activeInputRef.current;
      textarea.style.height = 'auto';
      textarea.style.height = `${textarea.scrollHeight}px`;
    }
  });
  const [zoom, setZoomState] = useState(1);
  const zoomValueRef = useRef(1);
  const zoomContainerRef = useRef(null);
  const zoomTimeoutRef = useRef(null);
  const setZoom = (newZoomOrUpdater) => {
    let newZoom = typeof newZoomOrUpdater === 'function' ? newZoomOrUpdater(zoomValueRef.current) : newZoomOrUpdater;
    newZoom = Math.max(0.25, Math.min(8, newZoom));
    if (newZoom === zoomValueRef.current) return;
    zoomValueRef.current = newZoom;
    if (zoomContainerRef.current) {
      zoomContainerRef.current.style.width = `${100 * newZoom}%`;
    }
    if (zoomTimeoutRef.current) clearTimeout(zoomTimeoutRef.current);
    setZoomState(newZoom);
    setZoomLoading(true);
    if (!pdfDoc) {
      // Plain image: browser just rescales via CSS — no async re-render needed.
      zoomTimeoutRef.current = setTimeout(() => {
        setZoomLoading(false);
      }, 200);
    } else {
      // PDF: renderPdfPage() itself clears zoomLoading once the new page is
      // actually drawn. This is only a safety-net so the spinner never gets
      // stuck forever if something goes wrong.
      zoomTimeoutRef.current = setTimeout(() => {
        setZoomLoading(false);
      }, 8000);
    }
  };
  useEffect(() => {
    return () => {
      if (zoomTimeoutRef.current) {
        clearTimeout(zoomTimeoutRef.current);
      }
      if (pageChangeTimeoutRef.current) {
        clearTimeout(pageChangeTimeoutRef.current);
      }
    };
  }, []);
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const handleTouchStart = (e) => {
      if (e.touches && e.touches.length === 2) {
        e.preventDefault();
        handlePinchStart(e);
      }
    };
    const handleTouchMove = (e) => {
      if (e.touches && e.touches.length === 2) {
        e.preventDefault();
        handlePinchMove(e);
      }
    };
    const handleTouchEnd = (e) => {
      handlePinchEnd(e);
    };
    container.addEventListener("touchstart", handleTouchStart, { passive: false });
    container.addEventListener("touchmove", handleTouchMove, { passive: false });
    container.addEventListener("touchend", handleTouchEnd, { passive: false });
    return () => {
      container.removeEventListener("touchstart", handleTouchStart);
      container.removeEventListener("touchmove", handleTouchMove);
      container.removeEventListener("touchend", handleTouchEnd);
    };
  }, [zoom]);
  const eraserCursorRef = useRef(null);
  const [isHoveringCanvas, setIsHoveringCanvas] = useState(false);
  const containerRef = useRef(null);
  const canvasRef = useRef(null);
  const previewCanvasRef = useRef(null);
  const canvasSetupRef = useRef({ index: 0, width: 0, height: 0, sourceKey: "" });
  const contextRef = useRef(null);
  const imageRef = useRef(null);
  const fullscreenContainerRef = useRef(null);
  const scrollPosRef = useRef(null);
  const viewStatesRef = useRef({});
  const isPanningRef = useRef(false);
  const lastPanPosRef = useRef({ x: 0, y: 0 });
  const [isFullscreen, setIsFullscreen] = useState(false);
  // PDF.js integration for vector quality rendering on zoom
  const pdfCanvasRef = useRef(null);
  const renderTaskRef = useRef(null);
  const loadedPdfUrlRef = useRef("");
  useEffect(() => {
    pdfCacheRef.current = {};
    loadedImagesRef.current.clear();
    versionLinksCache.current = {};
    renderedPdfPageRef.current = "";
    hasEverShownContentRef.current = false;
  }, [id]);
  useEffect(() => {
    if (!artWork || !artWork.versions) return;
    const preloadVersions = async () => {
      const uniqueVersions = Array.from(new Set(artWork.versions.map(v => v.versionNumber)));
      // PASS 1 (Parallel): Build all version link caches + preload FIRST image of each version simultaneously
      // This runs ALL versions at the same time so every version's first image starts downloading immediately
      await Promise.all(uniqueVersions.map(async (vNum) => {
        try {
          const cacheKey = `${vNum}-default`;
          let links = versionLinksCache.current[cacheKey];
          if (!links) {
            links = await buildVersionLinksAsync(vNum);
            if (links && links.length > 0) {
              versionLinksCache.current[cacheKey] = links;
            }
          }
          if (!links || links.length === 0) return;
          // Preload ONLY the first image with priority (what user sees when they click this version)
          const firstLink = links[0];
          if (firstLink?.url && !loadedImagesRef.current.has(firstLink.url)) {
            await new Promise((resolve) => {
              const img = new window.Image();
              img.onload = () => { loadedImagesRef.current.add(firstLink.url); resolve(); };
              img.onerror = () => resolve(); // Don't block on error
              img.src = firstLink.url;
            });
          }
        } catch (e) {
          // Silently ignore preload failures
        }
      }));
      // PASS 2 (Background, non-blocking): Preload remaining images + PDFs for all versions
      uniqueVersions.forEach((vNum) => {
        try {
          const cacheKey = `${vNum}-default`;
          const links = versionLinksCache.current[cacheKey] || [];
          const verObj = getSpecificVersionObj(vNum);
          // Preload remaining images (index 1+) in background
          links.slice(1).forEach(link => {
            if (link.url && !loadedImagesRef.current.has(link.url)) {
              const img = new window.Image();
              img.onload = () => loadedImagesRef.current.add(link.url);
              img.src = link.url;
            }
          });
          // Preload PDFs in background
          if (verObj) {
            const dLinks = verObj.googleDriveLinks?.length > 0
              ? verObj.googleDriveLinks
              : (vNum === artWork.currentVersion ? (artWork.googleDriveLinks || (artWork.googleDriveLink ? [artWork.googleDriveLink] : [])) : []);
            const fileLink = dLinks.find(link => link && !link.includes('/folders/'));
            const fileId = getFileIdFromLink(fileLink);
            if (fileId) {
              const pdfUrl = `${getDynamicApiBaseUrl()}/api/public/art-work/raw/${fileId}`;
              if (pdfCacheRef.current[pdfUrl] === undefined) {
                const loadPromise = fetch(pdfUrl)
                  .then(async (res) => {
                    if (!res.ok) throw new Error('Failed to fetch raw file');
                    const arrayBuffer = await res.arrayBuffer();
                    const cType = (res.headers.get('content-type') || '').toLowerCase();
                    const firstFour = new Uint8Array(arrayBuffer, 0, 4);
                    const isPdfHeader = firstFour[0] === 0x25 && firstFour[1] === 0x50 && firstFour[2] === 0x44 && firstFour[3] === 0x46; // %PDF
                    if (cType.includes('application/pdf') || cType.includes('octet-stream') || isPdfHeader) {
                      return arrayBuffer;
                    }
                    throw new Error('Not a PDF');
                  })
                  .then(async (arrayBuffer) => (await loadPdfjs()).getDocument({
                    data: arrayBuffer,
                    cMapUrl: PDF_CMAPS,
                    cMapPacked: true,
                    standardFontDataUrl: PDF_FONTS,
                    enableXfa: true
                  }).promise)
                  .then(pdf => { pdfCacheRef.current[pdfUrl] = pdf; return pdf; })
                  .catch(() => { pdfCacheRef.current[pdfUrl] = 'non-pdf'; return 'non-pdf'; });
                pdfCacheRef.current[pdfUrl] = loadPromise;
              }
            }
          }
        } catch (e) {
          // Silently ignore
        }
      });
    };
    // Start preloading after 300ms (give current version time to load first)
    const timer = setTimeout(() => {
      preloadVersions();
    }, 300);
    return () => clearTimeout(timer);
  }, [artWork]);
  useEffect(() => {
    if (shouldUseClientAnnotationImage) {
      setPdfDoc(null);
      loadedPdfUrlRef.current = "";
      return;
    }
    if (!currentPdfUrl) {
      setPdfDoc(null);
      loadedPdfUrlRef.current = "";
      return;
    }
    if (loadedPdfUrlRef.current === currentPdfUrl) {
      return;
    }
    let active = true;
    // Check Cache first
    if (pdfCacheRef.current[currentPdfUrl] !== undefined) {
      const cachedVal = pdfCacheRef.current[currentPdfUrl];
      if (cachedVal === 'non-pdf') {
        setPdfDoc(null);
        setPdfLoading(false);
      } else if (cachedVal instanceof Promise) {
        setPdfLoading(true);
        cachedVal.then((pdf) => {
          if (active && loadedPdfUrlRef.current === currentPdfUrl) {
            setPdfDoc(pdf === 'non-pdf' ? null : pdf);
            setPdfLoading(false);
          }
        }).catch(() => {
          if (active && loadedPdfUrlRef.current === currentPdfUrl) {
            setPdfDoc(null);
            setPdfLoading(false);
          }
        });
      } else {
        setPdfDoc(cachedVal);
        setPdfLoading(false);
      }
      loadedPdfUrlRef.current = currentPdfUrl;
      return;
    }
    setPdfLoading(true);
    loadedPdfUrlRef.current = currentPdfUrl;
    const loadPromise = (async () => {
      try {
        const response = await fetch(currentPdfUrl);
        if (!response.ok) {
          throw new Error(`Failed to fetch file: ${response.statusText}`);
        }
        const contentType = (response.headers.get('content-type') || '').toLowerCase();
        const arrayBuffer = await response.arrayBuffer();
        const firstFour = new Uint8Array(arrayBuffer, 0, 4);
        const isPdfHeader = firstFour[0] === 0x25 && firstFour[1] === 0x50 && firstFour[2] === 0x44 && firstFour[3] === 0x46; // %PDF
        if (contentType.includes('application/pdf') || contentType.includes('octet-stream') || isPdfHeader) {
          const loadingTask = (await loadPdfjs()).getDocument({
            data: arrayBuffer,
            cMapUrl: PDF_CMAPS,
            cMapPacked: true,
            standardFontDataUrl: PDF_FONTS,
            enableXfa: true
          });
          const pdf = await loadingTask.promise;
          return pdf;
        } else {
          return 'non-pdf';
        }
      } catch (err) {
        console.error("Failed to load PDF:", err);
        return 'non-pdf';
      }
    })();
    pdfCacheRef.current[currentPdfUrl] = loadPromise;
    loadPromise.then((pdf) => {
      pdfCacheRef.current[currentPdfUrl] = pdf;
      if (active && loadedPdfUrlRef.current === currentPdfUrl) {
        setPdfDoc(pdf === 'non-pdf' ? null : pdf);
        setPdfLoading(false);
      }
    });
    return () => {
      active = false;
    };
  }, [currentPdfUrl, shouldUseClientAnnotationImage]);
  const renderPdfPage = async () => {
    const canvas = pdfCanvasRef.current;
    if (!canvas || !pdfDoc) return;
    try {
      if (renderTaskRef.current) {
        renderTaskRef.current.cancel();
      }
      const pageNum = currentIndex + 1;
      if (pageNum < 1 || pageNum > pdfDoc.numPages) return;
      const page = await pdfDoc.getPage(pageNum);
      const pageWidth = page.getViewport({ scale: 1.0 }).width;
      const baseScale = Math.max(2.0, 1500 / pageWidth);
      const containerWidth = containerRef.current ? containerRef.current.clientWidth : 1000;
      const displayWidth = containerWidth * zoom;
      const calculatedScale = displayWidth / pageWidth;
      const maxCanvasDimension = 4096;
      const maxScale = Math.min(30.0, maxCanvasDimension / pageWidth);
      const targetScale = Math.max(baseScale, Math.min(maxScale, calculatedScale));
      const viewport = page.getViewport({ scale: targetScale });

      // ── Render into an OFFSCREEN canvas first ──────────────────────────────
      // This is the key fix: the VISIBLE canvas is never resized/cleared until
      // the new page is 100% ready, so there is no blank/white flash.
      const offscreen = document.createElement('canvas');
      offscreen.width = viewport.width;
      offscreen.height = viewport.height;
      const offCtx = offscreen.getContext('2d');
      offCtx.fillStyle = '#ffffff';
      offCtx.fillRect(0, 0, offscreen.width, offscreen.height);

      const renderTask = page.render({
        canvasContext: offCtx,
        viewport: viewport,
        intent: 'print',
        renderInteractiveForms: true
      });
      renderTaskRef.current = renderTask;
      await renderTask.promise;
      renderTaskRef.current = null;

      // Now swap the FULLY rendered page onto the visible canvas in one paint
      canvas.width = viewport.width;
      canvas.height = viewport.height;
      const ctx = canvas.getContext('2d');
      ctx.drawImage(offscreen, 0, 0);

      const standardViewport = page.getViewport({ scale: baseScale });
      const standardWidth = standardViewport.width;
      const standardHeight = standardViewport.height;
      setImageSize((prev) =>
        prev.width === standardWidth && prev.height === standardHeight
          ? prev
          : { width: standardWidth, height: standardHeight }
      );

      // Mark THIS page as actually drawn — this is what fixes the white flash
      renderedPdfPageRef.current = `${currentPdfUrl}::${currentIndex}`;
      hasEverShownContentRef.current = true; // <-- was missing for PDFs
      setImageLoading(false);
      setImageLoadError(false);

      // Render fully complete now — safe to drop the zoom spinner and page-change overlay
      if (zoomTimeoutRef.current) {
        clearTimeout(zoomTimeoutRef.current);
        zoomTimeoutRef.current = null;
      }
      setZoomLoading(false);
      if (pageChangeTimeoutRef.current) {
        clearTimeout(pageChangeTimeoutRef.current);
        pageChangeTimeoutRef.current = null;
      }
      setPageChangeLoading(false);

      if (scrollPosRef.current && containerRef.current) {
        const container = containerRef.current;
        const scrollPos = scrollPosRef.current;
        requestAnimationFrame(() => {
          requestAnimationFrame(() => {
            if (scrollPos.type === 'absolute') {
              container.scrollTop = scrollPos.top;
              container.scrollLeft = scrollPos.left;
            } else if (scrollPos.type === 'percentage') {
              const scrollH = Math.max(1, container.scrollHeight - container.clientHeight);
              const scrollW = Math.max(1, container.scrollWidth - container.clientWidth);
              container.scrollTop = scrollPos.pctTop * scrollH;
              container.scrollLeft = scrollPos.pctLeft * scrollW;
            }
          });
        });
        scrollPosRef.current = null;
      }
    } catch (err) {
      if (err.name === 'HeadingTaskUndefined' || err.name === 'RenderingCancelledException' || err.name === 'AbortError') {
        return;
      }
      console.error("PDF page render error:", err);
      setImageLoadError(true);
      setZoomLoading(false);
      if (zoomTimeoutRef.current) {
        clearTimeout(zoomTimeoutRef.current);
        zoomTimeoutRef.current = null;
      }
      if (pageChangeTimeoutRef.current) {
        clearTimeout(pageChangeTimeoutRef.current);
        pageChangeTimeoutRef.current = null;
      }
      setPageChangeLoading(false);
    }
  };
  useEffect(() => {
    if (pdfDoc) {
      renderPdfPage();
    }
  }, [pdfDoc, currentIndex, zoom]);
  useEffect(() => {
    const handleFullscreenChange = () => {
      setIsFullscreen(!!document.fullscreenElement);
    };
    document.addEventListener("fullscreenchange", handleFullscreenChange);
    return () => document.removeEventListener("fullscreenchange", handleFullscreenChange);
  }, []);
  const toggleFullScreen = () => {
    if (!document.fullscreenElement) {
      if (fullscreenContainerRef.current) {
        fullscreenContainerRef.current.requestFullscreen().catch(err => {
          console.error(`Error attempting to enable full-screen mode: ${err.message}`);
        });
      }
    } else {
      document.exitFullscreen();
    }
  };
  const [imageSize, setImageSize] = useState({ width: 0, height: 0 });
  const startPosRef = useRef(null);
  const initialPinchDistanceRef = useRef(null);
  const initialZoomRef = useRef(null);
  const isPinchingRef = useRef(false);
  const toast = useToast();
  useEffect(() => {
    if (activeTextId) {
      const currentTexts = textObjectsByImage[currentIndex] || [];
      const activeText = currentTexts.find(obj => obj.id === activeTextId);
      if (activeText) {
        setBrushColor(activeText.color);
        setTextSize(activeText.size);
      }
    }
  }, [activeTextId, currentIndex, textObjectsByImage]);
  const getCanvasDisplayScale = () => {
    const canvas = canvasRef.current;
    if (!canvas?.width) return 1;
    return canvas.getBoundingClientRect().width / canvas.width;
  };
  const getDisplayFontSize = (size) => Math.max(size * getCanvasDisplayScale(), 8);
  const getTextWidth = (text, size, maxW) => {
    if (!text) return 80; // min width for placeholder
    const canvas = document.createElement("canvas");
    const context = canvas.getContext("2d");
    if (!context) return 80;
    const displayFontSize = getDisplayFontSize(size);
    context.font = `bold ${displayFontSize}px Arial`;
    const lines = text.split("\n");
    let maxLineWidth = 0;
    for (const line of lines) {
      const width = context.measureText(line).width;
      if (width > maxLineWidth) {
        maxLineWidth = width;
      }
    }
    return Math.min(maxLineWidth + 32, maxW);
  };
  const hexToRgba = (hex, alpha = 1) => {
    const h = hex.replace("#", "");
    const r = parseInt(h.substring(0, 2), 16);
    const g = parseInt(h.substring(2, 4), 16);
    const b = parseInt(h.substring(4, 6), 16);
    return `rgba(${r}, ${g}, ${b}, ${alpha})`;
  };
  const applyPenStyle = (ctx) => {
    ctx.globalCompositeOperation = "source-over";
    ctx.globalAlpha = 1;
    ctx.strokeStyle = brushColor;
    ctx.lineWidth = strokeWidth;
    ctx.lineCap = "round";
  };
  const getHighlightBaseColor = () => {
    if (HIGHLIGHTER_COLORS.includes(brushColor)) return brushColor;
    return HIGHLIGHTER_COLORS[0];
  };
  const getToolColorScheme = () => {
    const map = {
      "#000000": "gray", "#ffffff": "gray", "#e5e7eb": "gray", "#9ca3af": "gray", "#4b5563": "gray", "#1f2937": "gray",
      "#db2777": "pink", "#dc2626": "red", "#ea580c": "orange", "#d97706": "orange", "#facc15": "yellow", "#84cc16": "green",
      "#a3e635": "green", "#22c55e": "green", "#16a34a": "green", "#06b6d4": "cyan", "#3b82f6": "blue", "#6366f1": "purple",
      "#8b5cf6": "purple", "#a855f7": "purple", "#fef3c7": "yellow", "#fde68a": "yellow", "#78350f": "orange",
      "#fbcfe8": "pink", "#fef08a": "yellow", "#d9f99d": "green", "#86efac": "green", "#bae6fd": "cyan", "#c7d2fe": "purple",
      "#7dd3fc": "cyan", "#ec4899": "pink", "#f97316": "orange"
    };
    const activeColor = tool === "highlighter" ? getHighlightBaseColor() : brushColor;
    return map[activeColor?.toLowerCase()] || "blue";
  };
  /** Freehand highlighter like Notes / Paint: thick stroke, alpha blends with artwork under the canvas */
  const getHighlighterLineWidth = () => Math.max(strokeWidth * 5, 20);
  const applyHighlighterStyle = (ctx) => {
    ctx.globalCompositeOperation = "source-over";
    ctx.globalAlpha = 1;
    ctx.strokeStyle = hexToRgba(getHighlightBaseColor(), 0.15);
    ctx.lineWidth = getHighlighterLineWidth();
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
  };
  const resetCanvasContext = (ctx) => {
    ctx.globalCompositeOperation = "source-over";
    ctx.globalAlpha = 1;
  };
  const photoUrl = import.meta.env.VITE_PHOTO_URL;
  // Colors for premium look
  const bgColor = "#F7FAFC";
  const cardBg = "white";
  const accentColor = "#1e3a8a";
  const getDisplayValue = (value, keys = ["name"]) => {
    if (!value) return "-";
    if (typeof value === "string") return value;
    for (const key of keys) {
      if (value?.[key]) return value[key];
    }
    return "-";
  };
  // The server's address without /admin, already on the host the app was opened on (config/constants)
  function getDynamicApiBaseUrl() {
    return PUBLIC_API_BASE_URL;
  }
  function getDynamicPhotoUrl() {
    return `${getDynamicApiBaseUrl().replace('/admin', '')}/uploads`;
  }
  function resolveAnnotationUrl(path) {
    if (!path) return "";
    return /^(https?:|data:|blob:)/i.test(path) ? path : `${getDynamicApiBaseUrl()}${path}`;
  }
  function getGoogleDriveDirectLink(url) {
    if (!url) return null;
    const patterns = [
      /\/file\/d\/([a-zA-Z0-9_-]+)/i,
      /id=([a-zA-Z0-9_-]+)/i,
      /\/open\?id=([a-zA-Z0-9_-]+)/i,
      /\/d\/([a-zA-Z0-9_-]+)/i
    ];
    for (let pattern of patterns) {
      const match = url.match(pattern);
      if (match && match[1]) {
        const fileId = match[1];
        const rawUrl = `${getDynamicApiBaseUrl()}/api/public/art-work/raw/${fileId}`;
        console.log("Using Raw Proxy URL for image/file:", rawUrl);
        return rawUrl;
      }
    }
    return url;
  }
  useEffect(() => {
    const fetchArtWork = async () => {
      try {
        const isInternalPreview = location.pathname.includes('/admin/production/art-work/preview');
        // The form's View: the signed-in preview of that entry (no link token needed); the client's link: the public page
        const url = isInternalPreview
          ? `${API_BASE_URL}/art-work/${id}/preview${location.search}`
          : `${getDynamicApiBaseUrl()}/api/public/art-work/approval/${id}${location.search}`;
        const headers = isInternalPreview ? {
          Authorization: `Bearer ${localStorage.getItem('admin_accessToken')}`
        } : {};
        const response = await fetch(url, { headers, credentials: 'include' });
        const res = await response.json();
        if (res.status) {
          const data = res.data;
          setArtWork(data);
          setSelectedViewingVersion(null); // Reset version to trigger re-building of links
          // LOCKDOWN / SUMMARY LOGIC
          let selectedVersionEntry = null;
          if (data.previewEntryNo) {
            selectedVersionEntry = data.versions.find(v => v.entryNo === data.previewEntryNo) || null;
          }
          if (!selectedVersionEntry && urlToken) {
            selectedVersionEntry = data.versions.find(v => v.approvalToken === urlToken);
          }
          if (!selectedVersionEntry) {
            selectedVersionEntry = data.versions.slice().reverse().find(v => v.versionNumber === (urlVersion || data.currentVersion));
          }
          if (selectedVersionEntry) {
            setSelectedViewingEntryId(selectedVersionEntry._id);
            if (selectedVersionEntry.clientDecision && selectedVersionEntry.clientDecision.toLowerCase() !== 'pending') {
              setDecision(selectedVersionEntry.clientDecision);
              setNotes(selectedVersionEntry.clientNotes || "");
            } else {
              setDecision(null);
              setNotes("");
            }
          }
        } else {
          setAccessError(res.message || "This approval link is expired.");
        }
      } catch (err) {
        console.error("Fetch error:", err);
        setAccessError("This approval link is expired.");
      } finally {
        setLoading(false);
      }
    };
    fetchArtWork();
  }, [id, location.search, toast]);
  const restoreCanvasFromDataUrl = (context, dataUrl, width, height) => {
    if (!dataUrl) return;
    const img = new window.Image();
    img.onload = () => {
      context.clearRect(0, 0, width, height);
      context.drawImage(img, 0, 0, width, height);
    };
    img.src = dataUrl;
  };
  const redrawMainCanvas = (pathsToDraw) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    const paths = pathsToDraw || pathsByImage[currentIndex] || [];
    paths.forEach(path => {
      if (path.type === "highlighter") {
        ctx.fillStyle = hexToRgba(path.color, 0.4);
        const x = Math.min(path.start.x, path.end.x);
        const y = Math.min(path.start.y, path.end.y);
        const w = Math.abs(path.end.x - path.start.x);
        const h = Math.abs(path.end.y - path.start.y);
        ctx.fillRect(x, y, w, h);
      } else if (path.type === "rectangle") {
        ctx.strokeStyle = path.color;
        ctx.lineWidth = path.size;
        ctx.lineCap = "round";
        ctx.lineJoin = "miter";
        const x = Math.min(path.start.x, path.end.x);
        const y = Math.min(path.start.y, path.end.y);
        const w = Math.abs(path.end.x - path.start.x);
        const h = Math.abs(path.end.y - path.start.y);
        ctx.strokeRect(x, y, w, h);
      } else if (path.type === "circle") {
        ctx.strokeStyle = path.color;
        ctx.lineWidth = path.size;
        ctx.lineCap = "round";
        const centerX = (path.start.x + path.end.x) / 2;
        const centerY = (path.start.y + path.end.y) / 2;
        const radiusX = Math.abs(path.end.x - path.start.x) / 2;
        const radiusY = Math.abs(path.end.y - path.start.y) / 2;
        ctx.beginPath();
        ctx.ellipse(centerX, centerY, radiusX, radiusY, 0, 0, 2 * Math.PI);
        ctx.stroke();
      } else if (path.type === "pen") {
        if (!path.points || path.points.length === 0) return;
        ctx.strokeStyle = path.color;
        ctx.lineWidth = path.size;
        ctx.lineCap = "round";
        ctx.lineJoin = "round";
        ctx.beginPath();
        ctx.moveTo(path.points[0].x, path.points[0].y);
        for (let i = 1; i < path.points.length; i++) {
          ctx.lineTo(path.points[i].x, path.points[i].y);
        }
        ctx.stroke();
      }
    });
  };
  const setupCanvas = () => {
    const canvas = canvasRef.current;
    if (!canvas || !imageSize.width) return;
    let width = imageSize.width;
    let height = imageSize.height;
    // CAP the internal resolution to 2500 max dimension for performance
    const maxDimension = 2500;
    if (width > maxDimension || height > maxDimension) {
      if (width > height) {
        height = (height / width) * maxDimension;
        width = maxDimension;
      } else {
        width = (width / height) * maxDimension;
        height = maxDimension;
      }
    }
    width = Math.round(width);
    height = Math.round(height);
    const savedAnnotation = annotations[currentIndex] || null;
    const sourceKey = `${selectedViewingVersion || ""}:${currentArtworkSource || ""}:${savedAnnotation || ""}`;
    const last = canvasSetupRef.current;
    const sameImageAndSize =
      last.index === currentIndex &&
      last.width === width &&
      last.height === height &&
      last.sourceKey === sourceKey;
    if (sameImageAndSize) {
      return;
    }
    const isIndexChange = last.index !== currentIndex;
    const isSourceChange = last.sourceKey !== sourceKey;
    const snapshot =
      !isIndexChange && !isSourceChange && canvas.width > 0 && canvas.height > 0
        ? canvas.toDataURL()
        : null;
    if (previewCanvasRef.current) {
      previewCanvasRef.current.width = width;
      previewCanvasRef.current.height = height;
    }
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext("2d");
    if (isStaticView && savedAnnotation) {
      restoreCanvasFromDataUrl(context, savedAnnotation, width, height);
    } else {
      redrawMainCanvas();
    }
    canvasSetupRef.current = { index: currentIndex, width, height, sourceKey };
  };
  const onImageLoad = (e) => {
    const img = e.target;
    const { naturalWidth, naturalHeight } = img;
    loadedImagesRef.current.add(currentArtworkSource);
    hasEverShownContentRef.current = true;
    setImageSize((prev) =>
      prev.width === naturalWidth && prev.height === naturalHeight
        ? prev
        : { width: naturalWidth, height: naturalHeight }
    );
    const finishLoading = () => {
      requestAnimationFrame(() => {
        requestAnimationFrame(() => {
          setImageLoading(false);
          setImageLoadError(false);
          if (scrollPosRef.current && containerRef.current) {
            if (scrollPosRef.current.type === 'absolute') {
              containerRef.current.scrollTop = scrollPosRef.current.top;
              containerRef.current.scrollLeft = scrollPosRef.current.left;
            } else if (scrollPosRef.current.type === 'percentage') {
              const scrollH = Math.max(1, containerRef.current.scrollHeight - containerRef.current.clientHeight);
              const scrollW = Math.max(1, containerRef.current.scrollWidth - containerRef.current.clientWidth);
              containerRef.current.scrollTop = scrollPosRef.current.pctTop * scrollH;
              containerRef.current.scrollLeft = scrollPosRef.current.pctLeft * scrollW;
            }
            scrollPosRef.current = null;
          }
        });
      });
    };
    if (typeof img.decode === "function") {
      img.decode().then(finishLoading).catch(finishLoading);
    } else {
      finishLoading();
    }
  };
  const onImageError = (e) => {
    const target = e.target;
    const currentLink = allLinks[currentIndex];
    // Suppress <img> error ONLY while PDF.js is actively confirming/rendering
    // this exact source as a PDF. Once confirmed non-PDF (or check never
    // started), a genuinely broken image must still surface as an error.
    const isPdfCheckInProgress = Boolean(currentPdfUrl) && (pdfLoading || pdfDoc);
    if (isPdfCheckInProgress) {
      return;
    }

    const fallbackUrl = currentLink?.fallbackUrl;
    if (fallbackUrl && target.src !== fallbackUrl && !target.dataset?.triedFallback) {
      target.dataset.triedFallback = "true";
      target.src = fallbackUrl;
      return;
    }
    setImageLoading(false);
    setImageLoadError(true);
  };
  useEffect(() => {
    if (isStaticView) {
      canvasSetupRef.current = { index: -1, width: 0, height: 0, sourceKey: "" };
    }
  }, [isStaticView]);
  useEffect(() => {
    canvasSetupRef.current = { index: -1, width: 0, height: 0, sourceKey: "" };
    setHistory([]);
    setPathsByImage([]);
    setActiveTextId(null);
    setTextInput({ x: 0, y: 0, value: "" });
    setDraggingId(null);
    setResizingId(null);
    setTextObjectsByImage([]);
    const canvas = canvasRef.current;
    if (canvas) {
      const context = canvas.getContext("2d");
      context?.clearRect(0, 0, canvas.width, canvas.height);
    }
    const previewCanvas = previewCanvasRef.current;
    if (previewCanvas) {
      const previewContext = previewCanvas.getContext("2d");
      previewContext?.clearRect(0, 0, previewCanvas.width, previewCanvas.height);
    }
  }, [selectedViewingVersion]);
  useEffect(() => {
    if (imageSize.width > 0 && !isStaticView) {
      setupCanvas();
    }
  }, [imageSize.width, imageSize.height, currentIndex, isStaticView, currentArtworkSource, selectedViewingVersion]);
  useEffect(() => {
  }, [allLinks, currentIndex]);
  useEffect(() => {
    setHistory([]);
  }, [currentIndex]);
  const saveHistoryState = () => {
    setHistory(prev => {
      const paths = pathsByImage[currentIndex] || [];
      const texts = textObjectsByImage[currentIndex] || [];
      return [...prev, JSON.stringify({ paths, texts })];
    });
  };
  const handleUndo = () => {
    if (history.length > 0) {
      const previousStateStr = history[history.length - 1];
      setHistory(prev => prev.slice(0, -1));
      let previousPaths = [];
      let previousTexts = [];
      try {
        const parsed = JSON.parse(previousStateStr);
        if (Array.isArray(parsed)) {
          // backwards compatibility for old history states (paths only)
          previousPaths = parsed;
        } else {
          previousPaths = parsed.paths || [];
          previousTexts = parsed.texts || [];
        }
      } catch (e) { }
      // Always dismiss any active text editor and drag state when undoing.
      // Without this, the textarea stays mounted even though the text object
      // was removed from textObjectsByImage — causing an apparent "no-op" on
      // the first undo click when a text box is currently selected.
      setActiveTextId(null);
      setDraggingId(null);
      setResizingId(null);
      setPathsByImage(prev => {
        const newArr = [...prev];
        newArr[currentIndex] = previousPaths;
        return newArr;
      });
      setTextObjectsByImage(prev => {
        const newArr = [...prev];
        newArr[currentIndex] = previousTexts;
        return newArr;
      });
      setTimeout(() => {
        redrawMainCanvas(previousPaths);
        saveCurrentAnnotation();
      }, 0);
    }
  };
  useEffect(() => {
    const handleKeyDown = (e) => {
      if ((e.ctrlKey || e.metaKey) && (e.key === 'z' || e.key === 'Z')) {
        e.preventDefault();
        handleUndo();
      }
      // Standard Canvas Zoom handling
      if (e.ctrlKey || e.metaKey) {
        if (e.key === '=' || e.key === '+') {
          e.preventDefault();
          setZoom(prev => Math.min(8, prev + 0.25));
        } else if (e.key === '-') {
          e.preventDefault();
          setZoom(prev => Math.max(1, prev - 0.25));
        } else if (e.key === '0') {
          e.preventDefault();
          setZoom(1);
        }
      }
    };
    const handleWheel = (e) => {
      if (e.ctrlKey || e.metaKey) {
        e.preventDefault();
        // Use e.deltaY proportionally for smooth trackpad pinch-to-zoom
        setZoom(prev => prev - (e.deltaY * 0.005));
      }
    };
    window.addEventListener('keydown', handleKeyDown, { passive: false });
    window.addEventListener('wheel', handleWheel, { passive: false });
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('wheel', handleWheel);
    };
  }, [history, annotations, currentIndex]);
  const saveCurrentAnnotation = () => {
    if (canvasRef.current) {
      const dataURL = canvasRef.current.toDataURL();
      const newAnnotations = [...annotations];
      newAnnotations[currentIndex] = dataURL;
      setAnnotations(newAnnotations);
      return newAnnotations;
    }
    return annotations;
  };
  const handleNext = () => {
    saveCurrentAnnotation();
    if (currentIndex < allLinks.length - 1) {
      canvasSetupRef.current = { index: -1, width: 0, height: 0, sourceKey: "" };
      if (pdfDoc) {
        setPageChangeLoading(true);
        if (pageChangeTimeoutRef.current) clearTimeout(pageChangeTimeoutRef.current);
        pageChangeTimeoutRef.current = setTimeout(() => setPageChangeLoading(false), 10000); // safety net
      }
      setCurrentIndex(currentIndex + 1);
      setZoom(1);
    }
  };
  const handlePrev = () => {
    saveCurrentAnnotation();
    if (currentIndex > 0) {
      canvasSetupRef.current = { index: -1, width: 0, height: 0, sourceKey: "" };
      if (pdfDoc) {
        setPageChangeLoading(true);
        if (pageChangeTimeoutRef.current) clearTimeout(pageChangeTimeoutRef.current);
        pageChangeTimeoutRef.current = setTimeout(() => setPageChangeLoading(false), 10000);
      }
      setCurrentIndex(currentIndex - 1);
      setZoom(1);
    }
  };
  const handlePinchStart = (e) => {
    const nativeEvent = e.nativeEvent || e;
    if (nativeEvent.touches && nativeEvent.touches.length === 2) {
      const touch1 = nativeEvent.touches[0];
      const touch2 = nativeEvent.touches[1];
      const dist = Math.hypot(touch1.clientX - touch2.clientX, touch1.clientY - touch2.clientY);
      initialPinchDistanceRef.current = dist;
      initialZoomRef.current = zoom;
      startPosRef.current = {
        x: (touch1.clientX + touch2.clientX) / 2,
        y: (touch1.clientY + touch2.clientY) / 2
      };
      isPinchingRef.current = true;
      setIsDrawing(false);
      return true;
    }
    return false;
  };
  const handlePinchMove = (e) => {
    const nativeEvent = e.nativeEvent || e;
    if (nativeEvent.touches && nativeEvent.touches.length === 2) {
      const touch1 = nativeEvent.touches[0];
      const touch2 = nativeEvent.touches[1];
      if (initialPinchDistanceRef.current && initialZoomRef.current) {
        const dist = Math.hypot(touch1.clientX - touch2.clientX, touch1.clientY - touch2.clientY);
        const scale = dist / initialPinchDistanceRef.current;
        const newZoom = Math.min(8, Math.max(0.25, initialZoomRef.current * scale));
        setZoom(newZoom);
      }
      if (startPosRef.current && containerRef.current) {
        const currentMidX = (touch1.clientX + touch2.clientX) / 2;
        const currentMidY = (touch1.clientY + touch2.clientY) / 2;
        const dx = currentMidX - startPosRef.current.x;
        const dy = currentMidY - startPosRef.current.y;
        containerRef.current.scrollLeft -= dx;
        containerRef.current.scrollTop -= dy;
        startPosRef.current = { x: currentMidX, y: currentMidY };
      }
      return true;
    }
    return false;
  };
  const handlePinchEnd = (e) => {
    const nativeEvent = e.nativeEvent || e;
    if (!nativeEvent.touches || nativeEvent.touches.length < 2) {
      if (isPinchingRef.current) {
        setTimeout(() => { isPinchingRef.current = false; }, 100);
      }
    }
  };
  const getCoordinates = (nativeEvent) => {
    const canvas = canvasRef.current;
    if (!canvas || !imageSize.width) return { x: 0, y: 0 };
    const rect = canvas.getBoundingClientRect();
    // Handle both mouse and touch events
    let clientX, clientY;
    if (nativeEvent.touches && nativeEvent.touches.length > 0) {
      clientX = nativeEvent.touches[0].clientX;
      clientY = nativeEvent.touches[0].clientY;
    } else {
      clientX = nativeEvent.clientX;
      clientY = nativeEvent.clientY;
    }
    // Calculate coordinates relative to the image's internal resolution (Image Space)
    // This makes drawing zoom-independent (Option B)
    let x = ((clientX - rect.left) / (rect.width)) * canvas.width;
    let y = ((clientY - rect.top) / (rect.height)) * canvas.height;
    // Clamp coordinates to canvas boundaries independently
    x = Math.max(0, Math.min(canvas.width, x));
    y = Math.max(0, Math.min(canvas.height, y));
    return { x, y };
  };
  const handleStrokeWidthChange = (newSize) => {
    if (tool === 'text') {
      setTextSize(newSize);
      if (activeTextId) {
        setTextObjectsByImage(prev => {
          const newArr = [...prev];
          if (newArr[currentIndex]) {
            newArr[currentIndex] = newArr[currentIndex].map(obj =>
              obj.id === activeTextId ? { ...obj, size: newSize } : obj
            );
          }
          return newArr;
        });
      }
    } else if (tool === 'highlighter') {
      setHighlighterSize(newSize);
    } else if (['rectangle', 'circle'].includes(tool)) {
      setShapeSize(newSize);
    } else if (tool === 'eraser') {
      setEraserSize(newSize);
    } else {
      setPenSize(newSize);
    }
    const ctx = contextRef.current;
    if (ctx) {
      ctx.lineWidth = tool === "highlighter" ? Math.max(newSize * 5, 20) : tool === "eraser" ? Math.max(newSize * 5, 20) : newSize;
    }
  };
  const handleBrushColorChange = (newColor) => {
    setBrushColor(newColor);
    if (activeTextId) {
      setTextObjectsByImage(prev => {
        const newArr = [...prev];
        if (newArr[currentIndex]) {
          newArr[currentIndex] = newArr[currentIndex].map(obj =>
            obj.id === activeTextId ? { ...obj, color: newColor } : obj
          );
        }
        return newArr;
      });
    }
  };
  const pointLineDistance = (p, v, w) => {
    const l2 = Math.pow(v.x - w.x, 2) + Math.pow(v.y - w.y, 2);
    if (l2 === 0) return Math.sqrt(Math.pow(p.x - v.x, 2) + Math.pow(p.y - v.y, 2));
    let t = ((p.x - v.x) * (w.x - v.x) + (p.y - v.y) * (w.y - v.y)) / l2;
    t = Math.max(0, Math.min(1, t));
    return Math.sqrt(Math.pow(p.x - (v.x + t * (w.x - v.x)), 2) + Math.pow(p.y - (v.y + t * (w.y - v.y)), 2));
  };
  const eraseObjectAt = (x, y) => {
    const eraserRadius = Math.max(strokeWidth * 5, 20) / 2;
    const canvas = canvasRef.current;
    if (canvas) {
      const currentTexts = textObjectsByImage[currentIndex] || [];
      let textTargetIndex = -1;
      for (let i = currentTexts.length - 1; i >= 0; i--) {
        const obj = currentTexts[i];
        const textX = obj.pctX * canvas.width;
        const textY = obj.pctY * canvas.height;
        const textW = (obj.text.length || 1) * obj.size * 0.6;
        const textH = obj.size * 1.2;
        const minX = textX - textW / 2;
        const maxX = textX + textW / 2;
        const minY = textY - textH / 2;
        const maxY = textY + textH / 2;
        if (x >= minX - eraserRadius && x <= maxX + eraserRadius && y >= minY - eraserRadius && y <= maxY + eraserRadius) {
          textTargetIndex = i;
          break;
        }
      }
      if (textTargetIndex !== -1) {
        deleteText(currentTexts[textTargetIndex].id);
        return;
      }
    }
    const currentPaths = pathsByImage[currentIndex] || [];
    if (currentPaths.length === 0) return;
    let targetIndex = -1;
    for (let i = currentPaths.length - 1; i >= 0; i--) {
      const path = currentPaths[i];
      if (path.type === "pen") {
        for (let j = 0; j < path.points.length - 1; j++) {
          const d = pointLineDistance({ x, y }, path.points[j], path.points[j + 1]);
          if (d <= eraserRadius + path.size / 2) {
            targetIndex = i; break;
          }
        }
        if (targetIndex === -1 && path.points.length === 1) {
          const d = Math.sqrt(Math.pow(x - path.points[0].x, 2) + Math.pow(y - path.points[0].y, 2));
          if (d <= eraserRadius + path.size / 2) targetIndex = i;
        }
      } else if (path.type === "rectangle" || path.type === "highlighter") {
        const minX = Math.min(path.start.x, path.end.x);
        const maxX = Math.max(path.start.x, path.end.x);
        const minY = Math.min(path.start.y, path.end.y);
        const maxY = Math.max(path.start.y, path.end.y);
        if (x >= minX - eraserRadius && x <= maxX + eraserRadius && y >= minY - eraserRadius && y <= maxY + eraserRadius) {
          if (path.type === "highlighter") {
            targetIndex = i;
          } else {
            const nearEdge =
              (x >= minX - eraserRadius && x <= maxX + eraserRadius && (Math.abs(y - minY) <= eraserRadius + path.size / 2 || Math.abs(y - maxY) <= eraserRadius + path.size / 2)) ||
              (y >= minY - eraserRadius && y <= maxY + eraserRadius && (Math.abs(x - minX) <= eraserRadius + path.size / 2 || Math.abs(x - maxX) <= eraserRadius + path.size / 2));
            if (nearEdge) targetIndex = i;
          }
        }
      } else if (path.type === "circle") {
        const centerX = (path.start.x + path.end.x) / 2;
        const centerY = (path.start.y + path.end.y) / 2;
        const radiusX = Math.abs(path.end.x - path.start.x) / 2;
        const radiusY = Math.abs(path.end.y - path.start.y) / 2;
        const nx = (x - centerX) / (radiusX || 1);
        const ny = (y - centerY) / (radiusY || 1);
        const distSq = nx * nx + ny * ny;
        if (Math.abs(Math.sqrt(distSq) - 1) * Math.min(radiusX, radiusY) <= eraserRadius + path.size / 2) {
          targetIndex = i;
        }
      }
      if (targetIndex !== -1) break;
    }
    if (targetIndex !== -1) {
      const newPaths = [...currentPaths];
      newPaths.splice(targetIndex, 1);
      // Synchronous redraw for instant visual feedback
      redrawMainCanvas(newPaths);
      setPathsByImage(prev => {
        const newArr = [...prev];
        newArr[currentIndex] = newPaths;
        return newArr;
      });
      // Defer the heavy dataURL operation to prevent UI blocking
      setTimeout(() => {
        saveCurrentAnnotation();
      }, 50);
    }
  };
  const startDrawing = ({ nativeEvent }) => {
    const isTargetCanvas = nativeEvent.target === canvasRef.current || nativeEvent.target === previewCanvasRef.current;
    if (!isStaticView && !isTargetCanvas) return;
    if (!tool || isStaticView) {
      if (nativeEvent.type === 'mousedown') {
        const clientX = nativeEvent.clientX || (nativeEvent.touches && nativeEvent.touches[0].clientX);
        const clientY = nativeEvent.clientY || (nativeEvent.touches && nativeEvent.touches[0].clientY);
        if (clientX !== undefined && clientY !== undefined) {
          isPanningRef.current = true;
          lastPanPosRef.current = { x: clientX, y: clientY };
        }
      }
      return;
    }
    // ─── Text finalization MUST happen BEFORE saveHistoryState ───────────────
    // If the text tool is active and the user already has an open text box,
    // clicking anywhere on the canvas should finalize/close that text box.
    // We must NOT call saveHistoryState() here because the history entry for
    // this text was already saved when the text box was first opened. Saving
    // again would create a spurious extra undo step requiring 2 clicks to undo.
    if (tool === "text" && activeTextId) {
      finalizeText(activeTextId);
      return;
    }
    // Finalize any lingering text box when switching to a non-text tool action
    if (tool !== "text" && activeTextId) {
      finalizeText(activeTextId);
    }
    const { x, y } = getCoordinates(nativeEvent);
    // Save history ONCE here — for all new drawing/text actions
    saveHistoryState();
    if (tool === "pen") {
      activePathRef.current = {
        type: "pen",
        color: brushColor,
        size: strokeWidth,
        points: [{ x, y }]
      };
      setIsDrawing(true);
    } else if (tool === "rectangle" || tool === "circle" || tool === "highlighter") {
      startPosRef.current = { x, y };
      activePathRef.current = {
        type: tool,
        color: tool === "highlighter" ? getHighlightBaseColor() : brushColor,
        size: strokeWidth,
        start: { x, y },
        end: { x, y }
      };
      setIsDrawing(true);
    } else if (tool === "text") {
      // activeTextId is always null here (handled by early return above)
      const rect = canvasRef.current.getBoundingClientRect();
      let clientX, clientY;
      if (nativeEvent.touches && nativeEvent.touches.length > 0) {
        clientX = nativeEvent.touches[0].clientX;
        clientY = nativeEvent.touches[0].clientY;
      } else {
        clientX = nativeEvent.clientX;
        clientY = nativeEvent.clientY;
      }
      const rawPctX = (clientX - rect.left) / rect.width;
      const rawPctY = (clientY - rect.top) / rect.height;
      const defaultBoxW = 120;
      const defaultBoxH = 40;
      const halfWPct = rect.width > 0 ? (defaultBoxW / 2) / rect.width : 0.05;
      const halfHPct = rect.height > 0 ? (defaultBoxH / 2) / rect.height : 0.03;
      const minPctX = Math.min(0.5, halfWPct);
      const maxPctX = Math.max(0.5, 1 - halfWPct);
      const minPctY = Math.min(0.5, halfHPct);
      const maxPctY = Math.max(0.5, 1 - halfHPct);
      const pctX = Math.max(minPctX, Math.min(maxPctX, rawPctX));
      const pctY = Math.max(minPctY, Math.min(maxPctY, rawPctY));
      const newText = {
        id: Date.now().toString(),
        pctX,
        pctY,
        text: "",
        color: brushColor,
        size: strokeWidth,
        imageIndex: currentIndex,
        pctW: 0.35,
        align: "center",
        lineSpacing: 1.2
      };
      setTextObjectsByImage(prev => {
        const newArr = [...prev];
        if (!newArr[currentIndex]) newArr[currentIndex] = [];
        newArr[currentIndex] = [...newArr[currentIndex], newText];
        return newArr;
      });
      setActiveTextId(newText.id);
    } else if (tool === "eraser") {
      setIsDrawing(true);
      eraseObjectAt(x, y);
    }
  };
  const draw = ({ nativeEvent }) => {
    if (!isDrawing || tool === "text") return;
    const { x, y } = getCoordinates(nativeEvent);
    if (tool === "eraser") {
      eraseObjectAt(x, y);
      return;
    }
    if (activePathRef.current) {
      if (tool === "pen") {
        activePathRef.current.points.push({ x, y });
      } else {
        activePathRef.current.end = { x, y };
      }
      const previewCanvas = previewCanvasRef.current;
      if (!previewCanvas) return;
      const pCtx = previewCanvas.getContext("2d");
      pCtx.clearRect(0, 0, previewCanvas.width, previewCanvas.height);
      const path = activePathRef.current;
      if (path.type === "highlighter") {
        pCtx.fillStyle = hexToRgba(path.color, 0.4);
        const x = Math.min(path.start.x, path.end.x);
        const y = Math.min(path.start.y, path.end.y);
        const w = Math.abs(path.end.x - path.start.x);
        const h = Math.abs(path.end.y - path.start.y);
        pCtx.fillRect(x, y, w, h);
      } else if (path.type === "rectangle") {
        pCtx.strokeStyle = path.color;
        pCtx.lineWidth = path.size;
        pCtx.lineCap = "round";
        pCtx.lineJoin = "miter";
        const x = Math.min(path.start.x, path.end.x);
        const y = Math.min(path.start.y, path.end.y);
        const w = Math.abs(path.end.x - path.start.x);
        const h = Math.abs(path.end.y - path.start.y);
        pCtx.strokeRect(x, y, w, h);
      } else if (path.type === "circle") {
        pCtx.strokeStyle = path.color;
        pCtx.lineWidth = path.size;
        pCtx.lineCap = "round";
        const centerX = (path.start.x + path.end.x) / 2;
        const centerY = (path.start.y + path.end.y) / 2;
        const radiusX = Math.abs(path.end.x - path.start.x) / 2;
        const radiusY = Math.abs(path.end.y - path.start.y) / 2;
        pCtx.beginPath();
        pCtx.ellipse(centerX, centerY, radiusX, radiusY, 0, 0, 2 * Math.PI);
        pCtx.stroke();
      } else if (path.type === "pen") {
        pCtx.strokeStyle = path.color;
        pCtx.lineWidth = path.size;
        pCtx.lineCap = "round";
        pCtx.lineJoin = "round";
        pCtx.beginPath();
        pCtx.moveTo(path.points[0].x, path.points[0].y);
        for (let i = 1; i < path.points.length; i++) {
          pCtx.lineTo(path.points[i].x, path.points[i].y);
        }
        pCtx.stroke();
      }
    }
  };
  const stopDrawing = (params) => {
    if (!isDrawing) return;
    if (activePathRef.current && tool !== "eraser") {
      const currentPaths = pathsByImage[currentIndex] || [];
      const newPaths = [...currentPaths, activePathRef.current];
      // Synchronous redraw of main canvas
      redrawMainCanvas(newPaths);
      // Now safe to clear the preview canvas
      if (previewCanvasRef.current) {
        const pCtx = previewCanvasRef.current.getContext("2d");
        pCtx.clearRect(0, 0, previewCanvasRef.current.width, previewCanvasRef.current.height);
      }
      setPathsByImage(prev => {
        const newArr = [...prev];
        newArr[currentIndex] = newPaths;
        return newArr;
      });
      activePathRef.current = null;
      // Defer the heavy dataURL saving to prevent UI lag
      setTimeout(() => {
        saveCurrentAnnotation();
      }, 50);
    } else {
      if (previewCanvasRef.current) {
        const pCtx = previewCanvasRef.current.getContext("2d");
        pCtx.clearRect(0, 0, previewCanvasRef.current.width, previewCanvasRef.current.height);
      }
    }
    startPosRef.current = null;
    setIsDrawing(false);
  };
  const handleTextUpdate = (id, newText) => {
    setTextObjectsByImage(prev => {
      const newArr = [...prev];
      newArr[currentIndex] = newArr[currentIndex].map(obj => {
        if (obj.id !== id) return obj;
        let clampedPctX = obj.pctX;
        let clampedPctY = obj.pctY;
        if (canvasRef.current) {
          const rect = canvasRef.current.getBoundingClientRect();
          if (rect.width > 0 && rect.height > 0) {
            const domEl = document.getElementById(`text-box-${id}`);
            let boxW = 120;
            let boxH = 40;
            if (domEl) {
              const domRect = domEl.getBoundingClientRect();
              boxW = domRect.width;
              boxH = domRect.height;
            } else {
              const displayWidth = imageSize.width || rect.width || 800;
              const currentMaxW = (obj.pctW || 0.35) * displayWidth;
              const textW = getTextWidth(newText, obj.size, currentMaxW);
              boxW = textW + 16;
              const numLines = (newText || "").split("\n").length || 1;
              const fontSizePx = getDisplayFontSize(obj.size);
              boxH = numLines * fontSizePx * 1.2 + 16;
            }
            const halfWPct = (boxW / 2) / rect.width;
            const halfHPct = (boxH / 2) / rect.height;

            const minPctX = Math.min(0.5, halfWPct);
            const maxPctX = Math.max(0.5, 1 - halfWPct);
            const minPctY = Math.min(0.5, halfHPct);
            const maxPctY = Math.max(0.5, 1 - halfHPct);

            clampedPctX = Math.max(minPctX, Math.min(maxPctX, obj.pctX));
            clampedPctY = Math.max(minPctY, Math.min(maxPctY, obj.pctY));
          }
        }
        return { ...obj, text: newText, pctX: clampedPctX, pctY: clampedPctY };
      });
      return newArr;
    });
  };
  const handleDragStart = (e, obj) => {
    e.stopPropagation();
    setDraggingId(obj.id);
    // CHANGED: Use canvasRef.current.getBoundingClientRect() instead of e.currentTarget
    const rect = canvasRef.current.getBoundingClientRect();
    const clientX = e.clientX || (e.touches && e.touches[0].clientX);
    const clientY = e.clientY || (e.touches && e.touches[0].clientY);
    // CHANGED: Calculate true offset relative to the canvas using pctX/pctY to avoid jumping
    setDragOffset({
      x: clientX - (rect.left + obj.pctX * rect.width),
      y: clientY - (rect.top + obj.pctY * rect.height)
    });
  };
  const handleResizeStart = (e, obj) => {
    e.stopPropagation();
    e.preventDefault();
    // Save current text content from reference before scaling starts
    let currentTextVal = obj.text;
    if (activeInputRef.current) {
      currentTextVal = activeInputRef.current.innerText || activeInputRef.current.value || "";
    }
    setTextObjectsByImage(prev => {
      const newArr = [...prev];
      newArr[currentIndex] = newArr[currentIndex].map(o =>
        o.id === obj.id ? { ...o, text: currentTextVal } : o
      );
      return newArr;
    });
    setResizingId(obj.id);
    setResizeStartSize(obj.size);
    setResizeStartPctW(obj.pctW || 0.35);
    setResizeStartPos({ x: e.clientX || e.touches[0].clientX, y: e.clientY || e.touches[0].clientY });
  };
  const handleGlobalMouseMove = (e) => {
    const clientX = e.clientX || (e.touches && e.touches[0]?.clientX);
    const clientY = e.clientY || (e.touches && e.touches[0]?.clientY);
    if (clientX === undefined || clientY === undefined) return;

    if (isPanningRef.current && containerRef.current) {
      const deltaX = clientX - lastPanPosRef.current.x;
      const deltaY = clientY - lastPanPosRef.current.y;
      containerRef.current.scrollLeft -= deltaX;
      containerRef.current.scrollTop -= deltaY;
      lastPanPosRef.current = { x: clientX, y: clientY };
      return;
    }

    if (draggingId !== null) {
      if (!canvasRef.current) return;
      const rect = canvasRef.current.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) return;

      const draggingObj = (textObjectsByImage[currentIndex] || [])
        .find(o => o.id === draggingId);

      let halfWPct = 0.05;
      let halfHPct = 0.03;

      if (draggingObj) {
        const domEl = document.getElementById(`text-box-${draggingId}`);
        let boxW = 120;
        let boxH = 40;

        if (domEl) {
          const domRect = domEl.getBoundingClientRect();
          if (domRect.width > 0) boxW = domRect.width;
          if (domRect.height > 0) boxH = domRect.height;
        } else {
          const displayWidth = imageSize.width || rect.width || 800;
          const currentMaxW = (draggingObj.pctW || 0.35) * displayWidth;
          const textW = getTextWidth(draggingObj.text, draggingObj.size, currentMaxW);
          boxW = textW + 16;
          const numLines = (draggingObj.text || "").split("\n").length || 1;
          const fontSizePx = getDisplayFontSize(draggingObj.size);
          boxH = numLines * fontSizePx * 1.2 + 16;
        }

        halfWPct = (boxW / 2) / rect.width;
        halfHPct = (boxH / 2) / rect.height;
      }

      const minPctX = Math.min(0.5, halfWPct);
      const maxPctX = Math.max(0.5, 1 - halfWPct);
      const minPctY = Math.min(0.5, halfHPct);
      const maxPctY = Math.max(0.5, 1 - halfHPct);

      const rawPctX = (clientX - rect.left - dragOffset.x) / rect.width;
      const rawPctY = (clientY - rect.top - dragOffset.y) / rect.height;

      const pctX = Math.max(minPctX, Math.min(maxPctX, rawPctX));
      const pctY = Math.max(minPctY, Math.min(maxPctY, rawPctY));

      setTextObjectsByImage(prev => {
        const newArr = [...prev];
        if (!newArr[currentIndex]) return prev;
        newArr[currentIndex] = newArr[currentIndex].map(obj =>
          obj.id === draggingId ? { ...obj, pctX, pctY } : obj
        );
        return newArr;
      });

    } else if (resizingId !== null) {
      const deltaX = clientX - resizeStartPos.x;
      const scale = getCanvasDisplayScale();
      const newSize = Math.max(5, resizeStartSize + (deltaX / scale));
      setTextObjectsByImage(prev => {
        const newArr = [...prev];
        if (!newArr[currentIndex]) return prev;
        newArr[currentIndex] = newArr[currentIndex].map(obj =>
          obj.id === resizingId ? { ...obj, size: newSize } : obj
        );
        return newArr;
      });
    }
  };
  const handleGlobalMouseUp = () => {
    if (draggingId !== null && canvasRef.current) {
      const rect = canvasRef.current.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        setTextObjectsByImage(prev => {
          const newArr = [...prev];
          if (!newArr[currentIndex]) return prev;
          newArr[currentIndex] = newArr[currentIndex].map(obj => {
            if (obj.id !== draggingId) return obj;
            return {
              ...obj,
              pctX: Math.max(0, Math.min(1, obj.pctX)),
              pctY: Math.max(0, Math.min(1, obj.pctY)),
            };
          });
          return newArr;
        });
      }
    }
    setDraggingId(null);
    setResizingId(null);
    isPanningRef.current = false;
  };
  const finalizeText = (id) => {
    const currentTexts = textObjectsByImage[currentIndex] || [];
    const textObj = currentTexts.find(obj => obj.id === id);
    let currentTextVal = textObj?.text || "";
    if (activeInputRef.current) {
      currentTextVal = activeInputRef.current.innerText || activeInputRef.current.value || "";
    }
    if (currentTextVal.trim() === "") {
      deleteText(id);
    } else {
      setTextObjectsByImage(prev => {
        const newArr = [...prev];
        newArr[currentIndex] = newArr[currentIndex].map(obj =>
          obj.id === id ? { ...obj, text: currentTextVal } : obj
        );
        return newArr;
      });
      setActiveTextId(null);
      saveCurrentAnnotation();
    }
  };
  const selectTool = (nextTool) => {
    const willDeselect = (tool === nextTool);
    const newTool = willDeselect ? null : nextTool;
    if (activeTextId && newTool !== "text") {
      finalizeText(activeTextId);
    }
    setTool(newTool);
  };
  const deleteText = (id) => {
    saveHistoryState();
    setTextObjectsByImage(prev => {
      const newArr = [...prev];
      if (newArr[currentIndex]) {
        newArr[currentIndex] = newArr[currentIndex].filter(obj => obj.id !== id);
      }
      return newArr;
    });
    if (activeTextId === id) setActiveTextId(null);
    saveCurrentAnnotation();
  };
  const handleTextResizeAction = (id, delta) => {
    setTextObjectsByImage(prev => {
      const newArr = [...prev];
      if (newArr[currentIndex]) {
        newArr[currentIndex] = newArr[currentIndex].map(obj => {
          if (obj.id === id) {
            const newSize = Math.max(8, Math.min(100, obj.size + delta));
            setTextSize(newSize); // keep global tool size in sync
            return { ...obj, size: newSize };
          }
          return obj;
        });
      }
      return newArr;
    });
  };
  // The marks of a page as they are sent with the decision: at most 1600 px on the longer side, JPEG 0.75 (a page of
  // marks is then tens of KB, not MB, so a correction marked on several pages goes in one request)
  const marksForUpload = (source, maxDim = 1600, quality = 0.75) => {
    const scale = Math.min(1, maxDim / Math.max(source.width || 1, source.height || 1));
    if (scale >= 1) return source.toDataURL("image/jpeg", quality);
    const small = document.createElement("canvas");
    small.width = Math.max(1, Math.round(source.width * scale));
    small.height = Math.max(1, Math.round(source.height * scale));
    const sCtx = small.getContext("2d");
    sCtx.imageSmoothingEnabled = true;
    sCtx.imageSmoothingQuality = 'high';
    sCtx.fillStyle = "#FFFFFF";
    sCtx.fillRect(0, 0, small.width, small.height);
    sCtx.drawImage(source, 0, 0, small.width, small.height);
    return small.toDataURL("image/jpeg", quality);
  };
  // The marked pages (the design with the marks stamped on it) as kept with the decision: only the pages that have
  // marks, made smaller until they fit beside the rest of the decision in one request (the server takes 1 MB); none
  // when they can't (the marks still go, and the page draws them on the design again)
  const markedPagesForUpload = async (finalImages, marks, room) => {
    const marked = finalImages.filter((img, i) => img && marks[i]);
    if (!marked.length || room <= 0) return [];
    const loaded = await Promise.all(marked.map((src) => new Promise((resolve) => {
      const img = new window.Image();
      img.onload = () => resolve(img);
      img.onerror = () => resolve(null);
      img.src = src;
    })));
    const pages = loaded.filter(Boolean).map((img) => {
      const c = document.createElement("canvas");
      c.width = img.naturalWidth || img.width;
      c.height = img.naturalHeight || img.height;
      c.getContext("2d").drawImage(img, 0, 0);
      return c;
    });
    for (const [maxDim, quality] of [[1600, 0.7], [1400, 0.6], [1200, 0.55], [1000, 0.5], [800, 0.45]]) {
      const out = pages.map((c) => marksForUpload(c, maxDim, quality));
      if (out.reduce((n, u) => n + u.length, 0) <= room) return out;
    }
    return [];
  };
  const generateFinalImages = async (userDecision, exactActionTime, annotationsSnapshot = annotations) => {
    const finalImages = [];
    const bakedAnnotations = [];
    for (let i = 0; i < allLinks.length; i++) {
      const link = allLinks[i];
      const drawingData = annotationsSnapshot[i];
      const textObjects = textObjectsByImage[i] || [];

      // Render PDF page to offscreen canvas if this is a PDF document
      let pdfPageCanvas = null;
      let activePdfDoc = pdfDoc;
      if (!activePdfDoc && currentPdfUrl) {
        const cached = pdfCacheRef.current[currentPdfUrl];
        if (cached && !(cached instanceof Promise) && cached !== 'non-pdf') {
          activePdfDoc = cached;
        }
      }
      if (!activePdfDoc && currentPdfUrl) {
        try {
          const res = await fetch(currentPdfUrl);
          const buf = await res.arrayBuffer();
          const task = (await loadPdfjs()).getDocument({
            data: buf,
            cMapUrl: PDF_CMAPS,
            cMapPacked: true,
            standardFontDataUrl: PDF_FONTS,
            enableXfa: true
          });
          activePdfDoc = await task.promise;
        } catch (e) {
          console.error("Failed to load PDF in generateFinalImages:", e);
        }
      }

      if (activePdfDoc && (i + 1) <= activePdfDoc.numPages) {
        try {
          const page = await activePdfDoc.getPage(i + 1);
          const viewport = page.getViewport({ scale: 2.0 });
          pdfPageCanvas = document.createElement('canvas');
          pdfPageCanvas.width = viewport.width;
          pdfPageCanvas.height = viewport.height;
          const pCtx = pdfPageCanvas.getContext('2d');
          pCtx.fillStyle = '#ffffff';
          pCtx.fillRect(0, 0, pdfPageCanvas.width, pdfPageCanvas.height);
          await page.render({
            canvasContext: pCtx,
            viewport: viewport,
            intent: 'print',
            renderInteractiveForms: true
          }).promise;
        } catch (pdfErr) {
          console.error("Error rendering PDF page in generateFinalImages:", pdfErr);
        }
      }

      const img = new window.Image();
      img.crossOrigin = "anonymous";
      img.src = link.url;
      await new Promise((resolve) => { img.onload = resolve; img.onerror = resolve; });

      const annotationImage = drawingData
        ? await new Promise((resolve) => {
          const drawImg = new window.Image();
          drawImg.onload = () => resolve(drawImg);
          drawImg.onerror = () => resolve(null);
          drawImg.src = drawingData;
        })
        : null;

      const fallbackWidth = pdfPageCanvas?.width || annotationImage?.naturalWidth || canvasRef.current?.width || 1200;
      const fallbackHeight = pdfPageCanvas?.height || annotationImage?.naturalHeight || canvasRef.current?.height || 800;

      if (pdfPageCanvas || img.naturalWidth || annotationImage) {
        let w = pdfPageCanvas?.width || img.naturalWidth || fallbackWidth;
        let h = pdfPageCanvas?.height || img.naturalHeight || fallbackHeight;
        // Cap canvas dimensions to prevent oversized payloads (413 error)
        const MAX_DIM = 6000;
        if (w > MAX_DIM || h > MAX_DIM) {
          const scale = Math.min(MAX_DIM / w, MAX_DIM / h);
          w = Math.round(w * scale);
          h = Math.round(h * scale);
        }

        let cw = w;
        let ch = h;
        if (cw > 2500 || ch > 2500) {
          if (cw > ch) { ch = (ch / cw) * 2500; cw = 2500; }
          else { cw = (cw / ch) * 2500; ch = 2500; }
        }
        const textScale = w / cw;

        // Calculate dynamic bounding box of text objects to prevent clipping when placed near or outside boundaries
        let minX = 0;
        let maxX = w;
        let minY = 0;
        let maxY = h;

        const calcCanvas = document.createElement("canvas");
        const calcCtx = calcCanvas.getContext("2d");
        textObjects.forEach(obj => {
          if (obj.text && obj.text.trim()) {
            const fontSize = Math.max(obj.size * textScale, 12);
            const maxW = (obj.pctW || 0.35) * w;
            calcCtx.font = `bold ${fontSize}px Arial`;
            const textX = obj.pctX * w;
            const textY = obj.pctY * h;
            const lines = obj.text.split('\n');
            let maxLineWidth = 0;
            let lineCount = 0;
            lines.forEach(line => {
              const words = line.split(' ');
              let currentLine = '';
              for (let k = 0; k < words.length; k++) {
                const word = words[k];
                const testLine = currentLine ? `${currentLine} ${word}` : word;
                const testWidth = calcCtx.measureText(testLine).width;
                if (testWidth > maxW && currentLine) {
                  maxLineWidth = Math.max(maxLineWidth, calcCtx.measureText(currentLine).width);
                  lineCount++;
                  currentLine = word;
                } else {
                  currentLine = testLine;
                }
              }
              if (currentLine) {
                maxLineWidth = Math.max(maxLineWidth, calcCtx.measureText(currentLine).width);
                lineCount++;
              }
            });
            const lineHeight = fontSize * (obj.lineSpacing || 1.2);
            const totalHeight = (lineCount || 1) * lineHeight;
            const align = obj.align || "center";
            let leftE = textX - maxLineWidth / 2;
            let rightE = textX + maxLineWidth / 2;
            if (align === "left") { leftE = textX; rightE = textX + maxLineWidth; }
            else if (align === "right") { leftE = textX - maxLineWidth; rightE = textX; }
            let topE = textY - totalHeight / 2;
            let bottomE = textY + totalHeight / 2;

            if (leftE < minX) minX = leftE;
            if (rightE > maxX) maxX = rightE;
            if (topE < minY) minY = topE;
            if (bottomE > maxY) maxY = bottomE;
          }
        });

        // Determine dynamic padding around image bounds if annotations overflow
        const padLeft = minX < 0 ? Math.ceil(Math.abs(minX)) + 25 : 0;
        const padRight = maxX > w ? Math.ceil(maxX - w) + 25 : 0;
        const padTop = minY < 0 ? Math.ceil(Math.abs(minY)) + 25 : 0;
        const padBottom = maxY > h ? Math.ceil(maxY - h) + 25 : 0;

        let finalW = w + padLeft + padRight;
        let finalH = h + padTop + padBottom;
        let watermarkFontSize = 14;
        let boxHeight = 0;
        let fullText = "";
        let padding = 10;
        let actionColor = "#FFA800";
        let actionText = "Need Correction";
        let footerDetails = getFooterDetails();

        if (userDecision) {
          padding = Math.max(w * 0.02, 10);
          watermarkFontSize = Math.max(w * 0.015, 12);
          boxHeight = padding + watermarkFontSize * 3.2;
          const now = exactActionTime || new Date();
          if (isApprovedDecision(userDecision)) {
            actionColor = "#059669";
            actionText = "Approved";
          }
          else if (isRejectedDecision(userDecision)) {
            actionColor = "#DC2626";
            actionText = "Rejected";
          }
          else {
            actionColor = "#D97706";
            actionText = "Need Correction";
          }
          fullText = `${actionText} | ${formatDateTimeForDisplay(now)}`;
          finalH += boxHeight; // Expand height for the white box
        }
        // Final canvas
        const canvas = document.createElement("canvas");
        const ctx = canvas.getContext("2d");
        canvas.width = finalW;
        canvas.height = finalH;
        // High quality rendering settings
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = 'high';
        ctx.fillStyle = "#FFFFFF";
        ctx.fillRect(0, 0, finalW, finalH);

        if (pdfPageCanvas) {
          ctx.drawImage(pdfPageCanvas, padLeft, padTop, w, h);
        } else if (img.naturalWidth) {
          ctx.drawImage(img, padLeft, padTop, w, h);
        }
        // Draw drawing annotations
        if (annotationImage) {
          ctx.drawImage(annotationImage, padLeft, padTop, w, h);
        }
        // Draw text annotations
        textObjects.forEach(obj => {
          if (obj.text.trim()) {
            const fontSize = Math.max(obj.size * textScale, 12);
            const maxW = (obj.pctW || 0.35) * w;
            drawMultiLineTextOnCanvas(
              ctx,
              obj.text,
              obj.pctX * w + padLeft,
              obj.pctY * h + padTop,
              fontSize,
              maxW,
              obj.align || "center",
              obj.color,
              obj.lineSpacing || 1.2
            );
          }
        });

        // Draw Option D Layout at the bottom
        if (userDecision) {
          const margin = padding;
          const boxW = finalW - (margin * 2);
          const boxY = h + padTop + padBottom + margin;
          const boxH = finalH - boxY; // Extend flush to the bottom edge of canvas
          // 1. Draw outer white box with rounded top corners and border touching bottom
          ctx.fillStyle = "#FFFFFF";
          ctx.beginPath();
          ctx.roundRect(margin, boxY, boxW, boxH, [watermarkFontSize * 0.5, watermarkFontSize * 0.5, 0, 0]);
          ctx.fill();
          ctx.lineWidth = watermarkFontSize * 0.1;
          ctx.strokeStyle = "#E2E8F0"; // gray-200
          ctx.stroke();
          // 2. Draw Bottom Body Row
          const bodyY = boxY;
          const bodyH = boxH;
          // Left Accent Bar
          ctx.fillStyle = actionColor;
          ctx.beginPath();
          ctx.roundRect(margin, bodyY + watermarkFontSize * 0.4, watermarkFontSize * 0.4, bodyH - watermarkFontSize * 0.8, [0, watermarkFontSize * 0.2, watermarkFontSize * 0.2, 0]);
          ctx.fill();
          // Badge Pill
          const pillX = margin + padding * 1.5;
          const pillY = bodyY + (bodyH / 2) - (watermarkFontSize * 1.2);
          const pillH = watermarkFontSize * 2.4;
          ctx.font = `bold ${watermarkFontSize * 1.1}px Inter, sans-serif`;
          const textW = ctx.measureText(actionText).width;
          const iconSpace = watermarkFontSize * 2.2;
          const pillW = textW + iconSpace + watermarkFontSize * 0.8;
          let actionBg = "#F3F4F6";
          if (isApprovedDecision(userDecision)) actionBg = "#059669";
          else if (isRejectedDecision(userDecision)) actionBg = "#DC2626";
          else actionBg = "#D97706";
          ctx.fillStyle = actionBg;
          ctx.beginPath();
          ctx.roundRect(pillX, pillY, pillW, pillH, pillH / 2);
          ctx.fill();
          // Icon inside Badge
          let iconChar = "!";
          if (isApprovedDecision(userDecision)) iconChar = "✓";
          else if (isRejectedDecision(userDecision)) iconChar = "✕";
          const iconCenterX = pillX + watermarkFontSize * 1.3;
          const centerY = bodyY + (bodyH / 2);
          ctx.font = `bold ${watermarkFontSize * 1.2}px Arial`;
          ctx.beginPath();
          ctx.arc(iconCenterX, centerY, watermarkFontSize * 0.7, 0, Math.PI * 2);
          ctx.strokeStyle = "#FFFFFF";
          ctx.lineWidth = watermarkFontSize * 0.15;
          ctx.stroke();
          ctx.fillStyle = "#FFFFFF";
          ctx.textAlign = "center";
          ctx.textBaseline = "middle";
          ctx.fillText(iconChar, iconCenterX, centerY + watermarkFontSize * 0.05);
          // Badge Text
          ctx.textAlign = "left";
          ctx.font = `bold ${watermarkFontSize * 1.1}px Inter, sans-serif`;
          ctx.fillText(actionText, pillX + iconSpace, centerY + watermarkFontSize * 0.05);
          // Date & Version Info
          const infoX = pillX + pillW + padding * 1.5;
          ctx.textAlign = "left";
          ctx.font = `600 ${watermarkFontSize * 0.9}px Inter, sans-serif`;
          ctx.fillStyle = "#64748B";
          ctx.font = `600 ${watermarkFontSize * 0.9}px Inter, sans-serif`;
          ctx.fillStyle = "#64748B";
          ctx.fillText(fullText.split(" | ")[1], infoX, centerY);
          // Right section: Authorized / Reviewed By
          const rightX = margin + boxW - padding * 1.5;
          if (signature && signature.trim()) {
            const sigText = `${signature.toUpperCase()}`;
            ctx.font = `bold ${watermarkFontSize * 1.1}px Inter, sans-serif`;
            const idWidth = ctx.measureText(sigText).width;
            const authLabel = getOutputAuthLabel(userDecision);
            ctx.font = `600 ${watermarkFontSize * 0.8}px Inter, sans-serif`;
            const labelWidth = ctx.measureText(authLabel).width;
            const maxTextW = Math.max(idWidth, labelWidth);
            const iconX = rightX - maxTextW - watermarkFontSize * 1.2;
            // Draw Man Icon
            ctx.fillStyle = "#CBD5E1"; // slate-300
            // Head
            ctx.beginPath();
            ctx.arc(iconX, centerY - watermarkFontSize * 0.3, watermarkFontSize * 0.45, 0, Math.PI * 2);
            ctx.fill();
            // Body (Shoulders)
            ctx.beginPath();
            ctx.arc(iconX, centerY + watermarkFontSize * 1.1, watermarkFontSize * 0.75, Math.PI, 0);
            ctx.fill();
            // Texts
            ctx.textAlign = "left";
            ctx.textBaseline = "middle";
            ctx.fillStyle = "#94A3B8";
            ctx.fillText(authLabel, iconX + watermarkFontSize * 1.2, centerY - watermarkFontSize * 0.4);
            ctx.font = `bold ${watermarkFontSize * 1.1}px Inter, sans-serif`;
            ctx.fillStyle = actionColor;
            ctx.fillText(sigText, iconX + watermarkFontSize * 1.2, centerY + watermarkFontSize * 0.6);
          }
        }
        finalImages.push(canvas.toDataURL("image/jpeg", 1.0)); // balanced quality to keep payload under limit

        const annotCanvas = document.createElement("canvas");
        annotCanvas.width = finalW;
        annotCanvas.height = h + padTop + padBottom;
        const aCtx = annotCanvas.getContext("2d");
        // High quality rendering settings
        aCtx.imageSmoothingEnabled = true;
        aCtx.imageSmoothingQuality = 'high';
        aCtx.fillStyle = "#FFFFFF";
        aCtx.fillRect(0, 0, annotCanvas.width, annotCanvas.height);
        if (annotationImage) {
          aCtx.drawImage(annotationImage, padLeft, padTop, w, h);
        }
        textObjects.forEach(obj => {
          if (obj.text.trim()) {
            const fontSize = Math.max(obj.size * textScale, 12);
            const maxW = (obj.pctW || 0.35) * w;
            drawMultiLineTextOnCanvas(
              aCtx,
              obj.text,
              obj.pctX * w + padLeft,
              obj.pctY * h + padTop,
              fontSize,
              maxW,
              obj.align || "center",
              obj.color,
              obj.lineSpacing || 1.2
            );
          }
        });
        const hasDrawnText = textObjects.some(obj => obj.text.trim());
        if (annotationImage || hasDrawnText) {
          bakedAnnotations.push(marksForUpload(annotCanvas));
        } else {
          bakedAnnotations.push(null);
        }
      } else {
        const hasText = textObjects.some((obj) => obj.text?.trim());
        const fallbackData = drawingData || hasText ? annotationImage?.src || drawingData || null : null;
        finalImages.push(fallbackData);
        bakedAnnotations.push(fallbackData);
      }
    }
    return { finalImages, bakedAnnotations };
  };
  const trimImageWhitespaceForPdf = async (imageUrl) => {
    if (!imageUrl) return imageUrl;
    try {
      const image = await new Promise((resolve, reject) => {
        const img = new window.Image();
        img.crossOrigin = "anonymous";
        img.onload = () => resolve(img);
        img.onerror = reject;
        img.src = resolveAnnotationUrl(imageUrl);
      });
      const sourceCanvas = document.createElement("canvas");
      const sourceCtx = sourceCanvas.getContext("2d", { willReadFrequently: true });
      sourceCanvas.width = image.naturalWidth || image.width;
      sourceCanvas.height = image.naturalHeight || image.height;
      sourceCtx.drawImage(image, 0, 0);
      const { width, height } = sourceCanvas;
      const pixels = sourceCtx.getImageData(0, 0, width, height).data;
      const isContentPixel = (idx) => {
        const alpha = pixels[idx + 3];
        if (alpha < 10) return false;
        const r = pixels[idx];
        const g = pixels[idx + 1];
        const b = pixels[idx + 2];
        return !(r > 248 && g > 248 && b > 248);
      };
      let top = height;
      let right = 0;
      let bottom = 0;
      let left = width;
      for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
          const idx = (y * width + x) * 4;
          if (isContentPixel(idx)) {
            if (x < left) left = x;
            if (x > right) right = x;
            if (y < top) top = y;
            if (y > bottom) bottom = y;
          }
        }
      }
      if (left >= width || top >= height) return imageUrl;
      const padding = Math.max(12, Math.round(Math.min(width, height) * 0.01));
      left = Math.max(0, left - padding);
      top = Math.max(0, top - padding);
      right = Math.min(width - 1, right + padding);
      bottom = Math.min(height - 1, bottom + padding);
      const cropWidth = right - left + 1;
      const cropHeight = bottom - top + 1;
      if (cropWidth >= width * 0.98 && cropHeight >= height * 0.98) return imageUrl;
      const croppedCanvas = document.createElement("canvas");
      croppedCanvas.width = cropWidth;
      croppedCanvas.height = cropHeight;
      croppedCanvas
        .getContext("2d")
        .drawImage(sourceCanvas, left, top, cropWidth, cropHeight, 0, 0, cropWidth, cropHeight);
      return croppedCanvas.toDataURL("image/jpeg", 0.95);
    } catch (err) {
      console.warn("Could not trim image whitespace for PDF; using original image.", err);
      return imageUrl;
    }
  };
  const clearCanvas = () => {
    saveHistoryState();
    const canvas = canvasRef.current;
    const context = canvas.getContext("2d");
    context.clearRect(0, 0, canvas.width, canvas.height);
    // Also clear the vector paths for this image
    setPathsByImage(prev => {
      const newArr = [...prev];
      newArr[currentIndex] = [];
      return newArr;
    });
    // Clear text annotations for this image
    setTextObjectsByImage(prev => {
      const newArr = [...prev];
      newArr[currentIndex] = [];
      return newArr;
    });
    saveCurrentAnnotation();
  };
  const handleFileUpload = async (e) => {
    setFileUploadError('');
    const files = Array.from(e.target.files);
    if (files.length === 0) return;

    if (files.length > 1 || (clientAttachments && clientAttachments.length >= 1)) {
      setFileUploadError('Only one artwork image can be uploaded.');
      e.target.value = null;
      return;
    }

    const allowedExtensions = ['jpg', 'jpeg', 'png', 'pdf'];
    const validFiles = [];

    for (const file of files) {
      const ext = file.name.split('.').pop().toLowerCase();
      if (!allowedExtensions.includes(ext)) {
        setFileUploadError(`"${file.name}" is not allowed. Only JPG, PNG and PDF files are permitted.`);
        continue;
      }
      if (file.size > 30 * 1024 * 1024) {
        setFileUploadError(`"${file.name}" exceeds the maximum 30 MB size limit.`);
        continue;
      }
      validFiles.push(file);
    }

    if (validFiles.length === 0) {
      e.target.value = null;
      return;
    }

    setUploadingFiles(true);
    const formData = new FormData();
    validFiles.forEach(file => formData.append('files', file));
    try {
      const response = await fetch(`${getDynamicApiBaseUrl()}/api/public/upload-feedback`, {
        method: 'POST',
        body: formData,
      });
      const res = await response.json();
      if (res.status) {
        const uploadedPath = Array.isArray(res.data) ? res.data[0] : res.data;
        setClientAttachments(uploadedPath ? [uploadedPath] : []);
        setFileUploadError('');
        toast({ title: "File attached successfully", status: "success", duration: 2000 });
      } else {
        setFileUploadError(res.message || "Upload failed");
      }
    } catch (err) {
      console.error("Upload error:", err);
      setFileUploadError("Upload error. Please try again.");
    } finally {
      setUploadingFiles(false);
      e.target.value = null;
    }
  };

  const removeAttachment = (path) => {
    setClientAttachments(prev => prev.filter(p => p !== path));
    if (attachmentLink.trim() === path) setAttachmentLink('');
  };

  const executeSubmit = async (userDecision, overrideAttachments = null) => {
    const sigError = validateSignature(signature);
    const notesError = validateNotes(notes);
    if (sigError || notesError) {
      setValidationErrors({ signature: sigError, notes: notesError });
      toast({
        title: "Validation Error",
        description: sigError || notesError,
        status: "error",
        duration: 3000,
      });
      return;
    }
    const annotationsSnapshot = saveCurrentAnnotation();
    setSubmittingDecision(userDecision);
    const exactActionTime = new Date();
    try {
      // The marks go with the decision, and the pages with the marks stamped on them (kept as the ArtWork's files)
      const { finalImages, bakedAnnotations } = await generateFinalImages(userDecision, exactActionTime, annotationsSnapshot);
      const attachmentsToSend = overrideAttachments !== null ? overrideAttachments : clientAttachments;
      const payload = {
        decision: userDecision,
        notes,
        annotations: bakedAnnotations,
        clientAttachments: attachmentsToSend,
        clientName: signature,
        exactActionTime: exactActionTime.toISOString()
      };
      const room = 950000 - JSON.stringify(payload).length;
      const annotatedImages = await markedPagesForUpload(finalImages, bakedAnnotations, room).catch(() => []);
      const response = await fetch(`${getDynamicApiBaseUrl()}/api/public/art-work/approval/${id}/submit${location.search}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ ...payload, ...(annotatedImages.length ? { annotatedImages } : {}) }),
      });
      const res = await response.json();
      if (res.status) {
        if (res.data) setArtWork(res.data);
        setDecision(userDecision);
        toast({
          title: "Feedback Submitted",
          description: `You have successfully ${userDecision === 'Approve' ? 'approved' : 'provided feedback for'} the artwork(s).`,
          status: "success",
          duration: 3000,
        });
        window.close();
        setSubmittedSuccessfully(true);
      } else {
        setAccessError(res.message || "This approval link is expired.");
      }
    } catch (err) {
      console.error("Submit error:", err);
      toast({ title: "Submission Failed", description: "Your decision could not be sent. Check your connection and try again.", status: "error" });
    } finally {
      setSubmittingDecision(null);
    }
  };

  const handleSubmit = (userDecision) => {
    const sigError = validateSignature(signature);
    const notesError = validateNotes(notes);
    if (sigError || notesError) {
      setValidationErrors({ signature: sigError, notes: notesError });
      toast({
        title: "Validation Error",
        description: sigError || notesError,
        status: "error",
        duration: 3000,
      });
      return;
    }

    const activeVerObj = getSpecificVersionObj(selectedViewingVersion || artWork?.currentVersion);
    const isAttachmentRequired = Boolean(
      artWork?.sendForApproval?.isAttachmentRequired === true ||
      String(artWork?.sendForApproval?.isAttachmentRequired).toLowerCase() === 'yes' ||
      String(artWork?.sendForApproval?.isAttachmentRequired).toLowerCase() === 'true' ||
      activeVerObj?.isAttachmentRequired === true ||
      String(activeVerObj?.isAttachmentRequired).toLowerCase() === 'yes' ||
      String(activeVerObj?.isAttachmentRequired).toLowerCase() === 'true'
    );

    if (userDecision === 'Approve' && isAttachmentRequired && clientAttachments.length === 0) {
      onAttachmentModalOpen();
      return;
    }

    executeSubmit(userDecision);
  };
  if (loading || (artWork && !linksComputed)) return (
    <Flex h="100vh" align="center" justify="center" bg={bgColor} direction="column">
      <Spinner size="xl" thickness="4px" speed="0.65s" emptyColor="gray.200" color={accentColor} mb={4} />
      <Text fontWeight="medium" color="gray.600">Loading artworks...</Text>
    </Flex>
  );
  if (accessError) return (
    <Flex minH="100vh" align="center" justify="center" bg={bgColor} p={4}>
      <VStack spacing={4} bg="white" p={8} borderRadius="2xl" shadow="xl" maxW="md" textAlign="center">
        <Box fontSize="5xl" color="orange.400"><FaExclamationTriangle /></Box>
        <Heading size="md" color="gray.700">Approval Link Expired</Heading>
        <Text color="gray.600">{accessError}</Text>
      </VStack>
    </Flex>
  );
  if (submittedSuccessfully) return (
    <Flex minH="100vh" align="center" justify="center" bg={bgColor} p={4}>
      <VStack spacing={4} bg="white" p={8} borderRadius="2xl" shadow="xl" maxW="md" textAlign="center">
        <Box fontSize="5xl" color="green.400"><FaCheck /></Box>
        <Heading size="md" color="gray.700">Thank You!</Heading>
        <Text color="gray.600">Your feedback has been submitted successfully.</Text>
        <Text fontSize="sm" color="gray.500">You can now safely close this window.</Text>
      </VStack>
    </Flex>
  );
  if (!artWork || allLinks.length === 0) return (
    <Flex h="100vh" align="center" justify="center" bg={bgColor} p={4}>
      <VStack spacing={4} bg="white" p={8} borderRadius="2xl" shadow="xl" maxW="md" textAlign="center">
        <Box fontSize="5xl" color="red.400"><FaExclamationTriangle /></Box>
        <Heading size="md" color="gray.700">No Artwork to Display</Heading>
        <Text color="gray.600">The link might be expired or no files have been uploaded yet.</Text>
      </VStack>
    </Flex>
  );
  const formatPreviewText = (str) => {
    if (!str || typeof str !== 'string') return str;
    const t = str.trim();
    if (!t) return t;
    if (t.toLowerCase() === 'yes') return 'Yes';
    if (t.toLowerCase() === 'no') return 'No';
    if (t.toLowerCase() === 'none') return 'None';
    return t;
  };
  const footerActionDate = () => {
    const activeVer = viewingVerObj || getSpecificVersionObj(selectedViewingVersion || artWork?.currentVersion);
    const isApproved = urlViewMode !== 'designer' && isApprovedDecision(activeVer?.clientDecision || decision);
    return viewActionDate || ((isApproved && activeVer?.decisionAt) ? activeVer.decisionAt : (activeVer?.sentAt || Date.now()));
  };
  const getFooterDetails = () => {
    if (!artWork) return null;
    const safeStr = (val) => {
      if (typeof val === 'string') return val;
      if (Array.isArray(val)) return val.filter(Boolean).map(v => typeof v === 'object' && v !== null ? (v.name || v.label || '') : String(v)).filter(Boolean).join(", ");
      if (typeof val === 'object' && val !== null) return val.name || val.label || '';
      return '';
    };
    const sob = artWork.salesOrderBookingId || artWork.salesOrderBooking || {};
    let pasting = "NO";
    if (sob.pesting && String(sob.pesting).trim() !== "") {
      pasting = safeStr(sob.pesting);
    } else if (artWork.pesting && String(artWork.pesting).trim() !== "") {
      pasting = safeStr(artWork.pesting);
    }
    const formatProcess = (val) => String(val || "").replace(/-/g, '\u2011');
    pasting = formatProcess(pasting);
    let emboss = formatProcess(safeStr(sob.emboss)) || "NO";
    let dieCutting = formatProcess(safeStr(sob.dieCut)) || "NO";
    let foilsArr = [];
    const extractFoilValue = (flag, details, fallbackFlag, fallbackDetails) => {
      const formatFoilItem = (f) => {
        if (!f) return '';
        if (typeof f === 'object' && f !== null) return f.name || f.label || '';
        const trimmed = String(f).trim();
        if (!trimmed) return '';
        const lower = trimmed.toLowerCase();
        if (["no", "none", "false", "0"].includes(lower)) return '';
        if (trimmed.includes(',')) {
          return trimmed.split(',').map(s => formatFoilItem(s.trim())).filter(Boolean).join(", ");
        }
        // Owner 2026-11-21: the foils of the Foil type master (Master › Process Options), not a list in code
        if (foilTypeNames.includes(lower)) {
          return trimmed.charAt(0).toUpperCase() + trimmed.slice(1);
        }
        if (/^other\s*\(/i.test(trimmed)) {
          return trimmed;
        }
        return `Other (${trimmed})`;
      };

      const getDetailText = (val) => {
        if (Array.isArray(val) && val.length > 0) {
          const formattedList = val.map(formatFoilItem).filter(Boolean);
          if (formattedList.length > 0) return formattedList.join(", ");
        } else if (typeof val === 'string' && val.trim() !== '' && val.trim().toLowerCase() !== 'no') {
          return formatFoilItem(val);
        }
        return null;
      };

      const detailText = getDetailText(details) || getDetailText(fallbackDetails);
      if (detailText) return detailText;

      const flagText = (flag || fallbackFlag || "").trim();
      const flagLower = flagText.toLowerCase();
      if (flagText && !["no", "none", "false", "0", ""].includes(flagLower)) {
        if (flagLower === "yes") return "Yes";
        return formatFoilItem(flagText);
      }

      return null;
    };

    const frontFoilStr = extractFoilValue(sob.foilsFrontSide, sob.foilsFrontSideDetails, sob.frontFoils, sob.frontFoilsDetails || artWork.frontFoilsDetails || artWork.foilsFrontSideDetails);
    const backFoilStr = extractFoilValue(sob.foilsBackSide, sob.foilsBackSideDetails, sob.backFoils, sob.backFoilsDetails || artWork.backFoilsDetails || artWork.foilsBackSideDetails);

    if (frontFoilStr) foilsArr.push(`F: ${formatProcess(frontFoilStr)}`);
    if (backFoilStr) foilsArr.push(`B: ${formatProcess(backFoilStr)}`);
    let foils = foilsArr.length > 0 ? foilsArr.join(" | ") : "NO";
    let laminationArr = [];
    const formatLaminationItem = (val) => {
      if (Array.isArray(val)) return val.map(formatProcess).filter(Boolean).join(", ");
      if (typeof val === 'string' && val.trim() !== '') return formatProcess(val);
      return '';
    };
    const fLamStr = formatLaminationItem(sob.frontLamination);
    if (fLamStr && fLamStr.toLowerCase() !== "no") laminationArr.push(`F: ${fLamStr}`);
    const bLamStr = formatLaminationItem(sob.backLamination);
    if (bLamStr && bLamStr.toLowerCase() !== "no") laminationArr.push(`B: ${bLamStr}`);
    let lamination = laminationArr.length > 0 ? laminationArr.join(" | ") : "NO";
    let coatingArr = [];
    if (sob.frontCoating && sob.frontCoating.length > 0) {
      let fStr = sob.frontCoating.map(c => c.name || "").filter(Boolean).map(formatProcess).join(", ");
      if (fStr) coatingArr.push(`F: ${fStr}`);
    }
    if (sob.backCoating && sob.backCoating.length > 0) {
      let bStr = sob.backCoating.map(c => c.name || "").filter(Boolean).map(formatProcess).join(", ");
      if (bStr) coatingArr.push(`B: ${bStr}`);
    }

    // Spot UV extracted directly from linked Sales Order Booking (SOB) record
    const frontSpotUvStr = String(sob.spotUvFrontSide || artWork.spotUvFrontSide || "").trim().toLowerCase();
    const backSpotUvStr = String(sob.spotUvBackSide || artWork.spotUvBackSide || "").trim().toLowerCase();
    const isFrontSpotUv = ["yes", "true", "1"].includes(frontSpotUvStr);
    const isBackSpotUv = ["yes", "true", "1"].includes(backSpotUvStr);

    let coating = coatingArr.length > 0 ? coatingArr.join(" | ") : (artWork.coatingType ? formatProcess(safeStr(artWork.coatingType)) : "NO");

    let spotUvVal = "NO";
    if (isFrontSpotUv && isBackSpotUv) {
      spotUvVal = "Yes";
    } else if (isFrontSpotUv) {
      spotUvVal = "F: Yes";
    } else if (isBackSpotUv) {
      spotUvVal = "B: Yes";
    } else {
      spotUvVal = "NO";
    }

    let splColoursArr = [];
    if (sob.printingFrontSide?.pantoneInkCodes && sob.printingFrontSide.pantoneInkCodes.length > 0) {
      let fStr = sob.printingFrontSide.pantoneInkCodes.map(p => p.materialName || "").filter(Boolean).map(formatProcess).join(", ");
      if (fStr) splColoursArr.push(`F: ${fStr}`);
    }
    if (sob.printingBackSide?.pantoneInkCodes && sob.printingBackSide.pantoneInkCodes.length > 0) {
      let bStr = sob.printingBackSide.pantoneInkCodes.map(p => p.materialName || "").filter(Boolean).map(formatProcess).join(", ");
      if (bStr) splColoursArr.push(`B: ${bStr}`);
    }
    let splColours = splColoursArr.length > 0 ? splColoursArr.join(" | ") : "NO";
    let processColors = [];
    if (sob.printingFrontSide?.colors) {
      const { c, m, y, k, pantone } = sob.printingFrontSide.colors;
      if (c) processColors.push({ label: 'C', color: '#00AEEF' });
      if (m) processColors.push({ label: 'M', color: '#E3007B' });
      if (y) processColors.push({ label: 'Y', color: '#FFF200' });
      if (k) processColors.push({ label: 'K', color: '#231F20' });
      if (processColors.length === 0) processColors.push({ label: 'NONE', color: '#000000' });
    } else {
      let pc = safeStr(artWork.processColour) || artWork.product?.processColour || "CMYK";
      if (pc.toUpperCase() === "CMYK") {
        processColors = [
          { label: 'C', color: '#00AEEF' },
          { label: 'M', color: '#E3007B' },
          { label: 'Y', color: '#FFF200' },
          { label: 'K', color: '#231F20' }
        ];
      } else {
        processColors = [{ label: pc, color: '#000000' }];
      }
    }
    let insideColors = [];
    if (sob.printingBackSide?.colors) {
      const { c, m, y, k, pantone } = sob.printingBackSide.colors;
      if (c) insideColors.push({ label: 'C', color: '#00AEEF' });
      if (m) insideColors.push({ label: 'M', color: '#E3007B' });
      if (y) insideColors.push({ label: 'Y', color: '#FFF200' });
      if (k) insideColors.push({ label: 'K', color: '#231F20' });
      if (insideColors.length === 0) insideColors.push({ label: 'NONE', color: '#000000' });
    } else {
      insideColors = [{ label: 'NO', color: '#000000' }];
    }
    const designerName = artWork.designerName?.name || safeStr(artWork.designerName) || "";
    // Determine category and dynamically format size to prevent 3D dimensions for 2D items
    const categoryName =
      artWork.product?.category?.categoryName ||
      artWork.product?.category?.name ||
      artWork.product?.categoryName ||
      artWork.category?.categoryName ||
      artWork.category?.name ||
      sob.category?.categoryName ||
      sob.category?.name ||
      (typeof artWork.category === 'string' ? artWork.category : '') ||
      (typeof sob.category === 'string' ? sob.category : '') ||
      "";
    // Owner 2026-11-21: the category's own Process form and Size measures (Master › Category), never its name
    // The page has no sign-in to read the master: the server sends the category's own Process form and Size measures
    const sentCategory = [artWork.category, sob.category].find((c) => c && typeof c === 'object' && c.processForm);
    const categoryRow = categoryOf(artWork.product?.category || artWork.category || sob.category, categoryName) || sentCategory || null;
    const isLeaflet = processFormOf(categoryRow) === "leaflet";
    const isBrochure = processFormOf(categoryRow) === "brochure";
    const isConditionalBinding = processFormOf(categoryRow) === "calendar";
    const is3D = isThreeDimensional(categoryRow);
    let rawSize = safeStr(artWork.size) || safeStr(artWork.salesOrderBooking?.sizeInMm) || artWork.product?.size || "";
    if (rawSize && !is3D) {
      const parts = rawSize.split(/x/i).map(s => s.trim());
      if (parts.length >= 2) {
        rawSize = `${parts[0]}x${parts[1]}`;
      }
    }

    const cuttingRaw = sob.cutting || artWork.cutting;
    let cutting = "NO";
    if (cuttingRaw && String(cuttingRaw).toLowerCase() !== "no" && String(cuttingRaw).trim() !== "") {
      cutting = String(cuttingRaw).toLowerCase() === "yes" ? "YES" : formatPreviewText(String(cuttingRaw));
    }

    const foldingRaw = sob.folding || artWork.folding;
    let folding = "NO";
    if (foldingRaw && String(foldingRaw).toLowerCase() !== "no" && String(foldingRaw).trim() !== "") {
      folding = String(foldingRaw).toLowerCase() === "yes" ? "YES" : formatPreviewText(String(foldingRaw));
    }

    const bindingRaw = sob.binding || artWork.binding;
    let bindingVal = "NO";
    if (bindingRaw && String(bindingRaw).toLowerCase() !== "no" && String(bindingRaw).trim() !== "") {
      const bStr = Array.isArray(bindingRaw) ? bindingRaw.join(", ") : String(bindingRaw);
      bindingVal = bStr.toLowerCase() === "yes" ? "YES" : formatPreviewText(bStr);
    }

    const dieCuttingVal = formatPreviewText(sob.dieCut && String(sob.dieCut).toLowerCase() !== "no" && String(sob.dieCut).trim() !== "" ? String(sob.dieCut) : "NO");
    const pastingVal = formatPreviewText(pasting || "NO");

    let commonProcesses = [];
    if (isLeaflet) {
      commonProcesses = [
        { label: "Cutting", value: cutting },
        { label: "Folding", value: folding },
      ];
    } else if (isBrochure || isConditionalBinding) {
      commonProcesses = [
        { label: "Die Cut", value: dieCuttingVal },
        { label: "Emboss", value: emboss },
        { label: "Binding", value: bindingVal },
      ];
      if (pastingVal && pastingVal !== "NO") {
        commonProcesses.push({ label: "Pesting", value: pastingVal });
      }
    } else {
      // Default: Box and other categories
      commonProcesses = [
        { label: "Emboss", value: emboss },
        { label: "Die Cut", value: dieCuttingVal },
        { label: "Pesting", value: pastingVal },
      ];
    }

    return {
      categoryName,
      isLeaflet,
      isBrochure,
      isConditionalBinding,
      cutting,
      folding,
      binding: bindingVal,
      commonProcesses,
      clientName: formatPreviewText(artWork.client?.clientName || artWork.client?.name || safeStr(artWork.clientName)),
      jobName: formatPreviewText(artWork.product?.productName || artWork.product?.name || safeStr(artWork.productName)),
      size: formatPreviewText(formatSize(rawSize)),
      designCode: formatPreviewText(safeStr(artWork.artWorkNumber) || safeStr(artWork.artWorkNo) || ""),
      paper: formatPreviewText(artWork.paperType?.paperName || artWork.paperType?.name || safeStr(artWork.paperType)),
      gsm: formatPreviewText(artWork.gsm || artWork.salesOrderBooking?.gsm || artWork.paperType?.gsm || ""),
      processColors,
      insideColors,
      coatingType: formatPreviewText(coating),
      spotUv: formatPreviewText(spotUvVal),
      spotUvFront: isFrontSpotUv ? "YES" : "NO",
      spotUvBack: isBackSpotUv ? "YES" : "NO",
      designer: formatPreviewText(designerName),
      pasting: pastingVal,
      dieCutting: dieCuttingVal,
      splColours: formatPreviewText(splColours),
      emboss: formatPreviewText(emboss),
      foils: formatPreviewText(foils),
      lamination: formatPreviewText(lamination),
      // As TEAM's: the View link's actionDate, else the day the entry shown was approved, else the day it was sent
      date: formatDateForDisplay(new Date(footerActionDate())),
      sobNo: formatPreviewText(safeStr(sob.sobNo) || safeStr(artWork.sobNo) || ""),
      quantity: sob.totalQuantity || ""
    };
  };
  const footerDetails = getFooterDetails();
  const getCanvasCursor = () => {
    if (!tool) return "grab";
    if (tool === "text") return "text";
    if (["rectangle", "circle"].includes(tool)) return "default";
    if (tool === "eraser") {
      // Exactly the same small dot as the pen tool, but white
      return `url('data:image/svg+xml;utf8,<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 20 20"><circle cx="10" cy="10" r="4" fill="%23FFFFFF" stroke="%23000" stroke-width="1"/><circle cx="10" cy="10" r="5" fill="none" stroke="%23000" stroke-width="1"/></svg>') 10 10, crosshair`;
    }
    const encodedColor = encodeURIComponent(brushColor);
    // Draw a small dot (circle) with a thin white/black outline for contrast
    return `url('data:image/svg+xml;utf8,<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 20 20"><circle cx="10" cy="10" r="4" fill="${encodedColor}" stroke="%23000" stroke-width="1"/><circle cx="10" cy="10" r="5" fill="none" stroke="%23FFF" stroke-width="1"/></svg>') 10 10, default`;
  };
  const renderColorSizePicker = (pickerTool) => (
    <Box p={2} onClick={(e) => e.stopPropagation()} onMouseDown={(e) => e.stopPropagation()} onTouchStart={(e) => e.stopPropagation()}>
      {pickerTool !== 'eraser' && (
        <>
          <Text fontSize="xs" fontWeight="semibold" mb={2} color="gray.300">Colors</Text>
          <Grid templateColumns="repeat(6, 1fr)" gap={2} mb={4}>
            {(pickerTool === 'highlighter' ? HIGHLIGHTER_COLORS : PEN_COLORS).map(c => (
              <Box
                key={c}
                w="24px" h="24px" bg={c} borderRadius="full" cursor="pointer"
                border={brushColor === c ? "2px solid white" : "1px solid transparent"}
                outline={brushColor === c ? "2px solid #3b82f6" : "none"}
                onClick={() => handleBrushColorChange(c)}
                _hover={{ transform: "scale(1.1)", border: "1px solid white" }}
                transition="all 0.1s"
              />
            ))}
          </Grid>
        </>
      )}
      <Text fontSize="xs" fontWeight="semibold" mb={2} color="gray.300">Size</Text>
      <Box h="30px" display="flex" alignItems="center" justifyContent="center" mb={2}>
        {pickerTool === 'text' ? (
          <Text color={brushColor} fontSize={`${Math.min(28, Math.max(14, strokeWidth * 1.5))}px`} fontWeight="bold" lineHeight="1">Aa</Text>
        ) : pickerTool === 'eraser' ? (
          <Box w={`${Math.min(30, strokeWidth)}px`} h={`${Math.min(30, strokeWidth)}px`} borderRadius="full" border="2px dashed gray" bg="rgba(255,255,255,0.1)" />
        ) : (
          <svg width="100%" height="30" viewBox="0 0 200 30" preserveAspectRatio="none">
            <path d="M 10,15 Q 50,5 100,15 T 190,15" fill="none" stroke={brushColor} strokeWidth={Math.min(30, strokeWidth)} strokeLinecap="round" opacity={pickerTool === 'highlighter' ? 0.5 : 1} />
          </svg>
        )}
      </Box>
      <Slider aria-label="Line thickness" min={1} max={30} step={1} value={strokeWidth} onChange={handleStrokeWidthChange} size="sm">
        <SliderTrack bg="#555"><SliderFilledTrack bg="white" /></SliderTrack>
        <SliderThumb boxSize={3} bg="white" border="2px solid #3b82f6" />
      </Slider>
    </Box>
  );
  const handleDownloadMedia = async (format = 'pdf', pageIndex = undefined) => {
    if (!allLinks || allLinks.length === 0) {
      toast({ title: "No image available to download", status: "info" });
      return;
    }
    let pagesToProcess = [];
    if (pageIndex !== undefined) {
      pagesToProcess = [pageIndex];
    } else {
      for (let i = 0; i < allLinks.length; i++) {
        pagesToProcess.push(i);
      }
    }
    const loadingToastId = toast({
      title: `Generating ${format.toUpperCase()}...`,
      description: pagesToProcess.length > 1 ? `Processing ${pagesToProcess.length} pages. Please wait...` : "Please wait...",
      status: "loading",
      duration: null,
      isClosable: false,
    });
    try {
      const fd = getFooterDetails();
      const coating = extractFB(fd?.coatingType);
      const lam = extractFB(fd?.lamination);
      const rawFoil = extractFB(fd?.foils);
      const foil = { f: capitalizeFoil(rawFoil.f), b: capitalizeFoil(rawFoil.b) };
      const spl = extractFB(fd?.splColours);
      // Which sides the print shows (as the page's process panel works them out): used by the template below
      const hasFrontData = (fd?.processColors?.length > 0) || (spl.f !== "None") || (coating.f !== "None") || (lam.f !== "None") || (foil.f !== "None") || (fd?.spotUvFront && fd.spotUvFront !== "NO");
      const hasBackData = (fd?.insideColors?.length > 0) || (spl.b !== "None") || (coating.b !== "None") || (lam.b !== "None") || (foil.b !== "None") || (fd?.spotUvBack && fd.spotUvBack !== "NO");
      const processColors = fd?.processColors || [];
      const insideColors = fd?.insideColors || [];
      let base64Logo = Logo;
      if (Logo && typeof Logo === "string" && !Logo.startsWith("data:")) {
        try {
          const logoUrl = Logo.startsWith("/") ? `${window.location.origin}${Logo}` : Logo;
          const res = await fetch(logoUrl);
          if (res.ok) {
            const blob = await res.blob();
            const reader = new FileReader();
            base64Logo = await new Promise((resolve) => {
              reader.onloadend = () => resolve(reader.result);
              reader.readAsDataURL(blob);
            });
          }
        } catch (err) {
          console.warn("Could not fetch logo PNG for base64 conversion", err);
        }
      }
      if (format === 'pdf' || format === 'jpg') {
        const processedPages = [];
        for (let i of pagesToProcess) {
          const imgUrl = (viewingVerObj?.clientAnnotations && viewingVerObj.clientAnnotations.length > i && viewingVerObj.clientAnnotations[i])
            ? viewingVerObj.clientAnnotations[i]
            : allLinks[i]?.url;
          if (!imgUrl) continue;
          const pdfImageUrl = resolveAnnotationUrl(imgUrl);
          processedPages.push({
            imageUrl: resolveAnnotationUrl(pdfImageUrl),
            pageIndex: i + 1,
            totalPages: pagesToProcess.length,
            hasBakedFooter: !!(viewingVerObj?.clientAnnotations && viewingVerObj.clientAnnotations.length > i && viewingVerObj.clientAnnotations[i])
          });
        }
        const userDecision = viewingVerObj?.clientDecision || selectedAction || decision;
        const finalSignature = viewingVerObj?.clientName || signature || "";
        const clientNotes = viewingVerObj?.clientNotes || notes || "";
        const pdfData = {
          pages: processedPages,
          document: {
            logoUrl: base64Logo,
            version: viewingVerObj?.versionNumber || 1
          },
          product: {
            jobName: fd?.jobName || "-",
            clientName: fd?.clientName || "-",
            designCode: fd?.designCode || "-",
            date: fd?.date || "-",
            paper: fd?.paper || "-",
            gsm: fd?.gsm || "",
            size: fd?.size || "-"
          },
          routing: {
            front: {
              colors: processColors,
              special: spl.f,
              finishing: { coating: coating.f, lam: lam.f, foil: foil.f, spotUv: (fd?.spotUvFront && fd.spotUvFront !== "NO") ? fd.spotUvFront : null }
            },
            back: {
              colors: insideColors,
              special: spl.b,
              finishing: { coating: coating.b, lam: lam.b, foil: foil.b, spotUv: (fd?.spotUvBack && fd.spotUvBack !== "NO") ? fd.spotUvBack : null }
            }
          },
          postPress: {
            dieCutting: fd?.dieCutting || "NO",
            emboss: fd?.emboss || "NO",
            pasting: fd?.pasting || "NO",
            commonProcesses: (fd?.commonProcesses || [
              { label: "Emboss", value: fd?.emboss || "NO" },
              { label: "Die Cut", value: fd?.dieCutting || "NO" },
              { label: "Pesting", value: fd?.pasting || "NO" }
            ]).filter(proc => {
              const val = String(proc?.value || "").trim().toLowerCase();
              return val !== "" && val !== "no" && val !== "none" && val !== "0" && val !== "false";
            })
          },
          approval: shouldShowClientDecisionDetails ? {
            isApproved: isApprovedDecision(userDecision),
            decision: getOutputDecisionLabel(userDecision),
            authorizedBy: finalSignature,
            notes: clientNotes,
            timestamp: formatDateTimeForDisplay(viewingVerObj?.decisionAt || new Date())
          } : null
        };
        const { renderPdf, ArtworkPDFTemplate } = await loadPdfRenderer();
        const doc = <ArtworkPDFTemplate data={pdfData} />;
        const blob = await renderPdf(doc).toBlob();
        if (format === 'pdf') {
          const url = URL.createObjectURL(blob);
          const link = document.createElement('a');
          link.href = url;
          link.download = `Artwork_V${viewingVerObj?.versionNumber || 1}_Full.pdf`;
          document.body.appendChild(link);
          link.click();
          document.body.removeChild(link);
          URL.revokeObjectURL(url);
          toast.close(loadingToastId);
          toast({ title: "PDF generated successfully", status: "success" });
          return;
        } else {
          // format === 'jpg'
          const arrayBuffer = await blob.arrayBuffer();
          const loadingTask = (await loadPdfjs()).getDocument({
            data: arrayBuffer,
            cMapUrl: PDF_CMAPS,
            cMapPacked: true,
            standardFontDataUrl: PDF_FONTS,
            enableXfa: true
          });
          const pdfDoc = await loadingTask.promise;
          for (let pageNum = 1; pageNum <= pdfDoc.numPages; pageNum++) {
            const page = await pdfDoc.getPage(pageNum);
            const unscaledViewport = page.getViewport({ scale: 1.0 });
            const maxUnscaledDim = Math.max(unscaledViewport.width, unscaledViewport.height) || 1;
            const targetScale = Math.min(6.0, Math.max(2.0, 4096 / maxUnscaledDim));
            const viewport = page.getViewport({ scale: targetScale });
            const canvas = document.createElement('canvas');
            canvas.width = viewport.width;
            canvas.height = viewport.height;
            const ctx = canvas.getContext('2d');
            // High quality rendering settings
            ctx.imageSmoothingEnabled = true;
            ctx.imageSmoothingQuality = 'high';
            ctx.fillStyle = '#ffffff';
            ctx.fillRect(0, 0, canvas.width, canvas.height);
            await page.render({
              canvasContext: ctx,
              viewport: viewport,
              intent: 'print',
              renderInteractiveForms: true
            }).promise;
            const imgData = canvas.toDataURL('image/jpeg', 1.0);
            const link = document.createElement('a');
            const pageNumSuffix = pdfDoc.numPages > 1 ? `_Page_${pageNum}` : '_Full';
            link.download = `Artwork_V${viewingVerObj?.versionNumber || 1}${pageNumSuffix}.jpg`;
            link.href = imgData;
            document.body.appendChild(link);
            link.click();
            document.body.removeChild(link);
          }
          toast.close(loadingToastId);
          toast({ title: "JPG generated successfully", status: "success" });
          return;
        }
      }
      let pdf = null;
      let canvases = [];
      if (format === 'pdf') {
        pdf = new (await loadJsPdf())({ orientation: 'landscape', unit: 'mm', format: 'a4' });
      }
      for (let i of pagesToProcess) {
        const imgUrl = (viewingVerObj?.clientAnnotations && viewingVerObj.clientAnnotations.length > i && viewingVerObj.clientAnnotations[i])
          ? viewingVerObj.clientAnnotations[i]
          : allLinks[i]?.url;
        if (!imgUrl) continue;
        const pdfImageUrl = resolveAnnotationUrl(imgUrl);
        const imageHasBakedFooter = !!(viewingVerObj?.clientAnnotations && viewingVerObj.clientAnnotations.length > i && viewingVerObj.clientAnnotations[i]);
        const userDecision = viewingVerObj?.clientDecision || selectedAction || decision;
        let actionColor = "#FFA800";
        let actionText = "Need Correction";
        let actionIcon = "!";
        if (isApprovedDecision(userDecision)) {
          actionColor = "#059669";
          actionText = "Approved";
          actionIcon = "✓";
        } else if (isRejectedDecision(userDecision)) {
          actionColor = "#DC2626";
          actionText = "Rejected";
          actionIcon = "✕";
        } else if (isCorrectionDecision(userDecision)) {
          actionColor = "#D97706";
          actionText = "Need Correction";
          actionIcon = "!";
        }
        const finalSignature = viewingVerObj?.clientName || signature || "";
        const tempDiv = document.createElement('div');
        tempDiv.style.position = 'absolute';
        tempDiv.style.left = '-9999px';
        tempDiv.style.top = '-9999px';
        tempDiv.style.width = '1280px';
        tempDiv.style.background = '#ffffff';
        tempDiv.innerHTML = `
          <style>
            @import url('https://fonts.googleapis.com/css2?family=Inter:wght@400;600;800;900&display=swap');
            .pdf-export-wrapper { display: flex; align-items: stretch; background-color: #fff; border: 2px solid #1a202c; width: 1280px; font-family: 'Inter', sans-serif; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
            .pdf-export-wrapper * { box-sizing: border-box; }
            .pdf-export-wrapper .image-col { position: relative; width: 1145px; min-height: auto; padding: 6px 6px 60px 6px; display: flex; flex-direction: column; justify-content: space-between; align-items: stretch; background: #fff; }
            .pdf-export-wrapper .image-col.baked-footer { padding-bottom: 0 !important; }
            .pdf-export-wrapper .image-col img { width: 100%; max-height: 1040px; object-fit: contain; object-position: top center; display: block; margin: 0 auto; flex-grow: 1; }
            .pdf-export-wrapper .image-col.baked-footer img { object-position: bottom center; }
            .pdf-export-wrapper .dynamic-html-footer { position: absolute !important; bottom: 0 !important; left: 0 !important; right: 0 !important; width: 100% !important; margin: 0 !important; border: none !important; border-top: 1px solid #202020 !important; border-radius: 0 !important; padding: 12px 16px; background-color: #FFFFFF; display: flex; align-items: center; justify-content: space-between; }
            .pdf-export-wrapper .sidebar-col { width: 135px; border-left: 2px solid #1a202c; display: flex; flex-direction: column; background: #fff; }
            .pdf-export-wrapper .header { display: flex; justify-content: space-between; align-items: center; padding: 8px 6px; border-bottom: 2px solid #1a202c; }
            .pdf-export-wrapper .header h2 { margin: 0; font-size: 13px; font-weight: 700; display: flex; align-items: center; gap: 4px; }
            .pdf-export-wrapper .header .status { text-align: right; }
            .pdf-export-wrapper .header .status-label { font-size: 7px; font-weight: 800; color: #8c9fb1; text-transform: uppercase; letter-spacing: 0.5px; margin-bottom: 2px; }
            .pdf-export-wrapper .header .status-val { font-size: 11px; font-weight: 700; }
            .pdf-export-wrapper .section { padding: 8px 6px; border-bottom: 2px solid #1a202c; }
            .pdf-export-wrapper .section:last-child { border-bottom: none; }
            .pdf-export-wrapper .section-title { font-size: 8px; font-weight: 800; color: #8c9fb1; text-transform: uppercase; letter-spacing: 0.5px; margin-bottom: 8px; }
            .pdf-export-wrapper .label { font-size: 7px; font-weight: 800; color: #8c9fb1; text-transform: uppercase; margin-bottom: 2px; letter-spacing: 0.5px; }
            .pdf-export-wrapper .val { font-size: 10px; font-weight: 700; color: #1a202c; line-height: 1.2; word-break: break-word; }
            .pdf-export-wrapper .grid-row { display: flex; gap: 6px; margin-bottom: 8px; flex-wrap: wrap; }
            .pdf-export-wrapper .grid-row:last-child { margin-bottom: 0; }
            .pdf-export-wrapper .col { flex: 1; min-width: 45%; }
            .pdf-export-wrapper .process-row { display: block; }
            .pdf-export-wrapper .process-col { padding: 8px 6px; border-bottom: 1px solid #1a202c; }
            .pdf-export-wrapper .process-col:last-child { border-bottom: none; }
            .pdf-export-wrapper .color-list { display: block; margin-bottom: 8px; clear: both; }
            .pdf-export-wrapper .color-item { display: inline-block; vertical-align: middle; margin-right: 10px; margin-bottom: 4px; }
            .pdf-export-wrapper .color-box { display: inline-block; vertical-align: middle; width: 10px; height: 10px; border-radius: 2px; margin-right: 4px; }
            .pdf-export-wrapper .color-label { display: inline-block; vertical-align: middle; font-size: 10px; font-weight: 900; line-height: 10px; margin: 0; padding: 0; }
            .pdf-export-wrapper .finishing-row { display: flex; flex-direction: column; margin-bottom: 6px; }
            .pdf-export-wrapper .finishing-label { font-size: 7px; font-weight: 800; color: #8c9fb1; text-transform: uppercase; margin-bottom: 2px; letter-spacing: 0.5px; }
            .pdf-export-wrapper .finishing-val { font-size: 10px; font-weight: 700; color: #1a202c; line-height: 1.2; text-align: left; max-width: 100%; word-break: break-word; }
            .pdf-export-wrapper .post-press-grid { display: flex; gap: 4px; flex-wrap: nowrap; }
            .pdf-export-wrapper .post-press-col { padding: 6px 4px; border-right: 1px solid #1a202c; }
            .pdf-export-wrapper .post-press-col:nth-child(1) { width: 22%; }
            .pdf-export-wrapper .post-press-col:nth-child(2) { width: 43%; }
            .pdf-export-wrapper .post-press-col.post-press-col-last { border-right: none; width: 35%; }
          </style>
          <div class="pdf-export-wrapper" style="display: flex;">
            <div class="image-col ${imageHasBakedFooter ? 'baked-footer' : ''}">
              <img src="${resolveAnnotationUrl(pdfImageUrl)}" id="export-img-loader-${format}-${i}" crossorigin="anonymous" />
              ${!imageHasBakedFooter && userDecision && userDecision !== 'Pending' && urlViewMode !== 'designer' ? `
                <div class="dynamic-html-footer">
                  <div style="display: flex; align-items: center; gap: 15px;">
                    <div style="background-color: ${actionColor}; color: #FFFFFF; font-weight: 800; font-size: 13px; padding: 6px 14px; border-radius: 99px; display: inline-flex; align-items: center; gap: 6px; letter-spacing: 0.5px;">
                      <span style="font-family: Arial, sans-serif; font-size: 14px; font-weight: 900;">${actionIcon}</span>
                      <span>${actionText.toUpperCase()}</span>
                    </div>
                    <div style="color: #64748B; font-weight: 600; font-size: 12px;">
                      ${formatDateTimeForDisplay(viewingVerObj?.decisionAt || new Date())}
                    </div>
                  </div>
                  ${finalSignature ? `
                    <div style="display: flex; align-items: center; gap: 8px; color: #94A3B8; font-size: 12px; font-weight: 600;">
                      <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" style="display: inline-block; vertical-align: middle; margin-right: 4px;"><path d="M12 12c2.21 0 4-1.79 4-4s-1.79-4-4-4-4 1.79-4 4 1.79 4 4 4zm0 2c-2.67 0-8 1.34-8 4v2h16v-2c0-2.66-5.33-4-8-4z"/></svg>
                      <span>${getOutputAuthLabel(userDecision)}: <strong style="color: ${actionColor}; font-size: 13px; font-weight: 800;">${finalSignature.toUpperCase()}</strong></span>
                    </div>
                  ` : ''}
                </div>
              ` : ''}
            </div>
            <div class="sidebar-col">
              <!-- HEADER ROW -->
              <div style="display: flex; justify-content: space-between; align-items: center; padding: 3px 5px; background: #ffffff;">
                <div>
                  <img src="${base64Logo}" alt="Logo" style="height: 16px; display: block;" />
                </div>
                <div style="text-align: right;">
                  <div style="font-size: 7.5px; font-weight: 400; color: #828282; text-transform: uppercase; letter-spacing: 0.5px; margin-bottom: 0;">STATUS</div>
                  <div style="font-size: 11px; font-weight: 700; color: #202020; line-height: 1.1;">
                    ${shouldShowClientDecisionDetails && (viewingVerObj?.clientDecision === 'Approved' || viewingVerObj?.clientDecision === 'Approve' || (selectedViewingVersion === artWork?.currentVersion && decision === 'Approve'))
                      ? "Final Approval"
                      : (viewingVersionLabel ? `Version ${viewingVersionLabel.replace('V', '')}` : `Version ${artWork?.currentVersion || 1}`)}
                  </div>
                </div>
              </div>
              <!-- 2px Major Divider -->
              <div style="height: 2px; background: #202020; width: 100%;"></div>
              <!-- JOB INFO BLOCK -->
              <div style="background: #ffffff;">
                <!-- Product -->
                <div style="display: flex; align-items: stretch;">
                  <div style="width: 32px; min-width: 32px; padding: 1.5px 2px; border-right: 1px solid #202020; border-bottom: 1px dashed #B0B0B0; background: #ffffff;">
                    <span style="font-size: 8.5px; font-weight: 400; color: #828282; white-space: nowrap;">Product</span>
                  </div>
                  <div style="padding: 1.5px 3px; flex: 1; border-bottom: 1px dashed #B0B0B0;">
                    <span style="font-size: 9.5px; font-weight: 700; color: #202020; word-break: break-all; overflow-wrap: anywhere;">${fd?.jobName || "-"}</span>
                  </div>
                </div>
                <!-- Client -->
                <div style="display: flex; align-items: stretch;">
                  <div style="width: 32px; min-width: 32px; padding: 1.5px 2px; border-right: 1px solid #202020; border-bottom: 1px dashed #B0B0B0; background: #ffffff;">
                    <span style="font-size: 8.5px; font-weight: 400; color: #828282; white-space: nowrap;">Client</span>
                  </div>
                  <div style="padding: 1.5px 3px; flex: 1; border-bottom: 1px dashed #B0B0B0;">
                    <span style="font-size: 9.5px; font-weight: 700; color: #202020; word-break: break-word;">${fd?.clientName || "-"}</span>
                  </div>
                </div>
                <!-- Date -->
                <div style="display: flex; align-items: stretch;">
                  <div style="width: 32px; min-width: 32px; padding: 1.5px 2px; border-right: 1px solid #202020; border-bottom: 1px dashed #B0B0B0; background: #ffffff;">
                    <span style="font-size: 8.5px; font-weight: 400; color: #828282; white-space: nowrap;">Date</span>
                  </div>
                  <div style="padding: 1.5px 3px; flex: 1; border-bottom: 1px dashed #B0B0B0;">
                    <span style="font-size: 9.5px; font-weight: 700; color: #202020;">${fd?.date || "-"}</span>
                  </div>
                </div>
                <!-- Size -->
                <div style="display: flex; align-items: stretch;">
                  <div style="width: 32px; min-width: 32px; padding: 1.5px 2px; border-right: 1px solid #202020; border-bottom: 1px dashed #B0B0B0; background: #ffffff;">
                    <span style="font-size: 8.5px; font-weight: 400; color: #828282; white-space: nowrap;">Size</span>
                  </div>
                  <div style="padding: 1.5px 3px; flex: 1; border-bottom: 1px dashed #B0B0B0;">
                    <span style="font-size: 9.5px; font-weight: 700; color: #202020;">${fd?.size ? `${fd.size} MM` : "-"}</span>
                  </div>
                </div>
                <!-- Artwork No. -->
                <div style="display: flex; align-items: stretch;">
                  <div style="width: 48px; min-width: 48px; padding: 1.5px 2px; border-right: 1px solid #202020; border-bottom: 1px dashed #B0B0B0; background: #ffffff;">
                    <span style="font-size: 8.5px; font-weight: 400; color: #828282; white-space: nowrap;">Artwork No.</span>
                  </div>
                  <div style="padding: 1.5px 3px; flex: 1; border-bottom: 1px dashed #B0B0B0;">
                    <span style="font-size: 9.5px; font-weight: 700; color: #202020;">${fd?.designCode || "-"}</span>
                  </div>
                </div>
                <!-- Paper & GSM -->
                <div style="display: flex; align-items: stretch;">
                  <div style="width: 48px; min-width: 48px; padding: 1.5px 2px; border-right: 1px solid #202020; background: #ffffff;">
                    <span style="font-size: 8.5px; font-weight: 400; color: #828282; white-space: nowrap;">Paper & GSM</span>
                  </div>
                  <div style="padding: 1.5px 3px; flex: 1;">
                    <span style="font-size: 9.5px; font-weight: 700; color: #202020;">${fd?.paper || "-"} ${fd?.gsm || ""}</span>
                  </div>
                </div>
              </div>
              <!-- 2px Major Divider -->
              <div style="height: 2px; background: #202020; width: 100%;"></div>
              <!-- FRONT PROCESS BLOCK -->
              ${hasFrontData ? `
                <div style="background: #ffffff;">
                  <div style="padding: 3px 5px; border-bottom: 1px dashed #B0B0B0;">
                    <span style="font-size: 10px; font-weight: 800; color: #202020; text-transform: uppercase; letter-spacing: 0.5px;">FRONT PROCESS</span>
                  </div>
                  <!-- Printing -->
                  <div style="display: flex; border-bottom: 1px dashed #B0B0B0; align-items: stretch;">
                    <div style="width: 32px; min-width: 32px; padding: 1.5px 2px; border-right: 1px solid #202020; background: #ffffff;">
                      <span style="font-size: 8.5px; font-weight: 400; color: #828282; white-space: nowrap;">Printing</span>
                    </div>
                    <div style="padding: 1.5px 3px; flex: 1;">
                      <div style="display: flex; flex-wrap: wrap; align-items: center; gap: 3px;">
                        ${processColors.map(c => {
                          const labelUpper = (c.label || "").toUpperCase();
                          const cmykColors = { C: "#00AEEF", M: "#EE1897", Y: "#FFF200", K: "#202020" };
                          const bgCol = cmykColors[labelUpper] || c.color || "#202020";
                          if (labelUpper.length > 1) {
                            return `<span style="padding: 1px 4px; border-radius: 3px; background: ${bgCol}; color: #ffffff; font-size: 8px; font-weight: 700;">${labelUpper}</span>`;
                          }
                          return `<span style="width: 13px; height: 13px; border-radius: 50%; background: ${bgCol}; color: #ffffff; font-size: 8px; font-weight: 700; display: inline-flex; align-items: center; justify-content: center;">${labelUpper}</span>`;
                        }).join('')}
                      </div>
                      ${spl.f !== "None" ? `<div style="font-size: 9.5px; font-weight: 700; color: #202020; margin-top: 2px;">+ ${spl.f}</div>` : ''}
                    </div>
                  </div>
                  <!-- Coating -->
                  ${coating.f !== "None" ? `
                    <div style="display: flex; border-bottom: 1px dashed #B0B0B0; align-items: stretch;">
                      <div style="width: 48px; min-width: 48px; padding: 1.5px 2px; border-right: 1px solid #202020; background: #ffffff;">
                        <span style="font-size: 8.5px; font-weight: 400; color: #828282; white-space: nowrap;">Coating</span>
                      </div>
                      <div style="padding: 1.5px 3px; flex: 1;">
                        <span style="font-size: 9.5px; font-weight: 700; color: #202020;">${coating.f}</span>
                      </div>
                    </div>
                  ` : ''}
                  <!-- Lamination -->
                  ${lam.f !== "None" ? `
                    <div style="display: flex; border-bottom: 1px dashed #B0B0B0; align-items: stretch;">
                      <div style="width: 48px; min-width: 48px; padding: 1.5px 2px; border-right: 1px solid #202020; background: #ffffff;">
                        <span style="font-size: 8.5px; font-weight: 400; color: #828282; white-space: nowrap;">Lamination</span>
                      </div>
                      <div style="padding: 1.5px 3px; flex: 1;">
                        <span style="font-size: 9.5px; font-weight: 700; color: #202020;">${lam.f}</span>
                      </div>
                    </div>
                  ` : ''}
                  <!-- Foil Stamping -->
                  ${foil.f !== "None" ? `
                    <div style="display: flex; border-bottom: 1px dashed #B0B0B0; align-items: stretch;">
                      <div style="width: 48px; min-width: 48px; padding: 1.5px 2px; border-right: 1px solid #202020; background: #ffffff;">
                        <span style="font-size: 8.5px; font-weight: 400; color: #828282; white-space: nowrap;">Foil Stamping</span>
                      </div>
                      <div style="padding: 1.5px 3px; flex: 1;">
                        <span style="font-size: 9.5px; font-weight: 700; color: #202020;">${foil.f}</span>
                      </div>
                    </div>
                  ` : ''}
                  <!-- Spot UV -->
                  ${(fd?.spotUvFront && fd.spotUvFront !== "NO") ? `
                    <div style="display: flex; align-items: stretch;">
                      <div style="width: 48px; min-width: 48px; padding: 1.5px 2px; border-right: 1px solid #202020; background: #ffffff;">
                        <span style="font-size: 8.5px; font-weight: 400; color: #828282; white-space: nowrap;">Spot UV</span>
                      </div>
                      <div style="padding: 1.5px 3px; flex: 1;">
                        <span style="font-size: 9.5px; font-weight: 700; color: #202020;">${fd.spotUvFront}</span>
                      </div>
                    </div>
                  ` : ''}
                  <div style="height: 2px; background: #202020; width: 100%;"></div>
                </div>
              ` : ''}
              <!-- BACK PROCESS BLOCK -->
              ${hasBackData ? `
                <div style="background: #ffffff;">
                  <div style="padding: 3px 5px; border-bottom: 1px dashed #B0B0B0;">
                    <span style="font-size: 10px; font-weight: 800; color: #202020; text-transform: uppercase; letter-spacing: 0.5px;">BACK PROCESS</span>
                  </div>
                  <!-- Printing -->
                  <div style="display: flex; border-bottom: 1px dashed #B0B0B0; align-items: stretch;">
                    <div style="width: 32px; min-width: 32px; padding: 1.5px 2px; border-right: 1px solid #202020; background: #ffffff;">
                      <span style="font-size: 8.5px; font-weight: 400; color: #828282; white-space: nowrap;">Printing</span>
                    </div>
                    <div style="padding: 1.5px 3px; flex: 1;">
                      <div style="display: flex; flex-wrap: wrap; align-items: center; gap: 3px;">
                        ${insideColors.map(c => {
                          const labelUpper = (c.label || "").toUpperCase();
                          const cmykColors = { C: "#00AEEF", M: "#EE1897", Y: "#FFF200", K: "#202020" };
                          const bgCol = cmykColors[labelUpper] || c.color || "#202020";
                          if (labelUpper.length > 1) {
                            return `<span style="padding: 1px 4px; border-radius: 3px; background: ${bgCol}; color: #ffffff; font-size: 8px; font-weight: 700;">${labelUpper}</span>`;
                          }
                          return `<span style="width: 13px; height: 13px; border-radius: 50%; background: ${bgCol}; color: #ffffff; font-size: 8px; font-weight: 700; display: inline-flex; align-items: center; justify-content: center;">${labelUpper}</span>`;
                        }).join('')}
                      </div>
                      ${spl.b !== "None" ? `<div style="font-size: 9.5px; font-weight: 700; color: #202020; margin-top: 2px;">+ ${spl.b}</div>` : ''}
                    </div>
                  </div>
                  <!-- Coating -->
                  ${coating.b !== "None" ? `
                    <div style="display: flex; border-bottom: 1px dashed #B0B0B0; align-items: stretch;">
                      <div style="width: 48px; min-width: 48px; padding: 1.5px 2px; border-right: 1px solid #202020; background: #ffffff;">
                        <span style="font-size: 8.5px; font-weight: 400; color: #828282; white-space: nowrap;">Coating</span>
                      </div>
                      <div style="padding: 1.5px 3px; flex: 1;">
                        <span style="font-size: 9.5px; font-weight: 700; color: #202020;">${coating.b}</span>
                      </div>
                    </div>
                  ` : ''}
                  <!-- Lamination -->
                  ${lam.b !== "None" ? `
                    <div style="display: flex; border-bottom: 1px dashed #B0B0B0; align-items: stretch;">
                      <div style="width: 48px; min-width: 48px; padding: 1.5px 2px; border-right: 1px solid #202020; background: #ffffff;">
                        <span style="font-size: 8.5px; font-weight: 400; color: #828282; white-space: nowrap;">Lamination</span>
                      </div>
                      <div style="padding: 1.5px 3px; flex: 1;">
                        <span style="font-size: 9.5px; font-weight: 700; color: #202020;">${lam.b}</span>
                      </div>
                    </div>
                  ` : ''}
                  <!-- Foil Stamping -->
                  ${foil.b !== "None" ? `
                    <div style="display: flex; border-bottom: 1px dashed #B0B0B0; align-items: stretch;">
                      <div style="width: 48px; min-width: 48px; padding: 1.5px 2px; border-right: 1px solid #202020; background: #ffffff;">
                        <span style="font-size: 8.5px; font-weight: 400; color: #828282; white-space: nowrap;">Foil Stamping</span>
                      </div>
                      <div style="padding: 1.5px 3px; flex: 1;">
                        <span style="font-size: 9.5px; font-weight: 700; color: #202020;">${foil.b}</span>
                      </div>
                    </div>
                  ` : ''}
                  <!-- Spot UV -->
                  ${(fd?.spotUvBack && fd.spotUvBack !== "NO") ? `
                    <div style="display: flex; align-items: stretch;">
                      <div style="width: 48px; min-width: 48px; padding: 1.5px 2px; border-right: 1px solid #202020; background: #ffffff;">
                        <span style="font-size: 8.5px; font-weight: 400; color: #828282; white-space: nowrap;">Spot UV</span>
                      </div>
                      <div style="padding: 1.5px 3px; flex: 1;">
                        <span style="font-size: 9.5px; font-weight: 700; color: #202020;">${fd.spotUvBack}</span>
                      </div>
                    </div>
                  ` : ''}
                  <div style="height: 2px; background: #202020; width: 100%;"></div>
                </div>
              ` : ''}
              <!-- COMMON PROCESS BLOCK -->
              ${(() => {
                const activeProcesses = (fd?.commonProcesses || [
                  { label: "Emboss", value: fd?.emboss || "NO" },
                  { label: "Die Cut", value: fd?.dieCutting || "NO" },
                  { label: "Pesting", value: fd?.pasting || "NO" }
                ]).filter(proc => {
                  const val = String(proc?.value || "").trim().toLowerCase();
                  return val !== "" && val !== "no" && val !== "none" && val !== "0" && val !== "false";
                });
                if (activeProcesses.length === 0) return '';
                return `
                  <div style="background: #ffffff;">
                    <div style="padding: 3px 5px; border-bottom: 1px dashed #B0B0B0;">
                      <span style="font-size: 10px; font-weight: 800; color: #202020; text-transform: uppercase; letter-spacing: 0.5px;">COMMON PROCESS</span>
                    </div>
                    ${activeProcesses.map((proc, pIdx, arr) => `
                      <div style="display: flex; ${pIdx < arr.length - 1 ? 'border-bottom: 1px dashed #B0B0B0;' : ''} align-items: stretch;">
                        <div style="width: 36px; min-width: 36px; padding: 1.5px 2px; border-right: 1px solid #202020; background: #ffffff;">
                          <span style="font-size: 8.5px; font-weight: 400; color: #828282; white-space: nowrap;">${proc.label}</span>
                        </div>
                        <div style="padding: 1.5px 3px; flex: 1;">
                          <span style="font-size: 9.5px; font-weight: 700; color: #202020;">${proc.value}</span>
                        </div>
                      </div>
                    `).join('')}
                  </div>
                  <div style="height: 2px; background: #202020; width: 100%;"></div>
                `;
              })()}
              <!-- DECISION / NOTES FOOTER -->
              ${shouldShowClientDecisionDetails ? `
                <div style="padding: 4px 6px; background: #ffffff;">
                  <div style="font-size: 8px; font-weight: 800; color: #828282; text-transform: uppercase; letter-spacing: 0.5px; margin-bottom: 1px;">DECISION</div>
                  <div style="font-size: 10.5px; font-weight: 800; color: ${actionColor}; text-transform: uppercase;">
                    ${getOutputDecisionLabel(viewingVerObj?.clientDecision || selectedAction || decision).toUpperCase()}
                  </div>
                  ${(viewingVerObj?.clientNotes || notes) ? `
                    <div style="font-size: 8px; font-weight: 800; color: #828282; text-transform: uppercase; letter-spacing: 0.5px; margin-top: 4px; margin-bottom: 1px;">NOTES</div>
                    <div style="font-size: 9px; font-weight: 700; color: #202020; line-height: 1.25; word-break: break-word;">
                      ${viewingVerObj?.clientNotes || notes}
                    </div>
                  ` : ''}
                </div>
              ` : ''}
            </div>
          </div>
         
        `;
        document.body.appendChild(tempDiv);
        await new Promise((resolve, reject) => {
          const img = document.getElementById(`export-img-loader-${format}-${i}`);
          img.onload = async () => {
            try {
              await new Promise(res => setTimeout(res, 500));
              const captureHeight = tempDiv.scrollHeight;
              const canvas = await (await loadHtml2canvas())(tempDiv, {
                scale: 6,
                useCORS: true,
                allowTaint: true,
                logging: false,
                width: 1280,
                height: captureHeight,
                windowWidth: 1280,
                windowHeight: captureHeight
              });
              if (format === 'jpg') {
                canvases.push(canvas);
              } else if (pdf) {
                const imgData = canvas.toDataURL('image/jpeg', 1.0);
                if (i > 0) pdf.addPage();
                const pdfPageWidth = pdf.internal.pageSize.getWidth();
                const pdfPageHeight = pdf.internal.pageSize.getHeight();
                let drawWidth = pdfPageWidth;
                let drawHeight = (canvas.height * drawWidth) / canvas.width;
                if (drawHeight > pdfPageHeight) {
                  drawHeight = pdfPageHeight;
                  drawWidth = (canvas.width * drawHeight) / canvas.height;
                }
                const xOffset = (pdfPageWidth - drawWidth) / 2;
                const yOffset = (pdfPageHeight - drawHeight) / 2;
                pdf.addImage(imgData, 'JPEG', xOffset, yOffset, drawWidth, drawHeight);
              }
              document.body.removeChild(tempDiv);
              resolve();
            } catch (err) {
              if (document.body.contains(tempDiv)) document.body.removeChild(tempDiv);
              reject(err);
            }
          };
          img.onerror = () => {
            if (document.body.contains(tempDiv)) document.body.removeChild(tempDiv);
            reject(new Error(`Failed to load image for page ${i + 1}`));
          };
        });
      }
      if (format === 'pdf' && pdf) {
        pdf.save(`Artwork_V${viewingVerObj?.versionNumber}_Full.pdf`);
      } else if (format === 'jpg' && canvases.length > 0) {
        if (canvases.length === 1) {
          const imgData = canvases[0].toDataURL('image/jpeg', 1.0);
          const link = document.createElement('a');
          const pageNumSuffix = pageIndex !== undefined ? `_Page_${pageIndex + 1}` : '_Full';
          link.download = `Artwork_V${viewingVerObj?.versionNumber}${pageNumSuffix}.jpg`;
          link.href = imgData;
          document.body.appendChild(link);
          link.click();
          document.body.removeChild(link);
        } else {
          canvases.forEach((c, index) => {
            const imgData = c.toDataURL('image/jpeg', 1.0);
            const link = document.createElement('a');
            link.download = `Artwork_V${viewingVerObj?.versionNumber}_Page_${index + 1}.jpg`;
            link.href = imgData;
            document.body.appendChild(link);
            link.click();
            document.body.removeChild(link);
          });
        }
      }
      toast.close(loadingToastId);
      toast({ title: `${format.toUpperCase()} generated successfully`, status: "success" });
    } catch (err) {
      console.error(err);
      toast.close(loadingToastId);
      toast({ title: `Failed to generate ${format.toUpperCase()}`, status: "error" });
    }
  };
  return (
    <Flex ref={fullscreenContainerRef} direction="column" h={{ base: "auto", xl: "100vh" }} minH="100vh" w="100vw" overflow={{ base: "auto", xl: "hidden" }} bg="white" fontFamily="'Inter', sans-serif">
      <Helmet>
        <title>Artwork Approval | ParthOffset</title>
        <meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no" />
        <link href="https://fonts.googleapis.com/css2?family=Inter:wght@300;400;500;600;700;800&display=swap" rel="stylesheet" />
      </Helmet>
      {/* Header */}
      <Flex as="header" bg="white" borderBottom="1px solid" borderColor="gray.200" h={{ base: "auto", md: "45px" }} py={{ base: 1, md: 0 }} px={{ base: 2, md: 4 }} align="center" justify="space-between" shrink={0} zIndex={100} direction={{ base: "row", md: "row" }} flexWrap="wrap" gap={1}>
        <HStack spacing={{ base: 2, md: 6 }}>
          <Image src={Logo} h={{ base: "16px", md: "24px" }} alt="ParthOffset Logo" />
          {/* The markup tools: only once the client asks for changes (or rejects), so the page opens on the design itself (owner 2026-11-09, e2e/artwork-client.spec.js) */}
          <HStack
            visibility={isStaticView || !["Need Correction", "Reject"].includes(selectedAction) ? "hidden" : "visible"}
            pointerEvents={isStaticView || !["Need Correction", "Reject"].includes(selectedAction) ? "none" : "auto"}
            data-testid="markup-tools"
            justify={{ base: "flex-start", md: "center" }}
            spacing={1}
            shrink={0}
            zIndex={50}
            overflowX="auto"
            css={{
              "&::-webkit-scrollbar": { height: "0px", display: "none" },
              msOverflowStyle: "none",
              scrollbarWidth: "none"
            }}
          >
            <Popover placement="bottom" closeOnBlur={true}>
              <PopoverTrigger>
                <Box display="inline-block">
                  <Tooltip label="Draw Freehand">
                    <Button size={{ base: "xs", md: "sm" }} px={2} shadow={tool === "pen" ? "sm" : "none"} variant={tool === "pen" ? "solid" : "ghost"} colorScheme={tool === "pen" ? getToolColorScheme() : "gray"} onClick={() => { if (tool !== "pen") selectTool("pen"); }}>
                      <HStack spacing={1}>
                        <FaPen size={10} />
                        <FaChevronDown size={8} />
                      </HStack>
                    </Button>
                  </Tooltip>
                </Box>
              </PopoverTrigger>
              <PopoverContent w="280px" bg="#2d2d2d" borderColor="#404040" color="white" shadow="xl" zIndex={2000}>
                <PopoverArrow bg="#2d2d2d" />
                <PopoverBody p={1}>
                  {renderColorSizePicker('pen')}
                </PopoverBody>
              </PopoverContent>
            </Popover>
            <Popover placement="bottom" closeOnBlur={true}>
              <PopoverTrigger>
                <Box display="inline-block">
                  <Tooltip label="Highlighter">
                    <Button size={{ base: "xs", md: "sm" }} px={2} shadow={tool === "highlighter" ? "sm" : "none"} variant={tool === "highlighter" ? "solid" : "ghost"} colorScheme={tool === "highlighter" ? getToolColorScheme() : "gray"} onClick={() => { if (tool !== "highlighter") selectTool("highlighter"); if (!HIGHLIGHTER_COLORS.includes(brushColor)) setBrushColor(HIGHLIGHTER_COLORS[0]); }}>
                      <HStack spacing={1}>
                        <FaHighlighter size={10} />
                        <FaChevronDown size={8} />
                      </HStack>
                    </Button>
                  </Tooltip>
                </Box>
              </PopoverTrigger>
              <PopoverContent w="280px" bg="#2d2d2d" borderColor="#404040" color="white" shadow="xl" zIndex={2000}>
                <PopoverArrow bg="#2d2d2d" />
                <PopoverBody p={1}>
                  {renderColorSizePicker('highlighter')}
                </PopoverBody>
              </PopoverContent>
            </Popover>
            <ButtonGroup isAttached size={{ base: "xs", md: "sm" }} variant={["rectangle", "circle"].includes(tool) ? "solid" : "ghost"} colorScheme={["rectangle", "circle"].includes(tool) ? getToolColorScheme() : "gray"}>
              <Popover placement="bottom" closeOnBlur={true}>
                <PopoverTrigger>
                  <Button
                    px={{ base: 1, md: 2 }}
                    w={{ base: "95px", md: "125px" }}
                    shadow={["rectangle", "circle"].includes(tool) ? "sm" : "none"}
                    leftIcon={tool === "circle" ? <FaRegCircle size={10} /> : (tool === "rectangle" ? <FaSquare size={10} /> : <FaShapes size={10} />)}
                    rightIcon={<FaChevronDown size={8} />}
                    onClick={() => {
                      if (!["rectangle", "circle"].includes(tool)) {
                        selectTool("rectangle");
                      }
                    }}
                  >
                    {tool === "circle" ? "Circle" : (tool === "rectangle" ? "Rectangle" : "Shapes")}
                  </Button>
                </PopoverTrigger>
                <PopoverContent w="280px" bg="#2d2d2d" borderColor="#404040" color="white" shadow="xl" zIndex={2000}>
                  <PopoverArrow bg="#2d2d2d" />
                  <PopoverBody p={1} display="flex" flexDirection="column" gap={2}>
                    <Box display="flex" gap={2} p={2} borderBottom="1px solid #404040">
                      <Button flex={1} size="sm" colorScheme={tool === "rectangle" ? getToolColorScheme() : "whiteAlpha"} variant={tool === "rectangle" ? "solid" : "ghost"} onClick={() => { if (tool !== "rectangle") selectTool("rectangle"); }} leftIcon={<FaSquare />}>Rectangle</Button>
                      <Button flex={1} size="sm" colorScheme={tool === "circle" ? getToolColorScheme() : "whiteAlpha"} variant={tool === "circle" ? "solid" : "ghost"} onClick={() => { if (tool !== "circle") selectTool("circle"); }} leftIcon={<FaRegCircle />}>Circle</Button>
                    </Box>
                    {renderColorSizePicker('shapes')}
                  </PopoverBody>
                </PopoverContent>
              </Popover>
            </ButtonGroup>
            <Popover placement="bottom" closeOnBlur={true}>
              <PopoverTrigger>
                <Box display="inline-block">
                  <Tooltip label="Add Text Note">
                    <Button size={{ base: "xs", md: "sm" }} px={2} shadow={tool === "text" ? "sm" : "none"} variant={tool === "text" ? "solid" : "ghost"} colorScheme={tool === "text" ? getToolColorScheme() : "gray"} onClick={() => { if (tool !== "text") selectTool("text"); }}>
                      <HStack spacing={1}>
                        <FaFont size={10} />
                        <FaChevronDown size={8} />
                      </HStack>
                    </Button>
                  </Tooltip>
                </Box>
              </PopoverTrigger>
              <PopoverContent w="280px" bg="#2d2d2d" borderColor="#404040" color="white" shadow="xl" zIndex={2000}>
                <PopoverArrow bg="#2d2d2d" />
                <PopoverBody p={1}>
                  {renderColorSizePicker('text')}
                </PopoverBody>
              </PopoverContent>
            </Popover>
            <Tooltip label="Eraser">
              <IconButton
                aria-label="Eraser Tool"
                icon={<FaEraser size={10} />}
                size={{ base: "xs", md: "sm" }}
                variant={tool === "eraser" ? "solid" : "ghost"}
                colorScheme={tool === "eraser" ? "blue" : "gray"}
                onClick={() => selectTool("eraser")}
                shadow={tool === "eraser" ? "sm" : "none"}
              />
            </Tooltip>
            <Tooltip label="Undo (Ctrl+Z)">
              <IconButton
                aria-label="Undo"
                icon={<FaUndo />}
                size={{ base: "xs", md: "sm" }}
                variant="ghost"
                onClick={handleUndo}
                isDisabled={history.length === 0}
              />
            </Tooltip>
            <Tooltip label="Clear All">
              <IconButton
                aria-label="Clear All"
                icon={<FiTrash2 />}
                size={{ base: "xs", md: "sm" }}
                variant="ghost"
                colorScheme="red"
                onClick={clearCanvas}
              />
            </Tooltip>
          </HStack>
          {/* View Controls (Always Visible) */}
          <HStack spacing={1} bg="gray.100" p={0.5} borderRadius="md" border="1px solid" borderColor="gray.200">
            <Tooltip label="Zoom Out (Ctrl -)">
              <IconButton
                aria-label="Zoom Out"
                icon={<FaSearchMinus size={12} />}
                size="xs"
                variant="ghost"
                colorScheme="gray"
                onClick={() => setZoom(prev => Math.max(0.25, prev - 0.25))}
                isDisabled={zoom <= 0.25}
              />
            </Tooltip>
            <Tooltip label="Zoom In (Ctrl +)">
              <IconButton
                aria-label="Zoom In"
                icon={<FaSearchPlus size={12} />}
                size="xs"
                variant="ghost"
                colorScheme="gray"
                onClick={() => setZoom(prev => Math.min(8, prev + 0.25))}
                isDisabled={zoom >= 8}
              />
            </Tooltip>
            <Box position="relative">
              <select
                value={zoom}
                onChange={(e) => setZoom(parseFloat(e.target.value))}
                style={{
                  fontSize: '11px',
                  padding: '2px 14px 2px 4px',
                  border: '1px solid #cbd5e1',
                  borderRadius: '4px',
                  backgroundColor: 'white',
                  cursor: 'pointer',
                  outline: 'none',
                  appearance: 'none',
                  fontWeight: '600',
                  color: '#475569',
                  width: '60px'
                }}
              >
                <option value={0.25}>25%</option>
                <option value={0.5}>50%</option>
                <option value={1}>100%</option>
                <option value={1.25}>125%</option>
                <option value={1.5}>150%</option>
                <option value={2}>200%</option>
                <option value={3}>300%</option>
                <option value={4}>400%</option>
                <option value={8}>800%</option>
                {![0.25, 0.5, 1, 1.25, 1.5, 2, 3, 4, 8].includes(zoom) && (
                  <option value={zoom} hidden>{Math.round(zoom * 100)}%</option>
                )}
              </select>
              <FaChevronDown size={8} color="#94a3b8" style={{ position: 'absolute', right: '6px', top: '50%', transform: 'translateY(-50%)', pointerEvents: 'none' }} />
            </Box>
            <Divider orientation="vertical" h="16px" borderColor="gray.300" />
            <Tooltip label={isFullscreen ? "Exit Fullscreen" : "Fullscreen"}>
              <IconButton
                aria-label="Fullscreen"
                icon={<FaExpand size={12} />}
                size="xs"
                variant="ghost"
                colorScheme="gray"
                onClick={toggleFullScreen}
              />
            </Tooltip>
          </HStack>
        </HStack>
        <HStack spacing={4}>
          <VStack align="end" spacing={0} display={{ base: "none", md: "flex" }}>
            <Text fontSize="10px" fontWeight="bold" color="gray.400">ARTWORK ID</Text>
            <Text fontSize="xs" fontWeight="600" color="gray.700">{artWork.artWorkNumber}</Text>
          </VStack>
          {/* Version Tabs Always Shown */ true && (
            <HStack
              spacing={1}
              overflowX="auto"
              maxW="300px"
              cursor="grab"
              css={{ '&::-webkit-scrollbar': { display: 'none' }, scrollbarWidth: 'none' }}
              onWheel={(e) => {
                if (e.deltaY !== 0) {
                  e.currentTarget.scrollLeft += e.deltaY;
                }
              }}
              onMouseDown={(e) => {
                const el = e.currentTarget;
                el.dataset.isDown = 'true';
                el.dataset.startX = String(e.pageX - el.offsetLeft);
                el.dataset.scrollLeft = String(el.scrollLeft);
                el.dataset.hasMoved = 'false';
                el.style.cursor = 'grabbing';
              }}
              onMouseLeave={(e) => {
                const el = e.currentTarget;
                el.dataset.isDown = 'false';
                el.style.cursor = 'grab';
              }}
              onMouseUp={(e) => {
                const el = e.currentTarget;
                el.dataset.isDown = 'false';
                el.style.cursor = 'grab';
              }}
              onMouseMove={(e) => {
                const el = e.currentTarget;
                if (el.dataset.isDown !== 'true') return;
                e.preventDefault();
                const x = e.pageX - el.offsetLeft;
                const startX = parseFloat(el.dataset.startX || '0');
                const scrollLeftStart = parseFloat(el.dataset.scrollLeft || '0');
                const walk = (x - startX) * 1.5;
                if (Math.abs(walk) > 5) {
                  el.dataset.hasMoved = 'true';
                }
                el.scrollLeft = scrollLeftStart - walk;
              }}
              onClickCapture={(e) => {
                const el = e.currentTarget;
                if (el.dataset.hasMoved === 'true') {
                  e.stopPropagation();
                  e.preventDefault();
                  el.dataset.hasMoved = 'false';
                }
              }}
            >
              {Array.from(new Map((artWork.versions || []).map(v => [v.versionNumber, v])).values())
                .map(v => {
                  const isSelected = selectedViewingVersion === v.versionNumber;
                  const isApprove = isApprovedDecision(v.clientDecision);
                  const isReject = isRejectedDecision(v.clientDecision);
                  const isCorrection = isCorrectionDecision(v.clientDecision);
                  let cScheme = "gray";
                  if (isApprove) cScheme = "green";
                  else if (isReject) cScheme = "red";
                  else if (isCorrection) cScheme = "orange";
                  else if (isSelected) cScheme = "blue";
                  return (
                    <Tooltip key={v.versionNumber} label={v.clientDecision && v.clientDecision !== "Pending" ? `Decision: ${getOutputDecisionLabel(v.clientDecision)}` : "Pending"}>
                      <Button
                        id={`version-button-${v.versionNumber}`}
                        size="xs"
                        w="58px"
                        px={0}
                        flexShrink={0}
                        colorScheme={cScheme}
                        variant={isSelected ? "solid" : "outline"}
                        onClick={() => applyVersionView(v.versionNumber, 0, v._id)}
                      >
                        <HStack spacing={1} justify="center" align="center" h="100%" w="100%">
                          <Text as="span" fontSize="10px" fontWeight="bold">V{v.versionNumber}</Text>
                          {(isApprove || isReject || isCorrection) && (
                            <Box as="span" display="inline-flex" alignItems="center">
                              {isApprove ? <FaCheckCircle size={10} /> : isReject ? <FaTimesCircle size={10} /> : <FaExclamationCircle size={10} />}
                            </Box>
                          )}
                        </HStack>
                      </Button>
                    </Tooltip>
                  );
                })}
            </HStack>
          )}
          <HStack spacing={1} flexShrink={0}>
            <Badge
              colorScheme="blue"
              variant="solid"
              px={1.5}
              py={0.5}
              borderRadius="md"
              fontSize="9px"
              minW="38px"
              textAlign="center"
              display="inline-flex"
              alignItems="center"
              justifyContent="center"
              flexShrink={0}
            >
              {currentIndex + 1}/{allLinks.length}
            </Badge>
            <Badge
              colorScheme="orange"
              variant="subtle"
              px={1.5}
              py={0.5}
              borderRadius="md"
              fontSize="9px"
              minW="30px"
              textAlign="center"
              display="inline-flex"
              alignItems="center"
              justifyContent="center"
              flexShrink={0}
            >
              {viewingVersionLabel || `V${artWork.currentVersion}`}
            </Badge>
          </HStack>
        </HStack>
      </Flex>
      <Flex flex={1} overflow={{ base: "visible", xl: "hidden" }} direction={{ base: "column", xl: "row" }} bg={isFullscreen ? "gray.50" : "transparent"}>
        {/* Main Artwork Preview Area */}
        <Box flex={{ base: "none", xl: 1 }} h={{ base: "60vh", md: "70vh", xl: "auto" }} position="relative" display="flex" flexDirection="column" bg="#f1f5f9" overflow="hidden">
          <Flex direction="column" h="100%">
            {/* Toolbar moved to Header */}
            {/* Navigation Buttons Overlay (Fixed position relative to viewer container) */}
            {allLinks && allLinks.length > 1 && (
              <>
                <IconButton
                  aria-label="Previous Page"
                  icon={<FaChevronLeft />}
                  position="absolute"
                  left={4}
                  top="50%"
                  transform="translateY(-50%)"
                  zIndex={100}
                  bg="whiteAlpha.900"
                  color="black"
                  _hover={{ bg: 'white', transform: 'translateY(-50%) scale(1.1)' }}
                  shadow="lg"
                  borderRadius="full"
                  size="lg"
                  onClick={handlePrev}
                  isDisabled={currentIndex === 0}
                />
                <IconButton
                  aria-label="Next Page"
                  icon={<FaChevronRight />}
                  position="absolute"
                  right={4}
                  top="50%"
                  transform="translateY(-50%)"
                  zIndex={100}
                  bg="whiteAlpha.900"
                  color="black"
                  _hover={{ bg: 'white', transform: 'translateY(-50%) scale(1.1)' }}
                  shadow="lg"
                  borderRadius="full"
                  size="lg"
                  onClick={handleNext}
                  isDisabled={currentIndex === allLinks.length - 1}
                />
              </>
            )}
            {/* Main Preview Container */}
            <div
              ref={containerRef}
              style={{
                position: 'relative',
                width: '100%',
                flex: 1,
                backgroundColor: '#f8fafc',
                overflowX: 'auto',
                overflowY: 'auto',
                display: 'flex',
                flexDirection: 'column',
                zIndex: 1,
                userSelect: 'none',
                WebkitUserSelect: 'none',
                MozUserSelect: 'none',
                msUserSelect: 'none',
                touchAction: 'pan-x pan-y'
              }}
              className="scroll-container show-scrollbar"
            >
              {/* Navigation Buttons Overlay */}
              <Box
                ref={zoomContainerRef}
                w={`${100 * zoom}%`}
                p={0}
                display="flex"
                flexDirection="column"
                alignItems="center"
                m="auto"
              >
                <Box position="relative" w="100%"
                  cursor={isStaticView || !tool ? "grab" : undefined}
                  style={{ touchAction: !tool || isStaticView ? "pan-x pan-y" : "none" }}
                  onMouseEnter={() => setIsHoveringCanvas(true)}
                  onMouseDown={startDrawing}
                  onMouseMove={(e) => {
                    handleGlobalMouseMove(e);
                    if (!isStaticView) draw(e);
                  }}
                  onMouseUp={(e) => {
                    handleGlobalMouseUp();
                    if (!isStaticView) stopDrawing({ nativeEvent: e.nativeEvent });
                  }}
                  onMouseLeave={(e) => {
                    setIsHoveringCanvas(false);
                  }}
                  onTouchStart={(e) => {
                    if (handlePinchStart(e)) return;
                    if (isPinchingRef.current) return;
                    if (!tool) return; // Allow native scrolling
                    if (!isStaticView) startDrawing(e);
                  }}
                  onTouchMove={(e) => {
                    if (e.touches && e.touches.length === 2) {
                      if (tool) e.preventDefault();
                    }
                    if (handlePinchMove(e)) return;
                    if (isPinchingRef.current) return;
                    if (!isStaticView && tool) {
                      if (e.cancelable && (tool !== "text" || draggingId || resizingId)) {
                        e.preventDefault();
                      }
                      handleGlobalMouseMove(e);
                      draw(e);
                    }
                  }}
                  onTouchEnd={(e) => {
                    handlePinchEnd(e);
                    if (isPinchingRef.current) return;
                    if (!isStaticView) {
                      handleGlobalMouseUp();
                      stopDrawing({ nativeEvent: e.nativeEvent });
                    }
                  }}
                >
                  {(zoomLoading || pageChangeLoading) && (
                    <Flex
                      position="absolute"
                      top={0}
                      left={0}
                      w="100%"
                      h="100%"
                      align="center"
                      justify="center"
                      bg="rgba(255,255,255,0.4)"
                      backdropFilter="blur(3px)"
                      zIndex={30}
                      flexDirection="column"
                    >
                      <Spinner size="xl" thickness="4px" speed="0.65s" emptyColor="gray.200" color={accentColor} mb={3} />
                      <Text fontWeight="medium" color="gray.600">
                        {pageChangeLoading ? "Loading page..." : "Applying zoom..."}
                      </Text>
                    </Flex>
                  )}
                  <style>
                    {`
                    .scroll-container::-webkit-scrollbar {
                      height: 10px !important;
                      width: 10px !important;
                      display: block !important;
                    }
                    .scroll-container::-webkit-scrollbar-track {
                      background: #f1f5f9 !important;
                      border-radius: 10px !important;
                    }
                    .scroll-container::-webkit-scrollbar-thumb {
                      background: #3b82f6 !important;
                      border-radius: 10px !important;
                      border: 2px solid #f1f5f9 !important;
                    }
                    .scroll-container::-webkit-scrollbar-thumb:hover {
                      background: #2563eb !important;
                    }
                    .zoom-pixelated {
                      image-rendering: auto !important;
                    }
                  `}
                  </style>
                  {isStaticView && !shouldUseClientAnnotationImage && (!allLinks || allLinks.length === 0) ? (
                    <Box p={20} textAlign="center" bg="gray.50" border="1px solid" borderColor="gray.200" borderRadius="xl">
                      <Text color="gray.400" fontWeight="medium">No marked images for this version.</Text>
                    </Box>
                  ) : (
                    <Box position="relative" display="inline-block" w="100%">
                      <canvas
                        ref={pdfCanvasRef}
                        className={zoom > 1 ? "zoom-pixelated" : ""}
                        style={{
                          display: pdfDoc ? 'block' : 'none',
                          width: '100%',
                          height: 'auto',
                          border: '1px solid #E2E8F0',
                          backgroundColor: '#ffffff'
                        }}
                      />
                      {!pdfDoc && (
                        <img
                          ref={imageRef}
                          className={zoom > 1 ? "zoom-pixelated" : ""}
                          src={shouldUseClientAnnotationImage
                            ? resolveAnnotationUrl(viewingVerObj.clientAnnotations[currentIndex] || viewingVerObj.clientAnnotations[0])
                            : allLinks[currentIndex]?.url}
                          alt={`Artwork ${currentIndex + 1}`}
                          onLoad={onImageLoad}
                          onError={onImageError}
                          crossOrigin="anonymous"
                          decoding="async"
                          style={{
                            width: '100%',
                            height: 'auto',
                            maxWidth: 'none',
                            display: 'block',
                            border: '1px solid #E2E8F0',
                            pointerEvents: 'none',
                          }}
                        />
                      )}
                      {shouldShowImageLoading && (
                        <Flex
                          position="absolute"
                          top={0}
                          left={0}
                          w="100%"
                          h="100%"
                          align="center"
                          justify="center"
                          bg="rgba(255,255,255,0.4)"
                          backdropFilter="blur(3px)"
                          zIndex={15}
                          flexDirection="column"
                        >
                          <Box
                            p={4}
                            bg="white"
                            borderRadius="3xl"
                            boxShadow="lg"
                            display="flex"
                            flexDirection="column"
                            alignItems="center"
                            justifyContent="center"
                          >
                            <Spinner size="xl" thickness="4px" speed="0.65s" emptyColor="gray.200" color={accentColor} mb={3} />
                            <Text fontWeight="medium" color="gray.600">Loading artwork...</Text>
                          </Box>
                        </Flex>
                      )}
                      {imageLoadError && !pdfLoading && !pdfDoc && (
                        <Box
                          position="absolute"
                          top={0}
                          left={0}
                          w="100%"
                          h="100%"
                          bg="rgba(255,255,255,0.9)"
                          zIndex={15}
                          display="flex"
                          alignItems="center"
                          justifyContent="center"
                          p={4}
                          flexDirection="column"
                          gap={2}
                        >
                          <Text color="red.500" fontWeight="semibold">Unable to load artwork image.</Text>
                          {/* A design sent as a Google Drive link is not shown here (the server does not read Drive files): it opens from its link */}
                          {allLinks[currentIndex]?.type === "drive" && allLinks[currentIndex]?.original && (
                            <Button as="a" href={allLinks[currentIndex].original} target="_blank" rel="noopener noreferrer" size="sm" colorScheme="blue">
                              Open the design in Google Drive
                            </Button>
                          )}
                        </Box>
                      )}
                    </Box>
                  )}
                  {!isStaticView && (
                    <>
                      <canvas
                        ref={canvasRef}
                        className={zoom > 1 ? "zoom-pixelated" : ""}
                        style={{
                          position: "absolute",
                          top: 0,
                          left: 0,
                          zIndex: 10,
                          width: "100%",
                          height: "100%",
                          cursor: getCanvasCursor(),
                          touchAction: !tool ? "pan-x pan-y" : "none"
                        }}
                      />
                      <canvas
                        ref={previewCanvasRef}
                        className={zoom > 1 ? "zoom-pixelated" : ""}
                        style={{
                          position: "absolute",
                          top: 0,
                          left: 0,
                          zIndex: 11,
                          width: "100%",
                          height: "100%",
                          pointerEvents: "none",
                          cursor: getCanvasCursor(),
                          touchAction: !tool ? "pan-x pan-y" : "none"
                        }}
                      />
                      {/* Editable Text Layer */}
                      <Box position="absolute" top={0} left={0} w="100%" h="100%" pointerEvents="none" zIndex={20} overflow="hidden">
                        {(textObjectsByImage[currentIndex] || []).map(obj => {
                          const displayWidth = imageSize.width || 800;
                          const currentMaxW = (obj.pctW || 0.35) * displayWidth;
                          const textW = getTextWidth(obj.text, obj.size, currentMaxW);
                          const boxWidth = textW;

                          let renderPctX = obj.pctX;
                          let renderPctY = obj.pctY;

                          if (canvasRef.current) {
                            const rect = canvasRef.current.getBoundingClientRect();
                            if (rect.width > 0 && rect.height > 0) {
                              const domEl = document.getElementById(`text-box-${obj.id}`);
                              let boxW = 120;
                              let boxH = 40;
                              if (domEl) {
                                const domRect = domEl.getBoundingClientRect();
                                boxW = domRect.width;
                                boxH = domRect.height;
                              } else {
                                boxW = textW + 16;
                                const numLines = (obj.text || "").split("\n").length || 1;
                                const fontSizePx = getDisplayFontSize(obj.size);
                                boxH = numLines * fontSizePx * 1.2 + 16;
                              }

                              const halfWPct = (boxW / 2) / rect.width;
                              const halfHPct = (boxH / 2) / rect.height;

                              const minPctX = Math.min(0.5, halfWPct);
                              const maxPctX = Math.max(0.5, 1 - halfWPct);
                              const minPctY = Math.min(0.5, halfHPct);
                              const maxPctY = Math.max(0.5, 1 - halfHPct);

                              renderPctX = Math.max(minPctX, Math.min(maxPctX, obj.pctX));
                              renderPctY = Math.max(minPctY, Math.min(maxPctY, obj.pctY));
                            }
                          }
                          return (
                            <Box
                              id={`text-box-${obj.id}`}
                              key={obj.id}
                              position="absolute"
                              top={`${renderPctY * 100}%`}
                              left={`${renderPctX * 100}%`}
                              transform="translate(-50%, -50%)"
                              pointerEvents={tool === "text" ? "auto" : "none"}
                              style={{ touchAction: "none" }}
                              onMouseDown={(e) => {
                                if (tool !== "text") return;
                                e.stopPropagation();
                                if (activeTextId !== obj.id) setActiveTextId(obj.id);
                                handleDragStart(e, obj);
                              }}
                              onTouchStart={(e) => {
                                if (tool !== "text") return;
                                e.stopPropagation();
                                if (activeTextId !== obj.id) setActiveTextId(obj.id);
                                handleDragStart(e, obj);
                              }}
                              cursor={tool === "text" ? (activeTextId === obj.id ? "text" : "move") : "default"}
                              zIndex={activeTextId === obj.id ? 1000 : 20}
                              transition={draggingId === obj.id ? "none" : "transform 0.1s, top 0.1s, left 0.1s"}
                              display="flex"
                              flexDirection="column"
                              alignItems="center"
                              role="group"
                              p={tool === "text" ? 2 : 0}
                              borderRadius="md"
                              border={tool === "text" && activeTextId === obj.id ? `1px dashed ${obj.color}` : "1px solid transparent"}
                              bg={tool === "text" && activeTextId === obj.id ? "rgba(255,255,255,0.1)" : "transparent"}
                              w={`${boxWidth}px`}
                            >
                              {activeTextId === obj.id ? (
                                <textarea
                                  ref={activeInputRef}
                                  autoFocus={tool === "text"}
                                  rows={1}
                                  style={{
                                    background: "transparent",
                                    border: "none",
                                    color: obj.color,
                                    fontSize: `${getDisplayFontSize(obj.size)}px`,
                                    fontWeight: "bold",
                                    textAlign: "center",
                                    outline: "none",
                                    padding: "0",
                                    width: "100%",
                                    height: "auto",
                                    fontFamily: "Arial",
                                    resize: "none",
                                    overflow: "hidden",
                                    whiteSpace: "pre-wrap",
                                    wordBreak: "break-word",
                                    lineHeight: "1.2",
                                    cursor: "text",
                                    pointerEvents: "auto",
                                    zIndex: 1000,
                                    userSelect: "text"
                                  }}
                                  placeholder="Type..."
                                  value={obj.text}
                                  onChange={(e) => handleTextUpdate(obj.id, e.target.value)}
                                  onMouseDown={(e) => {
                                    e.stopPropagation();
                                  }}
                                  onKeyDown={(e) => {
                                    if (e.key === "Escape") {
                                      e.preventDefault();
                                      finalizeText(obj.id);
                                    }
                                  }}
                                />
                              ) : (
                                <Box
                                  style={{
                                    color: obj.color,
                                    fontSize: `${getDisplayFontSize(obj.size)}px`,
                                    fontWeight: "bold",
                                    textAlign: "center",
                                    outline: "none",
                                    padding: "0",
                                    fontFamily: "Arial",
                                    whiteSpace: "pre-wrap",
                                    wordBreak: "break-word",
                                    lineHeight: "1.2",
                                    textShadow: "1px 1px 0px white, -1px -1px 0px white, 1px -1px 0px white, -1px 1px 0px white",
                                  }}
                                >
                                  {obj.text || ""}
                                </Box>
                              )}
                              {/* Resize Handle (Stretching) */}
                              {activeTextId === obj.id && (
                                <Box
                                  position="absolute"
                                  bottom="-6px"
                                  right="-6px"
                                  w="14px"
                                  h="14px"
                                  bg="white"
                                  border="2px solid"
                                  borderColor={obj.color}
                                  borderRadius="full"
                                  shadow="md"
                                  cursor="nwse-resize"
                                  onMouseDown={(e) => handleResizeStart(e, obj)}
                                  onTouchStart={(e) => handleResizeStart(e, obj)}
                                  zIndex={1001}
                                  style={{ touchAction: "none" }}
                                />
                              )}
                              {/* Control Buttons (Only show when active) */}
                              {activeTextId === obj.id && (
                                <HStack
                                  position="absolute"
                                  top={renderPctY < 0.08 ? "auto" : "-30px"}
                                  bottom={renderPctY < 0.08 ? "-34px" : "auto"}
                                  spacing={1}
                                  bg="white"
                                  p={1}
                                  borderRadius="md"
                                  shadow="lg"
                                  border="1px solid #e2e8f0"
                                  zIndex={1002}
                                >
                                  <IconButton
                                    size="xs"
                                    icon={<FaCheck />}
                                    colorScheme="green"
                                    aria-label="Save"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      finalizeText(obj.id);
                                    }}
                                  />
                                  <IconButton
                                    size="xs"
                                    icon={<FaTimes />}
                                    colorScheme="red"
                                    aria-label="Delete"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      deleteText(obj.id);
                                    }}
                                  />
                                </HStack>
                              )}
                            </Box>
                          );
                        })}
                      </Box>
                    </>
                  )}
                </Box>
                {/* Dynamic Footer for Web Preview */}
                {/* Footer removed as per new design */}
              </Box>
            </div>
          </Flex>
        </Box>
        {/* Feedback & Actions Sidebar */}
        <Box w={{ base: "100%", xl: "210px" }} minW={{ xl: "210px" }} maxW={{ base: "none", xl: "210px" }} shrink={0} h={{ base: "auto", xl: "100%" }} fontFamily="'Nunito', 'Open Sans', 'Inter', sans-serif" bg="white" borderLeft={{ xl: "1px solid" }} borderColor="#e2e8f0" overflowY={{ base: "visible", xl: "auto" }} p="10px" sx={{
          '&::-webkit-scrollbar': { width: '4px' },
          '&::-webkit-scrollbar-track': { background: 'transparent' },
          '&::-webkit-scrollbar-thumb': { background: '#cbd5e1', borderRadius: '10px' },
          '&::-webkit-scrollbar-thumb:hover': { background: '#94a3b8' }
        }}>
          {/* Rectangular Card Box with 2px outer border */}
          <Box border="2px solid #202020" bg="#ffffff">
            {/* HEADER ROW */}
            <Flex justify="space-between" align="center" px={2.5} py={2} bg="#ffffff">
              <HStack spacing={2}>
                <Image src={Logo} h="24px" alt="Parth Offset" />
              </HStack>
              <Box textAlign="right">
                <Text fontSize="10px" fontWeight="400" color="#828282" letterSpacing="0.5px" textTransform="uppercase" mb={0}>Status</Text>
                <Text fontSize="15px" fontWeight="700" color="#202020" lineHeight="1.2">
                  {shouldShowClientDecisionDetails && (artWork?.versions?.find(v => v.versionNumber === (selectedViewingVersion || artWork?.currentVersion))?.clientDecision === 'Approved' || (selectedViewingVersion === artWork?.currentVersion && decision === 'Approve'))
                    ? "Final Approval"
                    : (viewingVersionLabel ? `Version ${viewingVersionLabel.replace('V', '')}` : `Version ${artWork?.currentVersion || 1}`)}
                </Text>
              </Box>
            </Flex>
            {/* Major Divider Rule: 2px solid #202020 */}
            <Box h="2px" bg="#202020" w="100%" />
            {/* The job's details: folded, so the client sees the design and the decision first (owner 2026-11-09) */}
            <Button size="sm" variant="ghost" w="100%" justifyContent="space-between" borderRadius={0} fontSize="xs" fontWeight="700" color="#202020"
              onClick={() => setShowJobDetails((v) => !v)} aria-expanded={showJobDetails} data-testid="job-details-toggle">
              {showJobDetails ? "Hide job details ▴" : "Job details ▾"}
            </Button>
            {showJobDetails && (
              <>
            {/* JOB INFO BLOCK & SPEC BLOCK */}
            <Box bg="#ffffff">
              {/* Product */}
              <Flex borderBottom="1px dashed #B0B0B0">
                <Box w="56px" minW="56px" py={1} px={1} borderRight="1px solid #202020" bg="#ffffff">
                  <Text fontSize="11px" fontWeight="400" color="#828282" textAlign="left" whiteSpace="nowrap">Product</Text>
                </Box>
                <Box py={1} px={1.5} flex={1}>
                  <Text fontSize="12px" fontWeight="700" color="#202020" wordBreak="break-word" textAlign="left">
                    {footerDetails?.jobName || "-"}
                  </Text>
                </Box>
              </Flex>
              {/* Client */}
              <Flex borderBottom="1px dashed #B0B0B0">
                <Box w="56px" minW="56px" py={1} px={1} borderRight="1px solid #202020" bg="#ffffff">
                  <Text fontSize="11px" fontWeight="400" color="#828282" textAlign="left" whiteSpace="nowrap">Client</Text>
                </Box>
                <Box py={1} px={1.5} flex={1}>
                  <Text fontSize="12px" fontWeight="700" color="#202020" wordBreak="break-word" textAlign="left">
                    {footerDetails?.clientName || "-"}
                  </Text>
                </Box>
              </Flex>
              {/* Date */}
              <Flex borderBottom="1px dashed #B0B0B0">
                <Box w="56px" minW="56px" py={1} px={1} borderRight="1px solid #202020" bg="#ffffff">
                  <Text fontSize="11px" fontWeight="400" color="#828282" textAlign="left" whiteSpace="nowrap">Date</Text>
                </Box>
                <Box py={1} px={1.5} flex={1}>
                  <Text fontSize="12px" fontWeight="700" color="#202020" textAlign="left">
                    {footerDetails?.date || "-"}
                  </Text>
                </Box>
              </Flex>
              {/* Size */}
              <Flex borderBottom="1px dashed #B0B0B0">
                <Box w="56px" minW="56px" py={1} px={1} borderRight="1px solid #202020" bg="#ffffff">
                  <Text fontSize="11px" fontWeight="400" color="#828282" textAlign="left" whiteSpace="nowrap">Size</Text>
                </Box>
                <Box py={1} px={1.5} flex={1}>
                  <Text fontSize="12px" fontWeight="700" color="#202020" textAlign="left">
                    {footerDetails?.size ? `${footerDetails.size} mm` : "-"}
                  </Text>
                </Box>
              </Flex>
              {/* Artwork No. */}
              <Flex borderBottom="1px dashed #B0B0B0">
                <Box w="82px" minW="82px" py={1} px={1} borderRight="1px solid #202020" bg="#ffffff">
                  <Text fontSize="11px" fontWeight="400" color="#828282" textAlign="left" whiteSpace="nowrap">Artwork No.</Text>
                </Box>
                <Box py={1} px={1.5} flex={1}>
                  <Text fontSize="12px" fontWeight="700" color="#202020" textAlign="left">
                    {footerDetails?.designCode || "-"}
                  </Text>
                </Box>
              </Flex>
              {/* Paper & GSM */}
              <Flex>
                <Box w="82px" minW="82px" py={1} px={1} borderRight="1px solid #202020" bg="#ffffff">
                  <Text fontSize="11px" fontWeight="400" color="#828282" textAlign="left" whiteSpace="nowrap">Paper & GSM</Text>
                </Box>
                <Box py={1} px={1.5} flex={1}>
                  <Text fontSize="12px" fontWeight="700" color="#202020" textAlign="left">
                    {`${footerDetails?.paper || ""} ${footerDetails?.gsm || ""}`.trim() || "-"}
                  </Text>
                </Box>
              </Flex>
            </Box>
            {/* Major Divider Rule: 2px solid #202020 */}
            <Box h="2px" bg="#202020" w="100%" />
            {/* PROCESS DETAILS BLOCKS */}
            {(() => {
              const coating = extractFB(footerDetails?.coatingType);
              const lam = extractFB(footerDetails?.lamination);
              const rawFoil = extractFB(footerDetails?.foils);
              const foil = { f: capitalizeFoil(rawFoil.f), b: capitalizeFoil(rawFoil.b) };
              const spl = extractFB(footerDetails?.splColours);
              const hasFrontData = (footerDetails?.processColors?.length > 0) || (spl.f !== "None") || (coating.f !== "None") || (lam.f !== "None") || (foil.f !== "None") || (footerDetails?.spotUvFront && footerDetails.spotUvFront !== "NO");
              const hasBackData = (footerDetails?.insideColors?.length > 0) || (spl.b !== "None") || (coating.b !== "None") || (lam.b !== "None") || (foil.b !== "None") || (footerDetails?.spotUvBack && footerDetails.spotUvBack !== "NO");
              return (
                <>
                  {/* FRONT PROCESS BLOCK */}
                  {hasFrontData && (
                    <Box bg="#ffffff">
                      {/* Section Header */}
                      <Box px={1.5} py={1} borderBottom="1px dashed #B0B0B0">
                        <Text fontSize="11.5px" fontWeight="800" color="#202020" textTransform="uppercase" letterSpacing="0.5px" textAlign="left">
                          FRONT PROCESS
                        </Text>
                      </Box>
                      {/* Printing */}
                      <Flex borderBottom="1px dashed #B0B0B0">
                        <Box w="56px" minW="56px" py={1} px={1} borderRight="1px solid #202020" bg="#ffffff">
                          <Text fontSize="11px" fontWeight="400" color="#828282" textAlign="left" whiteSpace="nowrap">Printing</Text>
                        </Box>
                        <Box py={1} px={1.5} flex={1}>
                          <Flex wrap="wrap" align="center" gap={1} mb={spl.f !== "None" ? 1 : 0}>
                            {footerDetails?.processColors?.map((color, idx) => {
                              const labelUpper = (color.label || "").toUpperCase();
                              const cmykColors = { C: "#00AEEF", M: "#EE1897", Y: "#FFF200", K: "#202020" };
                              const bgCol = cmykColors[labelUpper] || color.color || "#202020";
                              if (labelUpper.length > 1) {
                                return (
                                  <Flex
                                    key={idx}
                                    px={1.5}
                                    py={0.5}
                                    borderRadius="md"
                                    bg={bgCol}
                                    align="center"
                                    justify="center"
                                    fontSize="9px"
                                    fontWeight="700"
                                    color="#FFFFFF"
                                  >
                                    {labelUpper}
                                  </Flex>
                                );
                              }
                              return (
                                <Flex
                                  key={idx}
                                  w="16px"
                                  h="16px"
                                  borderRadius="full"
                                  bg={bgCol}
                                  align="center"
                                  justify="center"
                                  fontSize="9px"
                                  fontWeight="700"
                                  color="#FFFFFF"
                                >
                                  {labelUpper}
                                </Flex>
                              );
                            })}
                            {spl.f !== "None" && (
                              <Text fontSize="11px" fontWeight="700" color="#202020" textAlign="left">
                                + {spl.f}
                              </Text>
                            )}
                          </Flex>
                        </Box>
                      </Flex>
                      {/* Coating */}
                      {coating.f !== "None" && (
                        <Flex borderBottom="1px dashed #B0B0B0">
                          <Box w="82px" minW="82px" py={1} px={1} borderRight="1px solid #202020" bg="#ffffff">
                            <Text fontSize="11px" fontWeight="400" color="#828282" textAlign="left" whiteSpace="nowrap">Coating</Text>
                          </Box>
                          <Box py={1} px={1.5} flex={1}>
                            <Text fontSize="12px" fontWeight="700" color="#202020" textAlign="left">
                              {coating.f}
                            </Text>
                          </Box>
                        </Flex>
                      )}
                      {/* Lamination */}
                      {lam.f !== "None" && (
                        <Flex borderBottom="1px dashed #B0B0B0">
                          <Box w="82px" minW="82px" py={1} px={1} borderRight="1px solid #202020" bg="#ffffff">
                            <Text fontSize="11px" fontWeight="400" color="#828282" textAlign="left" whiteSpace="nowrap">Lamination</Text>
                          </Box>
                          <Box py={1} px={1.5} flex={1}>
                            <Text fontSize="12px" fontWeight="700" color="#202020" textAlign="left">
                              {lam.f}
                            </Text>
                          </Box>
                        </Flex>
                      )}
                      {/* Foil Stamping */}
                      {foil.f !== "None" && (
                        <Flex borderBottom="1px dashed #B0B0B0">
                          <Box w="82px" minW="82px" py={1} px={1} borderRight="1px solid #202020" bg="#ffffff">
                            <Text fontSize="11px" fontWeight="400" color="#828282" textAlign="left" whiteSpace="nowrap">Foil Stamping</Text>
                          </Box>
                          <Box py={1} px={1.5} flex={1}>
                            <Text fontSize="12px" fontWeight="700" color="#202020" textAlign="left">
                              {foil.f}
                            </Text>
                          </Box>
                        </Flex>
                      )}
                      {/* Spot UV */}
                      {footerDetails?.spotUvFront && footerDetails.spotUvFront !== "NO" && (
                        <Flex>
                          <Box w="82px" minW="82px" py={1} px={1} borderRight="1px solid #202020" bg="#ffffff">
                            <Text fontSize="11px" fontWeight="400" color="#828282" textAlign="left" whiteSpace="nowrap">Spot UV</Text>
                          </Box>
                          <Box py={1} px={1.5} flex={1}>
                            <Text fontSize="12px" fontWeight="700" color="#202020" textAlign="left">
                              {footerDetails.spotUvFront}
                            </Text>
                          </Box>
                        </Flex>
                      )}
                      {/* Major Divider Rule: 2px solid #202020 */}
                      <Box h="2px" bg="#202020" w="100%" />
                    </Box>
                  )}
                  {/* BACK PROCESS BLOCK */}
                  {hasBackData && (
                    <Box bg="#ffffff">
                      {/* Section Header */}
                      <Box px={1.5} py={1} borderBottom="1px dashed #B0B0B0">
                        <Text fontSize="11.5px" fontWeight="800" color="#202020" textTransform="uppercase" letterSpacing="0.5px" textAlign="left">
                          BACK PROCESS
                        </Text>
                      </Box>
                      {/* Printing */}
                      <Flex borderBottom="1px dashed #B0B0B0">
                        <Box w="56px" minW="56px" py={1} px={1} borderRight="1px solid #202020" bg="#ffffff">
                          <Text fontSize="11px" fontWeight="400" color="#828282" textAlign="left" whiteSpace="nowrap">Printing</Text>
                        </Box>
                        <Box py={1} px={1.5} flex={1}>
                          <Flex wrap="wrap" align="center" gap={1} mb={spl.b !== "None" ? 1 : 0}>
                            {footerDetails?.insideColors?.map((color, idx) => {
                              const labelUpper = (color.label || "").toUpperCase();
                              const cmykColors = { C: "#00AEEF", M: "#EE1897", Y: "#FFF200", K: "#202020" };
                              const bgCol = cmykColors[labelUpper] || color.color || "#202020";
                              if (labelUpper.length > 1) {
                                return (
                                  <Flex
                                    key={idx}
                                    px={1.5}
                                    py={0.5}
                                    borderRadius="md"
                                    bg={bgCol}
                                    align="center"
                                    justify="center"
                                    fontSize="9px"
                                    fontWeight="700"
                                    color="#FFFFFF"
                                  >
                                    {labelUpper}
                                  </Flex>
                                );
                              }
                              return (
                                <Flex
                                  key={idx}
                                  w="16px"
                                  h="16px"
                                  borderRadius="full"
                                  bg={bgCol}
                                  align="center"
                                  justify="center"
                                  fontSize="9px"
                                  fontWeight="700"
                                  color="#FFFFFF"
                                >
                                  {labelUpper}
                                </Flex>
                              );
                            })}
                            {spl.b !== "None" && (
                              <Text fontSize="11px" fontWeight="700" color="#202020" textAlign="left">
                                + {spl.b}
                              </Text>
                            )}
                          </Flex>
                        </Box>
                      </Flex>
                      {/* Coating */}
                      {coating.b !== "None" && (
                        <Flex borderBottom="1px dashed #B0B0B0">
                          <Box w="82px" minW="82px" py={1} px={1} borderRight="1px solid #202020" bg="#ffffff">
                            <Text fontSize="11px" fontWeight="400" color="#828282" textAlign="left" whiteSpace="nowrap">Coating</Text>
                          </Box>
                          <Box py={1} px={1.5} flex={1}>
                            <Text fontSize="12px" fontWeight="700" color="#202020" textAlign="left">
                              {coating.b}
                            </Text>
                          </Box>
                        </Flex>
                      )}
                      {/* Lamination */}
                      {lam.b !== "None" && (
                        <Flex borderBottom="1px dashed #B0B0B0">
                          <Box w="82px" minW="82px" py={1} px={1} borderRight="1px solid #202020" bg="#ffffff">
                            <Text fontSize="11px" fontWeight="400" color="#828282" textAlign="left" whiteSpace="nowrap">Lamination</Text>
                          </Box>
                          <Box py={1} px={1.5} flex={1}>
                            <Text fontSize="12px" fontWeight="700" color="#202020" textAlign="left">
                              {lam.b}
                            </Text>
                          </Box>
                        </Flex>
                      )}
                      {/* Foil Stamping */}
                      {foil.b !== "None" && (
                        <Flex borderBottom="1px dashed #B0B0B0">
                          <Box w="82px" minW="82px" py={1} px={1} borderRight="1px solid #202020" bg="#ffffff">
                            <Text fontSize="11px" fontWeight="400" color="#828282" textAlign="left" whiteSpace="nowrap">Foil Stamping</Text>
                          </Box>
                          <Box py={1} px={1.5} flex={1}>
                            <Text fontSize="12px" fontWeight="700" color="#202020" textAlign="left">
                              {foil.b}
                            </Text>
                          </Box>
                        </Flex>
                      )}
                      {/* Spot UV */}
                      {footerDetails?.spotUvBack && footerDetails.spotUvBack !== "NO" && (
                        <Flex>
                          <Box w="82px" minW="82px" py={1} px={1} borderRight="1px solid #202020" bg="#ffffff">
                            <Text fontSize="11px" fontWeight="400" color="#828282" textAlign="left" whiteSpace="nowrap">Spot UV</Text>
                          </Box>
                          <Box py={1} px={1.5} flex={1}>
                            <Text fontSize="12px" fontWeight="700" color="#202020" textAlign="left">
                              {footerDetails.spotUvBack}
                            </Text>
                          </Box>
                        </Flex>
                      )}
                      {/* Major Divider Rule: 2px solid #202020 */}
                      <Box h="2px" bg="#202020" w="100%" />
                    </Box>
                  )}
                </>
              );
            })()}
            {/* COMMON PROCESS BLOCK */}
            {(() => {
              const activeCommonProcs = (footerDetails?.commonProcesses || [
                { label: "Emboss", value: footerDetails?.emboss || "NO" },
                { label: "Die Cut", value: footerDetails?.dieCutting || "NO" },
                { label: "Pesting", value: footerDetails?.pasting || "NO" }
              ]).filter(proc => {
                const val = String(proc?.value || "").trim().toLowerCase();
                return val !== "" && val !== "no" && val !== "none" && val !== "0" && val !== "false";
              });

              if (activeCommonProcs.length === 0) return null;

              return (
                <>
                  <Box bg="#ffffff">
                    {/* Section Header */}
                    <Box px={1.5} py={1} borderBottom="1px dashed #B0B0B0">
                      <Text fontSize="11.5px" fontWeight="800" color="#202020" textTransform="uppercase" letterSpacing="0.5px" textAlign="left">
                        COMMON PROCESS
                      </Text>
                    </Box>
                    {activeCommonProcs.map((proc, pIdx, arr) => (
                      <Flex key={proc.label} borderBottom={pIdx < arr.length - 1 ? "1px dashed #B0B0B0" : "none"}>
                        <Box w="56px" minW="56px" py={1} px={1} borderRight="1px solid #202020">
                          <Text fontSize="11px" fontWeight="400" color="#828282" textAlign="left" whiteSpace="nowrap">{proc.label}</Text>
                        </Box>
                        <Box py={1} px={1.5} flex={1}>
                          <Text fontSize="12px" fontWeight="700" color="#202020" textAlign="left">
                            {proc.value}
                          </Text>
                        </Box>
                      </Flex>
                    ))}
                  </Box>
                  {/* Major Divider Rule: 2px solid #202020 */}
                  <Box h="2px" bg="#202020" w="100%" />
                </>
              );
            })()}
              </>
            )}
            {/* DECISION / NOTES FOOTER */}
            <Box bg="#ffffff" p={2.5}>
              {!isStaticView ? (
                <Flex direction={{ base: "column", sm: "row", xl: "column" }}>
                  {/* Status Selection */}
                  <Box flex={1} pb={2} borderRight={{ sm: "1px solid", xl: "none" }} borderBottom={{ base: "1px solid", sm: "none", xl: "1px solid" }} borderColor="#e2e8f0" bg="white">
                    <Text fontSize="sm" fontWeight="700" color="#202020" mb={2} textAlign="left">Your decision</Text>
                    <VStack spacing={1.5} align="stretch">
                      <Box>
                        <Box as="label" display="flex" alignItems="center" p={3} borderRadius="md" border="1px solid" borderColor={selectedAction === 'Approve' ? "green.500" : "gray.200"} borderBottom={selectedAction === 'Approve' ? "none" : undefined} bg={selectedAction === 'Approve' ? "green.50" : "transparent"} cursor="pointer" transition="all 0.2s" _hover={{ borderColor: "green.300" }}>
                          <input type="radio" name="approval" style={{ display: 'none' }} onChange={() => { setSelectedAction('Approve'); setNotes(''); setValidationErrors(prev => ({ ...prev, notes: "" })); }} />
                          <Box w="12px" h="12px" borderRadius="full" border="2px solid" borderColor={selectedAction === 'Approve' ? "green.500" : "gray.300"} mr={2} display="flex" alignItems="center" justifyContent="center" flexShrink={0}>
                            {selectedAction === 'Approve' && <Box w="6px" h="6px" bg="green.500" borderRadius="full" />}
                          </Box>
                          <Box>
                            <Text fontSize="xs" fontWeight="bold" color={selectedAction === 'Approve' ? "green.700" : "gray.700"}>Approve the design</Text>
                          </Box>
                        </Box>
                        {selectedAction === 'Approve' && (
                          <Box p={2} pt={0} border="1px solid" borderColor={validationErrors.notes ? "red.500" : "green.500"} borderTop="none" bg="green.50" animation="fadeIn 0.3s ease-in-out">
                            <Text as="label" display="block" fontSize="10px" fontWeight="bold" color={validationErrors.notes ? "red.800" : "green.800"} mb={1} textTransform="uppercase" textAlign="left">Comments (Optional)</Text>
                            <Box position="relative">
                              <Textarea
                                value={notes}
                                onChange={(e) => {
                                  const val = e.target.value;
                                  setNotes(val);
                                  setValidationErrors(prev => ({ ...prev, notes: validateNotes(val) }));
                                }}
                                placeholder="Enter approval comments (maximum 500 characters)"
                                maxLength={500}
                                w="100%"
                                border="1px solid"
                                borderColor={validationErrors.notes ? "red.300" : "green.300"}
                                p={2}
                                bg="white"
                                fontSize="10px"
                                _focus={{ borderColor: validationErrors.notes ? "red.500" : "green.500", outline: "none", boxShadow: validationErrors.notes ? "0 0 0 1px #e53e3e" : "0 0 0 1px #38a169" }}
                                minH="60px"
                                resize="vertical"
                              />
                              {validationErrors.notes && (
                                <Text color="red.500" fontSize="10px" mt={1} textAlign="left">{validationErrors.notes}</Text>
                              )}
                            </Box>
                          </Box>
                        )}
                      </Box>
                      <Box>
                        <Box as="label" display="flex" alignItems="center" p={3} borderRadius="md" border="1px solid" borderColor={selectedAction === 'Need Correction' ? "orange.500" : "gray.200"} borderBottom={selectedAction === 'Need Correction' ? "none" : undefined} bg={selectedAction === 'Need Correction' ? "orange.50" : "transparent"} cursor="pointer" transition="all 0.2s" _hover={{ borderColor: "orange.300" }}>
                          <input type="radio" name="approval" style={{ display: 'none' }} onChange={() => { setSelectedAction('Need Correction'); setNotes(''); setValidationErrors(prev => ({ ...prev, notes: "" })); }} />
                          <Box w="12px" h="12px" borderRadius="full" border="2px solid" borderColor={selectedAction === 'Need Correction' ? "orange.500" : "gray.300"} mr={2} display="flex" alignItems="center" justifyContent="center" flexShrink={0}>
                            {selectedAction === 'Need Correction' && <Box w="6px" h="6px" bg="orange.500" borderRadius="full" />}
                          </Box>
                          <Box>
                            <Text fontSize="xs" fontWeight="bold" color={selectedAction === 'Need Correction' ? "orange.700" : "gray.700"}>Ask for changes</Text>
                            {selectedAction === 'Need Correction' && <Text fontSize="xs" color="orange.700">Mark the design with the pen and shapes at the top, and say what to change below.</Text>}
                          </Box>
                        </Box>
                        {selectedAction === 'Need Correction' && (
                          <Box p={2} pt={0} border="1px solid" borderColor={validationErrors.notes ? "red.500" : "orange.500"} borderTop="none" bg="orange.50" animation="fadeIn 0.3s ease-in-out">
                            <Text as="label" display="block" fontSize="10px" fontWeight="bold" color={validationErrors.notes ? "red.800" : "orange.800"} mb={1} textTransform="uppercase" textAlign="left">Revision Notes</Text>
                            <Box position="relative">
                              <Textarea
                                value={notes}
                                onChange={(e) => {
                                  const val = e.target.value;
                                  setNotes(val);
                                  setValidationErrors(prev => ({ ...prev, notes: validateNotes(val) }));
                                }}
                                placeholder="Enter revision notes (maximum 500 characters)"
                                maxLength={500}
                                w="100%"
                                border="1px solid"
                                borderColor={validationErrors.notes ? "red.300" : "orange.300"}
                                p={2}
                                bg="white"
                                fontSize="10px"
                                _focus={{ borderColor: validationErrors.notes ? "red.500" : "orange.500", outline: "none", boxShadow: validationErrors.notes ? "0 0 0 1px #e53e3e" : "0 0 0 1px #dd6b20" }}
                                minH="60px"
                                resize="vertical"
                              />
                              {validationErrors.notes && (
                                <Text color="red.500" fontSize="10px" mt={1} textAlign="left">{validationErrors.notes}</Text>
                              )}
                            </Box>
                          </Box>
                        )}
                      </Box>
                      <Box>
                        <Box as="label" display="flex" alignItems="center" p={3} borderRadius="md" border="1px solid" borderColor={selectedAction === 'Reject' ? "red.500" : "gray.200"} borderBottom={selectedAction === 'Reject' ? "none" : undefined} bg={selectedAction === 'Reject' ? "red.50" : "transparent"} cursor="pointer" transition="all 0.2s" _hover={{ borderColor: "red.300" }}>
                          <input type="radio" name="approval" style={{ display: 'none' }} onChange={() => { setSelectedAction('Reject'); setNotes(''); setValidationErrors(prev => ({ ...prev, notes: "" })); }} />
                          <Box w="12px" h="12px" borderRadius="full" border="2px solid" borderColor={selectedAction === 'Reject' ? "red.500" : "gray.300"} mr={2} display="flex" alignItems="center" justifyContent="center" flexShrink={0}>
                            {selectedAction === 'Reject' && <Box w="6px" h="6px" bg="red.500" borderRadius="full" />}
                          </Box>
                          <Box>
                            <Text fontSize="xs" fontWeight="bold" color={selectedAction === 'Reject' ? "red.700" : "gray.700"}>Reject the design</Text>
                          </Box>
                        </Box>
                        {selectedAction === 'Reject' && (
                          <Box p={2} pt={0} border="1px solid" borderColor={validationErrors.notes ? "red.500" : "red.500"} borderTop="none" bg="red.50" animation="fadeIn 0.3s ease-in-out">
                            <Text as="label" display="block" fontSize="10px" fontWeight="bold" color="red.800" mb={1} textTransform="uppercase" textAlign="left">Revision Notes</Text>
                            <Box position="relative">
                              <Textarea
                                value={notes}
                                onChange={(e) => {
                                  const val = e.target.value;
                                  setNotes(val);
                                  setValidationErrors(prev => ({ ...prev, notes: validateNotes(val) }));
                                }}
                                placeholder="Enter revision notes (maximum 500 characters)"
                                maxLength={500}
                                w="100%"
                                border="1px solid"
                                borderColor="red.300"
                                p={2}
                                bg="white"
                                fontSize="10px"
                                _focus={{ borderColor: "red.500", outline: "none", boxShadow: "0 0 0 1px #e53e3e" }}
                                minH="60px"
                                resize="vertical"
                              />
                              {validationErrors.notes && (
                                <Text color="red.500" fontSize="10px" mt={1} textAlign="left">{validationErrors.notes}</Text>
                              )}
                            </Box>
                          </Box>
                        )}
                      </Box>
                    </VStack>
                  </Box>
                  {/* Signature Area */}
                  <Box flex={1} pt={2} bg="white" display="flex" flexDirection="column" justifyContent="space-between">
                    <Box>
                      <Text as="label" display="block" fontSize="10px" fontWeight="bold" color={validationErrors.signature ? "red.700" : "#828282"} mb={1} textTransform="uppercase" textAlign="left">Authorized Signature (Type Name)</Text>
                      <Input
                        type="text"
                        value={signature}
                        onChange={(e) => {
                          const val = e.target.value;
                          setSignature(val);
                          setValidationErrors(prev => ({ ...prev, signature: validateSignature(val) }));
                        }}
                        placeholder="John Doe"
                        w="100%"
                        border="1px solid"
                        borderColor={validationErrors.signature ? "red.300" : "#202020"}
                        p={1.5}
                        bg="white"
                        fontFamily="'Inter', sans-serif"
                        fontSize="sm"
                        fontStyle="italic"
                        mb={2}
                        _focus={{ borderColor: validationErrors.signature ? "red.500" : "#202020", outline: "none" }}
                      />
                      {validationErrors.signature && (
                        <Text color="red.500" fontSize="10px" mt={-1} mb={2} textAlign="left">{validationErrors.signature}</Text>
                      )}
                    </Box>
                    <Flex mt={2} gap={2}>
                      <Box w="50%">
                        <Text fontSize="8px" fontWeight="semibold" color="#828282" textTransform="uppercase" borderBottom="1px solid" borderColor="#e2e8f0" pb={0.5} mb={0.5} textAlign="left">Timestamp</Text>
                        <Text fontFamily="mono" fontSize="10px" color="#202020" textAlign="left">{formatDateTimeForDisplay(new Date())}</Text>
                      </Box>
                    </Flex>
                    <Tooltip hasArrow isDisabled={!(!selectedAction || !signature || !!validationErrors.signature || !!validationErrors.notes)} label={!selectedAction ? "Choose your decision first" : !signature ? "Type your name as the signature first" : (validationErrors.signature || validationErrors.notes || "")}>
                    <Box w="100%">
                    <Button
                      isDisabled={!selectedAction || !signature || !!validationErrors.signature || !!validationErrors.notes}
                      isLoading={!!submittingDecision}
                      mt={3}
                      w="100%"
                      py={4}
                      fontSize="xs"
                      fontWeight="black"
                      textTransform="uppercase"
                      letterSpacing="widest"
                      bg={(!selectedAction || !signature || !!validationErrors.signature || !!validationErrors.notes) ? "gray.200" : selectedAction === "Approve" ? "green.600" : selectedAction === "Reject" ? "red.600" : "orange.500"}
                      color={(!selectedAction || !signature || !!validationErrors.signature || !!validationErrors.notes) ? "gray.500" : "white"}
                      _hover={(!selectedAction || !signature || !!validationErrors.signature || !!validationErrors.notes) ? {} : { filter: "brightness(0.92)" }}
                      shadow="sm"
                      textTransform="none"
                      letterSpacing="normal"
                      fontSize="sm"
                      onClick={() => handleSubmit(selectedAction)}
                    >
                      {selectedAction === "Approve" ? "Approve the design" : selectedAction === "Reject" ? "Reject the design" : selectedAction === "Need Correction" ? "Send my changes" : "Choose your decision"}
                    </Button>
                    </Box>
                    </Tooltip>
                  <VStack spacing={2} mt={3}>
                    <HStack w="100%" spacing={2}>
                      <Button flex="1" colorScheme="blue" size="sm" leftIcon={<FaDownload />} onClick={() => handleDownloadMedia('pdf')}>PDF</Button>
                      {allLinks && allLinks.length > 1 ? (
                        <Popover placement="top-end" closeOnBlur={true}>
                          <PopoverTrigger>
                            <Button flex="1" colorScheme="blue" variant="outline" size="sm" leftIcon={<FaDownload />} rightIcon={<FaChevronDown size={10} />}>
                              JPG
                            </Button>
                          </PopoverTrigger>
                          <PopoverContent w="180px" bg="white" borderColor="gray.200" shadow="xl" zIndex={3000}>
                            <PopoverArrow bg="white" />
                            <PopoverBody p={1} display="flex" flexDirection="column" gap={1}>
                              <Button size="sm" variant="ghost" justifyContent="flex-start" onClick={() => handleDownloadMedia('jpg')} color="blue.600" fontWeight="bold">
                                Download All
                              </Button>
                              <Divider borderColor="gray.100" my={1} />
                              <Box maxH="150px" overflowY="auto" display="flex" flexDirection="column" gap={1} sx={{
                                '&::-webkit-scrollbar': { width: '4px' },
                                '&::-webkit-scrollbar-track': { background: 'transparent' },
                                '&::-webkit-scrollbar-thumb': { background: '#cbd5e1', borderRadius: '10px' },
                              }}>
                                {allLinks.map((_, idx) => (
                                  <Button key={idx} size="xs" variant="ghost" justifyContent="flex-start" onClick={() => handleDownloadMedia('jpg', idx)} color="gray.600">
                                    Download Page {idx + 1}
                                  </Button>
                                ))}
                              </Box>
                            </PopoverBody>
                          </PopoverContent>
                        </Popover>
                      ) : (
                        <Button flex="1" colorScheme="blue" variant="outline" size="sm" leftIcon={<FaDownload />} onClick={() => handleDownloadMedia('jpg')}>JPG</Button>
                      )}
                    </HStack>
                    <Button w="100%" colorScheme="teal" variant="outline" size="sm" leftIcon={<FaPrint />} onClick={async () => {
                      if (!allLinks || allLinks.length === 0) {
                        toast({ title: "No image available to print", status: "info" });
                        return;
                      }
                      const loadingToastId = toast({
                        title: "Preparing Print...",
                        description: allLinks.length > 1 ? `Processing ${allLinks.length} pages. Please wait...` : "Please wait...",
                        status: "loading",
                        duration: null,
                        isClosable: false,
                      });
                      try {
                        const fd = getFooterDetails();
                        const coating = extractFB(fd?.coatingType);
                        const lam = extractFB(fd?.lamination);
                        const rawFoil = extractFB(fd?.foils);
                        const foil = { f: capitalizeFoil(rawFoil.f), b: capitalizeFoil(rawFoil.b) };
                        const spl = extractFB(fd?.splColours);
                        const processColors = fd?.processColors || [];
                        const insideColors = fd?.insideColors || [];
                        const hasFrontData = (processColors && processColors.length > 0) || coating.f !== "None" || lam.f !== "None" || foil.f !== "None" || spl.f !== "None" || (fd?.spotUvFront && fd.spotUvFront !== "NO");
                        const hasBackData = (insideColors && insideColors.length > 0) || coating.b !== "None" || lam.b !== "None" || foil.b !== "None" || spl.b !== "None" || (fd?.spotUvBack && fd.spotUvBack !== "NO");
                        let base64Logo = Logo;
                        if (Logo && typeof Logo === "string" && !Logo.startsWith("data:")) {
                          try {
                            const logoUrl = Logo.startsWith("/") ? `${window.location.origin}${Logo}` : Logo;
                            const res = await fetch(logoUrl);
                            if (res.ok) {
                              const blob = await res.blob();
                              const reader = new FileReader();
                              base64Logo = await new Promise((resolve) => {
                                reader.onloadend = () => resolve(reader.result);
                                reader.readAsDataURL(blob);
                              });
                            }
                          } catch (err) {
                            console.warn("Could not fetch logo PNG for print window", err);
                          }
                        }
                        let pagesHtml = "";
                        let totalValidImages = 0;
                        for (let i = 0; i < allLinks.length; i++) {
                          const imgUrl = (viewingVerObj?.clientAnnotations && viewingVerObj.clientAnnotations.length > i && viewingVerObj.clientAnnotations[i])
                            ? viewingVerObj.clientAnnotations[i]
                            : allLinks[i]?.url;
                          if (imgUrl) totalValidImages++;
                        }
                        for (let i = 0; i < allLinks.length; i++) {
                          const imgUrl = (viewingVerObj?.clientAnnotations && viewingVerObj.clientAnnotations.length > i && viewingVerObj.clientAnnotations[i])
                            ? viewingVerObj.clientAnnotations[i]
                            : allLinks[i]?.url;
                          if (!imgUrl) continue;
                          const imageHasBakedFooter = !!(viewingVerObj?.clientAnnotations && viewingVerObj.clientAnnotations.length > i && viewingVerObj.clientAnnotations[i]);
                          const userDecision = viewingVerObj?.clientDecision || selectedAction || decision;
                          let actionColor = "#FFA800";
                          let actionText = "Need Correction";
                          let actionIcon = "!";
                          if (isApprovedDecision(userDecision)) {
                            actionColor = "#059669";
                            actionText = "Approved";
                            actionIcon = "✓";
                          } else if (isRejectedDecision(userDecision)) {
                            actionColor = "#DC2626";
                            actionText = "Rejected";
                            actionIcon = "✕";
                          } else if (isCorrectionDecision(userDecision)) {
                            actionColor = "#D97706";
                            actionText = "Need Correction";
                            actionIcon = "!";
                          }
                          const signature = viewingVerObj?.clientName || "";
                          pagesHtml += `
                               <div class="container">
                                 <div class="image-col ${!imageHasBakedFooter && shouldShowClientDecisionDetails ? 'has-footer' : ''} ${imageHasBakedFooter ? 'baked-footer' : ''}">
                                   <img src="${resolveAnnotationUrl(imgUrl)}" onload="window.imageLoaded && window.imageLoaded()" onerror="window.imageLoaded && window.imageLoaded()" />
                                   ${!imageHasBakedFooter && shouldShowClientDecisionDetails ? `
                                     <div class="dynamic-html-footer" style="position: absolute !important; bottom: 0 !important; left: 0 !important; right: 0 !important; width: 100% !important; margin: 0 !important; border: none !important; border-top: 1px solid #202020 !important; border-radius: 0 !important; padding: 12px 16px; background-color: #FFFFFF; display: flex; align-items: center; justify-content: space-between; box-sizing: border-box; font-family: 'Inter', sans-serif;">
                                       <div style="display: flex; align-items: center; gap: 15px;">
                                         <div style="background-color: ${actionColor}; color: #FFFFFF; font-weight: 800; font-size: 13px; padding: 6px 14px; border-radius: 99px; display: inline-flex; align-items: center; gap: 6px; letter-spacing: 0.5px;">
                                           <span style="font-family: Arial, sans-serif; font-size: 14px; font-weight: 900;">${actionIcon}</span>
                                           <span>${actionText.toUpperCase()}</span>
                                         </div>
                                         <div style="color: #64748B; font-weight: 600; font-size: 12px;">
                                           ${formatDateTimeForDisplay(viewingVerObj?.decisionAt || new Date())}
                                         </div>
                                       </div>
                                       ${signature ? `
                                         <div style="display: flex; align-items: center; gap: 8px; color: #94A3B8; font-size: 12px; font-weight: 600;">
                                           <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" style="display: inline-block; vertical-align: middle; margin-right: 4px;"><path d="M12 12c2.21 0 4-1.79 4-4s-1.79-4-4-4-4 1.79-4 4 1.79 4 4 4zm0 2c-2.67 0-8 1.34-8 4v2h16v-2c0-2.66-5.33-4-8-4z"/></svg>
                                           <span>${getOutputAuthLabel(userDecision)}: <strong style="color: ${actionColor}; font-size: 13px; font-weight: 800;">${signature.toUpperCase()}</strong></span>
                                         </div>
                                       ` : ''}
                                     </div>
                                   ` : ''}
                                 </div>
                                   <div class="sidebar-col">
                                   <!-- HEADER ROW -->
                                   <div style="display: flex; justify-content: space-between; align-items: center; padding: 3px 5px; background: #ffffff; width: 100%; box-sizing: border-box; gap: 6px;">
                                     <div style="flex-shrink: 0;">
                                       <img src="${base64Logo}" alt="Logo" style="height: 15px; max-height: 15px; display: block; object-fit: contain;" />
                                     </div>
                                     <div style="text-align: right; flex-shrink: 0; min-width: 0;">
                                       <div style="font-size: 7.5px; font-weight: 400; color: #828282; text-transform: uppercase; letter-spacing: 0.5px; margin-bottom: 0;">STATUS</div>
                                       <div style="font-size: 10.5px; font-weight: 700; color: #202020; line-height: 1.1; white-space: nowrap;">
                                         ${shouldShowClientDecisionDetails && (viewingVerObj?.clientDecision === 'Approved' || (selectedViewingVersion === artWork?.currentVersion && decision === 'Approve'))
                              ? "Final Approval"
                              : (viewingVersionLabel ? `Version ${viewingVersionLabel.replace('V', '')}` : `Version ${artWork?.currentVersion || 1}`)}
                                       </div>
                                     </div>
                                   </div>
                                   <!-- 2px Major Divider -->
                                   <div style="height: 2px; background: #202020; width: 100%;"></div>
                                   <!-- JOB INFO BLOCK -->
                                   <div style="background: #ffffff;">
                                     <!-- Product -->
                                     <div style="display: flex; align-items: stretch;">
                                       <div style="width: 44px; min-width: 44px; padding: 2.5px 3px; border-right: 1px solid #202020; border-bottom: 1px dashed #B0B0B0; background: #ffffff;">
                                         <span style="font-size: 9.5px; font-weight: 400; color: #828282; white-space: nowrap;">Product</span>
                                       </div>
                                       <div style="padding: 2.5px 5px; flex: 1; border-bottom: 1px dashed #B0B0B0;">
                                         <span style="font-size: 10.5px; font-weight: 700; color: #202020; word-break: break-all; overflow-wrap: anywhere;">${fd?.jobName || "-"}</span>
                                       </div>
                                     </div>
                                     <!-- Client -->
                                     <div style="display: flex; align-items: stretch;">
                                       <div style="width: 44px; min-width: 44px; padding: 2.5px 3px; border-right: 1px solid #202020; border-bottom: 1px dashed #B0B0B0; background: #ffffff;">
                                         <span style="font-size: 9.5px; font-weight: 400; color: #828282; white-space: nowrap;">Client</span>
                                       </div>
                                       <div style="padding: 2.5px 5px; flex: 1; border-bottom: 1px dashed #B0B0B0;">
                                         <span style="font-size: 10.5px; font-weight: 700; color: #202020; word-break: break-word;">${fd?.clientName || "-"}</span>
                                       </div>
                                     </div>
                                     <!-- Date -->
                                     <div style="display: flex; align-items: stretch;">
                                       <div style="width: 44px; min-width: 44px; padding: 2.5px 3px; border-right: 1px solid #202020; border-bottom: 1px dashed #B0B0B0; background: #ffffff;">
                                         <span style="font-size: 9.5px; font-weight: 400; color: #828282; white-space: nowrap;">Date</span>
                                       </div>
                                       <div style="padding: 2.5px 5px; flex: 1; border-bottom: 1px dashed #B0B0B0;">
                                         <span style="font-size: 10.5px; font-weight: 700; color: #202020;">${fd?.date || "-"}</span>
                                       </div>
                                     </div>
                                     <!-- Size -->
                                     <div style="display: flex; align-items: stretch;">
                                       <div style="width: 44px; min-width: 44px; padding: 2.5px 3px; border-right: 1px solid #202020; border-bottom: 1px dashed #B0B0B0; background: #ffffff;">
                                         <span style="font-size: 9.5px; font-weight: 400; color: #828282; white-space: nowrap;">Size</span>
                                       </div>
                                       <div style="padding: 2.5px 5px; flex: 1; border-bottom: 1px dashed #B0B0B0;">
                                         <span style="font-size: 10.5px; font-weight: 700; color: #202020;">${fd?.size ? `${fd.size} MM` : "-"}</span>
                                       </div>
                                     </div>
                                     <!-- Artwork No. -->
                                     <div style="display: flex; align-items: stretch;">
                                       <div style="width: 67px; min-width: 67px; padding: 2.5px 3px; border-right: 1px solid #202020; border-bottom: 1px dashed #B0B0B0; background: #ffffff;">
                                         <span style="font-size: 9.5px; font-weight: 400; color: #828282; white-space: nowrap;">Artwork No.</span>
                                       </div>
                                       <div style="padding: 2.5px 5px; flex: 1; border-bottom: 1px dashed #B0B0B0;">
                                         <span style="font-size: 10.5px; font-weight: 700; color: #202020;">${fd?.designCode || "-"}</span>
                                       </div>
                                     </div>
                                     <!-- Paper & GSM -->
                                     <div style="display: flex; align-items: stretch;">
                                       <div style="width: 67px; min-width: 67px; padding: 2.5px 3px; border-right: 1px solid #202020; background: #ffffff;">
                                         <span style="font-size: 9.5px; font-weight: 400; color: #828282; white-space: nowrap;">Paper & GSM</span>
                                       </div>
                                       <div style="padding: 2.5px 5px; flex: 1;">
                                         <span style="font-size: 10.5px; font-weight: 700; color: #202020;">${fd?.paper || "-"} ${fd?.gsm || ""}</span>
                                       </div>
                                     </div>
                                   </div>
                                   <!-- 2px Major Divider -->
                                   <div style="height: 2px; background: #202020; width: 100%;"></div>
                                   <!-- FRONT PROCESS BLOCK -->
                                   ${hasFrontData ? `
                                     <div style="background: #ffffff;">
                                       <div style="padding: 3px 5px; border-bottom: 1px dashed #B0B0B0;">
                                         <span style="font-size: 10px; font-weight: 800; color: #202020; text-transform: uppercase; letter-spacing: 0.5px;">FRONT PROCESS</span>
                                       </div>
                                       <!-- Printing -->
                                       <div style="display: flex; border-bottom: 1px dashed #B0B0B0; align-items: stretch;">
                                         <div style="width: 44px; min-width: 44px; padding: 2.5px 3px; border-right: 1px solid #202020; background: #ffffff;">
                                           <span style="font-size: 9.5px; font-weight: 400; color: #828282; white-space: nowrap;">Printing</span>
                                         </div>
                                         <div style="padding: 2.5px 5px; flex: 1;">
                                           <div style="display: flex; flex-wrap: wrap; align-items: center; gap: 3px;">
                                             ${processColors.map(c => {
                                const labelUpper = (c.label || "").toUpperCase();
                                const cmykColors = { C: "#00AEEF", M: "#EE1897", Y: "#FFF200", K: "#202020" };
                                const bgCol = cmykColors[labelUpper] || c.color || "#202020";
                                if (labelUpper.length > 1) {
                                  return `<span style="padding: 1px 4px; border-radius: 3px; background: ${bgCol}; color: #ffffff; font-size: 8px; font-weight: 700;">${labelUpper}</span>`;
                                }
                                return `<span style="width: 13px; height: 13px; border-radius: 50%; background: ${bgCol}; color: #ffffff; font-size: 8px; font-weight: 700; display: inline-flex; align-items: center; justify-content: center;">${labelUpper}</span>`;
                              }).join('')}
                                           </div>
                                           ${spl.f !== "None" ? `<div style="font-size: 10px; font-weight: 700; color: #202020; margin-top: 2px;">+ ${spl.f}</div>` : ''}
                                         </div>
                                       </div>
                                       <!-- Coating -->
                                       ${coating.f !== "None" ? `
                                         <div style="display: flex; border-bottom: 1px dashed #B0B0B0; align-items: stretch;">
                                           <div style="width: 72px; min-width: 72px; padding: 2.5px 3px; border-right: 1px solid #202020; background: #ffffff;">
                                             <span style="font-size: 9.5px; font-weight: 400; color: #828282; white-space: nowrap;">Coating</span>
                                           </div>
                                           <div style="padding: 2.5px 5px; flex: 1;">
                                             <span style="font-size: 10.5px; font-weight: 700; color: #202020;">${coating.f}</span>
                                           </div>
                                         </div>
                                       ` : ''}
                                       <!-- Lamination -->
                                       ${lam.f !== "None" ? `
                                         <div style="display: flex; border-bottom: 1px dashed #B0B0B0; align-items: stretch;">
                                           <div style="width: 72px; min-width: 72px; padding: 2.5px 3px; border-right: 1px solid #202020; background: #ffffff;">
                                             <span style="font-size: 9.5px; font-weight: 400; color: #828282; white-space: nowrap;">Lamination</span>
                                           </div>
                                           <div style="padding: 2.5px 5px; flex: 1;">
                                             <span style="font-size: 10.5px; font-weight: 700; color: #202020;">${lam.f}</span>
                                           </div>
                                         </div>
                                       ` : ''}
                                       <!-- Foil Stamping -->
                                        ${foil.f !== "None" ? `
                                          <div style="display: flex; border-bottom: 1px dashed #B0B0B0; align-items: stretch;">
                                            <div style="width: 72px; min-width: 72px; padding: 2.5px 3px; border-right: 1px solid #202020; background: #ffffff;">
                                              <span style="font-size: 9.5px; font-weight: 400; color: #828282; white-space: nowrap;">Foil Stamping</span>
                                            </div>
                                            <div style="padding: 2.5px 5px; flex: 1;">
                                              <span style="font-size: 10.5px; font-weight: 700; color: #202020;">${foil.f}</span>
                                            </div>
                                          </div>
                                        ` : ''}
                                        <!-- Spot UV -->
                                        ${(fd?.spotUvFront && fd.spotUvFront !== "NO") ? `
                                          <div style="display: flex; align-items: stretch;">
                                            <div style="width: 72px; min-width: 72px; padding: 2.5px 3px; border-right: 1px solid #202020; background: #ffffff;">
                                              <span style="font-size: 9.5px; font-weight: 400; color: #828282; white-space: nowrap;">Spot UV</span>
                                            </div>
                                            <div style="padding: 2.5px 5px; flex: 1;">
                                              <span style="font-size: 10.5px; font-weight: 700; color: #202020;">${fd.spotUvFront}</span>
                                            </div>
                                          </div>
                                        ` : ''}
                                       <div style="height: 2px; background: #202020; width: 100%;"></div>
                                     </div>
                                   ` : ''}
                                   <!-- BACK PROCESS BLOCK -->
                                   ${hasBackData ? `
                                     <div style="background: #ffffff;">
                                       <div style="padding: 3px 5px; border-bottom: 1px dashed #B0B0B0;">
                                         <span style="font-size: 10px; font-weight: 800; color: #202020; text-transform: uppercase; letter-spacing: 0.5px;">BACK PROCESS</span>
                                       </div>
                                       <!-- Printing -->
                                       <div style="display: flex; border-bottom: 1px dashed #B0B0B0; align-items: stretch;">
                                         <div style="width: 44px; min-width: 44px; padding: 2.5px 3px; border-right: 1px solid #202020; background: #ffffff;">
                                           <span style="font-size: 9.5px; font-weight: 400; color: #828282; white-space: nowrap;">Printing</span>
                                         </div>
                                         <div style="padding: 2.5px 5px; flex: 1;">
                                           <div style="display: flex; flex-wrap: wrap; align-items: center; gap: 3px;">
                                             ${insideColors.map(c => {
                                const labelUpper = (c.label || "").toUpperCase();
                                const cmykColors = { C: "#00AEEF", M: "#EE1897", Y: "#FFF200", K: "#202020" };
                                const bgCol = cmykColors[labelUpper] || c.color || "#202020";
                                if (labelUpper.length > 1) {
                                  return `<span style="padding: 1px 4px; border-radius: 3px; background: ${bgCol}; color: #ffffff; font-size: 8px; font-weight: 700;">${labelUpper}</span>`;
                                }
                                return `<span style="width: 13px; height: 13px; border-radius: 50%; background: ${bgCol}; color: #ffffff; font-size: 8px; font-weight: 700; display: inline-flex; align-items: center; justify-content: center;">${labelUpper}</span>`;
                              }).join('')}
                                           </div>
                                           ${spl.b !== "None" ? `<div style="font-size: 10px; font-weight: 700; color: #202020; margin-top: 2px;">+ ${spl.b}</div>` : ''}
                                         </div>
                                       </div>
                                       <!-- Coating -->
                                       ${coating.b !== "None" ? `
                                         <div style="display: flex; border-bottom: 1px dashed #B0B0B0; align-items: stretch;">
                                           <div style="width: 72px; min-width: 72px; padding: 2.5px 3px; border-right: 1px solid #202020; background: #ffffff;">
                                             <span style="font-size: 9.5px; font-weight: 400; color: #828282; white-space: nowrap;">Coating</span>
                                           </div>
                                           <div style="padding: 2.5px 5px; flex: 1;">
                                             <span style="font-size: 10.5px; font-weight: 700; color: #202020;">${coating.b}</span>
                                           </div>
                                         </div>
                                       ` : ''}
                                       <!-- Lamination -->
                                       ${lam.b !== "None" ? `
                                         <div style="display: flex; border-bottom: 1px dashed #B0B0B0; align-items: stretch;">
                                           <div style="width: 72px; min-width: 72px; padding: 2.5px 3px; border-right: 1px solid #202020; background: #ffffff;">
                                             <span style="font-size: 9.5px; font-weight: 400; color: #828282; white-space: nowrap;">Lamination</span>
                                           </div>
                                           <div style="padding: 2.5px 5px; flex: 1;">
                                             <span style="font-size: 10.5px; font-weight: 700; color: #202020;">${lam.b}</span>
                                           </div>
                                         </div>
                                       ` : ''}
                                       <!-- Foil Stamping -->
                                        ${foil.b !== "None" ? `
                                          <div style="display: flex; border-bottom: 1px dashed #B0B0B0; align-items: stretch;">
                                            <div style="width: 72px; min-width: 72px; padding: 2.5px 3px; border-right: 1px solid #202020; background: #ffffff;">
                                              <span style="font-size: 9.5px; font-weight: 400; color: #828282; white-space: nowrap;">Foil Stamping</span>
                                            </div>
                                            <div style="padding: 2.5px 5px; flex: 1;">
                                              <span style="font-size: 10.5px; font-weight: 700; color: #202020;">${foil.b}</span>
                                            </div>
                                          </div>
                                        ` : ''}
                                        <!-- Spot UV -->
                                        ${(fd?.spotUvBack && fd.spotUvBack !== "NO") ? `
                                          <div style="display: flex; align-items: stretch;">
                                            <div style="width: 72px; min-width: 72px; padding: 2.5px 3px; border-right: 1px solid #202020; background: #ffffff;">
                                              <span style="font-size: 9.5px; font-weight: 400; color: #828282; white-space: nowrap;">Spot UV</span>
                                            </div>
                                            <div style="padding: 2.5px 5px; flex: 1;">
                                              <span style="font-size: 10.5px; font-weight: 700; color: #202020;">${fd.spotUvBack}</span>
                                            </div>
                                          </div>
                                        ` : ''}
                                       <div style="height: 2px; background: #202020; width: 100%;"></div>
                                     </div>
                                   ` : ''}
                                   <!-- COMMON PROCESS BLOCK -->
                                   ${(() => {
                                     const activeProcesses = (fd?.commonProcesses || [
                                       { label: "Emboss", value: fd?.emboss || "NO" },
                                       { label: "Die Cut", value: fd?.dieCutting || "NO" },
                                       { label: "Pesting", value: fd?.pasting || "NO" }
                                     ]).filter(proc => {
                                       const val = String(proc?.value || "").trim().toLowerCase();
                                       return val !== "" && val !== "no" && val !== "none" && val !== "0" && val !== "false";
                                     });
                                     if (activeProcesses.length === 0) return '';
                                     return `
                                       <div style="background: #ffffff;">
                                         <div style="padding: 3px 5px; border-bottom: 1px dashed #B0B0B0;">
                                           <span style="font-size: 10px; font-weight: 800; color: #202020; text-transform: uppercase; letter-spacing: 0.5px;">COMMON PROCESS</span>
                                         </div>
                                         ${activeProcesses.map((proc, pIdx, arr) => `
                                           <div style="display: flex; ${pIdx < arr.length - 1 ? 'border-bottom: 1px dashed #B0B0B0;' : ''} align-items: stretch;">
                                             <div style="width: 44px; min-width: 44px; padding: 2.5px 3px; border-right: 1px solid #202020; background: #ffffff;">
                                               <span style="font-size: 9.5px; font-weight: 400; color: #828282; white-space: nowrap;">${proc.label}</span>
                                             </div>
                                             <div style="padding: 2.5px 5px; flex: 1;">
                                               <span style="font-size: 10.5px; font-weight: 700; color: #202020;">${proc.value}</span>
                                             </div>
                                           </div>
                                         `).join('')}
                                       </div>
                                       <div style="height: 2px; background: #202020; width: 100%;"></div>
                                     `;
                                   })()}
                                   <!-- DECISION / NOTES FOOTER -->
                                   ${shouldShowClientDecisionDetails ? `
                                     <div style="padding: 5px; background: #ffffff;">
                                       <div style="font-size: 8.5px; font-weight: 700; color: #828282; text-transform: uppercase; margin-bottom: 1px;">DECISION</div>
                                       <div style="font-size: 10.5px; font-weight: 700; color: ${actionColor}; text-transform: uppercase;">${getOutputDecisionLabel(viewingVerObj?.clientDecision || selectedAction || decision).toUpperCase()}</div>
                                       ${(viewingVerObj?.clientNotes || notes) ? `
                                         <div style="font-size: 8.5px; font-weight: 700; color: #828282; text-transform: uppercase; margin-top: 4px; margin-bottom: 1px;">NOTES</div>
                                         <div style="font-size: ${(String(viewingVerObj?.clientNotes || notes || '').length > 250 ? '7.5px' : String(viewingVerObj?.clientNotes || notes || '').length > 120 ? '8px' : '9px')}; font-weight: 700; color: #202020; line-height: ${(String(viewingVerObj?.clientNotes || notes || '').length > 120 ? '1.15' : '1.25')}; word-break: break-word;">${viewingVerObj?.clientNotes || notes}</div>
                                       ` : ''}
                                     </div>
                                   ` : ''}
                                 </div>
                              </div>
                            `;
                        }
                        const printWindow = window.open('', '_blank');
                        printWindow.document.write(`
                              <html>
                                <head>
                                  <title>Print Artwork - V${viewingVerObj?.versionNumber}</title>
                                  <script>
                                    window.totalImages = ${totalValidImages};
                                    window.loadedImages = 0;
                                    window.imageLoaded = function() {
                                      window.loadedImages++;
                                      if (window.loadedImages >= window.totalImages) {
                                        setTimeout(function() {
                                          window.print();
                                          window.close();
                                        }, 800);
                                      }
                                    };
                                  </script>
                                  <style>
                                     @import url('https://fonts.googleapis.com/css2?family=Inter:wght@400;600;700;800;900&display=swap');
                                     * { box-sizing: border-box; }
                                     body { font-family: 'Inter', sans-serif; margin: 0; padding: 12px; color: #202020; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
                                     .container { display: flex; align-items: stretch; width: 100%; border: 2px solid #202020; background: #ffffff; }
                                     .image-col { flex: 1; display: flex; align-items: flex-start; justify-content: center; padding: 4px; position: relative; }
                                     .image-col img { max-width: 100%; max-height: 96vh; object-fit: contain; display: block; }
                                     .image-col.baked-footer { display: flex; flex-direction: column; justify-content: flex-end; align-items: center; padding-bottom: 0 !important; }
                                     .image-col.baked-footer img { object-position: bottom center !important; }
                                     .sidebar-col { border-left: 2px solid #202020; display: flex; flex-direction: column; width: 160px; min-width: 160px; max-width: 160px; background: #ffffff; }
                                     @media print {
                                        html, body { height: 100% !important; margin: 0; padding: 0; }
                                        .container { gap: 0; height: 100vh !important; max-height: 188mm !important; border: 2px solid #202020; overflow: hidden !important; page-break-inside: avoid !important; page-break-after: always; }
                                        .container:not(:last-child) { page-break-after: always; }
                                        .image-col { height: auto !important; position: relative !important; display: flex; flex-direction: column; justify-content: flex-end; align-items: center; padding: 4px; overflow: visible; }
                                        .image-col.has-footer { padding-bottom: 60px !important; }
                                        .image-col.baked-footer { padding-bottom: 0 !important; }
                                        .image-col.baked-footer img { object-position: bottom center !important; }
                                        .image-col img { height: auto !important; max-height: 170mm !important; max-width: 100% !important; object-fit: contain; }
                                        .sidebar-col { height: 100% !important; max-height: 188mm !important; overflow: hidden !important; border-left: 2px solid #202020; width: 160px !important; min-width: 160px !important; max-width: 160px !important; page-break-inside: avoid !important; }
                                        .dynamic-html-footer { position: absolute !important; bottom: 0 !important; left: 0 !important; right: 0 !important; width: 100% !important; margin: 0 !important; border: none !important; border-top: 1px solid #202020 !important; border-radius: 0 !important; }
                                        @page { margin: 6mm; size: landscape; }
                                     }
                                   </style>
                                </head>
                                <body>
                                  ${pagesHtml}
                                </body>
                              </html>
                          `);
                        printWindow.document.close();
                        toast.close(loadingToastId);
                      } catch (err) {
                        console.error(err);
                        toast.close(loadingToastId);
                        toast({ title: "Failed to print artwork", status: "error" });
                      }
                    }}>
                      {allLinks.length > 1 ? 'Print All' : 'Print'}
                    </Button>
                  </VStack>
                  </Box>
                </Flex>
              ) : (
                <Box bg="white" minH="80px">
                  {shouldShowClientDecisionDetails && (
                    <>
                      <Box mb={2}>
                        <Text fontSize="10px" fontWeight="400" color="#828282" letterSpacing="0.5px" textTransform="uppercase" textAlign="left">
                          DECISION
                        </Text>
                        <Text
                          fontSize="15px"
                          fontWeight="700"
                          textTransform="uppercase"
                          textAlign="left"
                          color={
                            (viewingVerObj?.clientDecision || decision)?.toLowerCase().includes("approve") ||
                              (viewingVerObj?.clientDecision || decision)?.toLowerCase().includes("approved")
                              ? "#059669"
                              : (viewingVerObj?.clientDecision || decision)?.toLowerCase().includes("reject")
                                ? "#dc2626"
                                : "#d97706"
                          }
                        >
                          {getOutputDecisionLabel(viewingVerObj?.clientDecision || decision) || "APPROVED"}
                        </Text>
                      </Box>
                      {(viewingVerObj?.clientNotes || notes) && (
                        <Box mt={2}>
                          <Text fontSize="10px" fontWeight="400" color="#828282" letterSpacing="0.5px" textTransform="uppercase" textAlign="left">
                            NOTES
                          </Text>
                          <Text fontSize="13px" fontWeight="700" color="#202020" textAlign="left" wordBreak="break-word">
                            {viewingVerObj?.clientNotes || notes}
                          </Text>
                        </Box>
                      )}
                      {(viewingVerObj?.clientName || signature) && (
                        <Box mt={2}>
                          <Text fontSize="10px" fontWeight="400" color="#828282" letterSpacing="0.5px" textTransform="uppercase" textAlign="left">
                            AUTHORIZED SIGNATURE
                          </Text>
                          <Text fontSize="13px" fontWeight="700" color="#202020" textAlign="left" fontStyle="italic">
                            {viewingVerObj?.clientName || signature}
                          </Text>
                        </Box>
                      )}
                    </>
                  )}
                  <VStack spacing={2} mt={shouldShowClientDecisionDetails ? 4 : 0}>
                    <HStack w="100%" spacing={2}>
                      <Button flex="1" colorScheme="blue" size="sm" leftIcon={<FaDownload />} onClick={() => handleDownloadMedia('pdf')}>PDF</Button>
                      {allLinks && allLinks.length > 1 ? (
                        <Popover placement="top-end" closeOnBlur={true}>
                          <PopoverTrigger>
                            <Button flex="1" colorScheme="blue" variant="outline" size="sm" leftIcon={<FaDownload />} rightIcon={<FaChevronDown size={10} />}>
                              JPG
                            </Button>
                          </PopoverTrigger>
                          <PopoverContent w="180px" bg="white" borderColor="gray.200" shadow="xl" zIndex={3000}>
                            <PopoverArrow bg="white" />
                            <PopoverBody p={1} display="flex" flexDirection="column" gap={1}>
                              <Button size="sm" variant="ghost" justifyContent="flex-start" onClick={() => handleDownloadMedia('jpg')} color="blue.600" fontWeight="bold">
                                Download All
                              </Button>
                              <Divider borderColor="gray.100" my={1} />
                              <Box maxH="150px" overflowY="auto" display="flex" flexDirection="column" gap={1} sx={{
                                '&::-webkit-scrollbar': { width: '4px' },
                                '&::-webkit-scrollbar-track': { background: 'transparent' },
                                '&::-webkit-scrollbar-thumb': { background: '#cbd5e1', borderRadius: '10px' },
                              }}>
                                {allLinks.map((_, idx) => (
                                  <Button key={idx} size="xs" variant="ghost" justifyContent="flex-start" onClick={() => handleDownloadMedia('jpg', idx)} color="gray.600">
                                    Download Page {idx + 1}
                                  </Button>
                                ))}
                              </Box>
                            </PopoverBody>
                          </PopoverContent>
                        </Popover>
                      ) : (
                        <Button flex="1" colorScheme="blue" variant="outline" size="sm" leftIcon={<FaDownload />} onClick={() => handleDownloadMedia('jpg')}>JPG</Button>
                      )}
                    </HStack>
                    <Button w="100%" colorScheme="teal" variant="outline" size="sm" leftIcon={<FaPrint />} onClick={async () => {
                      if (!allLinks || allLinks.length === 0) {
                        toast({ title: "No image available to print", status: "info" });
                        return;
                      }
                      const loadingToastId = toast({
                        title: "Preparing Print...",
                        description: allLinks.length > 1 ? `Processing ${allLinks.length} pages. Please wait...` : "Please wait...",
                        status: "loading",
                        duration: null,
                        isClosable: false,
                      });
                      try {
                        const fd = getFooterDetails();
                        const coating = extractFB(fd?.coatingType);
                        const lam = extractFB(fd?.lamination);
                        const rawFoil = extractFB(fd?.foils);
                        const foil = { f: capitalizeFoil(rawFoil.f), b: capitalizeFoil(rawFoil.b) };
                        const spl = extractFB(fd?.splColours);
                        const processColors = fd?.processColors || [];
                        const insideColors = fd?.insideColors || [];
                        const hasFrontData = (processColors && processColors.length > 0) || coating.f !== "None" || lam.f !== "None" || foil.f !== "None" || spl.f !== "None" || (fd?.spotUvFront && fd.spotUvFront !== "NO");
                        const hasBackData = (insideColors && insideColors.length > 0) || coating.b !== "None" || lam.b !== "None" || foil.b !== "None" || spl.b !== "None" || (fd?.spotUvBack && fd.spotUvBack !== "NO");
                        let base64Logo = Logo;
                        if (Logo && typeof Logo === "string" && !Logo.startsWith("data:")) {
                          try {
                            const logoUrl = Logo.startsWith("/") ? `${window.location.origin}${Logo}` : Logo;
                            const res = await fetch(logoUrl);
                            if (res.ok) {
                              const blob = await res.blob();
                              const reader = new FileReader();
                              base64Logo = await new Promise((resolve) => {
                                reader.onloadend = () => resolve(reader.result);
                                reader.readAsDataURL(blob);
                              });
                            }
                          } catch (err) {
                            console.warn("Could not fetch logo PNG for print window", err);
                          }
                        }
                        let pagesHtml = "";
                        let totalValidImages = 0;
                        for (let i = 0; i < allLinks.length; i++) {
                          const imgUrl = (viewingVerObj?.clientAnnotations && viewingVerObj.clientAnnotations.length > i && viewingVerObj.clientAnnotations[i])
                            ? viewingVerObj.clientAnnotations[i]
                            : allLinks[i]?.url;
                          if (imgUrl) totalValidImages++;
                        }
                        for (let i = 0; i < allLinks.length; i++) {
                          const imgUrl = (viewingVerObj?.clientAnnotations && viewingVerObj.clientAnnotations.length > i && viewingVerObj.clientAnnotations[i])
                            ? viewingVerObj.clientAnnotations[i]
                            : allLinks[i]?.url;
                          if (!imgUrl) continue;
                          const imageHasBakedFooter = !!(viewingVerObj?.clientAnnotations && viewingVerObj.clientAnnotations.length > i && viewingVerObj.clientAnnotations[i]);
                          const userDecision = viewingVerObj?.clientDecision || selectedAction || decision;
                          let actionColor = "#FFA800";
                          let actionText = "Need Correction";
                          let actionIcon = "!";
                          if (isApprovedDecision(userDecision)) {
                            actionColor = "#059669";
                            actionText = "Approved";
                            actionIcon = "✓";
                          } else if (isRejectedDecision(userDecision)) {
                            actionColor = "#DC2626";
                            actionText = "Rejected";
                            actionIcon = "✕";
                          } else if (isCorrectionDecision(userDecision)) {
                            actionColor = "#D97706";
                            actionText = "Need Correction";
                            actionIcon = "!";
                          }
                          const signature = viewingVerObj?.clientName || "";
                          pagesHtml += `
                               <div class="container">
                                 <div class="image-col ${!imageHasBakedFooter && shouldShowClientDecisionDetails ? 'has-footer' : ''} ${imageHasBakedFooter ? 'baked-footer' : ''}">
                                   <img src="${resolveAnnotationUrl(imgUrl)}" onload="window.imageLoaded && window.imageLoaded()" onerror="window.imageLoaded && window.imageLoaded()" />
                                   ${!imageHasBakedFooter && shouldShowClientDecisionDetails ? `
                                     <div class="dynamic-html-footer" style="position: absolute !important; bottom: 0 !important; left: 0 !important; right: 0 !important; width: 100% !important; margin: 0 !important; border: none !important; border-top: 1px solid #202020 !important; border-radius: 0 !important; padding: 12px 16px; background-color: #FFFFFF; display: flex; align-items: center; justify-content: space-between; box-sizing: border-box; font-family: 'Inter', sans-serif;">
                                       <div style="display: flex; align-items: center; gap: 15px;">
                                         <div style="background-color: ${actionColor}; color: #FFFFFF; font-weight: 800; font-size: 13px; padding: 6px 14px; border-radius: 99px; display: inline-flex; align-items: center; gap: 6px; letter-spacing: 0.5px;">
                                           <span style="font-family: Arial, sans-serif; font-size: 14px; font-weight: 900;">${actionIcon}</span>
                                           <span>${actionText.toUpperCase()}</span>
                                         </div>
                                         <div style="color: #64748B; font-weight: 600; font-size: 12px;">
                                           ${formatDateTimeForDisplay(viewingVerObj?.decisionAt || new Date())}
                                         </div>
                                       </div>
                                       ${signature ? `
                                         <div style="display: flex; align-items: center; gap: 8px; color: #94A3B8; font-size: 12px; font-weight: 600;">
                                           <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" style="display: inline-block; vertical-align: middle; margin-right: 4px;"><path d="M12 12c2.21 0 4-1.79 4-4s-1.79-4-4-4-4 1.79-4 4 1.79 4 4 4zm0 2c-2.67 0-8 1.34-8 4v2h16v-2c0-2.66-5.33-4-8-4z"/></svg>
                                           <span>${getOutputAuthLabel(userDecision)}: <strong style="color: ${actionColor}; font-size: 13px; font-weight: 800;">${signature.toUpperCase()}</strong></span>
                                         </div>
                                       ` : ''}
                                     </div>
                                   ` : ''}
                                 </div>
                                   <div class="sidebar-col">
                                   <!-- HEADER ROW -->
                                   <div style="display: flex; justify-content: space-between; align-items: center; padding: 3px 5px; background: #ffffff; width: 100%; box-sizing: border-box; gap: 6px;">
                                     <div style="flex-shrink: 0;">
                                       <img src="${base64Logo}" alt="Logo" style="height: 15px; max-height: 15px; display: block; object-fit: contain;" />
                                     </div>
                                     <div style="text-align: right; flex-shrink: 0; min-width: 0;">
                                       <div style="font-size: 7.5px; font-weight: 400; color: #828282; text-transform: uppercase; letter-spacing: 0.5px; margin-bottom: 0;">STATUS</div>
                                       <div style="font-size: 10.5px; font-weight: 700; color: #202020; line-height: 1.1; white-space: nowrap;">
                                         ${shouldShowClientDecisionDetails && (viewingVerObj?.clientDecision === 'Approved' || (selectedViewingVersion === artWork?.currentVersion && decision === 'Approve'))
                              ? "Final Approval"
                              : (viewingVersionLabel ? `Version ${viewingVersionLabel.replace('V', '')}` : `Version ${artWork?.currentVersion || 1}`)}
                                       </div>
                                     </div>
                                   </div>
                                   <!-- 2px Major Divider -->
                                   <div style="height: 2px; background: #202020; width: 100%;"></div>
                                   <!-- JOB INFO BLOCK -->
                                   <div style="background: #ffffff;">
                                     <!-- Product -->
                                     <div style="display: flex; align-items: stretch;">
                                       <div style="width: 44px; min-width: 44px; padding: 2.5px 3px; border-right: 1px solid #202020; border-bottom: 1px dashed #B0B0B0; background: #ffffff;">
                                         <span style="font-size: 9.5px; font-weight: 400; color: #828282; white-space: nowrap;">Product</span>
                                       </div>
                                       <div style="padding: 2.5px 5px; flex: 1; border-bottom: 1px dashed #B0B0B0;">
                                         <span style="font-size: 10.5px; font-weight: 700; color: #202020; word-break: break-all; overflow-wrap: anywhere;">${fd?.jobName || "-"}</span>
                                       </div>
                                     </div>
                                     <!-- Client -->
                                     <div style="display: flex; align-items: stretch;">
                                       <div style="width: 44px; min-width: 44px; padding: 2.5px 3px; border-right: 1px solid #202020; border-bottom: 1px dashed #B0B0B0; background: #ffffff;">
                                         <span style="font-size: 9.5px; font-weight: 400; color: #828282; white-space: nowrap;">Client</span>
                                       </div>
                                       <div style="padding: 2.5px 5px; flex: 1; border-bottom: 1px dashed #B0B0B0;">
                                         <span style="font-size: 10.5px; font-weight: 700; color: #202020; word-break: break-word;">${fd?.clientName || "-"}</span>
                                       </div>
                                     </div>
                                     <!-- Date -->
                                     <div style="display: flex; align-items: stretch;">
                                       <div style="width: 44px; min-width: 44px; padding: 2.5px 3px; border-right: 1px solid #202020; border-bottom: 1px dashed #B0B0B0; background: #ffffff;">
                                         <span style="font-size: 9.5px; font-weight: 400; color: #828282; white-space: nowrap;">Date</span>
                                       </div>
                                       <div style="padding: 2.5px 5px; flex: 1; border-bottom: 1px dashed #B0B0B0;">
                                         <span style="font-size: 10.5px; font-weight: 700; color: #202020;">${fd?.date || "-"}</span>
                                       </div>
                                     </div>
                                     <!-- Size -->
                                     <div style="display: flex; align-items: stretch;">
                                       <div style="width: 44px; min-width: 44px; padding: 2.5px 3px; border-right: 1px solid #202020; border-bottom: 1px dashed #B0B0B0; background: #ffffff;">
                                         <span style="font-size: 9.5px; font-weight: 400; color: #828282; white-space: nowrap;">Size</span>
                                       </div>
                                       <div style="padding: 2.5px 5px; flex: 1; border-bottom: 1px dashed #B0B0B0;">
                                         <span style="font-size: 10.5px; font-weight: 700; color: #202020;">${fd?.size ? `${fd.size} MM` : "-"}</span>
                                       </div>
                                     </div>
                                     <!-- Artwork No. -->
                                     <div style="display: flex; align-items: stretch;">
                                       <div style="width: 67px; min-width: 67px; padding: 2.5px 3px; border-right: 1px solid #202020; border-bottom: 1px dashed #B0B0B0; background: #ffffff;">
                                         <span style="font-size: 9.5px; font-weight: 400; color: #828282; white-space: nowrap;">Artwork No.</span>
                                       </div>
                                       <div style="padding: 2.5px 5px; flex: 1; border-bottom: 1px dashed #B0B0B0;">
                                         <span style="font-size: 10.5px; font-weight: 700; color: #202020;">${fd?.designCode || "-"}</span>
                                       </div>
                                     </div>
                                     <!-- Paper & GSM -->
                                     <div style="display: flex; align-items: stretch;">
                                       <div style="width: 67px; min-width: 67px; padding: 2.5px 3px; border-right: 1px solid #202020; background: #ffffff;">
                                         <span style="font-size: 9.5px; font-weight: 400; color: #828282; white-space: nowrap;">Paper & GSM</span>
                                       </div>
                                       <div style="padding: 2.5px 5px; flex: 1;">
                                         <span style="font-size: 10.5px; font-weight: 700; color: #202020;">${fd?.paper || "-"} ${fd?.gsm || ""}</span>
                                       </div>
                                     </div>
                                   </div>
                                   <!-- 2px Major Divider -->
                                   <div style="height: 2px; background: #202020; width: 100%;"></div>
                                   <!-- FRONT PROCESS BLOCK -->
                                   ${hasFrontData ? `
                                     <div style="background: #ffffff;">
                                       <div style="padding: 3px 5px; border-bottom: 1px dashed #B0B0B0;">
                                         <span style="font-size: 10px; font-weight: 800; color: #202020; text-transform: uppercase; letter-spacing: 0.5px;">FRONT PROCESS</span>
                                       </div>
                                       <!-- Printing -->
                                       <div style="display: flex; border-bottom: 1px dashed #B0B0B0; align-items: stretch;">
                                         <div style="width: 44px; min-width: 44px; padding: 2.5px 3px; border-right: 1px solid #202020; background: #ffffff;">
                                           <span style="font-size: 9.5px; font-weight: 400; color: #828282; white-space: nowrap;">Printing</span>
                                         </div>
                                         <div style="padding: 2.5px 5px; flex: 1;">
                                           <div style="display: flex; flex-wrap: wrap; align-items: center; gap: 3px;">
                                             ${processColors.map(c => {
                                const labelUpper = (c.label || "").toUpperCase();
                                const cmykColors = { C: "#00AEEF", M: "#EE1897", Y: "#FFF200", K: "#202020" };
                                const bgCol = cmykColors[labelUpper] || c.color || "#202020";
                                if (labelUpper.length > 1) {
                                  return `<span style="padding: 1px 4px; border-radius: 3px; background: ${bgCol}; color: #ffffff; font-size: 8px; font-weight: 700;">${labelUpper}</span>`;
                                }
                                return `<span style="width: 13px; height: 13px; border-radius: 50%; background: ${bgCol}; color: #ffffff; font-size: 8px; font-weight: 700; display: inline-flex; align-items: center; justify-content: center;">${labelUpper}</span>`;
                              }).join('')}
                                           </div>
                                           ${spl.f !== "None" ? `<div style="font-size: 10px; font-weight: 700; color: #202020; margin-top: 2px;">+ ${spl.f}</div>` : ''}
                                         </div>
                                       </div>
                                       <!-- Coating -->
                                       ${coating.f !== "None" ? `
                                         <div style="display: flex; border-bottom: 1px dashed #B0B0B0; align-items: stretch;">
                                           <div style="width: 72px; min-width: 72px; padding: 2.5px 3px; border-right: 1px solid #202020; background: #ffffff;">
                                             <span style="font-size: 9.5px; font-weight: 400; color: #828282; white-space: nowrap;">Coating</span>
                                           </div>
                                           <div style="padding: 2.5px 5px; flex: 1;">
                                             <span style="font-size: 10.5px; font-weight: 700; color: #202020;">${coating.f}</span>
                                           </div>
                                         </div>
                                       ` : ''}
                                       <!-- Lamination -->
                                       ${lam.f !== "None" ? `
                                         <div style="display: flex; border-bottom: 1px dashed #B0B0B0; align-items: stretch;">
                                           <div style="width: 72px; min-width: 72px; padding: 2.5px 3px; border-right: 1px solid #202020; background: #ffffff;">
                                             <span style="font-size: 9.5px; font-weight: 400; color: #828282; white-space: nowrap;">Lamination</span>
                                           </div>
                                           <div style="padding: 2.5px 5px; flex: 1;">
                                             <span style="font-size: 10.5px; font-weight: 700; color: #202020;">${lam.f}</span>
                                           </div>
                                         </div>
                                       ` : ''}
                                       <!-- Foil Stamping -->
                                        ${foil.f !== "None" ? `
                                          <div style="display: flex; border-bottom: 1px dashed #B0B0B0; align-items: stretch;">
                                            <div style="width: 72px; min-width: 72px; padding: 2.5px 3px; border-right: 1px solid #202020; background: #ffffff;">
                                              <span style="font-size: 9.5px; font-weight: 400; color: #828282; white-space: nowrap;">Foil Stamping</span>
                                            </div>
                                            <div style="padding: 2.5px 5px; flex: 1;">
                                              <span style="font-size: 10.5px; font-weight: 700; color: #202020;">${foil.f}</span>
                                            </div>
                                          </div>
                                        ` : ''}
                                        <!-- Spot UV -->
                                        ${(fd?.spotUvFront && fd.spotUvFront !== "NO") ? `
                                          <div style="display: flex; align-items: stretch;">
                                            <div style="width: 72px; min-width: 72px; padding: 2.5px 3px; border-right: 1px solid #202020; background: #ffffff;">
                                              <span style="font-size: 9.5px; font-weight: 400; color: #828282; white-space: nowrap;">Spot UV</span>
                                            </div>
                                            <div style="padding: 2.5px 5px; flex: 1;">
                                              <span style="font-size: 10.5px; font-weight: 700; color: #202020;">${fd.spotUvFront}</span>
                                            </div>
                                          </div>
                                        ` : ''}
                                       <div style="height: 2px; background: #202020; width: 100%;"></div>
                                     </div>
                                   ` : ''}
                                   <!-- BACK PROCESS BLOCK -->
                                   ${hasBackData ? `
                                     <div style="background: #ffffff;">
                                       <div style="padding: 3px 5px; border-bottom: 1px dashed #B0B0B0;">
                                         <span style="font-size: 10px; font-weight: 800; color: #202020; text-transform: uppercase; letter-spacing: 0.5px;">BACK PROCESS</span>
                                       </div>
                                       <!-- Printing -->
                                       <div style="display: flex; border-bottom: 1px dashed #B0B0B0; align-items: stretch;">
                                         <div style="width: 44px; min-width: 44px; padding: 2.5px 3px; border-right: 1px solid #202020; background: #ffffff;">
                                           <span style="font-size: 9.5px; font-weight: 400; color: #828282; white-space: nowrap;">Printing</span>
                                         </div>
                                         <div style="padding: 2.5px 5px; flex: 1;">
                                           <div style="display: flex; flex-wrap: wrap; align-items: center; gap: 3px;">
                                             ${insideColors.map(c => {
                                const labelUpper = (c.label || "").toUpperCase();
                                const cmykColors = { C: "#00AEEF", M: "#EE1897", Y: "#FFF200", K: "#202020" };
                                const bgCol = cmykColors[labelUpper] || c.color || "#202020";
                                if (labelUpper.length > 1) {
                                  return `<span style="padding: 1px 4px; border-radius: 3px; background: ${bgCol}; color: #ffffff; font-size: 8px; font-weight: 700;">${labelUpper}</span>`;
                                }
                                return `<span style="width: 13px; height: 13px; border-radius: 50%; background: ${bgCol}; color: #ffffff; font-size: 8px; font-weight: 700; display: inline-flex; align-items: center; justify-content: center;">${labelUpper}</span>`;
                              }).join('')}
                                           </div>
                                           ${spl.b !== "None" ? `<div style="font-size: 10px; font-weight: 700; color: #202020; margin-top: 2px;">+ ${spl.b}</div>` : ''}
                                         </div>
                                       </div>
                                       <!-- Coating -->
                                       ${coating.b !== "None" ? `
                                         <div style="display: flex; border-bottom: 1px dashed #B0B0B0; align-items: stretch;">
                                           <div style="width: 72px; min-width: 72px; padding: 2.5px 3px; border-right: 1px solid #202020; background: #ffffff;">
                                             <span style="font-size: 9.5px; font-weight: 400; color: #828282; white-space: nowrap;">Coating</span>
                                           </div>
                                           <div style="padding: 2.5px 5px; flex: 1;">
                                             <span style="font-size: 10.5px; font-weight: 700; color: #202020;">${coating.b}</span>
                                           </div>
                                         </div>
                                       ` : ''}
                                       <!-- Lamination -->
                                       ${lam.b !== "None" ? `
                                         <div style="display: flex; border-bottom: 1px dashed #B0B0B0; align-items: stretch;">
                                           <div style="width: 72px; min-width: 72px; padding: 2.5px 3px; border-right: 1px solid #202020; background: #ffffff;">
                                             <span style="font-size: 9.5px; font-weight: 400; color: #828282; white-space: nowrap;">Lamination</span>
                                           </div>
                                           <div style="padding: 2.5px 5px; flex: 1;">
                                             <span style="font-size: 10.5px; font-weight: 700; color: #202020;">${lam.b}</span>
                                           </div>
                                         </div>
                                       ` : ''}
                                       <!-- Foil Stamping -->
                                        ${foil.b !== "None" ? `
                                          <div style="display: flex; border-bottom: 1px dashed #B0B0B0; align-items: stretch;">
                                            <div style="width: 72px; min-width: 72px; padding: 2.5px 3px; border-right: 1px solid #202020; background: #ffffff;">
                                              <span style="font-size: 9.5px; font-weight: 400; color: #828282; white-space: nowrap;">Foil Stamping</span>
                                            </div>
                                            <div style="padding: 2.5px 5px; flex: 1;">
                                              <span style="font-size: 10.5px; font-weight: 700; color: #202020;">${foil.b}</span>
                                            </div>
                                          </div>
                                        ` : ''}
                                        <!-- Spot UV -->
                                        ${(fd?.spotUvBack && fd.spotUvBack !== "NO") ? `
                                          <div style="display: flex; align-items: stretch;">
                                            <div style="width: 72px; min-width: 72px; padding: 2.5px 3px; border-right: 1px solid #202020; background: #ffffff;">
                                              <span style="font-size: 9.5px; font-weight: 400; color: #828282; white-space: nowrap;">Spot UV</span>
                                            </div>
                                            <div style="padding: 2.5px 5px; flex: 1;">
                                              <span style="font-size: 10.5px; font-weight: 700; color: #202020;">${fd.spotUvBack}</span>
                                            </div>
                                          </div>
                                        ` : ''}
                                       <div style="height: 2px; background: #202020; width: 100%;"></div>
                                     </div>
                                   ` : ''}
                                   <!-- COMMON PROCESS BLOCK -->
                                   ${(() => {
                                     const activeProcesses = (fd?.commonProcesses || [
                                       { label: "Emboss", value: fd?.emboss || "NO" },
                                       { label: "Die Cut", value: fd?.dieCutting || "NO" },
                                       { label: "Pesting", value: fd?.pasting || "NO" }
                                     ]).filter(proc => {
                                       const val = String(proc?.value || "").trim().toLowerCase();
                                       return val !== "" && val !== "no" && val !== "none" && val !== "0" && val !== "false";
                                     });
                                     if (activeProcesses.length === 0) return '';
                                     return `
                                       <div style="background: #ffffff;">
                                         <div style="padding: 3px 5px; border-bottom: 1px dashed #B0B0B0;">
                                           <span style="font-size: 10px; font-weight: 800; color: #202020; text-transform: uppercase; letter-spacing: 0.5px;">COMMON PROCESS</span>
                                         </div>
                                         ${activeProcesses.map((proc, pIdx, arr) => `
                                           <div style="display: flex; ${pIdx < arr.length - 1 ? 'border-bottom: 1px dashed #B0B0B0;' : ''} align-items: stretch;">
                                             <div style="width: 44px; min-width: 44px; padding: 2.5px 3px; border-right: 1px solid #202020; background: #ffffff;">
                                               <span style="font-size: 9.5px; font-weight: 400; color: #828282; white-space: nowrap;">${proc.label}</span>
                                             </div>
                                             <div style="padding: 2.5px 5px; flex: 1;">
                                               <span style="font-size: 10.5px; font-weight: 700; color: #202020;">${proc.value}</span>
                                             </div>
                                           </div>
                                         `).join('')}
                                       </div>
                                       <div style="height: 2px; background: #202020; width: 100%;"></div>
                                     `;
                                   })()}
                                   <!-- DECISION / NOTES FOOTER -->
                                   ${shouldShowClientDecisionDetails ? `
                                     <div style="padding: 5px; background: #ffffff;">
                                       <div style="font-size: 8.5px; font-weight: 700; color: #828282; text-transform: uppercase; margin-bottom: 1px;">DECISION</div>
                                       <div style="font-size: 10.5px; font-weight: 700; color: ${actionColor}; text-transform: uppercase;">${getOutputDecisionLabel(viewingVerObj?.clientDecision || selectedAction || decision).toUpperCase()}</div>
                                       ${(viewingVerObj?.clientNotes || notes) ? `
                                         <div style="font-size: 8.5px; font-weight: 700; color: #828282; text-transform: uppercase; margin-top: 4px; margin-bottom: 1px;">NOTES</div>
                                         <div style="font-size: ${(String(viewingVerObj?.clientNotes || notes || '').length > 250 ? '7.5px' : String(viewingVerObj?.clientNotes || notes || '').length > 120 ? '8px' : '9px')}; font-weight: 700; color: #202020; line-height: ${(String(viewingVerObj?.clientNotes || notes || '').length > 120 ? '1.15' : '1.25')}; word-break: break-word;">${viewingVerObj?.clientNotes || notes}</div>
                                       ` : ''}
                                     </div>
                                   ` : ''}
                                 </div>
                              </div>
                            `;
                        }
                        const printWindow = window.open('', '_blank');
                        printWindow.document.write(`
                              <html>
                                <head>
                                  <title>Print Artwork - V${viewingVerObj?.versionNumber}</title>
                                  <script>
                                    window.totalImages = ${totalValidImages};
                                    window.loadedImages = 0;
                                    window.imageLoaded = function() {
                                      window.loadedImages++;
                                      if (window.loadedImages >= window.totalImages) {
                                        setTimeout(function() {
                                          window.print();
                                          window.close();
                                        }, 800);
                                      }
                                    };
                                  </script>
                                  <style>
                                     @import url('https://fonts.googleapis.com/css2?family=Inter:wght@400;600;700;800;900&display=swap');
                                     * { box-sizing: border-box; }
                                     body { font-family: 'Inter', sans-serif; margin: 0; padding: 12px; color: #202020; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
                                     .container { display: flex; align-items: stretch; width: 100%; border: 2px solid #202020; background: #ffffff; }
                                     .image-col { flex: 1; display: flex; align-items: flex-start; justify-content: center; padding: 4px; position: relative; }
                                     .image-col img { max-width: 100%; max-height: 96vh; object-fit: contain; display: block; }
                                     .image-col.baked-footer { display: flex; flex-direction: column; justify-content: flex-end; align-items: center; padding-bottom: 0 !important; }
                                     .image-col.baked-footer img { object-position: bottom center !important; }
                                     .sidebar-col { border-left: 2px solid #202020; display: flex; flex-direction: column; width: 160px; min-width: 160px; max-width: 160px; background: #ffffff; }
                                     @media print {
                                        html, body { height: 100% !important; margin: 0; padding: 0; }
                                        .container { gap: 0; height: 100vh !important; max-height: 188mm !important; border: 2px solid #202020; overflow: hidden !important; page-break-inside: avoid !important; page-break-after: always; }
                                        .container:not(:last-child) { page-break-after: always; }
                                        .image-col { height: auto !important; position: relative !important; display: flex; flex-direction: column; justify-content: flex-end; align-items: center; padding: 4px; overflow: visible; }
                                        .image-col.has-footer { padding-bottom: 60px !important; }
                                        .image-col.baked-footer { padding-bottom: 0 !important; }
                                        .image-col.baked-footer img { object-position: bottom center !important; }
                                        .image-col img { height: auto !important; max-height: 170mm !important; max-width: 100% !important; object-fit: contain; }
                                        .sidebar-col { height: 100% !important; max-height: 188mm !important; overflow: hidden !important; border-left: 2px solid #202020; width: 160px !important; min-width: 160px !important; max-width: 160px !important; page-break-inside: avoid !important; }
                                        .dynamic-html-footer { position: absolute !important; bottom: 0 !important; left: 0 !important; right: 0 !important; width: 100% !important; margin: 0 !important; border: none !important; border-top: 1px solid #202020 !important; border-radius: 0 !important; }
                                        @page { margin: 6mm; size: landscape; }
                                     }
                                   </style>
                                </head>
                                <body>
                                  ${pagesHtml}
                                </body>
                              </html>
                          `);
                        printWindow.document.close();
                        toast.close(loadingToastId);
                      } catch (err) {
                        console.error(err);
                        toast.close(loadingToastId);
                        toast({ title: "Failed to print artwork", status: "error" });
                      }
                    }}>
                      {allLinks.length > 1 ? 'Print All' : 'Print'}
                    </Button>
                  </VStack>
                </Box>
              )}
            </Box>
          </Box>
        </Box>
      </Flex>
      {/* 📎 FILE ATTACHMENT MODAL */}
      <Modal isOpen={isAttachmentModalOpen} onClose={onAttachmentModalClose} closeOnOverlayClick={false} closeOnEsc={false} isCentered size="md">
        <ModalOverlay bg="blackAlpha.600" backdropFilter="blur(4px)" />
        <ModalContent borderRadius="xl" shadow="2xl" p={2}>
          <ModalHeader fontSize="md" fontWeight="bold" color="gray.800" pb={1}>
            Upload Approved Artwork Design
          </ModalHeader>
          <ModalBody pb={4}>
            <Text fontSize="xs" color="gray.600" mb={3}>
              <strong>Allowed formats:</strong> JPG, PNG, PDF (Max file size: <strong>30 MB</strong>).
            </Text>

            <Box
              border="2px dashed"
              borderColor={fileUploadError ? "red.400" : "blue.200"}
              bg={fileUploadError ? "red.50" : "blue.50"}
              borderRadius="lg"
              p={4}
              textAlign="center"
              cursor="pointer"
              _hover={{ bg: fileUploadError ? "red.100" : "blue.100", borderColor: fileUploadError ? "red.500" : "blue.400" }}
              onClick={() => {
                if (clientAttachments && clientAttachments.length >= 1) {
                  setFileUploadError('Only one artwork image can be uploaded.');
                  return;
                }
                document.getElementById('client-file-input-modal')?.click();
              }}
            >
              <Input
                id="client-file-input-modal"
                type="file"
                display="none"
                accept=".jpg,.jpeg,.png,.pdf"
                onChange={handleFileUpload}
              />
              <Text fontSize="sm" fontWeight="bold" color={fileUploadError ? "red.700" : "blue.700"}>
                {uploadingFiles ? "Uploading..." : "Click to Upload File"}
              </Text>
              <Text fontSize="10px" color={fileUploadError ? "red.500" : "blue.500"} mt={1}>
                JPG, PNG or PDF up to 30 MB
              </Text>
            </Box>

            {/* The signed copy may also be given as a link (the upload is not served on every server) */}
            <Text fontSize="xs" color="gray.600" mt={3} mb={1}>
              Or paste a link to the signed copy (Google Drive or any web link):
            </Text>
            <Input
              size="sm"
              placeholder="https://..."
              value={attachmentLink}
              onChange={(e) => {
                const typed = e.target.value;
                const link = typed.trim();
                const isLink = /^https?:\/\/\S+$/i.test(link);
                setAttachmentLink(typed);
                setClientAttachments(isLink ? [link] : []);
                setFileUploadError(link && !isLink ? "Paste a web link that starts with https://" : "");
              }}
            />

            {fileUploadError && (
              <Text color="red.500" fontSize="11px" fontWeight="bold" mt={2} textAlign="left">
                ⚠️ {fileUploadError}
              </Text>
            )}

            {clientAttachments && clientAttachments.length > 0 && (
              <VStack align="stretch" mt={3} spacing={2}>
                <Text fontSize="xs" fontWeight="bold" color="gray.700">Attached Files:</Text>
                {clientAttachments.map((filePath, idx) => {
                  const filename = filePath.split('/').pop();
                  return (
                    <Flex key={idx} align="center" justify="space-between" bg="gray.100" p={2} borderRadius="md">
                      <HStack spacing={2}>
                        <Tag size="sm" colorScheme="blue">FILE</Tag>
                        <Text fontSize="xs" fontWeight="medium" isTruncated maxW="220px">{filename}</Text>
                      </HStack>
                      <IconButton
                        aria-label="Remove attachment"
                        icon={<FaTimes size={10} />}
                        size="xs"
                        colorScheme="red"
                        variant="ghost"
                        onClick={() => removeAttachment(filePath)}
                      />
                    </Flex>
                  );
                })}
              </VStack>
            )}

            <Flex mt={6} gap={3} justify="flex-end">
              {/* The sender asked for the signed copy; the client may still approve without it, once they confirm */}
              <Button
                variant="outline"
                colorScheme="gray"
                size="sm"
                onClick={onConfirmSkipModalOpen}
              >
                Proceed Without File
              </Button>
              <Button
                colorScheme="blue"
                size="sm"
                isLoading={uploadingFiles || !!submittingDecision}
                isDisabled={clientAttachments.length === 0}
                onClick={() => {
                  onAttachmentModalClose();
                  executeSubmit('Approve');
                }}
              >
                Submit Approval
              </Button>
            </Flex>
          </ModalBody>
        </ModalContent>
      </Modal>

      {/* Approving without the signed copy: asked once more */}
      <Modal isOpen={isConfirmSkipModalOpen} onClose={onConfirmSkipModalClose} isCentered size="sm">
        <ModalOverlay bg="blackAlpha.700" backdropFilter="blur(2px)" />
        <ModalContent borderRadius="xl" shadow="2xl">
          <ModalHeader fontSize="sm" fontWeight="bold" color="gray.800" pb={1}>
            Proceed Without Attachment?
          </ModalHeader>
          <ModalCloseButton />
          <ModalBody pb={4}>
            <Text fontSize="xs" color="gray.600">
              Are you sure you want to proceed without uploading an image/file?
            </Text>
            <Flex mt={5} gap={3} justify="flex-end">
              <Button
                size="sm"
                variant="ghost"
                onClick={onConfirmSkipModalClose}
              >
                No, Go Back
              </Button>
              <Button
                size="sm"
                colorScheme="red"
                isLoading={!!submittingDecision}
                onClick={() => {
                  setClientAttachments([]);
                  setAttachmentLink('');
                  onConfirmSkipModalClose();
                  onAttachmentModalClose();
                  executeSubmit('Approve', []);
                }}
              >
                Yes, Proceed
              </Button>
            </Flex>
          </ModalBody>
        </ModalContent>
      </Modal>
    </Flex>
  );
}