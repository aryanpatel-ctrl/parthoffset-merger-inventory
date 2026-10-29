const BaseService = require('../../../core/services').BaseService;
const AuditLog = require('../../../core/models').AuditLog;
const ApiError = require('../../../core/utils/ApiError');
const { HTTP_STATUS } = require('../../../core/config/constants');
const { parsePagination, buildPaginationResponse } = require('../../../core/utils/pagination');
const { buildSortQuery, escapeRegex, parseFilter, sanitizeFilter, schemaHasPath } = require('../../../core/utils/queryBuilder');
const mongoose = require('mongoose');

// Models for hydrating reference fields
const Role = require('../../../core/models').Role;
const Department = require('../../master/models').Department;
const Designation = require('../../master/models').Designation;
const Vendor = require('../../master/models').Vendor;
const Client = require('../../master/models').Client;
const User = require('../../../core/models').User;
const Product = require('../../master/models').Product;
const Supplier = require('../../master/models').Supplier;
const Machine = require('../../master/models').Machine;
const Category = require('../../master/models').Category;
const Paper = require('../../master/models').Paper;
const PaperType = require('../../master/models').PaperType;
const JobCardGenerate = require('../../process_approval/models/jobCardGenerate.model');
const JobSheetPreparation = require('../../production/models/jobSheetPreparation.model');
const ArtWork = require('../../production/models/artWork.model');
const OrderMode = require('../../master/models').OrderMode;
const SalesOrderBooking = require('../../order/models/salesOrderBooking.model');
const Coating = require('../../master/models').Coating;
const Lamination = require('../../master/models').Lamination;
const InkAndChemical = require('../../master/models').InkAndChemical;

// ─────────────────────────────────────────────────────────────
// IN-MEMORY CACHE LAYER (TTL-based, no external dependency)
// ─────────────────────────────────────────────────────────────
const REF_CACHE_TTL_MS = 10 * 60 * 1000; // 10 minutes for master data refs
const LIST_CACHE_TTL_MS = 30 * 1000;       // 30 seconds for list queries
const DETAIL_CACHE_TTL_MS = 2 * 60 * 1000; // 2 minutes for detail logs

// cache entry: { value, expiresAt }
const refCache = new Map();       // key: `${modelName}:${id}:${select}`
const listCache = new Map();      // key: JSON.stringify(query+user)
const detailCache = new Map();    // key: auditLogId

const cacheGet = (map, key) => {
  const entry = map.get(key);
  if (!entry) return undefined;
  if (Date.now() > entry.expiresAt) {
    map.delete(key);
    return undefined;
  }
  return entry.value;
};
const cacheSet = (map, key, value, ttlMs) => {
  map.set(key, { value, expiresAt: Date.now() + ttlMs });
};
const makeRefKey = (Model, id, select) =>
  `${Model.modelName}:${String(id)}:${select || '_'}`;

// Soft cap cache sizes to prevent memory creep
const CAP_REF = 20000;
const CAP_LIST = 200;
const CAP_DETAIL = 500;
const capMap = (map, cap) => {
  if (map.size > cap) {
    const overflow = map.size - cap;
    const keys = map.keys();
    for (let i = 0; i < overflow; i++) { map.delete(keys.next().value); }
  }
};

// Role privilege cache: roleId/roleName -> boolean
const rolePrivilegeCache = new Map();
const isRolePrivileged = async (role) => {
  if (!role) return false;
  // If already populated object with roleName
  if (typeof role === 'object' && role.roleName) {
    const name = String(role.roleName).toLowerCase().replace(/\s/g, '');
    return name.includes('admin') || name.includes('superadmin');
  }
  // If role is a string name (e.g. "Super Admin")
  if (typeof role === 'string' && !mongoose.Types.ObjectId.isValid(role)) {
    const name = role.toLowerCase().replace(/\s/g, '');
    return name.includes('admin') || name.includes('superadmin');
  }
  // If ObjectId or id string: check cache or lookup in DB
  const idStr = String(role?._id || role);
  if (rolePrivilegeCache.has(idStr)) {
    return rolePrivilegeCache.get(idStr);
  }
  const roleDoc = await Role.findById(idStr).select('roleName').lean();
  const name = String(roleDoc?.roleName || '').toLowerCase().replace(/\s/g, '');
  const isPriv = name.includes('admin') || name.includes('superadmin');
  rolePrivilegeCache.set(idStr, isPriv);
  return isPriv;
};

/**
 * AuditLog Service
 * Handles querying and management of audit logs
 */
class AuditLogService extends BaseService {
  constructor() {
    super(AuditLog, 'AuditLog', {
      searchFields: ['moduleName', 'userName', 'reason'],
      defaultPopulate: [{ path: 'userId', select: 'name userName email' }],
    });
  }

  /**
   * Get all audit logs with pagination and filtering
   * Optimized: excludes heavy previousData and newData from list query
   * + Short-TTL in-memory caching for repeat requests
   */
  async getAll(query = {}, user = null) {
    const { page, limit, skip } = parsePagination(query);

    // Role-based scoping: SuperAdmin & Admin can see all logs; normal users only their own
    let isPrivileged = false;
    if (user) {
      const rawRoles = user.roles || (user._doc && user._doc.roles) || [];
      if (Array.isArray(rawRoles) && rawRoles.length > 0) {
        for (const r of rawRoles) {
          if (await isRolePrivileged(r)) {
            isPrivileged = true;
            break;
          }
        }
      } else {
        const uId = user._id || user.id || (typeof user === 'string' ? user : null);
        if (uId && mongoose.Types.ObjectId.isValid(uId)) {
          const uDoc = await User.findById(uId).select('roles').lean();
          const uRoles = uDoc?.roles || [];
          for (const r of uRoles) {
            if (await isRolePrivileged(r)) {
              isPrivileged = true;
              break;
            }
          }
        }
      }
    }

    // Build a stable cache key from query + user privilege scope
    const userIdKey = user?._id ? String(user._id) : (user?.id ? String(user.id) : 'anon');
    const scopeKey = isPrivileged ? 'privileged' : userIdKey;
    const cacheKey = JSON.stringify({
      q: query,
      s: scopeKey,
      p: page,
      l: limit,
    });
    const cached = cacheGet(listCache, cacheKey);
    if (cached) return cached;

    const dbQuery = { status: 1 };

    if (!isPrivileged && user) {
      const uId = user._id || user.id || (typeof user === 'string' ? user : null);
      if (uId) dbQuery.userId = new mongoose.Types.ObjectId(uId);
    } else if (query.userId && mongoose.Types.ObjectId.isValid(query.userId)) {
      dbQuery.userId = new mongoose.Types.ObjectId(query.userId);
    }

    // Filter by moduleName
    if (query.moduleName && query.moduleName !== 'all' && query.moduleName !== 'All Modules') {
      dbQuery.moduleName = query.moduleName;
    }

    // Filter by action (e.g. CREATE, UPDATE, DELETE, CANCEL)
    if (query.action && query.action !== 'all' && query.action !== 'All Actions') {
      dbQuery.action = query.action.toUpperCase();
    }

    // Filter by documentId
    if (query.documentId && mongoose.Types.ObjectId.isValid(query.documentId)) {
      dbQuery.documentId = new mongoose.Types.ObjectId(query.documentId);
    }

    // Date range filter
    if (query.startDate || query.endDate) {
      dbQuery.createdAt = {};
      if (query.startDate) {
        dbQuery.createdAt.$gte = new Date(query.startDate);
      }
      if (query.endDate) {
        const end = new Date(query.endDate);
        end.setHours(23, 59, 59, 999);
        dbQuery.createdAt.$lte = end;
      }
    }

    // Search filter across moduleName, userName, reason
    if (query.search && query.search.trim()) {
      const needle = query.search.trim();
      const escaped = escapeRegex(needle);
      dbQuery.$or = [
        { moduleName: { $regex: escaped, $options: 'i' } },
        { userName: { $regex: escaped, $options: 'i' } },
        { reason: { $regex: escaped, $options: 'i' } },
      ];
    }

    // Handle generic filter parameter from ListingLayout if provided
    // Only known fields with plain values or comparison operators (no server-side expressions), and ANDed with the
    // conditions above: a filter can narrow the list but never widen it (a normal user still sees only his own logs)
    if (query.filter) {
      const safe = sanitizeFilter(parseFilter(query.filter), (key) => schemaHasPath(this.model.schema, key));
      if (Object.keys(safe).length > 0) dbQuery.$and = [...(dbQuery.$and || []), safe];
    }

    // Sort: default to createdAt: -1 (matches compound index)
    let sort = { createdAt: -1 };
    if (query.sort) {
      sort = buildSortQuery(query.sort);
      if (sort.updatedAt) {
        sort = { createdAt: sort.updatedAt };
      }
    } else if (query.sortBy) {
      if (query.sortBy === 'updatedAt' || !query.sortBy) {
        sort = { createdAt: query.sortOrder === 'asc' ? 1 : -1 };
      } else {
        sort = { [query.sortBy]: query.sortOrder === 'asc' ? 1 : -1 };
      }
    }

    // Crucial Optimization: Select ONLY fields needed by the listing table to keep payload minimal (~1-2KB)
    const [data, total] = await Promise.all([
      this.model
        .find(dbQuery)
        .select('_id action moduleName changedFields userId userName reason status createdAt')
        .populate('userId', 'name userName email')
        .sort(sort)
        .skip(skip)
        .limit(limit)
        .lean(),
      this.model.countDocuments(dbQuery),
    ]);

    const pagination = buildPaginationResponse(total, page, limit);
    pagination.pages = pagination.totalPages;

    const result = {
      data,
      pagination,
    };

    cacheSet(listCache, cacheKey, result, LIST_CACHE_TTL_MS);
    capMap(listCache, CAP_LIST);

    return result;
  }


  // DYNAMIC: Format and filter UPDATE logs for ALL modules using a blacklist approach.
  // Instead of maintaining a whitelist per module (which causes fields to be missed when
  // new fields are added to forms), we blacklist only internal/system/unwanted fields.
  // Every field that actually changed is shown automatically.
  async formatAndFilterLog(log) {
    if (!log) return log;
    if (log.action !== 'UPDATE' && log.action !== 'CANCEL') return log; // Process UPDATE and CANCEL logs

    // Hydrate previousData and newData first (replace ObjectIds with readable names)
    log.previousData = await this.hydrateData(log.previousData, log.documentId, log.moduleName);
    log.newData = await this.hydrateData(log.newData, log.documentId, log.moduleName);

    const previousData = log.previousData || {};
    const newData = log.newData || {};

    // Auto-detect Revert Artwork Approval Status for logs where reason is generic 'Updated'
    const prevStatus = String(previousData.artWorkStatus || previousData['Artwork Status'] || '').toLowerCase();
    const newStatus = String(newData.artWorkStatus || newData['Artwork Status'] || '').toLowerCase();
    if ((!log.reason || log.reason === 'Updated' || log.reason === 'No reason provided') &&
      (prevStatus === 'approved' || prevStatus === 'approval_approved') &&
      (newStatus.includes('pending') || newStatus.includes('approval'))) {
      log.reason = 'Revert Artwork Approval Status';
    }

    // ─── GLOBAL BLACKLIST: always hidden across all modules ───────────────────
    // These are internal system fields that should never appear in audit log UI
    const GLOBAL_BLACKLIST = new Set([
      '_id', 'id', '__v',
      'createdAt', 'updatedAt',
      'createdBy', 'updatedBy',
      'password', 'refreshToken', 'tokenVersion',
      'resetPasswordToken', 'resetPasswordExpires',
      'lastLogin', 'loginAttempts', 'lockUntil',
      'deletedAt', 'deletedBy',
      'status', 'Status', 'plateStatus',
      'emailRecipients', 'plateLogs', 'plateToken', 'plateMessageId', 'vendorResponses',
      'sendPrintingPlateToVendor', 'isPrintingPlateSent',
      'sendCoatingPlateToVendor', 'isCoatingPlateSent',
      'sendFoilsToVendor', 'isFoilsSent',
      'sendEmbossToVendor', 'isEmbossSent',
      'sendDieDrawingToVendor', 'isDieDrawingSent',
      // Internal email threading fields (not user-facing)
      'threadMessageId', 'internalThreadMessageId',
      'clientThreadIndex', 'internalThreadIndex',
    ]);

    // ─── MODULE-SPECIFIC BLACKLIST: hide heavy/internal subdoc fields ─────────
    const modName = (log.moduleName || '').toLowerCase().replace(/[\s_-]+/g, '');
    const MODULE_BLACKLISTS = {
      'artwork': new Set([
        'artWorkNo',             // Internal duplicate of artWorkNumber
        'versions',              // Large history array — shown separately in UI
        'artworkPages',          // Internal PDF pages array
        'salesOrderBookingId',   // FK ref shown elsewhere
        'correctionInformation', // Ignored per user request
        'sendForApproval',       // Hide raw object (we extract sub-fields cleanly below)
        'sendForApproval.artworkPages',
        'sendForApproval.googleDriveLinks',
        'reminderLogs',
        'reminders',
      ]),
      'salesorderbooking': new Set([
        'orderReceivedId', // FK reference
        'sobNo',           // Auto-generated
        'orderNo',         // Auto-generated
        'clientLabel', 'productLabel', 'orderModeLabel', 'categoryLabel', 'paperTypeLabel',
        'foilsFrontSide', 'foilsBackSide',
      ]),
      'orderreceived': new Set([
        'orderNo',   // Auto-generated
        'noOfBatches', // Derived value
        'referenceId', 'reference', 'Reference Artwork ID', 'referenceID',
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
        'sheetQuantity', // Legacy duplicate of paperSheetQty — always shows wrong value
        'totalSheet',    // Hidden to avoid duplicate rows
      ]),
      'jobsheetpreparation': new Set([
        'poDate', 'printingFrontSide', 'printingBackSide',
        'productInformation', 'artWorkDetails',
        'isDieDrawingSent', 'isPrintingPlateSent', 'isCoatingPlateSent',
        'isFoilsSent', 'isEmbossSent', 'paperTypes',
      ]),
      'foils': new Set([
        'selectedFoilIds', 'secondaryFoilIds', 'jobCardNos', 'jobCardFlag', 'vendorResponses', 'plateLogs', 'emailRecipients', 'plateToken', 'plateMessageId', 'modeFront', 'modeBack'
      ]),
      'emboss': new Set([
        'selectedEmbossIds', 'secondaryEmbossIds', 'jobCardNos', 'jobCardFlag', 'vendorResponses', 'plateLogs', 'emailRecipients', 'plateToken', 'plateMessageId', 'mode'
      ]),
      'diedrawing': new Set([
        'correctionInformation',   // Hide empty/internal subdoc
        'plateLogs',               // History array
        'vendorResponses',         // History array
        'emailRecipients',         // Subdoc
        'plateToken',              // Security token
        'plateMessageId',          // IMAP header
        'plateTimestamps',         // Internal timestamp object
        'artWorkNo',               // UI-only computed display field
        'vendorLabel',             // UI-only label field
        'approvalTime',            // Internal time tracking
        'correctionTime',          // Internal time tracking
      ]),
      'coatingplate': new Set([
        'artWorkNo',               // UI-only computed display field
        'vendorLabel',             // UI-only label field
        'colourCode',              // Duplicate of colorCode, UI-only
        // Fields inherited from Job Card / not directly user-editable in Coating Plate form
        'printingFrontSide',       // Printing sub-document — not a Coating Plate field
        'printingBackSide',        // Printing sub-document — not a Coating Plate field
        'printingFrontColorCode',  // Computed color string from PrintingPlate — irrelevant here
        'printingBackColorCode',   // Computed color string from PrintingPlate — irrelevant here
        'totalUPS',                // UPS from PrintingPlate/Foils — not a Coating Plate field
        'ups',                     // UPS — not a Coating Plate field
        'noOfFrontPlate',          // PrintingPlate-specific count
        'noOfBackPlate',           // PrintingPlate-specific count
        'plateLogs',               // History array — internal
        'vendorResponses',         // Internal array
        'emailRecipients',         // Internal subdoc
        'plateToken',              // Security token
        'plateMessageId',          // IMAP header
        'sendingTime',             // Internal timestamp
      ]),
      'printingplate': new Set([
        // Complex color sub-objects — displayed as checkboxes in form, raw object not useful
        'printingFrontSide',       // Nested color/ink sub-document
        'printingBackSide',        // Nested color/ink sub-document
        'extraFrontSide',          // Nested color/ink sub-document (extra plate)
        'extraBackSide',           // Nested color/ink sub-document (extra plate)
        'salesOrderBookingId',     // FK reference shown via Job Card
        'vendorLabel',             // UI-only label field
        'artWorkNo',               // UI-only computed display field
      ]),
    };

    const moduleBlacklist = MODULE_BLACKLISTS[modName] || new Set();

    // ─── FIELD LABEL MAPPING: camelCase DB field → Human-readable label ───────
    // This covers fields from all 4 modules. Unmapped fields get auto-formatted
    // by the frontend's formatFieldName() function.
    const FIELD_LABELS = {
      // Common
      'date': 'Date',
      'poDate': 'P.O. Date',
      'poNo': 'P.O. No',
      'orderMode': 'Order Mode',
      'client': 'Client Name',
      'product': 'Product',
      'products': 'Products',
      'category': 'Category',
      'paperType': 'Paper Type',
      'gsm': 'GSM',
      'totalQuantity': 'Total Quantity',
      'status': 'Status',
      'extraNotes': 'Extra Notes',
      'comment': 'Comment',
      'deliveryAt': 'Delivery At',
      'deliveryAtAddress': 'Address',
      'consigneeName': 'Consignee Name',
      'consigneeAddress': 'Consignee Address',
      'consigneeGst': 'Consignee GST',
      'isBatchRequired': 'Batch Required',
      'batchCreationMode': 'Batch Creation Mode',

      // Technical reference / ID fields (explicitly mapped so they don't end in ID and get filtered out)
      'productId': 'Product',
      'artWorkId': 'Artwork',
      'clientId': 'Client Name',
      'vendorId': 'Vendor Name',
      'designerId': 'Designer Name',
      'salesOrderBookingId': 'SOB ID',
      'SOB ID': 'SOB ID',

      // ArtWork module
      'artWork': 'Artwork',
      'artWorkNumber': 'Artwork Number',
      'artWorkStatus': 'Artwork Status',
      'clientArtWorkNumber': 'Client Artwork Number',
      'nvz': 'NVZ',
      'otherNvz': 'Other NVZ',
      'referenceId': 'Reference Id',
      'reference': 'Reference Id',
      'artworkImage': 'Artwork Image',
      'currentVersion': 'Current Version',
      'sendForApproval.status': 'Send For Approval',
      'sendForApproval.designerName': 'Designer Name',
      'sendForApproval.email': 'Client Email',
      'sendForApproval.googleDriveLink': 'Google Drive Link',
      'googleDriveLink': 'Google Drive Link',
      'sendForApproval.dateAndTime': 'Date & Time',
      'correctionInformation.correctionRequire': 'Correction Required',
      'correctionInformation.markAsFinalRevision': 'Mark as Final Revision',

      // SalesOrderBooking module
      'sizeInMm': 'Size in mm',
      'rate': 'Rate',
      'boxStyle': 'Box Style',
      'processSide': 'Process Selection',
      'salesOrderBookingStatus': 'SOB Status',
      'foilsFrontSide': 'Foils (Front)',
      'foilsBackSide': 'Foils (Back)',
      'foilsFrontSideDetails': 'Foils Front Details',
      'foilsBackSideDetails': 'Foils Back Details',
      'spotUvFrontSide': 'Spot UV (Front)',
      'spotUvBackSide': 'Spot UV (Back)',
      'frontPages': 'Front Pages',
      'backPages': 'Back Pages',
      'type': 'Type',

      // OrderReceived module
      'orderReceivedStatus': 'Order Received Status',

      // JobCard / JobSheet module
      'jobCardNo': 'Job Card No',
      'jobSheetNo': 'Job Sheet No',
      'sheetSize': 'Paper Size (Inch)',
      'sheetSizeCm': 'Paper Size (CM)',
      'jobPaperSize': 'Job Paper Size (inch)',
      'jobPaperSizeCm': 'Job Paper Size (cm)',
      'jobSheetQuantity': 'Job Sheet Quantity',
      'wastage': 'Extra Sheet',
      'jobSize': 'Sheet Size (inch)',
      'jobSizeCm': 'Sheet Size (cm)',
      'totalSheet': 'Paper Sheet Qty',
      'paperCut': 'Paper Cut',
      'trimWaste': 'Trim Waste',
      'sheetQuantity': 'Paper Sheet Qty',
      'paperSheetQty': 'Paper Sheet Qty',
      'totalJobSheetQty': 'Total Job Sheet Qty',
      'quality': 'Quality',
      'mill': 'Mill',
      'jobCardStatus': 'Job Card Status',
      'nvz': 'NVZ',

      // Shared process fields
      'printingFrontSide': 'Printing Front Side',
      'printingBackSide': 'Printing Back Side',
      'frontCoating': 'Front Coating',
      'backCoating': 'Back Coating',
      'frontLamination': 'Front Lamination',
      'backLamination': 'Back Lamination',
      'frontFoils': 'Front Foils',
      'backFoils': 'Back Foils',
      'frontUv': 'Front UV',
      'backUv': 'Back UV',
      'frontFoilsDetails': 'Front Foils Details',
      'backFoilsDetails': 'Back Foils Details',
      'frontColours': 'Front Colours',
      'backColours': 'Back Colours',
      'frontPlates': 'Front Plates',
      'backPlates': 'Back Plates',
      'dieCut': 'Die Cut',
      'emboss': 'Emboss',
      'dieCutEmboss': 'Die Cut + Emboss',
      'cutting': 'Cutting',
      'folding': 'Folding',
      'binding': 'Binding',
      'pesting': 'Pesting',
      'backToBackPesting': 'B2B Pesting',
      'windowPesting': 'Window Pasting',

      // Foils module specific fields
      'items': 'Items Breakdown',
      'mode': 'Mode',
      'modeFront': 'Mode (Front)',
      'modeBack': 'Mode (Back)',
      'foilsFront': 'Foil Front',
      'foilsBack': 'Foil Back',
      'upsFoilsFront': 'UPS',
      'upsFoilsBack': 'UPS',
      'ups': 'UPS',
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
      'referenceFront': 'Reference (Front)',
      'referenceBack': 'Reference (Back)',
      'vendorName': 'Vendor Name',
      'designerName': 'Designer Name',

      // Emboss module specific fields
      'embossType': 'Emboss Type',
      'upsEmboss': 'UPS',
      'embossDesc': 'Emboss Description',
      'embossStatus': 'Emboss Status',
      'embossImage': 'Emboss Image',

      // Die Drawing module specific fields
      'designer': 'Designer',
      'sendingDate': 'Date',
      'dieDrawingStatus': 'Die Drawing Status',
      'designerCorrectionComments': 'Designer Correction Comments',
      'manualEmail': 'Any Other (CC)',
      'totalUps': 'Total UPS',
      'ups': 'Total UPS',

      // Coating Plate module specific fields
      'plateType': 'Plate Type',
      'coatingPlateMachine': 'Coating Machine',
      'printingPlateMachine': 'Printing Machine',
      'noOfPlate': 'No. of Plates',
      'noOfFrontPlate': 'No. of Front Plates',
      'noOfBackPlate': 'No. of Back Plates',
      'extraPlate': 'Extra Plate',
      'noOfExtraPlates': 'No. of Extra Plates',
      'extraPlateEntries': 'Extra Plate Entries',
      'extraEntryDesignerName': 'Entry Designer Name',
      'entryDesignerName': 'Entry Designer Name',
      'extraPlateDate': 'Entry Date',
      'entryDate': 'Entry Date',
      'colorCode': 'Color Code',
      'extraPlateReason': 'Extra Plate Reason',
      'otherReason': 'Other Reason',
      'coatingPlateStatus': 'Coating Plate Status',

      // Printing Plate module specific fields
      'printingPlateStatus': 'Printing Plate Status',
    };

    // ─── Helper: auto-format unmapped field names ─────────────────────────────
    const autoFormatLabel = (field) => {
      if (['foils', 'emboss', 'diedrawing'].includes(modName) && (field === 'date' || field === 'sendingDate')) return 'Date';
      if (field === 'sendPlate' || field === 'sendForApproval') {
        if (modName === 'emboss') return 'Send Emboss to Vendor';
        if (modName === 'diedrawing') return 'Send Die Drawing to Vendor';
        if (modName === 'coatingplate') return 'Send Coating Plate to Vendor';
        if (modName === 'printingplate') return 'Send Printing Plate to Vendor';
        return 'Send Foil to Vendor';
      }
      if (modName === 'coatingplate' && (field === 'colorCode' || field === 'colourCode')) {
        const isExtra = newData.extraPlate === true || previousData.extraPlate === true ||
          String(newData.extraPlate).toLowerCase() === 'yes' || String(previousData.extraPlate).toLowerCase() === 'yes' ||
          Boolean(newData.extraPlateReason || previousData.extraPlateReason || newData.noOfExtraPlates || previousData.noOfExtraPlates) ||
          (newData.colorCode && String(newData.colorCode).toUpperCase() !== 'K');
        return isExtra ? 'Extra Plate Color Code' : 'Colour Code';
      }
      if (FIELD_LABELS[field]) return FIELD_LABELS[field];
      // Convert camelCase → Title Case with spaces
      let result = field
        .replace(/([A-Z])/g, ' $1')
        .replace(/[_-]+/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
      return result.charAt(0).toUpperCase() + result.slice(1);
    };

    // ─── Helper: check if a field is blacklisted ──────────────────────────────
    const isBlacklisted = (field) => {
      const lower = String(field || '').toLowerCase().trim();
      if (lower === 'status' || lower === 'platestatus' || lower === 'statuslabel') return true;
      if (GLOBAL_BLACKLIST.has(field)) return true;
      if (moduleBlacklist.has(field)) return true;
      return false;
    };

    // ─── Helper: compare two values for equality ──────────────────────────────
    const isEmptyVal = (v) => {
      if (v === null || v === undefined || v === '') return true;
      if (Array.isArray(v) && v.length === 0) return true;
      if (typeof v === 'object') {
        if (v instanceof Date) return false;
        if (mongoose.Types.ObjectId.isValid(v)) return false;
        if (Object.keys(v).length === 0) return true;
      }
      return false;
    };

    const normalizeForComparison = (val) => {
      if (val === null || val === undefined || val === '') return '';
      if (val instanceof Date) return val.toISOString();
      if (Array.isArray(val)) {
        return JSON.stringify(val.map(normalizeForComparison));
      }
      if (typeof val === 'object') {
        const cleanObj = {};
        Object.keys(val)
          .filter((k) => !['_id', 'id', '__v', 'createdAt', 'updatedAt', '_context'].includes(k))
          .sort()
          .forEach((k) => {
            const v = val[k];
            if (v !== null && v !== undefined && v !== '' && !(Array.isArray(v) && v.length === 0)) {
              cleanObj[k] = normalizeForComparison(v);
            }
          });
        return JSON.stringify(cleanObj);
      }
      return String(val);
    };

    const hasValueChanged = (val1, val2) => {
      if (val1 === val2) return false;
      if (isEmptyVal(val1) && isEmptyVal(val2)) return false;

      if (val1 instanceof Date || val2 instanceof Date ||
        (typeof val1 === 'string' && /^\d{4}-\d{2}-\d{2}/.test(val1)) ||
        (typeof val2 === 'string' && /^\d{4}-\d{2}-\d{2}/.test(val2))) {
        const toDateStr = (val) => {
          if (!val) return '';
          const d = new Date(val);
          if (isNaN(d.getTime())) return '';
          const year = d.getFullYear();
          const month = String(d.getMonth() + 1).padStart(2, '0');
          const day = String(d.getDate()).padStart(2, '0');
          return `${year}-${month}-${day}`;
        };
        const d1 = toDateStr(val1);
        const d2 = toDateStr(val2);
        if (d1 && d2) return d1 !== d2;
      }

      return normalizeForComparison(val1) !== normalizeForComparison(val2);
    };

    // ─── Collect all field keys from both previous and new data ───────────────
    const allKeys = new Set([
      ...Object.keys(previousData),
      ...Object.keys(newData),
    ]);

    // Also handle dot-notation sub-fields for specific modules
    // For ArtWork: include sendForApproval sub-fields
    const subFieldPaths = [];
    if (modName === 'artwork') {
      [
        'sendForApproval.status',
        'sendForApproval.designerName',
        'sendForApproval.email',
        'sendForApproval.googleDriveLink',
        'sendForApproval.dateAndTime',
      ].forEach(path => subFieldPaths.push(path));
    }
    if (['foils', 'emboss'].includes(modName)) {
      [
        'emailRecipients.manualEmail',
      ].forEach(path => subFieldPaths.push(path));
    }

    const filteredPrev = {};
    const filteredNew = {};
    const changedFields = [];

    // Helper: get value by dot-notation path
    const getByPath = (obj, path) => {
      if (!obj) return undefined;
      return path.split('.').reduce((curr, part) => {
        if (curr === null || curr === undefined) return undefined;
        return curr[part];
      }, obj);
    };

    const keepUnchanged = log.action === 'UPDATE' || log.action === 'CANCEL' || ['jobsheetpreparation', 'jobcardgenerate'].includes(modName);

    // Filter out internal secondary child record logs (_child status) for multi-item modules (Foils/Emboss)
    const isChildLog = (
      String(newData.foilsStatus || '').includes('_child') ||
      String(newData.embossStatus || '').includes('_child') ||
      String(previousData.foilsStatus || '').includes('_child') ||
      String(previousData.embossStatus || '').includes('_child')
    );
    if (isChildLog && log.action === 'UPDATE') {
      log.changedFields = [];
      return log;
    }

    const isActive = (val) => {
      if (val === true || val === 'true' || String(val).toLowerCase() === 'yes') return true;
      return false;
    };

    const isFoilsRepeat = modName === 'foils' && (
      newData.modeFront === 'repeat' ||
      newData.modeBack === 'repeat' ||
      previousData.modeFront === 'repeat' ||
      previousData.modeBack === 'repeat'
    );
    const isEmbossRepeat = modName === 'emboss' && (
      newData.mode === 'repeat' ||
      previousData.mode === 'repeat'
    );
    const isDieDrawingRepeat = modName === 'diedrawing' && (
      newData.mode === 'repeat' ||
      previousData.mode === 'repeat'
    );
    const isRepeatMode = isFoilsRepeat || isEmbossRepeat || isDieDrawingRepeat;

    // Process top-level fields
    for (const field of allKeys) {
      if (isBlacklisted(field)) continue;

      let prevVal = previousData[field];
      let newVal = newData[field];

      // Skip fields that are cleared (become empty) when the new state is in repeat mode,
      // EXCEPT the checkbox/active side fields themselves which track user activation/deactivation.
      const isNewFoilsRepeat = modName === 'foils' && (
        newData.modeFront === 'repeat' ||
        newData.modeBack === 'repeat'
      );
      if (isNewFoilsRepeat && isEmptyVal(newVal)) {
        const lowerField = field.toLowerCase();
        const nonSkippable = ['foilsfront', 'foilsback', 'modefront', 'modeback', 'foilsstatus'];
        if (!nonSkippable.includes(lowerField)) {
          continue;
        }
      }

      const isNewEmbossRepeat = modName === 'emboss' && (
        newData.mode === 'repeat'
      );
      if (isNewEmbossRepeat && isEmptyVal(newVal)) {
        const lowerField = field.toLowerCase();
        // 'mode' and 'embossstatus' are the only non-skippable fields
        const nonSkippable = ['mode', 'embossstatus', 'status'];
        if (!nonSkippable.includes(lowerField)) {
          continue;
        }
      }

      // Die Drawing: when switching to repeat, skip fields that are cleared on UI
      const isNewDieDrawingRepeat = modName === 'diedrawing' && newData.mode === 'repeat';
      if (isNewDieDrawingRepeat && isEmptyVal(newVal)) {
        const lowerField = field.toLowerCase();
        const nonSkippable = ['mode', 'diedrawingstatus', 'status'];
        if (!nonSkippable.includes(lowerField)) {
          continue;
        }
      }

      // For Foils & Emboss: on CREATE action, hide process approval edit fields (embossType, foilType, UPS, reference, images, items)
      if (log.action === 'CREATE' && ['foils', 'emboss'].includes(modName)) {
        const lowerField = field.toLowerCase();
        const createHiddenFields = [
          'foilsimage', 'embossimage', 'items', 'embosstype', 'foiltype',
          'ups', 'upsemboss', 'upsfoilsfront', 'upsfoilsback',
          'reference', 'referenceid', 'referencefront', 'referenceback'
        ];
        if (createHiddenFields.includes(lowerField)) {
          continue;
        }
      }

      // For Foils & Emboss: if items breakdown is present, skip single scalar UPS, reference, and embossType/foilType fields
      if (['foils', 'emboss'].includes(modName)) {
        const lowerField = field.toLowerCase();
        const scalarProcessFields = ['ups', 'upsfoilsfront', 'upsfoilsback', 'upsemboss', 'reference', 'referenceid', 'referencefront', 'referenceback', 'embosstype', 'foiltype'];
        const hasItems = (newData.items && Array.isArray(newData.items) && newData.items.length > 0) ||
          (previousData.items && Array.isArray(previousData.items) && previousData.items.length > 0) ||
          (newData.selectedFoilIds && Array.isArray(newData.selectedFoilIds) && newData.selectedFoilIds.length > 0) ||
          (newData.selectedEmbossIds && Array.isArray(newData.selectedEmbossIds) && newData.selectedEmbossIds.length > 0);
        if (hasItems && scalarProcessFields.includes(lowerField)) {
          continue;
        }
      }

      // Skip dependent fields if the corresponding side is inactive in both old and new state
      if (modName === 'foils') {
        const lowerField = field.toLowerCase();
        const frontDeps = ['foilscolorfront', 'upsfoilsfront', 'foilsfrontdesc', 'modefront', 'referencefront'];
        const backDeps = ['foilscolorback', 'upsfoilsback', 'foilsbackdesc', 'modeback', 'referenceback'];

        const isFrontActive = isActive(newData.foilsFront) || isActive(previousData.foilsFront) || !isEmptyVal(newData.upsFoilsFront) || !isEmptyVal(newData.foilsColorFront) || !isEmptyVal(newData.ups) || !isEmptyVal(previousData.upsFoilsFront) || !isEmptyVal(previousData.foilsColorFront);
        const isBackActive = isActive(newData.foilsBack) || isActive(previousData.foilsBack) || !isEmptyVal(newData.upsFoilsBack) || !isEmptyVal(newData.foilsColorBack) || !isEmptyVal(previousData.upsFoilsBack) || !isEmptyVal(previousData.foilsColorBack);

        if (frontDeps.includes(lowerField) && !isFrontActive) {
          continue;
        }
        if (backDeps.includes(lowerField) && !isBackActive) {
          continue;
        }
      }

      // Skip reference fields if the new state of the side/process is in 'new' mode (since Reference ID is only used/visible in 'repeat' mode)
      if (modName === 'foils') {
        const lowerField = field.toLowerCase();
        if (lowerField === 'referencefront' && (newData.modeFront || 'new') !== 'repeat') {
          continue;
        }
        if (lowerField === 'referenceback' && (newData.modeBack || 'new') !== 'repeat') {
          continue;
        }
      } else if (modName === 'emboss') {
        const lowerField = field.toLowerCase();
        if (lowerField === 'reference' && (newData.mode || 'new') !== 'repeat') {
          continue;
        }
      } else if (modName === 'diedrawing') {
        const lowerField = field.toLowerCase();
        // Reference ID is only shown in repeat mode — hide from audit when not in repeat
        if (lowerField === 'reference' && (newData.mode || 'new') !== 'repeat') {
          continue;
        }
      }

      // Treat previous values of mode-specific fields as empty if the corresponding side/process was previously inactive OR its mode changed.
      // Treat other dependent fields as empty only if the side/process was previously inactive.
      if (modName === 'foils') {
        const lowerField = field.toLowerCase();

        const frontModeDeps = ['referencefront', 'upsfoilsfront'];
        const frontOtherDeps = ['foilscolorfront', 'foilsfrontdesc'];
        const isFrontModeChanged = (previousData.modeFront || 'new') !== (newData.modeFront || 'new');
        const isFrontPreviouslyInactive = !isActive(previousData.foilsFront) && isEmptyVal(previousData.foilsColorFront) && isEmptyVal(previousData.upsFoilsFront);
        if (frontModeDeps.includes(lowerField) && (isFrontModeChanged || isFrontPreviouslyInactive)) {
          prevVal = undefined;
        }
        if (frontOtherDeps.includes(lowerField) && isFrontPreviouslyInactive) {
          prevVal = undefined;
        }

        const backModeDeps = ['referenceback', 'upsfoilsback'];
        const backOtherDeps = ['foilsbackdesc', 'foilscolorback'];
        const isBackModeChanged = (previousData.modeBack || 'new') !== (newData.modeBack || 'new');
        const isBackPreviouslyInactive = !isActive(previousData.foilsBack) && isEmptyVal(previousData.foilsColorBack) && isEmptyVal(previousData.upsFoilsBack);

        if (backModeDeps.includes(lowerField) && (isBackModeChanged || isBackPreviouslyInactive)) {
          prevVal = undefined;
        }
        if (backOtherDeps.includes(lowerField) && isBackPreviouslyInactive) {
          prevVal = undefined;
        }
      } else if (modName === 'emboss') {
        const lowerField = field.toLowerCase();

        const isEmbossModeChanged = (previousData.mode || 'new') !== (newData.mode || 'new');

        // Fields that are cleared on the UI whenever mode changes (new ↔ repeat)
        const embossModeDeps = [
          'reference',    // Reference ID — only visible in repeat mode
          'upsemboss',    // UPS Emboss — cleared when switching modes
          'embossdesc',   // Description — cleared when switching modes
          'vendorname',   // Vendor — cleared when switching to repeat
          'designername', // Designer — cleared when switching to repeat
          'date',         // Date — cleared when switching to repeat
          'sendforblock', // Send for Block — cleared when switching to repeat
          'embosstype',   // Emboss Type — always [] in repeat mode
        ];

        if (embossModeDeps.includes(lowerField) && isEmbossModeChanged) {
          prevVal = undefined;
        }
      } else if (modName === 'diedrawing') {
        const lowerField = field.toLowerCase();

        const isDieDrawingModeChanged = (previousData.mode || 'new') !== (newData.mode || 'new');

        // All fields cleared on the UI when mode changes (new ↔ repeat)
        const dieDrawingModeDeps = [
          'reference',       // Reference ID — only visible in repeat mode
          'sendingdate',     // Sending Date — cleared when switching to repeat
          'designer',        // Designer — cleared when switching to repeat
          'vendorname',      // Vendor — cleared when switching to repeat
          'sendforapproval', // Send For Approval — cleared when switching to repeat
        ];

        if (dieDrawingModeDeps.includes(lowerField) && isDieDrawingModeChanged) {
          prevVal = undefined;
        }
      }

      // Normalize and skip mode fields if they didn't actually change from default 'new'
      const isModeField = ['mode', 'modefront', 'modeback'].includes(field.toLowerCase());
      if (isModeField) {
        const normMode = (val) => {
          if (val === null || val === undefined || val === '') return 'new';
          const s = String(val).toLowerCase();
          return s === 'auto' ? 'new' : s;
        };
        prevVal = normMode(prevVal);
        newVal = normMode(newVal);
        if (prevVal === newVal) {
          continue;
        }
      }

      // Normalize and skip boolean/checkbox fields if they didn't actually change
      const isBoolField = ['foilsfront', 'foilsback', 'sendforblockmaking', 'sendforblock'].includes(field.toLowerCase());
      if (isBoolField) {
        const toBool = (val) => {
          if (val === true || val === 'true' || String(val).toLowerCase() === 'yes') return true;
          return false;
        };
        if (toBool(prevVal) === toBool(newVal)) {
          continue;
        }
      }

      const isStatusField = ['foilsstatus', 'embossstatus', 'diedrawingstatus', 'coatingplatestatus', 'printingplatestatus'].includes(field.toLowerCase());
      if (isStatusField) {
        const capitalizeStatus = (val) => {
          if (!val) return '';
          const s = String(val).trim();
          return s.charAt(0).toUpperCase() + s.slice(1);
        };
        prevVal = capitalizeStatus(prevVal);
        newVal = capitalizeStatus(newVal);
      }

      const changed = hasValueChanged(prevVal, newVal);
      if (!changed && !keepUnchanged) continue;
      if (isEmptyVal(prevVal) && isEmptyVal(newVal)) continue;

      const label = autoFormatLabel(field);

      if (!isEmptyVal(prevVal)) filteredPrev[label] = prevVal;
      if (!isEmptyVal(newVal)) filteredNew[label] = newVal;

      if (changed) {
        changedFields.push(label);
      }
    }

    // Process sub-field paths (dot-notation)
    for (const path of subFieldPaths) {
      if (isBlacklisted(path)) continue;

      const prevVal = getByPath(previousData, path);
      const newVal = getByPath(newData, path);

      if (!hasValueChanged(prevVal, newVal)) continue;
      if (isEmptyVal(prevVal) && isEmptyVal(newVal)) continue;

      const label = autoFormatLabel(path);

      if (!isEmptyVal(prevVal)) filteredPrev[label] = prevVal;
      if (!isEmptyVal(newVal)) filteredNew[label] = newVal;
      changedFields.push(label);
    }

    log.previousData = filteredPrev;
    log.newData = filteredNew;
    log.changedFields = [...new Set(changedFields)];

    return log;
  }


  /**
   * Get single audit log by ID with hydrated reference fields
   * @param {String} id - Audit log ID
   * @returns {Promise<Object>}
   */
  async getById(id) {
    if (!id || !mongoose.Types.ObjectId.isValid(id)) {
      throw new ApiError('Audit log not found', HTTP_STATUS.NOT_FOUND);
    }
    const cached = cacheGet(detailCache, id);
    if (cached) return cached;

    let auditLog = await AuditLog.findById(id)
      .populate('userId', 'name userName email')
      .lean();

    if (!auditLog) {
      throw new ApiError('Audit log not found', HTTP_STATUS.NOT_FOUND);
    }

    // DYNAMIC: For UPDATE/CANCEL logs on any module, apply dynamic blacklist-based formatting.
    // For CREATE/DELETE, hydrate ObjectIds to readable names AND relabel *Id keys to human labels.
    if (auditLog.action === 'UPDATE' || auditLog.action === 'CANCEL') {
      auditLog = await this.formatAndFilterLog(auditLog);
    } else {
      if (auditLog.action === 'CREATE') {
        const cleanMod = String(auditLog.moduleName || '').toLowerCase().replace(/[\s_-]+/g, '');
        if (cleanMod === 'foils') {
          if (auditLog.newData) {
            if (auditLog.newData.modeFront === undefined || auditLog.newData.modeFront === 'auto') auditLog.newData.modeFront = 'new';
            if (auditLog.newData.modeBack === undefined || auditLog.newData.modeBack === 'auto') auditLog.newData.modeBack = 'new';
            if (auditLog.newData.sendForApproval === undefined || auditLog.newData.sendForApproval === null) {
              auditLog.newData.sendForApproval = false;
            }
            if (auditLog.newData.foilsStatus === undefined || auditLog.newData.foilsStatus === null) {
              auditLog.newData.foilsStatus = 'pending';
            }
          }
        } else if (cleanMod === 'emboss') {
          if (auditLog.newData) {
            if (auditLog.newData.mode === undefined || auditLog.newData.mode === 'auto') auditLog.newData.mode = 'new';
            if (auditLog.newData.sendForBlock === undefined || auditLog.newData.sendForBlock === null) {
              auditLog.newData.sendForBlock = false;
            }
            if (auditLog.newData.embossStatus === undefined || auditLog.newData.embossStatus === null) {
              auditLog.newData.embossStatus = 'pending';
            }
          }
        } else if (cleanMod === 'diedrawing') {
          if (auditLog.newData) {
            if (auditLog.newData.mode === undefined || auditLog.newData.mode === 'auto') {
              auditLog.newData.mode = 'new';
            }
            if (auditLog.newData.sendForApproval === undefined || auditLog.newData.sendForApproval === null) {
              auditLog.newData.sendForApproval = false;
            }
            if (auditLog.newData.dieDrawingStatus === undefined || auditLog.newData.dieDrawingStatus === null) {
              auditLog.newData.dieDrawingStatus = 'pending';
            }
          }
        }
      }
      auditLog.previousData = this.relabelDataKeys(await this.hydrateData(auditLog.previousData, auditLog.documentId, auditLog.moduleName));
      auditLog.newData = this.relabelDataKeys(await this.hydrateData(auditLog.newData, auditLog.documentId, auditLog.moduleName));
    }

    cacheSet(detailCache, id, auditLog, DETAIL_CACHE_TTL_MS);
    capMap(detailCache, CAP_DETAIL);
    return auditLog;
  }

  /**
   * Rename DB-level *Id field keys to human-readable labels so the frontend
   * does not filter them out with its endsWith('id') rule.
   * Applied to CREATE and DELETE audit logs after hydrateData().
   */
  relabelDataKeys(data) {
    if (!data) return data;

    const KEY_LABELS = {
      'productId': 'Product',
      'artWorkId': 'Artwork',
      'clientId': 'Client',
      'categoryId': 'Category',
      'paperId': 'Paper',
      'supplierId': 'Supplier',
      'vendorId': 'Vendor Name',
      'salesOrderBookingId': 'SOB No',
      'designerId': 'Designer',
      'materialRequisitionId': 'Material Requisition',
      'referenceId': 'Reference Id',
      'reference': 'Reference Id',
    };

    const relabeled = {};
    for (const [key, value] of Object.entries(data)) {
      const label = KEY_LABELS[key] || key;
      relabeled[label] = value;
    }
    return relabeled;
  }

  /**
   * Hydrate reference fields in data object
   * Replaces ObjectIds with readable names for common fields
   * @param {Object} data - Data object to hydrate
   * @returns {Promise<Object>}
   */
  async hydrateData(data, docId = null, moduleName = null) {
    if (!data) return data;

    const labelToDbField = {
      'Order Mode': 'orderMode',
      'Client Name': 'client',
      'Category': 'category',
      'Paper Type': 'paperType',
      'Product': 'product',
      'Designer Name': 'designerName',
      'Artwork': 'artWorkId',
      'Vendor Name': 'vendorName'
    };

    const tempData = { ...data };
    const mappedLabels = [];
    for (const [label, dbField] of Object.entries(labelToDbField)) {
      if (tempData[label] !== undefined) {
        tempData[dbField] = tempData[label];
        mappedLabels.push({ label, dbField });
      }
    }

    data = tempData;
    const hydratedData = { ...data };

    const resolveRef = async (val, Model, selectFields = 'name') => {
      if (!val) return val;
      // If it's already a populated object/subdocument
      if (typeof val === 'object' && !mongoose.Types.ObjectId.isValid(val)) {
        const fields = selectFields.split(' ');
        for (const field of fields) {
          if (val[field]) return String(val[field]);
        }
        return val.clientName || val.productName || val.name || val.userName || val.title || val.code || val.label || val.displayName || String(val._id || val);
      }
      // If it's an ObjectId reference
      if (mongoose.Types.ObjectId.isValid(val)) {
        const cacheKey = makeRefKey(Model, val, selectFields);
        const cached = cacheGet(refCache, cacheKey);
        if (cached !== undefined) return cached;
        const doc = await Model.findById(val).select(selectFields).lean();
        let resolved = val;
        if (doc) {
          const fields = selectFields.split(' ');
          for (const field of fields) {
            if (doc[field]) { resolved = String(doc[field]); break; }
          }
          if (resolved === val) {
            resolved = doc.clientName || doc.productName || doc.name || doc.userName || doc.title || doc.code || doc.label || doc.displayName || val;
          }
        }
        cacheSet(refCache, cacheKey, resolved, REF_CACHE_TTL_MS);
        capMap(refCache, CAP_REF);
        return resolved;
      }
      return val;
    };

    const resolveArray = async (arr, Model, selectFields = 'name') => {
      if (!arr || !Array.isArray(arr) || arr.length === 0) return arr;

      const isPopulated = typeof arr[0] === 'object' && !mongoose.Types.ObjectId.isValid(arr[0]);
      if (isPopulated) {
        return arr.map(item => {
          if (!item) return '';
          const fields = selectFields.split(' ');
          for (const field of fields) {
            if (item[field]) return String(item[field]);
          }
          return item.roleName || item.productName || item.name || item.userName || item.title || item.code || item.label || item.displayName || String(item._id || item);
        });
      }

      // If they are ObjectIds
      const ids = arr.map(id => typeof id === 'string' ? id : id?.toString?.() || id)
        .filter(id => id && mongoose.Types.ObjectId.isValid(id));
      if (ids.length > 0) {
        // Step 1: resolve what we can from cache
        const outMap = {};
        const missing = [];
        for (const id of ids) {
          const cacheKey = makeRefKey(Model, id, selectFields);
          const c = cacheGet(refCache, cacheKey);
          if (c !== undefined) outMap[id] = c;
          else missing.push(id);
        }
        // Step 2: batch fetch the missing ones
        if (missing.length > 0) {
          const docs = await Model.find({ _id: { $in: missing } }).select(selectFields).lean();
          for (const doc of docs) {
            const fields = selectFields.split(' ');
            let resolved = '';
            for (const field of fields) {
              if (doc[field]) { resolved = String(doc[field]); break; }
            }
            if (!resolved) {
              resolved = doc.roleName || doc.productName || doc.name || doc.userName || doc.title || doc.code || doc.label || doc.displayName || String(doc._id);
            }
            const idStr = doc._id.toString();
            outMap[idStr] = resolved;
            cacheSet(refCache, makeRefKey(Model, idStr, selectFields), resolved, REF_CACHE_TTL_MS);
          }
          capMap(refCache, CAP_REF);
        }
        return arr.map(id => {
          const idStr = typeof id === 'string' ? id : id?.toString?.() || id;
          return outMap[idStr] !== undefined ? outMap[idStr] : (idStr || id);
        });
      }
      return arr;
    };

    try {
      // Hydrate roles (array of ObjectIds) - Role model uses 'roleName' field
      if (data.roles) {
        hydratedData.roles = await resolveArray(data.roles, Role, 'roleName');
      }

      // Hydrate department (single ObjectId)
      if (data.department) {
        hydratedData.department = await resolveRef(data.department, Department, 'name');
      }

      // Hydrate designation (single ObjectId)
      if (data.designation) {
        hydratedData.designation = await resolveRef(data.designation, Designation, 'name');
      }

      // Hydrate vendor (single ObjectId)
      if (data.vendor) {
        hydratedData.vendor = await resolveRef(data.vendor, Vendor, 'vendorName');
      }

      // Hydrate vendorName field (used in OffsetDie, EmbossBlock, FoilsBlock)
      if (data.vendorName) {
        hydratedData.vendorName = await resolveRef(data.vendorName, Vendor, 'vendorName');
      }

      // Hydrate client (single ObjectId)
      if (data.client) {
        hydratedData.client = await resolveRef(data.client, Client, 'clientName name');
      }

      // Hydrate clientName field (used in OffsetDie, EmbossBlock, FoilsBlock)
      if (data.clientName) {
        hydratedData.clientName = await resolveRef(data.clientName, Client, 'clientName name');
      }

      // Hydrate createdBy/updatedBy (single ObjectId)
      if (data.createdBy) {
        hydratedData.createdBy = await resolveRef(data.createdBy, User, 'name userName');
      }
      if (data.updatedBy) {
        hydratedData.updatedBy = await resolveRef(data.updatedBy, User, 'name userName');
      }

      // Hydrate product (single ObjectId)
      if (data.product) {
        hydratedData.product = await resolveRef(data.product, Product, 'productName name');
      }

      // Hydrate companyId if it exists
      if (data.companyId && mongoose.Types.ObjectId.isValid(data.companyId)) {
        hydratedData.companyId = `Company: ${data.companyId.toString().slice(-6)}`;
      }

      // Hydrate supplier (single ObjectId)
      if (data.supplier) {
        hydratedData.supplier = await resolveRef(data.supplier, Supplier, 'supplierName name');
      }

      // Hydrate machine (single ObjectId)
      if (data.machine) {
        hydratedData.machine = await resolveRef(data.machine, Machine, 'machineName name');
      }

      // Hydrate category (single ObjectId)
      if (data.category) {
        hydratedData.category = await resolveRef(data.category, Category, 'categoryName name');
      }

      // Hydrate paper (single ObjectId)
      if (data.paper) {
        hydratedData.paper = await resolveRef(data.paper, Paper, 'paperName name');
      }

      // Hydrate paperType (single ObjectId)
      if (data.paperType) {
        hydratedData.paperType = await resolveRef(data.paperType, PaperType, 'name');
      }

      // Hydrate orderMode (single ObjectId)
      if (data.orderMode) {
        hydratedData.orderMode = await resolveRef(data.orderMode, OrderMode, 'name');
      }

      // Hydrate salesOrderBookingId (single ObjectId)
      if (data.salesOrderBookingId) {
        hydratedData.salesOrderBookingId = await resolveRef(data.salesOrderBookingId, SalesOrderBooking, 'sobNo');
      }

      const cleanModName = String(moduleName || '').toLowerCase().replace(/[\s_-]+/g, '');
      if (cleanModName === 'orderreceived') {
        delete hydratedData.referenceId;
        delete hydratedData.reference;
        delete hydratedData.referenceID;
        delete hydratedData['Reference Artwork ID'];
        delete hydratedData['Reference Artwork I D'];
      } else if (!hydratedData.referenceId && !hydratedData.reference && !hydratedData['Reference Artwork ID']) {
        try {
          let refVal = data.referenceId || data.reference || data.referenceID || data['Reference Artwork ID'];

          if (!refVal && data.salesOrderBookingId) {
            if (typeof data.salesOrderBookingId === 'object' && data.salesOrderBookingId?.referenceId) {
              refVal = data.salesOrderBookingId.referenceId;
            } else if (mongoose.Types.ObjectId.isValid(data.salesOrderBookingId)) {
              const sobDoc = await SalesOrderBooking.findById(data.salesOrderBookingId).select('referenceId').lean();
              if (sobDoc) refVal = sobDoc.referenceId;
            } else if (typeof data.salesOrderBookingId === 'string') {
              const sobDoc = await SalesOrderBooking.findOne({ sobNo: data.salesOrderBookingId }).select('referenceId').lean();
              if (sobDoc) refVal = sobDoc.referenceId;
            }
          }

          if (!refVal) {
            const searchNo = data.artWorkNumber || data['Artwork Number'] || data.artWorkNo || data.sobNo || data.poNo || data['P.O. NO'];
            if (searchNo) {
              const awDoc = await ArtWork.findOne({
                $or: [{ artWorkNumber: searchNo }, { artWorkNo: searchNo }]
              }).populate('salesOrderBookingId', 'referenceId').lean();
              if (awDoc) {
                refVal = awDoc.reference || awDoc.salesOrderBookingId?.referenceId;
              }
              if (!refVal) {
                const sobMatch = await SalesOrderBooking.findOne({
                  $or: [{ sobNo: searchNo }, { poNo: searchNo }]
                }).select('referenceId').lean();
                if (sobMatch && sobMatch.referenceId) {
                  refVal = sobMatch.referenceId;
                }
              }
            }
          }

          const targetId = docId || data._id || data.id;
          if (!refVal && targetId && mongoose.Types.ObjectId.isValid(targetId)) {
            const awDoc = await ArtWork.findById(targetId).select('reference salesOrderBookingId').populate('salesOrderBookingId', 'referenceId').lean();
            if (awDoc) {
              refVal = awDoc.reference || awDoc.salesOrderBookingId?.referenceId;
            }
            if (!refVal) {
              const sobDoc = await SalesOrderBooking.findById(targetId).select('referenceId').lean();
              if (sobDoc && sobDoc.referenceId) {
                refVal = sobDoc.referenceId;
              }
            }
          }

          if (refVal) {
            hydratedData.referenceId = refVal;
            delete hydratedData['Reference Artwork ID'];
            delete hydratedData['Reference Artwork I D'];
            delete hydratedData.reference;
          }
        } catch (err) {
          console.error('Error hydrating referenceId in audit log:', err);
        }
      }

      // Populate googleDriveLink for ArtWork module audit logs
      if (!hydratedData.googleDriveLink && !hydratedData['Google Drive Link']) {
        try {
          let driveVal = data.googleDriveLink || data['Google Drive Link'] || (data.sendForApproval && typeof data.sendForApproval === 'object' ? data.sendForApproval.googleDriveLink : undefined);

          const targetId = docId || data._id || data.id;
          if (!driveVal && targetId && mongoose.Types.ObjectId.isValid(targetId)) {
            const awDoc = await ArtWork.findById(targetId).select('sendForApproval versions').lean();
            if (awDoc) {
              driveVal = awDoc.sendForApproval?.googleDriveLink ||
                (Array.isArray(awDoc.sendForApproval?.googleDriveLinks) ? awDoc.sendForApproval.googleDriveLinks[0] : null) ||
                (Array.isArray(awDoc.versions) && awDoc.versions.length > 0 ? awDoc.versions[awDoc.versions.length - 1]?.googleDriveLink : null);
            }
          }

          if (driveVal) {
            hydratedData.googleDriveLink = driveVal;
            hydratedData['Google Drive Link'] = driveVal;
          }
        } catch (err) {
          console.error('Error hydrating googleDriveLink in audit log:', err);
        }
      }

      // Populate email for ArtWork module audit logs
      if (!hydratedData.email && !hydratedData.clientEmail && !hydratedData['Client Email']) {
        try {
          let emailVal = data.email || data.clientEmail || data['Client Email'] || (data.sendForApproval && typeof data.sendForApproval === 'object' ? data.sendForApproval.email : undefined);

          const targetId = docId || data._id || data.id;
          if (!emailVal && targetId && mongoose.Types.ObjectId.isValid(targetId)) {
            const awDoc = await ArtWork.findById(targetId).select('sendForApproval email clientEmail').lean();
            if (awDoc) {
              emailVal = awDoc.sendForApproval?.email || awDoc.clientEmail || awDoc.email;
            }
          }

          if (emailVal) {
            hydratedData.email = emailVal;
            hydratedData.clientEmail = emailVal;
            hydratedData['Client Email'] = emailVal;
          }
        } catch (err) {
          console.error('Error hydrating email in audit log:', err);
        }
      }

      // ----------------------------------------------------
      // Hydrate newly requested *Id fields
      // ----------------------------------------------------
      if (data.clientId) {
        hydratedData.clientId = await resolveRef(data.clientId, Client, 'clientName name');
      }

      if (data.productId) {
        hydratedData.productId = await resolveRef(data.productId, Product, 'productName name');
      }

      if (data.vendorId) {
        hydratedData.vendorId = await resolveRef(data.vendorId, Vendor, 'vendorName');
      }

      if (data.designerId) {
        hydratedData.designerId = await resolveRef(data.designerId, User, 'name userName');
      }

      if (data.artWorkId) {
        hydratedData.artWorkId = await resolveRef(data.artWorkId, ArtWork, 'artWorkNumber artWorkNo');

        // Also fetch the associated SOB ID (sobNo) for process approval modules like Foils/Emboss
        try {
          const artWorkDoc = await ArtWork.findById(data.artWorkId).populate('salesOrderBookingId', 'sobNo').lean();
          if (artWorkDoc && artWorkDoc.salesOrderBookingId) {
            hydratedData['SOB ID'] = artWorkDoc.salesOrderBookingId.sobNo || '-';
          }
        } catch (err) {
          console.error('Error fetching sobNo for audit log hydration:', err);
        }
      }

      if (data.products) {
        hydratedData.products = await resolveArray(data.products, Product, 'productName name');
      }

      if (data.paperId) {
        hydratedData.paperId = await resolveRef(data.paperId, Paper, 'paperName name');
      }

      if (data.supplierId) {
        hydratedData.supplierId = await resolveRef(data.supplierId, Supplier, 'supplierName name');
      }

      if (data.categoryId) {
        hydratedData.categoryId = await resolveRef(data.categoryId, Category, 'categoryName name');
      }

      // Hydrate artWork (array of ObjectIds)
      if (data.artWork) {
        hydratedData.artWork = await resolveArray(data.artWork, ArtWork, 'artWorkNumber artWorkNo');
      }

      // Hydrate frontCoating (array of ObjectIds)
      if (data.frontCoating) {
        hydratedData.frontCoating = await resolveArray(data.frontCoating, Coating, 'name coatingName');
      }

      // Hydrate backCoating (array of ObjectIds)
      if (data.backCoating) {
        hydratedData.backCoating = await resolveArray(data.backCoating, Coating, 'name coatingName');
      }

      // Hydrate frontLamination (array of ObjectIds/strings)
      if (data.frontLamination) {
        hydratedData.frontLamination = await resolveArray(data.frontLamination, Lamination, 'name laminationName');
      }

      // Hydrate backLamination (array of ObjectIds/strings)
      if (data.backLamination) {
        hydratedData.backLamination = await resolveArray(data.backLamination, Lamination, 'name laminationName');
      }

      // Hydrate single coating field
      if (data.coating) {
        hydratedData.coating = await resolveRef(data.coating, Coating, 'name coatingName');
      }

      // Hydrate single lamination field
      if (data.lamination) {
        hydratedData.lamination = await resolveRef(data.lamination, Lamination, 'name laminationName');
      }

      // Hydrate pantoneInkCodes in printingFrontSide
      if (data.printingFrontSide && data.printingFrontSide.pantoneInkCodes && Array.isArray(data.printingFrontSide.pantoneInkCodes) && data.printingFrontSide.pantoneInkCodes.length > 0) {
        const inksResolved = await resolveArray(data.printingFrontSide.pantoneInkCodes, InkAndChemical, 'materialName name itemName');
        hydratedData.printingFrontSide = {
          ...data.printingFrontSide,
          pantoneInkCodes: inksResolved
        };
      }

      // Hydrate pantoneInkCodes in printingBackSide
      if (data.printingBackSide && data.printingBackSide.pantoneInkCodes && Array.isArray(data.printingBackSide.pantoneInkCodes) && data.printingBackSide.pantoneInkCodes.length > 0) {
        const inksResolved = await resolveArray(data.printingBackSide.pantoneInkCodes, InkAndChemical, 'materialName name itemName');
        hydratedData.printingBackSide = {
          ...data.printingBackSide,
          pantoneInkCodes: inksResolved
        };
      }

      // Hydrate factoryUnits (array of subdocuments)
      if (data.factoryUnits && Array.isArray(data.factoryUnits)) {
        hydratedData.factoryUnits = data.factoryUnits.map(unit => {
          if (unit && typeof unit === 'object') {
            if (unit.unitName && unit.address) return `${unit.unitName} - ${unit.address}`;
            if (unit.unitName) return unit.unitName;
            if (unit.address) return unit.address;
          }
          return unit;
        });
      }

      if (data.designerId) {
        hydratedData.designerId = await resolveRef(data.designerId, User, 'name userName');
      }

      if (data.designer) {
        hydratedData.designer = await resolveRef(data.designer, User, 'name userName');
      }

      // Hydrate jobCardNo (single ObjectId referencing JobSheetPreparation)
      if (data.jobCardNo) {
        // Populate SOB ID from JobSheetPreparation first before resolving jobCardNo to a string
        try {
          const jobSheetId = mongoose.Types.ObjectId.isValid(data.jobCardNo)
            ? data.jobCardNo
            : (typeof data.jobCardNo === 'object' ? data.jobCardNo._id : null);

          if (jobSheetId) {
            const jobSheet = await JobSheetPreparation.findById(jobSheetId)
              .populate({
                path: 'artWork',
                populate: { path: 'salesOrderBookingId', select: 'sobNo' }
              })
              .lean();
            if (jobSheet) {
              const sobNos = [];
              let totalUps = 0;
              if (Array.isArray(jobSheet.artWorkDetails)) {
                jobSheet.artWorkDetails.forEach(detail => {
                  if (detail && detail.sobNo) sobNos.push(detail.sobNo);
                  if (Array.isArray(detail?.artWorkBatches) && detail.artWorkBatches.length > 0) {
                    detail.artWorkBatches.forEach((batch) => {
                      totalUps += Number(batch.ups || 0);
                    });
                  } else if (detail?.ups) {
                    totalUps += Number(detail.ups || 0);
                  }
                });
              }
              if (Array.isArray(jobSheet.artWork)) {
                jobSheet.artWork.forEach(art => {
                  const sobNo = art?.salesOrderBookingId?.sobNo || art?.sobNo;
                  if (sobNo) sobNos.push(sobNo);
                });
              }
              const uniqueSobs = [...new Set(sobNos.map(s => String(s).trim()).filter(Boolean))];
              const frontColorsSet = new Set();
              const backColorsSet = new Set();
              if (Array.isArray(jobSheet.artWorkDetails)) {
                jobSheet.artWorkDetails.forEach(detail => {
                  if (detail?.printingFrontSide?.colors) {
                    const c = detail.printingFrontSide.colors;
                    if (c.c) frontColorsSet.add('C');
                    if (c.m) frontColorsSet.add('M');
                    if (c.y) frontColorsSet.add('Y');
                    if (c.k) frontColorsSet.add('K');
                    if (c.pantone) frontColorsSet.add('Pantone');
                  }
                  if (detail?.printingBackSide?.colors) {
                    const c = detail.printingBackSide.colors;
                    if (c.c) backColorsSet.add('C');
                    if (c.m) backColorsSet.add('M');
                    if (c.y) backColorsSet.add('Y');
                    if (c.k) backColorsSet.add('K');
                    if (c.pantone) backColorsSet.add('Pantone');
                  }
                });
              }
              if (frontColorsSet.size > 0 && !hydratedData['printingFrontColorCode']) {
                hydratedData['printingFrontColorCode'] = Array.from(frontColorsSet).join(', ');
              }
              if (backColorsSet.size > 0 && !hydratedData['printingBackColorCode']) {
                hydratedData['printingBackColorCode'] = Array.from(backColorsSet).join(', ');
              }

              if (uniqueSobs.length > 0) {
                hydratedData['SOB ID'] = uniqueSobs.join(', ');
              }
              if (totalUps > 0 && !hydratedData['Total UPS']) {
                hydratedData['Total UPS'] = totalUps;
              }
            }
          }
        } catch (err) {
          console.error('Error fetching SOB ID from jobCardNo for audit log hydration:', err);
        }

        hydratedData.jobCardNo = await resolveRef(data.jobCardNo, JobSheetPreparation, 'jobCardNo');
      }

      // Hydrate printingPlateMachine & plateSize
      if (data.printingPlateMachine) {
        try {
          const machineVal = data.printingPlateMachine;
          let mDoc = null;
          if (mongoose.Types.ObjectId.isValid(machineVal)) {
            mDoc = await Machine.findById(machineVal).lean();
          } else if (typeof machineVal === 'string') {
            mDoc = await Machine.findOne({ machineName: machineVal }).lean();
          } else if (typeof machineVal === 'object' && machineVal) {
            mDoc = machineVal;
          }
          if (mDoc) {
            const len = mDoc.plateSizeLength || '';
            const wid = mDoc.plateSizeWidth || '';
            if (len && wid) {
              hydratedData['plateSize'] = `${len} x ${wid}`;
            } else if (len || wid) {
              hydratedData['plateSize'] = `${len || wid}`;
            }
            if (mDoc.machineName) {
              hydratedData['printingPlateMachine'] = mDoc.machineName;
            }
          }
        } catch (err) {
          console.error('Error hydrating machine in audit log:', err);
        }
      }

      // Hydrate nested sendForApproval.designerName (User reference)
      if (data.sendForApproval && typeof data.sendForApproval === 'object') {
        const sendForApproval = { ...data.sendForApproval };
        sendForApproval.designerName = await resolveRef(sendForApproval.designerName, User, 'name userName');
        hydratedData.sendForApproval = sendForApproval;
      }

      // Hydrate nested emailRecipients (extract manualEmail / Any Other (CC))
      if (data.emailRecipients && typeof data.emailRecipients === 'object') {
        if (data.emailRecipients.manualEmail) {
          hydratedData.manualEmail = data.emailRecipients.manualEmail;
        }
      }

      // Hydrate nested correctionInformation fields (User references)
      if (data.correctionInformation && typeof data.correctionInformation === 'object') {
        const correctionInformation = { ...data.correctionInformation };
        if (correctionInformation.receivedDesinerName) {
          correctionInformation.receivedDesinerName = await resolveRef(correctionInformation.receivedDesinerName, User, 'name userName');
        }
        if (Array.isArray(correctionInformation.information)) {
          const hydratedInfo = [];
          for (const item of correctionInformation.information) {
            const newItem = { ...item };
            if (newItem.designerName) {
              newItem.designerName = await resolveRef(newItem.designerName, User, 'name userName');
            }
            hydratedInfo.push(newItem);
          }
          correctionInformation.information = hydratedInfo;
        }
        hydratedData.correctionInformation = correctionInformation;
      }

      if (data['sendForApproval.designerName']) {
        hydratedData['sendForApproval.designerName'] = await resolveRef(data['sendForApproval.designerName'], User, 'name userName');
      }

      // Hydrate designerName if directly present
      if (data.designerName) {
        hydratedData.designerName = await resolveRef(data.designerName, User, 'name userName');
      }

      // Hydrate requestedBy (User reference - common in inventory forms)
      if (data.requestedBy) {
        hydratedData.requestedBy = await resolveRef(data.requestedBy, User, 'name userName');
      }

      // Hydrate approvedBy (User reference)
      if (data.approvedBy) {
        hydratedData.approvedBy = await resolveRef(data.approvedBy, User, 'name userName');
      }

      // Hydrate rejectedBy (User reference)
      if (data.rejectedBy) {
        hydratedData.rejectedBy = await resolveRef(data.rejectedBy, User, 'name userName');
      }

      // Hydrate stockVerifiedBy (User reference)
      if (data.stockVerifiedBy) {
        hydratedData.stockVerifiedBy = await resolveRef(data.stockVerifiedBy, User, 'name userName');
      }

      // Hydrate jobCard (JobCardGenerate reference)
      if (data.jobCard) {
        if (typeof data.jobCard === 'object' && !mongoose.Types.ObjectId.isValid(data.jobCard)) {
          const jobSheetNo = data.jobCard.jobCardNo?.jobSheetNo;
          hydratedData.jobCard = jobSheetNo || (data.jobCard._id ? `JC-${data.jobCard._id.toString().slice(-6)}` : data.jobCard);
        } else if (mongoose.Types.ObjectId.isValid(data.jobCard)) {
          const jobCard = await JobCardGenerate.findById(data.jobCard)
            .populate('jobCardNo', 'jobSheetNo')
            .lean();
          if (jobCard) {
            const jobSheetNo = jobCard.jobCardNo?.jobSheetNo;
            hydratedData.jobCard = jobSheetNo || `JC-${data.jobCard.toString().slice(-6)}`;
          }
        }
      }

      // Hydrate artWorkDetails (single ObjectId reference to ArtWork)
      if (data.artWorkDetails) {
        hydratedData.artWorkDetails = await resolveRef(data.artWorkDetails, ArtWork, 'artWorkNo sobNo');
      }

      // Hydrate items array - extract itemName or format rich per-SOB process items
      if (data.items && Array.isArray(data.items) && data.items.length > 0) {
        const hydratedItems = await Promise.all(data.items.map(async (item) => {
          if (typeof item === 'string' && mongoose.Types.ObjectId.isValid(item)) {
            return `Item-${item.slice(-6)}`;
          }
          if (item && typeof item === 'object') {
            if (item.sobNo || item.ups || item.upsFoilsFront || item.upsEmboss || item.reference || item.productName || item.artWorkId || item.productId) {
              let prodName = item.productName;
              if (!prodName && item.productId) {
                prodName = await resolveRef(item.productId, Product, 'productName name');
              }
              let artWorkNo = item.artWorkNo;
              if (!artWorkNo && item.artWorkId) {
                artWorkNo = await resolveRef(item.artWorkId, ArtWork, 'artWorkNumber artWorkNo');
              }
              let sobNo = item.sobNo;
              if (!sobNo && item.artWorkId && mongoose.Types.ObjectId.isValid(item.artWorkId)) {
                try {
                  const aDoc = await ArtWork.findById(item.artWorkId).populate('salesOrderBookingId', 'sobNo').lean();
                  sobNo = aDoc?.salesOrderBookingId?.sobNo || aDoc?.sobNo;
                } catch (e) { }
              }
              let embType = item.embossType;
              if (Array.isArray(embType)) embType = embType.join(', ');
              return {
                sobNo: sobNo || item.sobNo || '-',
                productName: prodName || item.productName || '-',
                embossType: embType || item.embossType || '-',
                ups: item.ups !== undefined && item.ups !== '' ? item.ups : (item.upsFoilsFront !== undefined ? item.upsFoilsFront : (item.upsEmboss !== undefined ? item.upsEmboss : '-')),
                reference: item.reference || item.referenceFront || item.referenceId || '-',
              };
            }
            if (item.itemName) {
              return item.itemName;
            }
            if (item._id) {
              return `Item-${item._id.toString().slice(-6)}`;
            }
          }
          return item;
        }));
        hydratedData.items = hydratedItems;
      }

      if ((!hydratedData.items || hydratedData.items.length === 0) && (data.selectedFoilIds || data.selectedEmbossIds)) {
        const isFoil = Boolean(data.selectedFoilIds);
        const childIds = isFoil ? data.selectedFoilIds : data.selectedEmbossIds;
        if (Array.isArray(childIds) && childIds.length > 0) {
          const Model = isFoil ? Foils : Emboss;
          const docs = await Model.find({ _id: { $in: childIds } }).populate('artWorkId productId jobCardNo').lean();
          if (docs && docs.length > 0) {
            hydratedData.items = await Promise.all(docs.map(async (doc) => {
              let sobNo = doc.sobNo;
              if (!sobNo && doc.artWorkId) {
                try {
                  const aDoc = await ArtWork.findById(doc.artWorkId._id || doc.artWorkId).populate('salesOrderBookingId', 'sobNo').lean();
                  sobNo = aDoc?.salesOrderBookingId?.sobNo || aDoc?.sobNo;
                } catch (e) { }
              }
              if (!sobNo && doc.jobCardNo && Array.isArray(doc.jobCardNo.artWorkDetails)) {
                const artIdStr = String(doc.artWorkId?._id || doc.artWorkId || '');
                const matchedDetail = doc.jobCardNo.artWorkDetails.find(d => String(d.artWorkId?._id || d.artWorkId || '') === artIdStr) || doc.jobCardNo.artWorkDetails[0];
                sobNo = matchedDetail?.sobNo || matchedDetail?.salesOrderBookingId?.sobNo;
              }
              const prodName = doc.productName || doc.productId?.productName || doc.productId?.name || '-';
              let embType = doc.embossType;
              if (Array.isArray(embType)) embType = embType.join(', ');
              return {
                sobNo: sobNo || doc.sobNo || '-',
                productName: prodName,
                embossType: embType || '-',
                ups: doc.ups !== undefined && doc.ups !== '' ? doc.ups : (doc.upsFoilsFront !== undefined ? doc.upsFoilsFront : (doc.upsEmboss !== undefined ? doc.upsEmboss : '-')),
                reference: doc.reference || doc.referenceFront || doc.referenceId || '-',
                foilsFront: doc.foilsFront,
                foilsBack: doc.foilsBack,
              };
            }));
          }
        }
      }

      // Hydrate shortfallItems array - extract itemName from each item subdocument
      if (data.shortfallItems && Array.isArray(data.shortfallItems) && data.shortfallItems.length > 0) {
        const hydratedItems = data.shortfallItems.map(item => {
          if (typeof item === 'string' && mongoose.Types.ObjectId.isValid(item)) {
            return `Item-${item.slice(-6)}`;
          }
          if (item && typeof item === 'object' && item.itemName) {
            return `${item.itemName} (shortfall: ${item.shortfall || 0})`;
          }
          if (item && item._id) {
            return `Item-${item._id.toString().slice(-6)}`;
          }
          return item;
        });
        hydratedData.shortfallItems = hydratedItems;
      }

      // Hydrate batches array - extract productName for productId
      if (data.batches && Array.isArray(data.batches) && data.batches.length > 0) {
        const productIds = data.batches
          .map(b => b.productId)
          .filter(id => id && mongoose.Types.ObjectId.isValid(id));

        if (productIds.length > 0) {
          const products = await Product.find({ _id: { $in: productIds } }).select('productName name').lean();
          const productMap = products.reduce((acc, p) => {
            acc[p._id.toString()] = p.productName || p.name;
            return acc;
          }, {});

          hydratedData.batches = data.batches.map(batch => {
            if (batch && batch.productId) {
              const pIdStr = batch.productId._id ? batch.productId._id.toString() : batch.productId.toString();
              const directName = batch.productId.productName || batch.productId.name;
              if (directName) {
                return { ...batch, productId: directName };
              }
              if (productMap[pIdStr]) {
                return { ...batch, productId: productMap[pIdStr] };
              }
            }
            return batch;
          });
        } else {
          hydratedData.batches = data.batches.map(batch => {
            if (batch && batch.productId && typeof batch.productId === 'object') {
              return { ...batch, productId: batch.productId.productName || batch.productId.name || batch.productId._id || batch.productId };
            }
            return batch;
          });
        }
      }

      // Hydrate productInformation (ObjectId reference or array)
      if (data.productInformation) {
        if (mongoose.Types.ObjectId.isValid(data.productInformation)) {
          const product = await Product.findById(data.productInformation).select('productName name').lean();
          if (product) hydratedData.productInformation = product.productName || product.name;
        }
        else if (typeof data.productInformation === 'object' && !Array.isArray(data.productInformation)) {
          hydratedData.productInformation = data.productInformation.productName || data.productInformation.name || data.productInformation._id || data.productInformation;
        }
        else if (Array.isArray(data.productInformation) && data.productInformation.length > 0) {
          hydratedData.productInformation = await resolveArray(data.productInformation, Product, 'productName name');
        }
      }

    } catch (error) {
      console.error('[AuditLogService] Error hydrating data:', error.message);
      // Return original data if hydration fails
    }

    // CHANGED: Map back the hydrated values to their original form labels and clean up temp fields
    for (const { label, dbField } of mappedLabels) {
      if (hydratedData[dbField] !== undefined) {
        hydratedData[label] = hydratedData[dbField];
        delete hydratedData[dbField];
      }
    }

    return hydratedData;
  }

  /**
   * Get document history (all changes to a specific document)
   * @param {String} documentId - Document ObjectId
   * @returns {Promise<Array>}
   */
  async getDocumentHistory(documentId) {
    if (!documentId) {
      throw new ApiError('Document ID is required', HTTP_STATUS.BAD_REQUEST);
    }

    // CHANGED: Format and filter logs
    const logs = await AuditLog.getDocumentHistory(documentId);
    const formattedLogs = [];
    for (const log of logs) {
      formattedLogs.push(await this.formatAndFilterLog(log));
    }
    return formattedLogs;
  }

  /**
   * Get module activity (recent changes in a module)
   * @param {String} moduleName - Module name
   * @param {Number} limit - Number of records
   * @returns {Promise<Array>}
   */
  async getModuleActivity(moduleName, limit = 50) {
    if (!moduleName) {
      throw new ApiError('Module name is required', HTTP_STATUS.BAD_REQUEST);
    }

    // CHANGED: Format and filter logs
    const logs = await AuditLog.getModuleActivity(moduleName, limit);
    const formattedLogs = [];
    for (const log of logs) {
      formattedLogs.push(await this.formatAndFilterLog(log));
    }
    return formattedLogs;
  }

  /**
   * Get user activity (all changes by a user)
   * @param {String} userId - User ObjectId
   * @param {Number} limit - Number of records
   * @returns {Promise<Array>}
   */
  async getUserActivity(userId, limit = 50) {
    if (!userId) {
      throw new ApiError('User ID is required', HTTP_STATUS.BAD_REQUEST);
    }

    // CHANGED: Format and filter logs
    const logs = await AuditLog.getUserActivity(userId, limit);
    const formattedLogs = [];
    for (const log of logs) {
      formattedLogs.push(await this.formatAndFilterLog(log));
    }
    return formattedLogs;
  }

  /**
   * Get audit statistics
   * @param {Object} query - Query parameters (startDate, endDate)
   * @returns {Promise<Object>}
   */
  async getStatistics(query = {}) {
    const { startDate, endDate } = query;

    const filter = { status: 1 };

    if (startDate || endDate) {
      filter.createdAt = {};
      if (startDate) filter.createdAt.$gte = new Date(startDate);
      if (endDate) filter.createdAt.$lte = new Date(endDate);
    }

    const [byAction, byModule, byUser, total] = await Promise.all([
      // Group by action
      AuditLog.aggregate([
        { $match: filter },
        { $group: { _id: '$action', count: { $sum: 1 } } },
        { $sort: { count: -1 } },
      ]),

      // Group by module (top 10)
      AuditLog.aggregate([
        { $match: filter },
        { $group: { _id: '$moduleName', count: { $sum: 1 } } },
        { $sort: { count: -1 } },
        { $limit: 10 },
      ]),

      // Group by user (top 10)
      AuditLog.aggregate([
        { $match: filter },
        {
          $group: {
            _id: '$userId',
            userName: { $first: '$userName' },
            count: { $sum: 1 },
          },
        },
        { $sort: { count: -1 } },
        { $limit: 10 },
      ]),

      // Total count
      AuditLog.countDocuments(filter),
    ]);

    return {
      total,
      byAction: byAction.reduce((acc, item) => {
        acc[item._id] = item.count;
        return acc;
      }, {}),
      byModule,
      byUser,
    };
  }

  /**
   * Get available modules (for filter dropdown)
   * @returns {Promise<Array>}
   */
  async getAvailableModules() {
    const cached = cacheGet(listCache, '__available_modules__');
    if (cached) return cached;
    const modules = await AuditLog.distinct('moduleName', { status: 1 });
    const sorted = (modules || []).filter(Boolean).sort();
    cacheSet(listCache, '__available_modules__', sorted, 10 * 60 * 1000); // 10 minutes cache
    return sorted;
  }

  /**
   * Compare two versions of a document
   * @param {String} auditLogId1 - First audit log ID
   * @param {String} auditLogId2 - Second audit log ID
   * @returns {Promise<Object>}
   */
  async compareVersions(auditLogId1, auditLogId2) {
    const [log1, log2] = await Promise.all([
      AuditLog.findById(auditLogId1).lean(),
      AuditLog.findById(auditLogId2).lean(),
    ]);

    if (!log1 || !log2) {
      throw new ApiError('One or both audit logs not found', HTTP_STATUS.NOT_FOUND);
    }

    if (log1.documentId.toString() !== log2.documentId.toString()) {
      throw new ApiError('Audit logs are for different documents', HTTP_STATUS.BAD_REQUEST);
    }

    // CHANGED: Format and filter logs
    const formattedLog1 = await this.formatAndFilterLog(log1);
    const formattedLog2 = await this.formatAndFilterLog(log2);

    return {
      document: formattedLog1.documentId,
      moduleName: formattedLog1.moduleName,
      version1: {
        id: formattedLog1._id,
        action: formattedLog1.action,
        timestamp: formattedLog1.createdAt,
        data: formattedLog1.newData || formattedLog1.previousData,
        user: formattedLog1.userName,
      },
      version2: {
        id: formattedLog2._id,
        action: formattedLog2.action,
        timestamp: formattedLog2.createdAt,
        data: formattedLog2.newData || formattedLog2.previousData,
        user: formattedLog2.userName,
      },
    };
  }
}

module.exports = new AuditLogService();
