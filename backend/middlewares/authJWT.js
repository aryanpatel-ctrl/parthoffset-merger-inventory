const jwt = require("jsonwebtoken");
const { Types } = require("mongoose");
// Same check for every token: user active, tokenVersion current, impersonator still allowed
const { checkSession } = require("../modules/auth/services/session.service");

/**
 * A token in the URL (?token=) ends up in server / proxy logs and browser history, so it is read only on the GET
 * routes that hand out a file (a link opened in a new tab or <a href> cannot send a header): PDFs and attachment
 * downloads. Everywhere else the token comes from the Authorization header or the httpOnly cookie.
 */
const QUERY_TOKEN_ROUTES = [
  /\/pdf$/, // purchase order PDF
  /\/download$/, // inventory attachment download, report downloads (…-download / /download)
  /-download$/,
  /\/attachments\/[^/]+$/, // supplier quotation attachment (staff)
];
const queryTokenAllowed = (req) => {
  if (req.method !== "GET" && req.method !== "HEAD") return false;
  const path = `${req.baseUrl || ""}${req.path || ""}`;
  return QUERY_TOKEN_ROUTES.some((pattern) => pattern.test(path));
};
const queryToken = (req) => {
  const value = req.query?.token;
  return typeof value === "string" && value && queryTokenAllowed(req) ? value : undefined;
};

const authJWT = async (req, res, next) => {
  try {
    const header = req.headers["authorization"]?.split(" ")[1];
    const token =
      req?.cookies?.accessToken ||
      header ||
      queryToken(req);

    // Check for Automation API Key
    // const apiKey = req.headers["x-api-key"];
    // if (apiKey && apiKey === process.env.AUTOMATION_API_KEY) {
    //   const systemUser = await User.findOne({ status: 1 }); // Use any active user as "System"
    //   if (systemUser) {
    //     req.user = systemUser._id;
    //     return next();
    //   }
    // }

    if (!token)
      return res.status(401).json({ message: "Unauthorized1", status: false });

    const decoded = jwt.verify(token, process.env.JWT_SECRET);

    if (!decoded)
      return res.status(401).json({ message: "Unauthorized2", status: false });

    // Cached user + roles (cleared on any user / role change); the permission check reuses it
    const { user, message } = await checkSession(decoded);
    if (!user) return res.status(401).json({ message, status: false });

    req.user = user._id;
    // The cached auth user (status, tokenVersion, roles with permissions, extra / revoked permissions): the
    // permission check reads req.authUser; modules that pass "the user" on read req.userDoc (same object, read-only)
    req.authUser = user;
    req.userDoc = user;
    next();
  } catch (err) {
    if (err.name === "TokenExpiredError") {
      return res.status(401).json({ message: "Token expired", status: false });
    } else if (err.name === "JsonWebTokenError") {
      return res.status(401).json({ message: "Invalid token", status: false });
    } else {
      console.log(err);
      return res
        .status(500)
        .json({ message: "Internal Server Error", status: false });
    }
  }
};

module.exports = authJWT;
