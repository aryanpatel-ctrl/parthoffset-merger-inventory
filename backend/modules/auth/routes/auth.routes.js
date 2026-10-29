const express = require("express");
const crypto = require("crypto");
const jwt = require("jsonwebtoken");
const { rateLimit, ipKeyGenerator } = require("express-rate-limit");
const authRouter = express.Router();
// Import from module-local folders (full migration)
const { login, logout, currentUser, forgotPassword, resetPassword, checkOldPassword, impersonate, firstTimeChangePassword } = require("../controllers/auth.controller");
const authJWT = require("../middlewares/authJWT");
const { authLimiter, passwordResetLimiter } = require("../../../middlewares/rateLimiter.middleware");

const CHECK_PASSWORD_WINDOW_MS = 15 * 60 * 1000;
const CHECK_PASSWORD_LIMIT = 10;

/**
 * Who is asking /check-password: the logged-in user (verified access token) or the reset link (hash of its token),
 * else nobody in particular. Each answer says whether a password is the account's current one, so it is limited
 * per person + IP like a login.
 */
const checkPasswordSubject = (req) => {
  const resetToken = req.body?.token;
  if (typeof resetToken === "string" && resetToken) {
    return `reset:${crypto.createHash("sha256").update(resetToken).digest("hex").slice(0, 32)}`;
  }
  // First-login password change: the temporary token from the login answer
  const tempToken = req.body?.tempToken;
  if (typeof tempToken === "string" && tempToken) {
    return `first:${crypto.createHash("sha256").update(tempToken).digest("hex").slice(0, 32)}`;
  }
  const bearer = req.headers.authorization?.split(" ")[1];
  if (bearer && process.env.JWT_SECRET) {
    try {
      const decoded = jwt.verify(bearer, process.env.JWT_SECRET);
      if (decoded?.id) return `user:${decoded.id}`;
    } catch (e) {
      // invalid / expired: the controller answers 401; counted under "anon"
    }
  }
  return "anon";
};

const checkPasswordLimiter = rateLimit({
  windowMs: CHECK_PASSWORD_WINDOW_MS,
  limit: CHECK_PASSWORD_LIMIT,
  keyGenerator: (req) => `check-password:${ipKeyGenerator(req.ip || "")}:${checkPasswordSubject(req)}`,
  message: {
    status: false,
    message: "Too many password checks, please try again after 15 minutes.",
  },
  standardHeaders: true,
  legacyHeaders: false,
});

authRouter.post("/login", authLimiter, login);
authRouter.post("/logout", logout);
authRouter.get("/currentUser", currentUser);
authRouter.post("/forgot-password", passwordResetLimiter, forgotPassword);
authRouter.post("/reset-password", passwordResetLimiter, resetPassword);
authRouter.post("/check-password", checkPasswordLimiter, checkOldPassword);
// First login: the temporary password is checked here, so it is limited like /check-password
authRouter.post("/first-time-change-password", checkPasswordLimiter, firstTimeChangePassword);
authRouter.post("/impersonate/:userId", authJWT, impersonate);

module.exports = authRouter;
