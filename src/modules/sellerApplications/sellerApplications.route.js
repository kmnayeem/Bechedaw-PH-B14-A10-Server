import { Router } from "express";
import { getDb } from "../../config/db.js";
import { verifyToken, requireAdmin } from "../../middleware/auth.js";
import { idVariants, notify, parsePagination } from "../../utils/helpers.js";

const router = Router();

router.post("/seller-applications", verifyToken, async (req, res) => {
  if (req.user.role === "admin") return res.status(400).json({ success: false, message: "Admin accounts cannot apply as sellers." });
  const businessName = String(req.body?.businessName || "").trim().slice(0, 120);
  const businessDescription = String(req.body?.businessDescription || "").trim().slice(0, 1000);
  const nidOrDocument = String(req.body?.nidOrDocument || "").trim().slice(0, 1000);
  if (!businessName) return res.status(400).json({ success: false, message: "Business name is required." });
  if (!businessDescription) return res.status(400).json({ success: false, message: "Business description is required." });
  const db = getDb();
  const existing = await db.collection("sellerApplications")
    .find({ userId: { $in: idVariants(req.userId).map(String) } }).sort({ createdAt: -1 }).toArray();
  const active = existing.find((a) => ["pending", "approved"].includes(a.status));
  if (active) return res.status(409).json({ success: false, message: `You already have a ${active.status} seller application.` });
  if (req.user.role === "seller" && req.user.sellerStatus === "approved") {
    return res.status(409).json({ success: false, message: "You are already an approved seller." });
  }
  const doc = {
    userId: req.userId, businessName, businessDescription, nidOrDocument,
    status: "pending", reviewedBy: null, reviewedAt: null,
    createdAt: new Date(), updatedAt: new Date(),
  };
  const r = await db.collection("sellerApplications").insertOne(doc);
  // Applicant becomes a pending seller (can log in, cannot list yet)
  await db.collection("user").updateOne({ _id: { $in: idVariants(req.userId) } }, {
    $set: { role: "seller", sellerStatus: "pending", businessName, businessDescription, updatedAt: new Date() },
  });
  return res.status(201).json({ success: true, message: "Seller application submitted. An admin will review it.", application: { ...doc, _id: String(r.insertedId) } });
});

router.get("/seller-applications/me", verifyToken, async (req, res) => {
  const db = getDb();
  const apps = await db.collection("sellerApplications")
    .find({ userId: { $in: idVariants(req.userId).map(String) } }).sort({ createdAt: -1 }).toArray();
  return res.json({ success: true, applications: apps.map((a) => ({ ...a, _id: String(a._id) })), application: apps[0] ? { ...apps[0], _id: String(apps[0]._id) } : null });
});

router.get("/admin/seller-applications", verifyToken, requireAdmin, async (req, res) => {
  const db = getDb();
  const { page, limit, skip } = parsePagination(req.query);
  const q = {};
  if (req.query.status) q.status = req.query.status;
  const total = await db.collection("sellerApplications").countDocuments(q);
  const apps = await db.collection("sellerApplications").find(q).sort({ createdAt: -1 }).skip(skip).limit(limit).toArray();
  const out = [];
  for (const a of apps) {
    const u = await db.collection("user").findOne({ _id: { $in: idVariants(a.userId) } });
    out.push({ ...a, _id: String(a._id), applicant: u ? { _id: String(u._id), name: u.name, email: u.email } : null });
  }
  return res.json({ success: true, applications: out, pagination: { page, limit, totalResults: total, totalPages: Math.max(1, Math.ceil(total / limit)) } });
});

router.patch("/admin/seller-applications/:id", verifyToken, requireAdmin, async (req, res) => {
  const decision = req.body?.decision || req.body?.status;
  if (!["approved", "rejected"].includes(decision)) return res.status(400).json({ success: false, message: "Decision must be approved or rejected." });
  const db = getDb();
  const app = await db.collection("sellerApplications").findOne({ _id: { $in: idVariants(req.params.id) } });
  if (!app) return res.status(404).json({ success: false, message: "Application not found." });
  if (app.status !== "pending") return res.status(400).json({ success: false, message: "This application has already been reviewed." });
  await db.collection("sellerApplications").updateOne({ _id: app._id }, {
    $set: { status: decision, reviewedBy: req.userId, reviewedAt: new Date(), updatedAt: new Date() },
  });
  if (decision === "approved") {
    await db.collection("user").updateOne({ _id: { $in: idVariants(app.userId) } }, {
      $set: { role: "seller", sellerStatus: "approved", businessName: app.businessName, businessDescription: app.businessDescription, updatedAt: new Date() },
    });
  } else {
    // Rejected: preserve buyer access. If they were only a pending seller
    // because of this application, return them to buyer role.
    const u = await db.collection("user").findOne({ _id: { $in: idVariants(app.userId) } });
    if (u && u.role === "seller" && u.sellerStatus === "pending") {
      await db.collection("user").updateOne({ _id: u._id }, { $set: { role: "user", sellerStatus: "rejected", updatedAt: new Date() } });
    } else {
      await db.collection("user").updateOne({ _id: { $in: idVariants(app.userId) } }, { $set: { sellerStatus: "rejected", updatedAt: new Date() } });
    }
  }
  await notify(db, app.userId, "seller_application", "Seller application reviewed", `Your seller application was ${decision}.`, { applicationId: String(app._id) });
  return res.json({ success: true, message: `Application ${decision}.` });
});

export default router;
