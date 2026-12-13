import { config } from "../config/env.js";

// Best-effort per-IP daily quota. Serverless instances may not share memory;
// use a persistent shared store + authenticated accounts for strict enforcement.
const usageByClient = new Map();
const DAY_MS = 24 * 60 * 60 * 1000;
const estimateTokens = (value = "") => Math.ceil(String(value).length / 4);

function clientKey(req) {
  return String(req.ip || req.socket?.remoteAddress || "unknown").slice(0, 100);
}

function getUsage(key) {
  const now = Date.now();
  let entry = usageByClient.get(key);
  if (!entry || now - entry.startedAt >= DAY_MS) {
    entry = { startedAt: now, tokens: 0 };
    usageByClient.set(key, entry);
  }
  return entry;
}

export function reserveDailyTokenBudget(req, res, inputText) {
  const key = clientKey(req);
  const entry = getUsage(key);
  const inputEstimate = estimateTokens(inputText);
  const outputReserve = config.maxOutputTokens;
  if (entry.tokens + inputEstimate + outputReserve > config.dailyTokenLimit) {
    res.status(429).json({
      error: `Daily token limit reached. This network has used about ${entry.tokens.toLocaleString()} of ${config.dailyTokenLimit.toLocaleString()} estimated tokens. Try again after the daily reset.`,
      code: "DAILY_TOKEN_LIMIT",
      dailyTokenLimit: config.dailyTokenLimit,
      estimatedTokensUsed: entry.tokens
    });
    return null;
  }
  entry.tokens += inputEstimate + outputReserve;
  return { key, reserved: inputEstimate + outputReserve, inputEstimate };
}

export function settleDailyTokenBudget(reservation, inputText, outputText) {
  if (!reservation) return;
  const entry = getUsage(reservation.key);
  const actualEstimate = estimateTokens(inputText) + estimateTokens(outputText);
  entry.tokens = Math.max(0, entry.tokens - reservation.reserved) + actualEstimate;
}
