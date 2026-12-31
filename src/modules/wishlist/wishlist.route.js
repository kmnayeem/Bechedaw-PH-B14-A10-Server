import { Router } from "express";
import { getDb } from "../../config/db.js";
import { verifyToken } from "../../middleware/auth.js";
import { idVariants } from "../../utils/helpers.js";

const router = Router();

router.get("/wishlist", verifyToken, async (req, res) => {
  const db = getDb();
  const rows = await db.collection("wishlist").find({ userId: req.userId }).sort({ createdAt: -1 }).toArray();
  const items = [];
  for (const r of rows) {
    const listing = await db.collection("listings").findOne({ _id: { $in: idVariants(r.listingId) } });
    if (listing) items.push({ ...listing, _id: String(listing._id) });
  }
  return res.json({ success: true, items, count: items.length });
});

router.post("/wishlist", verifyToken, async (req, res) => {
  const listingId = String(req.body?.listingId || "");
  if (!listingId) return res.status(400).json({ success: false, message: "listingId is required." });
  const db = getDb();
  const listing = await db.collection("listings").findOne({ _id: { $in: idVariants(listingId) } });
  if (!listing || listing.status !== "approved") return res.status(404).json({ success: false, message: "Approved listing not found." });
  try {
    await db.collection("wishlist").insertOne({ userId: req.userId, listingId: String(listing._id), createdAt: new Date() });
  } catch (e) {
    if (e.code === 11000) return res.status(409).json({ success: false, message: "This listing is already in your wishlist." });
    throw e;
  }
  return res.status(201).json({ success: true, message: "Added to wishlist." });
});

router.delete("/wishlist/:listingId", verifyToken, async (req, res) => {
  const db = getDb();
  const r = await db.collection("wishlist").deleteOne({ userId: req.userId, listingId: String(req.params.listingId) });
  if (!r.deletedCount) return res.status(404).json({ success: false, message: "Wishlist item not found." });
  return res.json({ success: true, message: "Removed from wishlist." });
});

export default router;
