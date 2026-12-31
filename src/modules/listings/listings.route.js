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

const pendingSubscribers = new Set();
const featuredSubscribers = new Set();

async function getPendingListingCount(db) {
  return db.collection("listings").countDocuments({ status: "pending" });
}

async function broadcastPendingCount(db) {
  if (!pendingSubscribers.size) return;
  const count = await getPendingListingCount(db).catch(() => 0);
  const payload = `data: ${JSON.stringify({ pendingCount: count })}\n\n`;
  for (const res of pendingSubscribers) {
    try {
      res.write(payload);
    } catch {
      pendingSubscribers.delete(res);
    }
  }
}

function broadcastFeaturedUpdate() {
  if (!featuredSubscribers.size) return;
  const payload = `data: ${JSON.stringify({ updatedAt: Date.now() })}\n\n`;
  for (const res of featuredSubscribers) {
    try {
      res.write(payload);
    } catch {
      featuredSubscribers.delete(res);
    }
  }
}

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
  if (has("quantity")) {
    const qty = Number(body?.quantity);
    if (!Number.isInteger(qty) || qty < 1) return { error: "Quantity must be at least 1." };
    out.quantity = qty;
  } else if (!partial) {
    out.quantity = 1;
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

export async function buildPublicQuery(query, db = null) {
  const q = { status: "approved" };
  const search = String(query.search || query.q || "").trim();
  if (search) {
    const rx = new RegExp(escapeRegex(search), "i");
    const orConditions = [{ title: rx }, { description: rx }, { location: rx }];
    if (db) {
      const matchedCats = await db
        .collection("categories")
        .find({ name: rx, isActive: { $ne: false } })
        .project({ _id: 1 })
        .toArray();
      if (matchedCats.length > 0) {
        orConditions.push({ categoryId: { $in: matchedCats.map((c) => String(c._id)) } });
      }
    }
    q.$or = orConditions;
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
  const q = await buildPublicQuery(req.query, db);
  const sort = SORTS[req.query.sort] || SORTS.newest;
  const total = await db.collection("listings").countDocuments(q);
  const docs = await db.collection("listings").find(q).sort(sort).skip(skip).limit(limit).toArray();
  const items = await Promise.all(docs.map((d) => shape(db, d)));
  return res.json({ success: true, ...paginated(items, total, page, limit) });
});

router.get("/listings/featured", async (req, res) => {
  const db = getDb();
  const docs = await db.collection("listings").find({ status: "approved" }).sort({ updatedAt: -1, createdAt: -1 }).limit(8).toArray();
  return res.json({ success: true, items: await Promise.all(docs.map((d) => shape(db, d))) });
});

router.get("/listings/featured-stream", (req, res) => {
  res.setHeader("Content-Type", "text/event-stream");
  res.setHeader("Cache-Control", "no-cache");
  res.setHeader("Connection", "keep-alive");
  res.flushHeaders?.();

  featuredSubscribers.add(res);
  res.write(`data: ${JSON.stringify({ connected: true })}\n\n`);

  const keepAlive = setInterval(() => {
    try {
      res.write(": ping\n\n");
    } catch {
      clearInterval(keepAlive);
      featuredSubscribers.delete(res);
    }
  }, 25000);

  req.on("close", () => {
    clearInterval(keepAlive);
    featuredSubscribers.delete(res);
  });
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

// Seller: create -> starts pending for admin moderation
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
  await broadcastPendingCount(db);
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
  const set = { ...value, updatedAt: new Date() };
  await db.collection("listings").updateOne({ _id: doc._id }, { $set: set });
  return res.json({ success: true, message: "Listing updated." });
});

router.delete("/seller/listings/:id", verifyToken, requireApprovedSeller, async (req, res) => {
  const db = getDb();
  const doc = await db.collection("listings").findOne({ _id: { $in: idVariants(req.params.id) }, sellerId: req.userId });
  if (!doc) return res.status(404).json({ success: false, message: "Your listing was not found." });
  const paidOrder = await db.collection("orders").findOne({ listingId: String(doc._id), paymentStatus: "paid" });
  if (paidOrder) return res.status(400).json({ success: false, message: "This listing has a paid order and cannot be deleted. Order records must be preserved." });
  await db.collection("listings").deleteOne({ _id: doc._id });
  await db.collection("wishlist").deleteMany({ listingId: String(doc._id) });
  if (doc.status === "pending") await broadcastPendingCount(db);
  if (doc.status === "approved") broadcastFeaturedUpdate();
  return res.json({ success: true, message: "Listing deleted." });
});

// Admin moderation
router.get("/admin/listings/pending-count", verifyToken, requireAdmin, async (req, res) => {
  const db = getDb();
  const pendingCount = await getPendingListingCount(db);
  return res.json({ success: true, pendingCount });
});

router.get("/admin/listings/pending-stream", verifyToken, requireAdmin, async (req, res) => {
  res.setHeader("Content-Type", "text/event-stream");
  res.setHeader("Cache-Control", "no-cache");
  res.setHeader("Connection", "keep-alive");
  res.flushHeaders?.();

  pendingSubscribers.add(res);
  const db = getDb();
  const initialCount = await getPendingListingCount(db).catch(() => 0);
  res.write(`data: ${JSON.stringify({ pendingCount: initialCount })}\n\n`);

  const keepAlive = setInterval(() => {
    try {
      res.write(": ping\n\n");
    } catch {
      clearInterval(keepAlive);
      pendingSubscribers.delete(res);
    }
  }, 25000);

  req.on("close", () => {
    clearInterval(keepAlive);
    pendingSubscribers.delete(res);
  });
});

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
  const rejectionReason = status === "rejected" ? String(req.body?.rejectionReason || "").trim().slice(0, 500) : "";
  const updateFields = {
    status,
    moderatedBy: req.userId,
    moderatedAt: new Date(),
    updatedAt: new Date(),
    ...(status === "approved" ? { isFeatured: true } : {}),
    ...(status === "rejected" ? { rejectionReason, isFeatured: false } : { rejectionReason: "" }),
  };
  await db.collection("listings").updateOne({ _id: doc._id }, { $set: updateFields });
  await broadcastPendingCount(db);
  if (status === "approved" || doc.status === "approved") broadcastFeaturedUpdate();
  const reasonNote = rejectionReason ? ` Reason: ${rejectionReason}` : "";
  await notify(db, doc.sellerId, "listing_status", "Listing updated", `Your listing "${doc.title}" was ${status}.${reasonNote}`, { listingId: String(doc._id) });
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
  if (doc.status === "pending") await broadcastPendingCount(db);
  if (doc.status === "approved") broadcastFeaturedUpdate();
  return res.json({ success: true, message: "Listing removed." });
});

export default router;
