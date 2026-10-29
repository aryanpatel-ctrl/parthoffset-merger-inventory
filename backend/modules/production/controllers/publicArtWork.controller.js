//Public Artwork Controller

const artWorkService = require('../services/artWork.service');
const asyncHandler = require('../../../core/utils/asyncHandler');
const ApiResponse = require('../../../core/utils/ApiResponse');
const ApiError = require('../../../core/utils/ApiError');
const googleDriveService = require('../../../utils/googleDrive');

const extractGoogleDriveFileId = (url = '') => {
  const patterns = [
    /\/file\/d\/([a-zA-Z0-9_-]+)/i,
    /[?&]id=([a-zA-Z0-9_-]+)/i,
    /\/open\?id=([a-zA-Z0-9_-]+)/i,
    /\/d\/([a-zA-Z0-9_-]+)/i,
  ];




  for (const pattern of patterns) {
    const match = String(url).match(pattern);
    if (match?.[1]) return match[1];
  }

  return null;
};

/**
 * Get ArtWork for public approval
 * @route GET /public/art-work/approval/:id
 */
const getForApproval = asyncHandler(async (req, res) => {
  const cookieKey = req.query.entryId || req.query.token || req.query.version || 'current';
  const cookieName = `approvalSession_${req.params.id}_v${req.query.version || '1'}_${req.query.token?.slice(-8) || 'x'}`;
  const sessionCookieValue = req.cookies?.[cookieName] || null;
  const deviceType = artWorkService._detectDeviceType(req.get('user-agent'));

  // If Authorization header present (admin preview), bypass session lock
  const adminToken = req.headers?.authorization?.split(' ')[1];
  const isAdminRequest = !!adminToken;

  const validationResult = await artWorkService.validateApprovalAccess(
    req.params.id,
    req.query.version,
    req.query.token,
    false,
    isAdminRequest ? null : sessionCookieValue,
    deviceType,
    isAdminRequest
  );

  const artWork = validationResult.artWork;
  if (validationResult.sessionIdToSet) {
    const isSecure = req.secure || req.get('x-forwarded-proto') === 'https';
    res.cookie(cookieName, validationResult.sessionIdToSet, {
      httpOnly: true,
      sameSite: process.env.NODE_ENV === 'production' && isSecure ? 'None' : 'Lax',
      secure: process.env.NODE_ENV === 'production' && isSecure,
      maxAge: 30 * 24 * 60 * 60 * 1000, // 30 days
    });
  }

  // Auto-update status to 'approval_pending' when client opens the link (ONLY for active/latest links)
  if (!validationResult.isReadOnlyLink && ['pending', 'correction_required', 'rejected'].includes(artWork.artWorkStatus)) {
    artWork.artWorkStatus = 'approval_pending';
    await artWork.save();
  }

  // Populate SOB details dynamically
  if (artWork.salesOrderBookingId) {
    try {
      await artWork.populate([
        { path: 'salesOrderBookingId.client' },
        { path: 'salesOrderBookingId.product' },
        { path: 'salesOrderBookingId.category' },
        { path: 'salesOrderBookingId.paperType' },
        { path: 'salesOrderBookingId.frontCoating' },
        { path: 'salesOrderBookingId.backCoating' },
        { path: 'salesOrderBookingId.printingFrontSide.pantoneInkCodes' },
        { path: 'salesOrderBookingId.printingBackSide.pantoneInkCodes' }
      ]);
    } catch (e) {
      console.warn("Populate salesOrderBookingId error:", e);
    }
  }

  // Return only necessary fields for the client
  const clientData = {
    _id: artWork._id,
    artWorkNo: artWork.artWorkNo,
    artWorkNumber: artWork.artWorkNumber,
    orderMode: artWork.orderMode,
    client: artWork.salesOrderBookingId?.client || artWork.client,
    product: artWork.salesOrderBookingId?.product || artWork.product,
    category: artWork.salesOrderBookingId?.category || artWork.category,
    paperType: artWork.salesOrderBookingId?.paperType || artWork.paperType,
    artworkImage: artWork.artworkImage,
    sendForApproval: {
      googleDriveLink: artWork.sendForApproval?.googleDriveLink,
      googleDriveLinks: artWork.sendForApproval?.googleDriveLinks || [],
      artworkPages: artWork.sendForApproval?.artworkPages || [],
      isAttachmentRequired: Boolean(artWork.sendForApproval?.isAttachmentRequired),
    },
    googleDriveLink: artWork.sendForApproval?.googleDriveLink,
    googleDriveLinks: artWork.sendForApproval?.googleDriveLinks || [],
    artworkPages: artWork.sendForApproval?.artworkPages || [],
    currentVersion: artWork.currentVersion,
    isReadOnlyLink: Boolean(validationResult.isReadOnlyLink),
    isLatestLink: Boolean(validationResult.isLatestLink),
    versions: (artWork.versions || []).map((version) => ({
      _id: version._id,
      versionNumber: version.versionNumber,
      artworkImage: version.artworkImage,
      googleDriveLink: version.googleDriveLink,
      googleDriveLinks: version.googleDriveLinks,
      artworkPages: version.artworkPages || [],
      approvalToken: version.approvalToken,
      clientDecision: version.clientDecision,
      clientNotes: version.clientNotes,
      clientAnnotations: version.clientAnnotations,
      clientAttachments: version.clientAttachments || [],
      clientName: version.clientName,
      sentAt: version.sentAt,
      decisionAt: version.decisionAt,
      isAttachmentRequired: Boolean(version.isAttachmentRequired),
    })),
    batches: (artWork.salesOrderBookingId?.batches && artWork.salesOrderBookingId.batches.length > 0) ? artWork.salesOrderBookingId.batches : (artWork.batches || []),
    gsm: artWork.salesOrderBookingId?.gsm ?? artWork.gsm,
    totalQuantity: artWork.salesOrderBookingId?.totalQuantity ?? artWork.totalQuantity,
    nvz: artWork.nvz || [],
    otherNvz: artWork.otherNvz,
    coatingType: artWork.product?.coatingType,
    processColour: artWork.product?.processColour,
    size: artWork.salesOrderBookingId?.sizeInMm || artWork.product?.size || artWork.size,
    salesOrderBooking: artWork.salesOrderBookingId,
    designerName: artWork.sendForApproval?.designerName,
    isViewerMode: !!validationResult.isViewerMode,
  };

  ApiResponse.success('ArtWork fetched successfully', clientData).send(res);
});

/**
 * Submit client feedback for ArtWork
 * @route POST /public/art-work/approval/:id/submit
 */
const submitFeedback = asyncHandler(async (req, res) => {
  const { decision, notes, annotations, annotatedImages, clientAttachments, clientSignature, clientName, exactActionTime } = req.body;

  if (!decision) {
    throw ApiError.badRequest('Decision is required');
  }

  const cookieKey = req.query.entryId || req.query.token || req.query.version || 'current';
  const cookieName = `approvalSession_${req.params.id}_v${req.query.version || '1'}_${req.query.token?.slice(-8) || 'x'}`;
  const sessionCookieValue = req.cookies?.[cookieName] || null;
  const deviceType = artWorkService._detectDeviceType(req.get('user-agent'));

  const adminToken = req.headers?.authorization?.split(' ')[1];
  const isAdminRequest = !!adminToken;

  await artWorkService.validateApprovalAccess(
    req.params.id,
    req.query.version,
    req.query.token,
    true, // isSubmit
    isAdminRequest ? null : sessionCookieValue,
    deviceType,
    isAdminRequest
  );

  const result = await artWorkService.submitClientFeedback(req.params.id, {
    decision,
    notes,
    annotations,
    annotatedImages,
    clientAttachments,
    clientSignature,
    clientName,
    exactActionTime,
    token: req.query.token,
    version: req.query.version,
    publicOrigin: req.get('origin'),
    forwardedHost: req.get('x-forwarded-host'),
    forwardedProto: req.get('x-forwarded-proto'),
    host: req.get('host'),
    protocol: req.protocol,
  });

  ApiResponse.success('Feedback submitted successfully', result).send(res);
});

/**
 * Proxy Google Drive image to bypass CORS
 * @route GET /api/public/proxy-image
 */
const proxyImage = asyncHandler(async (req, res) => {
  const { url } = req.query;
  if (!url) throw ApiError.badRequest('URL is required');

  const fileId = extractGoogleDriveFileId(url);

  const isThumbnailRequest = url.includes('thumbnail');

  if (fileId && !isThumbnailRequest) {
    const driveFile = await googleDriveService.downloadFile(fileId);
    if (driveFile?.buffer) {
      res.set('Content-Type', driveFile.mimeType);
      res.set('Cache-Control', 'public, max-age=86400');
      res.set('Access-Control-Allow-Origin', '*');
      return res.send(driveFile.buffer);
    }
  }

  try {
    const axios = require('axios');
    let fetchUrl = url;

    // If it's a Drive link and we have a fileId, try the public download endpoint instead of the viewer HTML
    // However, if it's explicitly a thumbnail request, keep the original thumbnail URL
    if (fileId && !isThumbnailRequest) {
      fetchUrl = `https://drive.google.com/uc?export=download&id=${fileId}`;
    }

    const response = await axios.get(fetchUrl, {
      responseType: 'arraybuffer',
      headers: { 'User-Agent': 'Mozilla/5.0' },
      maxRedirects: 5 // follow redirects for drive
    });

    const contentType = response.headers['content-type'] || '';

    // If Google Drive returns an HTML page (like a virus scan warning or login page), fail gracefully
    if (contentType.includes('text/html')) {
      return res.status(403).send('Could not proxy image: File is private or too large to download automatically.');
    }

    res.set('Content-Type', contentType || 'image/jpeg');
    res.set('Cache-Control', 'public, max-age=86400');
 
    res.set('Access-Control-Allow-Origin', '*');
    res.set('Cross-Origin-Resource-Policy', 'cross-origin');
    res.set('Cross-Origin-Embedder-Policy', 'credentialless');
    res.send(response.data);
  } catch (error) {
    res.status(500).send('Proxy failed to fetch the image');
  }
});

/**
 * Proxy raw bytes of a Google Drive file to bypass CORS for PDF rendering
 * @route GET /api/public/art-work/raw/:fileId
 */
const getRawFile = asyncHandler(async (req, res) => {
  const { fileId } = req.params;
  try {
    // 1. Try using the Google Drive service first (with service account auth) if available
    const googleDriveService = require('../../../utils/googleDrive');
    const hasServiceAccount = googleDriveService && googleDriveService.drive;

    if (hasServiceAccount) {
      const driveFile = await googleDriveService.downloadFile(fileId);
      if (driveFile && driveFile.buffer) {
        res.setHeader('Content-Type', driveFile.mimeType || 'application/pdf');
        res.setHeader('Cache-Control', 'public, max-age=86400');
        res.setHeader('Access-Control-Allow-Origin', '*');
        res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
        res.setHeader('Cross-Origin-Embedder-Policy', 'credentialless');
        return res.send(driveFile.buffer);
      }
    }

    // 2. Fallback to unauthenticated download with virus scan warning handling
    const axios = require('axios');
    const driveUrl = `https://drive.google.com/uc?id=${fileId}&export=download`;

    let response = await axios({
      method: 'GET',
      url: driveUrl,
      responseType: 'arraybuffer',
      maxRedirects: 5,
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36'
      }
    });

    let finalContentType = 'application/pdf';
    const contentType = response.headers['content-type'] || '';
    if (contentType.includes('text/html')) {
      const contentString = response.data.toString('utf-8');
      
      let confirmToken = '';
      let uuidToken = '';
      
      const queryMatch = contentString.match(/confirm=([a-zA-Z0-9_-]+)/);
      if (queryMatch && queryMatch[1]) {
        confirmToken = queryMatch[1];
      } else {
        const inputConfirmMatch = contentString.match(/name="confirm"\s+value="([^"]+)"/) || contentString.match(/value="([^"]+)"\s+name="confirm"/);
        if (inputConfirmMatch) {
          confirmToken = inputConfirmMatch[1];
        }
        const inputUuidMatch = contentString.match(/name="uuid"\s+value="([^"]+)"/) || contentString.match(/value="([^"]+)"\s+name="uuid"/);
        if (inputUuidMatch) {
          uuidToken = inputUuidMatch[1];
        }
      }

      if (confirmToken) {
        const downloadUrl = `https://drive.usercontent.google.com/download?id=${fileId}&export=download&confirm=${confirmToken}${uuidToken ? `&uuid=${uuidToken}` : ''}`;
        
        const streamResponse = await axios({
          method: 'GET',
          url: downloadUrl,
          responseType: 'stream',
          maxRedirects: 5,
          headers: {
            'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36'
          }
        });
        finalContentType = streamResponse.headers['content-type'] || 'application/pdf';
        response = streamResponse;
      } else {
        return res.status(403).send('Google Drive file is private or access is denied. Ensure the file is shared as "Anyone with the link can view" or configure the backend Google Drive service account key at backend/config/google-drive-key.json.');
      }
    } else {
      finalContentType = contentType;
      const { Readable } = require('stream');
      const stream = Readable.from(response.data);
      response = { data: stream };
    }

    if (finalContentType.includes(';')) {
      finalContentType = finalContentType.split(';')[0].trim();
    }

    if (!finalContentType || finalContentType.includes('octet-stream')) {
      finalContentType = 'application/pdf';
    }

    res.setHeader('Content-Type', finalContentType);
    res.setHeader('Cache-Control', 'public, max-age=86400');
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
    res.setHeader('Cross-Origin-Embedder-Policy', 'credentialless');

    response.data.pipe(res);
  } catch (err) {
    console.error("Failed to proxy raw file from Google Drive", err.message || err);
    res.status(500).json({ error: 'Failed to fetch file from Drive' });
  }
});

const downloadVendorAttachment = asyncHandler(async (req, res) => {
  const { modelName, docId, responseIndex } = req.params;
  const processApprovalModels = require('../../../modules/process_approval/models');
  const Model = processApprovalModels[modelName] || processApprovalModels.DieDrawing;

  const doc = await Model.findById(docId);
  if (!doc) throw ApiError.notFound("Document not found");

  const idx = Number(responseIndex) || 0;
  const vr = doc.vendorResponses?.[idx];
  if (!vr) throw ApiError.notFound("Vendor response not found");

  if (vr.fileUrl && (vr.fileUrl.startsWith("http://") || vr.fileUrl.startsWith("https://"))) {
    const isSelfOrLocal = vr.fileUrl.includes('localhost') || 
                          vr.fileUrl.includes('127.0.0.1') || 
                          vr.fileUrl.includes('/download-vendor-attachment/');
    if (!isSelfOrLocal) {
      return res.redirect(vr.fileUrl);
    }
  }

  // Fast check: look in uploads/vendor_attachments first
  const fs = require('fs');
  const path = require('path');
  const uploadDir = path.join(__dirname, '../../../uploads/vendor_attachments');
  if (fs.existsSync(uploadDir)) {
    const files = fs.readdirSync(uploadDir);
    const prefix = `${docId}_${idx}_`;
    const matchingFiles = files.filter(f => f.startsWith(prefix));
    if (matchingFiles.length > 0) {
      const matched = matchingFiles[0];
      const filePath = path.join(uploadDir, matched);
      const cleanFileName = matched.substring(prefix.length) || "attachment.cdr";
      return res.download(filePath, cleanFileName);
    }
  }

  // Strict 3-second timeout for IMAP to prevent endless browser loading
  const imap = require('imap-simple');
  const simpleParser = require('mailparser').simpleParser;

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
      tls: process.env.IMAP_TLS !== 'false',
      tlsOptions: { rejectUnauthorized: false },
      authTimeout: 3000,
      connTimeout: 3000
    }
  };

  let connection;
  try {
    if (!vr.emailMessageId) {
      return res.status(404).send("Attachment file not available for instant download.");
    }

    connection = await imap.connect(config);
    await connection.openBox('INBOX');

    const cleanMsgId = String(vr.emailMessageId).replace(/^<+|>+$/g, '');
    const fetchOptions = { bodies: [''], markSeen: false };

    // Search specifically for this message ID
    let messages = await connection.search([['HEADER', 'MESSAGE-ID', vr.emailMessageId]], fetchOptions);

    if (!messages || messages.length === 0) {
      const alternateMsgId = vr.emailMessageId.includes('<') ? cleanMsgId : `<${cleanMsgId}>`;
      messages = await connection.search([['HEADER', 'MESSAGE-ID', alternateMsgId]], fetchOptions);
    }

    if (messages && messages.length > 0) {
      const rawPart = messages[0].parts.find(p => p.which === '');
      if (rawPart) {
        const parsedMail = await simpleParser(rawPart.body);
        if (parsedMail.attachments && parsedMail.attachments.length > 0) {
          const att = parsedMail.attachments[0];
          const filename = att.filename || "attachment.cdr";
          res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
          res.setHeader("Content-Type", att.contentType || "application/octet-stream");
          if (connection) connection.end();
          return res.send(att.content);
        }
      }
    }
  } catch (err) {
    console.error("IMAP download error:", err.message);
  } finally {
    if (connection) {
      try { connection.end(); } catch (e) {}
    }
  }

  return res.status(404).send("Attachment file not available for instant download.");
});

module.exports = {
  getForApproval,
  submitFeedback,
  proxyImage,
  getRawFile,
  downloadVendorAttachment,
  viewFeedbackImages: asyncHandler(async (req, res) => {
    const html = await artWorkService.getFeedbackImagesHtml(req.params.id, req.params.version);
    res.setHeader('Content-Type', 'text/html');
    res.send(html);
  })
};
