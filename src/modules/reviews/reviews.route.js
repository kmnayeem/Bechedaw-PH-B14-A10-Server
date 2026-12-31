import { Router } from "express";
import { getDb } from "../../config/db.js";
import { verifyToken, requireAdmin } from "../../middleware/auth.js";
import { idVariants, parsePagination, getUserById } from "../../utils/helpers.js";

const router = Router();

async function shape(db, r) {
  const reviewer = r.reviewerId ? await getUserById(db, r.reviewerId) : null;
  return {
    ...r, _id: String(r._id),
    reviewer: reviewer ? { _id: String(reviewer._id), name: reviewer.name || "", profileImage: reviewer.profileImage || reviewer.image || "" } : null,
  };
}

router.post("/reviews", verifyToken, async (req, res) => {
  const orderId = String(req.body?.orderId || "");
  const rating = Number(req.body?.rating);
  const comment = String(req.body?.comment || "").trim().slice(0, 1000);
  if (!orderId) return res.status(400).json({ success: false, message: "orderId is required." });
  if (!Number.isInteger(rating) || rating < 1 || rating > 5) return res.status(400).json({ success: false, message: "Rating must be an integer between 1 and 5." });
  const db = getDb();
  const order = await db.collection("orders").findOne({ _id: { $in: idVariants(orderId) } });
  if (!order) return res.status(404).json({ success: false, message: "Order not found." });
  if (String(order.buyerId) !== req.userId) return res.status(403).json({ success: false, message: "Only the buyer of this order can review it." });
  if (order.paymentStatus !== "paid") return res.status(400).json({ success: false, message: "Reviews are allowed only for paid orders." });
  if (order.status !== "delivered") return res.status(400).json({ success: false, message: "Reviews are allowed only after the order is delivered." });
  const doc = {
    orderId: String(order._id), reviewerId: req.userId, sellerId: String(order.sellerId),
    listingId: String(order.listingId), rating, comment, createdAt: new Date(),
  };
  try {
    const r = await db.collection("reviews").insertOne(doc);
    return res.status(201).json({ success: true, message: "Review submitted.", review: { ...doc, _id: String(r.insertedId) } });
  } catch (e) {
    if (e.code === 11000) return res.status(409).json({ success: false, message: "You have already reviewed this order." });
    throw e;
  }
});

router.get("/reviews/mine", verifyToken, async (req, res) => {
  const db = getDb();
  const rows = await db.collection("reviews").find({ reviewerId: req.userId }).sort({ createdAt: -1 }).toArray();
  return res.json({ success: true, reviews: await Promise.all(rows.map((r) => shape(db, r))) });
});

router.get("/reviews/seller/:sellerId", async (req, res) => {
  const db = getDb();
  const rows = await db.collection("reviews").find({ sellerId: String(req.params.sellerId) }).sort({ createdAt: -1 }).limit(50).toArray();
  const avg = rows.length ? rows.reduce((s, r) => s + r.rating, 0) / rows.length : 0;
  return res.json({ success: true, reviews: await Promise.all(rows.map((r) => shape(db, r))), averageRating: Math.round(avg * 10) / 10, total: rows.length });
});

router.get("/admin/reviews", verifyToken, requireAdmin, async (req, res) => {
  const db = getDb();
  const { page, limit, skip } = parsePagination(req.query);
  const total = await db.collection("reviews").countDocuments({});
  const rows = await db.collection("reviews").find({}).sort({ createdAt: -1 }).skip(skip).limit(limit).toArray();
  return res.json({ success: true, reviews: await Promise.all(rows.map((r) => shape(db, r))), pagination: { page, limit, totalResults: total, totalPages: Math.max(1, Math.ceil(total / limit)) } });
});

router.delete("/admin/reviews/:id", verifyToken, requireAdmin, async (req, res) => {
  const db = getDb();
  const r = await db.collection("reviews").deleteOne({ _id: { $in: idVariants(req.params.id) } });
  if (!r.deletedCount) return res.status(404).json({ success: false, message: "Review not found." });
  return res.json({ success: true, message: "Review removed." });
});

export default router;
