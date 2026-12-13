import { startServer } from "./backend/server.js";

startServer().catch((err) => {
  console.error("[Fatal Startup Error]", err.message);
  process.exit(1);
});
