const imap = require('imap-simple');
const simpleParser = require('mailparser').simpleParser;
const logger = require('./logger');
const mongoose = require('mongoose');

// Ensure Vendor & User models are registered with Mongoose before populating
require('../../modules/master/models/vendor.model');
require('../models/user.model');

const notificationService = require('../../modules/notification/services/notification.service');
const { DieDrawing, Foils, CoatingPlate, Emboss, PrintingPlate } = require('../../modules/process_approval/models');

class EmailPoller {
  constructor() {
    this.processedMessageIds = new Set();
    this.lastUid = null;
  }

  async checkInbox() {
    let defaultImapHost = 'imap.gmail.com';
    if (process.env.SMTP_HOST && process.env.SMTP_HOST.includes('office365.com')) {
      defaultImapHost = 'outlook.office365.com';
    }

    const config = {
      imap: {
        user: process.env.IMAP_USER || process.env.PROCESS_SMTP_USER || process.env.SMTP_USER,
        password: process.env.IMAP_PASS || process.env.PROCESS_SMTP_PASS || process.env.SMTP_PASS,
        host: process.env.IMAP_HOST || defaultImapHost,
        port: Number(process.env.IMAP_PORT) || 993,
        tls: process.env.IMAP_TLS !== 'false', // true by default
        tlsOptions: { rejectUnauthorized: false },
        authTimeout: 10000
      }
    };

    if (!config.imap.user || !config.imap.password) {
      logger.warn('EmailPoller: Missing IMAP credentials. Polling skipped.');
      return;
    }

    let connection;
    try {
      connection = await imap.connect(config);
      if (connection) {
        connection.on('error', (err) => {
          logger.error('EmailPoller: Connection error:', err);
        });
        if (connection.imap) {
          connection.imap.on('error', (err) => {
            logger.error('EmailPoller: Underlying IMAP socket error:', err);
          });
        }
      }
      const box = await connection.openBox('INBOX');

      // Use UID range search to fetch ONLY genuinely new messages:
      // - 100% lightweight (0 bytes downloaded when no new email arrives)
      // - Never misses a message even if opened/read in Gmail/Outlook
      // - Prevents any ConnectionTimeoutError or heavy data load
      let searchCriteria = ['UNSEEN'];
      if (box && box.uidnext) {
        if (!this.lastUid) {
          // On first run after startup, check the last 5 messages to catch any reply sent while restarting
          this.lastUid = Math.max(1, box.uidnext - 5);
        }
        searchCriteria = [['UID', `${this.lastUid + 1}:*`]];
      }

      const fetchOptions = {
        bodies: [''],
        markSeen: true
      };

      const messages = await connection.search(searchCriteria, fetchOptions);

      if (box && box.uidnext && box.uidnext > 1) {
        this.lastUid = Math.max(this.lastUid || 1, box.uidnext - 1);
      }

      for (const item of messages) {
        if (item.attributes?.uid && item.attributes.uid > this.lastUid) {
          this.lastUid = item.attributes.uid;
        }

        try {
          const rawPart = item.parts.find(p => p.which === '');
          if (!rawPart) continue;

          // Pass the FULL raw email to simpleParser so it handles all boundaries and headers
          const parsedMail = await simpleParser(rawPart.body);
          const msgId = parsedMail.messageId || '';

          if (msgId && this.processedMessageIds.has(msgId)) {
            continue; // Fast skip: already processed in this server session
          }

          const inReplyToHeader = parsedMail.inReplyTo || [];
          const referencesHeader = parsedMail.references || [];
          const subjectHeader = parsedMail.subject || '';
          
          await this.processIncomingEmail(parsedMail, item, inReplyToHeader, referencesHeader, subjectHeader);

          if (msgId) {
            this.processedMessageIds.add(msgId);
            if (this.processedMessageIds.size > 1000) {
              const firstVal = this.processedMessageIds.values().next().value;
              this.processedMessageIds.delete(firstVal);
            }
          }

        } catch (msgErr) {
          logger.error('EmailPoller: Error processing message:', msgErr);
        }
      }

      connection.end();
    } catch (err) {
      logger.error('EmailPoller: Connection error:', err);
      if (connection) connection.end();
    }
  }

  isBounceEmail(mail, rawComments = '') {
    if (!mail && !rawComments) return false;

    const fromText = (
      (mail?.from?.text || '') + ' ' + 
      (mail?.from?.address || '') + ' ' + 
      JSON.stringify(mail?.from || {})
    ).toLowerCase();

    const subject = (mail?.subject || '').toLowerCase();

    let fullBody = (
      (mail?.text || '') + ' ' + 
      (mail?.html || '') + ' ' + 
      (mail?.textAsHtml || '') + ' ' + 
      String(rawComments || '')
    );

    if (mail?.attachments && Array.isArray(mail.attachments)) {
      mail.attachments.forEach(att => {
        if (att.content) {
          fullBody += ' ' + att.content.toString();
        }
      });
    }

    fullBody = fullBody.toLowerCase();

    // 1. Check sender
    if (
      fromText.includes('mailer-daemon') ||
      fromText.includes('postmaster') ||
      fromText.includes('mail delivery subsystem') ||
      fromText.includes('googlemail') ||
      fromText.includes('daemon') ||
      fromText.includes('noreply') ||
      fromText.includes('no-reply')
    ) {
      return true;
    }

    // 2. Check subject patterns
    const bounceSubjectPatterns = [
      'delivery status notification',
      'undelivered mail',
      'mail delivery failed',
      'address not found',
      'failure notice',
      'nondeliverable',
      'returned mail',
      'delivery failure',
      'mail delivery system'
    ];
    if (bounceSubjectPatterns.some(pattern => subject.includes(pattern))) {
      return true;
    }

    // 3. Check body text patterns
    const bounceBodyPatterns = [
      'address not found',
      'recipient does not exist',
      'email account that you tried to reach does not exist',
      'mail delivery failed',
      'recipient address rejected',
      '550 5.1.1',
      '554 5.7.1',
      'user unknown',
      'delivery has failed',
      'could not be delivered',
      'was not delivered',
      'wasn\'t delivered',
      'unable to receive mail',
      'failed status',
      'diagnostic-code',
      'gsmtp',
      'action: failed'
    ];
    if (bounceBodyPatterns.some(pattern => fullBody.includes(pattern))) {
      return true;
    }

    return false;
  }

  cleanEmailBody(rawText) {
    if (!rawText) return "";

    let text = String(rawText);

    // If HTML, strip HTML tags if plain text format is unavailable
    if (text.includes('<') && text.includes('>')) {
      text = text.replace(/<style[\s\S]*?<\/style>/gi, '')
                 .replace(/<script[\s\S]*?<\/script>/gi, '')
                 .replace(/<br\s*[\/]?>/gi, '\n')
                 .replace(/<\/p>/gi, '\n\n')
                 .replace(/<[^>]+>/g, '');
    }

    // 1. "On <date> <user> wrote:" patterns (handles same line, newlines, Gmail/Outlook/Thunderbird/Apple Mail)
    const onWroteRegex = /\bOn\s+[A-Za-z0-9,:\s\-\/\\@<>."']{3,250}?\bwrote:/i;
    const onWroteMatch = text.match(onWroteRegex);
    if (onWroteMatch) {
      text = text.substring(0, onWroteMatch.index);
    }

    // 2. Standard email headers: "From: ...", "Sent: ...", "Subject: ...", "To: ..."
    const headerBlockRegex = /\b(From|Sent|To|Subject):\s+[^\n]{1,200}/i;
    const headerMatch = text.match(headerBlockRegex);
    if (headerMatch) {
      text = text.substring(0, headerMatch.index);
    }

    // 3. Quoted line blocks starting with '>'
    const quotedLinesRegex = /(?:\r?\n|^)\s*>+/;
    const quotedMatch = text.match(quotedLinesRegex);
    if (quotedMatch) {
      text = text.substring(0, quotedMatch.index);
    }

    // 4. Separators like "--- Original Message ---", "______", "Sent from my..."
    const separatorRegex = /(?:---+\s*Original Message\s*---+|____+|\bSent from my (?:iPhone|iPad|Android|Galaxy|mobile device|Mail for Windows)\b)/i;
    const sepMatch = text.match(separatorRegex);
    if (sepMatch) {
      text = text.substring(0, sepMatch.index);
    }

    return text.trim();
  }

  async processIncomingEmail(mail, item, inReplyToHeader, referencesHeader, subjectHeader) {
    const inReplyTo = inReplyToHeader || mail.inReplyTo || [];
    const references = referencesHeader || mail.references || [];
    const messageIds = [...(Array.isArray(inReplyTo) ? inReplyTo : [inReplyTo]), ...(Array.isArray(references) ? references : [references])];
    
    let docId = null;
    let modelName = 'DieDrawing';

    // Find specific message ID pattern across all Process Approval modules
    for (const msgId of messageIds) {
      if (typeof msgId === 'string' && msgId.includes('<')) {
        let match = msgId.match(/<plate-(?:.*-)?([a-fA-F0-9]{24})-/);
        if (match && match[1] && mongoose.Types.ObjectId.isValid(match[1])) { docId = match[1]; modelName = 'DieDrawing'; break; }
        match = msgId.match(/<foils-(?:.*-)?([a-fA-F0-9]{24})-/);
        if (match && match[1] && mongoose.Types.ObjectId.isValid(match[1])) { docId = match[1]; modelName = 'Foils'; break; }
        match = msgId.match(/<coatingplate-(?:.*-)?([a-fA-F0-9]{24})-/);
        if (match && match[1] && mongoose.Types.ObjectId.isValid(match[1])) { docId = match[1]; modelName = 'CoatingPlate'; break; }
        match = msgId.match(/<emboss-(?:.*-)?([a-fA-F0-9]{24})-/);
        if (match && match[1] && mongoose.Types.ObjectId.isValid(match[1])) { docId = match[1]; modelName = 'Emboss'; break; }
        match = msgId.match(/<printingplate-(?:.*-)?([a-fA-F0-9]{24})-/);
        if (match && match[1] && mongoose.Types.ObjectId.isValid(match[1])) { docId = match[1]; modelName = 'PrintingPlate'; break; }
      }
    }

    if (!docId) {
      // Check subject for "(Ref: <id>)"
      const subject = subjectHeader || mail.subject || '';
      const match = subject.match(/\(Ref:\s*([a-fA-F0-9]{24})\)/);
      if (match && match[1]) {
        docId = match[1];
      }
    }

    if (!docId || !mongoose.Types.ObjectId.isValid(docId)) {
      return;
    }

    // Lookup matching document across Process Approval modules
    let plateDoc = null;
    if (modelName === 'DieDrawing') plateDoc = await DieDrawing.findById(docId).populate('vendorName');
    else if (modelName === 'Foils') plateDoc = await Foils.findById(docId).populate('vendorName');
    else if (modelName === 'CoatingPlate') plateDoc = await CoatingPlate.findById(docId).populate('vendorName');
    else if (modelName === 'Emboss') plateDoc = await Emboss.findById(docId).populate('vendorName');
    else if (modelName === 'PrintingPlate') plateDoc = await PrintingPlate.findById(docId).populate('vendorName');

    if (!plateDoc) {
      // Fallback search across all 5 models
      plateDoc = await DieDrawing.findById(docId).populate('vendorName');
      if (plateDoc) modelName = 'DieDrawing';
      else {
        plateDoc = await Foils.findById(docId).populate('vendorName');
        if (plateDoc) modelName = 'Foils';
        else {
          plateDoc = await CoatingPlate.findById(docId).populate('vendorName');
          if (plateDoc) modelName = 'CoatingPlate';
          else {
            plateDoc = await Emboss.findById(docId).populate('vendorName');
            if (plateDoc) modelName = 'Emboss';
            else {
              plateDoc = await PrintingPlate.findById(docId).populate('vendorName');
              if (plateDoc) modelName = 'PrintingPlate';
            }
          }
        }
      }
    }

    if (!plateDoc) {
      logger.warn(`EmailPoller: ${modelName} document ${docId} not found in database.`);
      return;
    }

    let rawComments = mail.text || mail.html || "No text content provided";

    // ------------------------------------------------------------------------
    // HANDLING AUTOMATIC EMAIL DELIVERY FAILURES (BOUNCES)
    // ------------------------------------------------------------------------
    if (this.isBounceEmail(mail, rawComments)) {
      logger.warn(`EmailPoller: Automatic delivery failure (bounce) email detected for ${modelName} ${docId}`);

      const fullText = ((mail.text || '') + ' ' + (mail.html || '') + ' ' + (mail.subject || '') + ' ' + String(rawComments)).toLowerCase();
      let vendorDoc = plateDoc.vendorName || plateDoc.vendorId;
      if (vendorDoc && (typeof vendorDoc === 'string' || mongoose.Types.ObjectId.isValid(vendorDoc))) {
        try {
          const Vendor = mongoose.model('Vendor');
          vendorDoc = await Vendor.findById(vendorDoc);
        } catch (err) {
          logger.warn("EmailPoller: Failed to fetch vendor document by ID in bounce processing", err);
        }
      }
      const vendorEmail = (vendorDoc?.vendorEmail || vendorDoc?.email || '').toLowerCase();
      const manualEmail = (plateDoc.emailRecipients?.manualEmail || '').toLowerCase();

      let vendorFailed = false;
      let ccFailed = false;

      if (vendorEmail && fullText.includes(vendorEmail)) {
        vendorFailed = true;
      }
      if (manualEmail && fullText.includes(manualEmail)) {
        ccFailed = true;
      }

      if (!vendorFailed && !ccFailed) {
        if (plateDoc.emailRecipients?.sendToVendor) vendorFailed = true;
        if (plateDoc.emailRecipients?.sendToManual) ccFailed = true;
        if (!vendorFailed && !ccFailed) vendorFailed = true;
      }

      const failureMessages = [];
      if (vendorFailed) {
        failureMessages.push("Vendor email address not found. Email could not be delivered.");
      }
      if (ccFailed) {
        failureMessages.push("CC email address not found. Email could not be delivered.");
      }

      const bounceComments = failureMessages.join(" ");

      // Clean up any old bounce entries accidentally saved to vendorResponses
      if (plateDoc.vendorResponses && Array.isArray(plateDoc.vendorResponses)) {
        const initialCount = plateDoc.vendorResponses.length;
        const bounceMsgId = mail.messageId || '';
        plateDoc.vendorResponses = plateDoc.vendorResponses.filter(r => {
          if (bounceMsgId && r.emailMessageId && r.emailMessageId === bounceMsgId) return false;
          const rText = (r.comments || '').toLowerCase();
          if (rText.includes('address not found') || rText.includes('550 5.1.1') || rText.includes('wasn\'t delivered') || rText.includes('unable to receive mail')) {
            return false;
          }
          return true;
        });

        // Reset plateStatus if vendorResponses is now empty or no valid vendor responses remain
        if (plateDoc.vendorResponses.length === 0 && plateDoc.plateStatus === "Vendor Response Received") {
          plateDoc.plateStatus = "Sent to Vendor";
        }
      }

      // Deduplication check for bounce log
      const alreadyLoggedBounce = (plateDoc.plateLogs || []).some(log => {
        return (log.action === "Email Delivery Failure" || log.action === "Delivery Failed") &&
               (log.comments || '').trim() === bounceComments.trim();
      });

      if (!alreadyLoggedBounce) {
        plateDoc.plateLogs.push({
          action: "Email Delivery Failure",
          performedByRole: "System",
          performedByName: "System",
          comments: bounceComments,
          timestamp: new Date(),
        });
      }

      await plateDoc.save();
      logger.info(`EmailPoller: Recorded Email Delivery Failure for ${modelName} ${docId}`);
      return; // CRITICAL: Stop execution so bounce is NEVER treated as a Vendor Reply
    }

    // ------------------------------------------------------------------------
    // HANDLING GENUINE VENDOR REPLIES
    // ------------------------------------------------------------------------
    logger.info(`EmailPoller: Processing genuine vendor reply for ${modelName} ${docId}`);
    let comments = mail.text || mail.html || "No text content provided";
    
    if (comments) {
      comments = this.cleanEmailBody(comments);
    }
    
    const googleDriveService = require('../../utils/googleDrive');
    const os = require('os');
    const fs = require('fs');
    const path = require('path');

    let fileUrl = null;
    const driveFolder = plateDoc.plateFileUrl || plateDoc.googleDriveLink || process.env.GOOGLE_DRIVE_FOLDER_ID;

    if (mail.attachments && mail.attachments.length > 0) {
      const uploadedDriveLinks = [];
      const vendorAttachmentDir = path.join(__dirname, '../../uploads/vendor_attachments');
      if (!fs.existsSync(vendorAttachmentDir)) {
        try { fs.mkdirSync(vendorAttachmentDir, { recursive: true }); } catch (e) {}
      }
      const responseIdx = (plateDoc.vendorResponses || []).length;

      for (let idx = 0; idx < mail.attachments.length; idx++) {
        const att = mail.attachments[idx];
        if (att.content && Buffer.isBuffer(att.content)) {
          const rawName = att.filename || `attachment_${idx + 1}.cdr`;
          const safeName = rawName.replace(/[^a-zA-Z0-9._-]/g, '_');
          
          // Save a persistent local copy in uploads/vendor_attachments for instant download
          const localFileName = `${plateDoc._id}_${responseIdx}_${safeName}`;
          const localFilePath = path.join(vendorAttachmentDir, localFileName);
          try {
            fs.writeFileSync(localFilePath, att.content);
          } catch (writeErr) {
            logger.error(`EmailPoller: Failed to save local vendor attachment: ${writeErr.message}`);
          }

          // Also attempt Google Drive upload if configured
          if (driveFolder && googleDriveService && googleDriveService.drive) {
            try {
              const driveLink = await googleDriveService.uploadFile(driveFolder, localFilePath, rawName);
              if (driveLink) {
                uploadedDriveLinks.push(driveLink);
              }
            } catch (uploadErr) {
              logger.error(`EmailPoller: Failed to upload attachment to Google Drive`, uploadErr);
            }
          }
        }
      }

      if (uploadedDriveLinks.length > 0) {
        fileUrl = uploadedDriveLinks.join(', ');
      } else {
        fileUrl = `/api/public/download-vendor-attachment/${modelName}/${plateDoc._id}/${responseIdx}`;
      }
    }

    if (comments) {
      const urlRegex = /(https?:\/\/[^\s]+)/g;
      const urls = comments.match(urlRegex);
      if (urls && urls.length > 0) {
        if (!fileUrl || fileUrl.startsWith("Attachment:")) {
          fileUrl = urls[0];
        }
        comments = comments.replace(urlRegex, '').trim();
      }
    }

    const incomingMsgId = mail.messageId || '';
    const alreadyLogged = (plateDoc.vendorResponses || []).some(r => {
      if (incomingMsgId && r.emailMessageId && r.emailMessageId === incomingMsgId) {
        return true;
      }
      const isSameComments = (r.comments || '').trim() === (comments || '').trim();
      const isSameFile = (r.fileUrl || '').trim() === (fileUrl || '').trim();
      const isRecent = r.receivedAt && (Math.abs(new Date() - new Date(r.receivedAt)) < 180000);
      return isSameComments && isSameFile && isRecent;
    }) || (plateDoc.plateLogs || []).some(log => {
      if (log.action === "Vendor Replied") {
        const isSameComments = (log.comments || '').trim() === (comments || '').trim();
        const isSameFile = (log.fileUrl || '').trim() === (fileUrl || '').trim();
        const isRecent = log.timestamp && (Math.abs(new Date() - new Date(log.timestamp)) < 180000);
        return isSameComments && isSameFile && isRecent;
      }
      return false;
    });

    if (alreadyLogged) {
      if (incomingMsgId) {
        this.processedMessageIds.add(incomingMsgId);
      }
      logger.info(`EmailPoller: Skipping duplicate email response for ${modelName} ${docId} (messageId: ${incomingMsgId})`);
      return;
    }

    if (plateDoc.vendorResponses && Array.isArray(plateDoc.vendorResponses)) {
      plateDoc.vendorResponses.push({
        comments,
        fileUrl,
        emailFrom: mail.from?.text || '',
        emailMessageId: incomingMsgId,
        receivedAt: new Date()
      });
    }

    plateDoc.plateStatus = "Vendor Response Received";
    if (!plateDoc.plateTimestamps) plateDoc.plateTimestamps = {};
    plateDoc.plateTimestamps.vendorResponseDate = new Date();

    const vendorDoc = plateDoc.vendorName || plateDoc.vendorId;
    plateDoc.plateLogs.push({
      action: "Vendor Replied",
      performedByRole: "Vendor",
      performedByName: vendorDoc?.vendorName || "Vendor",
      comments: comments || "Replied via Email",
      fileUrl: fileUrl,
      timestamp: new Date(),
    });

    plateDoc.plateFileUrl = "";
    plateDoc.plateRequirements = "";

    await plateDoc.save();

    if (plateDoc.designer) {
      try {
        const designerUserId = plateDoc.designer._id || plateDoc.designer;
        await notificationService.createNotification({
          recipientUserId: designerUserId,
          type: "System Notification",
          message: `Vendor has replied to ${modelName} (Ref: ${plateDoc._id})`,
          createdBy: "System"
        });
      } catch (notifErr) {
        logger.error("EmailPoller: Failed to send notification", notifErr);
      }
    }
  }
}

module.exports = new EmailPoller();
