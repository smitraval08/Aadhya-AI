import dotenv from "dotenv";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, "../..");

dotenv.config({ path: path.join(ROOT_DIR, ".env") });

function parsePositiveInt(value, fallback, min = 1, max = 65535) {
  const parsed = Number.parseInt(String(value ?? ""), 10);
  if (Number.isNaN(parsed) || parsed < min || parsed > max) {
    return fallback;
  }
  return parsed;
}

const requestedMaxFileSizeMb = parsePositiveInt(
  process.env.MAX_FILE_SIZE_MB,
  process.env.VERCEL ? 4 : 20,
  1,
  50
);
// Vercel Functions have a small request-body limit. Keep uploads below it.
const maxFileSizeMb = process.env.VERCEL
  ? Math.min(requestedMaxFileSizeMb, 4)
  : requestedMaxFileSizeMb;
// Vercel's writable filesystem is temporary. Use /tmp unless a path is explicitly set.
const rawDbPath =
  process.env.DB_PATH?.trim() ||
  (process.env.VERCEL ? "/tmp/aadhya.sqlite" : "./data/aadhya.sqlite");

export const config = {
  rootDir: ROOT_DIR,
  frontendDir: path.join(ROOT_DIR, "frontend"),
  port: parsePositiveInt(process.env.PORT, 3000, 1, 65535),
  geminiApiKey: process.env.GEMINI_API_KEY?.trim() || "",
  geminiModel: process.env.GEMINI_MODEL?.trim() || "gemini-3.5-flash-lite",
  geminiFallbackModel: process.env.GEMINI_FALLBACK_MODEL?.trim() || "gemini-3.5-flash",
  maxFileSizeMb,
  maxFileSizeBytes: maxFileSizeMb * 1024 * 1024,
  dbPath: path.isAbsolute(rawDbPath) ? rawDbPath : path.join(ROOT_DIR, rawDbPath),
  tempUploadDir: path.join(os.tmpdir(), "aadhya-ai-uploads"),
  maxMessageLength: 16000,
  dailyTokenLimit: parsePositiveInt(process.env.DAILY_TOKEN_LIMIT, 20000, 1000, 1000000),
  maxOutputTokens: parsePositiveInt(process.env.MAX_OUTPUT_TOKENS, 2048, 256, 8192),
  recentMessageWindow: 16,
  summarizeThreshold: 22
};

export function isApiKeyConfigured() {
  return (
    Boolean(config.geminiApiKey) &&
    config.geminiApiKey !== "your_gemini_api_key_here"
  );
}
