/**
 * fileUpload.js  (core/utils/fileUpload.js)
 * -----------------------------------------------------------------------
 * ⚠️ PATH FIX: Tame aa file ne `core/utils/` ma mukyu che, mara original
 * assumption (`modules/dieDrawing/utils/`) thi alag. Etle UPLOAD_DIR nu
 * path 1 level adjust karyu che (../../ instead of ../../../) — nahi to
 * uploads folder project root ni BAHAR banat.
 * -----------------------------------------------------------------------
 */

const multer = require("multer");
const path = require("path");
const fs = require("fs");
const crypto = require("crypto");

// core/utils -> core -> project root -> uploads/dieDrawing
const UPLOAD_DIR = path.join(__dirname, "../../uploads/dieDrawing");

if (!fs.existsSync(UPLOAD_DIR)) {
  fs.mkdirSync(UPLOAD_DIR, { recursive: true });
}

const ALLOWED_EXTENSIONS = [".cdr", ".pdf", ".zip", ".ai", ".eps"];
const MAX_FILE_SIZE_MB = 100;

const storage = multer.diskStorage({
  destination: (req, file, cb) => {
    cb(null, UPLOAD_DIR);
  },
  filename: (req, file, cb) => {
    const uniqueSuffix = crypto.randomBytes(8).toString("hex");
    const ext = path.extname(file.originalname).toLowerCase();
    cb(null, `plate-${Date.now()}-${uniqueSuffix}${ext}`);
  },
});

function fileFilter(req, file, cb) {
  const ext = path.extname(file.originalname).toLowerCase();
  if (!ALLOWED_EXTENSIONS.includes(ext)) {
    return cb(
      new Error(`Invalid file type "${ext}". Allowed types: ${ALLOWED_EXTENSIONS.join(", ")}`),
      false
    );
  }
  cb(null, true);
}

const upload = multer({
  storage,
  fileFilter,
  limits: { fileSize: MAX_FILE_SIZE_MB * 1024 * 1024 },
});

function buildFileUrl(filename) {
  let base;
  if (process.env.VITE_ENV === 'local' || process.env.NODE_ENV === 'development') {
    base = process.env.VITE_SERVER_URL 
      ? process.env.VITE_SERVER_URL.replace(/\/admin\/?$/, '') 
      : `http://localhost:${process.env.PORT || 4004}`;
  } else {
    base = process.env.PUBLIC_API_BASE_URL 
      || process.env.API_PUBLIC_URL 
      || process.env.BACKEND_PUBLIC_URL;

    if (!base) {
      base = process.env.NODE_ENV === 'production'
        ? 'https://erpapi.parthoffset.shridaay.com'
        : 'https://erpuatapi.parthoffset.shridaay.com';
    }
  }

  // Clean trailing slash
  base = base.replace(/\/$/, '');
  
  return `${base}/uploads/dieDrawing/${filename}`;
}

module.exports = { upload, buildFileUrl, UPLOAD_DIR, ALLOWED_EXTENSIONS };