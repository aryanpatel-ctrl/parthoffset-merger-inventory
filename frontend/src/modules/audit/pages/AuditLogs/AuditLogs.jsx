import { useState, useEffect } from "react";
import { isThreeDimensional, useCategoryLookup } from "../../../../shared/categoryRules";
import { useUser } from "../../../../Admin/context/UserContext";
import ListingLayout from "../../../../Admin/layouts/ListingLayout";
import { Helmet } from "react-helmet";
import CustomSelect from "../../../../shared/components/forms/CustomSelect";
import CustomFormLabel from "../../../../shared/components/forms/CustomFormLabel";
import { formatDateTimeForDisplay as formatDateTime } from "../../../../utils/dateHelpers";
import {
  Text,
  Badge,
  HStack,
  VStack,
  Select,
  FormControl,
  FormLabel,
  Box,
  IconButton,
  Modal,
  ModalOverlay,
  ModalContent,
  ModalHeader,
  ModalBody,
  ModalCloseButton,
  useDisclosure,
  useColorModeValue,
  Table,
  Thead,
  Tbody,
  Tr,
  Th,
  Td,
  Divider,
  Tooltip,
  Flex,
  Spinner,
  Link,
  Image,
} from "@chakra-ui/react";
import { FiEye } from "react-icons/fi";

const serverUrl = import.meta.env.VITE_SERVER_URL;

// ─────────────────────────────────────────────────────────────
// CLIENT-SIDE LOCALSTORAGE CACHE (with TTL, zero new deps)
// ─────────────────────────────────────────────────────────────
const MASTERS_TTL_MS = 60 * 60 * 1000; // 1 hour — matches PendingQtyreport convention
const VIEW_LOG_TTL_MS = 5 * 60 * 1000;   // 5 minutes for view-detail logs
const CACHE_KEYS = {
  MODULES: 'audit_modules_cache_v1',
  USERS: 'audit_users_cache_v1',
  MASTERS: 'audit_masters_cache_v1',
};
const safeLSGet = (k) => {
  try { return JSON.parse(localStorage.getItem(k)); } catch { return null; }
};
const safeLSSet = (k, v) => {
  try { localStorage.setItem(k, JSON.stringify(v)); } catch {}
};
const readCache = (cacheKey) => {
  const entry = safeLSGet(cacheKey);
  if (!entry || typeof entry !== 'object') return null;
  if (!entry.expiresAt || Date.now() > entry.expiresAt) return null;
  return entry.data;
};
const writeCache = (cacheKey, data, ttlMs = MASTERS_TTL_MS) => {
  safeLSSet(cacheKey, { data, expiresAt: Date.now() + ttlMs });
};

// ─────────────────────────────────────────────────────────────
// IN-MEMORY VIEW-LOG CACHE (cross-navigation, survives remount)
// ─────────────────────────────────────────────────────────────
const viewLogCache = new Map();
const VIEW_CACHE_MAX = 200;

// Action badge colors
const ACTION_COLORS = {
  CREATE: "green",
  UPDATE: "blue",
  CANCEL: "yellow",
  DELETE: "red",
};

// Fields to always hide (internal/sensitive)
const HIDDEN_FIELDS = new Set([
  '_id', 'id', '__v',
  'createdAt', 'updatedAt',
  'createdBy', 'updatedBy',
  'password', 'refreshToken', 'tokenVersion',
  'resetPasswordToken', 'resetPasswordExpires',
  'lastLogin', 'loginAttempts', 'lockUntil',
  'deletedAt', 'deletedBy',
  'googleDriveLinks',
  'status', 'Status', 'plateStatus',
  // Email threading internal fields
  'threadMessageId', 'internalThreadMessageId',
  'clientThreadIndex', 'internalThreadIndex',
]);

// Module-specific hidden fields (for CREATE/DELETE raw data display)
const MODULE_HIDDEN_FIELDS = {
  'artwork': new Set([
    'artWorkNo', 'versions', 'artworkPages', 'salesOrderBookingId',
    'sendForApproval', // shown via sub-field labels by backend for UPDATE
    'batches', 'notificationStatus', 'Notification Status', 'sobNo', 'Sob No', 'correctionInformation',
    'otherNvz', 'Other NVZ',
  ]),
  'salesorderbooking': new Set([
    'orderReceivedId', 'sobNo', 'orderNo',
    'clientLabel', 'productLabel', 'orderModeLabel', 'categoryLabel', 'paperTypeLabel',
    'foilsFrontSide', 'foilsBackSide', 'batches',
    'processSelectionLogs', 'quantityLogs', // Internal tracking arrays — raw IDs, not meaningful to display
  ]),
  'orderreceived': new Set([
    'orderNo', 'noOfBatches', 'referenceId', 'reference', 'Reference Artwork ID', 'referenceID',
  ]),
  'jobcardgenerate': new Set([
    'artWorkDetails', 'productInformation', 'printingFrontSide', 'printingBackSide',
    'frontColours', 'backColours', 'frontPlates', 'backPlates',
    'frontCoating', 'backCoating', 'frontLamination', 'backLamination',
    'frontFoils', 'backFoils', 'frontUv', 'backUv', 'emboss', 'dieCut',
    'dieCutEmboss', 'cutting', 'folding', 'binding',
    'frontFoilsDetails', 'backFoilsDetails', 'nvz', 'pesting',
    'backToBackPesting', 'windowPesting', 'processDetails',
    'stockVerifiedBy', 'stockVerifiedAt', 'stockRemarks', 'stockVerificationResult',
    'shortfallItems', 'mrCreated', 'materialRequisitionId', 'extraNotes', 'poDate',
    'sheetQuantity', // Legacy duplicate of paperSheetQty — shows wrong computed value
    'totalSheet',    // Hidden to avoid duplicate rows
  ]),
  'jobsheetpreparation': new Set([
    'poDate', 'printingFrontSide', 'printingBackSide',
    'productInformation', 'artWorkDetails', 
    'isDieDrawingSent', 'isPrintingPlateSent', 'isCoatingPlateSent',
    'isFoilsSent', 'isEmbossSent', 'paperTypes',
  ]),
  'foils': new Set([
    'Artwork', 'artWorkId', 'selectedFoilIds', 'secondaryFoilIds', 'jobCardNos', 'jobCardFlag', 'vendorResponses', 'plateLogs', 'emailRecipients', 'plateToken', 'plateMessageId', 'modeFront', 'modeBack'
  ]),
  'emboss': new Set([
    'Artwork', 'artWorkId', 'selectedEmbossIds', 'secondaryEmbossIds', 'jobCardNos', 'jobCardFlag', 'vendorResponses', 'plateLogs', 'emailRecipients', 'plateToken', 'plateMessageId', 'mode'
  ]),
  'diedrawing': new Set([
    'artWorkNo', 'vendorLabel', 'approvalTime', 'correctionTime', 'sendingTime', 'emailRecipients'
  ]),
  'coatingplate': new Set([
    'artWorkNo', 'vendorLabel', 'colourCode', 'emailRecipients', 'plateLogs', 'plateToken', 'plateMessageId'
  ]),
  'printingplate': new Set([
    'printingFrontSide', 'printingBackSide', 'extraFrontSide', 'extraBackSide', 'salesOrderBookingId', 'vendorLabel', 'artWorkNo', 'emailRecipients', 'plateLogs', 'plateToken', 'plateMessageId', 'plateType', 'Total UPS'
  ]),
};

// Helper to determine if a field is hidden for a specific module
const isFieldHiddenForModule = (fieldName, moduleName, action = '') => {
  const normField = String(fieldName || '').toLowerCase().replace(/[\s_?-]+/g, '');
  const mod = String(moduleName || '').toLowerCase().replace(/[\s_-]+/g, '');

  // Global blacklist check (case & format insensitive)
  for (const hf of HIDDEN_FIELDS) {
    if (String(hf).toLowerCase().replace(/[\s_?-]+/g, '') === normField) return true;
  }

  // Module-specific blacklist check (case & format insensitive)
  const modHidden = MODULE_HIDDEN_FIELDS[mod];
  if (modHidden) {
    for (const mhf of modHidden) {
      if (String(mhf).toLowerCase().replace(/[\s_?-]+/g, '') === normField) return true;
    }
  }

  // Special exemption for CANCEL and UPDATE actions: Always show identification, reference numbers, cancel reasons, rates, and main business info
  if (action === 'CANCEL' || action === 'UPDATE') {
    const alwaysShow = new Set([
      'date', 'podate', 'ordermode', 'pono', 'sobno', 'orderno', 'artworknumber', 'jobsheetno', 'jobcardno',
      'cancelreason', 'cancellationreason', 'reason', 'client', 'clientname',
      'product', 'productname', 'productinformation', 'artworkdetails',
      'items', 'itemsbreakdown', 'batchno', 'po', 'pono', 'rfqno', 'grnno',
      'rate', 'amount', 'totalamount', 'totalquantity', 'quantity', 'gsm', 'papertype', 'category', 'sizeinmm', 'boxstyle',
      'jobpapersize', 'jobpapersizecm', 'jobpapersize(inch)', 'jobpapersize(cm)', 'jobpapersize (inch)', 'jobpapersize (cm)',
      'sheetsize', 'sheetsizecm', 'papersize(inch)', 'papersize(cm)', 'papersize (inch)', 'papersize (cm)',
      'jobsize', 'jobsizecm', 'sheetsize(inch)', 'sheetsize(cm)', 'sheetsize (inch)', 'sheetsize (cm)',
      'reference', 'referenceid', 'referenceartworkid', 'reference artwork id', 'reference id', 'artwork',
      'googledrivelink', 'googledrivelink(fileorfolder)', 'googledrivelinkfileorfolder', 'google drive link', 'google drive link (file or folder)',
      'email', 'clientemail', 'client email', 'designername', 'designer name',
      'extranotes', 'comment', 'nvz', 'artworkstatus', 'sendforapproval'
    ]);
    if (alwaysShow.has(normField)) return false;
  }
  
  // Hide generic internal statuses (status, plateStatus, statusLabel), BUT ALLOW business plate statuses (printingPlateStatus, coatingPlateStatus, foilsStatus, embossStatus, dieDrawingStatus)
  if (normField === 'status' || normField === 'platestatus' || normField === 'statuslabel') return true;

  // Hide internal technical/email/vendor-sending structural fields across process approval modules & internal logs
  if (
    normField === 'emailrecipients' || 
    normField === 'platelogs' || 
    normField === 'platetoken' || 
    normField === 'platemessageid' || 
    normField === 'vendorresponses' ||
    normField === 'sendprintingplatetovendor' ||
    normField === 'isprintingplatesent' ||
    normField === 'sendcoatingplatetovendor' ||
    normField === 'iscoatingplatesent' ||
    normField === 'sendfoilstovendor' ||
    normField === 'isfoilssent' ||
    normField === 'sendembosstovendor' ||
    normField === 'isembosssent' ||
    normField === 'senddiedrawingtovendor' ||
    normField === 'isdiedrawingsent' ||
    normField === 'processselectionlogs' ||
    normField === 'quantitylogs' ||
    normField.endsWith('logs')
  ) return true;

  if (mod !== 'printingplate') {
    if (
      normField === 'printingfrontcolorcode' || 
      normField === 'printingbackcolorcode' || 
      normField === 'nooffrontplate' || 
      normField === 'noofbackplate'
    ) return true;
  }

  return false;
};

// Check if value is empty
const isEmpty = (val) => {
  if (val === null || val === undefined) return true;
  if (val === '') return true;
  if (typeof val === 'string' && (val.trim() === 'Select Vendor Name' || val.trim() === 'Select Machine Name' || val.trim() === 'Select Designer')) return true;
  if (Array.isArray(val) && val.length === 0) return true;
  if (typeof val === 'object' && Object.keys(val).length === 0) return true;
  return false;
};

// Check if value actually changed for UPDATE actions
const hasValueChanged = (oldVal, newVal) => {
  if (oldVal === newVal) return false;
  
  // Treat all empty/nullish/default false/no values as equivalent
  const isEmptyVal = (v) => {
    return v === null || 
           v === undefined || 
           v === '' || 
           v === false || 
           v === 'false' || 
           (typeof v === 'string' && String(v).toLowerCase().trim() === 'no') || 
           (Array.isArray(v) && v.length === 0) || 
           (typeof v === 'object' && Object.keys(v).length === 0);
  };

  if (isEmptyVal(oldVal) && isEmptyVal(newVal)) return false;

  // Deep comparison helper
  const isEqual = (a, b) => {
    if (a === b) return true;
    if (isEmptyVal(a) && isEmptyVal(b)) return true;
    if (isEmptyVal(a) || isEmptyVal(b)) return false;

    // Handle Dates
    const isDateA = a instanceof Date || (typeof a === 'string' && !isNaN(Date.parse(a)) && (a.includes('-') || a.includes('/')));
    const isDateB = b instanceof Date || (typeof b === 'string' && !isNaN(Date.parse(b)) && (b.includes('-') || b.includes('/')));
    if (isDateA && isDateB) {
      const toDateStr = (val) => {
        if (!val) return '';
        const d = new Date(val);
        if (isNaN(d.getTime())) return '';
        const year = d.getFullYear();
        const month = String(d.getMonth() + 1).padStart(2, '0');
        const day = String(d.getDate()).padStart(2, '0');
        return `${year}-${month}-${day}`;
      };
      const d1 = toDateStr(a);
      const d2 = toDateStr(b);
      if (d1 && d2) return d1 === d2;
    }

    // Handle Arrays
    if (Array.isArray(a) && Array.isArray(b)) {
      if (a.length !== b.length) return false;
      for (let i = 0; i < a.length; i++) {
        if (!isEqual(a[i], b[i])) return false;
      }
      return true;
    }

    // Handle Objects
    if (a && typeof a === 'object' && b && typeof b === 'object') {
      const keysA = Object.keys(a).filter(k => k !== '_id' && k !== 'id' && k !== '__v' && k !== 'createdAt' && k !== 'updatedAt' && !isEmptyVal(a[k]));
      const keysB = Object.keys(b).filter(k => k !== '_id' && k !== 'id' && k !== '__v' && k !== 'createdAt' && k !== 'updatedAt' && !isEmptyVal(b[k]));
      if (keysA.length !== keysB.length) return false;
      for (const key of keysA) {
        if (!isEqual(a[key], b[key])) return false;
      }
      return true;
    }

    return String(a) === String(b);
  };

  return !isEqual(oldVal, newVal);
};

const getFieldValue = (data, key) => {
  if (!data) return undefined;
  const isNvzKey = key === 'nvz' || key === 'NVZ';
  let val = data[key];
  if (val === undefined || val === null || val === '') {
    if (key === 'referenceId' || key === 'reference' || key === 'referenceID' || key === 'Reference Artwork ID' || key === 'Reference Id') {
      val = data['Reference Id'] || data.referenceId || data.reference || data['Reference Artwork ID'] || data.referenceID;
    }
    if (key === 'jobPaperSize' || key === 'Job Paper Size' || key === 'Job Paper Size (inch)') {
      val = data.jobPaperSize || data['Job Paper Size'] || data['Job Paper Size (inch)'];
    }
    if (key === 'jobPaperSizeCm' || key === 'Job Paper Size (cm)') {
      val = data.jobPaperSizeCm || data['Job Paper Size (cm)'];
    }
    if (key === 'sheetSize' || key === 'Paper Size (Inch)' || key === 'Paper Size (Inch)') {
      val = data.sheetSize || data['Paper Size (Inch)'] || data['sheetSize'] || data.jobSize || data['Sheet Size (inch)'];
    }
    if (key === 'sheetSizeCm' || key === 'Paper Size (CM)' || key === 'Paper Size (CM)') {
      val = data.sheetSizeCm || data['Paper Size (CM)'] || data.jobSizeCm || data['Sheet Size (cm)'];
    }
    if (key === 'jobSize' || key === 'Sheet Size (inch)' || key === 'Sheet Size (inch)') {
      val = data.jobSize || data['Sheet Size (inch)'] || data['jobSize'] || data.sheetSize || data['Paper Size (Inch)'];
    }
    if (key === 'jobSizeCm' || key === 'Sheet Size (cm)' || key === 'Sheet Size (cm)') {
      val = data.jobSizeCm || data['Sheet Size (cm)'] || data.sheetSizeCm || data['Paper Size (CM)'];
    }
  }
  if (isNvzKey && Array.isArray(val)) {
    const otherVal = data.otherNvz || data['Other NVZ'];
    if (otherVal) {
      return val.map(item => item === 'Other' ? otherVal : item);
    }
  }
  return val;
};

// Format raw PascalCase/camelCase field and module names into spaced, title-cased labels
const formatFieldName = (str, moduleName = '', isExtraPlate = false) => {
  if (!str) return '';

  if (str === 'sendPlate' || str === 'sendForApproval') {
    const m = String(moduleName || '').toLowerCase().replace(/[\s_-]+/g, '');
    if (m === 'emboss') return 'Send Emboss to Vendor';
    if (m === 'diedrawing') return 'Send Die Drawing to Vendor';
    if (m === 'coatingplate') return 'Send Coating Plate to Vendor';
    if (m === 'printingplate') return 'Send Printing Plate to Vendor';
    return 'Send Foil to Vendor';
  }

  if (str === 'sendingDate') {
    return 'Date';
  }

  const cleanMod = String(moduleName || '').toLowerCase().replace(/[\s_-]+/g, '');
  if (cleanMod === 'coatingplate') {
    if (str === 'colorCode' || str === 'colourCode' || str === 'Color Code' || str === 'Colour Code') {
      return isExtraPlate ? 'Extra Plate Color Code' : 'Colour Code';
    }
    if (str === 'noOfFrontPlate' || str === 'noOfPlate') {
      return 'No. of Plate';
    }
  }

  const customMappings = {
    'rate': 'Rate',
    'Rate': 'Rate',
    'client': 'Client Name',
    'clientName': 'Client Name',
    'jobCardNo': 'Job Card No',
    'Job Card No': 'Job Card No',
    'jobSheetNo': 'Job Sheet No',
    'Job Sheet No': 'Job Sheet No',
    'artWork': 'Artwork',
    'artWorkId': 'Artwork',
    'sizeInMm': 'Size in mm',
    'artWorkNumber': 'Artwork Number',
    'artworkImage': 'Artwork Image',
    'reference': 'Reference Id',
    'referenceId': 'Reference Id',
    'referenceID': 'Reference Id',
    'referenceid': 'Reference Id',
    'Reference Artwork ID': 'Reference Id',
    'Reference Id': 'Reference Id',
    'googleDriveLink': 'Google Drive Link',
    'Google Drive Link (File or Folder)': 'Google Drive Link',
    'salesOrderBookingStatus': 'SOB Status',
    'SOB Status': 'SOB Status',
    'SOB ID': 'SOB ID',
    'sobId': 'SOB ID',
    'sobID': 'SOB ID',
    'processSide': 'Process Selection',
    'jobPaperSize': 'Job Paper Size (inch)',
    'jobPaperSizeCm': 'Job Paper Size (cm)',
    'Job Paper Size': 'Job Paper Size (inch)',
    'Job Paper Size (inch)': 'Job Paper Size (inch)',
    'Job Paper Size (cm)': 'Job Paper Size (cm)',
    'jobSheetStatus': 'Status',
    'jobSheetQuantity': 'Job Sheet Quantity',
    'frontImage': 'Front Image',
    'backImage': 'Back Image',
    'sheetSize': 'Paper Size (Inch)',
    'sheetSizeCm': 'Paper Size (CM)',
    'Paper Size (Inch)': 'Paper Size (Inch)',
    'Paper Size (CM)': 'Paper Size (CM)',
    'sheetQuantity': 'Job Sheet Qty',
    'totalSheet': 'Paper Sheet Qty',
    'wastage': 'Extra Sheet',
    'jobSize': 'Sheet Size (inch)',
    'jobSizeCm': 'Sheet Size (cm)',
    'Sheet Size (inch)': 'Sheet Size (inch)',
    'Sheet Size (cm)': 'Sheet Size (cm)',
    'paperSheetQty': 'Paper Sheet Qty',
    'totalJobSheetQty': 'Total Job Sheet Qty',
    'trimWaste': 'Trim Waste',
    'paperCut': 'Paper Cut',
    'foilsFront': 'Foil Front',
    'foilsBack': 'Foil Back',
    'upsFoilsFront': 'UPS',
    'upsFoilsBack': 'UPS',
    'ups': 'UPS',
    'UPS': 'UPS',
    'foilsColorFront': 'Foils Color Front',
    'foilsColorBack': 'Foils Color Back',
    'foilsFrontDesc': 'Foils Front Description',
    'foilsBackDesc': 'Foils Back Description',
    'foilsStatus': 'Foils Status',
    'sendForBlockMaking': 'Send for Block Making',
    'sendForBlock': 'Send for Block Making',
    'sendPlate': 'Send Foil to Vendor',
    'plateFileUrl': 'Google Drive Link (.cdr)',
    'plateRequirements': 'Requirements',
    'emailRecipients.manualEmail': 'Any Other (CC)',
    'manualEmail': 'Any Other (CC)',
    'foilsImage': 'Foils Image',
    'embossImage': 'Emboss Image',
    'referenceFront': 'Reference (Front)',
    'referenceBack': 'Reference (Back)',
    'mode': 'Mode',
    'modeFront': 'Mode (Front)',
    'modeBack': 'Mode (Back)',
    'vendorName': 'Vendor Name',
    'designerName': 'Designer Name',
    'jobCardStatus': 'Job Card Status',
    'embossType': 'Emboss Type',
    'upsEmboss': 'UPS',
    'embossDesc': 'Emboss Description',
    'embossStatus': 'Emboss Status',
    'date': 'Date',
    'sendingDate': 'Date',
    'totalUps': 'Total UPS',
    'ups': 'Total UPS',
    'Total UPS': 'Total UPS',
    'Any Other (CC)': 'Any Other (CC)',
    'Any Other ( C C)': 'Any Other (CC)',
    'extraPlateDate': 'Extra Plate Date & Time',
    'correctionInformation': 'Approval / Correction Details',
    'correctionRequire': 'Correction Required?',
    'markAsFinalRevision': 'Mark as Final Revision',
    'receivedApprovalDate': 'Received Approval Date & Time',
    'receivedDesinerName': 'Received By',
    'information': 'Correction Details List',
    'revisionNo': 'Revision No.',
    'designerCorrectionComments': 'Designer Correction Comments',
    'printingPlateMachine': 'Printing Machine',
    'coatingPlateMachine': 'Coating Machine',
    'plateSize': 'Plate Size',
    'colorCode': 'Colour Code',
    'colourCode': 'Colour Code',
    'extraPlateColorCode': 'Extra Plate Color Code',
    'noOfFrontPlate': 'No. of Front Plate',
    'noOfBackPlate': 'No. of Back Plate',
    'noOfExtraPlates': 'No. of Extra Plates',
    'entryDate': 'Entry Date',
    'extraPlateReason': 'Extra Plate Reason',
    'printingPlateStatus': 'Printing Plate Status',
    'printingFrontColorCode': 'Printing Front Color Code',
    'printingBackColorCode': 'Printing Back Color Code',
    'extraPlate': 'Extra Plate?',
  };
  
  // Handle flattened revision array keys
  const revMatch = str.match(/^(.+)_rev_(\d+)$/);
  if (revMatch) {
    const baseKey = revMatch[1];
    const index = revMatch[2];
    const baseLabel = customMappings[baseKey] || formatFieldName(baseKey);
    return `${baseLabel} (${index})`;
  }

  if (customMappings[str]) return customMappings[str];

  if (str === str.toUpperCase() && !str.includes('_') && !str.includes('-')) {
    return str;
  }

  let result = str.replace(/([A-Z])/g, ' $1');
  result = result.replace(/[_-]+/g, ' ');
  result = result.replace(/\s+/g, ' ').trim();
  let formatted = result
    .split(' ')
    .map(word => {
      if (!word) return '';
      return word.charAt(0).toUpperCase() + word.slice(1);
    })
    .join(' ');

  if (formatted === 'Process Side') {
    return 'Process Selection';
  }

  if (formatted === 'Po No' || formatted === 'Po Number') {
    return 'P.O. NO';
  }

  if (formatted === 'Po Date') {
    return 'P.O. Date';
  }

  formatted = formatted.replace(/\(\s*C\s+C\s*\)/gi, '(CC)');

  return formatted;
};

// Format value for display - handle ObjectIds, refs, and status codes
const formatValue = (value, fieldKey = "", masterNamesCache = {}, otherValue = null) => {
  if (value === null || value === undefined) {
    return <Text fontSize="xs">-</Text>;
  }
  if (value === '') {
    return <Text fontSize="xs">-</Text>;
  }

  // Handle batches custom table rendering
  if (fieldKey === 'batches' && Array.isArray(value) && value.length > 0) {
    return (
      <Box 
        border="1px solid" 
        borderColor="gray.200" 
        borderRadius="md" 
        overflow="hidden" 
        bg="white"
        w="full"
        boxShadow="sm"
        my={1}
      >
        <Table size="sm" style={{ borderCollapse: 'collapse', width: '100%' }}>
          <Thead bg="gray.50">
            <Tr borderBottom="1px solid" borderColor="gray.200">
              <Th fontSize="3xs" py={2} px={2} textTransform="uppercase" color="gray.600" fontWeight="bold" borderRight="1px solid" borderColor="gray.200" whiteSpace="nowrap">Batch No</Th>
              <Th fontSize="3xs" py={2} px={2} isNumeric textTransform="uppercase" color="gray.600" fontWeight="bold" borderRight="1px solid" borderColor="gray.200" whiteSpace="nowrap">Qty</Th>
              <Th fontSize="3xs" py={2} px={2} textTransform="uppercase" color="gray.600" fontWeight="bold" borderRight="1px solid" borderColor="gray.200" whiteSpace="nowrap">Mfg Date</Th>
              <Th fontSize="3xs" py={2} px={2} textTransform="uppercase" color="gray.600" fontWeight="bold" whiteSpace="nowrap">Exp Date</Th>
            </Tr>
          </Thead>
          <Tbody>
            {value.map((b, idx) => {
              if (!b || typeof b !== 'object') return null;
              
              let mfg = '-';
              if (b.mfgDate) {
                try {
                  const dateObj = new Date(b.mfgDate);
                  mfg = dateObj.toLocaleDateString('en-GB', { month: '2-digit', year: 'numeric' });
                } catch (e) {
                  mfg = String(b.mfgDate);
                }
              }
              
              let exp = '-';
              if (b.expDate) {
                try {
                  const dateObj = new Date(b.expDate);
                  exp = dateObj.toLocaleDateString('en-GB', { month: '2-digit', year: 'numeric' });
                } catch (e) {
                  exp = String(b.expDate);
                }
              }
              
              return (
                <Tr 
                  key={idx} 
                  borderBottom={idx < value.length - 1 ? "1px solid" : "none"} 
                  borderColor="gray.200"
                  _hover={{ bg: "gray.50" }}
                >
                  <Td fontSize="3xs" py={2} px={2} fontWeight="semibold" color="gray.800" borderRight="1px solid" borderColor="gray.200" whiteSpace="nowrap">
                    {b.batchName || b.batchNo || b.batchNumber || '-'}
                  </Td>
                  <Td fontSize="3xs" py={2} px={2} isNumeric fontWeight="bold" color="blue.600" borderRight="1px solid" borderColor="gray.200" whiteSpace="nowrap">
                    {b.qty !== undefined && b.qty !== null ? b.qty.toLocaleString() : '-'}
                  </Td>
                  <Td fontSize="3xs" py={2} px={2} color="gray.700" borderRight="1px solid" borderColor="gray.200" whiteSpace="nowrap">
                    {mfg}
                  </Td>
                  <Td fontSize="3xs" py={2} px={2} color="gray.700" whiteSpace="nowrap">
                    {exp}
                  </Td>
                </Tr>
              );
            })}
          </Tbody>
        </Table>
      </Box>
    );
  }

  // Handle correction information custom table rendering (Correction Details List)
  if ((fieldKey === 'information' || fieldKey === 'Correction Details List') && Array.isArray(value) && value.length > 0) {
    return (
      <Box 
        border="1px solid" 
        borderColor="gray.200" 
        borderRadius="md" 
        overflow="hidden" 
        bg="white"
        w="full"
        boxShadow="sm"
        my={1}
      >
        <Table size="sm" style={{ borderCollapse: 'collapse', width: '100%' }}>
          <Thead bg="gray.50">
            <Tr borderBottom="1px solid" borderColor="gray.200">
              <Th fontSize="3xs" py={1.5} px={2} textTransform="uppercase" color="gray.600" fontWeight="bold" borderRight="1px solid" borderColor="gray.200" whiteSpace="nowrap">Rev No.</Th>
              <Th fontSize="3xs" py={1.5} px={2} textTransform="uppercase" color="gray.600" fontWeight="bold" borderRight="1px solid" borderColor="gray.200" whiteSpace="nowrap">Date & Time</Th>
              <Th fontSize="3xs" py={1.5} px={2} textTransform="uppercase" color="gray.600" fontWeight="bold" borderRight="1px solid" borderColor="gray.200" whiteSpace="nowrap">Designer Name</Th>
              <Th fontSize="3xs" py={1.5} px={2} textTransform="uppercase" color="gray.600" fontWeight="bold" borderRight="1px solid" borderColor="gray.200" whiteSpace="nowrap">Reason</Th>
              <Th fontSize="3xs" py={1.5} px={2} textTransform="uppercase" color="gray.600" fontWeight="bold" whiteSpace="nowrap">Other Reason</Th>
            </Tr>
          </Thead>
          <Tbody>
            {value.map((item, idx) => {
              if (!item || typeof item !== 'object') return null;
              
              let formattedDate = '-';
              if (item.date) {
                try {
                  const d = new Date(item.date);
                  if (!isNaN(d.getTime())) {
                    formattedDate = d.toLocaleString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false });
                  }
                } catch (e) {
                  formattedDate = String(item.date);
                }
              }
              
              return (
                <Tr 
                  key={idx} 
                  borderBottom={idx < value.length - 1 ? "1px solid" : "none"} 
                  borderColor="gray.200"
                  _hover={{ bg: "gray.50" }}
                >
                  <Td fontSize="3xs" py={1.5} px={2} fontWeight="bold" color="blue.600" borderRight="1px solid" borderColor="gray.200" whiteSpace="nowrap">
                    {item.revisionNo !== undefined ? item.revisionNo : '-'}
                  </Td>
                  <Td fontSize="3xs" py={1.5} px={2} color="gray.700" borderRight="1px solid" borderColor="gray.200" whiteSpace="nowrap">
                    {formattedDate}
                  </Td>
                  <Td fontSize="3xs" py={1.5} px={2} color="gray.700" borderRight="1px solid" borderColor="gray.200">
                    {item.designerName || '-'}
                  </Td>
                  <Td fontSize="3xs" py={1.5} px={2} color="gray.700" borderRight="1px solid" borderColor="gray.200">
                    {item.reason || '-'}
                  </Td>
                  <Td fontSize="3xs" py={1.5} px={2} color="gray.700">
                    {item.otherReason || '-'}
                  </Td>
                </Tr>
              );
            })}
          </Tbody>
        </Table>
      </Box>
    );
  }

  // Handle per-SOB items (Foils/Emboss items breakdown) custom table rendering
  if ((fieldKey === 'items' || fieldKey === 'Items' || fieldKey === 'Items Breakdown' || fieldKey === 'Selected Foils' || fieldKey === 'Selected Emboss' || fieldKey === 'selectedFoilIds' || fieldKey === 'selectedEmbossIds') && Array.isArray(value) && value.length > 0 && typeof value[0] === 'object' && value[0] !== null) {
    const hasEmbossType = value.some((i) => i && (i.embossType !== undefined && i.embossType !== null && i.embossType !== '' && i.embossType !== '-'));
    return (
      <Box 
        border="1px solid" 
        borderColor="gray.200" 
        borderRadius="md" 
        overflow="hidden" 
        bg="white"
        w="full"
        boxShadow="sm"
        my={1}
      >
        <Table size="sm" style={{ borderCollapse: 'collapse', width: '100%' }}>
          <Thead bg="blue.50">
            <Tr borderBottom="1px solid" borderColor="gray.200">
              <Th fontSize="3xs" py={1.5} px={2} textTransform="uppercase" color="blue.800" fontWeight="bold" borderRight="1px solid" borderColor="gray.200" whiteSpace="nowrap">SOB ID</Th>
              <Th fontSize="3xs" py={1.5} px={2} textTransform="uppercase" color="blue.800" fontWeight="bold" borderRight="1px solid" borderColor="gray.200" whiteSpace="nowrap">Product Name</Th>
              {hasEmbossType && (
                <Th fontSize="3xs" py={1.5} px={2} textTransform="uppercase" color="blue.800" fontWeight="bold" borderRight="1px solid" borderColor="gray.200" whiteSpace="nowrap">Emboss Type</Th>
              )}
              <Th fontSize="3xs" py={1.5} px={2} textTransform="uppercase" color="blue.800" fontWeight="bold" borderRight="1px solid" borderColor="gray.200" whiteSpace="nowrap">UPS</Th>
              <Th fontSize="3xs" py={1.5} px={2} textTransform="uppercase" color="blue.800" fontWeight="bold" whiteSpace="nowrap">Reference ID</Th>
            </Tr>
          </Thead>
          <Tbody>
            {value.map((item, idx) => {
              if (!item || typeof item !== 'object') return null;
              
              const sobVal = item.sobNo || item['SOB ID'] || item.sobID || '-';
              const prodVal = item.productName || item.product || item['Product Name'] || '-';
              let embVal = item.embossType || item['Emboss Type'] || item.foilType || '-';
              if (Array.isArray(embVal)) {
                embVal = embVal.join(', ') || '-';
              }
              const upsVal = item.ups !== undefined && item.ups !== null && item.ups !== '' ? item.ups : (item.upsFoilsFront || item.upsEmboss || '-');
              const refVal = item.reference || item.referenceFront || item.referenceId || item['Reference ID'] || '-';

              return (
                <Tr 
                  key={idx} 
                  borderBottom={idx < value.length - 1 ? "1px solid" : "none"} 
                  borderColor="gray.200"
                  _hover={{ bg: "gray.50" }}
                >
                  <Td fontSize="3xs" py={1.5} px={2} fontWeight="bold" color="blue.600" borderRight="1px solid" borderColor="gray.200" whiteSpace="nowrap">
                    {sobVal}
                  </Td>
                  <Td fontSize="3xs" py={1.5} px={2} color="gray.800" fontWeight="medium" borderRight="1px solid" borderColor="gray.200">
                    {prodVal}
                  </Td>
                  {hasEmbossType && (
                    <Td fontSize="3xs" py={1.5} px={2} color="purple.700" fontWeight="semibold" borderRight="1px solid" borderColor="gray.200" whiteSpace="nowrap">
                      {embVal}
                    </Td>
                  )}
                  <Td fontSize="3xs" py={1.5} px={2} fontWeight="bold" color="teal.600" borderRight="1px solid" borderColor="gray.200" whiteSpace="nowrap">
                    {upsVal}
                  </Td>
                  <Td fontSize="3xs" py={1.5} px={2} color="gray.700" whiteSpace="nowrap">
                    {refVal}
                  </Td>
                </Tr>
              );
            })}
          </Tbody>
        </Table>
      </Box>
    );
  }

  // Handle extraPlateEntries custom table rendering
  if ((fieldKey === 'extraPlateEntries' || fieldKey === 'Extra Plate Entries' || fieldKey === 'extraPlateEntries') && Array.isArray(value) && value.length > 0) {
    return (
      <VStack align="stretch" spacing={2} my={0.5} w="full">
        {value.map((entry, idx) => {
          if (!entry || typeof entry !== 'object') return null;

          const designer = entry.entryDesignerName || entry.extraEntryDesignerName || '-';
          let dateStr = '-';
          if (entry.entryDate || entry.extraPlateDate) {
            try {
              const d = new Date(entry.entryDate || entry.extraPlateDate);
              if (!isNaN(d.getTime())) {
                dateStr = d.toLocaleDateString('en-GB', { day: '2-digit', month: '2-digit', year: 'numeric' });
              }
            } catch (e) {
              dateStr = String(entry.entryDate || entry.extraPlateDate);
            }
          }

          const getColorScheme = (c) => {
            if (c === 'C') return 'cyan';
            if (c === 'M') return 'pink';
            if (c === 'Y') return 'yellow';
            if (c === 'K') return 'gray';
            return 'purple';
          };

          const parseSideItems = (sideObj, detailsObj, reasonsObj, sideLabel) => {
            const items = [];
            const colors = sideObj?.colors || {};
            ['c', 'm', 'y', 'k'].forEach(c => {
              if (colors[c]) {
                const reasonsList = reasonsObj?.[c]
                  ? String(reasonsObj[c]).split(',').map(s => s.trim()).filter(Boolean)
                  : [];
                items.push({
                  side: sideLabel,
                  color: c.toUpperCase(),
                  qty: detailsObj?.[c] || 1,
                  reasons: reasonsList,
                });
              }
            });
            if (colors.pantone) {
              const reasonsList = reasonsObj?.pantone
                ? String(reasonsObj.pantone).split(',').map(s => s.trim()).filter(Boolean)
                : [];

              const isFront = sideLabel === 'Front';
              const inkList = [];
              const rawInkSources = [
                sideObj?.pantoneInkCodes,
                entry?.pantoneInkCodes,
                isFront ? entry?.extraFrontPantoneInkCodes : entry?.extraBackPantoneInkCodes,
              ];

              const resolveInkNameStr = (rawStr) => {
                if (!rawStr) return '';
                if (typeof rawStr === 'object' && rawStr !== null) {
                  return rawStr.materialName || rawStr.name || rawStr.PANTONENAME || rawStr.label || '';
                }
                const parts = String(rawStr).split(/\s*[\+\,]\s*/).filter(Boolean);
                const mappedParts = parts.map(p => {
                  const trimmed = p.trim();
                  return masterNamesCache[trimmed] || trimmed;
                });
                return mappedParts.join(' + ');
              };

              rawInkSources.forEach(src => {
                if (Array.isArray(src)) {
                  src.forEach(i => {
                    const resolved = resolveInkNameStr(i);
                    if (resolved && resolved !== '[object Object]' && !inkList.includes(resolved)) {
                      inkList.push(resolved);
                    }
                  });
                } else if (src) {
                  const resolved = resolveInkNameStr(src);
                  if (resolved && resolved !== '[object Object]' && !inkList.includes(resolved)) {
                    inkList.push(resolved);
                  }
                }
              });

              if (inkList.length === 0 && Array.isArray(sharedArtDetails)) {
                sharedArtDetails.forEach(aw => {
                  const targetSide = isFront ? aw?.printingFrontSide : aw?.printingBackSide;
                  const inkCodes = isFront
                    ? (aw?.frontPantoneInkCode || targetSide?.pantoneInkCodes)
                    : (aw?.backPantoneInkCode || targetSide?.pantoneInkCodes);
                  if (Array.isArray(inkCodes)) {
                    inkCodes.forEach(i => {
                      const resolved = resolveInkNameStr(i);
                      if (resolved && resolved !== '[object Object]' && !inkList.includes(resolved)) {
                        inkList.push(resolved);
                      }
                    });
                  } else if (inkCodes) {
                    const resolved = resolveInkNameStr(inkCodes);
                    if (resolved && resolved !== '[object Object]' && !inkList.includes(resolved)) {
                      inkList.push(resolved);
                    }
                  }
                });
              }

              const colorLabel = inkList.length > 0 ? `Pantone (${inkList.join(' + ')})` : 'Pantone';

              items.push({
                side: sideLabel,
                color: colorLabel,
                qty: 1,
                reasons: reasonsList,
              });
            }
            return items;
          };

          const frontItems = parseSideItems(entry.extraFrontSide, entry.extraPlateDetails?.front, entry.extraPlateColorReasons?.front, 'Front');
          const backItems = parseSideItems(entry.extraBackSide, entry.extraPlateDetails?.back, entry.extraPlateColorReasons?.back, 'Back');
          const allItems = [...frontItems, ...backItems];

          const isEntryNew = Array.isArray(otherValue) && otherValue.length > 0
            ? !otherValue.some(ov => ov && (
                (ov._id && entry._id && String(ov._id) === String(entry._id)) ||
                (ov.entryDesignerName === entry.entryDesignerName && ov.entryDate === entry.entryDate)
              ))
            : false;

          return (
            <Box 
              key={idx} 
              p={2} 
              bg="white" 
              border="1px solid" 
              borderColor={isEntryNew ? "green.300" : "blue.200"} 
              borderRadius="md" 
              boxShadow="0 1px 2px rgba(0,0,0,0.03)" 
              w="full"
            >
              {/* Header */}
              <HStack justify="space-between" pb={1} mb={1.5} borderBottom="1px solid" borderColor="gray.100">
                <HStack spacing={1.5}>
                  <Badge colorScheme={isEntryNew ? "green" : "blue"} variant="solid" px={1.5} py={0.1} borderRadius="sm" fontSize="3xs">
                    Entry {idx + 1}
                  </Badge>
                  {isEntryNew && (
                    <Badge colorScheme="green" variant="subtle" px={1} py={0} fontSize="3xs" textTransform="uppercase">
                      NEW
                    </Badge>
                  )}
                </HStack>
                <Text fontSize="2xs" color="gray.600">
                  Designer: <b>{designer}</b>
                </Text>
              </HStack>

              {/* Color Strips */}
              {allItems.length > 0 ? (
                <VStack align="stretch" spacing={1}>
                  {allItems.map((item, i) => (
                    <HStack key={i} spacing={1.5} fontSize="2xs" align="center" flexWrap="wrap" bg="gray.50" px={1.5} py={0.5} borderRadius="sm">
                      <Badge colorScheme={item.side === 'Front' ? 'blue' : 'purple'} variant="outline" fontSize="3xs" px={1} py={0}>
                        {item.side}
                      </Badge>
                      <Badge colorScheme={getColorScheme(item.color)} variant="solid" px={1} fontSize="3xs" minW="18px" textAlign="center">
                        {item.color}
                      </Badge>
                      <Text fontWeight="bold" color="gray.800" fontSize="2xs" whiteSpace="nowrap">
                        {item.qty}
                      </Text>
                      {item.reasons.length > 0 && (
                        <HStack spacing={1} flexWrap="wrap">
                          {item.reasons.map((r, rIdx) => (
                            <Badge 
                              key={rIdx} 
                              colorScheme="orange" 
                              variant="subtle" 
                              fontSize="3xs" 
                              textTransform="none" 
                              px={1.5} 
                              py={0} 
                              borderRadius="sm"
                              whiteSpace="normal"
                              wordBreak="break-word"
                              maxW="100%"
                              lineHeight="1.2"
                            >
                              {r}
                            </Badge>
                          ))}
                        </HStack>
                      )}
                    </HStack>
                  ))}
                </VStack>
              ) : (
                <Text fontSize="2xs" color="gray.500" fontStyle="italic">
                  No color breakdown
                </Text>
              )}
            </Box>
          );
        })}
      </VStack>
    );
  }

  // Handle image path/URL strings
  const isImgKey = ['embossImage', 'foilsImage', 'Emboss Image', 'Foils Image', 'frontImage', 'backImage', 'artworkImage', 'Artwork Image'].includes(fieldKey);
  const isImgPath = typeof value === 'string' && (isImgKey || value.startsWith('jobSheetPreparation/') || value.startsWith('emboss/') || value.startsWith('foils/') || /\.(png|jpe?g|gif|webp)$/i.test(value));
  if (isImgPath && typeof value === 'string' && value !== '-' && value !== 'none') {
      const serverUrlStr = String(serverUrl || "");
      const dynamicFallback = serverUrlStr.replace(/\/admin\/?$/i, '') + '/uploads';
      const basePhotoUrl = import.meta.env.VITE_PHOTO_URL || dynamicFallback;
      const cleanValue = value.replace(/^\/+/, '');
      const imageUrl = value.startsWith('http') ? value : `${basePhotoUrl}/${cleanValue}`;
      return (
        <HStack spacing={2} align="center">
          <Link href={imageUrl} isExternal>
            <Image 
              src={imageUrl} 
              alt="Preview" 
              boxSize="40px" 
              objectFit="cover" 
              borderRadius="md" 
              fallbackSrc="https://via.placeholder.com/40?text=Image"
              border="1px solid"
              borderColor="gray.200"
            />
          </Link>
          <Link href={imageUrl} isExternal color="blue.500" fontSize="2xs" textDecoration="underline" _hover={{ color: "blue.700" }}>
            View
          </Link>
        </HStack>
      );
    }

  // Handle boolean values (displays Yes or No)
  if (typeof value === 'boolean') {
    return (
      <Badge colorScheme={value ? "green" : "red"} variant="subtle" fontSize="2xs" px={2} py={0.5} borderRadius="full">
        {value ? "Yes" : "No"}
      </Badge>
    );
  }

  // Handle isBatchRequired field (displays Yes or No)
  if (typeof fieldKey === 'string' && fieldKey.toLowerCase() === 'isbatchrequired') {
    const strVal = String(value).toLowerCase().trim();
    const isYes = strVal === 'true' || strVal === 'yes';
    const isNo = strVal === 'false' || strVal === 'no';
    if (isYes || isNo) {
      return (
        <Badge colorScheme={isYes ? "green" : "red"} variant="subtle" fontSize="2xs" px={2} py={0.5} borderRadius="full">
          {isYes ? "Yes" : "No"}
        </Badge>
      );
    }
  }

  // Handle batchCreationMode field (displays Auto or Manual)
  if (typeof fieldKey === 'string' && fieldKey.toLowerCase() === 'batchcreationmode') {
    const strVal = String(value).toLowerCase().trim();
    if (strVal === 'auto' || strVal === 'manual') {
      return (
        <Badge colorScheme={strVal === 'auto' ? "teal" : "purple"} variant="subtle" fontSize="2xs" px={2} py={0.5} borderRadius="full" textTransform="capitalize">
          {strVal}
        </Badge>
      );
    }
  }

  // Handle status fields (numeric status codes OR string status labels)
  const isStatusField = typeof fieldKey === 'string' && (
    fieldKey.toLowerCase() === 'status' || 
    fieldKey.toLowerCase().endsWith('status') || 
    fieldKey.toLowerCase().includes('status') ||
    fieldKey.toLowerCase() === 'send for approval'
  );
  if (isStatusField) {
    const strVal = String(value).toLowerCase().trim();
    
    // Support yes/no/true/false formatting for status-like fields
    if (strVal === 'yes' || strVal === 'true') {
      return (
        <Badge colorScheme="green" variant="subtle" fontSize="2xs" px={2} py={0.5} borderRadius="full">
          Yes
        </Badge>
      );
    }
    if (strVal === 'no' || strVal === 'false') {
      return (
        <Badge colorScheme="red" variant="subtle" fontSize="2xs" px={2} py={0.5} borderRadius="full">
          No
        </Badge>
      );
    }

    // Numeric status codes (0 = Inactive, 1 = Active, 2 = Deleted)
    if (value === 0 || value === 1 || value === 2 || value === '0' || value === '1' || value === '2') {
      const numVal = Number(value);
      const label = numVal === 0 ? 'Inactive' : numVal === 1 ? 'Active' : numVal === 2 ? 'Deleted' : String(value);
      const colorScheme = numVal === 1 ? 'green' : numVal === 0 ? 'red' : 'gray';
      return (
        <Badge colorScheme={colorScheme} variant="subtle" fontSize="2xs" px={2} py={0.5} borderRadius="full">
          {label}
        </Badge>
      );
    }
    
    // String status labels (like pending, complete, completed, draft, in_progress, cancelled, etc.)
    if (['complete', 'completed', 'active', 'approved', 'posted', 'received', 'fulfilled', 'qc_passed'].includes(strVal)) {
      return (
        <Badge colorScheme="green" variant="subtle" fontSize="2xs" px={2} py={0.5} borderRadius="full" textTransform="capitalize">
          {strVal === 'qc_passed' ? 'QC Passed' : strVal}
        </Badge>
      );
    }
    if (['pending', 'pending_approval', 'in_progress', 'draft', 'sent', 'acknowledged', 'ready', 'pending_qc', 'approval_pending'].includes(strVal)) {
      let label = strVal;
      if (strVal === 'pending_approval') label = 'Pending Approval';
      if (strVal === 'approval_pending') label = 'Approval Pending';
      if (strVal === 'pending_qc') label = 'Pending QC';
      if (strVal === 'in_progress') label = 'In Progress';
      return (
        <Badge colorScheme="orange" variant="subtle" fontSize="2xs" px={2} py={0.5} borderRadius="full" textTransform="capitalize">
          {label}
        </Badge>
      );
    }
    if (['cancelled', 'rejected', 'inactive', 'deleted', 'qc_failed', 'correction_required'].includes(strVal)) {
      let label = strVal;
      if (strVal === 'correction_required') label = 'Correction Required';
      return (
        <Badge colorScheme="red" variant="subtle" fontSize="2xs" px={2} py={0.5} borderRadius="full" textTransform="capitalize">
          {label === 'qc_failed' ? 'QC Failed' : label}
        </Badge>
      );
    }
  }

  // Handle arrays
  if (Array.isArray(value)) {
    if (value.length === 0) {
      return <Text fontSize="xs">-</Text>;
    }
    return (
      <VStack align="start" spacing={1.5} w="full">
        {value.map((v, i) => {
          const isBatchObj = v && typeof v === 'object' && (v.batchName !== undefined || v.qty !== undefined || v.mfgDate !== undefined || v.expDate !== undefined);
          const isVersionObj = v && typeof v === 'object' && (v.versionNumber !== undefined || v.clientDecision !== undefined);

          if (isVersionObj) {
            return (
              <Box 
                key={i}
                p={2}
                border="1px solid"
                borderColor="gray.200"
                borderRadius="md"
                bg="white"
                w="100%"
                fontSize="2xs"
                textAlign="left"
              >
                <HStack spacing={4} wrap="wrap" mb={1}>
                  <Text fontWeight="bold" color="blue.600">
                    Version {v.versionNumber}
                  </Text>
                  {v.clientDecision && (
                    <Badge 
                      colorScheme={
                        (v.clientDecision === 'Approve' || v.clientDecision === 'Approved') ? 'green' :
                        (v.clientDecision === 'Reject' || v.clientDecision === 'Rejected') ? 'red' :
                        v.clientDecision === 'Need Correction' ? 'orange' : 'gray'
                      }
                      variant="subtle"
                      fontSize="3xs"
                      borderRadius="full"
                    >
                      {(v.clientDecision === 'Approve' || v.clientDecision === 'Approved') ? 'Approved' : v.clientDecision}
                    </Badge>
                  )}
                </HStack>
                {v.clientNotes && (
                  <Text color="gray.600" mb={1}>
                    <strong>Notes:</strong> {v.clientNotes}
                  </Text>
                )}
                {v.googleDriveLink && (
                  <Text color="gray.600" wordBreak="break-all">
                    <strong>Link:</strong>{' '}
                    <Link 
                      href={v.googleDriveLink}
                      isExternal
                      color="blue.500"
                      fontWeight="semibold"
                      textDecoration="underline"
                    >
                      {v.googleDriveLink}
                    </Link>
                  </Text>
                )}
              </Box>
            );
          }

          let textVal = "";
          if (v && typeof v === 'object') {
            if (isBatchObj) {
              const parts = [];
              if (v.batchName) parts.push(`Name: ${v.batchName}`);
              if (v.qty !== undefined && v.qty !== null) parts.push(`Qty: ${v.qty}`);
              if (v.mfgDate) {
                try {
                  const dateStr = new Date(v.mfgDate).toLocaleDateString('en-GB');
                  parts.push(`Mfg: ${dateStr}`);
                } catch (e) {
                  parts.push(`Mfg: ${v.mfgDate}`);
                }
              }
              if (v.expDate) {
                try {
                  const dateStr = new Date(v.expDate).toLocaleDateString('en-GB');
                  parts.push(`Exp: ${dateStr}`);
                } catch (e) {
                  parts.push(`Exp: ${v.expDate}`);
                }
              }
              if (v.duration) parts.push(`Duration: ${v.duration}`);
              textVal = parts.join(' | ');
            } else {
              textVal = v.batchName || v.batchNumber || v.batchNo || v.name || v.productName || v.clientName || v.supplierName || 
                        v.coatingName || v.laminationName || v.itemName || v.vendorName ||
                        v.roleName || v.userName || v.title || v.code || v.sobNo ||
                        v.artWorkNo || v.jobSheetNo || v.paperName || v.categoryName || v.unitName || 
                        v.label || v.displayName || v.description || v.desc ||
                        v._id || JSON.stringify(v);
            }
          } else {
            textVal = String(v);
          }
          if (typeof textVal === 'string' && /^[0-9a-fA-F]{24}$/.test(textVal)) {
            if (masterNamesCache && masterNamesCache[textVal]) {
              textVal = masterNamesCache[textVal];
            } else {
              textVal = `ID: ...${textVal.slice(-8)}`;
            }
          }
          return (
            <Badge 
              key={i} 
              colorScheme="gray" 
              variant="outline" 
              fontSize="2xs" 
              textTransform="none" 
              px={2} 
              py={1} 
              borderRadius="sm"
              whiteSpace="normal"
              wordBreak="break-word"
              textAlign="left"
              display={isBatchObj ? "block" : "inline-block"}
              w={isBatchObj ? "100%" : "auto"}
              maxW="100%"
            >
              {textVal}
            </Badge>
          );
        })}
      </VStack>
    );
  }

  // Handle printing color objects (printingFrontSide, printingBackSide)
  const isColorObj = value && typeof value === 'object' && (value.colors !== undefined || value.c !== undefined || value.m !== undefined || value.y !== undefined || value.k !== undefined || value.pantone !== undefined);
  if (isColorObj) {
    const colorsObj = value.colors || value || {};
    const activeColors = [];
    
    if (colorsObj.c === true || colorsObj.c === 'true' || colorsObj.c === 1 || colorsObj.c === '1') activeColors.push('C');
    if (colorsObj.m === true || colorsObj.m === 'true' || colorsObj.m === 1 || colorsObj.m === '1') activeColors.push('M');
    if (colorsObj.y === true || colorsObj.y === 'true' || colorsObj.y === 1 || colorsObj.y === '1') activeColors.push('Y');
    if (colorsObj.k === true || colorsObj.k === 'true' || colorsObj.k === 1 || colorsObj.k === '1') activeColors.push('K');
    
    const inkCodes = colorsObj.pantoneInkCodes || value.pantoneInkCodes;
    if (colorsObj.pantone && colorsObj.pantone !== 'false' && colorsObj.pantone !== false) {
      if (inkCodes && Array.isArray(inkCodes) && inkCodes.length > 0) {
        const pantoneNames = [];
        inkCodes.forEach((ink) => {
          let inkVal = "";
          if (ink && typeof ink === 'object') {
            inkVal = ink.materialName || ink.name || ink.itemName || ink._id || JSON.stringify(ink);
          } else {
            inkVal = String(ink);
          }
          if (typeof inkVal === 'string' && /^[0-9a-fA-F]{24}$/.test(inkVal)) {
            if (masterNamesCache && masterNamesCache[inkVal]) {
              inkVal = masterNamesCache[inkVal];
            } else {
              inkVal = `ID: ...${inkVal.slice(-8)}`;
            }
          }
          if (inkVal) {
            pantoneNames.push(inkVal);
          }
        });
        if (pantoneNames.length > 0) {
          activeColors.push(`Pantone: ${pantoneNames.join(', ')}`);
        } else {
          activeColors.push(`Pantone: ${colorsObj.pantone === true ? 'Yes' : colorsObj.pantone}`);
        }
      } else {
        activeColors.push(`Pantone: ${colorsObj.pantone === true ? 'Yes' : colorsObj.pantone}`);
      }
    }
    
    if (activeColors.length === 0) {
      return <Text color="gray.400" fontStyle="italic" fontSize="xs">-</Text>;
    }
    
    return (
      <HStack spacing={1.5} flexWrap="wrap">
        {activeColors.map((color) => {
          let badgeColor = 'gray';
          if (color === 'C') badgeColor = 'cyan';
          if (color === 'M') badgeColor = 'pink';
          if (color === 'Y') badgeColor = 'yellow';
          if (color === 'K') badgeColor = 'blackAlpha';
          if (color.startsWith('Pantone')) badgeColor = 'purple';
          
          return (
            <Badge 
              key={color} 
              colorScheme={badgeColor} 
              variant="solid" 
              fontSize="2xs" 
              px={2} 
              py={0.5} 
              borderRadius="sm"
              whiteSpace="normal"
              wordBreak="break-word"
              textAlign="left"
            >
              {color}
            </Badge>
          );
        })}
      </HStack>
    );
  }

  // Handle objects (including populated refs)
  if (typeof value === 'object') {
    const extracted = value.batchName || value.batchNumber || value.batchNo || value.name || value.productName || value.clientName || value.supplierName || 
                      value.coatingName || value.laminationName || value.itemName || value.vendorName ||
                      value.roleName || value.userName || value.title || value.code || value.sobNo ||
                      value.artWorkNumber || value.artWorkNo || value.jobSheetNo || value.paperName || value.categoryName || value.unitName ||
                      value.label || value.displayName || value.description || value.desc;
    if (extracted) {
      return <Text fontSize="xs" fontWeight="semibold" color="gray.800">{String(extracted)}</Text>;
    }

    if (value._id) {
      const idStr = String(value._id);
      if (masterNamesCache && masterNamesCache[idStr]) {
        return <Text fontSize="xs" fontWeight="semibold" color="gray.800">{masterNamesCache[idStr]}</Text>;
      }
      return <Text fontSize="xs" color="gray.500" fontFamily="mono">ID: ...{idStr.slice(-8)}</Text>;
    }

    // Pre-flatten helper
    const flattenObj = (obj) => {
      if (!obj || typeof obj !== 'object') return {};
      const flat = {};
      Object.keys(obj).forEach(k => {
        if (HIDDEN_FIELDS.has(k) || k === '_id' || k === '__v') return;
        const val = obj[k];
        
        if (k === 'information' && Array.isArray(val)) {
          val.forEach((item, idx) => {
            if (item && typeof item === 'object') {
              Object.keys(item).forEach(subKey => {
                if (subKey !== '_id' && subKey !== 'id') {
                  const subVal = item[subKey];
                  const keyName = val.length > 1 ? `${subKey}_rev_${idx + 1}` : subKey;
                  flat[keyName] = subVal;
                }
              });
            }
          });
        } else {
          flat[k] = val;
        }
      });
      return flat;
    };

    const flatVal = flattenObj(value);
    const flatOther = flattenObj(otherValue);

    // Get all unique keys from both objects
    const allKeys = new Set([
      ...Object.keys(flatVal),
      ...Object.keys(flatOther)
    ]);

    const isSubKeyEqual = (v1, v2, subKey = "") => {
      const norm1 = v1 && typeof v1 === 'object' && !(v1 instanceof Date) ? (v1._id || String(v1)) : v1;
      const norm2 = v2 && typeof v2 === 'object' && !(v2 instanceof Date) ? (v2._id || String(v2)) : v2;

      const isE1 = norm1 === null || norm1 === undefined || norm1 === "" || norm1 === "undefined" || norm1 === "null" || norm1 === "no" || norm1 === "false" || norm1 === false;
      const isE2 = norm2 === null || norm2 === undefined || norm2 === "" || norm2 === "undefined" || norm2 === "null" || norm2 === "no" || norm2 === "false" || norm2 === false;

      if (isE1 && isE2) return true;
      if (isE1 !== isE2) return false;
      
      const keyLower = String(subKey).toLowerCase();
      if (keyLower.includes('date') || keyLower.includes('time')) {
        const d1 = new Date(norm1);
        const d2 = new Date(norm2);
        if (!isNaN(d1.getTime()) && !isNaN(d2.getTime())) {
          return Math.floor(d1.getTime() / 60000) === Math.floor(d2.getTime() / 60000);
        }
      }

      return String(norm1).trim() === String(norm2).trim();
    };

    const cleanedKeys = Array.from(allKeys).filter(k => {
      const val1 = flatVal[k];
      const val2 = flatOther[k];
      
      const isEmpty1 = val1 === null || val1 === undefined || val1 === "" || 
                       (Array.isArray(val1) && val1.length === 0) || 
                       (typeof val1 === 'object' && Object.keys(val1).length === 0);
      const isEmpty2 = val2 === null || val2 === undefined || val2 === "" || 
                       (Array.isArray(val2) && val2.length === 0) || 
                       (typeof val2 === 'object' && Object.keys(val2).length === 0);
      
      if (isEmpty1 && isEmpty2) return false;

      // Filter out sub-keys if their values are identical between BEFORE and AFTER (except for CANCEL actions where full detail is needed)
      if (selectedLog?.action !== 'CANCEL' && isSubKeyEqual(val1, val2, k)) return false;

      // Conditional check: only show correction detail fields if correctionRequire is 'yes' in this column's state
      const isCorrectionKey = k.startsWith('revisionNo') || 
                              k.startsWith('designerName') || 
                              k.startsWith('reason') || 
                              k.startsWith('otherReason') || 
                              k.startsWith('date');
      
      if (isCorrectionKey) {
        return flatVal.correctionRequire === 'yes';
      }

      return true;
    });

    if (cleanedKeys.length === 0) {
      return <Text fontSize="xs">-</Text>;
    }

    let hasRenderedCorrectionHeader = false;

    return (
      <VStack align="start" spacing={1} w="100%" py={1}>
        {cleanedKeys.map((k) => {
          const val = flatVal[k];
          const formattedKey = formatFieldName(k);
          
          const isCorrectionKey = k.startsWith('revisionNo') || 
                                  k.startsWith('designerName') || 
                                  k.startsWith('reason') || 
                                  k.startsWith('otherReason') || 
                                  k.startsWith('date');
          
          const renderHeader = isCorrectionKey && !hasRenderedCorrectionHeader;
          if (renderHeader) {
            hasRenderedCorrectionHeader = true;
          }

          return (
            <Box key={k} w="100%">
              {renderHeader && (
                <Box w="100%" pt={3} pb={1}>
                  <Text fontSize="2xs" fontWeight="bold" color="blue.500" textTransform="uppercase" letterSpacing="wider">
                    Correction Details
                  </Text>
                  <Divider my={1.5} borderColor="gray.200" />
                </Box>
              )}
              <HStack spacing={2} align="start" py={0.5} w="100%">
                <Text fontSize="2xs" fontWeight="bold" color="gray.500" minW="130px" w="130px" flexShrink={0}>
                  {formattedKey}:
                </Text>
                <Box flex={1} w="full">
                  {formatValue(val, k, masterNamesCache)}
                </Box>
              </HStack>
            </Box>
          );
        })}
      </VStack>
    );
  }

  // Handle booleans and string representations of booleans/statuses
  if (
    typeof value === 'boolean' || 
    value === 'true' || 
    value === 'false' || 
    value === 'pending' ||
    value === 'done'
  ) {
    let label = String(value).charAt(0).toUpperCase() + String(value).slice(1);
    let colorScheme = "gray";

    if (value === true || value === 'true' || value === 'done') {
      label = value === 'done' ? "Done" : "Yes";
      colorScheme = value === 'done' ? "blue" : "green";
    } else if (value === false || value === 'false') {
      label = "No";
      colorScheme = "red";
    } else if (value === 'pending') {
      label = "Pending";
      colorScheme = "orange";
    }

    // Specific business logic override for Job Card Flag
    if (fieldKey && (fieldKey.toLowerCase() === 'job card flag' || fieldKey === 'jobCardFlag')) {
      if (value === 'true' || value === true) {
        label = "Done"; // The business status for Job Card Generation is "Done"
        colorScheme = "blue";
      }
    }

    return (
      <Badge colorScheme={colorScheme} variant="subtle" fontSize="2xs" px={2} py={0.5} borderRadius="full">
        {label}
      </Badge>
    );
  }

  // Handle ISO date-like strings
  if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/.test(value)) {
    try {
      const d = new Date(value);
      if (!isNaN(d.getTime())) {
        const fieldKeyLower = fieldKey.toLowerCase().replace(/[\s._-]/g, '');
        
        // These fields should NEVER show time - only date
        const isDateOnlyField =
          fieldKeyLower === 'date' ||
          fieldKeyLower === 'podate' ||
          fieldKeyLower === 'p.o.date' ||
          fieldKeyLower === 'purchaseorderdate';

        const isTimeImportant = !isDateOnlyField && (
          fieldKey.toLowerCase().includes('time') ||
          fieldKey.toLowerCase().includes('approval') ||
          fieldKey.toLowerCase().includes('sent') ||
          fieldKey.toLowerCase().includes('sending') ||
          fieldKey.toLowerCase() === 'extraplatedate'
        );

        const options = isTimeImportant 
          ? { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false }
          : { day: '2-digit', month: 'short', year: 'numeric' };
        return (
          <Text fontSize="xs" color="gray.700" fontWeight="medium">
            {d.toLocaleString('en-GB', options)}
          </Text>
        );
      }
    } catch (e) {}
  }

  // Handle ObjectId-like strings (24 char hex)
  if (typeof value === 'string' && /^[0-9a-fA-F]{24}$/.test(value)) {
    if (masterNamesCache && masterNamesCache[value]) {
      return <Text fontSize="xs" fontWeight="semibold" color="gray.800">{masterNamesCache[value]}</Text>;
    }
    return <Text fontSize="xs" color="gray.500" fontFamily="mono">ID: ...{value.slice(-8)}</Text>;
  }

  // Handle URL strings (like google drive links)
  if (typeof value === 'string' && /^https?:\/\//i.test(value)) {
    return (
      <Link 
        href={value} 
        isExternal 
        color="blue.500" 
        fontWeight="semibold" 
        fontSize="xs"
        textDecoration="underline"
        _hover={{ color: "blue.700", textDecoration: "none" }}
        wordBreak="break-all"
      >
        {value}
      </Link>
    );
  }

  return <Text fontSize="xs" wordBreak="break-word">{String(value)}</Text>;
};

export default function AuditLogs() {
  const categoryOf = useCategoryLookup();
  const { permission } = useUser();
  const [selectedRows, setSelectedRows] = useState([]);
  const [query, setQuery] = useState("");
  const [filters, setFilters] = useState([
    { columnName: "", searchType: "", searchValue: "" },
  ]);

  // Modal state
  const { isOpen, onOpen, onClose } = useDisclosure();
  const [selectedLog, setSelectedLog] = useState(null);
  const [loadingDetail, setLoadingDetail] = useState(false);

  // Module filter
  const [moduleFilter, setModuleFilter] = useState("");
  const [actionFilter, setActionFilter] = useState("");
  const [userFilter, setUserFilter] = useState("");
  const [availableModules, setAvailableModules] = useState([]);
  const [availableUsers, setAvailableUsers] = useState([]);

  // Colors
  const borderColor = useColorModeValue("gray.200", "gray.600");
  const headerBg = useColorModeValue("gray.100", "gray.700");
  const addedBg = useColorModeValue("green.50", "green.900");
  const removedBg = useColorModeValue("red.50", "red.900");
  const changedBg = useColorModeValue("yellow.50", "yellow.900");
  const cancelBg = useColorModeValue("yellow.50", "yellow.900");
  const [masterNamesCache, setMasterNamesCache] = useState({});

  // Fetch available modules and users for filter dropdowns
  // CACHE-FIRST STRATEGY: render instantly from localStorage, then refresh in background
  useEffect(() => {
    const token = localStorage.getItem("admin_accessToken");
    const headers = { Authorization: `Bearer ${token}` };

    // 1) Modules — cache-first, instant paint
    const cachedModules = readCache(CACHE_KEYS.MODULES);
    if (cachedModules) setAvailableModules(cachedModules);
    const fetchModules = async () => {
      try {
        const res = await fetch(`${serverUrl}/audit-logs/modules`, { headers });
        if (res.ok) {
          const data = await res.json();
          const list = data.data || [];
          setAvailableModules(list);
          writeCache(CACHE_KEYS.MODULES, list);
        }
      } catch (e) { console.error("Failed to fetch modules:", e); }
    };

    // 2) Users — cache-first, instant paint
    const cachedUsers = readCache(CACHE_KEYS.USERS);
    if (cachedUsers) setAvailableUsers(cachedUsers);
    const fetchUsers = async () => {
      try {
        const res = await fetch(`${serverUrl}/user?status=1&limit=1000&select=_id,name,userName,email`, { headers });
        if (res.ok) {
          const payload = await res.json();
          let items = [];
          if (payload?.data) {
            if (Array.isArray(payload.data)) items = payload.data;
            else if (Array.isArray(payload.data.data)) items = payload.data.data;
          } else if (Array.isArray(payload)) items = payload;
          setAvailableUsers(items || []);
          if (items.length) writeCache(CACHE_KEYS.USERS, items);
        }
      } catch (e) { console.error("Failed to fetch users:", e); }
    };

    fetchModules();
    fetchUsers();
  }, []);

  // Fetch audit log detail — INSTANT if cached; background revalidate
  const handleViewLog = async (row) => {
    setLoadingDetail(true);
    onOpen();
    const id = row._id;
    const now = Date.now();
    const cached = viewLogCache.get(id);
    // Paint from cache instantly if present (<2 min old)
    if (cached && cached.expiresAt > now) {
      setSelectedLog(cached.data);
      setLoadingDetail(false);
    }
    try {
      const token = localStorage.getItem("admin_accessToken");
      const response = await fetch(`${serverUrl}/audit-logs/${id}`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (response.ok) {
        const payload = await response.json();
        const logData = payload?.data ?? payload;
        setSelectedLog(logData);
        // Write to in-memory cache (5 min TTL)
        viewLogCache.set(id, { data: logData, expiresAt: now + VIEW_LOG_TTL_MS });
        // LRU-style evict overflow
        while (viewLogCache.size > VIEW_CACHE_MAX) {
          viewLogCache.delete(viewLogCache.keys().next().value);
        }
      }
    } catch (error) {
      console.error("Failed to fetch audit log detail:", error);
    } finally {
      setLoadingDetail(false);
    }
  };

  // Close modal
  const handleCloseModal = () => {
    onClose();
    setSelectedLog(null);
  };

  // Build URL with filters
  const buildUrl = () => {
    const params = new URLSearchParams();
    if (moduleFilter && moduleFilter !== 'all' && moduleFilter !== 'All Modules') {
      params.append('moduleName', moduleFilter);
    }
    if (actionFilter && actionFilter !== 'all' && actionFilter !== 'All Actions') {
      params.append('action', actionFilter);
    }
    if (userFilter && userFilter !== 'all' && userFilter !== 'All Users') {
      params.append('userId', userFilter);
    }
    const qs = params.toString();
    return `${serverUrl}/audit-logs${qs ? `?${qs}` : ''}`;
  };

  // Get fields to display
  const getDisplayFields = () => {
    if (!selectedLog) return [];

    const allKeys = new Set();
    
    // Normalize logic to flatten nested sendForApproval
    const normalizeData = (data, customArtDetails = [], otherData = null) => {
      if (!data) return data;
      const normalized = { ...data };
      if (normalized.sendForApproval && typeof normalized.sendForApproval === 'object') {
        const sfa = normalized.sendForApproval;
        if (sfa.status !== undefined) normalized['Send For Approval'] = sfa.status;
        if (sfa.designerName !== undefined) normalized['Designer Name'] = sfa.designerName;
        if (sfa.email !== undefined) normalized['Client Email'] = sfa.email;
        if (sfa.googleDriveLink !== undefined) normalized['Google Drive Link'] = sfa.googleDriveLink;
        if (sfa.dateAndTime !== undefined) normalized['Date & Time'] = sfa.dateAndTime;
      }
      if (normalized.emailRecipients && typeof normalized.emailRecipients === 'object') {
        normalized['manualEmail'] = normalized.emailRecipients.manualEmail || '';
      }

      // Flatten nested salesOrderBookingId fields onto normalized object if available
      const refSob = (normalized.salesOrderBookingId && typeof normalized.salesOrderBookingId === 'object') 
        ? normalized.salesOrderBookingId 
        : ((otherData?.salesOrderBookingId && typeof otherData.salesOrderBookingId === 'object') ? otherData.salesOrderBookingId : null);

      if (refSob) {
        const isOrdRecMod = String(selectedLog?.moduleName || '').toLowerCase().replace(/[\s_-]+/g, '') === 'orderreceived';
        const sobFields = [
          'client', 'product', 'orderMode', 'category', 'paperType',
          'poNo', 'poDate', 'gsm', 'totalQuantity', 'artWork',
          'boxStyle', 'clientArtWorkNumber', 'artWorkNumber', 'date'
        ];
        if (!isOrdRecMod) sobFields.push('referenceId');
        sobFields.forEach(k => {
          if (normalized[k] === undefined || normalized[k] === null || normalized[k] === '') {
            if (refSob[k] !== undefined && refSob[k] !== null && refSob[k] !== '') {
              normalized[k] = refSob[k];
            }
          }
        });
      }

      // Flatten nested orderReceivedId fields onto normalized object if available
      const refOrdRec = (normalized.orderReceivedId && typeof normalized.orderReceivedId === 'object') 
        ? normalized.orderReceivedId 
        : ((otherData?.orderReceivedId && typeof otherData.orderReceivedId === 'object') ? otherData.orderReceivedId : null);

      if (refOrdRec) {
        const ordFields = [
          'client', 'product', 'orderMode', 'category', 'paperType',
          'poNo', 'poDate', 'gsm', 'totalQuantity', 'date'
        ];
        ordFields.forEach(k => {
          if (normalized[k] === undefined || normalized[k] === null || normalized[k] === '') {
            if (refOrdRec[k] !== undefined && refOrdRec[k] !== null && refOrdRec[k] !== '') {
              normalized[k] = refOrdRec[k];
            }
          }
        });
      }

      const isOrdRecMod = String(selectedLog?.moduleName || '').toLowerCase().replace(/[\s_-]+/g, '') === 'orderreceived';
      const refVal = normalized.referenceId || normalized.reference || normalized.referenceID || normalized['Reference Artwork ID'] || normalized['Reference Artwork I D'] || normalized['Reference Id'] || (typeof normalized.salesOrderBookingId === 'object' ? normalized.salesOrderBookingId?.referenceId : undefined);

      delete normalized.referenceId;
      delete normalized.referenceID;
      delete normalized.reference;
      delete normalized['Reference Artwork I D'];
      delete normalized['Reference Artwork ID'];
      delete normalized['Reference Id'];

      if (!isOrdRecMod && refVal !== undefined && refVal !== null && refVal !== '') {
        normalized['Reference Id'] = refVal;
      }

      // Normalize sizeInMm to 2D (LxW) if category is 2D (e.g. Leaflet)
      const rawCat1 = normalized.category || normalized['Category'];
      const catStr1 = typeof rawCat1 === 'object' ? (rawCat1.categoryName || rawCat1.name || '') : String(rawCat1 || '');
      // Owner 2026-11-21: the category's Size measures (Master › Category), never its name
      const is3DCat1 = isThreeDimensional(categoryOf(rawCat1, catStr1));
      const rawSize1 = normalized.sizeInMm || normalized['Size in mm'] || normalized['Size In Mm'];
      if (!is3DCat1 && typeof rawSize1 === 'string' && rawSize1.toLowerCase().includes('x')) {
        const parts = rawSize1.toLowerCase().split('x').map(p => p.trim()).filter(Boolean);
        if (parts.length === 3) {
          const clean2D = `${parts[0]}x${parts[1]}`;
          if (normalized.sizeInMm) normalized.sizeInMm = clean2D;
          if (normalized['Size in mm']) normalized['Size in mm'] = clean2D;
          if (normalized['Size In Mm']) normalized['Size In Mm'] = clean2D;
        }
      }
      
      const extractSideColors = (side, artworkDetails = [], isFront = true) => {
        const activeColors = new Set();
        if (side && typeof side === 'object' && side.colors) {
          if (side.colors.c) activeColors.add('C');
          if (side.colors.m) activeColors.add('M');
          if (side.colors.y) activeColors.add('Y');
          if (side.colors.k) activeColors.add('K');
          if (side.colors.pantone) {
            const inks = Array.isArray(side.pantoneInkCodes)
              ? side.pantoneInkCodes.map(i => typeof i === 'object' ? (i.materialName || i.name || i.PANTONENAME || i.label) : String(i)).filter(Boolean)
              : [];
            if (inks.length > 0) inks.forEach(ink => activeColors.add(`Pantone (${ink})`));
            else activeColors.add('Pantone');
          }
        }
        if (activeColors.size === 0 && Array.isArray(artworkDetails)) {
          artworkDetails.forEach(aw => {
            const targetSide = isFront ? aw?.printingFrontSide : aw?.printingBackSide;
            const inkCodes = isFront ? (aw?.frontPantoneInkCode || targetSide?.pantoneInkCodes) : (aw?.backPantoneInkCode || targetSide?.pantoneInkCodes);
            if (targetSide?.colors) {
              if (targetSide.colors.c) activeColors.add('C');
              if (targetSide.colors.m) activeColors.add('M');
              if (targetSide.colors.y) activeColors.add('Y');
              if (targetSide.colors.k) activeColors.add('K');
              if (targetSide.colors.pantone) {
                const inks = Array.isArray(inkCodes)
                  ? inkCodes.map(i => typeof i === 'object' ? (i.materialName || i.name || i.PANTONENAME || i.label) : String(i)).filter(Boolean)
                  : [];
                if (inks.length > 0) inks.forEach(ink => activeColors.add(`Pantone (${ink})`));
                else activeColors.add('Pantone');
              }
            }
          });
        }
        return activeColors.size > 0 ? Array.from(activeColors).join(', ') : 'None';
      };

      const isPrintingPlateMod = String(selectedLog?.moduleName || '').toLowerCase().replace(/[\s_-]+/g, '') === 'printingplate' || data?.printingPlateMachine || data?.printingFrontSide || data?.printingBackSide;

      if (isPrintingPlateMod) {
        const artDetails = (typeof normalized.jobCardNo === 'object' && Array.isArray(normalized.jobCardNo?.artWorkDetails))
          ? normalized.jobCardNo.artWorkDetails
          : (Array.isArray(customArtDetails) ? customArtDetails : []);
        const frontColorsRes = extractSideColors(normalized.printingFrontSide, artDetails, true);
        const backColorsRes = extractSideColors(normalized.printingBackSide, artDetails, false);

        // Extract raw values before deleting duplicate keys
        const rawFc = normalized.printingFrontColorCode || normalized['Printing Front Color Code'];
        const rawBc = normalized.printingBackColorCode || normalized['Printing Back Color Code'];
        const rawEp = normalized.extraPlate !== undefined ? normalized.extraPlate : normalized['Extra Plate?'];
        const rawFp = normalized.noOfFrontPlate !== undefined ? normalized.noOfFrontPlate : (normalized['No. of Front Plate'] || normalized['No. Of Front Plates']);
        const rawBp = normalized.noOfBackPlate !== undefined ? normalized.noOfBackPlate : (normalized['No. of Back Plate'] || normalized['No. Of Back Plates']);
        let vName = normalized.vendorName || normalized['Vendor Name'];
        let mName = normalized.printingPlateMachine || normalized['Printing Machine'];
        let pSize = normalized.plateSize || normalized['Plate Size'];
        let pStatus = normalized.printingPlateStatus || normalized['Printing Plate Status'];

        // Clean up duplicate/formatted keys sent from backend to ensure 1 single canonical key per field
        delete normalized['Vendor Name'];
        delete normalized['Printing Machine'];
        delete normalized['Plate Size'];
        delete normalized['Printing Plate Status'];
        delete normalized['Extra Plate'];
        delete normalized['Extra Plate?'];
        delete normalized['Printing Front Color Code'];
        delete normalized['Printing Back Color Code'];
        delete normalized['No. of Front Plate'];
        delete normalized['No. Of Front Plate'];
        delete normalized['No. of Front Plates'];
        delete normalized['No. Of Front Plates'];
        delete normalized['No. of Back Plate'];
        delete normalized['No. Of Back Plate'];
        delete normalized['No. of Back Plates'];
        delete normalized['No. Of Back Plates'];

        if (rawFc && rawFc !== 'None') {
          normalized['printingFrontColorCode'] = rawFc;
        } else if (frontColorsRes !== 'None') {
          normalized['printingFrontColorCode'] = frontColorsRes;
        } else {
          normalized['printingFrontColorCode'] = 'None';
        }

        if (rawBc && rawBc !== 'None') {
          normalized['printingBackColorCode'] = rawBc;
        } else if (backColorsRes !== 'None') {
          normalized['printingBackColorCode'] = backColorsRes;
        } else {
          normalized['printingBackColorCode'] = 'None';
        }

        const isEp = rawEp === true || rawEp === 'true' || String(rawEp).toLowerCase() === 'yes';
        normalized['extraPlate'] = isEp ? 'Yes' : 'No';

        if (rawFp !== undefined && rawFp !== null && rawFp !== '') {
          normalized['noOfFrontPlate'] = Number(rawFp);
        } else {
          const fcStr = normalized['printingFrontColorCode'] || '';
          if (fcStr && fcStr !== 'None') {
            const count = fcStr.split(',').map(s => s.trim()).filter(Boolean).length;
            normalized['noOfFrontPlate'] = count;
          } else {
            normalized['noOfFrontPlate'] = 0;
          }
        }

        if (rawBp !== undefined && rawBp !== null && rawBp !== '') {
          normalized['noOfBackPlate'] = Number(rawBp);
        } else {
          const bcStr = normalized['printingBackColorCode'] || '';
          if (bcStr && bcStr !== 'None') {
            const count = bcStr.split(',').map(s => s.trim()).filter(Boolean).length;
            normalized['noOfBackPlate'] = count;
          } else {
            normalized['noOfBackPlate'] = 0;
          }
        }

        // Vendor Name
        if (vName && typeof vName === 'object') {
          vName = vName.vendorName || vName.name || '';
        }
        if (vName && String(vName).trim() !== 'Select Vendor Name') {
          normalized['vendorName'] = String(vName).trim();
        } else {
          delete normalized['vendorName'];
        }

        // Printing Machine
        if (mName && typeof mName === 'object') {
          mName = mName.machineName || mName.name || '';
        }
        if (mName && String(mName).trim() !== 'Select Machine Name') {
          normalized['printingPlateMachine'] = String(mName).trim();
        } else {
          delete normalized['printingPlateMachine'];
        }

        // Plate Size
        if (!pSize) {
          const mObj = typeof normalized.printingPlateMachine === 'object' ? normalized.printingPlateMachine : null;
          if (mObj) {
            const len = mObj.plateSizeLength || '';
            const wid = mObj.plateSizeWidth || '';
            if (len && wid) pSize = `${len} x ${wid}`;
            else if (len || wid) pSize = len || wid;
          }
        }
        normalized['plateSize'] = pSize || '-';

        // Printing Plate Status
        if (!pStatus) {
          normalized['printingPlateStatus'] = 'Pending';
        } else {
          const sStr = String(pStatus).trim();
          normalized['printingPlateStatus'] = sStr.charAt(0).toUpperCase() + sStr.slice(1);
        }
      }

      const isCoatingPlateMod = String(selectedLog?.moduleName || '').toLowerCase().replace(/[\s_-]+/g, '') === 'coatingplate' || data?.coatingPlateMachine;
      if (isCoatingPlateMod) {
        // 1. Extra Plate detection
        const extraVal = normalized.extraPlate !== undefined ? normalized.extraPlate :
                         (normalized['Extra Plate'] !== undefined ? normalized['Extra Plate'] : data?.extraPlate);
        const isExtra = extraVal === true || extraVal === 'true' || String(extraVal).toLowerCase() === 'yes' ||
                        Boolean(normalized.extraPlateReason || normalized['Extra Plate Reason'] || normalized.noOfExtraPlates || normalized['No. of Extra Plates']) ||
                        (normalized.colorCode && String(normalized.colorCode).toUpperCase() !== 'K') ||
                        Boolean(normalized['Extra Plate Color Code']);

        // Extract raw values before deleting duplicate keys
        const rawColor = normalized.colorCode !== undefined ? normalized.colorCode :
                         (normalized['Extra Plate Color Code'] !== undefined ? normalized['Extra Plate Color Code'] :
                         (normalized['Color Code'] !== undefined ? normalized['Color Code'] :
                         (normalized['Colour Code'] !== undefined ? normalized['Colour Code'] :
                         (normalized.colourCode !== undefined ? normalized.colourCode : ''))));

        const rawExtraPlates = normalized.noOfExtraPlates !== undefined ? normalized.noOfExtraPlates :
                               (normalized['No. of Extra Plates'] !== undefined ? normalized['No. of Extra Plates'] :
                               (normalized['No. Of Extra Plates'] !== undefined ? normalized['No. Of Extra Plates'] : ''));

        const rawFrontPlates = normalized.noOfFrontPlate !== undefined ? normalized.noOfFrontPlate :
                               (normalized['No. of Plate'] !== undefined ? normalized['No. of Plate'] :
                               (normalized['No. of Front Plate'] !== undefined ? normalized['No. of Front Plate'] : 1));

        let vName = normalized.vendorName || normalized['Vendor Name'];
        let mName = normalized.coatingPlateMachine || normalized['Coating Machine'] || normalized['Coating Plate Machine'];
        let dName = normalized.designerName || normalized.designer || normalized['Designer Name'];
        let pSize = normalized.plateSize || normalized['Plate Size'];
        let pStatus = normalized.coatingPlateStatus || normalized['Coating Plate Status'];

        // Clean up duplicate/formatted keys from backend
        delete normalized['Color Code'];
        delete normalized['Colour Code'];
        delete normalized['colourCode'];
        delete normalized['Extra Plate Color Code'];
        delete normalized['No. of Extra Plates'];
        delete normalized['No. Of Extra Plates'];
        delete normalized['Extra Plate'];
        delete normalized['Extra Plate?'];
        delete normalized['Vendor Name'];
        delete normalized['Coating Machine'];
        delete normalized['Coating Plate Machine'];
        delete normalized['Designer Name'];
        delete normalized['Plate Size'];
        delete normalized['Coating Plate Status'];
        delete normalized['No. of Plate'];
        delete normalized['No. of Front Plate'];
        delete normalized['No. Of Front Plate'];

        normalized['extraPlate'] = isExtra ? 'Yes' : 'No';

        if (isExtra) {
          normalized['colorCode'] = rawColor || 'K';
          if (rawExtraPlates !== undefined && rawExtraPlates !== '') {
            normalized['noOfExtraPlates'] = rawExtraPlates;
          }
        } else {
          normalized['colorCode'] = 'K';
          delete normalized['noOfExtraPlates'];
          delete normalized['extraPlateReason'];
          delete normalized['Extra Plate Reason'];
          delete normalized['otherReason'];
          delete normalized['extraPlateDate'];
        }

        // No. of Plate
        normalized['noOfFrontPlate'] = Number(rawFrontPlates || 1);

        // Vendor Name
        if (vName && typeof vName === 'object') {
          vName = vName.vendorName || vName.name || '';
        }
        if (vName && String(vName).trim() !== 'Select Vendor Name') {
          normalized['vendorName'] = String(vName).trim();
        } else {
          delete normalized['vendorName'];
        }

        // Coating Machine
        if (mName && typeof mName === 'object') {
          mName = mName.machineName || mName.name || '';
        }
        if (mName && String(mName).trim() !== 'Select Machine Name') {
          normalized['coatingPlateMachine'] = String(mName).trim();
        } else {
          delete normalized['coatingPlateMachine'];
        }

        // Designer Name
        if (dName && typeof dName === 'object') {
          dName = dName.designerName || dName.name || '';
        }
        if (dName && String(dName).trim() !== 'Select Designer') {
          normalized['designerName'] = String(dName).trim();
        } else {
          delete normalized['designerName'];
        }

        // Plate Size
        if (!pSize) {
          const mObj = typeof normalized.coatingPlateMachine === 'object' ? normalized.coatingPlateMachine : null;
          if (mObj) {
            const len = mObj.plateSizeLength || '';
            const wid = mObj.plateSizeWidth || '';
            if (len && wid) pSize = `${len} x ${wid}`;
            else if (len || wid) pSize = len || wid;
          }
        }
        if (!pSize && normalized.jobCardNo && typeof normalized.jobCardNo === 'object') {
          pSize = normalized.jobCardNo.sheetSize || normalized.jobCardNo.jobSize || '';
        }
        normalized['plateSize'] = pSize || 'N/A';

        // Coating Plate Status
        if (!pStatus) {
          normalized['coatingPlateStatus'] = 'Pending';
        } else {
          const sStr = String(pStatus).trim();
          normalized['coatingPlateStatus'] = sStr.charAt(0).toUpperCase() + sStr.slice(1);
        }
      }

      const isJobSheetMod = String(selectedLog?.moduleName || '').toLowerCase().replace(/[\s_-]+/g, '') === 'jobsheetpreparation';
      if (isJobSheetMod) {
        const rawSize = normalized.jobPaperSize || normalized['Job Paper Size'] || normalized['Job Paper Size (inch)'];
        if (rawSize) {
          normalized['jobPaperSize'] = rawSize;
          delete normalized['Job Paper Size'];
          delete normalized['Job Paper Size (inch)'];

          const cleanSizeStr = String(rawSize).trim();
          if (cleanSizeStr.toLowerCase().includes('x')) {
            const parts = cleanSizeStr.toLowerCase().split('x').map(p => p.trim());
            if (parts.length >= 2 && !isNaN(parts[0]) && !isNaN(parts[1]) && Number(parts[0]) > 0) {
              const lCm = (parseFloat(parts[0]) * 2.54).toFixed(2);
              const wCm = (parseFloat(parts[1]) * 2.54).toFixed(2);
              normalized['jobPaperSizeCm'] = `${lCm} x ${wCm}`;
            }
          }
        }
      }

      // Job Card Generate paper size (inch & cm) and sheet size (inch & cm) calculation
      let rawSheetSize = normalized.sheetSize || normalized['Paper Size (Inch)'] || normalized['Paper Size (inch)'];
      let rawJobSize = normalized.jobSize || normalized['Sheet Size (inch)'] || normalized['Sheet Size (Inch)'];

      if (!rawSheetSize && rawJobSize) rawSheetSize = rawJobSize;
      if (!rawSheetSize && normalized.jobPaperSize) rawSheetSize = normalized.jobPaperSize;

      if (!rawJobSize && rawSheetSize) rawJobSize = rawSheetSize;
      if (!rawJobSize && normalized.jobPaperSize) rawJobSize = normalized.jobPaperSize;

      if (rawSheetSize) {
        normalized['sheetSize'] = rawSheetSize;
        delete normalized['Paper Size (Inch)'];
        delete normalized['Paper Size (inch)'];

        const cleanSizeStr = String(rawSheetSize).trim();
        if (cleanSizeStr.toLowerCase().includes('x')) {
          const parts = cleanSizeStr.toLowerCase().split('x').map(p => p.trim());
          if (parts.length >= 2 && !isNaN(parts[0]) && !isNaN(parts[1]) && Number(parts[0]) > 0) {
            const lCm = (parseFloat(parts[0]) * 2.54).toFixed(2);
            const wCm = (parseFloat(parts[1]) * 2.54).toFixed(2);
            normalized['sheetSizeCm'] = `${lCm} x ${wCm}`;
          }
        }
      }

      if (rawJobSize) {
        normalized['jobSize'] = rawJobSize;
        delete normalized['Sheet Size (inch)'];
        delete normalized['Sheet Size (Inch)'];

        const cleanSizeStr = String(rawJobSize).trim();
        if (cleanSizeStr.toLowerCase().includes('x')) {
          const parts = cleanSizeStr.toLowerCase().split('x').map(p => p.trim());
          if (parts.length >= 2 && !isNaN(parts[0]) && !isNaN(parts[1]) && Number(parts[0]) > 0) {
            const lCm = (parseFloat(parts[0]) * 2.54).toFixed(2);
            const wCm = (parseFloat(parts[1]) * 2.54).toFixed(2);
            normalized['jobSizeCm'] = `${lCm} x ${wCm}`;
          }
        }
      }

      return normalized;
    };

    const sharedArtDetails = (typeof selectedLog?.newData?.jobCardNo === 'object' && Array.isArray(selectedLog?.newData?.jobCardNo?.artWorkDetails))
      ? selectedLog.newData.jobCardNo.artWorkDetails
      : ((typeof selectedLog?.previousData?.jobCardNo === 'object' && Array.isArray(selectedLog?.previousData?.jobCardNo?.artWorkDetails))
        ? selectedLog.previousData.jobCardNo.artWorkDetails
        : []);

    const previousData = normalizeData(selectedLog.previousData, sharedArtDetails, selectedLog.newData);
    const newData = normalizeData(selectedLog.newData, sharedArtDetails, selectedLog.previousData);
    const action = selectedLog.action;

    if (previousData) {
      Object.keys(previousData).forEach(key => allKeys.add(key));
    }
    if (newData) {
      Object.keys(newData).forEach(key => allKeys.add(key));
    }

    // Filter and sort fields
    return Array.from(allKeys)
      .filter(key => {
        // Hide internal/specific fields using module-specific logic
        if (isFieldHiddenForModule(key, selectedLog.moduleName, action)) return false;

        // Hide system/technical defaults during CREATE action to keep the log clean
        if (action === 'CREATE') {
          const createNoiseFieldsLower = new Set([
            'isrevoked', 'foilsfront', 'foilsback', 'embossfront', 'embossback',
            'sendplate', 'platestatus', 'platefileurl', 'platerequirements',
            'platetoken', 'platemessageid', 'emailrecipients', 'platelogs',
            'vendorresponses', 'selectedfoilids', 'secondaryfoilids',
            'selectedembossids', 'secondaryembossids', 'jobcardnos', 'jobcardflag',
            'sendingtime', 'correctioninformation',
            // Coating Plate / Printing Plate — fields auto-computed or irrelevant on CREATE
            'platetype',
            'printingfrontside', 'printingbackside',
            // Foils / Emboss process edit fields — irrelevant on initial CREATE
            'embosstype', 'foiltype', 'upsemboss', 'upsfoilsfront', 'upsfoilsback',
            'reference', 'referenceid', 'referencefront', 'referenceback',
            'embossimage', 'foilsimage', 'items', 'itemsbreakdown'
          ]);
          const normKey = String(key || '').toLowerCase().replace(/[\s_-]+/g, '');
          if (createNoiseFieldsLower.has(normKey)) return false;

          // CoatingPlate-specific: hide extra plate fields when extraPlate is false/No on create
          const cleanMod2 = String(selectedLog.moduleName || '').toLowerCase().replace(/[\s_-]+/g, '');
          if (cleanMod2 === 'coatingplate') {
            const coatingCreateHideLower = new Set([
              'extraplatereason', 'otherreason',
              'cancelreason', 'sendplate', 'sendingdate',
            ]);
            if (coatingCreateHideLower.has(normKey)) return false;
          }
        }

        const cleanMod = String(selectedLog.moduleName || '').toLowerCase().replace(/[\s_-]+/g, '');

        // Hide scalar process fields for Foils and Emboss if items breakdown is present
        if (['foils', 'emboss'].includes(cleanMod)) {
          const normKey = String(key || '').toLowerCase().replace(/[\s_-]+/g, '');
          const scalarProcessFields = new Set([
            'ups', 'upsfoilsfront', 'upsfoilsback', 'upsemboss',
            'reference', 'referenceid', 'referencefront', 'referenceback',
            'embosstype', 'foiltype'
          ]);
          const hasItemsBreakdown = (Array.isArray(newData?.items) && newData.items.length > 0) ||
                                    (Array.isArray(previousData?.items) && previousData.items.length > 0) ||
                                    newData?.selectedFoilIds || newData?.selectedEmbossIds ||
                                    previousData?.selectedFoilIds || previousData?.selectedEmbossIds;
          if (hasItemsBreakdown && scalarProcessFields.has(normKey)) {
            return false;
          }
        }
        if (cleanMod === 'salesorderbooking' && action === 'DELETE' && key === 'isBatchRequired') {
          return false;
        }

        // Hide 'product' (singular) for OrderReceived and SalesOrderBooking to prevent duplicate displaying with 'products'
        if ((selectedLog.moduleName === 'OrderReceived' || selectedLog.moduleName === 'SalesOrderBooking') && key === 'product') {
          return false;
        }

        // Hide batchCreationMode if batch is not required
        if (key === 'batchCreationMode') {
          const isBatchReq = newData?.isBatchRequired !== undefined ? newData.isBatchRequired : previousData?.isBatchRequired;
          if (isBatchReq) {
            const strVal = String(isBatchReq).toLowerCase().trim();
            if (strVal !== 'true' && strVal !== 'yes' && strVal !== '1') {
              return false;
            }
          } else {
            return false;
          }
        }

        // Hide key if it looks like technical ID
        const lowerKey = key.toLowerCase();
        const normKey = lowerKey.replace(/[\s_-]+/g, '');
        if (lowerKey === 'id' || lowerKey === '_id' || lowerKey === '__v') return false;
        const isAllowedId = ['referenceid', 'referenceartworkid', 'reference', 'reference artwork id', 'reference id'].includes(normKey) || lowerKey.includes('sob');
        if (!isAllowedId && (lowerKey.endsWith('id') || lowerKey.endsWith('_id'))) return false;

        let oldVal = getFieldValue(previousData, key);
        let newVal = getFieldValue(newData, key);

        // Hide if empty in both
        if (isEmpty(oldVal) && isEmpty(newVal)) return false;

        // For UPDATE: show all fields (changed fields are highlighted and sorted to top)
        if (action === 'UPDATE') {
          // Keep all valid document fields visible
        }

        return true;
      })
      .sort((a, b) => {
        // Changed fields first
        const oldValA = getFieldValue(previousData, a);
        const newValA = getFieldValue(newData, a);
        const oldValB = getFieldValue(previousData, b);
        const newValB = getFieldValue(newData, b);
        const isAChanged = hasValueChanged(oldValA, newValA) || selectedLog.changedFields?.includes(a);
        const isBChanged = hasValueChanged(oldValB, newValB) || selectedLog.changedFields?.includes(b);
        if (isAChanged && !isBChanged) return -1;
        if (!isAChanged && isBChanged) return 1;
        return a.localeCompare(b);
      });
  };

  // Render the comparison table
  const renderComparisonTable = () => {
    if (!selectedLog) return null;

    const { action, changedFields = [] } = selectedLog;
    
    // Normalize logic to flatten nested sendForApproval
    const normalizeData = (data, customArtDetails = []) => {
      if (!data) return data;
      const normalized = { ...data };
      if (normalized.sendForApproval && typeof normalized.sendForApproval === 'object') {
        const sfa = normalized.sendForApproval;
        if (sfa.status !== undefined) normalized['Send For Approval'] = sfa.status;
        if (sfa.designerName !== undefined) normalized['Designer Name'] = sfa.designerName;
        if (sfa.email !== undefined) normalized['Client Email'] = sfa.email;
        if (sfa.googleDriveLink !== undefined) normalized['Google Drive Link'] = sfa.googleDriveLink;
        if (sfa.dateAndTime !== undefined) normalized['Date & Time'] = sfa.dateAndTime;
      }
      const driveVal = normalized.googleDriveLink || normalized['Google Drive Link'] || normalized['Google Drive Link (File or Folder)'];
      if (driveVal) {
        normalized['Google Drive Link'] = driveVal;
      }
      const emailVal = normalized.email || normalized.clientEmail || normalized['Client Email'] || normalized['Email'] || (normalized.sendForApproval && typeof normalized.sendForApproval === 'object' ? normalized.sendForApproval.email : undefined);
      if (emailVal !== undefined && emailVal !== null && emailVal !== '') {
        normalized['Client Email'] = emailVal;
      }
      if (normalized.emailRecipients && typeof normalized.emailRecipients === 'object') {
        normalized['manualEmail'] = normalized.emailRecipients.manualEmail || '';
      }

      const isOrdRecMod = String(selectedLog?.moduleName || '').toLowerCase().replace(/[\s_-]+/g, '') === 'orderreceived';
      const refVal = normalized.referenceId || normalized.reference || normalized.referenceID || normalized['Reference Artwork ID'] || normalized['Reference Artwork I D'] || normalized['Reference Id'] || (typeof normalized.salesOrderBookingId === 'object' ? normalized.salesOrderBookingId?.referenceId : undefined);

      delete normalized.referenceId;
      delete normalized.referenceID;
      delete normalized.reference;
      delete normalized['Reference Artwork I D'];
      delete normalized['Reference Artwork ID'];
      delete normalized['Reference Id'];

      if (!isOrdRecMod && refVal !== undefined && refVal !== null && refVal !== '') {
        normalized['Reference Id'] = refVal;
      }

      // Normalize sizeInMm to 2D (LxW) if category is 2D (e.g. Leaflet)
      const rawCat2 = normalized.category || normalized['Category'];
      const catStr2 = typeof rawCat2 === 'object' ? (rawCat2.categoryName || rawCat2.name || '') : String(rawCat2 || '');
      // Owner 2026-11-21: the category's Size measures (Master › Category), never its name
      const is3DCat2 = isThreeDimensional(categoryOf(rawCat2, catStr2));
      const rawSize2 = normalized.sizeInMm || normalized['Size in mm'] || normalized['Size In Mm'];
      if (!is3DCat2 && typeof rawSize2 === 'string' && rawSize2.toLowerCase().includes('x')) {
        const parts = rawSize2.toLowerCase().split('x').map(p => p.trim()).filter(Boolean);
        if (parts.length === 3) {
          const clean2D = `${parts[0]}x${parts[1]}`;
          if (normalized.sizeInMm) normalized.sizeInMm = clean2D;
          if (normalized['Size in mm']) normalized['Size in mm'] = clean2D;
          if (normalized['Size In Mm']) normalized['Size In Mm'] = clean2D;
        }
      }
      
      const extractSideColors = (side, artworkDetails = [], isFront = true) => {
        const activeColors = new Set();
        if (side && typeof side === 'object' && side.colors) {
          if (side.colors.c) activeColors.add('C');
          if (side.colors.m) activeColors.add('M');
          if (side.colors.y) activeColors.add('Y');
          if (side.colors.k) activeColors.add('K');
          if (side.colors.pantone) {
            const inks = Array.isArray(side.pantoneInkCodes)
              ? side.pantoneInkCodes.map(i => typeof i === 'object' ? (i.materialName || i.name || i.PANTONENAME || i.label) : String(i)).filter(Boolean)
              : [];
            if (inks.length > 0) inks.forEach(ink => activeColors.add(`Pantone (${ink})`));
            else activeColors.add('Pantone');
          }
        }
        if (activeColors.size === 0 && Array.isArray(artworkDetails)) {
          artworkDetails.forEach(aw => {
            const targetSide = isFront ? aw?.printingFrontSide : aw?.printingBackSide;
            const inkCodes = isFront ? (aw?.frontPantoneInkCode || targetSide?.pantoneInkCodes) : (aw?.backPantoneInkCode || targetSide?.pantoneInkCodes);
            if (targetSide?.colors) {
              if (targetSide.colors.c) activeColors.add('C');
              if (targetSide.colors.m) activeColors.add('M');
              if (targetSide.colors.y) activeColors.add('Y');
              if (targetSide.colors.k) activeColors.add('K');
              if (targetSide.colors.pantone) {
                const inks = Array.isArray(inkCodes)
                  ? inkCodes.map(i => typeof i === 'object' ? (i.materialName || i.name || i.PANTONENAME || i.label) : String(i)).filter(Boolean)
                  : [];
                if (inks.length > 0) inks.forEach(ink => activeColors.add(`Pantone (${ink})`));
                else activeColors.add('Pantone');
              }
            }
          });
        }
        return activeColors.size > 0 ? Array.from(activeColors).join(', ') : 'None';
      };

      const isDieDrawingMod = String(selectedLog?.moduleName || '').toLowerCase().replace(/[\s_-]+/g, '') === 'diedrawing' || data.dieDrawingStatus !== undefined;
      if (isDieDrawingMod) {
        let upsVal = normalized.totalUps !== undefined ? normalized.totalUps :
                     (normalized['Total UPS'] !== undefined ? normalized['Total UPS'] :
                     (normalized.ups !== undefined ? normalized.ups : undefined));
        
        if ((upsVal === undefined || upsVal === null || upsVal === '') && typeof normalized.jobCardNo === 'object') {
          const artDetails = normalized.jobCardNo?.artWorkDetails || [];
          if (Array.isArray(artDetails) && artDetails.length > 0) {
            let total = 0;
            artDetails.forEach((row) => {
              if (Array.isArray(row.artWorkBatches) && row.artWorkBatches.length > 0) {
                row.artWorkBatches.forEach((batch) => {
                  total += Number(batch.ups || 0);
                });
              } else if (row.ups) {
                total += Number(row.ups || 0);
              }
            });
            if (total > 0) upsVal = total;
          }
        }
        if (upsVal !== undefined && upsVal !== null && upsVal !== '') {
          normalized['totalUps'] = Number(upsVal);
        }
      }

      const isPrintingPlateMod = String(selectedLog?.moduleName || '').toLowerCase().replace(/[\s_-]+/g, '') === 'printingplate' || data.printingPlateMachine || data.printingFrontSide || data.printingBackSide;

      if (isPrintingPlateMod) {
        const artDetails = (typeof normalized.jobCardNo === 'object' && Array.isArray(normalized.jobCardNo?.artWorkDetails))
          ? normalized.jobCardNo.artWorkDetails
          : (Array.isArray(customArtDetails) ? customArtDetails : []);
        const frontColorsRes = extractSideColors(normalized.printingFrontSide, artDetails, true);
        const backColorsRes = extractSideColors(normalized.printingBackSide, artDetails, false);

        // Extract raw values before deleting duplicate keys
        const rawFc = normalized.printingFrontColorCode || normalized['Printing Front Color Code'];
        const rawBc = normalized.printingBackColorCode || normalized['Printing Back Color Code'];
        const rawEp = normalized.extraPlate !== undefined ? normalized.extraPlate : normalized['Extra Plate?'];
        const rawFp = normalized.noOfFrontPlate !== undefined ? normalized.noOfFrontPlate : (normalized['No. of Front Plate'] || normalized['No. Of Front Plates']);
        const rawBp = normalized.noOfBackPlate !== undefined ? normalized.noOfBackPlate : (normalized['No. of Back Plate'] || normalized['No. Of Back Plates']);
        let vName = normalized.vendorName || normalized['Vendor Name'];
        let mName = normalized.printingPlateMachine || normalized['Printing Machine'];
        let pSize = normalized.plateSize || normalized['Plate Size'];
        let pStatus = normalized.printingPlateStatus || normalized['Printing Plate Status'];

        // Clean up duplicate/formatted keys sent from backend to ensure 1 single canonical key per field
        delete normalized['Vendor Name'];
        delete normalized['Printing Machine'];
        delete normalized['Plate Size'];
        delete normalized['Printing Plate Status'];
        delete normalized['Extra Plate'];
        delete normalized['Extra Plate?'];
        delete normalized['Printing Front Color Code'];
        delete normalized['Printing Back Color Code'];
        delete normalized['No. of Front Plate'];
        delete normalized['No. Of Front Plate'];
        delete normalized['No. of Front Plates'];
        delete normalized['No. Of Front Plates'];
        delete normalized['No. of Back Plate'];
        delete normalized['No. Of Back Plate'];
        delete normalized['No. of Back Plates'];
        delete normalized['No. Of Back Plates'];

        if (rawFc && rawFc !== 'None') {
          normalized['printingFrontColorCode'] = rawFc;
        } else if (frontColorsRes !== 'None') {
          normalized['printingFrontColorCode'] = frontColorsRes;
        } else {
          normalized['printingFrontColorCode'] = 'None';
        }

        if (rawBc && rawBc !== 'None') {
          normalized['printingBackColorCode'] = rawBc;
        } else if (backColorsRes !== 'None') {
          normalized['printingBackColorCode'] = backColorsRes;
        } else {
          normalized['printingBackColorCode'] = 'None';
        }

        const isEp = rawEp === true || rawEp === 'true' || String(rawEp).toLowerCase() === 'yes';
        normalized['extraPlate'] = isEp ? 'Yes' : 'No';

        if (rawFp !== undefined && rawFp !== null && rawFp !== '') {
          normalized['noOfFrontPlate'] = Number(rawFp);
        } else {
          const fcStr = normalized['printingFrontColorCode'] || '';
          if (fcStr && fcStr !== 'None') {
            const count = fcStr.split(',').map(s => s.trim()).filter(Boolean).length;
            normalized['noOfFrontPlate'] = count;
          } else {
            normalized['noOfFrontPlate'] = 0;
          }
        }

        if (rawBp !== undefined && rawBp !== null && rawBp !== '') {
          normalized['noOfBackPlate'] = Number(rawBp);
        } else {
          const bcStr = normalized['printingBackColorCode'] || '';
          if (bcStr && bcStr !== 'None') {
            const count = bcStr.split(',').map(s => s.trim()).filter(Boolean).length;
            normalized['noOfBackPlate'] = count;
          } else {
            normalized['noOfBackPlate'] = 0;
          }
        }

        // Vendor Name
        if (vName && typeof vName === 'object') {
          vName = vName.vendorName || vName.name || '';
        }
        if (vName && String(vName).trim() !== 'Select Vendor Name') {
          normalized['vendorName'] = String(vName).trim();
        } else {
          delete normalized['vendorName'];
        }

        // Printing Machine
        if (mName && typeof mName === 'object') {
          mName = mName.machineName || mName.name || '';
        }
        if (mName && String(mName).trim() !== 'Select Machine Name') {
          normalized['printingPlateMachine'] = String(mName).trim();
        } else {
          delete normalized['printingPlateMachine'];
        }

        // Plate Size
        if (!pSize) {
          const mObj = typeof normalized.printingPlateMachine === 'object' ? normalized.printingPlateMachine : null;
          if (mObj) {
            const len = mObj.plateSizeLength || '';
            const wid = mObj.plateSizeWidth || '';
            if (len && wid) pSize = `${len} x ${wid}`;
            else if (len || wid) pSize = len || wid;
          }
        }
        normalized['plateSize'] = pSize || '-';

        // Printing Plate Status
        if (!pStatus) {
          normalized['printingPlateStatus'] = 'Pending';
        } else {
          const sStr = String(pStatus).trim();
          normalized['printingPlateStatus'] = sStr.charAt(0).toUpperCase() + sStr.slice(1);
        }
      }

      const isCoatingPlateMod = String(selectedLog?.moduleName || '').toLowerCase().replace(/[\s_-]+/g, '') === 'coatingplate' || data?.coatingPlateMachine;
      if (isCoatingPlateMod) {
        // 1. Extra Plate detection
        const extraVal = normalized.extraPlate !== undefined ? normalized.extraPlate :
                         (normalized['Extra Plate'] !== undefined ? normalized['Extra Plate'] : data?.extraPlate);
        const isExtra = extraVal === true || extraVal === 'true' || String(extraVal).toLowerCase() === 'yes' ||
                        Boolean(normalized.extraPlateReason || normalized['Extra Plate Reason'] || normalized.noOfExtraPlates || normalized['No. of Extra Plates']) ||
                        (normalized.colorCode && String(normalized.colorCode).toUpperCase() !== 'K') ||
                        Boolean(normalized['Extra Plate Color Code']);

        // Extract raw values before deleting duplicate keys
        const rawColor = normalized.colorCode !== undefined ? normalized.colorCode :
                         (normalized['Extra Plate Color Code'] !== undefined ? normalized['Extra Plate Color Code'] :
                         (normalized['Color Code'] !== undefined ? normalized['Color Code'] :
                         (normalized['Colour Code'] !== undefined ? normalized['Colour Code'] :
                         (normalized.colourCode !== undefined ? normalized.colourCode : ''))));

        const rawExtraPlates = normalized.noOfExtraPlates !== undefined ? normalized.noOfExtraPlates :
                               (normalized['No. of Extra Plates'] !== undefined ? normalized['No. of Extra Plates'] :
                               (normalized['No. Of Extra Plates'] !== undefined ? normalized['No. Of Extra Plates'] : ''));

        const rawFrontPlates = normalized.noOfFrontPlate !== undefined ? normalized.noOfFrontPlate :
                               (normalized['No. of Plate'] !== undefined ? normalized['No. of Plate'] :
                               (normalized['No. of Front Plate'] !== undefined ? normalized['No. of Front Plate'] : 1));

        let vName = normalized.vendorName || normalized['Vendor Name'];
        let mName = normalized.coatingPlateMachine || normalized['Coating Machine'] || normalized['Coating Plate Machine'];
        let dName = normalized.designerName || normalized.designer || normalized['Designer Name'];
        let pSize = normalized.plateSize || normalized['Plate Size'];
        let pStatus = normalized.coatingPlateStatus || normalized['Coating Plate Status'];

        // Clean up duplicate/formatted keys from backend
        delete normalized['Color Code'];
        delete normalized['Colour Code'];
        delete normalized['colourCode'];
        delete normalized['Extra Plate Color Code'];
        delete normalized['No. of Extra Plates'];
        delete normalized['No. Of Extra Plates'];
        delete normalized['Extra Plate'];
        delete normalized['Extra Plate?'];
        delete normalized['Vendor Name'];
        delete normalized['Coating Machine'];
        delete normalized['Coating Plate Machine'];
        delete normalized['Designer Name'];
        delete normalized['Plate Size'];
        delete normalized['Coating Plate Status'];
        delete normalized['No. of Plate'];
        delete normalized['No. of Front Plate'];
        delete normalized['No. Of Front Plate'];

        normalized['extraPlate'] = isExtra ? 'Yes' : 'No';

        if (isExtra) {
          normalized['colorCode'] = rawColor || 'K';
          if (rawExtraPlates !== undefined && rawExtraPlates !== '') {
            normalized['noOfExtraPlates'] = rawExtraPlates;
          }
        } else {
          normalized['colorCode'] = 'K';
          delete normalized['noOfExtraPlates'];
          delete normalized['extraPlateReason'];
          delete normalized['Extra Plate Reason'];
          delete normalized['otherReason'];
          delete normalized['extraPlateDate'];
        }

        // No. of Plate
        normalized['noOfFrontPlate'] = Number(rawFrontPlates || 1);

        // Vendor Name
        if (vName && typeof vName === 'object') {
          vName = vName.vendorName || vName.name || '';
        }
        if (vName && String(vName).trim() !== 'Select Vendor Name') {
          normalized['vendorName'] = String(vName).trim();
        } else {
          delete normalized['vendorName'];
        }

        // Coating Machine
        if (mName && typeof mName === 'object') {
          mName = mName.machineName || mName.name || '';
        }
        if (mName && String(mName).trim() !== 'Select Machine Name') {
          normalized['coatingPlateMachine'] = String(mName).trim();
        } else {
          delete normalized['coatingPlateMachine'];
        }

        // Designer Name
        if (dName && typeof dName === 'object') {
          dName = dName.designerName || dName.name || '';
        }
        if (dName && String(dName).trim() !== 'Select Designer') {
          normalized['designerName'] = String(dName).trim();
        } else {
          delete normalized['designerName'];
        }

        // Plate Size
        if (!pSize) {
          const mObj = typeof normalized.coatingPlateMachine === 'object' ? normalized.coatingPlateMachine : null;
          if (mObj) {
            const len = mObj.plateSizeLength || '';
            const wid = mObj.plateSizeWidth || '';
            if (len && wid) pSize = `${len} x ${wid}`;
            else if (len || wid) pSize = len || wid;
          }
        }
        if (!pSize && normalized.jobCardNo && typeof normalized.jobCardNo === 'object') {
          pSize = normalized.jobCardNo.sheetSize || normalized.jobCardNo.jobSize || '';
        }
        normalized['plateSize'] = pSize || 'N/A';

        // Coating Plate Status
        if (!pStatus) {
          normalized['coatingPlateStatus'] = 'Pending';
        } else {
          const sStr = String(pStatus).trim();
          normalized['coatingPlateStatus'] = sStr.charAt(0).toUpperCase() + sStr.slice(1);
        }
      }

      const isJobSheetMod = String(selectedLog?.moduleName || '').toLowerCase().replace(/[\s_-]+/g, '') === 'jobsheetpreparation';
      if (isJobSheetMod) {
        const rawSize = normalized.jobPaperSize || normalized['Job Paper Size'] || normalized['Job Paper Size (inch)'];
        if (rawSize) {
          normalized['jobPaperSize'] = rawSize;
          delete normalized['Job Paper Size'];
          delete normalized['Job Paper Size (inch)'];

          const cleanSizeStr = String(rawSize).trim();
          if (cleanSizeStr.toLowerCase().includes('x')) {
            const parts = cleanSizeStr.toLowerCase().split('x').map(p => p.trim());
            if (parts.length >= 2 && !isNaN(parts[0]) && !isNaN(parts[1]) && Number(parts[0]) > 0) {
              const lCm = (parseFloat(parts[0]) * 2.54).toFixed(2);
              const wCm = (parseFloat(parts[1]) * 2.54).toFixed(2);
              normalized['jobPaperSizeCm'] = `${lCm} x ${wCm}`;
            }
          }
        }
      }

      // Job Card Generate paper size (inch & cm) and sheet size (inch & cm) calculation
      let rawSheetSize = normalized.sheetSize || normalized['Paper Size (Inch)'] || normalized['Paper Size (inch)'];
      let rawJobSize = normalized.jobSize || normalized['Sheet Size (inch)'] || normalized['Sheet Size (Inch)'];

      if (!rawSheetSize && rawJobSize) rawSheetSize = rawJobSize;
      if (!rawSheetSize && normalized.jobPaperSize) rawSheetSize = normalized.jobPaperSize;

      if (!rawJobSize && rawSheetSize) rawJobSize = rawSheetSize;
      if (!rawJobSize && normalized.jobPaperSize) rawJobSize = normalized.jobPaperSize;

      if (rawSheetSize) {
        normalized['sheetSize'] = rawSheetSize;
        delete normalized['Paper Size (Inch)'];
        delete normalized['Paper Size (inch)'];

        const cleanSizeStr = String(rawSheetSize).trim();
        if (cleanSizeStr.toLowerCase().includes('x')) {
          const parts = cleanSizeStr.toLowerCase().split('x').map(p => p.trim());
          if (parts.length >= 2 && !isNaN(parts[0]) && !isNaN(parts[1]) && Number(parts[0]) > 0) {
            const lCm = (parseFloat(parts[0]) * 2.54).toFixed(2);
            const wCm = (parseFloat(parts[1]) * 2.54).toFixed(2);
            normalized['sheetSizeCm'] = `${lCm} x ${wCm}`;
          }
        }
      }

      if (rawJobSize) {
        normalized['jobSize'] = rawJobSize;
        delete normalized['Sheet Size (inch)'];
        delete normalized['Sheet Size (Inch)'];

        const cleanSizeStr = String(rawJobSize).trim();
        if (cleanSizeStr.toLowerCase().includes('x')) {
          const parts = cleanSizeStr.toLowerCase().split('x').map(p => p.trim());
          if (parts.length >= 2 && !isNaN(parts[0]) && !isNaN(parts[1]) && Number(parts[0]) > 0) {
            const lCm = (parseFloat(parts[0]) * 2.54).toFixed(2);
            const wCm = (parseFloat(parts[1]) * 2.54).toFixed(2);
            normalized['jobSizeCm'] = `${lCm} x ${wCm}`;
          }
        }
      }

      return normalized;
    };

    const sharedArtDetails = (typeof selectedLog?.newData?.jobCardNo === 'object' && Array.isArray(selectedLog?.newData?.jobCardNo?.artWorkDetails))
      ? selectedLog.newData.jobCardNo.artWorkDetails
      : ((typeof selectedLog?.previousData?.jobCardNo === 'object' && Array.isArray(selectedLog?.previousData?.jobCardNo?.artWorkDetails))
        ? selectedLog.previousData.jobCardNo.artWorkDetails
        : []);

    const previousData = normalizeData(selectedLog.previousData, sharedArtDetails, selectedLog.newData);
    const newData = normalizeData(selectedLog.newData, sharedArtDetails, selectedLog.previousData);
    const fields = getDisplayFields();

    const isCreate = action === 'CREATE';
    const isDelete = action === 'DELETE';
    const isUpdate = action === 'UPDATE';
    const isCancel = action === 'CANCEL';

    const isCoatingPlateMod = String(selectedLog?.moduleName || '').toLowerCase().replace(/[\s_-]+/g, '') === 'coatingplate';
    const isExtraPlate = isCoatingPlateMod && (
      newData?.extraPlate === 'Yes' || previousData?.extraPlate === 'Yes' ||
      newData?.extraPlate === true || previousData?.extraPlate === true ||
      Boolean(newData?.extraPlateReason || previousData?.extraPlateReason) ||
      Boolean(newData?.noOfExtraPlates || previousData?.noOfExtraPlates) ||
      Boolean(newData?.extraPlateDate || previousData?.extraPlateDate) ||
      (newData?.colorCode && String(newData.colorCode).toUpperCase() !== 'K') ||
      (previousData?.colorCode && String(previousData.colorCode).toUpperCase() !== 'K')
    );

    const changedFieldsSet = new Set((changedFields || []).map(f => String(f).toLowerCase().replace(/[\s_?-]+/g, '')));
    const isFieldChanged = (f) => {
      const normF = String(f).toLowerCase().replace(/[\s_?-]+/g, '');
      if (changedFieldsSet.has(normF)) return true;
      const formatted = String(formatFieldName(f, selectedLog?.moduleName, isExtraPlate) || '').toLowerCase().replace(/[\s_?-]+/g, '');
      if (changedFieldsSet.has(formatted)) return true;
      if ((f === 'colorCode' || f === 'colourCode') && (changedFieldsSet.has('extraplatecolorcode') || changedFieldsSet.has('colorcode') || changedFieldsSet.has('colourcode'))) return true;
      return false;
    };

    return (
      <Box overflowX="auto">
        <Table size="sm" variant="simple">
          <Thead bg={headerBg} position="sticky" top={0}>
            <Tr>
              <Th width="30%" py={3} fontSize="xs" textTransform="uppercase">Field</Th>
              <Th width="35%" py={3} fontSize="xs" textTransform="uppercase">Before</Th>
              <Th width="35%" py={3} fontSize="xs" textTransform="uppercase">After</Th>
            </Tr>
          </Thead>
          <Tbody>
            {fields.length === 0 ? (
              <Tr>
                <Td colSpan={3} textAlign="center" py={8}>
                  <Text color="gray.500">No data to display</Text>
                </Td>
              </Tr>
            ) : (
              fields.map((field) => {
                const oldVal = getFieldValue(previousData, field);
                const newVal = getFieldValue(newData, field);
                
                const isApprovalField = [
                  'send for approval', 
                  'email', 
                  'google drive link',
                  'google drive link (file or folder)', 
                  'designer name', 
                  'art work status'
                ].includes(field.toLowerCase());
                
                const isChanged = hasValueChanged(oldVal, newVal) && (
                  isFieldChanged(field) || 
                  (field === 'manualEmail' && (changedFields.includes('emailRecipients') || changedFields.includes('emailRecipients.manualEmail'))) ||
                  ((selectedLog.moduleName?.toLowerCase() === 'artwork' || selectedLog.moduleName?.toLowerCase() === 'art work') && isApprovalField)
                );

                // Determine row background
                let rowBg = "transparent";
                if (isCreate) rowBg = addedBg;
                else if (isDelete) rowBg = removedBg;
                else if (isCancel) rowBg = cancelBg;
                else if (isChanged) rowBg = changedBg;

                return (
                  <Tr key={field} bg={rowBg}>
                    <Td py={2} borderColor={borderColor} verticalAlign="top">
                      <HStack>
                        <Text fontWeight={isChanged ? "bold" : "normal"} fontSize="xs">
                          {formatFieldName(field, selectedLog?.moduleName, (
                            newData?.extraPlate === 'Yes' || previousData?.extraPlate === 'Yes' ||
                            newData?.extraPlate === true || previousData?.extraPlate === true ||
                            Boolean(newData?.extraPlateReason || previousData?.extraPlateReason) ||
                            Boolean(newData?.noOfExtraPlates || previousData?.noOfExtraPlates) ||
                            Boolean(newData?.extraPlateDate || previousData?.extraPlateDate) ||
                            (newData?.colorCode && String(newData.colorCode).toUpperCase() !== 'K') ||
                            (previousData?.colorCode && String(previousData.colorCode).toUpperCase() !== 'K')
                          ))}
                        </Text>
                        {isChanged && (
                          <Badge colorScheme="orange" fontSize="2xs" variant="solid">
                            Changed
                          </Badge>
                        )}
                      </HStack>
                    </Td>
                    <Td py={2} borderColor={borderColor} maxW="520px" overflow="hidden" verticalAlign="top">
                      {isCreate ? (
                        <Text fontSize="xs">-</Text>
                      ) : (
                        formatValue(oldVal, field, masterNamesCache, newVal)
                      )}
                    </Td>
                    <Td py={2} borderColor={borderColor} maxW="520px" overflow="hidden" verticalAlign="top">
                      {isDelete ? (
                        <Text fontSize="xs">-</Text>
                      ) : (
                        formatValue(newVal, field, masterNamesCache, oldVal)
                      )}
                    </Td>
                  </Tr>
                );
              })
            )}
          </Tbody>
        </Table>
      </Box>
    );
  };

  return (
    <>
      <Helmet>
        <title>Audit Logs | Parthoffset</title>
      </Helmet>

{/* Note: Removed CSS that was hiding last column - it was affecting the modal table too */}

      {/* Filter Section */}
      <Box mb={4} p={3}>
        <HStack spacing={4} flexWrap="wrap">
          <FormControl maxW="200px">
            <CustomFormLabel fontSize="xs" mb={1}>Module</CustomFormLabel>
            <CustomSelect
              size="sm"
              value={moduleFilter}
              onChange={(e) => setModuleFilter(e.target.value)}
              placeholder="All Modules"
            >
              {availableModules.map((mod) => (
                <option key={mod} value={mod}>{formatFieldName(mod)}</option>
              ))}
            </CustomSelect>
          </FormControl>

          <FormControl maxW="150px">
            <CustomFormLabel fontSize="xs" mb={1}>Action</CustomFormLabel>
            <CustomSelect
              size="sm"
              value={actionFilter}
              onChange={(e) => setActionFilter(e.target.value)}
              placeholder="All Actions"
            >
              <option value="CREATE">CREATE</option>
              <option value="UPDATE">UPDATE</option>
              <option value="CANCEL">CANCEL</option>
              <option value="DELETE">DELETE</option>
            </CustomSelect>
          </FormControl>

          <FormControl maxW="200px">
            <CustomFormLabel fontSize="xs" mb={1}>User</CustomFormLabel>
            <CustomSelect
              size="sm"
              value={userFilter}
              onChange={(e) => setUserFilter(e.target.value)}
              placeholder="All Users"
            >
              {availableUsers.map((u) => (
                <option key={u._id} value={u._id}>{u.name || u.userName}</option>
              ))}
            </CustomSelect>
          </FormControl>
        </HStack>
      </Box>

      <ListingLayout
        columns={[
          {
            name: "Action",
            value: "action",
            render: (row) => (
              <Badge
                colorScheme={ACTION_COLORS[row.action] || "gray"}
                fontSize="xs"
                px={2}
                py={0.5}
              >
                {row.action}
              </Badge>
            ),
          },
          { 
            name: "Module", 
            value: "moduleName",
            render: (row) => (
              <Text fontSize="xs" fontWeight="medium">
                {formatFieldName(row.moduleName)}
              </Text>
            )
          },
          {
            name: "Changed Fields",
            value: "changedFields",
            render: (row) => {
              if (row.action === "CREATE") {
                return <Text fontSize="xs" color="green.600" fontWeight="medium">New record created</Text>;
              }
              if (row.action === "CANCEL") {
                return <Text fontSize="xs" color="yellow.600" fontWeight="medium">Record cancelled</Text>;
              }
              if (!row.changedFields || row.changedFields.length === 0) {
                return row.action === "DELETE" ? (
                  <Text fontSize="xs" color="red.600">Record deleted</Text>
                ) : row.action === "CANCEL" ? (
                  <Text fontSize="xs" color="yellow.600">Record cancelled</Text>
                ) : (
                  <Text fontSize="xs" color="gray.500">-</Text>
                );
              }
              const filteredFields = [];
              const seenLabels = new Set();
              for (const f of (row.changedFields || [])) {
                if (isFieldHiddenForModule(f, row.moduleName, row.action)) continue;
                
                // Hide 'product' (singular) for OrderReceived and SalesOrderBooking to prevent duplicate displaying with 'products'
                if ((row.moduleName === 'OrderReceived' || row.moduleName === 'SalesOrderBooking') && f === 'product') {
                  continue;
                }

                const lower = String(f || '').toLowerCase();
                const normF = lower.replace(/[\s_-]+/g, '');
                if (lower === 'id' || lower === '_id' || lower === '__v') continue;
                const isAllowedIdF = ['referenceid', 'referenceartworkid', 'reference', 'reference artwork id', 'reference id'].includes(normF) || lower.includes('sob');
                if (!isAllowedIdF && (lower.endsWith('id') || lower.endsWith('_id'))) continue;

                // Check if value actually changed
                if (row.previousData && row.newData) {
                  const oldVal = getFieldValue(row.previousData, f);
                  const newVal = getFieldValue(row.newData, f);
                  if (!hasValueChanged(oldVal, newVal)) continue;
                }

                const label = formatFieldName(f, row.moduleName);
                if (seenLabels.has(label)) continue;
                seenLabels.add(label);

                filteredFields.push(f);
              }
              if (filteredFields.length === 0) {
                return row.action === "CREATE" ? (
                  <Text fontSize="xs" color="green.600">New record created</Text>
                ) : row.action === "DELETE" ? (
                  <Text fontSize="xs" color="red.600">Record deleted</Text>
                ) : row.action === "CANCEL" ? (
                  <Text fontSize="xs" color="yellow.600">Record cancelled</Text>
                ) : (
                  <Text fontSize="xs" color="gray.500">-</Text>
                );
              }
              return (
                <Text fontSize="xs" noOfLines={2}>
                  {filteredFields.slice(0, 5).map(f => formatFieldName(f, row.moduleName)).join(", ")}
                  {filteredFields.length > 5 && ` +${filteredFields.length - 5} more`}
                </Text>
              );
            },
          },
          {
            name: "Reason",
            value: "reason",
            render: (row) => {
              let displayReason = row.reason || '';
              if (!displayReason || displayReason.toLowerCase() === 'no reason provided') {
                if (row.action === 'DELETE') displayReason = 'Deleted';
                else if (row.action === 'CANCEL') displayReason = 'Cancelled';
                else if (row.action === 'CREATE') displayReason = 'Created';
                else displayReason = 'Updated';
              }
              return (
                <Text fontSize="xs" color="gray.600" title={displayReason} noOfLines={2}>
                  {displayReason}
                </Text>
              );
            },
          },
          {
            name: "User",
            value: "userId",
            render: (row) => (
              <Text fontSize="xs">
                {row.userId?.name || row.userId?.userName || row.userName || "-"}
              </Text>
            ),
          },
          {
            name: "Date & Time",
            value: "createdAt",
            render: (row) => (
              <Text fontSize="xs">
                {formatDateTime(row.createdAt)}
              </Text>
            ),
          },
          {
            name: "View",
            value: "_view",
            render: (row) => (
              <Tooltip label="View Details" placement="top">
                <IconButton
                  icon={<FiEye />}
                  size="xs"
                  variant="ghost"
                  colorScheme="blue"
                  onClick={(e) => {
                    e.stopPropagation();
                    handleViewLog(row);
                  }}
                  aria-label="View audit log details"
                />
              </Tooltip>
            ),
          },
        ]}
        url={buildUrl()}
        deleteurl={null}
        deleteMessage={null}
        selectedRows={selectedRows}
        setSelectedRows={setSelectedRows}
        query={query}
        searchFields={["moduleName", "reason", "userName"]}
        setQuery={setQuery}
        filters={filters}
        setFilters={setFilters}
        actionsShow={false}
        showReload={false}
        defaultSort="-createdAt"
        moduleName="auditLogs"
      />

      {/* Audit Detail Modal */}
      <Modal isOpen={isOpen} onClose={handleCloseModal} size="4xl" scrollBehavior="inside">
        <ModalOverlay bg="blackAlpha.600" />
        <ModalContent maxH="85vh">
          <ModalHeader borderBottom="1px solid" borderColor={borderColor} pb={4}>
            <VStack align="start" spacing={3}>
              <HStack spacing={3}>
                <Text fontSize="lg" fontWeight="bold">Audit Log Details</Text>
                {selectedLog && (
                  <Badge
                    colorScheme={ACTION_COLORS[selectedLog.action] || "gray"}
                    fontSize="sm"
                    px={3}
                    py={1}
                  >
                    {selectedLog.action}
                  </Badge>
                )}
              </HStack>
              {selectedLog && (
                <VStack align="start" spacing={3} mt={2} w="100%">
                  <HStack spacing={2} align="center">
                    <Text w="70px" fontWeight="bold" color="gray.700" fontSize="sm">Module:</Text>
                    <Badge colorScheme="gray" variant="subtle" px={3} py={1} borderRadius="md" fontSize="xs" textTransform="none">
                      {formatFieldName(selectedLog.moduleName)}
                    </Badge>
                  </HStack>
                  <HStack spacing={2} align="center">
                    <Text w="70px" fontWeight="bold" color="gray.700" fontSize="sm">User:</Text>
                    <Badge colorScheme="gray" variant="subtle" px={3} py={1} borderRadius="md" fontSize="xs" textTransform="none">
                      {selectedLog.userId?.name || selectedLog.userId?.userName || "-"}
                    </Badge>
                  </HStack>
                  <HStack spacing={2} align="center">
                    <Text w="70px" fontWeight="bold" color="gray.700" fontSize="sm">Date:</Text>
                    <Badge colorScheme="gray" variant="subtle" px={3} py={1} borderRadius="md" fontSize="xs" textTransform="none">
                      {new Date(selectedLog.createdAt).toLocaleString("en-GB", {
                        day: '2-digit',
                        month: 'short',
                        year: 'numeric',
                        hour: '2-digit',
                        minute: '2-digit',
                        second: '2-digit',
                      })}
                    </Badge>
                  </HStack>
                  {(() => {
                    let displayReason = selectedLog.reason || '';
                    if (!displayReason || displayReason.toLowerCase() === 'no reason provided' || displayReason.toLowerCase() === 'updated') {
                      const customReasonFromData = selectedLog.newData?.cancelReason ||
                                                   selectedLog.previousData?.cancelReason ||
                                                   selectedLog.newData?.cancellationReason ||
                                                   selectedLog.previousData?.cancellationReason ||
                                                   selectedLog.newData?._editReasons || 
                                                   selectedLog.newData?.reasonForEditing || 
                                                   selectedLog.newData?.reasonForEdit ||
                                                   selectedLog.newData?.reason ||
                                                   (Array.isArray(selectedLog.newData?.plateLogs) && selectedLog.newData.plateLogs.length > 0 ? selectedLog.newData.plateLogs[selectedLog.newData.plateLogs.length - 1]?.comments : null) ||
                                                   (Array.isArray(selectedLog.previousData?.plateLogs) && selectedLog.previousData.plateLogs.length > 0 ? selectedLog.previousData.plateLogs[selectedLog.previousData.plateLogs.length - 1]?.comments : null);
                      if (customReasonFromData) {
                        displayReason = Array.isArray(customReasonFromData) ? customReasonFromData.join(', ') : String(customReasonFromData);
                      } else if (!displayReason || displayReason.toLowerCase() === 'no reason provided') {
                        if (selectedLog.action === 'DELETE') displayReason = 'Deleted';
                        else if (selectedLog.action === 'CANCEL') displayReason = 'Cancelled';
                        else if (selectedLog.action === 'CREATE') displayReason = 'Created';
                        else displayReason = 'Updated';
                      }
                    }
                    return (
                      <HStack spacing={2} align="center">
                        <Text w="70px" fontWeight="bold" color="gray.700" fontSize="sm">Reason:</Text>
                        <Badge colorScheme={selectedLog.action === 'CANCEL' ? "yellow" : "gray"} variant="subtle" px={3} py={1} borderRadius="md" fontSize="xs" textTransform="none">
                          {displayReason}
                        </Badge>
                      </HStack>
                    );
                  })()}
                </VStack>
              )}
            </VStack>
          </ModalHeader>
          <ModalCloseButton />
          <ModalBody p={4}>
            {loadingDetail ? (
              <Flex justify="center" align="center" minH="200px">
                <Spinner size="lg" color="blue.500" />
              </Flex>
            ) : selectedLog ? (
              <Box>
                {/* Changed Fields / Cancel Summary */}
                {(selectedLog.action === 'UPDATE' || selectedLog.action === 'CANCEL') && (() => {
                  let uniqueChangedFields = Array.from(new Set(selectedLog.changedFields || []));
                  if (uniqueChangedFields.includes('emailRecipients') && !uniqueChangedFields.includes('manualEmail')) {
                    uniqueChangedFields.push('manualEmail');
                  }
                  const filteredChangedFields = uniqueChangedFields.filter(field => {
                    if (isFieldHiddenForModule(field, selectedLog.moduleName, selectedLog.action)) return false;

                    // Hide 'product' (singular) for OrderReceived and SalesOrderBooking to prevent duplicate displaying with 'products'
                    if ((selectedLog.moduleName === 'OrderReceived' || selectedLog.moduleName === 'SalesOrderBooking') && field === 'product') {
                      return false;
                    }

                    const lower = field.toLowerCase();
                    const normField = lower.replace(/[\s_-]+/g, '');
                    if (lower === 'id' || lower === '_id' || lower === '__v') return false;
                    const isAllowedIdBadge = ['referenceid', 'referenceartworkid', 'reference', 'reference artwork id', 'reference id'].includes(normField) || lower.includes('sob');
                    if (!isAllowedIdBadge && (lower.endsWith('id') || lower.endsWith('_id'))) return false;

                    // Check if value actually changed
                    const oldVal = selectedLog.previousData?.[field];
                    const newVal = selectedLog.newData?.[field];
                    if (!hasValueChanged(oldVal, newVal) && selectedLog.action !== 'CANCEL') return false;

                    return true;
                  }) || [];
                  if (filteredChangedFields.length === 0 && selectedLog.action !== 'CANCEL') return null;
                  const isCancelAction = selectedLog.action === 'CANCEL';
                  return (
                    <Box mb={4} p={3} bg={isCancelAction ? "yellow.50" : "orange.50"} borderRadius="md" border="1px solid" borderColor={isCancelAction ? "yellow.300" : "orange.200"}>
                      <Text fontSize="sm" fontWeight="bold" mb={2} color={isCancelAction ? "yellow.800" : "orange.800"}>
                        {isCancelAction ? "Cancelled Record / Changed Fields:" : `Changed Fields (${filteredChangedFields.length}):`}
                      </Text>
                      <HStack flexWrap="wrap" spacing={2}>
                        {filteredChangedFields.map((field) => {
                          const isExtraCoatingBadge = String(selectedLog?.moduleName || '').toLowerCase().replace(/[\s_-]+/g, '') === 'coatingplate' && (
                            selectedLog?.newData?.extraPlate === true ||
                            selectedLog?.previousData?.extraPlate === true ||
                            String(selectedLog?.newData?.extraPlate).toLowerCase() === 'true' ||
                            String(selectedLog?.previousData?.extraPlate).toLowerCase() === 'true' ||
                            String(selectedLog?.newData?.extraPlate).toLowerCase() === 'yes' ||
                            String(selectedLog?.previousData?.extraPlate).toLowerCase() === 'yes' ||
                            Boolean(selectedLog?.newData?.extraPlateReason || selectedLog?.previousData?.extraPlateReason) ||
                            Boolean(selectedLog?.newData?.noOfExtraPlates || selectedLog?.previousData?.noOfExtraPlates) ||
                            Boolean(selectedLog?.newData?.extraPlateDate || selectedLog?.previousData?.extraPlateDate) ||
                            (selectedLog?.newData?.colorCode && String(selectedLog.newData.colorCode).toUpperCase() !== 'K') ||
                            (selectedLog?.previousData?.colorCode && String(selectedLog.previousData.colorCode).toUpperCase() !== 'K')
                          );
                          return (
                            <Badge key={field} colorScheme={isCancelAction ? "yellow" : "orange"} variant="solid" fontSize="xs">
                              {formatFieldName(field, selectedLog?.moduleName, isExtraCoatingBadge)}
                            </Badge>
                          );
                        })}
                      </HStack>
                    </Box>
                  );
                })()}
                {/* Legend */}
                <HStack mb={3} spacing={6} fontSize="xs" color="gray.600">
                  {selectedLog.action === 'CREATE' && (
                    <Text fontWeight="semibold" color="green.600">New Record</Text>
                  )}
                  {selectedLog.action === 'DELETE' && (
                    <Text fontWeight="semibold" color="red.600">Deleted Record</Text>
                  )}
                  {selectedLog.action === 'CANCEL' && (
                    <Text fontWeight="semibold" color="yellow.600">Cancelled Record Details (Yellow Highlight)</Text>
                  )}
                  {selectedLog.action === 'UPDATE' && (
                    <Text fontWeight="semibold">Changed Field</Text>
                  )}
                </HStack>

                <Divider mb={4} />

                {/* Comparison Table */}
                <Box border="1px solid" borderColor={borderColor} borderRadius="md" overflow="hidden">
                  {renderComparisonTable()}
                </Box>
              </Box>
            ) : (
              <Flex justify="center" align="center" minH="200px">
                <Text color="gray.500">No data available</Text>
              </Flex>
            )}
          </ModalBody>
        </ModalContent>
      </Modal>
    </>
  );
}
