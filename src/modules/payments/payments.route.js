import { Router } from "express";
import Stripe from "stripe";
import { getDb } from "../../config/db.js";
import { verifyToken, requireAdmin } from "../../middleware/auth.js";
import { idVariants, notify, priceToMinor, escapeRegex, parsePagination, getUserById } from "../../utils/helpers.js";
import { shapeOrder } from "../orders/orders.route.js";

const router = Router();
const CURRENCY = (process.env.STRIPE_CURRENCY || "bdt").toLowerCase();
const FRONTEND = (process.env.FRONTEND_URL || process.env.CLIENT_URL || "http://localhost:3000").replace(/\/$/, "");

function getStripe() {
  if (!process.env.STRIPE_SECRET_KEY) return null;
  return new Stripe(process.env.STRIPE_SECRET_KEY);
}

// NOTE: No Stripe webhook is used anywhere in this project by design.
// Payment success is established only by retrieving the Checkout Session
// server-side with the secret key and validating it against MongoDB.

router.post("/payments/create-checkout", verifyToken, async (req, res) => {
  if (req.user.role !== "user") {
    return res.status(403).json({ success: false, message: "Only buyer accounts can purchase marketplace listings." });
  }
  const stripe = getStripe();
  if (!stripe) return res.status(503).json({ success: false, message: "Stripe is not configured on the server (STRIPE_SECRET_KEY missing)." });
  const listingId = String(req.body?.listingId || "");
  const shippingAddress = req.body?.shippingAddress;
  if (!listingId) return res.status(400).json({ success: false, message: "listingId is required." });
  if (typeof shippingAddress !== "string" || !shippingAddress.trim()) return res.status(400).json({ success: false, message: "Shipping address is required." });

  const db = getDb();
  const listing = await db.collection("listings").findOne({ _id: { $in: idVariants(listingId) } });
  if (!listing) return res.status(404).json({ success: false, message: "Listing not found." });
  if (listing.status !== "approved") return res.status(400).json({ success: false, message: "This listing is not available for purchase." });
  if (!Number.isFinite(Number(listing.price)) || Number(listing.price) <= 0) {
    return res.status(400).json({ success: false, message: "This listing has an invalid price." });
  }
  if (String(listing.sellerId) === req.userId) return res.status(400).json({ success: false, message: "You cannot buy your own listing." });

  const seller = await getUserById(db, listing.sellerId);
  if (!seller || seller.isBanned || (seller.role !== "seller" && seller.role !== "admin")) {
    return res.status(400).json({ success: false, message: "This listing's seller is not eligible to sell." });
  }

  const paidOrder = await db.collection("orders").findOne({ listingId: String(listing._id), paymentStatus: "paid", status: { $nin: ["cancelled", "refunded"] } });
  if (paidOrder) return res.status(409).json({ success: false, message: "This item has already been purchased." });

  const cleanAddress = shippingAddress.trim().slice(0, 500);

  // Reuse an eligible unpaid order for this buyer+listing (retry-safe)
  let order = await db.collection("orders").findOne({
    buyerId: req.userId, listingId: String(listing._id), paymentStatus: "unpaid", status: "pending",
  });
  if (order) {
    await db.collection("orders").updateOne({ _id: order._id }, { $set: { shippingAddress: cleanAddress, updatedAt: new Date() } });
    order.shippingAddress = cleanAddress;
  } else {
    const doc = {
      buyerId: req.userId, sellerId: String(listing.sellerId), listingId: String(listing._id),
      amount: Number(listing.price), status: "pending", paymentStatus: "unpaid",
      shippingAddress: cleanAddress,
      stripeSessionId: null, createdAt: new Date(), updatedAt: new Date(),
    };
    const r = await db.collection("orders").insertOne(doc);
    order = { ...doc, _id: r.insertedId };
  }

  const amountMinor = priceToMinor(order.amount);
  let session;
  try {
    session = await stripe.checkout.sessions.create({
      mode: "payment",
      // No payment_method_types: current Stripe APIs manage allowed methods
      // via dashboard settings (deprecated parameter removed). Card is the
      // default immediate method for Checkout Sessions.
      line_items: [{
        quantity: 1,
        price_data: {
          currency: CURRENCY,
          unit_amount: amountMinor,
          product_data: { name: String(listing.title).slice(0, 200) },
        },
      }],
      client_reference_id: String(order._id),
      customer_email: req.dbUser.email || undefined,
      metadata: {
        orderId: String(order._id), listingId: String(listing._id), buyerId: req.userId,
        sellerId: String(listing.sellerId), buyerEmail: req.dbUser.email || "",
        productTitle: String(listing.title).slice(0, 100), amount: String(order.amount),
      },
      success_url: `${FRONTEND}/payment/success?session_id={CHECKOUT_SESSION_ID}`,
      cancel_url: `${FRONTEND}/payment/cancel?orderId=${order._id}`,
    });
  } catch (e) {
    console.error("Stripe session error:", e.message);
    return res.status(502).json({ success: false, message: "Could not start Stripe Checkout. Please try again." });
  }

  await db.collection("orders").updateOne({ _id: order._id }, { $set: { stripeSessionId: session.id, updatedAt: new Date() } });
  await db.collection("payments").updateOne(
    { orderId: String(order._id), status: "pending" },
    { $setOnInsert: { orderId: String(order._id), createdAt: new Date() },
      $set: { transactionId: `pending_${session.id}`, amount: Number(order.amount), method: "stripe", status: "pending", stripeSessionId: session.id, updatedAt: new Date() } },
    { upsert: true }
  );
  return res.status(201).json({ success: true, url: session.url, sessionId: session.id, orderId: String(order._id), amount: order.amount, currency: CURRENCY });
});

async function applyPaidSession(db, session, order, stripeEventId = null) {
  const md = session.metadata || {};
  if (md.orderId && String(md.orderId) !== String(order._id)) { const e = new Error("Session order mismatch."); e.status = 400; throw e; }
  if (md.listingId && String(md.listingId) !== String(order.listingId)) { const e = new Error("Session listing mismatch."); e.status = 400; throw e; }
  if (md.buyerId && String(md.buyerId) !== String(order.buyerId)) { const e = new Error("Session buyer mismatch."); e.status = 400; throw e; }
  if (md.sellerId && String(md.sellerId) !== String(order.sellerId)) { const e = new Error("Session seller mismatch."); e.status = 400; throw e; }
  if (session.mode && session.mode !== "payment") { const e = new Error("Invalid Checkout Session mode."); e.status = 400; throw e; }
  if (session.amount_total !== priceToMinor(order.amount)) { const e = new Error("Payment amount does not match the order amount."); e.status = 400; throw e; }
  if ((session.currency || "").toLowerCase() !== CURRENCY) { const e = new Error("Payment currency mismatch."); e.status = 400; throw e; }

  if (order.paymentStatus === "paid") {
    return { order, alreadyPaid: true, session };
  }
  if (session.payment_status !== "paid") {
    return { order, alreadyPaid: false, unpaid: true, session };
  }

  // Conditional transition: only one verification wins (idempotent retries safe)
  const upd = await db.collection("orders").updateOne(
    { _id: order._id, paymentStatus: { $ne: "paid" }, status: { $nin: ["cancelled", "refunded"] } },
    { $set: { paymentStatus: "paid", status: "confirmed", updatedAt: new Date() } }
  );
  if (!upd.modifiedCount) {
    const fresh = await db.collection("orders").findOne({ _id: order._id });
    return { order: fresh, alreadyPaid: fresh?.paymentStatus === "paid", session };
  }

  const paymentUpdate = {
    orderId: String(order._id),
    transactionId: session.id,
    amount: Number(order.amount),
    currency: CURRENCY,
    method: "stripe",
    status: "paid",
    stripeSessionId: session.id,
    paymentIntentId: session.payment_intent || null,
    gatewayResponse: {
      id: session.id,
      payment_status: session.payment_status,
      status: session.status,
      currency: session.currency,
      amount_total: session.amount_total,
    },
    updatedAt: new Date(),
  };
  if (stripeEventId) paymentUpdate.stripeEventId = stripeEventId;

  await db.collection("payments").updateOne(
    { transactionId: session.id },
    { $setOnInsert: { createdAt: new Date() }, $set: paymentUpdate },
    { upsert: true }
  );

  // Mark listing sold atomically (approved -> sold). If it was already sold
  // by a racing purchase, flag for admin refund instead of claiming success twice.
  const sold = await db.collection("listings").updateOne(
    { _id: { $in: idVariants(order.listingId) }, status: "approved" },
    { $set: { status: "sold", updatedAt: new Date() } }
  );
  if (!sold.modifiedCount) {
    await db.collection("orders").updateOne({ _id: order._id }, { $set: { needsRefundReview: true, updatedAt: new Date() } });
    const adminIds = await reqAdminIds(db);
    if (adminIds[0]) await notify(db, adminIds[0], "payment_conflict", "Payment needs refund review", `Order ${String(order._id)} paid but its listing was already sold.`, { orderId: String(order._id) });
  }
  await notify(db, order.sellerId, "payment_success", "New paid order", `You received a paid order for "${md.productTitle || "an item"}".`, { orderId: String(order._id) });
  await notify(db, order.buyerId, "payment_success", "Payment successful", "Your payment was verified. The seller can now ship your order.", { orderId: String(order._id) });
  const fresh = await db.collection("orders").findOne({ _id: order._id });
  return { order: fresh, alreadyPaid: false, session };
}

async function verifySession({ stripe, sessionId, user }) {
  const db = getDb();
  const session = await stripe.checkout.sessions.retrieve(sessionId);
  const orderId = session.client_reference_id || session.metadata?.orderId;
  if (!orderId) { const e = new Error("Checkout session is not linked to an order."); e.status = 400; throw e; }
  const order = await db.collection("orders").findOne({ _id: { $in: idVariants(orderId) } });
  if (!order) { const e = new Error("Order not found for this session."); e.status = 404; throw e; }
  if (String(order.buyerId) !== user.userId) { const e = new Error("This payment session does not belong to you."); e.status = 403; throw e; }
  return applyPaidSession(db, session, order);
}

export async function stripeWebhookHandler(req, res) {
  const stripe = getStripe();
  const webhookSecret = process.env.STRIPE_WEBHOOK_SECRET;
  if (!stripe || !webhookSecret) {
    return res.status(503).json({ success: false, message: "Stripe webhook is not configured on the server." });
  }

  const signature = req.headers["stripe-signature"];
  if (!signature) {
    return res.status(400).json({ success: false, message: "Missing stripe-signature header." });
  }

  let event;
  try {
    event = stripe.webhooks.constructEvent(req.body, signature, webhookSecret);
  } catch (e) {
    console.error("Webhook signature verification failed:", e.message);
    return res.status(400).json({ success: false, message: "Invalid webhook signature." });
  }

  try {
    const db = getDb();
    const alreadyProcessed = await db.collection("payments").findOne({ stripeEventId: event.id });
    if (alreadyProcessed) {
      return res.json({ received: true, duplicate: true });
    }

    const session = event.data?.object;
    const orderId = session?.client_reference_id || session?.metadata?.orderId;

    if (event.type === "checkout.session.completed" || event.type === "checkout.session.async_payment_succeeded") {
      if (orderId) {
        const order = await db.collection("orders").findOne({ _id: { $in: idVariants(orderId) } });
        if (order) {
          await applyPaidSession(db, session, order, event.id);
        }
      }
    } else if (event.type === "checkout.session.async_payment_failed" || event.type === "checkout.session.expired") {
      if (orderId) {
        const order = await db.collection("orders").findOne({ _id: { $in: idVariants(orderId) } });
        if (order && order.paymentStatus !== "paid") {
          await db.collection("payments").updateOne(
            { orderId: String(order._id), status: "pending" },
            { $set: { status: "failed", stripeEventId: event.id, updatedAt: new Date() } }
          );
          if (event.type === "checkout.session.async_payment_failed") {
            await db.collection("orders").updateOne(
              { _id: order._id, paymentStatus: "unpaid" },
              { $set: { paymentStatus: "failed", updatedAt: new Date() } }
            );
          }
        }
      }
    }

    return res.json({ received: true });
  } catch (e) {
    console.error("Webhook processing error:", e.message);
    return res.status(500).json({ success: false, message: "Webhook processing failed." });
  }
}

async function reqAdminIds(db) {
  const admins = await db.collection("user").find({ role: "admin" }).limit(5).toArray();
  return admins.map((a) => String(a._id));
}

router.post("/payments/verify", verifyToken, async (req, res) => {
  const stripe = getStripe();
  if (!stripe) return res.status(503).json({ success: false, message: "Stripe is not configured on the server." });
  const sessionId = String(req.body?.sessionId || req.query.session_id || "");
  if (!sessionId) return res.status(400).json({ success: false, message: "sessionId is required." });
  try {
    const { order, alreadyPaid, unpaid } = await verifySession({ stripe, sessionId, user: req });
    if (unpaid) return res.status(402).json({ success: false, message: "Payment is not completed yet.", order: await shapeOrder(getDb(), order) });
    return res.json({ success: true, message: alreadyPaid ? "Payment already verified." : "Payment verified successfully.", order: await shapeOrder(getDb(), order) });
  } catch (e) {
    if (e.status) return res.status(e.status).json({ success: false, message: e.message });
    console.error("Verify error:", e.message);
    // Network/Stripe errors are NOT proof of failure
    return res.status(502).json({ success: false, message: "Could not verify payment right now. Please retry; your session is safe." });
  }
});

router.get("/payments/status/:orderId", verifyToken, async (req, res) => {
  const db = getDb();
  const order = await db.collection("orders").findOne({ _id: { $in: idVariants(req.params.orderId) } });
  if (!order) return res.status(404).json({ success: false, message: "Order not found." });
  if (String(order.buyerId) !== req.userId && req.user.role !== "admin") return res.status(403).json({ success: false, message: "Not your order." });
  if (order.paymentStatus === "paid") return res.json({ success: true, paymentStatus: "paid", order: await shapeOrder(db, order) });
  const stripe = getStripe();
  if (stripe && order.stripeSessionId) {
    try {
      const { alreadyPaid, unpaid } = await verifySession({ stripe, sessionId: order.stripeSessionId, user: req.user?.role === "admin" ? { userId: String(order.buyerId) } : req });
      if (!unpaid) return res.json({ success: true, paymentStatus: "paid", verified: !alreadyPaid, order: await shapeOrder(db, await db.collection("orders").findOne({ _id: order._id })) });
    } catch (e) {
      return res.status(502).json({ success: false, message: "Could not sync with Stripe right now. Please retry.", paymentStatus: order.paymentStatus });
    }
  }
  return res.json({ success: true, paymentStatus: order.paymentStatus, order: await shapeOrder(db, order) });
});

router.get("/payments", verifyToken, async (req, res) => {
  const db = getDb();
  let q = {};
  if (req.user.role === "admin") {
    // admin may filter below
  } else {
    const myOrders = await db.collection("orders").find({ $or: [{ buyerId: req.userId }, { sellerId: req.userId }] }).toArray();
    const ids = myOrders.map((o) => String(o._id));
    q = { orderId: { $in: ids } };
  }
  if (req.query.status) q.status = req.query.status;
  const rows = await db.collection("payments").find(q).sort({ createdAt: -1 }).limit(200).toArray();
  const out = [];
  for (const p of rows) {
    const order = p.orderId ? await db.collection("orders").findOne({ _id: { $in: idVariants(p.orderId) } }) : null;
    out.push({ ...p, _id: String(p._id), order: order ? await shapeOrder(db, order) : null, gatewayResponse: undefined });
  }
  return res.json({ success: true, payments: out });
});

router.get("/admin/transactions", verifyToken, requireAdmin, async (req, res) => {
  const db = getDb();
  const { page, limit, skip } = parsePagination(req.query);
  const q = {};
  if (req.query.status) q.status = req.query.status;
  if (req.query.search) {
    const search = String(req.query.search).trim();
    const rx = new RegExp(escapeRegex(search), "i");
    q.$or = [{ transactionId: rx }, { orderId: rx }];
  }
  const total = await db.collection("payments").countDocuments(q);
  const rows = await db.collection("payments").find(q).sort({ createdAt: -1 }).skip(skip).limit(limit).toArray();
  const out = [];
  for (const p of rows) {
    const order = p.orderId ? await db.collection("orders").findOne({ _id: { $in: idVariants(p.orderId) } }) : null;
    const { gatewayResponse, ...safe } = p;
    out.push({ ...safe, _id: String(p._id), order: order ? await shapeOrder(db, order) : null });
  }
  return res.json({ success: true, payments: out, pagination: { page, limit, totalResults: total, totalPages: Math.max(1, Math.ceil(total / limit)) } });
});

// Admin refund: only marks refunded after Stripe confirms the refund.
router.post("/admin/payments/:orderId/refund", verifyToken, requireAdmin, async (req, res) => {
  const stripe = getStripe();
  if (!stripe) return res.status(503).json({ success: false, message: "Stripe is not configured; refund cannot be processed." });
  const db = getDb();
  const order = await db.collection("orders").findOne({ _id: { $in: idVariants(req.params.orderId) } });
  if (!order || order.paymentStatus !== "paid") return res.status(400).json({ success: false, message: "Only a paid order can be refunded." });
  const payment = await db.collection("payments").findOne({ orderId: String(order._id), status: "paid" });
  if (!payment?.paymentIntentId) return res.status(400).json({ success: false, message: "No Stripe payment intent found for this order." });
  try {
    const refund = await stripe.refunds.create({ payment_intent: payment.paymentIntentId });
    if (refund.status !== "succeeded") return res.status(202).json({ success: false, message: `Refund is ${refund.status}; not marked refunded yet.` });
  } catch (e) {
    return res.status(502).json({ success: false, message: "Stripe refund failed. The order was not marked refunded." });
  }
  await db.collection("payments").updateOne({ _id: payment._id }, { $set: { status: "refunded", updatedAt: new Date() } });
  await db.collection("orders").updateOne({ _id: order._id }, { $set: { status: "refunded", paymentStatus: "refunded", updatedAt: new Date() } });
  await db.collection("listings").updateOne({ _id: { $in: idVariants(order.listingId) }, status: "sold" }, { $set: { status: "approved", updatedAt: new Date() } });
  await notify(db, order.buyerId, "refund", "Refund processed", "Your payment was refunded via Stripe.", { orderId: String(order._id) });
  return res.json({ success: true, message: "Refund confirmed by Stripe and recorded." });
});

export default router;
