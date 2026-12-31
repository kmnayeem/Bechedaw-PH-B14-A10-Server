import { Router } from "express";
import { getDb } from "../../config/db.js";
import { verifyToken, requireAdmin } from "../../middleware/auth.js";
import { idVariants } from "../../utils/helpers.js";

const router = Router();

function clean(body) {
  return {
    name: String(body?.name || "").trim().slice(0, 80),
    description: String(body?.description || "").trim().slice(0, 500),
    image: String(body?.image || "").trim().slice(0, 1000),
    isActive: body?.isActive !== false,
  };
}

router.get("/categories", async (req, res) => {
  const db = getDb();
  const q = req.query.all === "true" ? {} : { isActive: { $ne: false } };
  const cats = await db.collection("categories").find(q).sort({ name: 1 }).toArray();
  // attach listing counts for active categories
  const counts = await db.collection("listings").aggregate([
    { $match: { status: "approved" } },
    { $group: { _id: "$categoryId", count: { $sum: 1 } } },
  ]).toArray();
  const map = Object.fromEntries(counts.map((c) => [String(c._id), c.count]));
  return res.json({ success: true, categories: cats.map((c) => ({ ...c, _id: String(c._id), listingCount: map[String(c._id)] || 0 })) });
});

router.get("/categories/:id", async (req, res) => {
  const db = getDb();
  const c = await db.collection("categories").findOne({ _id: { $in: idVariants(req.params.id) } });
  if (!c) return res.status(404).json({ success: false, message: "Category not found." });
  return res.json({ success: true, category: { ...c, _id: String(c._id) } });
});

router.post("/admin/categories", verifyToken, requireAdmin, async (req, res) => {
  const data = clean(req.body);
  if (!data.name) return res.status(400).json({ success: false, message: "Category name is required." });
  const db = getDb();
  const dup = await db.collection("categories").findOne({ name: new RegExp(`^${data.name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`, "i") });
  if (dup) return res.status(409).json({ success: false, message: "A category with this name already exists." });
  const doc = { ...data, createdAt: new Date(), updatedAt: new Date() };
  const r = await db.collection("categories").insertOne(doc);
  return res.status(201).json({ success: true, message: "Category created.", category: { ...doc, _id: String(r.insertedId) } });
});

router.patch("/admin/categories/:id", verifyToken, requireAdmin, async (req, res) => {
  const db = getDb();
  const existing = await db.collection("categories").findOne({ _id: { $in: idVariants(req.params.id) } });
  if (!existing) return res.status(404).json({ success: false, message: "Category not found." });
  const data = clean({ ...existing, ...req.body });
  if (!data.name) return res.status(400).json({ success: false, message: "Category name is required." });
  await db.collection("categories").updateOne({ _id: existing._id }, { $set: { ...data, updatedAt: new Date() } });
  return res.json({ success: true, message: "Category updated." });
});

router.delete("/admin/categories/:id", verifyToken, requireAdmin, async (req, res) => {
  const db = getDb();
  const existing = await db.collection("categories").findOne({ _id: { $in: idVariants(req.params.id) } });
  if (!existing) return res.status(404).json({ success: false, message: "Category not found." });
  const count = await db.collection("listings").countDocuments({ categoryId: String(existing._id) });
  if (count > 0) return res.status(400).json({ success: false, message: `This category still has ${count} listing(s). Reassign or remove them first.` });
  await db.collection("categories").deleteOne({ _id: existing._id });
  return res.json({ success: true, message: "Category deleted." });
});

export default router;
