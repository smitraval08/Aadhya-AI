import express from "express";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { config, isApiKeyConfigured } from "./config/env.js";
import { closeDatabase, initDatabase } from "./db/database.js";
import { cleanupStaleTempUploads } from "./middleware/upload.js";
import chatRoutes from "./routes/chatRoutes.js";
import healthRoutes from "./routes/healthRoutes.js";

export function createApp() {
  const app = express();

  app.disable("x-powered-by");

  app.use((_req, res, next) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("X-Frame-Options", "SAMEORIGIN");
    res.setHeader("Referrer-Policy", "no-referrer");
    next();
  });

  app.use(express.json({ limit: "256kb" }));

  // API routes
  app.use("/api", healthRoutes);
  app.use("/api", chatRoutes);

  // Clean JSON 404 for unknown API endpoints
  app.use("/api", (_req, res) => {
    res.status(404).json({
      error: "API endpoint not found.",
      code: "NOT_FOUND"
    });
  });

  // Serve ONLY the frontend directory — never expose project root, .env, or backend files
  app.use(express.static(config.frontendDir));

  // SPA fallback for non-API GET routes
  app.use((req, res, next) => {
    if (req.method !== "GET") return next();
    res.sendFile(path.join(config.frontendDir, "index.html"));
  });

  // Global error handler (must never leak secrets or raw stack traces to clients)
  app.use((err, req, res, _next) => {
    console.error(`[Server Error] ${req.method} ${req.path}:`, err.message);
    if (res.headersSent) return;

    if (err.type === "entity.parse.failed") {
      return res.status(400).json({
        error: "Invalid JSON request payload.",
        code: "INVALID_JSON"
      });
    }

    res.status(err.status || 500).json({
      error: "An unexpected server error occurred.",
      code: "INTERNAL_ERROR"
    });
  });

  return app;
}

export async function startServer() {
  cleanupStaleTempUploads();
  await initDatabase();

  if (!isApiKeyConfigured()) {
    console.warn(
      "[CONFIG WARNING] GEMINI_API_KEY is missing or set to the placeholder value in .env. AI responses will return a configuration error until a valid key is added."
    );
  }

  const app = createApp();
  const server = app.listen(config.port, () => {
    console.log(`Aadhya AI running at http://localhost:${config.port}`);
    console.log(`Model: ${config.geminiModel} (fallback: ${config.geminiFallbackModel})`);
  });

  server.on("error", (err) => {
    if (err.code === "EADDRINUSE") {
      console.error(
        `[Startup Error] Port ${config.port} is already in use. Change PORT in .env or stop the other process.`
      );
    } else {
      console.error("[Startup Error]", err.message);
    }
    closeDatabase();
    process.exit(1);
  });

  const shutdown = (signal) => {
    console.log(`\nReceived ${signal}. Shutting down Aadhya AI gracefully...`);
    server.close(() => {
      closeDatabase();
      process.exit(0);
    });
  };

  process.on("SIGINT", () => shutdown("SIGINT"));
  process.on("SIGTERM", () => shutdown("SIGTERM"));

  return { app, server };
}

const isMainModule =
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMainModule) {
  startServer().catch((err) => {
    console.error("[Fatal Startup Error]", err.message);
    process.exit(1);
  });
}
