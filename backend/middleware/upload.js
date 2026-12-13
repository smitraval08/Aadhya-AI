import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import multer from "multer";
import { config } from "../config/env.js";

const IMAGE_MIME_TYPES = new Set([
  "image/jpeg",
  "image/jpg",
  "image/png",
  "image/webp"
]);

const PDF_MIME_TYPES = new Set(["application/pdf"]);

const TEXT_EXTENSIONS = new Set([
  ".txt",
  ".md",
  ".markdown",
  ".csv",
  ".json",
  ".js",
  ".mjs",
  ".cjs",
  ".ts",
  ".tsx",
  ".jsx",
  ".py",
  ".java",
  ".c",
  ".cpp",
  ".h",
  ".hpp",
  ".html",
  ".htm",
  ".css",
  ".scss",
  ".xml",
  ".yaml",
  ".yml",
  ".sql",
  ".sh",
  ".log",
  ".env.example"
]);

const TEXT_MIME_TYPES = new Set([
  "text/plain",
  "text/markdown",
  "text/csv",
  "text/html",
  "text/css",
  "text/javascript",
  "application/javascript",
  "application/json",
  "application/xml",
  "text/xml",
  "text/x-python",
  "application/x-python-code",
  "text/x-c",
  "text/x-c++",
  "text/x-java-source"
]);

const IMAGE_EXTENSIONS = new Set([".jpg", ".jpeg", ".png", ".webp"]);
const PDF_EXTENSIONS = new Set([".pdf"]);

export function ensureTempUploadDir() {
  if (!fs.existsSync(config.tempUploadDir)) {
    fs.mkdirSync(config.tempUploadDir, { recursive: true });
  }
}

export function cleanupStaleTempUploads() {
  try {
    ensureTempUploadDir();
    const entries = fs.readdirSync(config.tempUploadDir);
    for (const entry of entries) {
      const fullPath = path.join(config.tempUploadDir, entry);
      try {
        fs.unlinkSync(fullPath);
      } catch {
        // Ignore individual cleanup failures during startup sweep.
      }
    }
  } catch {
    // Ignore if temp dir cannot be read.
  }
}

export function classifyUploadedFile(originalname = "", mimetype = "") {
  const ext = path.extname(originalname).toLowerCase();
  const mime = String(mimetype || "").toLowerCase().split(";")[0].trim();

  if (PDF_MIME_TYPES.has(mime) || PDF_EXTENSIONS.has(ext)) {
    if (ext && !PDF_EXTENSIONS.has(ext)) return null;
    return { category: "pdf", effectiveMime: "application/pdf", ext: ".pdf" };
  }

  if (IMAGE_MIME_TYPES.has(mime) || IMAGE_EXTENSIONS.has(ext)) {
    const effectiveMime =
      mime === "image/jpg"
        ? "image/jpeg"
        : IMAGE_MIME_TYPES.has(mime)
          ? mime
          : ext === ".png"
            ? "image/png"
            : ext === ".webp"
              ? "image/webp"
              : "image/jpeg";
    return { category: "image", effectiveMime, ext: ext || ".jpg" };
  }

  if (
    TEXT_EXTENSIONS.has(ext) ||
    (TEXT_MIME_TYPES.has(mime) && (!ext || TEXT_EXTENSIONS.has(ext)))
  ) {
    return {
      category: "text",
      effectiveMime: mime && mime.startsWith("text/") ? mime : "text/plain",
      ext: ext || ".txt"
    };
  }

  return null;
}

const storage = multer.diskStorage({
  destination: (_req, _file, cb) => {
    ensureTempUploadDir();
    cb(null, config.tempUploadDir);
  },
  filename: (_req, file, cb) => {
    const ext = path.extname(file.originalname || "").toLowerCase().slice(0, 12);
    const safeExt = /^[a-z0-9.]+$/i.test(ext) ? ext : "";
    cb(null, `${Date.now()}-${crypto.randomUUID()}${safeExt}`);
  }
});

const upload = multer({
  storage,
  limits: {
    fileSize: config.maxFileSizeBytes,
    files: 1
  },
  fileFilter: (_req, file, cb) => {
    const classified = classifyUploadedFile(file.originalname, file.mimetype);
    if (!classified) {
      const err = new Error(
        "Unsupported file type. Supported formats: PDF, JPG, PNG, WEBP, and plain-text/code files (TXT, MD, CSV, JSON, JS, PY, HTML, CSS, Java, C/C++)."
      );
      err.code = "UNSUPPORTED_FILE";
      return cb(err);
    }
    file.aadhyaMeta = classified;
    cb(null, true);
  }
});

export function handleSingleUpload(req, res, next) {
  upload.single("file")(req, res, (err) => {
    if (!err) return next();

    if (err instanceof multer.MulterError) {
      if (err.code === "LIMIT_FILE_SIZE") {
        return res.status(413).json({
          error: `File is too large. Maximum allowed size is ${config.maxFileSizeMb} MB.`,
          code: "FILE_TOO_LARGE"
        });
      }
      if (err.code === "LIMIT_UNEXPECTED_FILE") {
        return res.status(400).json({
          error: "Only one file can be attached per message.",
          code: "TOO_MANY_FILES"
        });
      }
      return res.status(400).json({
        error: err.message || "File upload failed.",
        code: "UPLOAD_ERROR"
      });
    }

    return res.status(400).json({
      error: err.message || "Unsupported file.",
      code: err.code || "UNSUPPORTED_FILE"
    });
  });
}
