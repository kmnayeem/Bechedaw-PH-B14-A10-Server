import { Router } from "express";
import { getDb } from "../../config/db.js";
import { verifyToken } from "../../middleware/auth.js";
import { rateLimit } from "../../middleware/misc.js";
import { escapeRegex } from "../../utils/helpers.js";
import { WEBSITE_CONTEXT } from "./website-context.js";

const router = Router();
const CONDITIONS = ["like-new", "used", "refurbished", "new"];
const STOP = new Set("i me my a an the please find show want need looking for under below within in at of to and or is are this that some any good cheap best buy sell product products item items thing things koto dam ache lagbe chaiteche ekta chai".split(" "));
const CITIES = ["dhaka", "chattogram", "chittagong", "sylhet", "khulna", "rajshahi", "barishal", "mymensingh", "rangpur", "cumilla", "narayanganj", "gazipur"];

function parseIntent(message) {
  const text = String(message || "").toLowerCase();
  let maxPrice = null;
  const m = text.match(/(?:under|below|within|budget|max|under\s*tk|tk\.?|bdt|৳)\s*([\d,]{3,})/) || text.match(/([\d,]{3,})\s*(?:tk|bdt|taka|৳)/);
  if (m) maxPrice = Number(m[1].replace(/,/g, ""));
  let condition = null;
  for (const c of CONDITIONS) if (text.includes(c) || text.includes(c.replace("-", " "))) { condition = c; break; }
  if (!condition && /\bused\b|পুরনো|ব্যবহৃত/.test(text)) condition = "used";
  let location = null;
  for (const city of CITIES) if (text.includes(city)) { location = city; break; }
  if (/\bঢাকা\b/.test(text)) location = "dhaka";
  const keywords = text
    .replace(/[^\p{L}\p{N}\s-]/gu, " ")
    .split(/\s+/)
    .filter((w) => w.length > 2 && !STOP.has(w) && !CONDITIONS.includes(w) && !CITIES.includes(w) && !/^\d+$/.test(w))
    .slice(0, 6);
  return { maxPrice, condition, location, keywords };
}

async function searchListings(db, intent) {
  const q = { status: "approved" };
  const or = [];
  for (const kw of intent.keywords) {
    const rx = new RegExp(escapeRegex(kw), "i");
    or.push({ title: rx }, { description: rx }, { location: rx });
  }
  if (intent.location) or.push({ location: new RegExp(escapeRegex(intent.location), "i") });
  if (or.length) q.$or = or;
  if (intent.condition) q.condition = intent.condition;
  if (intent.maxPrice) q.price = { $lte: intent.maxPrice };
  let rows = await db.collection("listings").find(q).sort({ views: -1 }).limit(6).toArray();
  // Relax keyword requirement if nothing matched, keeping hard filters
  if (!rows.length && (intent.maxPrice || intent.condition)) {
    const q2 = { status: "approved" };
    if (intent.condition) q2.condition = intent.condition;
    if (intent.maxPrice) q2.price = { $lte: intent.maxPrice };
    rows = await db.collection("listings").find(q2).sort({ views: -1 }).limit(6).toArray();
  }
  return rows.map((r) => ({
    _id: String(r._id), title: r.title, price: r.price, condition: r.condition,
    location: r.location, categoryId: String(r.categoryId || ""), images: (r.images || []).slice(0, 2),
    href: `/listings/${r._id}`,
  }));
}

router.post("/ai/chat", rateLimit({ windowMs: 60000, max: 20, message: "The assistant is receiving too many messages. Please wait a moment." }), async (req, res) => {
  const message = String(req.body?.message || "").trim().slice(0, 1000);
  if (!message) return res.status(400).json({ success: false, message: "message is required." });
  const db = getDb();
  const intent = parseIntent(message);
  const listings = await searchListings(db, intent).catch(() => []);

  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    const reply = listings.length
      ? `I found ${listings.length} matching listing(s) below. I can show real results, but the AI answer service is not configured on the server right now.`
      : "I could not find matching approved listings for that request. Try different keywords, a wider budget, or browse all listings. (AI service is not configured on the server right now.)";
    return res.json({ success: true, reply, listings });
  }
  try {
    const { GoogleGenAI } = await import("@google/genai");
    const ai = new GoogleGenAI({ apiKey });
    const result = await ai.models.generateContent({
      model: process.env.GEMINI_MODEL || "gemini-3.8-flash",
      contents: `User: ${message}\n\nReal matching listings from the database (JSON):\n${JSON.stringify(listings)}`,
      config: {
        systemInstruction: `You are Bechedaw Assistant for Bechedaw.com.\n${WEBSITE_CONTEXT}\nUse ONLY the listings JSON provided for product recommendations. If it is empty, clearly say no matching listings were found and suggest browsing/searching. Never invent products, prices, sellers, or availability.`,
        maxOutputTokens: 700,
      },
    });
    const reply = result?.text || "Sorry, I could not generate an answer right now.";
    return res.json({ success: true, reply, listings });
  } catch (e) {
    console.error("Gemini error:", e.message);
    const reply = listings.length
      ? `The AI service is temporarily unavailable, but here are the real matching listings from the marketplace below.`
      : "The AI assistant is temporarily unavailable. Please try the Browse Listings page to search manually.";
    return res.json({ success: true, reply, listings, aiUnavailable: true });
  }
});

// Authenticated chat variant kept for deployments that require login (CHATBOT_REQUIRE_AUTH=true on the frontend).
router.post("/ai/chat/auth", verifyToken, rateLimit({ windowMs: 60000, max: 20 }), async (req, res) => {
  req.url = "/ai/chat";
  // delegate by re-running the handler logic through internal redirect is complex; simplest: call same code path
  const message = String(req.body?.message || "").trim().slice(0, 1000);
  if (!message) return res.status(400).json({ success: false, message: "message is required." });
  const db = getDb();
  const listings = await searchListings(db, parseIntent(message)).catch(() => []);
  return res.json({ success: true, reply: listings.length ? `Here are matching listings I found for you.` : "No matching approved listings found.", listings });
});

export default router;
