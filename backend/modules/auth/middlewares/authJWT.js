/**
 * Auth module JWT middleware: the same check the whole app uses (active user, current tokenVersion,
 * impersonator still allowed; user + roles from the short auth cache), not a second copy that can drift.
 */
module.exports = require("../../../middlewares/authJWT");
