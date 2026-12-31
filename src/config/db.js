import { MongoClient } from "mongodb";

let client = null;
let db = null;
let connectPromise = null;

function getMongoUri() {
  const uri = (process.env.MONGODB_URI || "").trim();
  if (!uri) {
    throw new Error("MONGODB_URI environment variable is missing.");
  }
  if (!uri.startsWith("mongodb://") && !uri.startsWith("mongodb+srv://")) {
    throw new Error("MONGODB_URI must be a valid mongodb:// or mongodb+srv:// connection string.");
  }
  return uri;
}

export async function connectDB() {
  if (db) return db;
  if (!connectPromise) {
    const uri = getMongoUri();
    if (!client) {
      client = new MongoClient(uri, {
        maxPoolSize: 10,
        serverSelectionTimeoutMS: 5000,
        socketTimeoutMS: 45000,
      });
      client.on("close", () => {
        db = null;
        connectPromise = null;
      });
    }
    connectPromise = client.connect().then(() => {
      db = client.db(process.env.MONGODB_DB_NAME || "bechedaw");
      return db;
    });
  }
  try {
    return await connectPromise;
  } catch (e) {
    connectPromise = null;
    db = null;
    throw e;
  }
}

export function getDb() {
  if (!db) throw new Error("Database not connected yet");
  return db;
}

export async function closeDB() {
  if (client) {
    await client.close().catch(() => {});
  }
  client = null;
  db = null;
  connectPromise = null;
}

export async function ensureIndexes(database) {
  const d = database || getDb();
  const jobs = [
    ["categories", { name: 1 }, { unique: true }],
    ["listings", { status: 1, isFeatured: 1, createdAt: -1 }, {}],
    ["listings", { sellerId: 1, createdAt: -1 }, {}],
    ["listings", { categoryId: 1, status: 1 }, {}],
    ["listings", { title: "text", description: "text", location: 1 }, {}],
    ["orders", { buyerId: 1, createdAt: -1 }, {}],
    ["orders", { sellerId: 1, createdAt: -1 }, {}],
    ["orders", { listingId: 1, paymentStatus: 1 }, {}],
    ["orders", { stripeSessionId: 1 }, {}],
    ["payments", { transactionId: 1 }, { unique: true, sparse: true }],
    ["payments", { stripeEventId: 1 }, { unique: true, sparse: true }],
    ["payments", { orderId: 1 }, {}],
    ["reviews", { orderId: 1 }, { unique: true }],
    ["reviews", { sellerId: 1, createdAt: -1 }, {}],
    ["wishlist", { userId: 1, listingId: 1 }, { unique: true }],
    ["notifications", { userId: 1, isRead: 1, createdAt: -1 }, {}],
    ["sellerApplications", { userId: 1, status: 1 }, {}],
    ["sellerApplications", { status: 1, createdAt: -1 }, {}],
  ];
  for (const [coll, keys, opts] of jobs) {
    try {
      await d.collection(coll).createIndex(keys, opts);
    } catch (e) {
      console.error(`Index failed ${coll}:`, e.message);
    }
  }
}
