/**
 * Where uploaded files live (user decision 2026-10-24): Cloudinary when its keys are set (CLOUDINARY_CLOUD_NAME,
 * CLOUDINARY_API_KEY, CLOUDINARY_API_SECRET), else the server's uploads/ folder. Render's free disk is wiped on every
 * restart, so the live system needs Cloudinary; local runs and tests work on disk.
 *
 * Files are private on Cloudinary ("authenticated" raw files): nobody opens them by URL. The ERP streams a file to a
 * signed-in user (send), fetching it from Cloudinary with a signed link valid for a minute. On disk they are private
 * too: the public /uploads route refuses their folders (app.js PRIVATE_UPLOAD_FOLDERS, e.g. 'attachments'), so they
 * are only ever streamed by send.
 *
 * A stored file is { provider: 'cloudinary' | 'disk', key, size }: key = the Cloudinary public id, or the path under
 * uploads/ (older files without provider are on disk, key = their fileUrl).
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const logger = require('./logger');

const UPLOADS = path.resolve(__dirname, '../../uploads');
const FOLDER_ROOT = (process.env.CLOUDINARY_FOLDER || 'parthoffset-erp').replace(/^\/+|\/+$/g, '');

const isCloud = () => !!(process.env.CLOUDINARY_CLOUD_NAME && process.env.CLOUDINARY_API_KEY && process.env.CLOUDINARY_API_SECRET);
const cloud = () => {
  const { v2 } = require('cloudinary');
  v2.config({ cloud_name: process.env.CLOUDINARY_CLOUD_NAME, api_key: process.env.CLOUDINARY_API_KEY, api_secret: process.env.CLOUDINARY_API_SECRET, secure: true });
  return v2;
};

/** "Spec sheet (v2).pdf" -> "Spec-sheet-v2.pdf" (kept short; the original name is stored separately) */
const safeName = (name) => {
  const ext = path.extname(String(name || '')).toLowerCase().replace(/[^.a-z0-9]/g, '').slice(0, 10);
  const base = path.basename(String(name || 'file'), path.extname(String(name || ''))).replace(/[^a-zA-Z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'file';
  return `${base}${ext}`;
};
const randomId = () => crypto.randomBytes(8).toString('hex');

/** Full path of a disk key, or null when it points outside uploads/ */
const diskPath = (key) => {
  if (!key) return null;
  const full = path.resolve(UPLOADS, key);
  return full.startsWith(UPLOADS + path.sep) ? full : null;
};

/**
 * Store a file.
 * @param {Object} file - { buffer } or { path } (a temp file, e.g. from multer; moved / uploaded and removed), fileName
 * @param {string} folder - e.g. 'attachments/purchase-order/<id>'
 * @returns {Promise<{ provider, key, size }>}
 */
const put = async ({ buffer, path: from, fileName }, folder) => {
  const name = `${randomId()}-${safeName(fileName)}`;
  const size = buffer ? buffer.length : (await fs.promises.stat(from)).size;
  if (isCloud()) {
    const options = { resource_type: 'raw', type: 'authenticated', folder: `${FOLDER_ROOT}/${folder}`, public_id: name, overwrite: false };
    const result = await new Promise((resolve, reject) => {
      const stream = cloud().uploader.upload_stream(options, (err, res) => (err ? reject(err) : resolve(res)));
      if (buffer) stream.end(buffer);
      else fs.createReadStream(from).on('error', reject).pipe(stream);
    });
    if (from) fs.promises.unlink(from).catch(() => {});
    return { provider: 'cloudinary', key: result.public_id, size };
  }
  const key = path.posix.join(folder, name);
  const target = diskPath(key);
  if (!target) throw new Error('Bad upload folder');
  await fs.promises.mkdir(path.dirname(target), { recursive: true });
  if (buffer) await fs.promises.writeFile(target, buffer);
  else await fs.promises.rename(from, target).catch(async () => { await fs.promises.copyFile(from, target); await fs.promises.unlink(from).catch(() => {}); });
  return { provider: 'disk', key, size };
};

/** Whether the stored file can still be read (a disk file may have gone with a server restart) */
const exists = async (stored) => {
  if (stored?.provider === 'cloudinary') return true;
  const full = diskPath(stored?.key || stored?.fileUrl);
  return !!full && fs.promises.access(full).then(() => true).catch(() => false);
};

/**
 * Send a stored file to the browser as a download.
 * @param {Object} res - Express response
 * @param {Object} stored - { provider, key, fileName, mimeType }
 */
const send = async (res, stored, { inline = false } = {}) => {
  const fileName = stored.fileName || 'file';
  const disposition = `${inline ? 'inline' : 'attachment'}; filename="${String(fileName).replace(/["\r\n]/g, '')}"; filename*=UTF-8''${encodeURIComponent(fileName)}`;
  if (stored.provider === 'cloudinary') {
    const url = cloud().utils.private_download_url(stored.key, '', { resource_type: 'raw', type: 'authenticated', expires_at: Math.floor(Date.now() / 1000) + 60 });
    const upstream = await fetch(url);
    if (!upstream.ok) {
      logger.warn('Cloudinary download failed', { key: stored.key, status: upstream.status });
      const error = new Error('File not found');
      error.statusCode = 404;
      throw error;
    }
    res.setHeader('Content-Type', stored.mimeType || upstream.headers.get('content-type') || 'application/octet-stream');
    res.setHeader('Content-Disposition', disposition);
    res.send(Buffer.from(await upstream.arrayBuffer()));
    return;
  }
  const full = diskPath(stored.key || stored.fileUrl);
  if (!full || !(await exists(stored))) {
    const error = new Error('File not found (files kept on the server disk are lost when the server restarts)');
    error.statusCode = 404;
    throw error;
  }
  res.setHeader('Content-Type', stored.mimeType || 'application/octet-stream');
  res.setHeader('Content-Disposition', disposition);
  fs.createReadStream(full).pipe(res);
};

/** Remove a stored file (best effort: the record goes anyway) */
const remove = async (stored) => {
  try {
    if (stored?.provider === 'cloudinary') await cloud().uploader.destroy(stored.key, { resource_type: 'raw', type: 'authenticated', invalidate: true });
    else {
      const full = diskPath(stored?.key || stored?.fileUrl);
      if (full) await fs.promises.unlink(full).catch(() => {});
    }
  } catch (error) {
    logger.warn('Stored file not removed', { key: stored?.key, error: error.message });
  }
};

module.exports = { isCloud, put, send, remove, exists, diskPath, safeName, UPLOADS };
