const crypto = require("crypto");
const BaseService = require("../../../core/services").BaseService;
const DieDrawing = require("../models").DieDrawing;
const JobSheetPreparation = require("../../production/models").JobSheetPreparation;
const ApiError = require("../../../core/utils/ApiError");
const logger = require("../../../core/utils/logger");
const { STATUS } = require("../../../core/config/constants");

const { sendEmail } = require("../../../core/utils/emailservice");
const { buildFileUrl } = require("../../../core/utils/fileUpload");
const notificationService = require("../../notification/services/notification.service");
const axios = require('axios');

async function validateGoogleDriveFile(url, moduleName = "Die Drawing") {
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

class DieDrawingService extends BaseService {
  constructor() {
    super(DieDrawing, "DieDrawing", {
      // Deleted tab: deleted rows can be listed and opened (read-only), as before the merge
      showDeleted: true,
      searchFields: [
        "reference",
        "jobCardNo.artWorkDetails.artWorkNo",
        "jobCardNo.artWorkDetails.artWorkNumber",
        "jobCardNo.artWork.artWorkNo",
        "jobCardNo.artWork.artWorkNumber",
        "jobCardNo.artWork.salesOrderBookingId.artWorkNumber",
        "reference",
      ],
      defaultPopulate: [
        {
          path: "jobCardNo",
          populate: {
            path: "artWork",
            populate: {
              path: "salesOrderBookingId",
              select: "referenceId sobNo artWorkNumber",
            },
          },
        },
        "designer",
        "vendorName",
        "correctionInformation.information.designerName",
        "correctionInformation.receivedDesinerName",
        "createdBy",
        "updatedBy",
      ],
    });
  }

  async update(id, data, userId = null) {
    const existing = await DieDrawing.findById(id);
    if (existing && (data.status === 1 || data.status === "1" || data.isRevoked)) {
      if (!data.dieDrawingStatus || data.dieDrawingStatus === "cancelled") {
        data.dieDrawingStatus = (existing.dieDrawingStatus && existing.dieDrawingStatus !== "cancelled")
          ? existing.dieDrawingStatus
          : (existing.previousStatus || "pending");
      }
    }

    const updated = await super.update(id, data, userId);

    if (data.status === 1 || data.status === "1" || data.isRevoked) {
      const dieDrawing = await DieDrawing.findById(id);
      if (dieDrawing && dieDrawing.jobCardNo && (dieDrawing.dieDrawingStatus === "complete" || dieDrawing.dieDrawingStatus === "done")) {
        await JobSheetPreparation.findByIdAndUpdate(
          dieDrawing.jobCardNo,
          { isDieDrawingSent: true, updatedBy: userId },
          { skipAudit: true }
        );
      }
    }

    return updated;
  }

  /**
   * Soft delete DieDrawing and reset JobSheet flag
   */
  async delete(id, userId = null, reason = "No reason provided") {
    const dieDrawing = await DieDrawing.findById(id);
    if (!dieDrawing) {
      throw ApiError.notFound("DieDrawing not found");
    }

    const prevStatus = (dieDrawing.dieDrawingStatus && dieDrawing.dieDrawingStatus !== "cancelled")
      ? dieDrawing.dieDrawingStatus
      : (dieDrawing.previousStatus || "pending");

    const query = DieDrawing.findByIdAndUpdate(
      id,
      {
        status: STATUS.DELETED,
        previousStatus: prevStatus,
        updatedBy: userId
      },
      { new: true, context: { reason, userId } }
    );
    query._context = { reason, userId };
    const deletedDieDrawing = await query;

    logger.info("DieDrawing deleted", { id, userId, reason });
    return deletedDieDrawing;
  }

  /**
   * Cancel pending Die Drawing task (sets status: 3)
   */
  async cancelPending(id, userId, reason) {
    const dieDrawing = await DieDrawing.findById(id);
    if (!dieDrawing) {
      throw ApiError.notFound("Die Drawing not found");
    }

    const prevStatus = (dieDrawing.dieDrawingStatus && dieDrawing.dieDrawingStatus !== "cancelled")
      ? dieDrawing.dieDrawingStatus
      : (dieDrawing.previousStatus || "pending");

    const updated = await DieDrawing.findByIdAndUpdate(
      id,
      {
        status: 3, // 3 means cancelled
        previousStatus: prevStatus,
        cancelReason: reason,
        updatedBy: userId,
      },
      { new: true, context: { reason, userId, action: 'CANCEL', isCancel: true } }
    );

    logger.info("Die Drawing pending task cancelled", { id, userId, reason });
    return updated;
  }

  /**
   * Find DieDrawing by JobSheet
   */
  async findByJobSheet(jobCardNo) {
    return DieDrawing.findOne({
      jobCardNo,
      status: { $ne: STATUS.DELETED },
    }).populate(this.options.defaultPopulate);
  }

  // ==========================================================
  // Send Plate to Vendor Workflow
  // ==========================================================

  async sendPlate(id, payload, userId) {
    const dieDrawing = await DieDrawing.findById(id)
      .populate("vendorName")
      .populate({
        path: "jobCardNo",
        populate: [
          { path: "artWork", populate: { path: "product" } },
          { path: "artWorkDetails.productId" },
        ],
      });
    if (!dieDrawing) {
      throw ApiError.notFound("DieDrawing not found");
    }

    const { plateRequirements, emailRecipients, plateFileUrl, vendorName } = payload;

    if (vendorName) {
      dieDrawing.vendorName = vendorName;
      await dieDrawing.save();
      await dieDrawing.populate("vendorName");
    }

    const effectiveVendorEmail = (payload.vendorEmail && typeof payload.vendorEmail === "string" && payload.vendorEmail.trim() !== "")
      ? payload.vendorEmail.trim()
      : (dieDrawing.vendorEmail || dieDrawing.vendorName?.email || dieDrawing.vendorName?.concernPersonEmail);

    const manualCc = emailRecipients?.manualEmail || dieDrawing.emailRecipients?.manualEmail;

    const { verifyEmailDeliverability } = require('../../../core/utils/emailVerifier');
    const errors = [];
    const failedVendor = { val: false };
    const failedManual = { val: false };

    if (emailRecipients?.sendToVendor) {
      if (!effectiveVendorEmail) {
        errors.push("Vendor email address not found. Email could not be delivered.");
        failedVendor.val = true;
      } else {
        try {
          await verifyEmailDeliverability(effectiveVendorEmail);
        } catch (err) {
          errors.push("Vendor email address is invalid or undeliverable. Email could not be delivered.");
          failedVendor.val = true;
        }
      }
    }

    if (emailRecipients?.sendToManual) {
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

    const recipientEmails = [];
    if (effectiveVendorEmail && emailRecipients?.sendToVendor !== false && !failedVendor.val) {
      dieDrawing.vendorEmail = effectiveVendorEmail;
      recipientEmails.push(effectiveVendorEmail);
    }

    if (emailRecipients?.sendToManual && manualCc && !failedManual.val) {
      const cleanCc = manualCc.trim();
      if (!recipientEmails.includes(cleanCc)) {
        recipientEmails.push(cleanCc);
      }
    }

    // If recipientEmails is empty, we will skip sending the email but still mark it as sent in the system.

    if (!plateFileUrl) {
      throw ApiError.badRequest("Please provide a Google Drive link for the plate file (.cdr or .pdf).");
    }
    await validateGoogleDriveFile(plateFileUrl, "Die Drawing");

    const plateToken = crypto.randomBytes(24).toString("hex");
    const plateMessageId = `<plate-${id}-${Date.now()}@parthoffset.com>`;
    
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
      
    const trackingLink = `${baseUrl}/plate/download/${id}/${plateToken}`;

    const vendorDisplayName = dieDrawing.vendorName?.vendorName || "Vendor";
    const jobCardNumber =
      (typeof dieDrawing.jobCardNo === "object"
        ? dieDrawing.jobCardNo?.jobCardNo
        : dieDrawing.jobCardNo) ||
      dieDrawing.reference ||
      "Job Card";
    const displayJobCard = String(jobCardNumber).startsWith("Job Card - ")
      ? jobCardNumber
      : `Job Card - ${jobCardNumber}`;

    const formattedRequirements = plateRequirements
      ? String(plateRequirements).replace(/\r?\n/g, "<br/>")
      : "";

    const html = `
      <p>Dear ${vendorDisplayName},</p>
      <p>Please find the Die Drawing details for ${displayJobCard}.</p>
      ${plateRequirements ? `<p style="white-space: pre-wrap; margin: 10px 0;"><b>Requirements:</b><br/>${formattedRequirements}</p>` : ""}
      <p><b>File Link:</b> <a href="${trackingLink}" target="_blank">${plateFileUrl}</a></p>
      <p>Please reply to this email with your comments and/or updated files.</p>
      <p>Regards,<br/>Parthoffset Team</p>
    `;

    const isResend = (dieDrawing.plateStatus && dieDrawing.plateStatus !== "Not Sent") || 
      (dieDrawing.plateLogs && dieDrawing.plateLogs.some(l => l.action === "Sent to Vendor"));

    const emailSubject = isResend 
      ? `Die Drawing Details - ${jobCardNumber} (Resend)`
      : `Die Drawing Details - ${jobCardNumber}`;

    if (recipientEmails.length > 0) {
      try {
        await sendEmail({
          to: recipientEmails,
          subject: emailSubject,
          html,
          messageId: plateMessageId,
        });
      } catch (err) {
        logger.error(`Failed to send Plate email to vendor in sendPlate`, { id, error: err.message });
      }
    } else {
      logger.warn(`No email recipients found for DieDrawing ${id}. Plate marked as sent without dispatching an email.`);
    }

    if (payload.designer) {
      dieDrawing.designer = payload.designer;
      // Fetch designer name manually if not populated
      const mongoose = require("mongoose");
      const User = mongoose.model("User");
      const designerUser = await User.findById(payload.designer);
      if (designerUser) {
        dieDrawing.designer = designerUser; // Attach for the log below
      }
    }
    const sentTimestamp = new Date();
    dieDrawing.sendingDate = sentTimestamp;

    if (payload.mode && payload.mode !== "auto") {
      dieDrawing.mode = payload.mode;
    }

    dieDrawing.sendPlate = "Yes";
    dieDrawing.plateRequirements = plateRequirements;
    dieDrawing.emailRecipients = emailRecipients;
    dieDrawing.plateFileUrl = plateFileUrl;
    dieDrawing.plateToken = plateToken;
    dieDrawing.plateMessageId = plateMessageId;
    dieDrawing.plateStatus = "Sent to Vendor";
    dieDrawing.plateTimestamps = { ...dieDrawing.plateTimestamps, sentDate: sentTimestamp };
    
    // Determine who performed the action: use the explicitly selected designer if available
    const performedByName = dieDrawing.designer?.name || dieDrawing.vendorName?.vendorName || undefined;

    if (errors.length > 0) {
      dieDrawing.plateLogs.push({
        action: "Email Delivery Failure",
        performedByRole: "Designer",
        performedBy: dieDrawing.designer?._id || userId,
        performedByName: performedByName,
        comments: errors.join(" "),
        fileUrl: plateFileUrl,
        token: plateToken,
        timestamp: sentTimestamp,
      });
    }

    if (recipientEmails.length > 0) {
      dieDrawing.plateLogs.push({
        action: "Sent to Vendor",
        performedByRole: "Designer",
        performedBy: dieDrawing.designer?._id || userId,
        performedByName: performedByName,
        comments: plateRequirements || "Plate details sent to recipient(s)",
        fileUrl: plateFileUrl,
        token: plateToken,
        timestamp: sentTimestamp,
      });
    }
    dieDrawing.updatedBy = userId;

    await dieDrawing.save();
    await dieDrawing.populate(this.options.defaultPopulate);

    logger.info("Plate sent to vendor", { id, recipientEmails });

    return dieDrawing;
  }

  async trackPlateView(id, token) {
    const dieDrawing = await DieDrawing.findById(id).populate("designer").populate("vendorName");
    if (!dieDrawing) {
      throw ApiError.notFound("Invalid or expired link.");
    }

    let fileUrl = null;
    let isCurrentToken = false;

    if (dieDrawing.plateToken === token && dieDrawing.plateFileUrl) {
      fileUrl = dieDrawing.plateFileUrl;
      isCurrentToken = true;
    } else {
      // Look up in logs
      const logEntry = dieDrawing.plateLogs?.find((l) => l.token === token);
      if (logEntry && logEntry.fileUrl) {
        fileUrl = logEntry.fileUrl;
      }
      
      // If not resolved from specific token log, fallback to current token if it matches
      if (!fileUrl && dieDrawing.plateToken === token) {
        fileUrl = dieDrawing.plateFileUrl;
        isCurrentToken = true;
      }

      // If still not resolved, find the most recent non-empty fileUrl in the logs
      if (!fileUrl) {
        const latestFileLog = [...(dieDrawing.plateLogs || [])]
          .reverse()
          .find((l) => l.fileUrl && l.fileUrl.trim() !== "");
        if (latestFileLog) {
          fileUrl = latestFileLog.fileUrl;
        }
      }

      // Final fallback to the latest plateFileUrl (backwards compatibility for old links)
      if (!fileUrl) {
        fileUrl = dieDrawing.plateFileUrl;
      }
    }

    if (!fileUrl) {
      throw ApiError.notFound("File URL not found.");
    }

    const vendorDisplayName = dieDrawing.vendorName?.vendorName || "Vendor";
    const now = new Date();

    dieDrawing.plateLogs.push({
      action: "Vendor Viewed",
      performedByRole: "Vendor",
      performedByName: vendorDisplayName,
      timestamp: now,
    });

    const isFirstView = !dieDrawing.plateTimestamps?.viewedDate;
    if (isFirstView && isCurrentToken) {
      dieDrawing.plateStatus = "Viewed";
      dieDrawing.plateTimestamps = { ...dieDrawing.plateTimestamps, viewedDate: now };
    }

    await dieDrawing.save();

    if (isFirstView && isCurrentToken && dieDrawing.designer) {
      try {
        await notificationService.createNotification({
          dieDrawingId: dieDrawing._id,
          type: "System Notification",
          message: `${vendorDisplayName} has opened/downloaded the plate file.`,
          createdBy: vendorDisplayName,
          recipientUserId: dieDrawing.designer._id,
        });
      } catch (err) {
        logger.warn("Failed to send plate view notification to designer", { error: err.message });
      }
    }

    return fileUrl;
  }

  // ==========================================================
  // NEW (Phase 2): Designer Review Actions
  // Approve / Reject / Need Corrections
  // ==========================================================

  /**
   * Designer reviews the Vendor's response and takes an action.
   *
   * VALIDATION RULE (as per requirement): a Designer action cannot be
   * performed until a Vendor response has actually been received.
   *
   * @param {string} id - DieDrawing _id
   * @param {Object} payload - { action: "Approved"|"Rejected"|"Need Corrections", comments }
   * @param {string} userId - Designer performing the action
   */
  async designerAction(id, payload, userId) {
    const dieDrawing = await DieDrawing.findById(id)
      .populate("vendorName")
      .populate({
        path: "jobCardNo",
        populate: [
          { path: "artWork", populate: { path: "product" } },
          { path: "artWorkDetails.productId" },
        ],
      });
    if (!dieDrawing) {
      throw ApiError.notFound("DieDrawing not found");
    }

    const { action, comments } = payload;

    // Validation rule: Designer action requires the vendor to have responded first.
    const allowedStatuses = ["Vendor Response Received", "Need Corrections", "Rejected"];
    if (!allowedStatuses.includes(dieDrawing.plateStatus)) {
      throw ApiError.badRequest(
        `Cannot take "${action}" action. Current status: "${dieDrawing.plateStatus}". Waiting for vendor response.`
      );
    }


    if (payload.designer) {
      dieDrawing.designer = payload.designer;
      const mongoose = require("mongoose");
      const User = mongoose.model("User");
      const designerUser = await User.findById(payload.designer);
      if (designerUser) {
        dieDrawing.designer = designerUser; 
      }
    }
    const actionTimestamp = new Date();
    dieDrawing.sendingDate = actionTimestamp;
    const performedByName = dieDrawing.designer?.name || dieDrawing.vendorName?.vendorName || undefined;

    if (action === "Approved") {
      dieDrawing.plateStatus = "Approved";
      dieDrawing.dieDrawingStatus = "complete"; // completes the overall workflow
      dieDrawing.plateTimestamps = { ...dieDrawing.plateTimestamps, approvalRejectionDate: actionTimestamp };
      if (!dieDrawing.correctionInformation) dieDrawing.correctionInformation = {};
      if (!dieDrawing.correctionInformation.receivedApprovalDate) {
        dieDrawing.correctionInformation.receivedApprovalDate = actionTimestamp;
      }
      dieDrawing.plateLogs.push({
        action: "Approved",
        performedByRole: "Designer",
        performedBy: dieDrawing.designer?._id || userId,
        performedByName: performedByName,
        comments,
        timestamp: actionTimestamp,
      });
      const { plateFileUrl } = payload;
      if (plateFileUrl && plateFileUrl.trim() !== "") {
        await validateGoogleDriveFile(plateFileUrl, "Die Drawing");
        dieDrawing.plateFileUrl = plateFileUrl;
      }
    } else if (action === "Rejected") {
      dieDrawing.plateStatus = "Rejected";
      dieDrawing.plateTimestamps = { ...dieDrawing.plateTimestamps, approvalRejectionDate: actionTimestamp };
      dieDrawing.plateLogs.push({
        action: "Rejected",
        performedByRole: "Designer",
        performedBy: dieDrawing.designer?._id || userId,
        performedByName: performedByName,
        comments,
        timestamp: actionTimestamp,
      });
      const { plateFileUrl } = payload;
      if (plateFileUrl && plateFileUrl.trim() !== "") {
        await validateGoogleDriveFile(plateFileUrl, "Die Drawing");
        dieDrawing.plateFileUrl = plateFileUrl;
      }
      dieDrawing.plateRequirements = "";
    } else if (action === "Need Corrections") {
      const { plateFileUrl } = payload;
      
      dieDrawing.plateStatus = "Need Corrections";
      dieDrawing.designerCorrectionComments = comments;
      dieDrawing.plateTimestamps = { ...dieDrawing.plateTimestamps, correctionDate: actionTimestamp };
      dieDrawing.plateLogs.push({
        action: "Need Corrections",
        performedByRole: "Designer",
        performedBy: dieDrawing.designer?._id || userId,
        performedByName: performedByName,
        comments,
        timestamp: actionTimestamp,
      });
      
      // If the designer provided a new Google Drive link, save it.
      if (plateFileUrl && plateFileUrl.trim() !== "") {
        await validateGoogleDriveFile(plateFileUrl, "Die Drawing");
        dieDrawing.plateFileUrl = plateFileUrl;
      }
      dieDrawing.plateRequirements = ""; // Clear requirements as they are now sent in the email as comments
    }

    if (dieDrawing.vendorName && typeof dieDrawing.vendorName !== "object") {
      await dieDrawing.populate("vendorName");
    }

    if (payload.emailRecipients) {
      dieDrawing.emailRecipients = payload.emailRecipients;
    }

    // Send email to vendor for all Designer Actions (Approved, Rejected, Need Corrections)
    if (["Approved", "Rejected", "Need Corrections"].includes(action)) {
      const recipientEmails = [];
      const vendorEmail = dieDrawing.vendorName?.email || dieDrawing.vendorName?.concernPersonEmail;
      if (vendorEmail) {
        recipientEmails.push(vendorEmail);
      }

      const manualCc = dieDrawing.emailRecipients?.manualEmail || payload?.emailRecipients?.manualEmail;
      if (manualCc && typeof manualCc === "string" && manualCc.trim() !== "") {
        const cleanCc = manualCc.trim();
        if (!recipientEmails.includes(cleanCc)) {
          recipientEmails.push(cleanCc);
        }
      }

      if (recipientEmails.length > 0) {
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
        const trackingLink = `${baseUrl}/plate/download/${id}/${dieDrawing.plateToken}`;
        
        let linkHtml = "";
        if (dieDrawing.plateFileUrl && (action === "Rejected" || action === "Need Corrections")) {
          linkHtml = `<p><b>File Link:</b> <a href="${trackingLink}" target="_blank">${dieDrawing.plateFileUrl}</a></p>`;
        } else if (dieDrawing.plateFileUrl && action === "Approved") {
          linkHtml = `<p><b>Final File Link:</b> <a href="${trackingLink}" target="_blank">${dieDrawing.plateFileUrl}</a></p>`;
        }

        let subjectAction = "Status Update";
        let bodyAction = "";
        let instructions = "";

        if (action === "Approved") {
          subjectAction = "Approved";
          bodyAction = "has been successfully APPROVED";
          instructions = "<p>Thank you for your work. The process is now complete.</p>";
        } else if (action === "Rejected") {
          subjectAction = "Rejected";
          bodyAction = "has been REJECTED";
          instructions = "<p>Please review the comments and reply to this email with the updated file/comments.</p>";
        } else if (action === "Need Corrections") {
          subjectAction = "Corrections Required";
          bodyAction = "requires some CORRECTIONS";
          instructions = "<p>Please review the comments and reply to this email with the updated file/comments.</p>";
        }

        const vendorDisplayName = dieDrawing.vendorName?.vendorName || "Vendor";
        const jobCardNumber =
          (typeof dieDrawing.jobCardNo === "object"
            ? dieDrawing.jobCardNo?.jobCardNo
            : dieDrawing.jobCardNo) ||
          dieDrawing.reference ||
          "Job Card";
        const displayJobCard = String(jobCardNumber).startsWith("Job Card - ")
          ? jobCardNumber
          : `Job Card - ${jobCardNumber}`;

        const formattedComments = comments
          ? String(comments).replace(/\r?\n/g, "<br/>")
          : "";

        const html = `
          <p>Dear ${vendorDisplayName},</p>
          <p>The Die Drawing for ${displayJobCard} ${bodyAction}.</p>
          ${comments ? `<p style="white-space: pre-wrap; margin: 10px 0;"><b>Requirements / Comments:</b><br/>${formattedComments}</p>` : ""}
          ${linkHtml}
          ${instructions}
          <p>Regards,<br/>Parthoffset Team</p>
        `;
        const replyMsgId = `<plate-reply-${id}-${Date.now()}@parthoffset.com>`;
        try {
          await sendEmail({
            to: recipientEmails,
            subject: `Re: Die Drawing Details - ${jobCardNumber}`,
            html,
            messageId: replyMsgId,
            inReplyTo: dieDrawing.plateMessageId,
            references: dieDrawing.plateMessageId,
          });
          dieDrawing.plateMessageId = replyMsgId;
        } catch (err) {
          logger.error(`Failed to send ${action} email to vendor`, { id, error: err.message });
        }
      }
    }

    dieDrawing.updatedBy = userId;
    await dieDrawing.save();
    await dieDrawing.populate(this.options.defaultPopulate);

    logger.info("Designer action taken", { id, action, userId });

    return dieDrawing;
  }
}

module.exports = new DieDrawingService();