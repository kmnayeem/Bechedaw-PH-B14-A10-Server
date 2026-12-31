import { Router } from "express";
import { getDb } from "../../config/db.js";
import { verifyToken, requireAdmin } from "../../middleware/auth.js";
import { idVariants, lastMonths, monthKey } from "../../utils/helpers.js";
import { shapeOrder } from "../orders/orders.route.js";

const router = Router();

function monthly(rows, months, dateField = "createdAt", valueField = null, amountField = "amount") {
  const map = Object.fromEntries(months.map((m) => [m, 0]));
  for (const r of rows) {
    const k = monthKey(r[dateField] || r.createdAt);
    if (k in map) map[k] += valueField ? r[valueField] || 0 : amountField ? Number(r[amountField]) || 0 : 1;
  }
  return months.map((m) => ({ month: m, value: Math.round(map[m] * 100) / 100 }));
}

// Revenue definition: sum of orders.amount where paymentStatus === "paid"
// (verified payments only). Pending/failed/refunded payments never count.
router.get("/dashboard/user", verifyToken, async (req, res) => {
  const db = getDb();
  const orders = await db.collection("orders").find({ buyerId: req.userId }).toArray();
  const paid = orders.filter((o) => o.paymentStatus === "paid");
  const wishlistCount = await db.collection("wishlist").countDocuments({ userId: req.userId });
  const recentOrders = await Promise.all(
    [...orders].sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt)).slice(0, 5).map((o) => shapeOrder(db, o))
  );
  const reviews = await db.collection("reviews").find({ reviewerId: req.userId }).sort({ createdAt: -1 }).limit(5).toArray();
  return res.json({
    success: true,
    stats: {
      totalOrders: orders.length,
      totalSpent: paid.reduce((s, o) => s + Number(o.amount || 0), 0),
      wishlistCount,
      deliveredOrders: orders.filter((o) => o.status === "delivered").length,
    },
    recentOrders,
    recentReviews: reviews.map((r) => ({ ...r, _id: String(r._id) })),
  });
});

router.get("/dashboard/seller", verifyToken, async (req, res) => {
  const db = getDb();
  const listings = await db.collection("listings").find({ sellerId: req.userId }).toArray();
  const orders = await db.collection("orders").find({ sellerId: req.userId }).toArray();
  const paid = orders.filter((o) => o.paymentStatus === "paid");
  const months = lastMonths(6);
  const recentOrders = await Promise.all(
    [...orders].sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt)).slice(0, 5).map((o) => shapeOrder(db, o))
  );
  return res.json({
    success: true,
    stats: {
      totalListings: listings.length,
      activeListings: listings.filter((l) => l.status === "approved").length,
      pendingListings: listings.filter((l) => l.status === "pending").length,
      soldListings: listings.filter((l) => l.status === "sold").length,
      totalOrdersReceived: orders.length,
      totalSalesRevenue: paid.reduce((s, o) => s + Number(o.amount || 0), 0),
      pendingShipments: orders.filter((o) => o.status === "confirmed").length,
      totalViews: listings.reduce((s, l) => s + (l.views || 0), 0),
    },
    monthlySales: monthly(paid, months),
    recentOrders,
  });
});

router.get("/dashboard/admin", verifyToken, requireAdmin, async (req, res) => {
  const db = getDb();
  const [totalUsers, totalSellers, pendingSellers, approvedSellers, totalListings, totalOrders] = await Promise.all([
    db.collection("user").countDocuments({}),
    db.collection("user").countDocuments({ role: "seller" }),
    db.collection("sellerApplications").countDocuments({ status: "pending" }),
    db.collection("user").countDocuments({ role: "seller", sellerStatus: "approved" }),
    db.collection("listings").countDocuments({}),
    db.collection("orders").countDocuments({}),
  ]);
  const statusDist = await db.collection("listings").aggregate([{ $group: { _id: "$status", count: { $sum: 1 } } }]).toArray();
  const paymentStatusDist = await db.collection("payments").aggregate([{ $group: { _id: "$status", count: { $sum: 1 }, amount: { $sum: "$amount" } } }]).toArray();
  const sellerAppDist = await db.collection("sellerApplications").aggregate([{ $group: { _id: "$status", count: { $sum: 1 } } }]).toArray();
  const paidOrders = await db.collection("orders").find({ paymentStatus: "paid" }).toArray();
  const allOrders = await db.collection("orders").find({}).toArray();
  const allListings = await db.collection("listings").find({}).toArray();
  const months = lastMonths(6);
  const popularCategoriesRaw = await db.collection("listings").aggregate([
    { $group: { _id: "$categoryId", count: { $sum: 1 } } },
    { $sort: { count: -1 } }, { $limit: 6 },
  ]).toArray();
  const popularCategories = [];
  for (const c of popularCategoriesRaw) {
    const cat = await db.collection("categories").findOne({ _id: { $in: idVariants(c._id) } }).catch(() => null);
    popularCategories.push({ categoryId: String(c._id), name: cat?.name || "Uncategorized", listingCount: c.count });
  }
  const approvedApps = await db.collection("sellerApplications").find({ status: "approved", reviewedAt: { $exists: true, $ne: null } }).toArray();
  const listingStatusDistribution = Object.fromEntries(statusDist.map((s) => [s._id || "unknown", s.count]));
  const paymentStatusDistribution = Object.fromEntries(paymentStatusDist.map((s) => [s._id || "unknown", s.count]));
  const sellerApplicationStatusDistribution = Object.fromEntries(sellerAppDist.map((s) => [s._id || "unknown", s.count]));
  const paidRow = paymentStatusDist.find((s) => s._id === "paid");
  const refundedRow = paymentStatusDist.find((s) => s._id === "refunded");
  const successfulPayments = paidRow?.count || 0;
  const grossPaymentVolume = paidRow?.amount || 0;
  const totalRefunds = refundedRow?.amount || 0;
  const netPaymentRevenue = Math.max(0, grossPaymentVolume - totalRefunds);
  return res.json({
    success: true,
    stats: {
      totalUsers,
      totalSellers,
      pendingSellers,
      approvedSellers,
      totalListings,
      pendingListings: listingStatusDistribution.pending || 0,
      approvedListings: listingStatusDistribution.approved || 0,
      soldListings: listingStatusDistribution.sold || 0,
      totalOrders,
      totalRevenue: paidOrders.reduce((s, o) => s + Number(o.amount || 0), 0),
      successfulPayments,
      grossPaymentVolume,
      totalRefunds,
      netPaymentRevenue,
    },
    listingStatusDistribution,
    paymentStatusDistribution,
    sellerApplicationStatusDistribution,
    monthlyRevenue: monthly(paidOrders, months),
    monthlyOrders: monthly(allOrders, months, "createdAt", null, null),
    monthlyListings: monthly(allListings, months, "createdAt", null, null),
    popularCategories,
    sellerApprovalTrends: monthly(approvedApps, months, "reviewedAt", null, null),
  });
});

export default router;
