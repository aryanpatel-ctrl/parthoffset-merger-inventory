 const User = require("../models/user.model");

/**
 * checkPermission(requiredPermission)
 *
 * Accepts:
 *   - A single permission string  → user must have that permission
 *   - An array of permission strings → user must have ANY ONE (OR logic)
 *   - The string "authenticated"  → user just needs to be logged in (no specific
 *       permission required). Use this for reference/lookup data routes whose
 *       GET-ALL is embedded as a dropdown in many different forms.
 *
 * Special bypass:
 *   - "companyDetails_read" continues to be skipped (existing behaviour).
 */
const checkPermission = (requiredPermission) => {
  return async (req, res, next) => {
    try {
      const userId = req.user?._id || req.user;
      if (!userId) {
        return res.status(401).json({ message: "Unauthorized", status: false });
      }

      // ── "authenticated" shortcut ─────────────────────────────────────────
      // Any logged-in user can access purely reference/lookup data.
      // We still verify the user record exists so deleted users are blocked.
      if (
        requiredPermission === "authenticated" ||
        (Array.isArray(requiredPermission) &&
          requiredPermission.includes("authenticated"))
      ) {
        const exists = await User.exists({ _id: userId });
        if (!exists) {
          return res
            .status(404)
            .json({ message: "User not found", status: false });
        }
        return next();
      }

      // ── Specific permission check ────────────────────────────────────────
      const user = await User.findById(userId).populate("roles");

      if (!user) {
        return res
          .status(404)
          .json({ message: "User not found", status: false });
      }

      // ── Super Admin Bypass ───────────────────────────────────────────────
      // Super Admins bypass all permission checks
      const isSuperAdmin = user.roles.some((role) => {
        const name = role?.roleName || "";
        return name.toLowerCase().replace(/\s/g, "").includes("superadmin");
      });

      if (isSuperAdmin) {
        console.log(`[PermissionCheck] BYPASS: Super Admin "${user.userName}" granted all access.`);
        return next();
      }

      let finalPermissions = new Set();
      
      // 1. Gather all permissions from user's roles
      user.roles.forEach((role) => {
        if (role && Array.isArray(role.permissions)) {
          role.permissions.forEach((p) => {
            if (p) finalPermissions.add(String(p).trim());
          });
        }
      });

      // 2. Add extra user-specific permissions
      if (user.extraPermissions && Array.isArray(user.extraPermissions)) {
        user.extraPermissions.forEach((p) => {
          if (p) finalPermissions.add(String(p).trim());
        });
      }

      // 3. Remove revoked permissions
      if (user.revokedPermissions && Array.isArray(user.revokedPermissions)) {
        user.revokedPermissions.forEach((p) => finalPermissions.delete(p));
      }

      // Normalise to array so we can handle both string and array inputs
      const requiredList = Array.isArray(requiredPermission)
        ? requiredPermission
        : [requiredPermission];

      // Special bypass for companyDetails_read (existing behaviour kept)
      const bypassAll = requiredList.includes("companyDetails_read");

      // 4. Final check against required permission(s)
      const hasPermission = requiredList.some((perm) => finalPermissions.has(perm));

      if (hasPermission || bypassAll) {
        console.log(`[PermissionCheck] SUCCESS: User "${user.userName}" granted access to ${JSON.stringify(requiredPermission)}`);
        return next();
      }

      console.warn(`[PermissionCheck] FAILED: User "${user.userName}" denied access to ${JSON.stringify(requiredPermission)}. User has ${finalPermissions.size} permissions.`);
      return res.status(403).json({
        message: "Forbidden: You do not have permission for this action.",
        status: false,
      });
    } catch (error) {
      console.log("Permission Check Error:", error);
      res.status(500).json({ message: "Internal Server Error", status: false });
    }
  };
};

module.exports = checkPermission;

