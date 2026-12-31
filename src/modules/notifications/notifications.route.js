import { Router } from "express";
import { getDb } from "../../config/db.js";
import { verifyToken } from "../../middleware/auth.js";
import { idVariants } from "../../utils/helpers.js";

const router = Router();

router.get("/notifications", verifyToken, async (req, res) => {
  const db = getDb();
  const rows = await db.collection("notifications").find({ userId: req.userId }).sort({ createdAt: -1 }).limit(100).toArray();
  return res.json({ success: true, notifications: rows.map((n) => ({ ...n, _id: String(n._id) })) });
});

router.get("/notifications/count", verifyToken, async (req, res) => {
  const db = getDb();
  const count = await db.collection("notifications").countDocuments({ userId: req.userId, isRead: false });
  return res.json({ success: true, unread: count });
});

router.patch("/notifications/:id/read", verifyToken, async (req, res) => {
  const db = getDb();
  const r = await db.collection("notifications").updateOne(
    { _id: { $in: idVariants(req.params.id) }, userId: req.userId },
    { $set: { isRead: true } }
  );
  if (!r.matchedCount) return res.status(404).json({ success: false, message: "Notification not found." });
  return res.json({ success: true, message: "Marked as read." });
});

router.patch("/notifications/read-all", verifyToken, async (req, res) => {
  const db = getDb();
  await db.collection("notifications").updateMany({ userId: req.userId, isRead: false }, { $set: { isRead: true } });
  return res.json({ success: true, message: "All notifications marked as read." });
});

export default router;
