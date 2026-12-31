import crypto from "node:crypto";
import express from "express";
import cors from "cors";
import { connectDB, ensureIndexes } from "./config/db.js";
import { verifyToken, requireApprovedSeller } from "./middleware/auth.js";
import { upload, uploadToImgBB, errorHandler } from "./middleware/misc.js";
import usersRouter from "./modules/users/users.route.js";
import categoriesRouter from "./modules/categories/categories.route.js";
import listingsRouter from "./modules/listings/listings.route.js";
import sellerApplicationsRouter from "./modules/sellerApplications/sellerApplications.route.js";
import ordersRouter from "./modules/orders/orders.route.js";
import paymentsRouter, { stripeWebhookHandler } from "./modules/payments/payments.route.js";
import reviewsRouter from "./modules/reviews/reviews.route.js";
import wishlistRouter from "./modules/wishlist/wishlist.route.js";
import notificationsRouter from "./modules/notifications/notifications.route.js";
import dashboardRouter from "./modules/dashboard/dashboard.route.js";
import aiRouter from "./modules/aiAssistant/aiAssistant.route.js";

const app = express();
let indexesScheduled = false;

app.use((req, res, next) => {
  const reqId = req.headers["x-vercel-id"] || req.headers["x-request-id"] || crypto.randomUUID();
  req.requestId = String(reqId);
  res.setHeader("X-Request-Id", req.requestId);
  next();
});

const allowedOrigins = (process.env.CLIENT_URLS || process.env.FRONTEND_URL || process.env.CLIENT_URL || "http://localhost:3000")
  .split(",")
  .map((u) => u.trim().replace(/\/$/, ""))
  .filter(Boolean);

app.use(cors({
  origin: (origin, cb) => {
    if (!origin || allowedOrigins.includes(origin.replace(/\/$/, ""))) return cb(null, true);
    return cb(new Error("Not allowed by CORS"));
  },
  credentials: true,
  methods: ["GET", "POST", "PATCH", "DELETE", "OPTIONS"],
  allowedHeaders: ["Content-Type", "Authorization"],
}));
async function ensureDb(req, res, next) {
  try {
    const db = await connectDB();
    if (!indexesScheduled) {
      indexesScheduled = true;
      ensureIndexes(db).catch((e) => {
        indexesScheduled = false;
        console.error("Index initialization failed:", e?.message || e);
      });
    }
    return next();
  } catch (e) {
    console.error(`[${req.requestId || "-"}] Database connection failed:`, e?.message || e);
    return res.status(503).json({ success: false, message: "Database connection unavailable." });
  }
}

// Stripe webhook must receive the raw body for signature verification before express.json().
app.post("/api/payments/webhook", ensureDb, express.raw({ type: "application/json" }), stripeWebhookHandler);

app.use(express.json({ limit: "1mb" }));

app.get("/", (req, res) => res.json({ success: true, service: "Bechedaw.com API", status: "running" }));
app.get("/health", async (req, res) => {
  try {
    const db = await connectDB();
    await db.command({ ping: 1 });
    return res.json({ success: true, status: "ok", db: "connected", payments: process.env.STRIPE_SECRET_KEY ? "configured" : "not-configured", ai: process.env.GEMINI_API_KEY ? "configured" : "not-configured" });
  } catch {
    return res.status(503).json({ success: false, status: "db-unavailable" });
  }
});

app.use("/api", ensureDb);

// Image upload via ImgBB (authenticated). Profile: any signed-in user.
// Listing images: approved sellers only.
async function handleUpload(req, res, many) {
  try {
    const files = many ? req.files : (req.file ? [req.file] : []);
    if (!files || !files.length) return res.status(400).json({ success: false, message: "Please select an image." });
    const urls = [];
    for (const f of files) urls.push(await uploadToImgBB(f));
    return res.json({ success: true, imageUrl: urls[0], imageUrls: urls, urls });
  } catch (e) {
    return res.status(e.status || 500).json({ success: false, message: e.message || "Unable to upload image." });
  }
}

app.post("/api/upload/profile-image", verifyToken, upload.single("image"), (req, res) => handleUpload(req, res, false));
app.post("/api/upload/image", verifyToken, upload.single("image"), (req, res) => handleUpload(req, res, false));
app.post("/api/upload/images", verifyToken, requireApprovedSeller, upload.array("images", 8), (req, res) => handleUpload(req, res, true));
app.post("/api/upload/listing-images", verifyToken, requireApprovedSeller, upload.array("images", 8), (req, res) => handleUpload(req, res, true));

app.use("/api", usersRouter);
app.use("/api", categoriesRouter);
app.use("/api", listingsRouter);
app.use("/api", sellerApplicationsRouter);
app.use("/api", ordersRouter);
app.use("/api", paymentsRouter);
app.use("/api", reviewsRouter);
app.use("/api", wishlistRouter);
app.use("/api", notificationsRouter);
app.use("/api", dashboardRouter);
app.use("/api", aiRouter);

app.use((req, res) => res.status(404).json({ success: false, message: "API route not found." }));
app.use(errorHandler);

export default app;
