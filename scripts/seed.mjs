// Development-only seed script.
// Creates real, loginable accounts through BetterAuth (POST /api/auth/sign-up/email
// on the web app), then sets roles directly in MongoDB, adds starter categories,
// and one approved sample listing. Requires the web app to be running.
//
// Usage (from app/):
//   SEED_ADMIN_EMAIL=admin@bechedaw.local SEED_ADMIN_PASSWORD=Admin123 \
//   SEED_BUYER_EMAIL=buyer@bechedaw.local SEED_BUYER_PASSWORD=Buyer123 \
//   SEED_SELLER_EMAIL=seller@bechedaw.local SEED_SELLER_PASSWORD=Seller123 \
//   npm run seed
// On Windows PowerShell, set the variables with $env:NAME="..." first.
import "dotenv/config";
import { MongoClient, ObjectId } from "mongodb";

const AUTH_URL = (process.env.BETTER_AUTH_URL || process.env.CLIENT_URL || "http://localhost:3000").replace(/\/$/, "");
const DB_NAME = process.env.MONGODB_DB_NAME || "bechedaw";

function required(name) {
  const v = process.env[name];
  if (!v) throw new Error(`${name} is required for seeding (dev only). See README.`);
  return v;
}

async function signUp({ name, email, password, role }) {
  const res = await fetch(`${AUTH_URL}/api/auth/sign-up/email`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: AUTH_URL },
    body: JSON.stringify({ name, email, password, role }),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    const msg = body?.message || res.statusText;
    if (/already|exists|registered/i.test(msg)) return { existed: true };
    throw new Error(`Sign-up failed for ${email}: ${msg}`);
  }
  return { user: body.user || body };
}

async function main() {
  if (process.env.NODE_ENV === "production") throw new Error("Refusing to seed in production.");
  const accounts = [
    { key: "ADMIN", name: process.env.SEED_ADMIN_NAME || "Bechedaw Admin", role: "admin" },
    { key: "BUYER", name: process.env.SEED_BUYER_NAME || "Seed Buyer", role: "user" },
    { key: "SELLER", name: process.env.SEED_SELLER_NAME || "Seed Seller", role: "seller" },
  ].map((a) => ({ ...a, email: required(`SEED_${a.key}_EMAIL`), password: required(`SEED_${a.key}_PASSWORD`) }));

  const client = new MongoClient(process.env.MONGODB_URI);
  await client.connect();
  const db = client.db(DB_NAME);

  let sellerUser = null;
  for (const acc of accounts) {
    const r = await signUp(acc);
    const existing = await db.collection("user").findOne({ email: acc.email });
    if (!existing) throw new Error(`Account ${acc.email} was not created and is not in the database. Is the web app running at ${AUTH_URL}?`);
    const set = { updatedAt: new Date() };
    if (acc.role === "admin") { set.role = "admin"; set.sellerStatus = null; }
    if (acc.role === "user") { set.role = "user"; set.sellerStatus = null; }
    if (acc.role === "seller") { set.role = "seller"; set.sellerStatus = "approved"; set.businessName = "Seed Seller Shop"; set.businessDescription = "Development seed seller for Bechedaw.com."; sellerUser = existing; }
    await db.collection("user").updateOne({ _id: existing._id }, { $set: set });
    console.log(`${acc.role} ready: ${acc.email}${r.existed ? " (already existed)" : ""}`);
  }

  const categoryNames = ["Electronics", "Furniture", "Vehicles", "Books", "Fashion", "Home Appliances"];
  const catIds = {};
  for (const name of categoryNames) {
    const doc = { name, description: "", image: "", isActive: true, updatedAt: new Date() };
    const r = await db.collection("categories").updateOne(
      { name: new RegExp(`^${name}$`, "i") },
      { $setOnInsert: { ...doc, createdAt: new Date() } },
      { upsert: true }
    );
    const found = await db.collection("categories").findOne({ name: new RegExp(`^${name}$`, "i") });
    catIds[name] = String(found._id);
    void r;
  }
  console.log(`Categories ready: ${categoryNames.join(", ")}`);

  if (sellerUser) {
    const title = "Seed sample: used smartphone (development only)";
    const exists = await db.collection("listings").findOne({ title });
    if (!exists) {
      await db.collection("listings").insertOne({
        title, description: "Development seed listing created by app/scripts/seed.mjs. Safe to delete from the admin dashboard.",
        images: [], price: 15000, categoryId: catIds.Electronics, condition: "used", location: "Dhaka",
        sellerId: String(sellerUser._id), status: "approved", isFeatured: true, views: 0,
        createdAt: new Date(), updatedAt: new Date(),
      });
      console.log("Sample approved listing created.");
    } else console.log("Sample listing already exists.");
  }
  void ObjectId;
  await client.close();
  console.log("Seed complete. Sign in with the SEED_* credentials you provided.");
}

main().catch((e) => { console.error("Seed failed:", e.message); process.exit(1); });
