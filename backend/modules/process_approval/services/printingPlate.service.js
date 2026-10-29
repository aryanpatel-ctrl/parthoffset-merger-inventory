// printingPlate.service.js // 
const mongoose = require("mongoose");
const BaseService = require('../../../core/services').BaseService;
const PrintingPlate = require('../models').PrintingPlate;
const JobSheetPreparation = require('../../production/models').JobSheetPreparation;
const ApiError = require('../../../core/utils/ApiError');
const logger = require('../../../core/utils/logger');
const { STATUS } = require('../../../core/config/constants');
const crypto = require("crypto");
const { sendEmail } = require("../../../core/utils/emailservice");
const User = require("../../../core/models/user.model");
const axios = require('axios');

async function validateGoogleDriveFile(url, moduleName = "Printing Plate") {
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

class PrintingPlateService extends BaseService {
  constructor() {
    super(PrintingPlate, 'PrintingPlate', {
      // Deleted tab: deleted rows can be listed and opened (read-only), as before the merge
      showDeleted: true,
      searchFields: ['designerName', 'vendorName', 'plateType'],
      defaultPopulate: [
        // Populate jobCard and also ink codes inside jobCard artwork details
        // so reports can derive Color even when plate record colors are empty.
        {
          path: 'jobCardNo',
          populate: [
            { path: 'artWorkDetails.frontPantoneInkCode', select: 'materialName name inkName PANTONENAME pantoneName label' },
            { path: 'artWorkDetails.backPantoneInkCode', select: 'materialName name inkName PANTONENAME pantoneName label' },
          ],
        },
        'salesOrderBookingId',
        'printingFrontSide.pantoneInkCodes',
        'printingBackSide.pantoneInkCodes',
        'extraFrontSide.pantoneInkCodes',
        'extraBackSide.pantoneInkCodes',
        'createdBy',
        'updatedBy',
      ],
    });
  }

  async getAll(query = {}, options = {}) {
    try {
      const recordsToFix = await PrintingPlate.find({
        status: { $ne: STATUS.DELETED },
        printingPlateStatus: { $in: ["pending", "Pending", "", null] },
        "plateLogs.action": { $regex: "Sent to Vendor", $options: "i" }
      });
      for (const rec of recordsToFix) {
        const sentLogsCount = (rec.plateLogs || []).filter(
          (log) => log.action && (/sent\s+to\s+vendor/i.test(log.action) || /^Sent\s+\d+$/i.test(log.action))
        ).length;
        if (sentLogsCount > 0) {
          await PrintingPlate.findByIdAndUpdate(rec._id, {
            printingPlateStatus: `Sent ${sentLogsCount}`
          }, { skipAudit: true });
        }
      }
    } catch (e) {
      logger.warn("Error auto-healing printingPlateStatus", { error: e.message });
    }

    return super.getAll(query, options);
  }

  async update(id, data, userId = null) {
    if (id) {
      const existing = await PrintingPlate.findById(id);
      if (existing) {
        const sentLogsCount = (existing.plateLogs || []).filter(
          (log) => log.action && (/sent\s+to\s+vendor/i.test(log.action) || /^Sent\s+\d+$/i.test(log.action))
        ).length;
        if (sentLogsCount > 0) {
          const currentStatus = (data.printingPlateStatus || existing.printingPlateStatus || "").toString().toLowerCase();
          if (currentStatus !== "complete" && currentStatus !== "done") {
            data.printingPlateStatus = `Sent ${sentLogsCount}`;
          }
        }
      }
    }
    const existing = await PrintingPlate.findById(id);
    if (existing && (data.status === 1 || data.status === "1" || data.isRevoked)) {
      if (!data.printingPlateStatus || data.printingPlateStatus === "cancelled") {
        data.printingPlateStatus = (existing.printingPlateStatus && existing.printingPlateStatus !== "cancelled")
          ? existing.printingPlateStatus
          : (existing.previousStatus || "pending");
      }
    }

    const updated = await super.update(id, data, userId);

    if (data.status === 1 || data.status === "1" || data.isRevoked) {
      const printingPlate = await PrintingPlate.findById(id);
      if (printingPlate && printingPlate.jobCardNo && (printingPlate.printingPlateStatus === "complete" || printingPlate.printingPlateStatus === "done")) {
        await JobSheetPreparation.findByIdAndUpdate(
          printingPlate.jobCardNo,
          { isPrintingPlateSent: true, updatedBy: userId },
          { skipAudit: true }
        );
      }
    }

    return updated;
  }

  /**
   * Soft delete PrintingPlate and reset JobSheet flag
   */
  async delete(id, userId = null, reason = 'No reason provided') {
    const printingPlate = await PrintingPlate.findById(id);
    if (!printingPlate) {
      throw ApiError.notFound('PrintingPlate not found');
    }

    const prevStatus = (printingPlate.printingPlateStatus && printingPlate.printingPlateStatus !== 'cancelled')
      ? printingPlate.printingPlateStatus
      : (printingPlate.previousStatus || 'pending');

    // Soft delete
    const query = PrintingPlate.findByIdAndUpdate(
      id,
      {
        status: STATUS.DELETED,
        previousStatus: prevStatus,
        updatedBy: userId
      },
      { new: true, context: { reason, userId } }
    );
    query._context = { reason, userId };
    const deletedPrintingPlate = await query;

    logger.info('PrintingPlate deleted', { id, userId, reason });
    return deletedPrintingPlate;
  }

  /**
   * Cancel pending Printing Plate task (sets status: 3)
   */
  async cancelPending(id, userId, reason) {
    const printingPlate = await PrintingPlate.findById(id);
    if (!printingPlate) {
      throw ApiError.notFound('PrintingPlate not found');
    }

    const prevStatus = (printingPlate.printingPlateStatus && printingPlate.printingPlateStatus !== 'cancelled')
      ? printingPlate.printingPlateStatus
      : (printingPlate.previousStatus || 'pending');

    const updated = await PrintingPlate.findByIdAndUpdate(
      id,
      {
        status: 3, // 3 means cancelled
        previousStatus: prevStatus,
        cancelReason: reason,
        updatedBy: userId
      },
      { new: true, context: { reason, userId, action: 'CANCEL', isCancel: true } }
    );

    logger.info('PrintingPlate pending task cancelled', { id, userId, reason });
    return updated;
  }

  /**
   * Find PrintingPlate by JobSheet
   */
  async findByJobSheet(jobCardNo) {
    return PrintingPlate.findOne({
      jobCardNo,
      status: { $ne: STATUS.DELETED },
    }).populate(this.options.defaultPopulate);
  }

  // ==========================================================
  // Send Plate to Vendor Workflow
  // ==========================================================

  async sendPlate(id, payload, userId) {
    const item = await PrintingPlate.findById(id)
      .populate("salesOrderBookingId")
      .populate({
        path: "jobCardNo",
        populate: [
          { path: "artWork", populate: { path: "product" } },
          { path: "artWorkDetails.productId" },
        ],
      });
    if (!item) throw ApiError.notFound("PrintingPlate not found");

    const { emailRecipients, plateFileUrl, plateRequirements, vendorName, designerName, printingPlateMachine } = payload;
    
    if (vendorName) {
      item.vendorName = vendorName;
    }
    
    if (designerName) {
      item.designerName = designerName;
    }

    if (printingPlateMachine) {
      item.printingPlateMachine = printingPlateMachine;
    }
    let vendorDoc = null;
    if (item.vendorName) {
      const Vendor = require('../../master/models/vendor.model');
      try {
        vendorDoc = await Vendor.findById(item.vendorName);
      } catch (e) {
        logger.warn("Could not find vendor to send email", { vendorId: item.vendorName });
      }
    }

    const { verifyEmailDeliverability } = require('../../../core/utils/emailVerifier');
    const errors = [];
    const failedVendor = { val: false };
    const failedManual = { val: false };

    const vendorEmail = (payload.vendorEmail && typeof payload.vendorEmail === "string" && payload.vendorEmail.trim() !== "")
      ? payload.vendorEmail.trim()
      : (vendorDoc
        ? (vendorDoc.vendorEmail || vendorDoc.email || vendorDoc.concernPersonEmail)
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
    await validateGoogleDriveFile(plateFileUrl, "Printing Plate");

    const plateToken = crypto.randomBytes(24).toString("hex");
    const plateMessageId = `<printingplate-${id}-${Date.now()}@parthoffset.com>`;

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

    const trackingLink = `${baseUrl}/printing-plate/download/${id}/${plateToken}`;

    const vendorDisplayName = vendorDoc?.vendorName || "Vendor";
    const artWorkDetail = item.jobCardNo?.artWorkDetails?.[0];
    const productName =
      artWorkDetail?.productName ||
      artWorkDetail?.productId?.productName ||
      item.jobCardNo?.artWork?.productName ||
      item.jobCardNo?.artWork?.product?.productName ||
      "Product";
    const rawSob = item.salesOrderBookingId?.salesOrderBookingNo || [...new Set(item.jobCardNo?.artWorkDetails?.map(aw => aw.sobNo).filter(Boolean))].join(', ');
    const sobNumber = String(rawSob || "").replace(/SOB-/gi, "").trim();
    const sobText = sobNumber ? ` - SOB ID - ${sobNumber}` : "";
    const jobCardNumber =
      (typeof item.jobCardNo === "object"
        ? item.jobCardNo?.jobCardNo
        : item.jobCardNo) ||
      "Job Card";

    const formattedRequirements = plateRequirements
      ? String(plateRequirements).replace(/\r?\n/g, "<br/>")
      : "";

    const html = `
      <p>Dear ${vendorDisplayName},</p>
      <p>Please find the Printing Plate details for ${productName}${sobText}.</p>
      ${plateRequirements ? `<p style="white-space: pre-wrap; margin: 10px 0;"><b>Requirements:</b><br/>${formattedRequirements}</p>` : ""}
      <p><b>File Link:</b> <a href="${trackingLink}" target="_blank">${plateFileUrl}</a></p>
      <p>Regards,<br/>Parthoffset Team</p>
    `;

    if (recipientEmails.length > 0) {
      try {
        await sendEmail({
          to: recipientEmails,
          subject: `Printing Plate Details - ${jobCardNumber}`,
          html,
          messageId: plateMessageId,
        });
      } catch (err) {
        logger.error(`Failed to send Plate email to vendor in sendPlate`, { id, error: err.message });
      }
    }

    if (payload.mode && payload.mode !== "auto") {
      item.mode = payload.mode;
    }

    item.plateStatus = "Sent to Vendor";
    item.sendPlate = "Yes";
    item.plateFileUrl = plateFileUrl;
    item.plateRequirements = plateRequirements;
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
      // Count existing successful "Sent to Vendor" log entries to determine Sent N
      const existingSentCount = (item.plateLogs || []).filter(
        (log) => log.action && (/sent\s+to\s+vendor/i.test(log.action) || /^Sent\s+\d+$/i.test(log.action))
      ).length;
      const newSentNumber = existingSentCount + 1;

      // Auto-set printingPlateStatus to "Sent N"
      item.printingPlateStatus = `Sent ${newSentNumber}`;

      item.plateLogs.push({
        action: `Sent to Vendor (Sent ${newSentNumber})`,
        performedBy: userId,
        performedByName: user ? user.name : "System",
        performedByRole: user ? user.role : "System",
        comments: plateRequirements || `Plate details sent to recipient(s) (Sent ${newSentNumber})`,
        fileUrl: plateFileUrl,
        token: plateToken,
      });
    }

    const editReasonVal = payload?._editReasons || payload?.editReasons || payload?.reasonForEditing || payload?.reasonForEdit || payload?.reason;
    if (editReasonVal) {
      item._editReasons = editReasonVal;
      item._context = { reason: Array.isArray(editReasonVal) ? editReasonVal.join(", ") : String(editReasonVal), userId };
    }

    item.updatedBy = userId;
    await item.save();
    await item.populate(this.options.defaultPopulate);

    return item;
  }

  async trackPlateView(id, token) {
    let item = null;
    if (id && mongoose.Types.ObjectId.isValid(id)) {
      item = await PrintingPlate.findById(id);
    }
    if (!item && token) {
      item = await PrintingPlate.findOne({ plateToken: token });
    }
    if (!item) throw ApiError.notFound("PrintingPlate not found");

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

module.exports = new PrintingPlateService();
   