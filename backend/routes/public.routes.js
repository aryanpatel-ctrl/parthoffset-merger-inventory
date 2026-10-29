const express = require('express');
const router = express.Router();
const path = require('path');
const fs = require('fs');
const publicArtWorkController = require('../modules/production/controllers/publicArtWork.controller');
const { upload } = require('../utils/upload');





// ArtWork Approval Routes
router.get('/art-work/approval/:id', publicArtWorkController.getForApproval);
router.post('/art-work/approval/:id/submit', publicArtWorkController.submitFeedback);
router.get('/proxy-image', publicArtWorkController.proxyImage);
router.get('/art-work/raw/:fileId', publicArtWorkController.getRawFile);
router.get('/art-work/:id/feedback-images/:version', publicArtWorkController.viewFeedbackImages);
router.get('/download-vendor-attachment/:modelName/:docId/:responseIndex', publicArtWorkController.downloadVendorAttachment);

// Public Upload Route for Feedback Attachments
router.post('/upload-feedback', (req, res, next) => {
  const folderName = 'artwork-feedback-attachments';
  req.folderName = folderName;
  req.uploadPath = path.join(__dirname, '../uploads', folderName);
  if (!fs.existsSync(req.uploadPath)) {
    fs.mkdirSync(req.uploadPath, { recursive: true });
  }
  next();
}, upload.array('files', 5), (req, res) => {
  if (!req.files || req.files.length === 0) {
    return res.status(400).json({ status: false, message: 'No files uploaded' });
  }

  if (req.files.length > 1) {
    // Orphan file cleanup: remove uploaded files from storage if limit exceeded
    req.files.forEach(file => {
      if (file.path && fs.existsSync(file.path)) {
        try { fs.unlinkSync(file.path); } catch (e) {}
      }
    });
    return res.status(400).json({ status: false, message: 'Only one artwork image can be uploaded.' });
  }

  const folderName = req.folderName || 'artwork-feedback-attachments';
  const filePaths = req.files.map(file => `/uploads/${folderName}/${file.storedFileName}`);
  res.json({ status: true, data: filePaths });
});

module.exports = router;
