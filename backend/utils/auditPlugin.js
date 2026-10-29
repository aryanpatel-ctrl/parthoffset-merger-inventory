const mongoose = require('mongoose');
const { getRequestContext } = require('../core/utils/requestContext');

/**
 * Mongoose Audit Plugin
 * Logs CREATE, UPDATE, CANCEL and DELETE operations to the AuditLog collection.
 *
 * - Covers doc.save() (create and update), findOneAndUpdate / findByIdAndUpdate, updateOne,
 *   findOneAndDelete and deleteOne.
 * - The acting user comes from the request context (the logged-in user), falling back to the service's
 *   context / updatedBy / createdBy for writes outside a request (scripts, seeds, pollers).
 * - Writes made inside a MongoDB transaction log inside the same session, so a rolled-back or
 *   retried transaction leaves no audit entry behind.
 * - A write can skip the log: query option { skipAudit: true }, or doc.$locals.skipAudit / doc.skipAudit on save.
 *
 * Two kinds of history:
 * - Most documents (orders, artwork, job cards, process approvals, masters …): full previous / new documents; a
 *   cancellation (status 3, a "...Status" set to cancelled, or a service cancel) is logged as CANCEL; rapid edits by
 *   the same person within 15 seconds are merged into one entry; every schema gets cancelReason / isRevoked.
 * - Per-write documents (inventory / manufacturing, PER_WRITE_HISTORY_MODELS or option perWriteHistory: true): their
 *   activity feeds (modules/inventory/services/activity.service.js) read every change as its own UPDATE entry,
 *   status changes and cancellations included. Entries are never merged or relabelled, UPDATE stores only the
 *   changed fields, and the schema is not extended.
 *
 * Usage: In your model file, add:
 *   const auditPlugin = require('../utils/auditPlugin');
 *   yourSchema.plugin(auditPlugin, { modelName: 'YourModelName' });
 *
 * @param {Schema} schema - Mongoose schema to apply plugin to
 * @param {Object} options - Plugin options
 * @param {String} options.modelName - Name of the model (required for logging)
 * @param {String[]} options.excludeFields - Extra fields to ignore in change detection
 * @param {Boolean} options.perWriteHistory - Force the per-write history on / off for this model
 */

// Inventory / manufacturing documents whose activity feed reads every audit entry as it was written
const PER_WRITE_HISTORY_MODELS = new Set([
  'DebitNote',
  'GateEntry',
  'GRN',
  'InventoryAudit',
  'InventoryLocation',
  'InventorySettings',
  'ItemReorderRule',
  'JobWorkChallan',
  'MaterialIssue',
  'MaterialRequisition',
  'PurchaseOrder',
  'PurchaseReturn',
  'StockAdjustment',
  'VendorQuote',
  'VendorRFQ',
]);

// Never stored in an audit entry
const SECRET_FIELDS = ['password', 'refreshToken', 'resetToken', 'resetTokenExpiration'];

const auditPlugin = function (schema, options = {}) {
  const modelName = options.modelName || 'Unknown';
  const perWrite = options.perWriteHistory !== undefined
    ? options.perWriteHistory === true
    : PER_WRITE_HISTORY_MODELS.has(modelName);

  // Cancel-with-reason on every audited document (a field the schema already defines keeps its definition)
  if (!perWrite) {
    const extra = {};
    if (!schema.path('cancelReason')) extra.cancelReason = { type: String, default: '' };
    if (!schema.path('isRevoked')) extra.isRevoked = { type: Boolean, default: false };
    if (Object.keys(extra).length) schema.add(extra);
  }

  // Fields to exclude from change detection (internal fields)
  const excludeFields = [
    '_id',
    '__v',
    'createdAt',
    'updatedAt',
    'createdBy',
    'updatedBy',
    'rfqLock', // internal concurrency counter (MaterialRequisition)
    ...(options.excludeFields || []),
  ];

  /**
   * Helper: Check if value is empty (null, undefined, empty string, empty array)
   */
  const isEmpty = (val) => {
    if (val === null || val === undefined) return true;
    if (val === '') return true;
    if (Array.isArray(val) && val.length === 0) return true;
    return false;
  };

  // Stored fields only: computed fields (virtuals such as `id`) are not in the "before" copy read from the
  // database, so including them made unchanged fields (e.g. items) look changed
  const STORED_ONLY = { virtuals: false, getters: false };

  /**
   * Helper (per-write documents): normalise a value for an exact comparison (ObjectId, Date, arrays, objects)
   */
  const normalise = (val) => {
    if (val instanceof mongoose.Types.ObjectId) return val.toString();
    if (val instanceof Date) return val.toISOString();
    if (val && typeof val === 'object') return JSON.stringify(val);
    return val;
  };

  /**
   * Helper (other documents): normalize a value for comparison (string form of ObjectIds / populated references,
   * sub-documents without their ids and timestamps)
   */
  const normalizeVal = (val) => {
    if (val === null || val === undefined) return '';

    // If it's a Mongoose ObjectId or bson ObjectID
    if (
      val instanceof mongoose.Types.ObjectId ||
      (val && typeof val === 'object' && (val.constructor?.name === 'ObjectID' || val.constructor?.name === 'ObjectId'))
    ) {
      return val.toString();
    }

    // If it's a Date
    if (val instanceof Date) {
      return val.toISOString();
    }

    // If it's an array, normalize each item
    if (Array.isArray(val)) {
      return JSON.stringify(val.map((item) => normalizeVal(item)));
    }

    // If it's an object
    if (typeof val === 'object') {
      const keys = Object.keys(val).filter(
        (k) => !['_id', 'id', '__v', 'createdAt', 'updatedAt', '_context'].includes(k)
      );

      // If it's a populated foreign key reference object (has _id and either no other keys or only a single display key)
      if (
        val._id &&
        (keys.length === 0 || (keys.length === 1 && ['name', 'clientName', 'productName', 'roleName', 'label', 'userName'].includes(keys[0])))
      ) {
        return normalizeVal(val._id);
      }

      // For subdocuments or items with business fields (like salesOrderBookingId, ups, referenceId, etc.):
      const skipSubFields = [
        'foilsFront', 'foilsBack', 'embossType',
        'upsFoilsFront', 'upsFoilsBack', 'upsEmboss',
        'referenceFront', 'referenceBack',
      ];
      const cleanObj = {};
      keys.sort().forEach((k) => {
        if (skipSubFields.includes(k)) return;
        const itemVal = val[k];
        if (!isEmpty(itemVal)) {
          cleanObj[k] = normalizeVal(itemVal);
        }
      });
      return JSON.stringify(cleanObj);
    }

    return String(val);
  };

  const comparable = perWrite ? normalise : normalizeVal;
  const plain = (doc) => (doc && typeof doc.toObject === 'function' ? doc.toObject(STORED_ONLY) : (doc || {}));

  /**
   * Helper: Get changed fields between two objects
   */
  const getChangedFields = (oldDoc, newDoc) => {
    const changedFields = [];
    const oldObj = plain(oldDoc);
    const newObj = plain(newDoc);
    const allKeys = new Set([...Object.keys(oldObj), ...Object.keys(newObj)]);

    allKeys.forEach((key) => {
      if (excludeFields.includes(key)) return;

      const oldVal = oldObj[key];
      const newVal = newObj[key];

      // Treat all empty values as equivalent (null, undefined, '', [])
      if (isEmpty(oldVal) && isEmpty(newVal)) return;

      if (comparable(oldVal) !== comparable(newVal)) {
        changedFields.push(key);
      }
    });

    return changedFields;
  };

  /**
   * Helper: Clean document for storage (remove sensitive/circular data)
   */
  const cleanDocument = (doc) => {
    if (!doc) return null;
    const obj = doc.toObject ? doc.toObject(STORED_ONLY) : { ...doc };

    // Remove password and other sensitive fields
    SECRET_FIELDS.forEach((field) => delete obj[field]);
    delete obj.__v;

    return obj;
  };

  /** Helper: keep only the given keys of a document */
  const pick = (obj, keys) => {
    if (!obj) return null;
    const out = {};
    keys.forEach((k) => {
      if (obj[k] !== undefined) out[k] = obj[k];
    });
    return out;
  };

  /** A reason as text (lists of edit reasons are joined) */
  const reasonText = (reason) => {
    if (reason === undefined || reason === null || reason === '') return null;
    if (Array.isArray(reason)) return reason.map((r) => String(r).trim()).filter(Boolean).join(', ') || null;
    return String(reason);
  };

  /** The service's context of a query: options.context (an object) and query._context */
  const queryContext = (query) => {
    const options = query.getOptions() || {};
    const fromOptions = options.context && typeof options.context === 'object' ? options.context : {};
    return { ...fromOptions, ...(query._context || {}) };
  };

  /**
   * Helper (other documents): Determine if update/save operation is a cancellation
   */
  const checkIsCancel = (update, originalDoc, options) => {
    if (options?.context?.action === 'CANCEL' || options?.context?.isCancel) return true;
    if (options?.action === 'CANCEL' || options?.isCancel) return true;
    if (options?._context?.action === 'CANCEL' || options?._context?.isCancel) return true;

    const setObj = update?.$set || update || {};

    const newStatus = setObj.status;
    const wasStatus3 = originalDoc?.status === 3 || originalDoc?.status === '3';
    if ((newStatus === 3 || newStatus === '3') && !wasStatus3) return true;

    // Dynamic scan: check all fields ending with 'Status' or equal to 'status'
    for (const key of Object.keys(setObj)) {
      if (key.toLowerCase().endsWith('status') || key === 'status') {
        const val = String(setObj[key] || '').toLowerCase().trim();
        const oldVal = String(originalDoc?.[key] || '').toLowerCase().trim();
        if ((val === 'cancelled' || val === 'cancel') && oldVal !== 'cancelled' && oldVal !== 'cancel') {
          return true;
        }
      }
    }
    return false;
  };

  /**
   * Helper: Create audit log entry
   * @param {Object} context - { userId, userName, reason, session }
   */
  const createAuditLog = async (action, documentId, previousData, newData, context = {}) => {
    try {
      // Lazy load AuditLog to avoid circular dependency
      const AuditLog = mongoose.model('AuditLog');
      const request = getRequestContext();

      // The logged-in user first; a full user object (req.user passed as is) gives its id and name
      let finalUserId = request?.userId || context.userId || null;
      let finalUserName = context.userName || null;
      if (finalUserId && typeof finalUserId === 'object' && !mongoose.Types.ObjectId.isValid(finalUserId)) {
        finalUserName = finalUserId.name || finalUserId.userName || finalUserName;
        finalUserId = finalUserId._id || finalUserId;
      }

      // Skip creating audit log entries for internal secondary child records (_child status)
      const isChildRecord = (
        (newData?.foilsStatus && String(newData.foilsStatus).includes('_child')) ||
        (newData?.embossStatus && String(newData.embossStatus).includes('_child'))
      );
      if (isChildRecord) return null;

      // Inside a transaction: read and write in the same session so an abort / retry discards the entry
      const session = context.session && context.session.inTransaction && context.session.inTransaction()
        ? context.session
        : null;

      // CONSOLIDATION (not per-write documents): merge rapid consecutive UPDATE/CANCEL logs for the same document
      // by the same person within 15 seconds into 1 single log entry
      if (!perWrite && (action === 'UPDATE' || action === 'CANCEL') && documentId) {
        const timeWindow = new Date(Date.now() - 15 * 1000); // 15 seconds window
        const query = {
          action,
          moduleName: modelName,
          documentId,
          createdAt: { $gte: timeWindow },
        };
        if (finalUserId) {
          query.userId = finalUserId;
        }

        const recentLog = await AuditLog.findOne(query).sort({ createdAt: -1 }).session(session);

        if (recentLog) {
          const mergedNewData = cleanDocument(newData);
          const mergedPreviousData = recentLog.previousData; // Keep true initial state before edit session
          const newChangedFields = getChangedFields(mergedPreviousData, mergedNewData);

          if (newChangedFields.length === 0) {
            // Net changes are zero: the edit session left nothing to log
            await AuditLog.deleteOne({ _id: recentLog._id }, { session });
            return null;
          }

          recentLog.newData = mergedNewData;
          recentLog.changedFields = newChangedFields;

          if (context.reason && context.reason !== 'Updated') {
            if (recentLog.reason === 'Updated' || !recentLog.reason) {
              recentLog.reason = context.reason;
            } else if (!recentLog.reason.includes(context.reason)) {
              recentLog.reason = `${recentLog.reason}, ${context.reason}`;
            }
          }

          await recentLog.save({ session });
          return recentLog;
        }
      }

      const changedFields =
        (action === 'UPDATE' || action === 'CANCEL') ? getChangedFields(previousData, newData) : [];

      // Skip if UPDATE has no actual changes
      if (action === 'UPDATE' && changedFields.length === 0) {
        return null;
      }

      const cleanPrev = previousData ? cleanDocument(previousData) : null;
      const cleanNew = newData ? cleanDocument(newData) : null;
      // Per-write documents: UPDATE keeps only what changed; otherwise (and CREATE / DELETE) the full document
      const onlyChanged = perWrite && action === 'UPDATE';

      const auditEntry = {
        action,
        moduleName: modelName,
        documentId,
        previousData: action === 'CREATE' ? null : onlyChanged ? pick(cleanPrev, changedFields) : cleanPrev,
        newData: action === 'DELETE' ? null : onlyChanged ? pick(cleanNew, changedFields) : cleanNew,
        changedFields,
        userId: finalUserId,
        userName: finalUserName,
        reason: reasonText(context.reason),
        ipAddress: request?.ipAddress || context.ipAddress || null,
        userAgent: request?.userAgent || context.userAgent || null,
        status: 1,
      };

      if (session) {
        await AuditLog.create([auditEntry], { session });
        return null;
      }
      if (perWrite) {
        // Outside a transaction the request does not wait for the audit write
        AuditLog.create([auditEntry]).catch((error) => {
          console.error(`[AuditPlugin] Failed to create audit log for ${modelName}:`, error.message);
        });
        return null;
      }
      // Awaited: the next edit within 15 seconds merges into this entry
      await AuditLog.create(auditEntry);
      return null;
    } catch (error) {
      // Log error but don't throw - audit failures shouldn't break operations
      console.error(`[AuditPlugin] Failed to create audit log for ${modelName}:`, error.message);
      return null;
    }
  };

  // ==========================================
  // SAVE HOOKS (CREATE, and UPDATE / CANCEL / DELETE via doc.save())
  // ==========================================
  schema.pre('save', async function () {
    this.wasNew = this.isNew;
    this._auditOriginal = null;
    this._auditPaths = null;
    if (this.skipAudit || this.$locals?.skipAudit) return;
    if (this.isNew || !this.isModified()) return;

    const session = this.$session && this.$session();
    try {
      if (perWrite) {
        // Top-level paths changed in memory; read their stored values (the document already holds the new ones)
        const paths = [...new Set(this.modifiedPaths().map((p) => p.split('.')[0]))]
          .filter((p) => !excludeFields.includes(p));
        if (paths.length === 0) return;
        const query = this.constructor.findById(this._id).select(paths.join(' ')).lean();
        if (session) query.session(session);
        this._auditOriginal = await query;
        this._auditPaths = paths;
      } else {
        // Store original document for UPDATE comparison from database
        const query = this.constructor.findById(this._id).lean();
        if (session) query.session(session);
        this._auditOriginal = await query;
      }
    } catch (error) {
      console.error(`[AuditPlugin] Failed to read original ${modelName}:`, error.message);
    }
  });

  schema.post('save', async function (doc) {
    // Support skipAudit flag to bypass logging
    if (this.skipAudit || this.$locals?.skipAudit || doc?.skipAudit || doc?.$locals?.skipAudit) {
      return;
    }
    const session = doc.$session && doc.$session();

    if (this.wasNew) {
      const context = {
        // Also doc.userId for models that use userId instead of createdBy/updatedBy
        userId: doc.createdBy || doc.updatedBy || doc.userId,
        reason: 'Created',
        session,
      };
      await createAuditLog('CREATE', doc._id, null, cleanDocument(doc), context);
      return;
    }

    const original = this._auditOriginal;
    const paths = this._auditPaths;
    this._auditOriginal = null;
    this._auditPaths = null;
    if (!original) return;

    if (perWrite) {
      if (!paths) return;
      const current = pick(doc.toObject(STORED_ONLY), paths);
      const isDelete = paths.includes('status') && current.status === 2 && original.status !== 2;
      await createAuditLog(
        isDelete ? 'DELETE' : 'UPDATE',
        doc._id,
        original,
        current,
        { userId: doc.updatedBy, reason: isDelete ? 'Soft deleted' : 'Updated', session }
      );
      return;
    }

    // UPDATE or CANCEL operation on save
    const newDoc = cleanDocument(doc);
    const ctx = this._context || doc._context;
    const isCancel = (
      ctx?.action === 'CANCEL' ||
      ctx?.isCancel ||
      checkIsCancel(newDoc, original, { context: ctx })
    );
    const isDelete = !isCancel && newDoc.status === 2 && original.status !== 2;

    const customReason = ctx?.reason || doc.cancelReason || doc.cancellationReason || doc._editReasons || doc.editReasons || doc.reasonForEditing || doc.reasonForEdit || doc.reason;
    const context = {
      userId: doc.updatedBy || doc.createdBy || doc.userId || original.updatedBy,
      reason: reasonText(customReason) || (isCancel ? 'Cancelled' : (isDelete ? 'Soft deleted' : 'Updated')),
      session,
    };

    const action = isCancel ? 'CANCEL' : (isDelete ? 'DELETE' : 'UPDATE');
    await createAuditLog(action, doc._id, original, newDoc, context);
  });

  // ==========================================
  // POST UPDATE HOOKS (UPDATE operations via findOneAndUpdate)
  // ==========================================
  schema.pre('findOneAndUpdate', async function () {
    const options = this.getOptions();
    this._originalDoc = null;
    // Support skipAudit flag to bypass logging
    if (options?.skipAudit) return;
    // Store original document before update
    const query = this.model.findOne(this.getQuery()).lean();
    if (options.session) query.session(options.session);
    this._originalDoc = await query;
  });

  schema.post('findOneAndUpdate', async function (result) {
    const options = this.getOptions();
    if (options?.skipAudit || !result) return;

    // Get the update operation and options
    const update = this.getUpdate();
    const ctx = queryContext(this);
    const { session } = options;

    if (perWrite) {
      if (!this._originalDoc) return;
      const userId =
        ctx.userId ||
        update?.$set?.updatedBy ||
        update?.updatedBy ||
        this._originalDoc?.updatedBy;

      // Check if this is a soft delete (status change to 2)
      const isDelete =
        (update?.$set?.status === 2 || update?.status === 2) &&
        this._originalDoc?.status !== 2;

      const newDoc = result.toObject ? result.toObject(STORED_ONLY) : result;
      await createAuditLog(isDelete ? 'DELETE' : 'UPDATE', result._id, this._originalDoc, newDoc, {
        userId,
        reason: ctx.reason || (isDelete ? 'Soft deleted' : 'Updated'),
        session,
      });
      return;
    }

    // Get reason from options (passed from service layer), update payload, or use default
    const rawEditReasons = update?._editReasons || update?.editReasons || update?.$set?._editReasons || update?.$set?.editReasons || update?.reasonForEditing || update?.$set?.reasonForEditing || update?.reasonForEdit || update?.$set?.reasonForEdit || update?.reason || update?.$set?.reason;
    const reasonsFromPayload = reasonText(rawEditReasons);
    const customReason = options?.reason || ctx.reason || reasonsFromPayload || update?.cancelReason || update?.$set?.cancelReason;
    const customUserId = options?.userId || ctx.userId;

    // The document as it is now (read in the same session: inside a transaction the change is not visible outside)
    const readCurrent = () => {
      const query = this.model.findOne({ _id: result._id }).lean();
      if (session) query.session(session);
      return query;
    };

    if (!this._originalDoc || options?.forceCreateAudit) {
      // This is a CREATE operation via upsert or explicit forceCreateAudit flag
      // Also the userId field for models like Foils/Emboss that don't have createdBy/updatedBy
      const userId =
        customUserId ||
        update?.$set?.createdBy ||
        update?.createdBy ||
        result.createdBy ||
        update?.$set?.updatedBy ||
        update?.updatedBy ||
        result.updatedBy ||
        update?.$set?.userId ||
        update?.userId ||
        result.userId;

      await createAuditLog('CREATE', result._id, null, await readCurrent(), {
        userId,
        reason: reasonText(customReason) || 'Created',
        session,
      });
      return;
    }

    // Also the userId field for models like Foils/Emboss that don't have createdBy/updatedBy
    const userId =
      customUserId ||
      update?.$set?.updatedBy ||
      update?.updatedBy ||
      result?.updatedBy ||
      this._originalDoc?.updatedBy ||
      update?.$set?.userId ||
      update?.userId ||
      result?.userId ||
      this._originalDoc?.userId;

    const isCancel = checkIsCancel(update, this._originalDoc, { ...options, _context: this._context });
    const isDelete =
      !isCancel &&
      (update?.$set?.status === 2 || update?.status === 2) &&
      this._originalDoc?.status !== 2;

    const action = isCancel ? 'CANCEL' : (isDelete ? 'DELETE' : 'UPDATE');
    await createAuditLog(action, result._id, this._originalDoc, await readCurrent(), {
      userId,
      reason: reasonText(customReason) || (isCancel ? 'Cancelled' : (isDelete ? 'Soft deleted' : 'Updated')),
      session,
    });
  });

  // ==========================================
  // POST UPDATE HOOKS (UPDATE operations via updateOne)
  // ==========================================
  schema.pre('updateOne', async function () {
    const options = this.getOptions();
    this._originalDoc = null;
    // Support skipAudit flag to bypass logging
    if (options?.skipAudit) return;
    const query = this.model.findOne(this.getQuery()).lean();
    if (options.session) query.session(options.session);
    this._originalDoc = await query;
  });

  schema.post('updateOne', async function (result) {
    const options = this.getOptions();
    if (options?.skipAudit || !this._originalDoc || result.modifiedCount === 0) return;

    const update = this.getUpdate();
    const ctx = queryContext(this);
    const { session } = options;

    // Fetch the updated document by its id: the update's own filter (e.g. "status is still X") may no longer
    // match once the update changed those fields, which made every field look emptied
    const query = this.model.findOne({ _id: this._originalDoc._id }).lean();
    if (session) query.session(session);
    const updatedDoc = await query;
    if (!updatedDoc) return;

    if (perWrite) {
      const userId =
        update?.$set?.updatedBy ||
        update?.updatedBy ||
        this._originalDoc?.updatedBy;
      // Check if this is a soft delete
      const isDelete =
        (update?.$set?.status === 2 || update?.status === 2) &&
        this._originalDoc?.status !== 2;
      await createAuditLog(isDelete ? 'DELETE' : 'UPDATE', this._originalDoc._id, this._originalDoc, updatedDoc, {
        userId,
        reason: isDelete ? 'Soft deleted' : 'Updated',
        session,
      });
      return;
    }

    const customReason = ctx.reason || update?.cancelReason || update?.$set?.cancelReason;
    // Also the userId field for models like Foils/Emboss that don't have createdBy/updatedBy
    const userId =
      ctx.userId ||
      update?.$set?.updatedBy ||
      update?.updatedBy ||
      this._originalDoc?.updatedBy ||
      update?.$set?.userId ||
      update?.userId ||
      this._originalDoc?.userId;

    const isCancel = checkIsCancel(update, this._originalDoc, { ...options, _context: this._context });
    const isDelete =
      !isCancel &&
      (update?.$set?.status === 2 || update?.status === 2) &&
      this._originalDoc?.status !== 2;

    const action = isCancel ? 'CANCEL' : (isDelete ? 'DELETE' : 'UPDATE');
    await createAuditLog(action, this._originalDoc._id, this._originalDoc, updatedDoc, {
      userId,
      reason: reasonText(customReason) || (isCancel ? 'Cancelled' : (isDelete ? 'Soft deleted' : 'Updated')),
      session,
    });
  });

  // ==========================================
  // POST DELETE HOOKS (Hard DELETE operations)
  // ==========================================
  schema.pre('findOneAndDelete', async function () {
    const options = this.getOptions();
    this._deletedDoc = null;
    // Support skipAudit flag to bypass logging
    if (options?.skipAudit) return;
    const query = this.model.findOne(this.getQuery()).lean();
    if (options.session) query.session(options.session);
    this._deletedDoc = await query;
  });

  schema.post('findOneAndDelete', async function () {
    const options = this.getOptions();
    if (options?.skipAudit || !this._deletedDoc) return;

    // Reason and user from the service layer (options.context / query._context), or defaults
    const ctx = queryContext(this);
    await createAuditLog('DELETE', this._deletedDoc._id, this._deletedDoc, null, {
      // Also the userId field for models like Foils/Emboss that don't have createdBy/updatedBy
      userId: ctx.userId || this._deletedDoc?.updatedBy || this._deletedDoc?.createdBy || this._deletedDoc?.userId,
      reason: reasonText(ctx.reason) || 'Hard deleted',
      session: options.session,
    });
  });

  schema.pre('deleteOne', async function () {
    const options = this.getOptions();
    this._deletedDoc = null;
    // Support skipAudit flag to bypass logging
    if (options?.skipAudit) return;
    const query = this.model.findOne(this.getQuery()).lean();
    if (options.session) query.session(options.session);
    this._deletedDoc = await query;
  });

  schema.post('deleteOne', async function (result) {
    const options = this.getOptions();
    if (options?.skipAudit || !this._deletedDoc || result.deletedCount === 0) return;

    const ctx = queryContext(this);
    await createAuditLog('DELETE', this._deletedDoc._id, this._deletedDoc, null, {
      userId: ctx.userId || this._deletedDoc?.updatedBy || this._deletedDoc?.createdBy || this._deletedDoc?.userId,
      reason: reasonText(ctx.reason) || 'Hard deleted',
      session: options.session,
    });
  });
};

module.exports = auditPlugin;
module.exports.PER_WRITE_HISTORY_MODELS = PER_WRITE_HISTORY_MODELS;
