/**
 * Auth module permission middleware: the same cached checkPermission / checkRole the rest of the app uses
 * (user + roles come from authJWT's request user or the short auth cache, not 1-2 extra queries per call; older
 * permission spellings on roles are understood there too).
 */
module.exports = require('../../../middlewares/permission.middleware');
