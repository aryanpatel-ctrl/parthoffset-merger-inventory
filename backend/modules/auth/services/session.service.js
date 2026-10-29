/**
 * Login sessions: the tokens the app issues and the one check every request makes on them.
 *
 * A token is accepted only while
 *  - the user exists and is active (status 1): an inactive (0) or deleted (2) user is refused at once,
 *    even with a token he already holds
 *  - its tokenVersion equals the user's: "end all sessions", a password change / reset and deactivating
 *    the user add 1 to the user's tokenVersion, which ends every token issued before. A token without
 *    tokenVersion (issued before this rule) is refused: the user logs in once more.
 *  - for an impersonation token, the Super Admin who started it is still active, still Super Admin and
 *    has not ended his own sessions
 */
const jwt = require('jsonwebtoken');
const { User } = require('../../../core/models');
const { getAuthUser } = require('../../../core/utils/authCache');

const ACCESS_TTL = '1d';
const REFRESH_TTL = '7d';
const IMPERSONATION_TTL = '8h';

const MESSAGES = {
  notFound: 'Invalid session or user not found',
  inactive: 'Your account is inactive. Ask the administrator.',
  ended: 'Your session has ended. Please log in again.',
  impersonationEnded: 'The impersonation has ended. Please log in again.',
};

// Missing fields read as the schema defaults (status 1, tokenVersion 1), as Mongoose does for a full document
const isActiveUser = (user) => !!user && (user.status === undefined ? 1 : user.status) === 1;
const tokenVersionOf = (user) => (Number.isInteger(user?.tokenVersion) ? user.tokenVersion : 1);

// One Super Admin rule for the permission check and the impersonation check
const { isSuperAdminUser: isSuperAdmin } = require('../../../core/utils/hasPermission');

// A user id in a token: a 24-hex ObjectId string; anything else is no session (401), never a database cast error
const OBJECT_ID = /^[a-f0-9]{24}$/i;
const isIdText = (value) => typeof value === 'string' && OBJECT_ID.test(value);

/**
 * The user's stored tokenVersion. A user saved before the field existed (missing / null) gets the default 1
 * written, so a later +1 really changes it.
 * @returns {Promise<number|null>} null when the user does not exist
 */
const currentTokenVersion = async (userId) => {
  const user = await User.findById(userId).select('tokenVersion').lean();
  if (!user) return null;
  if (Number.isInteger(user.tokenVersion)) return user.tokenVersion;
  await normalizeTokenVersion(userId);
  return 1;
};

/** $inc cannot add to null: a user saved before the field existed (missing / null) gets the default 1 first */
const normalizeTokenVersion = (userId) => User.updateOne({ _id: userId, tokenVersion: null }, { $set: { tokenVersion: 1 } });

/**
 * End every session of the user (atomic +1 on tokenVersion), optionally with other fields set in the same write.
 * @returns {Promise<Document|null>} the updated user, null when not found
 */
const endAllSessions = async (userId, set = {}) => {
  await normalizeTokenVersion(userId);
  const update = { $inc: { tokenVersion: 1 } };
  if (Object.keys(set).length) update.$set = set;
  return User.findByIdAndUpdate(userId, update, { new: true });
};

const signAccessToken = async (userId) => {
  const tokenVersion = await currentTokenVersion(userId);
  return jwt.sign({ id: String(userId), tokenVersion }, process.env.JWT_SECRET, { expiresIn: ACCESS_TTL });
};

const signRefreshToken = async (userId) => {
  const tokenVersion = await currentTokenVersion(userId);
  // typ: never accepted as an access token, even where both secrets are set to the same value
  return jwt.sign({ id: String(userId), tokenVersion, typ: 'refresh' }, process.env.REFRESH_TOKEN_SECRET, { expiresIn: REFRESH_TTL });
};

/** A token to act as targetId, tied to both people's sessions */
const signImpersonationToken = async (targetId, adminId) => {
  const [tokenVersion, impersonatorTokenVersion] = await Promise.all([currentTokenVersion(targetId), currentTokenVersion(adminId)]);
  return jwt.sign(
    { id: String(targetId), tokenVersion, impersonatedBy: String(adminId), impersonatorTokenVersion },
    process.env.JWT_SECRET,
    { expiresIn: IMPERSONATION_TTL }
  );
};

/**
 * Whether a verified token payload is still a live session.
 * @param {Object} decoded - jwt.verify result
 * @returns {Promise<{ user: Object }|{ message: string }>} the cached auth user (getAuthUser), or why it is refused (401)
 */
const checkSession = async (decoded) => {
  if (!decoded?.id || decoded.typ === 'refresh' || !isIdText(decoded.id)) return { message: MESSAGES.notFound };
  const user = await getAuthUser(decoded.id);
  if (!user) return { message: MESSAGES.notFound };
  if (!isActiveUser(user)) return { message: MESSAGES.inactive };
  if (!Number.isInteger(decoded.tokenVersion) || decoded.tokenVersion !== tokenVersionOf(user)) return { message: MESSAGES.ended };

  if (decoded.impersonatedBy !== undefined) {
    if (!isIdText(decoded.impersonatedBy)) return { message: MESSAGES.impersonationEnded };
    const admin = await getAuthUser(decoded.impersonatedBy);
    if (!admin || !isActiveUser(admin) || !isSuperAdmin(admin)
      || !Number.isInteger(decoded.impersonatorTokenVersion) || decoded.impersonatorTokenVersion !== tokenVersionOf(admin)) {
      return { message: MESSAGES.impersonationEnded };
    }
  }
  return { user };
};

module.exports = {
  MESSAGES,
  isActiveUser,
  tokenVersionOf,
  currentTokenVersion,
  normalizeTokenVersion,
  endAllSessions,
  signAccessToken,
  signRefreshToken,
  signImpersonationToken,
  checkSession,
};
