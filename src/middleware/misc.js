import multer from "multer";

// Simple in-memory rate limiter (per IP). Good enough for this scale;
// swap for a Redis limiter if deployed horizontally.
export function rateLimit({ windowMs = 60000, max = 60, message = "Too many requests. Please try again shortly." } = {}) {
  const hits = new Map();
  return (req, res, next) => {
    const key = req.ip || req.socket?.remoteAddress || "unknown";
    const now = Date.now();
    const rec = hits.get(key);
    if (!rec || now - rec.start > windowMs) {
      hits.set(key, { start: now, count: 1 });
      return next();
    }
    rec.count++;
    if (rec.count > max) return res.status(429).json({ success: false, message });
    next();
  };
}

export function errorHandler(err, req, res, next) {
  if (err instanceof multer.MulterError) {
    if (err.code === "LIMIT_FILE_SIZE") return res.status(400).json({ success: false, message: "Image must be smaller than 5 MB." });
    return res.status(400).json({ success: false, message: err.message });
  }
  if (err?.type === "entity.parse.failed") {
    return res.status(400).json({ success: false, message: "Invalid JSON request body." });
  }
  if (err?.status === 400) return res.status(400).json({ success: false, message: err.message });
  if (err?.message === "Not allowed by CORS") return res.status(403).json({ success: false, message: "Origin not allowed." });
  console.error(`[${req.requestId || "-"}] ${req.method} ${req.originalUrl} ->`, err?.message || err);
  return res.status(err?.status || 500).json({ success: false, message: err?.status ? err.message : "Internal server error." });
}

export const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    const allowed = ["image/jpeg", "image/png", "image/webp"];
    if (!allowed.includes(file.mimetype)) {
      const e = new Error("Only JPG, PNG and WEBP images are allowed.");
      e.status = 400;
      return cb(e);
    }
    cb(null, true);
  },
});

export async function uploadToImgBB(file) {
  const key = process.env.IMGBB_API_KEY;
  if (!key) { const e = new Error("Image hosting is not configured (IMGBB_API_KEY missing)."); e.status = 503; throw e; }
  const form = new FormData();
  form.append("image", file.buffer.toString("base64"));
  const name = (file.originalname || "image").replace(/\.[^/.]+$/, "").replace(/[^a-zA-Z0-9_-]/g, "-").slice(0, 100);
  form.append("name", name);
  const resp = await fetch(`https://api.imgbb.com/1/upload?key=${encodeURIComponent(key)}`, { method: "POST", body: form });
  const result = await resp.json().catch(() => ({}));
  if (!resp.ok || !result.success || !result.data?.url) {
    const e = new Error("Image upload failed. Please try again.");
    e.status = 502;
    throw e;
  }
  return result.data.url;
}
