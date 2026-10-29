const express = require("express");
const multer = require("multer");
const path = require("path");
const fs = require("fs");

const uploadRouter = express.Router();
const UPLOADS = path.resolve(__dirname, "../uploads");
const MAX_FILE_MB = 100; // artwork PDFs are big; the screens upload one file at a time, up to 10 at once

/**
 * Files a browser would run as a page or a script when opened from /uploads (served on the API's own address, which
 * also serves the supplier pages): an uploaded .html with a .js next to it would run as the ERP (stored XSS, review
 * finding 2026-10-29). Refused here; one already stored is served as a sandboxed download (app.js). Judged by the
 * type the static route would send for the name (mime-types, as express.static does), plus the usual extensions.
 */
const ACTIVE_EXTENSIONS = new Set([".html", ".htm", ".shtml", ".xhtml", ".xht", ".js", ".mjs", ".cjs", ".svg", ".svgz", ".xml", ".xsl", ".xslt", ".htc"]);
const ACTIVE_TYPE = /^(text\/html|text\/javascript|application\/(x-)?javascript|(application|text)\/ecmascript|text\/x-component)$|[+/]xml$|svg/i;
const servedType = (fileName) => {
  try {
    return require("mime-types").lookup(fileName) || "";
  } catch (e) {
    return "";
  }
};
const isActiveContent = (fileName) => {
  const name = String(fileName || "");
  return ACTIVE_EXTENSIONS.has(path.extname(name).toLowerCase()) || ACTIVE_TYPE.test(servedType(name));
};

/**
 * ?folderName= as a safe folder under uploads/: letters, digits, "_", "-" and "/" only (no "..", no absolute path,
 * no backslash), e.g. "artWork", "artwork-pages", "production/artwork-feedback". "" → "default"; anything else → null
 * (review finding 2026-10-29: "../" wrote outside uploads/).
 */
const safeFolder = (raw) => {
  const text = String(raw ?? "").trim().replace(/^\/+|\/+$/g, "");
  if (!text) return "default";
  if (text.length > 120 || !/^[A-Za-z0-9_\-/]+$/.test(text)) return null;
  const folder = text.split("/").filter(Boolean).join("/");
  const full = path.resolve(UPLOADS, folder);
  return full.startsWith(UPLOADS + path.sep) ? folder : null;
};

// Middleware to extract `folderName` from query
uploadRouter.use((req, res, next) => {
  const requested = Array.isArray(req.query.folderName) ? req.query.folderName[0] : req.query.folderName;
  const folderName = safeFolder(requested);
  if (!folderName) {
    const message = "Invalid folder name: use letters, digits, - and _ only";
    return res.status(400).json({ message, errors: [message], status: false });
  }
  req.folderName = folderName;
  req.uploadPath = path.join(UPLOADS, folderName);

  // Create folder if not exists
  fs.mkdirSync(req.uploadPath, { recursive: true });

  next();
});

// Multer storage config
const storage = multer.diskStorage({
  destination: function (req, file, cb) {
    // The routes using this set the folder first (here above, or public.routes' fixed feedback folder)
    const folderName = req.folderName || "default";
    const uploadDir = req.uploadPath || path.join(UPLOADS, folderName);
    if (!fs.existsSync(uploadDir)) {
      fs.mkdirSync(uploadDir, { recursive: true });
    }
    cb(null, uploadDir);
  },
  filename: function (req, file, cb) {
    const fileName = `${Date.now()}-${file.originalname.replaceAll(" ", "_")}`;
    file.storedFileName = fileName;
    cb(null, fileName);
  },
});

const upload = multer({
  storage,
  limits: { fileSize: MAX_FILE_MB * 1024 * 1024 }, // 100 MB max file size
  // No web page / script / SVG (see isActiveContent): also guards the public artwork feedback upload
  fileFilter: (req, file, cb) => {
    if (isActiveContent(file.originalname)) {
      return cb(Object.assign(new Error(`"${file.originalname}" cannot be uploaded: web pages, scripts, SVG and XML files are not accepted.`), { statusCode: 400 }));
    }
    return cb(null, true);
  },
});

/** Multer's refusals (type, size) as a 400 the screens can show (fileUpload reads errors[0]) */
const MULTER_MESSAGES = {
  LIMIT_FILE_SIZE: `A file is larger than ${MAX_FILE_MB} MB`,
  LIMIT_FILE_COUNT: "At most 10 files at once",
};
const uploadFiles = (req, res, next) => upload.array("files", 10)(req, res, (err) => {
  if (!err) return next();
  const message = MULTER_MESSAGES[err.code] || err.message || "Upload failed";
  return res.status(err.statusCode || 400).json({ message, errors: [message], status: false });
});

uploadRouter.post("/", uploadFiles, (req, res) => {
  try {
    if (!req.files || req.files.length === 0) {
      return res
        .status(400)
        .json({ message: "No files uploaded", status: false });
    }

    const filePaths = req.files.map(
      (file) => `${req.folderName}/${file.storedFileName}`
    );

    res.json({
      message: "Files uploaded successfully",
      status: true,
      files: filePaths,
    });
  } catch (error) {
    console.log("File Upload Error:", error);
    res.status(500).json({ message: "Internal Server Error", status: false });
  }
});

module.exports = uploadRouter;
module.exports.upload = upload;
module.exports.isActiveContent = isActiveContent;
module.exports.safeFolder = safeFolder;
module.exports.uploadMiddleware = (req, res, next) => {
  // Simple wrapper if needed, but upload.array/single are already middlewares
  next();
};
