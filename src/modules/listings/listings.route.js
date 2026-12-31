import { Router } from "express";
import { getDb } from "../../config/db.js";
import { verifyToken, requireAdmin, requireApprovedSeller } from "../../middleware/auth.js";
import { escapeRegex, idVariants, parsePagination, paginated, notify, getUserById, publicSeller } from "../../utils/helpers.js";

const router = Router();
const CONDITIONS = ["new", "like-new", "used", "refurbished"];
const SORTS = {
  "price-asc": { price: 1 },
  "price-desc": { price: -1 },
  newest: { createdAt: -1 },
  popular: { views: -1 },
};

function validateListing(body, partial = false) {
  const out = {};
  const has = (k) => body?.[k] !== undefined;
  if (!partial || has("title")) {
    out.title = String(body?.title || "").trim().slice(0, 120);
    if (!out.title) return { error: "Title is required." };
  }
  if (!partial || has("description")) {
    out.description = String(body?.description || "").trim().slice(0, 3000);
    if (!out.description) return { error: "Description is required." };
  }
  if (!partial || has("categoryId")) {
    out.categoryId = String(body?.categoryId || "");
    if (!out.categoryId) return { error: "Category is required." };
  }
  if (!partial || has("price")) {
    out.price = Number(body?.price);
    if (!Number.isFinite(out.price) || out.price <= 0) return { error: "A valid price greater than 0 is required." };
  }
  if (!partial || has("condition")) {
    out.condition = String(body?.condition || "");
    if (!CONDITIONS.includes(out.condition)) return { error: `Condition must be one of: ${CONDITIONS.join(", ")}.` };
  }
  if (!partial || has("location")) {
    out.location = String(body?.location || "").trim().slice(0, 120);
    if (!out.location) return { error: "Location is required." };
  }
  if (has("images")) {
    const imgs = Array.isArray(body.images) ? body.images.filter((i) => typeof i === "string" && /^https?:\/\//i.test(i)).slice(0, 8) : [];
    out.images = imgs;
  } else if (!partial) out.images = [];
  return { value: out };
}

async function shape(db, listing) {
  const cat = listing.categoryId ? await db.collection("categories").findOne({ _id: { $in: idVariants(listing.categoryId) } }) : null;
  const seller = listing.sellerId ? await getUserById(db, listing.sellerId) : null;
  return {
    ...listing,
    _id: String(listing._id),
    categoryId: String(listing.categoryId || ""),
    category: cat ? { _id: String(cat._id), name: cat.name, image: cat.image || "" } : null,
    seller: publicSeller(seller),
  };
}

export function buildPublicQuery(query) {
  const q = { status: "approved" };
  const search = String(query.search || query.q || "").trim();
  if (search) {
    const rx = new RegExp(escapeRegex(search), "i");
    q.$or = [{ title: rx }, { description: rx }, { location: rx }];
  }
  const cat = query.categoryId || query.category;
  if (cat) q.categoryId = String(cat);
  if (query.condition && CONDITIONS.includes(query.condition)) q.condition = query.condition;
  if (query.location) q.location = new RegExp(escapeRegex(String(query.location)), "i");
  const min = Number(query.minPrice);
  const max = Number(query.maxPrice);
  if (Number.isFinite(min) && query.minPrice !== undefined && query.minPrice !== "") q.price = { ...(q.price || {}), $gte: min };
  if (Number.isFinite(max) && query.maxPrice !== undefined && query.maxPrice !== "") q.price = { ...(q.price || {}), $lte: max };
  if (q.price && q.price.$gte !== undefined && q.price.$lte !== undefined && q.price.$gte > q.price.$lte) q.price = { $gte: q.price.$lte, $lte: q.price.$gte };
  if (query.featured === "true") q.isFeatured = true;
  return q;
}

// Public browse with search/filter/sort/pagination (all in MongoDB)
router.get("/listings", async (req, res) => {
  const db = getDb();
  const { page, limit, skip } = parsePagination(req.query);
  const q = buildPublicQuery(req.query);
  const sort = SORTS[req.query.sort] || SORTS.newest;
  const total = await db.collection("listings").countDocuments(q);
  const docs = await db.collection("listings").find(q).sort(sort).skip(skip).limit(limit).toArray();
  const items = await Promise.all(docs.map((d) => shape(db, d)));
  return res.json({ success: true, ...paginated(items, total, page, limit) });
});

router.get("/listings/featured", async (req, res) => {
  const db = getDb();
  const docs = await db.collection("listings").find({ status: "approved", isFeatured: true }).sort({ views: -1 }).limit(8).toArray();
  return res.json({ success: true, items: await Promise.all(docs.map((d) => shape(db, d))) });
});

router.get("/listings/:id", async (req, res) => {
  const db = getDb();
  const doc = await db.collection("listings").findOne({ _id: { $in: idVariants(req.params.id) } });
  if (!doc) return res.status(404).json({ success: false, message: "Listing not found." });
  const isPublic = doc.status === "approved";
  // owner/admin may preview non-public listings via seller/admin endpoints;
  // public endpoint only serves approved listings
  if (!isPublic) return res.status(404).json({ success: false, message: "Listing not found." });
  await db.collection("listings").updateOne({ _id: doc._id }, { $inc: { views: 1 } });
  doc.views = (doc.views || 0) + 1;
  return res.json({ success: true, listing: await shape(db, doc) });
});

// Seller: create (approved sellers only) -> starts pending
router.post("/seller/listings", verifyToken, requireApprovedSeller, async (req, res) => {
  const { value, error } = validateListing(req.body);
  if (error) return res.status(400).json({ success: false, message: error });
  const db = getDb();
  const cat = await db.collection("categories").findOne({ _id: { $in: idVariants(value.categoryId) } });
  if (!cat) return res.status(400).json({ success: false, message: "Selected category does not exist." });
  const doc = {
    ...value, categoryId: String(cat._id), sellerId: req.userId,
    status: "pending", isFeatured: false, views: 0,
    createdAt: new Date(), updatedAt: new Date(),
  };
  const r = await db.collection("listings").insertOne(doc);
  return res.status(201).json({ success: true, message: "Listing submitted for admin approval.", listing: { ...doc, _id: String(r.insertedId) } });
});

router.get("/seller/listings", verifyToken, requireApprovedSeller, async (req, res) => {
  const db = getDb();
  const docs = await db.collection("listings").find({ sellerId: req.userId }).sort({ createdAt: -1 }).toArray();
  return res.json({ success: true, items: await Promise.all(docs.map((d) => shape(db, d))) });
});

router.get("/seller/listings/:id", verifyToken, requireApprovedSeller, async (req, res) => {
  const db = getDb();
  const doc = await db.collection("listings").findOne({ _id: { $in: idVariants(req.params.id) }, sellerId: req.userId });
  if (!doc) return res.status(404).json({ success: false, message: "Your listing was not found." });
  return res.json({ success: true, listing: await shape(db, doc) });
});

router.patch("/seller/listings/:id", verifyToken, requireApprovedSeller, async (req, res) => {
  const db = getDb();
  const doc = await db.collection("listings").findOne({ _id: { $in: idVariants(req.params.id) }, sellerId: req.userId });
  if (!doc) return res.status(404).json({ success: false, message: "Your listing was not found." });
  if (doc.status === "sold") return res.status(400).json({ success: false, message: "A sold listing cannot be edited." });
  const { value, error } = validateListing(req.body, true);
  if (error) return res.status(400).json({ success: false, message: error });
  if (value.categoryId) {
    const cat = await db.collection("categories").findOne({ _id: { $in: idVariants(value.categoryId) } });
    if (!cat) return res.status(400).json({ success: false, message: "Selected category does not exist." });
    value.categoryId = String(cat._id);
  }
  // Editing an approved listing sends it back for re-moderation so the
  // public listing always matches what an admin approved.
  const set = { ...value, updatedAt: new Date() };
  if (doc.status === "approved") { set.status = "pending"; set.isFeatured = false; }
  await db.collection("listings").updateOne({ _id: doc._id }, { $set: set });
  return res.json({ success: true, message: doc.status === "approved" ? "Listing updated and sent for re-approval." : "Listing updated." });
});

router.delete("/seller/listings/:id", verifyToken, requireApprovedSeller, async (req, res) => {
  const db = getDb();
  const doc = await db.collection("listings").findOne({ _id: { $in: idVariants(req.params.id) }, sellerId: req.userId });
  if (!doc) return res.status(404).json({ success: false, message: "Your listing was not found." });
  const paidOrder = await db.collection("orders").findOne({ listingId: String(doc._id), paymentStatus: "paid" });
  if (paidOrder) return res.status(400).json({ success: false, message: "This listing has a paid order and cannot be deleted. Order records must be preserved." });
  await db.collection("listings").deleteOne({ _id: doc._id });
  await db.collection("wishlist").deleteMany({ listingId: String(doc._id) });
  return res.json({ success: true, message: "Listing deleted." });
});

// Admin moderation
router.get("/admin/listings", verifyToken, requireAdmin, async (req, res) => {
  const db = getDb();
  const { page, limit, skip } = parsePagination(req.query);
  const q = {};
  if (req.query.status) q.status = req.query.status;
  if (req.query.search) {
    const rx = new RegExp(escapeRegex(String(req.query.search)), "i");
    q.$or = [{ title: rx }, { description: rx }, { location: rx }];
  }
  if (req.query.categoryId) q.categoryId = String(req.query.categoryId);
  const total = await db.collection("listings").countDocuments(q);
  const docs = await db.collection("listings").find(q).sort({ createdAt: -1 }).skip(skip).limit(limit).toArray();
  return res.json({ success: true, ...paginated(await Promise.all(docs.map((d) => shape(db, d))), total, page, limit) });
});

router.patch("/admin/listings/:id/status", verifyToken, requireAdmin, async (req, res) => {
  const status = req.body?.status;
  if (!["approved", "rejected", "pending"].includes(status)) return res.status(400).json({ success: false, message: "Status must be approved, rejected or pending." });
  const db = getDb();
  const doc = await db.collection("listings").findOne({ _id: { $in: idVariants(req.params.id) } });
  if (!doc) return res.status(404).json({ success: false, message: "Listing not found." });
  if (doc.status === "sold" && status !== "pending") return res.status(400).json({ success: false, message: "A sold listing cannot change status here." });
  await db.collection("listings").updateOne({ _id: doc._id }, { $set: { status, updatedAt: new Date() } });
  await notify(db, doc.sellerId, "listing_status", "Listing updated", `Your listing "${doc.title}" was ${status}.`, { listingId: String(doc._id) });
  return res.json({ success: true, message: `Listing ${status}.` });
});

router.patch("/admin/listings/:id/feature", verifyToken, requireAdmin, async (req, res) => {
  const db = getDb();
  const doc = await db.collection("listings").findOne({ _id: { $in: idVariants(req.params.id) } });
  if (!doc) return res.status(404).json({ success: false, message: "Listing not found." });
  const isFeatured = !!req.body?.isFeatured;
  await db.collection("listings").updateOne({ _id: doc._id }, { $set: { isFeatured, updatedAt: new Date() } });
  return res.json({ success: true, message: isFeatured ? "Listing featured." : "Listing unfeatured." });
});

router.delete("/admin/listings/:id", verifyToken, requireAdmin, async (req, res) => {
  const db = getDb();
  const doc = await db.collection("listings").findOne({ _id: { $in: idVariants(req.params.id) } });
  if (!doc) return res.status(404).json({ success: false, message: "Listing not found." });
  await db.collection("listings").deleteOne({ _id: doc._id });
  await db.collection("wishlist").deleteMany({ listingId: String(doc._id) });
  return res.json({ success: true, message: "Listing removed." });
});

export default router;
