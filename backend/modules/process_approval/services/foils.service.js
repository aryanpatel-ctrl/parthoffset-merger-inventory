// foils.service.js //

const mongoose = require("mongoose");
const BaseService = require('../../../core/services').BaseService;
const Foils = require('../models').Foils;
const JobSheetPreparation = require('../../production/models').JobSheetPreparation;
const ApiError = require('../../../core/utils/ApiError');
const logger = require('../../../core/utils/logger');
const { createDraftCancelAuditLog } = require('../utils/draftCancelAudit');
const { STATUS } = require('../../../core/config/constants');
const crypto = require("crypto");
const { sendEmail } = require("../../../core/utils/emailservice");
const User = require("../../../core/models/user.model");
const axios = require('axios');

async function validateGoogleDriveFile(url, moduleName = "Foils") {
  if (!url) return;
  const match = url.match(/\/d\/([a-zA-Z0-9-_]+)/) || url.match(/[?&]id=([a-zA-Z0-9-_]+)/);
  if (!match) {
    const cleanUrl = url.toLowerCase().split('?')[0];
    if (!cleanUrl.endsWith('.cdr') && !cleanUrl.endsWith('.pdf')) {
      throw ApiError.badRequest(`Only CDR (.cdr) or PDF (.pdf) files are allowed for ${moduleName}. Please provide a CDR or PDF file.`);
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
        throw ApiError.badRequest(`Only CDR (.cdr) or PDF (.pdf) files are allowed for ${moduleName}. Please provide a Google Drive link to a CDR or PDF file.`);
      }
    }
  } catch (error) {
    if (error.statusCode === 400 || (error.message && (error.message.includes("Only CDR (.cdr)") || error.message.includes("Only CDR (.cdr) or PDF (.pdf)")))) {
      throw error;
    }
    logger.warn("Could not retrieve Google Drive file info for validation: " + error.message);
  }
}

class FoilsService extends BaseService {
  constructor() {
    super(Foils, 'Foils', {
      // Deleted tab: deleted rows can be listed and opened (read-only), as before the merge
      showDeleted: true,
      searchFields: [
        'reference',
        'designerName',
        'foilsColorFront',
        'foilsColorBack'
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
          path: 'selectedFoilIds',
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
        'vendorName',
        'userId',
        'createdBy',
      ],
    });
  }

  async create(data, userId = null) {
    const normalizeBoolString = (val) => {
      if (val === true || val === 'true' || String(val).toLowerCase() === 'yes') return 'Yes';
      return '';
    };

    if (data.foilsFront !== undefined) data.foilsFront = normalizeBoolString(data.foilsFront);
    if (data.foilsBack !== undefined) data.foilsBack = normalizeBoolString(data.foilsBack);

    if (data.items && Array.isArray(data.items)) {
      data.items = data.items.map(item => {
        if (item) {
          if (item.foilsFront !== undefined) item.foilsFront = normalizeBoolString(item.foilsFront);
          if (item.foilsBack !== undefined) item.foilsBack = normalizeBoolString(item.foilsBack);
        }
        return item;
      });
    }

    const targetFoilIds = data.selectedFoilIds || [];
    const targetJcIds = [];
    if (data.jobCardNo) targetJcIds.push(data.jobCardNo);
    if (data.jobCardNos && Array.isArray(data.jobCardNos)) {
      data.jobCardNos.forEach((id) => {
        const val = typeof id === "object" ? id?._id : id;
        if (val) targetJcIds.push(val);
      });
    }

    if (targetFoilIds.length > 0) {
      const primaryId = targetFoilIds[0];
      const secondaryIds = targetFoilIds.slice(1);
      await Foils.findByIdAndUpdate(primaryId, { $set: { foilsStatus: data.foilsStatus || "draft" } }, { skipAudit: true });
      if (secondaryIds.length > 0) {
        await Foils.updateMany(
          { _id: { $in: secondaryIds }, status: { $ne: STATUS.DELETED } },
          { $set: { foilsStatus: "draft_child" } }
        );
      }
    } else if (targetJcIds.length > 0) {
      const uniqueJcIds = [...new Set(targetJcIds.map(String))];
      await Foils.updateMany(
        { jobCardNo: { $in: uniqueJcIds }, status: { $ne: STATUS.DELETED } },
        { $set: { foilsStatus: data.foilsStatus || "draft" } }
      );
    }

    if (data.items && Array.isArray(data.items) && data.items.length > 0 && data.items[0]) {
      const item0 = data.items[0];
      if (item0.upsFoilsFront !== undefined && item0.upsFoilsFront !== "") data.upsFoilsFront = item0.upsFoilsFront;
      if (item0.upsFoilsBack !== undefined && item0.upsFoilsBack !== "") data.upsFoilsBack = item0.upsFoilsBack;
      if (item0.ups !== undefined && item0.ups !== "") data.ups = item0.ups;
      if (item0.foilType !== undefined && item0.foilType !== "") data.foilType = item0.foilType;
      if (item0.foilsFront !== undefined && item0.foilsFront !== "") data.foilsFront = item0.foilsFront;
      if (item0.foilsBack !== undefined && item0.foilsBack !== "") data.foilsBack = item0.foilsBack;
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
    if (mongoose.Types.ObjectId.isValid(data.vendorName) && !data.vendorId) {
      data.vendorId = data.vendorName;
    }

    const mainRecord = await super.create(data, userId);
    const mainId = mainRecord?._id || mainRecord?.id;

    if (mainId && data.items && Array.isArray(data.items) && data.items.length > 0) {
      const allSelectedIds = [mainId];

      for (let i = 0; i < data.items.length; i++) {
        const item = data.items[i];
        const effectiveRef = item.reference || item.referenceFront || item.referenceBack || item.referenceId || data.reference || data.referenceFront || data.referenceBack || data.referenceId || "";
        const effectiveRefFront = item.referenceFront || item.reference || data.referenceFront || data.reference || effectiveRef;
        const effectiveRefBack = item.referenceBack || item.reference || data.referenceBack || data.reference || effectiveRef;
        const effectiveUps = item.ups || item.upsFoilsFront || item.upsFoilsBack || data.ups || data.upsFoilsFront || data.upsFoilsBack || "";

        if (i === 0) {
          const updateObj = {};
          if (effectiveRef) updateObj.reference = effectiveRef;
          if (effectiveRefFront) updateObj.referenceFront = effectiveRefFront;
          if (effectiveRefBack) updateObj.referenceBack = effectiveRefBack;
          if (effectiveRef) updateObj.referenceId = effectiveRef;
          if (effectiveUps) updateObj.ups = effectiveUps;
          if (effectiveUps) updateObj.upsFoilsFront = effectiveUps;
          if (effectiveUps) updateObj.upsFoilsBack = effectiveUps;
          if (Object.keys(updateObj).length > 0) {
            await Foils.findByIdAndUpdate(mainId, { $set: updateObj }, { skipAudit: true });
          }
        } else {
          let childId = null;
          if (item._id && mongoose.Types.ObjectId.isValid(item._id)) {
            const exists = await Foils.exists({ _id: item._id });
            if (exists) childId = item._id;
          }

          if (childId) {
            const updateObj = { foilsStatus: "draft_child" };
            if (effectiveRef) updateObj.reference = effectiveRef;
            if (effectiveRefFront) updateObj.referenceFront = effectiveRefFront;
            if (effectiveRefBack) updateObj.referenceBack = effectiveRefBack;
            if (effectiveRef) updateObj.referenceId = effectiveRef;
            if (effectiveUps) updateObj.ups = effectiveUps;
            if (effectiveUps) updateObj.upsFoilsFront = effectiveUps;
            if (effectiveUps) updateObj.upsFoilsBack = effectiveUps;
            await Foils.findByIdAndUpdate(childId, { $set: updateObj }, { skipAudit: true });
            allSelectedIds.push(childId);
          } else {
            const childDoc = new Foils({
              ...data,
              jobCardNo: item.jobCardNo || data.jobCardNo,
              artWorkId: item.artWorkId || data.artWorkId,
              productId: item.productId || data.productId,
              pendingJobCardNo: item.pendingJobCardNo || data.pendingJobCardNo || (typeof item.jobCardNo === "string" && !mongoose.Types.ObjectId.isValid(item.jobCardNo) ? item.jobCardNo : undefined),
              productName: item.productName || data.productName,
              sobNo: item.sobNo || data.sobNo,
              ups: effectiveUps,
              upsFoilsFront: effectiveUps,
              upsFoilsBack: effectiveUps,
              reference: effectiveRef,
              referenceFront: effectiveRefFront,
              referenceBack: effectiveRefBack,
              referenceId: effectiveRef,
              foilType: item.foilType || data.foilType,
              foilsFront: item.foilsFront || data.foilsFront,
              foilsBack: item.foilsBack || data.foilsBack,
              foilsStatus: "draft_child",
              status: data.status || 1,
            });
            await childDoc.save({ skipAudit: true });
            allSelectedIds.push(childDoc._id);
          }
        }
      }

      await Foils.findByIdAndUpdate(mainId, {
        $set: {
          selectedFoilIds: allSelectedIds,
          secondaryFoilIds: allSelectedIds.slice(1),
        },
      }, { skipAudit: true });
    }

    return mainRecord;
  }

  async update(id, data, userId = null) {
    if (!id || !mongoose.Types.ObjectId.isValid(id)) {
      throw ApiError.notFound("Foils not found");
    }
    const normalizeBoolString = (val) => {
      if (val === true || val === 'true' || String(val).toLowerCase() === 'yes') return 'Yes';
      return '';
    };

    if (data.sendForBlockMaking !== undefined) {
      data.sendForBlockMaking = (data.sendForBlockMaking === true || data.sendForBlockMaking === 'true' || String(data.sendForBlockMaking).toLowerCase() === 'yes');
    }

    if (data.foilsColorFront || data.upsFoilsFront || data.ups) data.foilsFront = 'Yes';
    if (data.foilsColorBack || data.upsFoilsBack) data.foilsBack = 'Yes';

    if (data.foilsFront !== undefined) data.foilsFront = normalizeBoolString(data.foilsFront);
    if (data.foilsBack !== undefined) data.foilsBack = normalizeBoolString(data.foilsBack);

    if (data.items && Array.isArray(data.items)) {
      data.items = data.items.map(item => {
        if (item) {
          if (item.foilsFront !== undefined) item.foilsFront = normalizeBoolString(item.foilsFront);
          if (item.foilsBack !== undefined) item.foilsBack = normalizeBoolString(item.foilsBack);
        }
        return item;
      });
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
    if (mongoose.Types.ObjectId.isValid(data.vendorName) && !data.vendorId) {
      data.vendorId = data.vendorName;
    }
    if (data.foilsColorFront === null || data.foilsColorFront === undefined || data.foilsColorFront === "") delete data.foilsColorFront;
    if (data.foilsColorBack === null || data.foilsColorBack === undefined || data.foilsColorBack === "") delete data.foilsColorBack;
    if (data.plateRequirements === null || data.plateRequirements === undefined || data.plateRequirements === "") delete data.plateRequirements;
    if (data.plateFileUrl === null || data.plateFileUrl === undefined || data.plateFileUrl === "") delete data.plateFileUrl;
    if (data.foilsImage === null || data.foilsImage === undefined || data.foilsImage === "") delete data.foilsImage;
    if (data.items && Array.isArray(data.items) && data.items.length > 0 && data.items[0]) {
      const item0 = data.items[0];
      if (item0.upsFoilsFront !== undefined && item0.upsFoilsFront !== "") data.upsFoilsFront = item0.upsFoilsFront;
      if (item0.upsFoilsBack !== undefined && item0.upsFoilsBack !== "") data.upsFoilsBack = item0.upsFoilsBack;
      if (item0.ups !== undefined && item0.ups !== "") data.ups = item0.ups;
      if (item0.foilType !== undefined && item0.foilType !== "") data.foilType = item0.foilType;
      if (item0.foilsFront !== undefined && item0.foilsFront !== "") data.foilsFront = item0.foilsFront;
      if (item0.foilsBack !== undefined && item0.foilsBack !== "") data.foilsBack = item0.foilsBack;
      if (item0.reference !== undefined && item0.reference !== "") data.reference = item0.reference;
      if (item0.referenceFront !== undefined && item0.referenceFront !== "") data.referenceFront = item0.referenceFront;
      if (item0.referenceBack !== undefined && item0.referenceBack !== "") data.referenceBack = item0.referenceBack;
    }

    if (data.status === 3 || data.status === '3') {
      const foils = await Foils.findById(id);
      if (foils && (foils.foilsStatus === 'draft' || foils.foilsStatus === 'draft_child')) {
        const targetIds = [id];
        if (foils.secondaryFoilIds && Array.isArray(foils.secondaryFoilIds)) {
          foils.secondaryFoilIds.forEach((sId) => targetIds.push(sId));
        }
        if (foils.selectedFoilIds && Array.isArray(foils.selectedFoilIds)) {
          foils.selectedFoilIds.forEach((sId) => targetIds.push(sId));
        }

        const cancelReason = data.cancelReason || data.reason || 'Draft cancelled';

        await Foils.updateMany(
          { _id: { $in: targetIds } },
          {
            $set: {
              foilsStatus: "pending",
              status: 1,
              plateLogs: [],
              sendPlate: "No",
              emailRecipients: {},
              selectedFoilIds: [],
              secondaryFoilIds: [],
              cancelReason: cancelReason,
              reference: null,
              referenceId: null,
              referenceFront: null,
              referenceBack: null,
              modeFront: "new",
              modeBack: "new",
              vendorId: null,
              plateFileUrl: null,
              plateSize: null,
              notes: "",
              extraNotes: "",
              comments: "",
              ups: null,
              upsFoilsFront: null,
              upsFoilsBack: null,
              plateStatus: "Not Sent"
            }
          }
        );

        await createDraftCancelAuditLog(foils, cancelReason, userId, 'Foils');

        logger.info('Foils draft entry reverted to pending via cancel', { id, userId });
        return Foils.findById(id);
      }
    }

    if (data.items && Array.isArray(data.items) && data.items.length > 0) {
      const mainRecord = await Foils.findById(id);
      let selectedIds = mainRecord?.selectedFoilIds && Array.isArray(mainRecord.selectedFoilIds) ? [...mainRecord.selectedFoilIds] : [];

      for (let i = 0; i < data.items.length; i++) {
        const item = data.items[i];
        let targetId = i === 0 ? id : null;

        if (!targetId && item._id && mongoose.Types.ObjectId.isValid(item._id)) {
          const exists = await Foils.exists({ _id: item._id });
          if (exists) targetId = item._id;
        }

        if (!targetId && selectedIds.length > i && selectedIds[i]) {
          targetId = selectedIds[i];
        }

        const itemUpsVal = item.ups !== undefined && item.ups !== "" ? item.ups : (item.upsFoilsFront !== undefined && item.upsFoilsFront !== "" ? item.upsFoilsFront : (data.ups || ""));
        const itemRefVal = item.reference || item.referenceFront || data.reference || "";

        if (targetId) {
          if (String(targetId) === String(id)) {
            continue;
          }
          const updateObj = {};
          if (item.foilType) updateObj.foilType = item.foilType;
          if (item.foilsFront) updateObj.foilsFront = item.foilsFront;
          if (item.foilsBack) updateObj.foilsBack = item.foilsBack;
          if (itemUpsVal !== undefined) {
            updateObj.ups = itemUpsVal;
            updateObj.upsFoilsFront = itemUpsVal;
            updateObj.upsFoilsBack = itemUpsVal;
          }
          if (itemRefVal !== undefined) {
            updateObj.reference = itemRefVal;
            updateObj.referenceFront = itemRefVal;
            updateObj.referenceBack = itemRefVal;
          }
          if (data.vendorName) updateObj.vendorName = data.vendorName;
          if (data.vendorId) updateObj.vendorId = data.vendorId;
          if (data.designerName) updateObj.designerName = data.designerName;
          if (Object.keys(updateObj).length > 0) {
            await Foils.findByIdAndUpdate(targetId, { $set: updateObj }, { skipAudit: true });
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

          const childDoc = new Foils({
            ...data,
            _id: undefined,
            jobCardNo: jcIdVal,
            artWorkId: artIdVal,
            productId: prodIdVal,
            pendingJobCardNo: item.pendingJobCardNo || data.pendingJobCardNo || (typeof item.jobCardNo === "string" && !mongoose.Types.ObjectId.isValid(item.jobCardNo) ? item.jobCardNo : undefined),
            productName: item.productName || data.productName,
            sobNo: item.sobNo || data.sobNo,
            ups: itemUpsVal,
            upsFoilsFront: itemUpsVal,
            upsFoilsBack: itemUpsVal,
            reference: itemRefVal,
            referenceFront: itemRefVal,
            referenceBack: itemRefVal,
            foilType: item.foilType || data.foilType,
            foilsFront: item.foilsFront || data.foilsFront,
            foilsBack: item.foilsBack || data.foilsBack,
            vendorName: data.vendorName || mainRecord?.vendorName,
            vendorId: data.vendorId || mainRecord?.vendorId,
            designerName: data.designerName || mainRecord?.designerName,
            foilsStatus: data.foilsStatus ? `${data.foilsStatus}_child` : "complete_child",
            status: data.status || 1,
          });
          await childDoc.save({ skipAudit: true });
          selectedIds.push(childDoc._id);
        }
      }

      if (selectedIds.length > 0) {
        const normSelected = [...new Set(selectedIds.map((sId) => String(sId)))];
        data.selectedFoilIds = normSelected;
        data.secondaryFoilIds = normSelected.filter((sId) => String(sId) !== String(id));
      }
    }

    const siblingSyncObj = {};
    if (data.vendorName) siblingSyncObj.vendorName = data.vendorName;
    if (data.vendorId) siblingSyncObj.vendorId = data.vendorId;
    if (data.designerName) siblingSyncObj.designerName = data.designerName;

    if (Object.keys(siblingSyncObj).length > 0) {
      const mainRecord = await Foils.findById(id);
      const allSiblingIds = [];
      if (Array.isArray(mainRecord?.secondaryFoilIds)) {
        mainRecord.secondaryFoilIds.forEach((cId) => allSiblingIds.push(cId));
      }
      if (Array.isArray(mainRecord?.selectedFoilIds)) {
        mainRecord.selectedFoilIds.forEach((cId) => allSiblingIds.push(cId));
      }
      const validSiblingIds = allSiblingIds.filter((cId) => String(cId) !== String(id));
      if (validSiblingIds.length > 0) {
        await Foils.updateMany(
          { _id: { $in: validSiblingIds } },
          { $set: siblingSyncObj }
        );
      }
    }

    if (data.foilsStatus) {
      const targetFoilsStatus = String(data.foilsStatus).toLowerCase().trim();
      if (targetFoilsStatus === "complete" || targetFoilsStatus === "completed") {
        const mainRecord = await Foils.findById(id);
        const childIds = [];
        if (Array.isArray(mainRecord?.secondaryFoilIds)) {
          mainRecord.secondaryFoilIds.forEach((cId) => childIds.push(cId));
        }
        if (Array.isArray(mainRecord?.selectedFoilIds)) {
          mainRecord.selectedFoilIds.forEach((cId) => childIds.push(cId));
        }
        const validChildIds = childIds.filter((cId) => String(cId) !== String(id));
        if (validChildIds.length > 0) {
          await Foils.updateMany(
            { _id: { $in: validChildIds } },
            { $set: { foilsStatus: "complete_child" } }
          );
        }
      }
    }

    return super.update(id, data, userId);
  }

  /**
   * Soft delete Foils and reset JobSheet flag
   */
  async delete(id, userId = null, reason = 'No reason provided') {
    const foils = await Foils.findById(id);
    if (!foils) {
      throw ApiError.notFound('Foils not found');
    }

    if (foils.foilsStatus === 'draft') {
      const targetIds = [id];
      if (foils.secondaryFoilIds && Array.isArray(foils.secondaryFoilIds)) {
        foils.secondaryFoilIds.forEach((sId) => targetIds.push(sId));
      }
      if (foils.selectedFoilIds && Array.isArray(foils.selectedFoilIds)) {
        foils.selectedFoilIds.forEach((sId) => targetIds.push(sId));
      }

      await Foils.updateMany(
        { _id: { $in: targetIds } },
        {
          $set: {
            foilsStatus: "pending",
            status: 1,
            plateLogs: [],
            sendPlate: "No",
            emailRecipients: {},
            selectedFoilIds: [],
            secondaryFoilIds: [],
            reference: null,
            referenceId: null,
            referenceFront: null,
            referenceBack: null,
            modeFront: "new",
            modeBack: "new",
            vendorId: null,
            plateFileUrl: null,
            plateSize: null,
            notes: "",
            extraNotes: "",
            comments: "",
            ups: null,
            upsFoilsFront: null,
            upsFoilsBack: null,
            plateStatus: "Not Sent"
          }
        }
      );

      await createDraftCancelAuditLog(foils, reason, userId, 'Foils');

      logger.info('Foils draft entry reverted to pending', { id, userId });
      return foils;
    }

    if (foils && (foils.foilsStatus === 'complete' || foils.foilsStatus === 'completed' || foils.foilsStatus === 'sent' || foils.foilsStatus === 'complete_child')) {
      throw ApiError.badRequest('Completed or sent Foils records cannot be cancelled.');
    }

    // Soft delete if non-draft
    const query = Foils.findByIdAndUpdate(
      id,
      { status: STATUS.DELETED, updatedBy: userId },
      { new: true, context: { reason, userId } }
    );
    query._context = { reason, userId };
    const deletedFoils = await query;

    logger.info('Foils deleted', { id, userId, reason });
    return deletedFoils;
  }

  /**
   * Cancel a pending Foils record
   */
  async cancelPending(id, userId, reason) {
    const foils = await Foils.findById(id);
    if (!foils) {
      throw ApiError.notFound('Foils not found');
    }

    const isPending = !foils.foilsStatus || foils.foilsStatus === 'pending';
    if (!isPending) {
      throw ApiError.badRequest('Only pending foils can be cancelled this way');
    }

    const updated = await Foils.findByIdAndUpdate(
      id,
      {
        status: 3, // 3 means cancelled
        foilsStatus: 'cancelled',
        cancelReason: reason,
        updatedBy: userId
      },
      { new: true, context: { reason, userId, action: 'CANCEL', isCancel: true } }
    );

    logger.info('Foils pending task cancelled', { id, userId, reason });
    return updated;
  }

  /**
   * Find Foils by ArtWork
   */
  async findByArtWork(artWorkId) {
    return Foils.find({
      artWorkId,
      status: { $ne: STATUS.DELETED },
    }).populate(this.options.defaultPopulate);
  }

  /**
   * Find Foils by JobSheet
   */
  async findByJobSheet(jobCardNo) {
    return Foils.find({
      jobCardNo,
      status: { $ne: STATUS.DELETED },
    }).populate(this.options.defaultPopulate);
  }

  // ==========================================================
  // Send Plate to Vendor Workflow
  // ==========================================================

  async sendPlate(id, payload, userId) {
    const item = await Foils.findById(id)
      .populate("vendorName")
      .populate({
        path: "jobCardNo",
        populate: [
          { path: "artWork", populate: { path: "product" } },
          { path: "artWorkDetails.productId" },
        ],
      });
    if (!item) throw ApiError.notFound("Foils not found");

    const { emailRecipients, plateFileUrl, plateRequirements, vendorName, designerName } = payload;
    
    if (vendorName) {
      item.vendorName = vendorName;
      item.skipAudit = true;
      await item.save();
      delete item.skipAudit;
      await item.populate("vendorName");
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
      : (item.vendorName
        ? (item.vendorName.vendorEmail || item.vendorName.email || item.vendorName.concernPersonEmail)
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
    await validateGoogleDriveFile(plateFileUrl, "Foils");

    const plateToken = crypto.randomBytes(24).toString("hex");
    const plateMessageId = `<foils-${id}-${Date.now()}@parthoffset.com>`;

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

    const trackingLink = `${baseUrl}/foil/download/${id}/${plateToken}`;

    const vendorDisplayName = item.vendorName?.vendorName || "Vendor";
    const artWorkDetail = item.jobCardNo?.artWorkDetails?.find(
      (aw) => aw.artWorkId?.toString() === item.artWorkId?.toString()
    ) || item.jobCardNo?.artWorkDetails?.[0];
    const productName =
      artWorkDetail?.productName ||
      artWorkDetail?.productId?.productName ||
      item.jobCardNo?.artWork?.productName ||
      item.jobCardNo?.artWork?.product?.productName ||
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
      <p>Please find the Foils details for ${productName}${sobText}.</p>
      ${plateRequirements ? `<p style="white-space: pre-wrap; margin: 10px 0;"><b>Requirements:</b><br/>${formattedRequirements}</p>` : ""}
      <p><b>File Link:</b> <a href="${trackingLink}" target="_blank">${plateFileUrl}</a></p>
      <p>Regards,<br/>Parthoffset Team</p>
    `;

    if (recipientEmails.length > 0) {
      try {
        await sendEmail({
          to: recipientEmails,
          subject: `Foils Details - ${productName}${sobText}`,
          html,
          messageId: plateMessageId,
        });
      } catch (err) {
        logger.error(`Failed to send Plate email to vendor in sendPlate`, { id, error: err.message });
      }
    }

    if (payload.modeFront && payload.modeFront !== "auto") item.modeFront = payload.modeFront;
    if (payload.modeBack && payload.modeBack !== "auto") item.modeBack = payload.modeBack;
    if (payload.mode && payload.mode !== "auto") item.mode = payload.mode;

    item.plateStatus = "Sent to Vendor";
    item.sendPlate = "Yes";
    item.plateFileUrl = plateFileUrl;
    item.plateRequirements = plateRequirements;
    if (payload.foilsImage !== undefined) {
      item.foilsImage = payload.foilsImage;
    }
    item.emailRecipients = emailRecipients;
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
      item = await Foils.findById(id);
    }
    if (!item && token) {
      item = await Foils.findOne({ plateToken: token });
    }
    if (!item) throw ApiError.notFound("Foils not found");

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
}

module.exports = new FoilsService();
  