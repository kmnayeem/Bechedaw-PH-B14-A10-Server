import { createRemoteJWKSet, jwtVerify } from "jose";
import { getDb } from "../config/db.js";
import { idVariants, sanitizeUser } from "../utils/helpers.js";

const authBase = (process.env.BETTER_AUTH_URL || process.env.CLIENT_URL || "").trim().replace(/\/$/, "");
let JWKS = null;
let jwksInitError = null;
function getJWKS() {
  if (!authBase) return null;
  if (jwksInitError) return null;
  if (!JWKS) {
    try {
      JWKS = createRemoteJWKSet(new URL("/api/auth/jwks", authBase));
    } catch (e) {
      jwksInitError = e;
      console.error("Invalid BETTER_AUTH_URL / CLIENT_URL for JWKS:", e.message);
      return null;
    }
  }
  return JWKS;
}

// Verifies BetterAuth JWT signature via JWKS (never just decodes),
// then loads the CURRENT user document so role/ban/sellerStatus
// changes made in the DB take effect immediately.
export async function verifyToken(req, res, next) {
  try {
    const header = req.headers.authorization || "";
    const [scheme, headerToken, ...extra] = header.split(" ");
    const queryToken = typeof req.query?.token === "string" ? req.query.token : "";
    const token = scheme === "Bearer" && headerToken && extra.length === 0 ? headerToken : queryToken;
    if (!token) {
      return res.status(401).json({ success: false, message: "Unauthorized! A valid Bearer token is required." });
    }
    const jwks = getJWKS();
    if (!jwks) return res.status(500).json({ success: false, message: "Auth server URL is not configured." });
    const { payload } = await jwtVerify(token, jwks);
    req.tokenPayload = payload;
    const userId = payload.sub || payload.id || payload.userId;
    const db = getDb();
    let dbUser = null;
    if (userId) dbUser = await db.collection("user").findOne({ _id: { $in: idVariants(userId) } });
    if (!dbUser && payload.email) dbUser = await db.collection("user").findOne({ email: payload.email });
    if (!dbUser) {
      return res.status(401).json({ success: false, message: "User account not found. Please sign in again." });
    }
    if (dbUser.isBanned) {
      return res.status(403).json({ success: false, message: "This account has been banned." });
    }
    req.user = sanitizeUser(dbUser);
    req.dbUser = dbUser;
    req.userId = String(dbUser._id);
    next();
  } catch (e) {
    return res.status(401).json({ success: false, message: "Invalid or expired token." });
  }
}

export function requireRoles(...roles) {
  return (req, res, next) => {
    if (!req.user) return res.status(401).json({ success: false, message: "Authentication required." });
    if (!roles.includes(req.user.role)) {
      return res.status(403).json({ success: false, message: "You do not have permission to perform this action." });
    }
    next();
  };
}

export const requireAdmin = requireRoles("admin");

export function requireApprovedSeller(req, res, next) {
  if (!req.user) return res.status(401).json({ success: false, message: "Authentication required." });
  if (req.user.role !== "seller") {
    return res.status(403).json({ success: false, message: "Only seller accounts can perform this action." });
  }
  if (req.user.sellerStatus !== "approved") {
    return res.status(403).json({ success: false, message: "Your seller account is pending admin approval." });
  }
  next();
}
