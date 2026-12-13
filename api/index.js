import { createApp } from "../backend/server.js";
import { initDatabase } from "../backend/db/database.js";
import { cleanupStaleTempUploads } from "../backend/middleware/upload.js";

// Reuse the Express app and in-memory SQLite database while this function instance is warm.
const app = createApp();
let initialization;

export default async function handler(req, res) {
  try {
    if (!initialization) {
      initialization = (async () => {
        cleanupStaleTempUploads();
        await initDatabase();
      })();
    }
    await initialization;
    return app(req, res);
  } catch (error) {
    console.error("[Vercel Function Startup Error]", error?.message || error);
    if (!res.headersSent) {
      res.statusCode = 500;
      res.setHeader("Content-Type", "application/json; charset=utf-8");
      res.end(JSON.stringify({
        error: "Aadhya AI could not start. Check the Vercel environment variables and function logs.",
        code: "STARTUP_ERROR"
      }));
    }
  }
}
