// emboss.service.js // 

const mongoose = require("mongoose");
const BaseService = require('../../../core/services').BaseService;
const Emboss = require('../models').Emboss;
const JobSheetPreparation = require('../../production/models').JobSheetPreparation;
const ApiError = require('../../../core/utils/ApiError');
const logger = require('../../../core/utils/logger');
const { createDraftCancelAuditLog } = require('../utils/draftCancelAudit');
const { STATUS } = require('../../../core/config/constants');
const crypto = require("crypto");
const { sendEmail } = require("../../../core/utils/emailservice");
const User = require("../../../core/models/user.model");
const axios = require('axios');

async function validateGoogleDriveFile(url) {
  if (!url) return;
  const match = url.match(/\/d\/([a-zA-Z0-9-_]+)/) || url.match(/[?&]id=([a-zA-Z0-9-_]+)/);
  if (!match) {
    const cleanUrl = url.toLowerCase().split('?')[0];
    if (!cleanUrl.endsWith('.cdr') && !cleanUrl.endsWith('.pdf')) {
      throw ApiError.badRequest("Only CDR (.cdr) or PDF (.pdf) files are allowed for Emboss plates. Please provide a CDR or PDF file.");
    }
    return;
  }

  const fileId = match[1];
  try {
    const response = await axios.get(`https://drive.google.com/file/d/${fileId}/view`, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36'
      },
      timeout: 4000
    });

    const html = response.data;
    const titleMatch = html.match(/<title>(.*?)<\/title>/i);
    if (titleMatch) {
      const title = titleMatch[1].toLowerCase();
      if (!title.includes('.cdr') && !title.includes('.pdf')) {
        throw ApiError.badRequest("Only CDR (.cdr) or PDF (.pdf) files are allowed for Emboss plates. Please provide a Google Drive link to a CDR or PDF file.");
      }
    }
  } catch (error) {
    if (error.statusCode === 400 || (error.message && (error.message.includes("Only CDR (.cdr)") || error.message.includes("Only CDR (.cdr) or PDF (.pdf)")))) {
      throw error;
    }
    logger.warn("Could not retrieve Google Drive file info for validation: " + error.message);
  }
}

class EmbossService extends BaseService {
  constructor() {
    super(Emboss, 'Emboss', {
      // Deleted tab: deleted rows can be listed and opened (read-only), as before the merge
      showDeleted: true,
      searchFields: [
        'reference',
        'designerName',
        'vendorName',
        'embossDesc'
      ],
      defaultPopulate: [
        {
          path: 'artWorkId',
          populate: [
            { path: 'salesOrderBookingId', select: 'referenceId sobNo' },
            { path: 'product', select: 'productName' }
          ]
        },
        {
          path: 'jobCardNo',
          populate: [
            {
              path: 'artWorkDetails.artWorkId',
              populate: [
                { path: 'salesOrderBookingId', select: 'referenceId sobNo' },
                { path: 'product', select: 'productName' }
              ]
            },
            { path: 'artWorkDetails.productId', select: 'productName' }
          ]
        },
        {
          path: 'jobCardNos',
          populate: [
            {
              path: 'artWorkDetails.artWorkId',
              populate: [
                { path: 'salesOrderBookingId', select: 'referenceId sobNo' },
                { path: 'product', select: 'productName' }
              ]
            },
            { path: 'artWorkDetails.productId', select: 'productName' }
          ]
        },
        {
          path: 'selectedEmbossIds',
          populate: [
            {
              path: 'artWorkId',
              populate: [
                { path: 'salesOrderBookingId', select: 'referenceId sobNo' },
                { path: 'product', select: 'productName' }
              ]
            },
            'productId',
            {
              path: 'jobCardNo',
              populate: [
                {
                  path: 'artWorkDetails.artWorkId',
                  populate: [
                    { path: 'salesOrderBookingId', select: 'referenceId sobNo' },
                    { path: 'product', select: 'productName' }
                  ]
                },
                { path: 'artWorkDetails.productId', select: 'productName' }
              ]
            },
            {
              path: 'jobCardNos',
              populate: [
                {
                  path: 'artWorkDetails.artWorkId',
                  populate: [
                    { path: 'salesOrderBookingId', select: 'referenceId sobNo' },
                    { path: 'product', select: 'productName' }
                  ]
                },
                { path: 'artWorkDetails.productId', select: 'productName' }
              ]
            },
          ]
        },
        'productId',
        'vendorId',
        'designerId',
        'userId',
        'createdBy',
      ],
    });
  }

  async create(data, userId = null) {
    const targetEmbossIds = data.selectedEmbossIds || [];
    const targetJcIds = [];
    if (data.jobCardNo) targetJcIds.push(data.jobCardNo);
    if (data.jobCardNos && Array.isArray(data.jobCardNos)) {
      data.jobCardNos.forEach((id) => {
        const val = typeof id === "object" ? id?._id : id;
        if (val) targetJcIds.push(val);
      });
    }

    if (targetEmbossIds.length > 0) {
      const primaryId = targetEmbossIds[0];
      const secondaryIds = targetEmbossIds.slice(1);
      await Emboss.findByIdAndUpdate(primaryId, { $set: { embossStatus: data.embossStatus || "draft" } });
      if (secondaryIds.length > 0) {
        await Emboss.updateMany(
          { _id: { $in: secondaryIds }, status: { $ne: STATUS.DELETED } },
          { $set: { embossStatus: "draft_child" } }
        );
      }
    } else if (targetJcIds.length > 0) {
      const uniqueJcIds = [...new Set(targetJcIds.map(String))];
      await Emboss.updateMany(
        { jobCardNo: { $in: uniqueJcIds }, status: { $ne: STATUS.DELETED } },
        { $set: { embossStatus: data.embossStatus || "draft" } }
      );
    }

    if (data.items && Array.isArray(data.items) && data.items.length > 0 && data.items[0]) {
      const item0 = data.items[0];
      if (item0.upsEmboss !== undefined && item0.upsEmboss !== "") data.upsEmboss = item0.upsEmboss;
      if (item0.ups !== undefined && item0.ups !== "") data.ups = item0.ups;
      if (item0.embossType !== undefined && Array.isArray(item0.embossType) && item0.embossType.length > 0) data.embossType = item0.embossType;
      if (item0.reference !== undefined && item0.reference !== "") data.reference = item0.reference;
    }

    if (!mongoose.Types.ObjectId.isValid(data.jobCardNo)) delete data.jobCardNo;
    if (!mongoose.Types.ObjectId.isValid(data.artWorkId)) delete data.artWorkId;
    if (!mongoose.Types.ObjectId.isValid(data.productId)) delete data.productId;
    if (!mongoose.Types.ObjectId.isValid(data.vendorId)) delete data.vendorId;
    if (!mongoose.Types.ObjectId.isValid(data.designerId)) delete data.designerId;
    if (!mongoose.Types.ObjectId.isValid(data.userId)) delete data.userId;
    if (mongoose.Types.ObjectId.isValid(data.designerName) && !data.designerId) {
      data.designerId = data.designerName;
    }
    if (data.designerId && mongoose.Types.ObjectId.isValid(data.designerId) && (!data.designerName || mongoose.Types.ObjectId.isValid(data.designerName))) {
      try {
        const uDoc = await User.findById(data.designerId).select("name").lean();
        if (uDoc?.name) data.designerName = uDoc.name;
      } catch (_) {}
    }

    const mainRecord = await super.create(data, userId);
    const mainId = mainRecord?._id || mainRecord?.id;

    if (mainId && data.items && Array.isArray(data.items) && data.items.length > 0) {
      const allSelectedIds = [mainId];

      for (let i = 0; i < data.items.length; i++) {
        const item = data.items[i];
        const effectiveRef = item.reference || item.referenceId || data.reference || data.referenceId || "";
        const effectiveUps = item.ups || item.upsEmboss || data.ups || data.upsEmboss || "";

        if (i === 0) {
          const updateObj = {};
          if (effectiveRef) updateObj.reference = effectiveRef;
          if (effectiveRef) updateObj.referenceId = effectiveRef;
          if (effectiveUps) updateObj.ups = effectiveUps;
          if (effectiveUps) updateObj.upsEmboss = effectiveUps;
          if (item.embossType !== undefined) updateObj.embossType = item.embossType;
          if (Object.keys(updateObj).length > 0) {
            await Emboss.findByIdAndUpdate(mainId, { $set: updateObj });
          }
        } else {
          let childId = null;
          if (item._id && mongoose.Types.ObjectId.isValid(item._id)) {
            const exists = await Emboss.exists({ _id: item._id });
            if (exists) childId = item._id;
          }

          if (childId) {
            const updateObj = { embossStatus: "draft_child" };
            if (effectiveRef) updateObj.reference = effectiveRef;
            if (effectiveRef) updateObj.referenceId = effectiveRef;
            if (effectiveUps) updateObj.ups = effectiveUps;
            if (effectiveUps) updateObj.upsEmboss = effectiveUps;
            if (item.embossType !== undefined) updateObj.embossType = item.embossType;
            await Emboss.findByIdAndUpdate(childId, { $set: updateObj }, { skipAudit: true });
            allSelectedIds.push(childId);
          } else {
            const childDoc = new Emboss({
              ...data,
              jobCardNo: item.jobCardNo || data.jobCardNo,
              artWorkId: item.artWorkId || data.artWorkId,
              productId: item.productId || data.productId,
              pendingJobCardNo: item.pendingJobCardNo || data.pendingJobCardNo || (typeof item.jobCardNo === "string" && !mongoose.Types.ObjectId.isValid(item.jobCardNo) ? item.jobCardNo : undefined),
              productName: item.productName || data.productName,
              sobNo: item.sobNo || data.sobNo,
              ups: effectiveUps,
              upsEmboss: effectiveUps,
              reference: effectiveRef,
              referenceId: effectiveRef,
              embossType: item.embossType || data.embossType,
              embossStatus: "draft_child",
              status: data.status || 1,
            });
            await childDoc.save({ skipAudit: true });
            allSelectedIds.push(childDoc._id);
          }
        }
      }

      await Emboss.findByIdAndUpdate(mainId, {
        $set: {
          selectedEmbossIds: allSelectedIds,
          secondaryEmbossIds: allSelectedIds.slice(1),
        },
      }, { skipAudit: true });
    }

    return mainRecord;
  }

  async update(id, data, userId = null) {
    if (!id || !mongoose.Types.ObjectId.isValid(id)) {
      throw ApiError.notFound("Emboss not found");
    }
    if (!mongoose.Types.ObjectId.isValid(data.jobCardNo)) delete data.jobCardNo;
    if (!mongoose.Types.ObjectId.isValid(data.artWorkId)) delete data.artWorkId;
    if (!mongoose.Types.ObjectId.isValid(data.productId)) delete data.productId;
    if (!mongoose.Types.ObjectId.isValid(data.vendorId)) delete data.vendorId;
    if (!mongoose.Types.ObjectId.isValid(data.designerId)) delete data.designerId;
    if (!mongoose.Types.ObjectId.isValid(data.userId)) delete data.userId;
    if (mongoose.Types.ObjectId.isValid(data.designerName) && !data.designerId) {
      data.designerId = data.designerName;
    }
    if (data.designerId && mongoose.Types.ObjectId.isValid(data.designerId) && (!data.designerName || mongoose.Types.ObjectId.isValid(data.designerName))) {
      try {
        const uDoc = await User.findById(data.designerId).select("name").lean();
        if (uDoc?.name) data.designerName = uDoc.name;
      } catch (_) {}
    }
    if (data.plateRequirements === null || data.plateRequirements === undefined || data.plateRequirements === "") delete data.plateRequirements;
    if (data.plateFileUrl === null || data.plateFileUrl === undefined || data.plateFileUrl === "") delete data.plateFileUrl;
    if (data.embossImage === null || data.embossImage === undefined || data.embossImage === "") delete data.embossImage;
    if (data.items && Array.isArray(data.items) && data.items.length > 0 && data.items[0]) {
      const item0 = data.items[0];
      if (item0.upsEmboss !== undefined && item0.upsEmboss !== "") data.upsEmboss = item0.upsEmboss;
      if (item0.ups !== undefined && item0.ups !== "") data.ups = item0.ups;
      if (item0.embossType !== undefined && Array.isArray(item0.embossType) && item0.embossType.length > 0) data.embossType = item0.embossType;
      if (item0.reference !== undefined && item0.reference !== "") data.reference = item0.reference;
    }

    if (data.status === 3 || data.status === '3') {
      const emboss = await Emboss.findById(id);
      if (emboss && (emboss.embossStatus === 'draft' || emboss.embossStatus === 'draft_child')) {
        const targetIds = [id];
        if (emboss.secondaryEmbossIds && Array.isArray(emboss.secondaryEmbossIds)) {
          emboss.secondaryEmbossIds.forEach((sId) => targetIds.push(sId));
        }
        if (emboss.selectedEmbossIds && Array.isArray(emboss.selectedEmbossIds)) {
          emboss.selectedEmbossIds.forEach((sId) => targetIds.push(sId));
        }

        const cancelReason = data.cancelReason || data.reason || 'Draft cancelled';

        await Emboss.updateMany(
          { _id: { $in: targetIds } },
          {
            $set: {
              embossStatus: "pending",
              status: 1,
              plateLogs: [],
              sendPlate: "No",
              emailRecipients: {},
              selectedEmbossIds: [],
              secondaryEmbossIds: [],
              cancelReason: cancelReason,
              reference: null,
              mode: "new",
              vendorId: null,
              plateFileUrl: null,
              plateSize: null,
              plateRequirements: null,
              notes: "",
              extraNotes: "",
              comments: "",
              ups: null,
              upsEmboss: null,
              plateStatus: "Not Sent"
            }
          }
        );

        await createDraftCancelAuditLog(emboss, cancelReason, userId, 'Emboss');

        logger.info('Emboss draft entry reverted to pending via cancel', { id, userId });
        return Emboss.findById(id);
      }
    }

    if (data.items && Array.isArray(data.items) && data.items.length > 0) {
      const mainRecord = await Emboss.findById(id);
      let selectedIds = mainRecord?.selectedEmbossIds && Array.isArray(mainRecord.selectedEmbossIds) ? [...mainRecord.selectedEmbossIds] : [];

      for (let i = 0; i < data.items.length; i++) {
        const item = data.items[i];
        let targetId = i === 0 ? id : null;

        if (!targetId && item._id && mongoose.Types.ObjectId.isValid(item._id)) {
          const exists = await Emboss.exists({ _id: item._id });
          if (exists) targetId = item._id;
        }

        if (!targetId && selectedIds.length > i && selectedIds[i]) {
          targetId = selectedIds[i];
        }

        const itemUpsVal = item.upsEmboss !== undefined && item.upsEmboss !== "" ? item.upsEmboss : (item.ups !== undefined && item.ups !== "" ? item.ups : (data.upsEmboss || data.ups || ""));
        const itemRefVal = item.reference || item.referenceId || data.reference || "";

        if (targetId) {
          if (String(targetId) === String(id)) {
            continue;
          }
          const updateObj = {};
          if (item.embossType) updateObj.embossType = item.embossType;
          if (itemUpsVal !== undefined) {
            updateObj.ups = itemUpsVal;
            updateObj.upsEmboss = itemUpsVal;
          }
          if (itemRefVal !== undefined) {
            updateObj.reference = itemRefVal;
            updateObj.referenceId = itemRefVal;
          }
          if (data.mode) {
            updateObj.mode = data.mode;
          }
          if (data.vendorId) updateObj.vendorId = data.vendorId;
          if (data.vendorName) updateObj.vendorName = data.vendorName;
          if (data.designerName) updateObj.designerName = data.designerName;
          if (Object.keys(updateObj).length > 0) {
            await Emboss.findByIdAndUpdate(targetId, { $set: updateObj }, { skipAudit: true });
          }
        } else {
          const jcIdVal = (item.jobCardNo && mongoose.Types.ObjectId.isValid(item.jobCardNo))
            ? item.jobCardNo
            : (data.jobCardNo && mongoose.Types.ObjectId.isValid(data.jobCardNo) ? data.jobCardNo : mainRecord?.jobCardNo);
          const artIdVal = (item.artWorkId && mongoose.Types.ObjectId.isValid(item.artWorkId))
            ? item.artWorkId
            : (data.artWorkId && mongoose.Types.ObjectId.isValid(data.artWorkId) ? data.artWorkId : mainRecord?.artWorkId);
          const prodIdVal = (item.productId && mongoose.Types.ObjectId.isValid(item.productId))
            ? item.productId
            : (data.productId && mongoose.Types.ObjectId.isValid(data.productId) ? data.productId : mainRecord?.productId);

          const childDoc = new Emboss({
            ...data,
            _id: undefined,
            jobCardNo: jcIdVal,
            artWorkId: artIdVal,
            productId: prodIdVal,
            pendingJobCardNo: item.pendingJobCardNo || data.pendingJobCardNo || (typeof item.jobCardNo === "string" && !mongoose.Types.ObjectId.isValid(item.jobCardNo) ? item.jobCardNo : undefined),
            productName: item.productName || data.productName,
            sobNo: item.sobNo || data.sobNo,
            ups: itemUpsVal,
            upsEmboss: itemUpsVal,
            reference: itemRefVal,
            referenceId: itemRefVal,
            embossType: item.embossType || data.embossType,
            vendorId: data.vendorId || mainRecord?.vendorId,
            vendorName: data.vendorName || mainRecord?.vendorName,
            designerName: data.designerName || mainRecord?.designerName,
            embossStatus: data.embossStatus ? `${data.embossStatus}_child` : "complete_child",
            status: data.status || 1,
          });
          await childDoc.save({ skipAudit: true });
          selectedIds.push(childDoc._id);
        }
      }

      if (selectedIds.length > 0) {
        const normSelected = [...new Set(selectedIds.map((sId) => String(sId)))];
        data.selectedEmbossIds = normSelected;
        data.secondaryEmbossIds = normSelected.filter((sId) => String(sId) !== String(id));
      }
    }

    const siblingSyncObj = {};
    if (data.vendorId) siblingSyncObj.vendorId = data.vendorId;
    if (data.vendorName) siblingSyncObj.vendorName = data.vendorName;
    if (data.designerName) siblingSyncObj.designerName = data.designerName;

    if (Object.keys(siblingSyncObj).length > 0) {
      const mainRecord = await Emboss.findById(id);
      const allSiblingIds = [];
      if (Array.isArray(mainRecord?.secondaryEmbossIds)) {
        mainRecord.secondaryEmbossIds.forEach((cId) => allSiblingIds.push(cId));
      }
      if (Array.isArray(mainRecord?.selectedEmbossIds)) {
        mainRecord.selectedEmbossIds.forEach((cId) => allSiblingIds.push(cId));
      }
      const validSiblingIds = allSiblingIds.filter((cId) => String(cId) !== String(id));
      if (validSiblingIds.length > 0) {
        await Emboss.updateMany(
          { _id: { $in: validSiblingIds } },
          { $set: siblingSyncObj },
          { skipAudit: true }
        );
      }
    }

    if (data.embossStatus) {
      const targetEmbossStatus = String(data.embossStatus).toLowerCase().trim();
      if (targetEmbossStatus === "complete" || targetEmbossStatus === "completed") {
        const mainRecord = await Emboss.findById(id);
        const childIds = [];
        if (Array.isArray(mainRecord?.secondaryEmbossIds)) {
          mainRecord.secondaryEmbossIds.forEach((cId) => childIds.push(cId));
        }
        if (Array.isArray(mainRecord?.selectedEmbossIds)) {
          mainRecord.selectedEmbossIds.forEach((cId) => childIds.push(cId));
        }
        const validChildIds = childIds.filter((cId) => String(cId) !== String(id));
        if (validChildIds.length > 0) {
          await Emboss.updateMany(
            { _id: { $in: validChildIds } },
            { $set: { embossStatus: "complete_child" } },
            { skipAudit: true }
          );
        }
      }
    }

    return super.update(id, data, userId);
  }

  /**
   * Soft delete Emboss and reset JobSheet flag
   */
  async delete(id, userId = null, reason = 'No reason provided') {
    const emboss = await Emboss.findById(id);
    if (!emboss) {
      throw ApiError.notFound('Emboss not found');
    }

    if (emboss.embossStatus === 'draft') {
      const targetIds = [id];
      if (emboss.secondaryEmbossIds && Array.isArray(emboss.secondaryEmbossIds)) {
        emboss.secondaryEmbossIds.forEach((sId) => targetIds.push(sId));
      }
      if (emboss.selectedEmbossIds && Array.isArray(emboss.selectedEmbossIds)) {
        emboss.selectedEmbossIds.forEach((sId) => targetIds.push(sId));
      }

      await Emboss.updateMany(
        { _id: { $in: targetIds } },
        {
          $set: {
            embossStatus: "pending",
            status: 1,
            plateLogs: [],
            sendPlate: "No",
            emailRecipients: {},
            selectedEmbossIds: [],
            secondaryEmbossIds: [],
            reference: null,
            mode: "new",
            vendorId: null,
            plateFileUrl: null,
            plateSize: null,
            plateRequirements: null,
            notes: "",
            extraNotes: "",
            comments: "",
            ups: null,
            upsEmboss: null,
            plateStatus: "Not Sent"
          }
        }
      );

      await createDraftCancelAuditLog(emboss, reason, userId, 'Emboss');

      logger.info('Emboss draft entry reverted to pending', { id, userId });
      return emboss;
    }

    if (emboss && (emboss.embossStatus === 'complete' || emboss.embossStatus === 'completed' || emboss.embossStatus === 'sent' || emboss.embossStatus === 'complete_child')) {
      throw ApiError.badRequest('Completed or sent Emboss records cannot be cancelled.');
    }

    // Soft delete if non-draft
    const query = Emboss.findByIdAndUpdate(
      id,
      { status: STATUS.DELETED, updatedBy: userId },
      { new: true, context: { reason, userId } }
    );
    query._context = { reason, userId };
    const deletedEmboss = await query;

    logger.info('Emboss deleted', { id, userId, reason });
    return deletedEmboss;
  }

  /**
   * Cancel a pending Emboss record
   */
  async cancelPending(id, userId, reason) {
    const emboss = await Emboss.findById(id);
    if (!emboss) {
      throw ApiError.notFound('Emboss not found');
    }

    if (emboss.embossStatus !== 'pending') {
      throw ApiError.badRequest('Only pending emboss records can be cancelled this way');
    }

    const updated = await Emboss.findByIdAndUpdate(
      id,
      {
        status: 3, // 3 means cancelled
        embossStatus: 'cancelled',
        cancelReason: reason,
        updatedBy: userId
      },
      { new: true, context: { reason, userId, action: 'CANCEL', isCancel: true } }
    );

    logger.info('Emboss pending task cancelled', { id, userId, reason });
    return updated;
  }

  /**
   * Find Emboss by ArtWork
   */
  async findByArtWork(artWorkId) {
    return Emboss.find({
      artWorkId,
      status: { $ne: STATUS.DELETED },
    }).populate(this.options.defaultPopulate);
  }

  /**
   * Find Emboss by JobSheet
   */
  async findByJobSheet(jobCardNo) {
    return Emboss.find({
      jobCardNo,
      status: { $ne: STATUS.DELETED },
    }).populate(this.options.defaultPopulate);
  }

  // ==========================================================
  // Send Plate to Vendor Workflow
  // ==========================================================

  async sendPlate(id, payload, userId) {
    const item = await Emboss.findById(id)
      .populate("vendorId")
      .populate("productId")
      .populate({
        path: "jobCardNo",
        populate: [
          { path: "artWork", populate: { path: "product" } },
          { path: "artWorkDetails.productId" },
        ],
      });
    if (!item) throw ApiError.notFound("Emboss not found");

    const { emailRecipients, plateFileUrl, plateRequirements, vendorName, designerName } = payload;
    
    if (plateFileUrl) {
      await validateGoogleDriveFile(plateFileUrl);
    }
    
    const targetVendor = payload.vendorId || payload.vendorName || vendorName;
    if (targetVendor) {
      const isObjId = typeof targetVendor === "string" ? /^[a-f\d]{24}$/i.test(targetVendor.trim()) : (targetVendor && targetVendor._id);
      const vId = isObjId ? (typeof targetVendor === "object" ? targetVendor._id : String(targetVendor).trim()) : null;
      if (vId) {
        item.vendorId = vId;
        const Vendor = require('../../master/models/vendor.model');
        try {
          const vDoc = await Vendor.findById(vId);
          if (vDoc) item.vendorName = vDoc.vendorName;
        } catch (e) {}
      } else {
        item.vendorName = String(targetVendor);
      }
      await item.save();
      if (vId) {
        await item.populate("vendorId");
      }
    }
    
    if (designerName) {
      item.designerName = designerName;
    }
    const { verifyEmailDeliverability } = require('../../../core/utils/emailVerifier');
    const errors = [];
    const failedVendor = { val: false };
    const failedManual = { val: false };

    const vendorEmail = (payload.vendorEmail && typeof payload.vendorEmail === "string" && payload.vendorEmail.trim() !== "")
      ? payload.vendorEmail.trim()
      : (item.vendorId
        ? (item.vendorId.vendorEmail || item.vendorId.email || item.vendorId.concernPersonEmail)
        : null);

    if (emailRecipients?.sendToVendor) {
      if (!vendorEmail) {
        errors.push("Vendor email address not found. Email could not be delivered.");
        failedVendor.val = true;
      } else {
        try {
          await verifyEmailDeliverability(vendorEmail);
        } catch (err) {
          errors.push("Vendor email address is invalid or undeliverable. Email could not be delivered.");
          failedVendor.val = true;
        }
      }
    }

    if (emailRecipients?.sendToManual) {
      const manualCc = emailRecipients?.manualEmail;
      if (!manualCc) {
        errors.push("CC email address not found. Email could not be delivered.");
        failedManual.val = true;
      } else {
        try {
          await verifyEmailDeliverability(manualCc);
        } catch (err) {
          errors.push("CC email address is invalid or undeliverable. Email could not be delivered.");
          failedManual.val = true;
        }
      }
    }

    let recipientEmails = [];

    if (emailRecipients.sendToVendor && vendorEmail && !failedVendor.val) {
      recipientEmails.push(vendorEmail);
    }
    if (emailRecipients.sendToManual && emailRecipients.manualEmail && !failedManual.val) {
      recipientEmails.push(emailRecipients.manualEmail.trim());
    }

    if (!plateFileUrl) {
      throw ApiError.badRequest("Please provide a Google Drive link for the plate file (.cdr or .pdf).");
    }

    const plateToken = crypto.randomBytes(24).toString("hex");
    const plateMessageId = `<emboss-${id}-${Date.now()}@parthoffset.com>`;

    let envUrl = process.env.PUBLIC_API_BASE_URL 
      || process.env.API_PUBLIC_URL 
      || process.env.BACKEND_PUBLIC_URL 
      || process.env.VITE_SERVER_URL;

    if (envUrl) {
      envUrl = envUrl.replace(/\/admin\/?$/, '').replace(/\/$/, '');
    }

    let baseUrl;
    if (process.env.NODE_ENV === 'production') {
      baseUrl = (envUrl && !envUrl.includes('localhost') && !envUrl.includes('127.0.0.1') && !envUrl.includes('erpuatapi'))
        ? envUrl
        : 'https://erpapi.parthoffset.shridaay.com';
    } else if (process.env.VITE_ENV === 'local' || process.env.NODE_ENV === 'local' || process.env.IS_LOCAL_DEV === 'true') {
      baseUrl = envUrl || `http://localhost:${process.env.PORT || 4004}`;
    } else if (envUrl && !envUrl.includes('localhost') && !envUrl.includes('127.0.0.1')) {
      baseUrl = envUrl;
    } else {
      baseUrl = 'https://erpuatapi.parthoffset.shridaay.com';
    }

    const trackingLink = `${baseUrl}/emboss/download/${id}/${plateToken}`;

    const vendorDisplayName = item.vendorId?.vendorName || item.vendorName || "Vendor";
    const artWorkDetail = item.jobCardNo?.artWorkDetails?.find(
      (aw) => aw.artWorkId?.toString() === item.artWorkId?.toString()
    ) || item.jobCardNo?.artWorkDetails?.[0];
    const productName =
      artWorkDetail?.productName ||
      artWorkDetail?.productId?.productName ||
      item.productId?.productName ||
      item.reference ||
      "Product";
    const rawSob = artWorkDetail?.sobNo || [...new Set(item.jobCardNo?.artWorkDetails?.map(aw => aw.sobNo).filter(Boolean))].join(', ');
    const sobNumber = String(rawSob).replace(/SOB-/gi, "").trim();
    const sobText = sobNumber ? ` - SOB ID - ${sobNumber}` : "";

    const formattedRequirements = plateRequirements
      ? String(plateRequirements).replace(/\r?\n/g, "<br/>")
      : "";

    const html = `
      <p>Dear ${vendorDisplayName},</p>
      <p>Please find the Emboss details for ${productName}${sobText}.</p>
      ${plateRequirements ? `<p style="white-space: pre-wrap; margin: 10px 0;"><b>Requirements:</b><br/>${formattedRequirements}</p>` : ""}
      <p><b>File Link:</b> <a href="${trackingLink}" target="_blank">${plateFileUrl}</a></p>
      <p>Regards,<br/>Parthoffset Team</p>
    `;

    if (recipientEmails.length > 0) {
      try {
        await sendEmail({
          to: recipientEmails,
          subject: `Emboss Details - ${productName}${sobText}`,
          html,
          messageId: plateMessageId,
        });
      } catch (err) {
        logger.error(`Failed to send Plate email to vendor in sendPlate`, { id, error: err.message });
      }
    }

    item.plateStatus = "Sent to Vendor";
    item.sendPlate = "Yes";
    item.plateFileUrl = plateFileUrl;
    item.plateRequirements = plateRequirements;
    if (payload.embossImage !== undefined) {
      item.embossImage = payload.embossImage;
    }
    item.emailRecipients = emailRecipients;
    if (payload.mode && payload.mode !== "auto") {
      item.mode = payload.mode;
    }

    item.plateToken = plateToken;
    item.plateMessageId = plateMessageId;

    const user = await User.findById(userId);

    if (errors.length > 0) {
      item.plateLogs.push({
        action: "Email Delivery Failure",
        performedBy: userId,
        performedByName: user ? user.name : "System",
        performedByRole: user ? user.role : "System",
        comments: errors.join(" "),
        fileUrl: plateFileUrl,
        token: plateToken,
      });
    }

    if (recipientEmails.length > 0) {
      const commentsStr = plateRequirements || "Plate details sent to recipient(s)";
      const recentDuplicate = (item.plateLogs || []).find((l) => {
        if (l.action !== "Sent to Vendor") return false;
        if ((l.comments || "") !== commentsStr) return false;
        const timeDiff = l.timestamp ? Math.abs(Date.now() - new Date(l.timestamp).getTime()) : 0;
        return timeDiff < 300000;
      });
      if (!recentDuplicate) {
        item.plateLogs.push({
          action: "Sent to Vendor",
          performedBy: userId,
          performedByName: user ? user.name : "System",
          performedByRole: user ? user.role : "System",
          comments: commentsStr,
          fileUrl: plateFileUrl,
          token: plateToken,
        });
      }
    }

    item.updatedBy = userId;
    await item.save();
    await item.populate(this.options.defaultPopulate);

    return item;
  }

  async trackPlateView(id, token) {
    let item = null;
    if (id && mongoose.Types.ObjectId.isValid(id)) {
      item = await Emboss.findById(id);
    }
    if (!item && token) {
      item = await Emboss.findOne({ plateToken: token });
    }
    if (!item) throw ApiError.notFound("Emboss not found");

    let fileUrl = null;
    let isCurrentToken = false;

    if (item.plateToken === token && item.plateFileUrl) {
      fileUrl = item.plateFileUrl;
      isCurrentToken = true;
    } else {
      // Look up in logs
      const logEntry = item.plateLogs?.find((l) => l.token === token);
      if (logEntry && logEntry.fileUrl) {
        fileUrl = logEntry.fileUrl;
      }
      
      // If not resolved from specific token log, fallback to current token if it matches
      if (!fileUrl && item.plateToken === token) {
        fileUrl = item.plateFileUrl;
        isCurrentToken = true;
      }

      // If still not resolved, find the most recent non-empty fileUrl in the logs
      if (!fileUrl) {
        const latestFileLog = [...(item.plateLogs || [])]
          .reverse()
          .find((l) => l.fileUrl && l.fileUrl.trim() !== "");
        if (latestFileLog) {
          fileUrl = latestFileLog.fileUrl;
        }
      }

      // Final fallback to the latest plateFileUrl (backwards compatibility)
      if (!fileUrl) {
        fileUrl = item.plateFileUrl;
      }
    }

    if (!fileUrl) {
      throw ApiError.notFound("File URL not found.");
    }

    if (isCurrentToken && item.plateStatus !== "Viewed") {
      item.plateStatus = "Viewed";
      item.plateLogs.push({
        action: "Viewed by Vendor",
        timestamp: new Date(),
        performedByName: "Vendor",
        performedByRole: "Vendor",
      });
      await item.save();
    } else {
      item.plateLogs.push({
        action: "Viewed by Vendor",
        timestamp: new Date(),
        performedByName: "Vendor",
        performedByRole: "Vendor",
      });
      await item.save();
    }

    return fileUrl;
  }

  /**
   * Cancel a pending Emboss record
   */
  async cancelPending(id, userId, reason) {
    const emboss = await Emboss.findById(id);
    if (!emboss) {
      throw ApiError.notFound('Emboss not found');
    }

    const isPending = !emboss.embossStatus || emboss.embossStatus === 'pending';
    if (!isPending) {
      throw ApiError.badRequest('Only pending emboss can be cancelled this way');
    }

    const updated = await Emboss.findByIdAndUpdate(
      id,
      {
        status: 3, // 3 means cancelled
        embossStatus: 'cancelled',
        cancelReason: reason,
        updatedBy: userId
      },
      { new: true, context: { reason, userId, action: 'CANCEL', isCancel: true } }
    );

    logger.info('Emboss pending task cancelled', { id, userId, reason });
    return updated;
  }
}

module.exports = new EmbossService();
