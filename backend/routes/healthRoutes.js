import { Router } from "express";
import { config, isApiKeyConfigured } from "../config/env.js";

const router = Router();

router.get("/health", (_req, res) => {
  const apiKeyConfigured = isApiKeyConfigured();
  res.json({
    ok: true,
    status: apiKeyConfigured ? "online" : "degraded",
    apiKeyConfigured,
    model: config.geminiModel,
    maxFileSizeMb: config.maxFileSizeMb,
    supportedFileTypes: [
      "PDF",
      "JPG",
      "PNG",
      "WEBP",
      "TXT",
      "MD",
      "CSV",
      "JSON",
      "Code files"
    ],
    voiceStatus: "browser_native_turn_based"
  });
});

export default router;
