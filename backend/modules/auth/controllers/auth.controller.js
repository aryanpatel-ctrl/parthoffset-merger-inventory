const { User, ImpersonationLog, Permission } = require("../../../core/models");
const { isSuperAdminRoleName, isSuperAdminUser } = require("../../../core/utils/hasPermission");
const jwt = require("jsonwebtoken");
const bcrypt = require("bcrypt");
// Every token carries the user's tokenVersion; every token use goes through checkSession
const session = require("../services/session.service");

// Geo-fence applies to any user whose _id is in this list
const GEO_LOCK_USER_IDS = [
  "69a191c853cd525eaaee4965", // original
  "6a5be4d54b5269d7a01e4e21", // Amrut Patel - amrut.admin
  "6a5be4894b5269d7a01e4e17", // Manisha Patel - manisha.accounts
  
  "6a67565076c43bd75d50c96e", // Test - test_marketing243
  "6a5be4774b5269d7a01e4e15", // Chirag Bhavsar - chirag.admin
  
  "69a3d2e7d692974260bd5d63", // Bestin Methews - bestin.design

  "6a28fb1c2f2088401ff9038a", // HItesh Patel - hitesh.design
  "6a5be4654b5269d7a01e4e13", // Mano Modi - mano.dispatch
  "6a5be4994b5269d7a01e4e19", // Alpesh Vaghela - alpesh.ops
  "69a3d270d692974260bd5cbc", // Suman Singh - suman.design
  "6a5be4e14b5269d7a01e4e23", // Yogesh Patel - yogesh.admin
];

const GEO_LOCK_OFFICE = {
  latitude: 23.1498216,
  longitude: 72.4442214,
  allowedRadiusMeters: 300,
};

// Usernames allowed to bypass geo-fence via IP allowlist
const IP_LOCK_USERNAMES = [
  "parthoffsetadmin01", // original
  "amrut.admin",
  "manisha.accounts",
  "nidhi.marketing",
  "test_marketing243",
  "chirag.admin",
  "test1_admin176",
  "bestin.design",
 
  "hitesh.design",
  "mano.dispatch",
  "alpesh.ops",
  "suman.design",
  "yogesh.admin",
];

const GEO_DEBUG = String(process.env.GEO_DEBUG || "").toLowerCase() === "true";

const normalizeIp = (ip) => {
  if (!ip) return "";
  let v = String(ip).trim();
  v = v.replace(/^\[(.*)\](:\d+)?$/, "$1");
  if (v.includes(".") && v.includes(":")) v = v.split(":")[0];
  if (v.startsWith("::ffff:")) v = v.slice(7);
  return v;
};

// The visitor's IP as Express resolves it: X-Forwarded-For is used only through the proxies app.js trusts
// (TRUST_PROXY), so a client cannot name an allowed IP in that header itself
const getClientIp = (req) => normalizeIp(req.ip || req.socket?.remoteAddress || "");

const parseAllowedIps = () => {
  const raw = process.env.ALLOWED_IPS_PARTHOFFSETADMIN01 || "";
  return raw
    .split(",")
    .map((s) => String(s).trim())
    .filter(Boolean);
};

const ipToNum = (ip) => {
  const normalized = normalizeIp(ip);
  if (!normalized) return 0;

  return normalized
    .split(".")
    .map((octet) => Number.parseInt(octet, 10))
    .filter((octet) => Number.isInteger(octet) && octet >= 0 && octet <= 255)
    .reduce((acc, octet) => ((acc << 8) + octet) >>> 0, 0);
};

const isIpAllowed = (clientIp, allowedList) => {
  const ip = normalizeIp(clientIp);
  if (!ip) return false;

  return allowedList.some((entry) => {
    const normalized = String(entry).trim();

    if (normalized.includes("/")) {
      const [range, bits] = normalized.split("/");
      const prefix = Number.parseInt(bits, 10);

      if (!Number.isInteger(prefix) || prefix < 0 || prefix > 32) {
        return false;
      }

      const mask = prefix === 0 ? 0 : ((0xffffffff << (32 - prefix)) >>> 0);
      const ipNum = ipToNum(ip);
      const rangeNum = ipToNum(range);

      return (ipNum & mask) === (rangeNum & mask);
    }

    return normalizeIp(normalized).toLowerCase() === ip.toLowerCase();
  });
};

const toNumberOrNull = (v) => {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

// Haversine distance in meters
const distanceMeters = (lat1, lon1, lat2, lon2) => {
  const R = 6371000; // meters
  const toRad = (deg) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) *
    Math.sin(dLon / 2) * Math.sin(dLon / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return R * c;
};

// Same answers as authJWT for an expired / invalid token (401)
const tokenError = (res, jwtError) => {
  if (jwtError.name === "TokenExpiredError") return res.status(401).json({ message: "Token expired", status: false });
  if (jwtError.name === "JsonWebTokenError") return res.status(401).json({ message: "Invalid token", status: false });
  return null;
};

// Request values used in queries / hashing are plain strings only: an object ({ $ne: null }), an array or a
// number is refused before it can reach MongoDB as an operator
const MAX_EMAIL = 254;
const MAX_USER_NAME = 254;
const MAX_PASSWORD = 1024;
const plainString = (value, max) => {
  if (typeof value !== "string") return null;
  const text = value.trim();
  return text && text.length <= max ? text : null;
};
const escapeRegex = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
// Case-insensitive exact match of an escaped plain string
const exactInsensitive = (text) => new RegExp(`^${escapeRegex(text)}$`, "i");
// Same answer for an unknown user, a deleted user and a wrong password: no user enumeration
const BAD_LOGIN = "Invalid user name or password";
// Same answer whether or not an account has the address: no address oracle
const RESET_SENT = "If the account exists, a reset email was sent";
const RESET_TOKEN = /^[a-f0-9]{64}$/i;
const DUMMY_HASH = bcrypt.hashSync("no-such-user-password", 10);
const escapeHtml = (value) => String(value).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

const login = async (req, res) => {
  try {
    const { userName: rawUserName, password, latitude, longitude, accuracy } = req.body || {};

    if (rawUserName === undefined || rawUserName === null || rawUserName === "") {
      return res.status(400).json({
        message: "Username is required",
        status: false,
      });
    }

    if (password === undefined || password === null || password === "") {
      return res.status(400).json({
        message: "Password is required",
        status: false,
      });
    }

    const userName = plainString(rawUserName, MAX_USER_NAME);
    if (!userName || typeof password !== "string" || password.length > MAX_PASSWORD) {
      return res.status(400).json({ message: "User name and password must be plain text", status: false });
    }

    // Escape regex characters (important for emails with '+', '.', etc)
    const escapedUserName = escapeRegex(userName);

    // Find user by userName OR email OR username (case-insensitive)
    const user = await User.findOne({
      $or: [
        { userName: { $regex: new RegExp("^" + escapedUserName + "$", "i") } },
        { username: { $regex: new RegExp("^" + escapedUserName + "$", "i") } },
        { email: { $regex: new RegExp("^" + escapedUserName + "$", "i") } }
      ],
      status: { $ne: 2 } // Ensure user is not deleted
    }).lean(); // raw fields: a missing tokenVersion is seen (and stored) before the tokens are signed

    if (!user) {
      // As long as a real password check, so the time taken does not tell an unknown name from a wrong password
      await bcrypt.compare(password, DUMMY_HASH);
      return res.status(401).json({ message: BAD_LOGIN, status: false });
    }

    // Inactive account: refused before the password is checked, so the answer says nothing about the password
    if (!session.isActiveUser(user)) {
      return res.status(403).json({ message: session.MESSAGES.inactive, status: false });
    }

    // Verify password
    const isMatch = await bcrypt.compare(password, user.password || "");
    if (!isMatch) {
      return res.status(401).json({ message: BAD_LOGIN, status: false });
    }

    // ── Geo-fence login: only for listed user ids ───────────────────────────
    if (GEO_LOCK_USER_IDS.includes(String(user._id))) {
      const lat = toNumberOrNull(latitude);
      const lon = toNumberOrNull(longitude);
      const acc = toNumberOrNull(accuracy);
      const clientIp = getClientIp(req);
      const allowedIps = parseAllowedIps();
      const ipBypass =
        IP_LOCK_USERNAMES.includes(String(user.userName || "").toLowerCase()) &&
        allowedIps.length > 0 &&
        isIpAllowed(clientIp, allowedIps);

      if (GEO_DEBUG) {
        console.log(
          "[GEO] lat:",
          lat,
          "lon:",
          lon,
          "acc:",
          acc,
          "ip:",
          clientIp,
          "ipBypass:",
          ipBypass
        );
      }

      if (!ipBypass) {
        if (lat === null || lon === null) {
          return res.status(403).json({
            status: false,
            message:
              "Location permission is required. Please allow location access and try again.",
          });
        }

        if (acc !== null && acc > 2000) {
          return res.status(403).json({
            status: false,
            message: "Location accuracy is too low. Please connect to Wi-Fi and try again.",
          });
        }

        const allowed = GEO_LOCK_OFFICE.allowedRadiusMeters;
        const d = distanceMeters(
          lat,
          lon,
          GEO_LOCK_OFFICE.latitude,
          GEO_LOCK_OFFICE.longitude
        );

        if (GEO_DEBUG) {
          console.log("[GEO] distance:", d, "allowed:", allowed);
        }

        if (!Number.isFinite(d) || d > allowed) {
          return res.status(403).json({
            status: false,
            message: "Access denied. You must be inside the office to login.",
          });
        }
      }
    }
    // ─────────────────────────────────────────────────────────────────────

    // ── First-Time Password Change Check ───────────────────────────────────
    // If this is the user's first login (or admin reset), do not issue real
    // tokens. Instead return a short-lived "change password" token so the
    // frontend can redirect to the change-password screen. (The temporary token carries no tokenVersion, so
    // authJWT / checkSession never accept it as a login.)
    if (user.isFirstLogin !== false) {
      const tempToken = jwt.sign(
        { id: String(user._id), purpose: 'first_login_change' },
        process.env.JWT_SECRET,
        { expiresIn: '15m' }
      );
      return res.status(200).json({
        status: true,
        requirePasswordChange: true,
        tempToken,
        message: 'Password change required before continuing',
      });
    }
    // ───────────────────────────────────────────────────────────────────────

    const accessToken = await session.signAccessToken(user._id);
    const refreshToken = await session.signRefreshToken(user._id);

    // Set cookies for tokens (HTTP-Only for security)
    res.cookie("accessToken", accessToken, {
      httpOnly: true,
      secure: true,
      sameSite: "Strict",
    });
    res.cookie("refreshToken", refreshToken, {
      httpOnly: true,
      secure: true,
      sameSite: "Strict",
    });
    res.status(200).json({
      accessToken,
      refreshToken,
      message: "Login successful",
      status: true,
    });
  } catch (error) {
    console.error("Login Error:", error);
    res.status(500).json({ message: "Internal Server Error", status: false });
  }
};

const currentUser = async (req, res) => {
  try {
    const token = req.headers.authorization?.split(" ")[1];

    // Check if token exists
    if (!token) {
      return res.status(401).json({
        message: "No token provided",
        status: false,
      });
    }

    let decoded;
    try {
      decoded = jwt.verify(token, process.env.JWT_SECRET);
    } catch (jwtError) {
      // Handle JWT-specific errors (expired, invalid, etc.)
      if (tokenError(res, jwtError)) return;
      throw jwtError; // Re-throw unexpected errors
    }

    // Inactive / deleted user, ended session or ended impersonation: 401, the app goes back to the login page
    const live = await session.checkSession(decoded);
    if (!live.user) {
      return res.status(401).json({ message: live.message, status: false });
    }

    const user = await User.findById(decoded.id)
      .select("-password")
      .populate("roles")
      .populate("department")
      .populate("designation")
      .lean(); // Convert to plain object for modification

    if (!user) {
      return res.status(400).json({
        message: "User not found",
        status: false,
      });
    }

    // Super Admin holds every right on the server (core/utils/hasPermission): the website gets the same, so a right
    // missing from the role's stored list (e.g. added to the app after the role was set up) does not hide a button
    // the server allows (owner report 2026-10-28: no Edit on the Supplier list for a Super Admin)
    if (isSuperAdminUser(user)) {
      const every = (await Permission.find({ status: { $ne: 2 }, isActive: { $ne: false } }).select("permissionValue").lean())
        .map((p) => p.permissionValue)
        .filter(Boolean);
      user.roles = user.roles.map((role) => (isSuperAdminRoleName(role?.roleName)
        ? { ...role, permissions: [...new Set([...(role.permissions || []), ...every])] }
        : role));
    }

    // Flatten permissions from all roles into a single array on user object
    // This makes frontend permission checking easier
    const allPermissions = new Set();

    if (user.roles && Array.isArray(user.roles)) {
      user.roles.forEach(role => {
        if (role.permissions && Array.isArray(role.permissions)) {
          role.permissions.forEach(perm => allPermissions.add(perm));
        }
      });
    }

    // Add extra permissions
    if (user.extraPermissions && Array.isArray(user.extraPermissions)) {
      user.extraPermissions.forEach(perm => allPermissions.add(perm));
    }

    // Remove revoked permissions
    if (user.revokedPermissions && Array.isArray(user.revokedPermissions)) {
      user.revokedPermissions.forEach(perm => allPermissions.delete(perm));
    }

    // Add flattened permissions array directly to user object
    user.permissions = Array.from(allPermissions);

    res.status(200).json({ data: user, message: "User found", status: true });
  } catch (error) {
    console.error("CurrentUser Error:", error);
    res.status(500).json({ message: "Internal Server Error", status: false });
  }
};
// Ends this device's session: the cookies here, and the browser drops its stored tokens (auth.service.js).
// Other devices stay logged in; "end all sessions" (POST /user/:id/invalidate-sessions) or a password
// change ends them all (tokenVersion + 1).
const logout = async (req, res) => {
  // Clear cookies
  res.clearCookie("accessToken");
  res.clearCookie("refreshToken");
  res.json({ message: "Logged out successfully", status: true });
};
const crypto = require("crypto");
const { sendWelcomeEmail, sendEmail, passwordResetEmail } = require("../../../utils/emailService");

// ... existing code ...

const forgotPassword = async (req, res) => {
  try {
    const { email: rawEmail } = req.body || {};
    if (rawEmail === undefined || rawEmail === null || rawEmail === "") return res.status(400).json({ status: false, message: "Email is required" });
    const email = plainString(rawEmail, MAX_EMAIL);
    if (!email || !email.includes("@")) return res.status(400).json({ status: false, message: "Enter a valid email address" });

    // Exact address (any case), as a literal: never an operator or a pattern from the request
    const user = await User.findOne({ email: exactInsensitive(email.toLowerCase()), status: { $ne: 2 } });
    if (!user) return res.status(200).json({ status: true, message: RESET_SENT });

    const resetToken = crypto.randomBytes(32).toString("hex");
    user.resetToken = crypto.createHash("sha256").update(resetToken).digest("hex");
    user.resetTokenExpiration = Date.now() + 3600000; // 1 hour

    await user.save();

    const frontendUrl = process.env.FRONTEND_URL || process.env.frontend_url || 'http://localhost:5174';
    const resetUrl = `${frontendUrl}/admin/resetpassword/${resetToken}`;

    // On the company letterhead (owner's design 2026-10-28)
    const message = passwordResetEmail({ name: user.userName || user.name || '', resetUrl });
    await sendEmail({ email: user.email, subject: message.subject, html: message.html, message: message.text });

    res.status(200).json({ status: true, message: RESET_SENT });
  } catch (error) {
    console.error("Forgot Password Error:", error);
    res.status(500).json({ status: false, message: "Internal Server Error" });
  }
};

const resetPassword = async (req, res) => {
  try {
    const { token, password } = req.body || {};
    if (!token || !password) {
      return res.status(400).json({ status: false, message: "Token and password are required" });
    }
    if (typeof token !== "string" || !RESET_TOKEN.test(token)) {
      return res.status(400).json({ status: false, message: "Invalid reset token" });
    }
    if (typeof password !== "string" || password.length > MAX_PASSWORD) {
      return res.status(400).json({ status: false, message: "Password must be plain text" });
    }

    const hashedToken = crypto.createHash("sha256").update(token).digest("hex");

    const user = await User.findOne({
      resetToken: hashedToken,
      resetTokenExpiration: { $gt: new Date() }
    });

    if (!user) {
      // Check if user exists with this token but expired
      const expiredUser = await User.findOne({ resetToken: hashedToken });
      if (expiredUser) {
        return res.status(400).json({ status: false, message: "Reset token has expired" });
      }
      return res.status(400).json({ status: false, message: "Invalid reset token" });
    }



    const salt = await bcrypt.genSalt(10);
    user.password = await bcrypt.hash(password, salt);
    user.resetToken = undefined;
    user.resetTokenExpiration = undefined;
    // New password: every login made with the old one ends (as a password change by the admin)
    user.tokenVersion = session.tokenVersionOf(user) + 1;

    await user.save();

    res.status(200).json({ status: true, message: "Password updated successfully" });
  } catch (error) {
    console.error("Reset Password Error:", error);
    res.status(500).json({ status: false, message: "Internal Server Error" });
  }
};

const checkOldPassword = async (req, res) => {
  try {
    const { password, token: resetToken } = req.body || {};
    if (!password) {
      return res.status(400).json({ status: false, message: "Password is required" });
    }
    if (typeof password !== "string" || password.length > MAX_PASSWORD) {
      return res.status(400).json({ status: false, message: "Password must be plain text" });
    }
    if (resetToken && (typeof resetToken !== "string" || !RESET_TOKEN.test(resetToken))) {
      return res.status(400).json({ status: false, message: "Invalid reset token" });
    }

    let user;
    if (resetToken) {
      // Re-use logic from resetPassword to find user by token
      const hashedToken = crypto.createHash("sha256").update(resetToken).digest("hex");
      user = await User.findOne({
        resetToken: hashedToken,
        resetTokenExpiration: { $gt: new Date() }
      });
    } else {
      // Logic for logged in user (from authJWT middleware)
      const token = req.headers.authorization?.split(" ")[1];
      if (!token) return res.status(401).json({ status: false, message: "Unauthorized" });

      let decoded;
      try {
        decoded = jwt.verify(token, process.env.JWT_SECRET);
      } catch (jwtError) {
        if (tokenError(res, jwtError)) return;
        throw jwtError;
      }
      const live = await session.checkSession(decoded);
      if (!live.user) return res.status(401).json({ status: false, message: live.message });
      user = await User.findById(decoded.id);
    }

    if (!user) {
      return res.status(404).json({ status: false, message: "User not found" });
    }

    const isMatch = await bcrypt.compare(password, user.password);
    return res.status(200).json({
      status: true,
      isSame: isMatch,
      message: isMatch ? "New password cannot be the same as the old password" : "Password is different"
    });
  } catch (error) {
    console.error("Check Old Password Error:", error);
    res.status(500).json({ status: false, message: "Internal Server Error" });
  }
};

// ─── Impersonation ──────────────────────────────────────────────────────────

const impersonate = async (req, res) => {
  try {
    // 1. Identify the requesting admin from the JWT (set by authJWT middleware)
    const adminUser = await User.findById(req.user).populate({
      path: "roles",
      select: "roleName",
    });

    if (!adminUser) {
      return res.status(404).json({ status: false, message: "Admin user not found" });
    }

    // 2. Gate: only Super Admin may impersonate
    const isSuperAdmin = adminUser.roles?.some(
      (r) => r.roleName === "Super Admin"
    );
    if (!isSuperAdmin) {
      return res.status(403).json({
        status: false,
        message: "Forbidden: Only Super Admins can impersonate users",
      });
    }

    // 3. Load target user
    const { userId } = req.params;
    const targetUser = await User.findById(userId).populate({
      path: "roles",
      select: "roleName permissions",
    });

    if (!targetUser) {
      return res.status(404).json({ status: false, message: "Target user not found" });
    }

    // 4. Block impersonation of deleted / inactive users (their tokens are refused anyway)
    if (targetUser.status === 2) {
      return res.status(400).json({
        status: false,
        message: "Cannot impersonate a deleted user",
      });
    }
    if (!session.isActiveUser(targetUser)) {
      return res.status(400).json({
        status: false,
        message: "Cannot impersonate an inactive user. Make the user active first.",
      });
    }

    // 5. (Recommended) Block impersonating another Super Admin
    const targetIsSuperAdmin = targetUser.roles?.some(
      (r) => r.roleName === "Super Admin"
    );
    if (targetIsSuperAdmin && String(targetUser._id) !== String(adminUser._id)) {
      return res.status(403).json({
        status: false,
        message: "Cannot impersonate another Super Admin",
      });
    }

    // 6. Generate a JWT for the target user that also carries admin info; it ends when either
    //    person's sessions end or either becomes inactive (checkSession)
    const impersonationToken = await session.signImpersonationToken(targetUser._id, adminUser._id);

    // 7. Persist audit log (fire-and-forget, do not block response)
    ImpersonationLog.create({
      adminId: adminUser._id,
      targetUserId: targetUser._id,
      ipAddress: req.ip,
      userAgent: req.headers["user-agent"],
    }).catch((err) =>
      console.error("[Impersonation] Failed to write audit log:", err)
    );

    // 8. Build safe user object (no password)
    const safeUser = {
      _id: targetUser._id,
      name: targetUser.name,
      userName: targetUser.userName,
      email: targetUser.email,
      status: targetUser.status,
      roles: targetUser.roles,
      extraPermissions: targetUser.extraPermissions,
      revokedPermissions: targetUser.revokedPermissions,
      profileImage: targetUser.profileImage,
    };

    return res.status(200).json({
      status: true,
      message: `Impersonating ${targetUser.name}`,
      token: impersonationToken,
      user: safeUser,
      impersonatedBy: {
        _id: adminUser._id,
        name: adminUser.name,
      },
    });
  } catch (error) {
    console.error("[Impersonation] Error:", error);
    return res.status(500).json({ status: false, message: "Internal Server Error" });
  }
};

// ─── First-Time Password Change ─────────────────────────────────────────────
/**
 * POST /auth/first-time-change-password
 * Validates temp token, verifies current password, saves new password,
 * clears isFirstLogin, and returns real access/refresh tokens.
 */
const firstTimeChangePassword = async (req, res) => {
  try {
    const { tempToken, currentPassword, newPassword } = req.body || {};

    if (!tempToken || !currentPassword || !newPassword) {
      return res.status(400).json({ status: false, message: 'All fields are required' });
    }
    // Plain strings only (never an operator object reaching a query or bcrypt)
    if (typeof tempToken !== 'string' || typeof currentPassword !== 'string' || typeof newPassword !== 'string'
      || currentPassword.length > MAX_PASSWORD || newPassword.length > MAX_PASSWORD) {
      return res.status(400).json({ status: false, message: 'Passwords must be plain text' });
    }

    // Verify temp token
    let decoded;
    try {
      decoded = jwt.verify(tempToken, process.env.JWT_SECRET);
    } catch {
      return res.status(401).json({ status: false, message: 'Session expired. Please log in again.' });
    }

    if (decoded.purpose !== 'first_login_change' || typeof decoded.id !== 'string' || !/^[a-f0-9]{24}$/i.test(decoded.id)) {
      return res.status(403).json({ status: false, message: 'Invalid token purpose' });
    }

    const user = await User.findById(decoded.id);
    if (!user || user.status === 2) {
      return res.status(404).json({ status: false, message: 'User not found' });
    }
    // An inactive account gets no tokens (as at login)
    if (!session.isActiveUser(user)) {
      return res.status(403).json({ status: false, message: session.MESSAGES.inactive });
    }

    // Verify current (temporary) password
    const isMatch = await bcrypt.compare(currentPassword, user.password || '');
    if (!isMatch) {
      return res.status(400).json({ status: false, message: 'Current password is incorrect' });
    }

    // Prevent reuse of the same password
    const isSame = await bcrypt.compare(newPassword, user.password);
    if (isSame) {
      return res.status(400).json({
        status: false,
        message: 'New password must be different from your temporary password',
      });
    }

    // Hash and save new password, clear first-login flag
    const salt = await bcrypt.genSalt(10);
    user.password = await bcrypt.hash(newPassword, salt);
    user.isFirstLogin = false;
    // New password: any earlier session ends; the new tokens carry the new tokenVersion
    user.tokenVersion = session.tokenVersionOf(user) + 1;
    await user.save();

    // Issue real tokens so user lands on dashboard immediately
    const accessToken = await session.signAccessToken(user._id);
    const refreshToken = await session.signRefreshToken(user._id);

    res.cookie('accessToken', accessToken, { httpOnly: true, secure: true, sameSite: 'Strict' });
    res.cookie('refreshToken', refreshToken, { httpOnly: true, secure: true, sameSite: 'Strict' });

    return res.status(200).json({
      status: true,
      message: 'Password updated successfully',
      accessToken,
      refreshToken,
    });
  } catch (error) {
    console.error('FirstTimeChangePassword Error:', error);
    return res.status(500).json({ status: false, message: 'Internal Server Error' });
  }
};

module.exports = { login, logout, currentUser, forgotPassword, resetPassword, checkOldPassword, impersonate, firstTimeChangePassword };