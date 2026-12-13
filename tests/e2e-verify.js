import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { config } from "../backend/config/env.js";
import { closeDatabase, initDatabase } from "../backend/db/database.js";
import { AiServiceError, normalizeAiError } from "../backend/services/aiService.js";
import { createApp } from "../backend/server.js";

// Use an isolated temporary SQLite file for tests so production data is untouched
const testDbDir = fs.mkdtempSync(path.join(os.tmpdir(), "aadhya-test-"));
config.dbPath = path.join(testDbDir, "test.sqlite");
config.summarizeThreshold = 10; // Exercise auto-summarization during 15-turn test!
config.recentMessageWindow = 6;

function buildMinimalPdfBuffer(text) {
  const escaped = text.replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)");
  const streamContent = `BT\n/F1 14 Tf\n50 720 Td\n(${escaped}) Tj\nET\n`;
  const objects = [
    "1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n",
    "2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n",
    "3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>\nendobj\n",
    `4 0 obj\n<< /Length ${Buffer.byteLength(streamContent)} >>\nstream\n${streamContent}endstream\nendobj\n`,
    "5 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n"
  ];

  let pdf = "%PDF-1.4\n";
  const offsets = [0];
  for (const obj of objects) {
    offsets.push(Buffer.byteLength(pdf));
    pdf += obj;
  }
  const xrefOffset = Buffer.byteLength(pdf);
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i < offsets.length; i++) {
    pdf += `${String(offsets[i]).padStart(10, "0")} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  return Buffer.from(pdf, "utf8");
}

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, "ascii");
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

function buildSolidPngBuffer(width = 32, height = 32, r = 220, g = 30, b = 30) {
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // RGB
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const rowSize = 1 + width * 3;
  const raw = Buffer.alloc(rowSize * height);
  for (let y = 0; y < height; y++) {
    const rowStart = y * rowSize;
    raw[rowStart] = 0; // filter none
    for (let x = 0; x < width; x++) {
      const px = rowStart + 1 + x * 3;
      raw[px] = r;
      raw[px + 1] = g;
      raw[px + 2] = b;
    }
  }

  const idat = zlib.deflateSync(raw);
  return Buffer.concat([
    signature,
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", idat),
    pngChunk("IEND", Buffer.alloc(0))
  ]);
}

async function sendJson(baseUrl, pathName, method = "GET", body = null) {
  const res = await fetch(`${baseUrl}${pathName}`, {
    method,
    headers: body ? { "Content-Type": "application/json" } : undefined,
    body: body ? JSON.stringify(body) : undefined
  });
  const data = await res.json().catch(() => ({}));
  return { status: res.status, data };
}

async function sendChatWithRetry(baseUrl, payload, retries = 3) {
  for (let attempt = 0; attempt <= retries; attempt++) {
    const form = new FormData();
    if (payload.conversationId) form.append("conversationId", payload.conversationId);
    form.append("message", payload.message ?? "");
    if (payload.file) {
      form.append(
        "file",
        new Blob([payload.file.buffer], { type: payload.file.mimeType }),
        payload.file.name
      );
    }

    const res = await fetch(`${baseUrl}/api/chat`, { method: "POST", body: form });
    const data = await res.json().catch(() => ({}));

    if (res.status === 429 && attempt < retries) {
      console.log(`  [429 rate limit] waiting 5s before retry ${attempt + 1}...`);
      await new Promise((r) => setTimeout(r, 5000));
      continue;
    }
    return { status: res.status, data };
  }
}

async function runTests() {
  await initDatabase();
  const app = createApp();
  const server = await new Promise((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });

  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  console.log(`Test server started at ${baseUrl}`);

  const results = [];
  function record(name, passed, detail = "") {
    results.push({ name, passed, detail });
    console.log(`${passed ? "PASS" : "FAIL"} | ${name}${detail ? ` — ${detail}` : ""}`);
  }

  try {
    // 0. Security & Frontend load check
    const homeRes = await fetch(`${baseUrl}/`);
    const homeHtml = await homeRes.text();
    assert.equal(homeRes.status, 200);
    assert.ok(homeHtml.includes("Hi, I'm Aadhya!"), "Frontend should render welcome heading");

    const envLeakRes = await fetch(`${baseUrl}/.env`);
    const envLeakText = await envLeakRes.text();
    assert.ok(!envLeakText.includes("GEMINI_API_KEY"), ".env must NEVER be exposed via static serving");
    record("Frontend & Security Check", true, "UI loads and .env is protected");

    const health = await sendJson(baseUrl, "/api/health");
    assert.equal(health.status, 200);
    assert.equal(health.data.apiKeyConfigured, true, "GEMINI_API_KEY must be configured in .env");
    record("Health Endpoint", true, `model=${health.data.model}`);

    // TEST 1: Gujarati
    const t1 = await sendChatWithRetry(baseUrl, { message: "Kem cho Aadhya?" });
    assert.equal(t1.status, 200, JSON.stringify(t1.data));
    assert.ok(t1.data.assistantMessage.content.length > 2);
    record("TEST 1 (Gujarati / Roman Gujarati greeting)", true, t1.data.assistantMessage.content.slice(0, 70));

    // TEST 2: Roman Gujarati Python code
    const t2 = await sendChatWithRetry(baseUrl, { message: "Mane Python no code aapo." });
    assert.equal(t2.status, 200, JSON.stringify(t2.data));
    assert.ok(
      t2.data.assistantMessage.content.includes("```") ||
        t2.data.assistantMessage.content.toLowerCase().includes("python"),
      "Expected Python code in reply"
    );
    record("TEST 2 (Roman Gujarati Python request)", true, `convId=${t2.data.conversation.id}`);

    // TEST 3: HTML, CSS, JS Calculator
    const t3 = await sendChatWithRetry(baseUrl, {
      message: "Create a simple calculator using HTML, CSS and JavaScript."
    });
    assert.equal(t3.status, 200, JSON.stringify(t3.data));
    const calcConvId = t3.data.conversation.id;
    assert.ok(t3.data.assistantMessage.content.includes("```"), "Expected fenced code blocks");
    record("TEST 3 (Calculator HTML/CSS/JS)", true, `length=${t3.data.assistantMessage.content.length}`);

    // TEST 4: Follow-up context retention
    const t4 = await sendChatWithRetry(baseUrl, {
      conversationId: calcConvId,
      message: "Add a Clear (C) button and keyboard Enter support to the calculator you just gave me."
    });
    assert.equal(t4.status, 200, JSON.stringify(t4.data));
    assert.ok(
      t4.data.assistantMessage.content.toLowerCase().includes("clear") ||
        t4.data.assistantMessage.content.includes("Enter"),
      "Follow-up should reference calculator update"
    );
    record("TEST 4 (Follow-up context retention)", true);

    // TEST 5: 15 consecutive conversational exchanges
    const longConv = await sendJson(baseUrl, "/api/conversations", "POST", {
      title: "Long Memory Test"
    });
    const longConvId = longConv.data.conversation.id;
    let turnsCompleted = 0;
    for (let i = 1; i <= 15; i++) {
      const msg =
        i === 1
          ? "Remember this secret number: 8472. Reply briefly with OK."
          : i === 15
            ? "What was the secret number I asked you to remember in message 1? Reply with just the number."
            : `Exchange ${i}: What is ${i} + ${i}? Reply with just the number.`;

      const resp = await sendChatWithRetry(baseUrl, {
        conversationId: longConvId,
        message: msg
      });
      assert.equal(resp.status, 200, `Failed at turn ${i}: ${JSON.stringify(resp.data)}`);
      turnsCompleted = i;
      if (i === 15) {
        assert.ok(
          resp.data.assistantMessage.content.includes("8472"),
          `Expected 8472 in turn 15, got: ${resp.data.assistantMessage.content}`
        );
      }
    }
    record("TEST 5 (15 consecutive exchanges + memory)", true, `${turnsCompleted}/15 turns passed`);

    // TEST 6: PDF upload and summary
    const pdfBuf = buildMinimalPdfBuffer("Aadhya AI PDF Test: Project code is LOTUS-42.");
    const t6 = await sendChatWithRetry(baseUrl, {
      message: "Summarize this PDF and state the project code.",
      file: { buffer: pdfBuf, mimeType: "application/pdf", name: "sample.pdf" }
    });
    assert.equal(t6.status, 200, JSON.stringify(t6.data));
    assert.ok(
      t6.data.assistantMessage.content.toUpperCase().includes("LOTUS-42"),
      `Expected LOTUS-42 in PDF summary, got: ${t6.data.assistantMessage.content}`
    );
    record("TEST 6 (PDF upload & summary)", true);

    // TEST 7: Image upload and analysis
    const pngBuf = buildSolidPngBuffer(32, 32, 230, 20, 20);
    const t7 = await sendChatWithRetry(baseUrl, {
      message: "What color is this image?",
      file: { buffer: pngBuf, mimeType: "image/png", name: "red-square.png" }
    });
    assert.equal(t7.status, 200, JSON.stringify(t7.data));
    assert.ok(
      t7.data.assistantMessage.content.toLowerCase().includes("red"),
      `Expected red color description, got: ${t7.data.assistantMessage.content}`
    );
    record("TEST 7 (Image upload & analysis)", true);

    // TEST 8: Empty message
    const t8 = await sendChatWithRetry(baseUrl, { message: "   " });
    assert.equal(t8.status, 400);
    assert.equal(t8.data.code, "EMPTY_INPUT");
    record("TEST 8 (Empty message rejection)", true, t8.data.error);

    // TEST 9: Unsupported file
    const t9 = await sendChatWithRetry(baseUrl, {
      message: "Analyze this",
      file: {
        buffer: Buffer.from("MZ-fake-binary"),
        mimeType: "application/x-msdownload",
        name: "program.exe"
      }
    });
    assert.equal(t9.status, 400);
    assert.equal(t9.data.code, "UNSUPPORTED_FILE");
    record("TEST 9 (Unsupported file rejection)", true, t9.data.error);

    // TEST 10: Simulated API / network error recovery
    const netErr = normalizeAiError(new Error("fetch failed: ECONNRESET"));
    assert.ok(netErr instanceof AiServiceError);
    assert.equal(netErr.status, 503);
    assert.equal(netErr.retryable, true);

    const rateErr = normalizeAiError({ status: 429, message: "RESOURCE_EXHAUSTED" });
    assert.equal(rateErr.status, 429);
    assert.equal(rateErr.code, "RATE_LIMIT");
    assert.equal(rateErr.retryable, true);

    const origKey = config.geminiApiKey;
    config.geminiApiKey = "";
    const missingKeyRes = await sendChatWithRetry(baseUrl, { message: "Hello" }, 0);
    config.geminiApiKey = origKey;
    assert.equal(missingKeyRes.status, 503);
    assert.equal(missingKeyRes.data.code, "MISSING_API_KEY");

    const postErrorHealth = await sendJson(baseUrl, "/api/health");
    assert.equal(postErrorHealth.status, 200);
    record("TEST 10 (API/network error handling & recovery)", true);

    // TEST 11: Persistence across DB reload (refresh simulation)
    closeDatabase();
    await initDatabase();
    const listAfterReload = await sendJson(baseUrl, "/api/conversations");
    assert.equal(listAfterReload.status, 200);
    assert.ok(
      listAfterReload.data.conversations.some((c) => c.id === longConvId),
      "Saved conversation must remain after DB reload"
    );
    const loadedConv = await sendJson(baseUrl, `/api/conversations/${longConvId}`);
    assert.equal(loadedConv.data.messages.length, 30, "15 user + 15 model messages expected");
    record("TEST 11 (Persistence across reload)", true, "30 messages persisted cleanly");

    // TEST 12: Conversation isolation (2 separate chats do not mix)
    const chatA = await sendJson(baseUrl, "/api/conversations", "POST", { title: "Chat A" });
    const chatB = await sendJson(baseUrl, "/api/conversations", "POST", { title: "Chat B" });
    const idA = chatA.data.conversation.id;
    const idB = chatB.data.conversation.id;

    await sendChatWithRetry(baseUrl, {
      conversationId: idA,
      message: "My favorite fruit is Mango. Remember this."
    });
    await sendChatWithRetry(baseUrl, {
      conversationId: idB,
      message: "My favorite fruit is Kiwi. Remember this."
    });

    const askA = await sendChatWithRetry(baseUrl, {
      conversationId: idA,
      message: "What is my favorite fruit?"
    });
    const askB = await sendChatWithRetry(baseUrl, {
      conversationId: idB,
      message: "What is my favorite fruit?"
    });

    assert.ok(askA.data.assistantMessage.content.toLowerCase().includes("mango"));
    assert.ok(!askA.data.assistantMessage.content.toLowerCase().includes("kiwi"));
    assert.ok(askB.data.assistantMessage.content.toLowerCase().includes("kiwi"));
    assert.ok(!askB.data.assistantMessage.content.toLowerCase().includes("mango"));
    record("TEST 12 (Conversation isolation)", true);

    // Bonus CRUD & Regenerate verification
    const renamed = await sendJson(baseUrl, `/api/conversations/${idA}`, "PATCH", {
      title: "Mango Chat"
    });
    assert.equal(renamed.status, 200);
    assert.equal(renamed.data.conversation.title, "Mango Chat");

    const regen = await sendJson(baseUrl, `/api/conversations/${idA}/regenerate`, "POST");
    assert.equal(regen.status, 200);
    assert.ok(regen.data.assistantMessage.content.length > 0);

    const cleared = await sendJson(baseUrl, `/api/conversations/${idB}/clear`, "POST");
    assert.equal(cleared.status, 200);
    assert.equal(cleared.data.messages.length, 0);

    const deleted = await sendJson(baseUrl, `/api/conversations/${idB}`, "DELETE");
    assert.equal(deleted.status, 200);
    record("Bonus (Rename, Regenerate, Clear, Delete)", true);
  } finally {
    server.close();
    closeDatabase();
    fs.rmSync(testDbDir, { recursive: true, force: true });
  }

  const failed = results.filter((r) => !r.passed);
  console.log(`\nSummary: ${results.length - failed.length}/${results.length} passed.`);
  if (failed.length > 0) process.exit(1);
}

runTests().catch((err) => {
  console.error("Test suite crashed:", err);
  process.exit(1);
});
