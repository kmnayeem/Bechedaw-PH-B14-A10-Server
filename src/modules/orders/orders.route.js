import { Router } from "express";
import { getDb } from "../../config/db.js";
import { verifyToken, requireAdmin } from "../../middleware/auth.js";
import { idVariants, notify, getUserById, escapeRegex, parsePagination } from "../../utils/helpers.js";

const router = Router();

export async function shapeOrder(db, o) {
  const listing = o.listingId ? await db.collection("listings").findOne({ _id: { $in: idVariants(o.listingId) } }) : null;
  const buyer = o.buyerId ? await getUserById(db, o.buyerId) : null;
  const seller = o.sellerId ? await getUserById(db, o.sellerId) : null;
  const safeUser = (u) => (u ? { _id: String(u._id), name: u.name || "", email: u.email || "", profileImage: u.profileImage || u.image || "", businessName: u.businessName || "" } : null);
  return {
    ...o, _id: String(o._id),
    listing: listing ? { _id: String(listing._id), title: listing.title, price: listing.price, images: listing.images || [], condition: listing.condition, location: listing.location, status: listing.status } : null,
    buyer: safeUser(buyer), seller: safeUser(seller),
  };
}

async function getOrder(db, id) {
  return db.collection("orders").findOne({ _id: { $in: idVariants(id) } });
}

router.get("/orders/buyer", verifyToken, async (req, res) => {
  const db = getDb();
  const rows = await db.collection("orders").find({ buyerId: req.userId }).sort({ createdAt: -1 }).toArray();
  return res.json({ success: true, orders: await Promise.all(rows.map((o) => shapeOrder(db, o))) });
});

router.get("/orders/seller", verifyToken, async (req, res) => {
  const db = getDb();
  const rows = await db.collection("orders").find({ sellerId: req.userId }).sort({ createdAt: -1 }).toArray();
  return res.json({ success: true, orders: await Promise.all(rows.map((o) => shapeOrder(db, o))) });
});

router.get("/orders/:id", verifyToken, async (req, res) => {
  const db = getDb();
  const o = await getOrder(db, req.params.id);
  if (!o) return res.status(404).json({ success: false, message: "Order not found." });
  const allowed = req.user.role === "admin" || String(o.buyerId) === req.userId || String(o.sellerId) === req.userId;
  if (!allowed) return res.status(403).json({ success: false, message: "You do not have access to this order." });
  return res.json({ success: true, order: await shapeOrder(db, o) });
});

// Valid transitions only:
// seller: confirmed -> shipped ; buyer: shipped -> delivered ;
// buyer/seller: pending/confirmed+unpaid -> cancelled ; admin handles refund
router.patch("/orders/:id/status", verifyToken, async (req, res) => {
  const next = String(req.body?.status || "");
  const db = getDb();
  const o = await getOrder(db, req.params.id);
  if (!o) return res.status(404).json({ success: false, message: "Order not found." });
  const isBuyer = String(o.buyerId) === req.userId;
  const isSeller = String(o.sellerId) === req.userId;
  const isAdmin = req.user.role === "admin";

  let ok = false;
  if (next === "shipped" && isSeller && o.status === "confirmed" && o.paymentStatus === "paid") ok = true;
  if (next === "delivered" && isBuyer && o.status === "shipped") ok = true;
  if (next === "cancelled" && (isBuyer || isSeller || isAdmin) && ["pending"].includes(o.status) && o.paymentStatus === "unpaid") ok = true;
  if (next === "cancelled" && isAdmin && o.status === "confirmed" && o.paymentStatus === "unpaid") ok = true;
  if (!ok) return res.status(400).json({ success: false, message: `Cannot move order from ${o.status}/${o.paymentStatus} to ${next}.` });

  await db.collection("orders").updateOne({ _id: o._id, status: o.status }, { $set: { status: next, updatedAt: new Date() } });
  const other = isBuyer ? o.sellerId : o.buyerId;
  await notify(db, other, "order_status", "Order status updated", `Order ${String(o._id).slice(-6)} is now ${next}.`, { orderId: String(o._id) });
  const fresh = await getOrder(db, o._id);
  return res.json({ success: true, message: `Order marked ${next}.`, order: await shapeOrder(db, fresh) });
});

router.get("/orders/:id/receipt", verifyToken, async (req, res) => {
  const db = getDb();
  const o = await getOrder(db, req.params.id);
  if (!o) return res.status(404).json({ success: false, message: "Order not found." });
  const allowed = req.user.role === "admin" || String(o.buyerId) === req.userId || String(o.sellerId) === req.userId;
  if (!allowed) return res.status(403).json({ success: false, message: "You do not have access to this receipt." });
  if (o.paymentStatus !== "paid") return res.status(400).json({ success: false, message: "A receipt is available only for verified paid orders." });
  const payment = await db.collection("payments").findOne({ orderId: String(o._id), status: "paid" });
  return res.json({
    success: true,
    receipt: {
      orderId: String(o._id), amount: o.amount, currency: process.env.STRIPE_CURRENCY || "bdt",
      paymentStatus: o.paymentStatus, orderStatus: o.status,
      transactionId: payment?.transactionId || null, method: payment?.method || "stripe",
      createdAt: payment?.createdAt || o.updatedAt, listingId: String(o.listingId),
    },
  });
});

// Admin orders
router.get("/admin/orders", verifyToken, requireAdmin, async (req, res) => {
  const db = getDb();
  const { page, limit, skip } = parsePagination(req.query);
  const q = {};
  if (req.query.status) q.status = req.query.status;
  if (req.query.paymentStatus) q.paymentStatus = req.query.paymentStatus;
  if (req.query.search) {
    const rx = new RegExp(escapeRegex(String(req.query.search)), "i");
    const users = await db.collection("user").find({ $or: [{ name: rx }, { email: rx }] }).limit(20).toArray();
    const ids = users.map((u) => String(u._id));
    q.$or = [{ buyerId: { $in: ids } }, { sellerId: { $in: ids } }];
  }
  const total = await db.collection("orders").countDocuments(q);
  const rows = await db.collection("orders").find(q).sort({ createdAt: -1 }).skip(skip).limit(limit).toArray();
  return res.json({ success: true, orders: await Promise.all(rows.map((o) => shapeOrder(db, o))), pagination: { page, limit, totalResults: total, totalPages: Math.max(1, Math.ceil(total / limit)) } });
});

export default router;
