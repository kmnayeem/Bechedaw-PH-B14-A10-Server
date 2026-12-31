import { ObjectId } from "mongodb";

export const isValidId = (id) => typeof id === "string" && /^[a-fA-F0-9]{24}$/.test(id) || ObjectId.isValid(id || "");

export function idVariants(id) {
  if (!id) return [];
  const out = [String(id)];
  if (ObjectId.isValid(String(id))) out.push(new ObjectId(String(id)));
  return out;
}

export function idEquals(a, b) {
  return String(a || "") === String(b || "");
}

export function escapeRegex(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function parsePagination(query, maxLimit = 50) {
  let page = parseInt(query.page, 10) || 1;
  let limit = parseInt(query.limit, 10) || 12;
  if (page < 1) page = 1;
  if (limit < 1) limit = 12;
  if (limit > maxLimit) limit = maxLimit;
  return { page, limit, skip: (page - 1) * limit };
}

export function paginated(items, total, page, limit) {
  return {
    items,
    pagination: { page, limit, totalResults: total, totalPages: Math.max(1, Math.ceil(total / limit)) },
  };
}

export function now() {
  return new Date();
}

export function sanitizeUser(u) {
  if (!u) return null;
  const {
    _id, password, passwordHash, ...rest
  } = u;
  return {
    _id: String(_id),
    id: String(_id),
    name: rest.name || "",
    email: rest.email || "",
    image: rest.image || "",
    profileImage: rest.profileImage || rest.image || "",
    phone: rest.phone || "",
    address: rest.address || "",
    role: rest.role || "user",
    sellerStatus: rest.sellerStatus || null,
    businessName: rest.businessName || "",
    businessDescription: rest.businessDescription || "",
    isBanned: !!rest.isBanned,
    banReason: rest.banReason || "",
    emailVerified: !!rest.emailVerified,
    createdAt: rest.createdAt || null,
    updatedAt: rest.updatedAt || null,
  };
}

export function publicSeller(u) {
  if (!u) return null;
  return {
    _id: String(u._id),
    name: u.name || "",
    profileImage: u.profileImage || u.image || "",
    businessName: u.businessName || "",
    role: u.role || "user",
    sellerStatus: u.sellerStatus || null,
  };
}

export async function notify(db, userId, type, title, message, meta = {}) {
  if (!userId) return;
  await db.collection("notifications").insertOne({
    userId: String(userId), type, title, message, meta, isRead: false, createdAt: now(),
  }).catch((e) => console.error("notify failed:", e.message));
}

export async function getUserById(db, id) {
  if (!id) return null;
  return db.collection("user").findOne({ _id: { $in: idVariants(id) } });
}

export function priceToMinor(amount) {
  return Math.round(Number(amount) * 100);
}

export function monthKey(d) {
  const date = d instanceof Date ? d : new Date(d);
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, "0")}`;
}

export function lastMonths(n = 6) {
  const out = [];
  const d = new Date();
  d.setUTCDate(1);
  for (let i = n - 1; i >= 0; i--) {
    const x = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - i, 1));
    out.push(monthKey(x));
  }
  return out;
}
