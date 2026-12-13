import fs from "node:fs/promises";
import { createPartFromUri } from "@google/genai";
import { classifyUploadedFile } from "../middleware/upload.js";

const INLINE_SIZE_LIMIT_BYTES = 4 * 1024 * 1024; // 4 MB threshold for inlineData vs Files API
const MAX_INLINE_TEXT_CHARS = 120000;

async function waitForFileActive(ai, fileName, maxWaitMs = 15000) {
  const start = Date.now();
  let current = await ai.files.get({ name: fileName });

  while (current?.state === "PROCESSING" && Date.now() - start < maxWaitMs) {
    await new Promise((resolve) => setTimeout(resolve, 600));
    current = await ai.files.get({ name: fileName });
  }

  if (current?.state === "FAILED") {
    throw new Error("Gemini could not process the uploaded file.");
  }

  return current;
}

/**
 * Converts a multer temp file into Gemini content parts and returns a cleanup callback.
 * Guarantees local temp files and remote Gemini Files API objects are deleted after use.
 */
export async function prepareFileParts(ai, file) {
  if (!file) {
    return { parts: [], cleanup: async () => {} };
  }

  const meta =
    file.aadhyaMeta || classifyUploadedFile(file.originalname, file.mimetype);
  if (!meta) {
    await safeDeleteLocalFile(file.path);
    const err = new Error("Unsupported file format.");
    err.code = "UNSUPPORTED_FILE";
    throw err;
  }

  let remoteFileName = null;

  const cleanup = async () => {
    await safeDeleteLocalFile(file.path);
    if (remoteFileName && ai) {
      try {
        await ai.files.delete({ name: remoteFileName });
      } catch {
        // Remote temp files expire automatically; ignore cleanup failures.
      }
    }
  };

  try {
    if (meta.category === "text") {
      const rawText = await fs.readFile(file.path, "utf8");
      if (rawText.includes("\u0000")) {
        const err = new Error(
          "This file appears to contain binary data rather than readable text."
        );
        err.code = "UNSUPPORTED_FILE";
        throw err;
      }

      if (file.size <= 512 * 1024 && rawText.length <= MAX_INLINE_TEXT_CHARS) {
        const label = meta.ext.replace(".", "") || "text";
        return {
          parts: [
            {
              text: `[Attached file: ${file.originalname}]\n\`\`\`${label}\n${rawText}\n\`\`\``
            }
          ],
          cleanup
        };
      }

      const uploaded = await ai.files.upload({
        file: file.path,
        config: {
          mimeType: "text/plain",
          displayName: file.originalname
        }
      });
      remoteFileName = uploaded.name;
      const ready = await waitForFileActive(ai, uploaded.name);

      return {
        parts: [createPartFromUri(ready.uri, ready.mimeType || "text/plain")],
        cleanup
      };
    }

    // PDF or Image: use inlineData for <= 4 MB, official Gemini Files API for larger files.
    if (file.size <= INLINE_SIZE_LIMIT_BYTES) {
      const buffer = await fs.readFile(file.path);
      return {
        parts: [
          {
            inlineData: {
              mimeType: meta.effectiveMime,
              data: buffer.toString("base64")
            }
          }
        ],
        cleanup
      };
    }

    const uploaded = await ai.files.upload({
      file: file.path,
      config: {
        mimeType: meta.effectiveMime,
        displayName: file.originalname
      }
    });
    remoteFileName = uploaded.name;
    const ready = await waitForFileActive(ai, uploaded.name);

    return {
      parts: [
        createPartFromUri(ready.uri, ready.mimeType || meta.effectiveMime)
      ],
      cleanup
    };
  } catch (err) {
    await cleanup();
    throw err;
  }
}

export async function safeDeleteLocalFile(filePath) {
  if (!filePath) return;
  try {
    await fs.unlink(filePath);
  } catch {
    // Ignore if already removed.
  }
}
