// Database is connected once at startup (see config/db.js) and shared
// via getDb(). This legacy module is kept as a no-op for compatibility.
export function databaseMiddleware(req, res, next) {
  next();
}
