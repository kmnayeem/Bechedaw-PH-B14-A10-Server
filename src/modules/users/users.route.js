import { Router } from "express";
import { getDb } from "../../config/db.js";
import { verifyToken, requireAdmin } from "../../middleware/auth.js";
import { escapeRegex, idVariants, sanitizeUser, parsePagination } from "../../utils/helpers.js";

const router = Router();

router.get("/users/me", verifyToken, async (req, res) => {
  const app = await getSellerApplication(req.userId);
  return res.json({ success: true, user: req.user, sellerApplication: app });
});

async function getSellerApplication(userId) {
  const db = getDb();
  return db.collection("sellerApplications").findOne(
    { userId: { $in: idVariants(userId).map(String) } },
    { sort: { createdAt: -1 } }
  );
}

router.patch("/users/me/profile", verifyToken, async (req, res) => {
  const db = getDb();
  const allowed = ["name", "phone", "address", "profileImage", "businessName", "businessDescription"];
  const update = { updatedAt: new Date() };
  for (const f of allowed) {
    if (typeof req.body?.[f] === "string") update[f] = req.body[f].trim().slice(0, 500);
  }
  if (update.name !== undefined && !update.name) return res.status(400).json({ success: false, message: "Name cannot be empty." });
  if (update.profileImage !== undefined && update.profileImage && !/^https?:\/\//i.test(update.profileImage)) {
    return res.status(400).json({ success: false, message: "Profile image must be a valid URL." });
  }
  await db.collection("user").updateOne({ _id: { $in: idVariants(req.userId) } }, { $set: update });
  const fresh = await db.collection("user").findOne({ _id: { $in: idVariants(req.userId) } });
  return res.json({ success: true, message: "Profile updated.", user: sanitizeUser(fresh) });
});

// Admin: search/list users
router.get("/admin/users", verifyToken, requireAdmin, async (req, res) => {
  const db = getDb();
  const { page, limit, skip } = parsePagination(req.query);
  const q = {};
  if (req.query.search) {
    const rx = new RegExp(escapeRegex(String(req.query.search)), "i");
    q.$or = [{ name: rx }, { email: rx }];
  }
  if (req.query.role) q.role = req.query.role;
  const total = await db.collection("user").countDocuments(q);
  const users = await db.collection("user").find(q).sort({ createdAt: -1 }).skip(skip).limit(limit).toArray();
  return res.json({ success: true, users: users.map(sanitizeUser), pagination: { page, limit, totalResults: total, totalPages: Math.max(1, Math.ceil(total / limit)) } });
});

router.get("/admin/users/:id", verifyToken, requireAdmin, async (req, res) => {
  const db = getDb();
  const u = await db.collection("user").findOne({ _id: { $in: idVariants(req.params.id) } });
  if (!u) return res.status(404).json({ success: false, message: "User not found." });
  return res.json({ success: true, user: sanitizeUser(u) });
});

router.patch("/admin/users/:id/ban", verifyToken, requireAdmin, async (req, res) => {
  if (String(req.params.id) === req.userId) return res.status(400).json({ success: false, message: "You cannot ban your own account." });
  const db = getDb();
  const target = await db.collection("user").findOne({ _id: { $in: idVariants(req.params.id) } });
  if (!target) return res.status(404).json({ success: false, message: "User not found." });
  if (target.role === "admin") return res.status(403).json({ success: false, message: "Admin accounts cannot be banned here." });

  const isBanned = !!req.body?.isBanned;
  const banReason = isBanned ? String(req.body?.banReason || "").trim().slice(0, 300) : "";

  await db.collection("user").updateOne(
    { _id: target._id },
    { $set: { isBanned, banReason, updatedAt: new Date() } }
  );

  // Immediately invalidate active Better Auth sessions when banning a user.
  if (isBanned) {
    await db.collection("session").deleteMany({ userId: { $in: [String(target._id), target._id] } }).catch(() => {});
  }

  return res.json({ success: true, message: isBanned ? "User banned." : "User unbanned." });
});

// Direct Buyer <-> Seller role switching is intentionally disabled.
// Buyers must apply via /api/seller-applications and be approved by an admin.
router.patch("/admin/users/:id/role", verifyToken, requireAdmin, async (req, res) => {
  return res.status(403).json({
    success: false,
    message: "Direct role switching is disabled. Buyers must submit a seller application for admin approval.",
  });
});

export default router;
