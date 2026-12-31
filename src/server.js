import "dotenv/config";
import app from "./app.js";
import { connectDB, ensureIndexes, closeDB } from "./config/db.js";

const PORT = process.env.PORT || 8000;

async function start() {
  try {
    const db = await connectDB();
    await ensureIndexes(db);
    const server = app.listen(PORT, () => console.log(`Bechedaw API running on port ${PORT}`));
    const shutdown = async (signal) => {
      console.log(`\n${signal} received, shutting down...`);
      server.close(async () => {
        await closeDB();
        process.exit(0);
      });
      setTimeout(() => process.exit(1), 10000).unref();
    };
    process.on("SIGINT", () => shutdown("SIGINT"));
    process.on("SIGTERM", () => shutdown("SIGTERM"));
  } catch (e) {
    console.error("Server startup failed:", e.message);
    process.exit(1);
  }
}

start();
