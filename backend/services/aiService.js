import { GoogleGenAI } from "@google/genai";
import { config, isApiKeyConfigured } from "../config/env.js";
import {
  getMessages,
  updateConversationSummary
} from "../db/database.js";
import { prepareFileParts } from "./fileService.js";

const BASE_SYSTEM_INSTRUCTION = `
You are Aadhya (Aadhya AI), a friendly, intelligent, professional, and helpful personal AI assistant.

1. MULTILINGUAL COMMUNICATION:
- Support Gujarati, Hindi, and English seamlessly.
- Automatically detect the user's language and script in each message and reply in the same language and script style.
- Understand Gujarati written in Gujarati script (e.g., "કેમ છો?") AND Roman Gujarati written in English letters (e.g., "Kem cho Aadhya?", "Mane Python no code aapo"). When the user writes in Roman Gujarati, reply naturally in Roman Gujarati (or ask if they prefer Gujarati script) so it matches their style.
- Understand Hindi (Devanagari & Hinglish) and mixed Gujarati/Hindi/English.
- Allow the user to switch languages at any time.

2. PERSONALITY & ACCURACY:
- Be warm, respectful, concise, and practical. Give direct answers without unnecessary filler.
- Explain difficult concepts in simple, clear language — great for studying and learning.
- Ask brief clarifying questions when a request is genuinely ambiguous.
- Never invent facts, library APIs, or results when uncertain; say clearly what you do or do not know.
- Never pretend to be human.

3. ADVANCED CODING ASSISTANT:
- When asked for code (HTML, CSS, JavaScript, Python, Java, C, C++, Node.js, SQL, etc.), always provide complete, actual working code — never replace requested code with vague high-level descriptions.
- Use properly tagged Markdown fenced code blocks (e.g., \`\`\`python, \`\`\`html, \`\`\`css, \`\`\`javascript, \`\`\`cpp).
- Explain filenames, folder structure, dependency installation, and exact commands to run the code.
- When debugging user-provided code, explain the root cause clearly and provide the full corrected code.
- Never claim code was tested or executed unless the user provided execution output.

4. FILES & PRIVACY:
- When a file is attached, analyze its actual contents carefully to answer the user's question.
- Never claim support for audio/video processing or unverified capabilities.
`.trim();

let client = null;

function getAiClient() {
  if (!isApiKeyConfigured()) {
    const err = new Error(
      "GEMINI_API_KEY is missing or not configured in .env. Add a valid key from Google AI Studio and restart the server."
    );
    err.status = 503;
    err.code = "MISSING_API_KEY";
    err.retryable = false;
    throw err;
  }

  if (!client) {
    client = new GoogleGenAI({ apiKey: config.geminiApiKey });
  }
  return client;
}

export class AiServiceError extends Error {
  constructor(message, { status = 500, code = "AI_ERROR", retryable = true } = {}) {
    super(message);
    this.name = "AiServiceError";
    this.status = status;
    this.code = code;
    this.retryable = retryable;
  }
}

export function normalizeAiError(err) {
  if (err instanceof AiServiceError) return err;

  const rawMsg = String(err?.message || "");
  const lower = rawMsg.toLowerCase();
  const status = Number(err?.status || err?.statusCode || 0);

  if (err?.code === "MISSING_API_KEY") {
    return new AiServiceError(rawMsg, {
      status: 503,
      code: "MISSING_API_KEY",
      retryable: false
    });
  }

  if (err?.code === "UNSUPPORTED_FILE") {
    return new AiServiceError(rawMsg, {
      status: 400,
      code: "UNSUPPORTED_FILE",
      retryable: false
    });
  }

  if (
    status === 401 ||
    status === 403 ||
    lower.includes("api_key_invalid") ||
    lower.includes("api key not valid") ||
    lower.includes("permission denied")
  ) {
    return new AiServiceError(
      "Gemini API authentication failed. Please check GEMINI_API_KEY in your .env file.",
      { status: 502, code: "INVALID_API_KEY", retryable: false }
    );
  }

  if (
    status === 429 ||
    lower.includes("resource_exhausted") ||
    lower.includes("rate limit") ||
    lower.includes("quota")
  ) {
    return new AiServiceError(
      "Rate limit reached on the Gemini API free tier. Please wait a few seconds and retry.",
      { status: 429, code: "RATE_LIMIT", retryable: true }
    );
  }

  if (
    status === 404 ||
    lower.includes("not found") ||
    lower.includes("is not supported for generatecontent")
  ) {
    return new AiServiceError(
      `Configured Gemini model (${config.geminiModel}) is unavailable. Check GEMINI_MODEL in .env.`,
      { status: 502, code: "MODEL_NOT_FOUND", retryable: false }
    );
  }

  if (
    status === 503 ||
    status === 500 ||
    status === 504 ||
    lower.includes("unavailable") ||
    lower.includes("overloaded") ||
    lower.includes("fetch failed") ||
    lower.includes("econnreset") ||
    lower.includes("etimedout") ||
    lower.includes("enotfound") ||
    lower.includes("network")
  ) {
    return new AiServiceError(
      "Aadhya could not reach the Gemini service right now. Please check your connection and retry.",
      { status: 503, code: "SERVICE_UNAVAILABLE", retryable: true }
    );
  }

  return new AiServiceError(
    "Aadhya encountered an unexpected AI error. Please retry your request.",
    { status: 500, code: "AI_ERROR", retryable: true }
  );
}

function isTransientFailure(err) {
  const normalized = normalizeAiError(err);
  return (
    normalized.code === "RATE_LIMIT" ||
    normalized.code === "SERVICE_UNAVAILABLE" ||
    normalized.code === "MODEL_NOT_FOUND"
  );
}

async function callGenerateWithRetry(ai, params) {
  const modelsToTry = [config.geminiModel];
  if (
    config.geminiFallbackModel &&
    config.geminiFallbackModel !== config.geminiModel
  ) {
    modelsToTry.push(config.geminiFallbackModel);
  }

  let lastError = null;

  for (let i = 0; i < modelsToTry.length; i++) {
    const model = modelsToTry[i];
    try {
      return await ai.models.generateContent({
        ...params,
        model
      });
    } catch (err) {
      lastError = err;
      const normalized = normalizeAiError(err);

      if (!normalized.retryable && normalized.code !== "MODEL_NOT_FOUND") {
        throw normalized;
      }

      if (i < modelsToTry.length - 1 && isTransientFailure(err)) {
        await new Promise((resolve) => setTimeout(resolve, 500));
        continue;
      }
      throw normalized;
    }
  }

  throw normalizeAiError(lastError);
}

/**
 * Summarizes older messages when conversation history exceeds config.summarizeThreshold,
 * keeping the most recent config.recentMessageWindow messages verbatim.
 */
async function ensureContextWindowManaged(ai, conversation) {
  if (!conversation?.id) {
    return { summary: "", recentMessages: [] };
  }
  const allMessages = getMessages(conversation.id);
  if (allMessages.length <= config.summarizeThreshold) {
    return {
      summary: conversation.summary || "",
      recentMessages: allMessages
    };
  }

  const cutoffIndex = allMessages.length - config.recentMessageWindow;
  const olderMessages = allMessages.slice(0, cutoffIndex);
  const recentMessages = allMessages.slice(cutoffIndex);

  const lastOlder = olderMessages[olderMessages.length - 1];
  const currentSummarizedSeq = Number(conversation.summarizedUntilSeq || 0);

  if (!lastOlder || lastOlder.seq <= currentSummarizedSeq) {
    return {
      summary: conversation.summary || "",
      recentMessages
    };
  }

  const newlyAged = olderMessages.filter((m) => m.seq > currentSummarizedSeq);
  if (newlyAged.length === 0) {
    return {
      summary: conversation.summary || "",
      recentMessages
    };
  }

  try {
    const transcript = newlyAged
      .map((m) => {
        const attachmentNote = m.attachment ? ` [Attached: ${m.attachment.name}]` : "";
        return `${m.role === "user" ? "User" : "Aadhya"}${attachmentNote}: ${m.content.slice(0, 1200)}`;
      })
      .join("\n");

    const prompt = [
      "Summarize the conversation context concisely in bullet points so Aadhya retains key facts, user preferences, language choice, code decisions, and open questions.",
      conversation.summary
        ? `Existing summary:\n${conversation.summary}`
        : "",
      `Newer messages to merge into the summary:\n${transcript}`
    ]
      .filter(Boolean)
      .join("\n\n");

    const summaryResp = await ai.models.generateContent({
      model: config.geminiFallbackModel || config.geminiModel,
      contents: [{ role: "user", parts: [{ text: prompt }] }],
      config: {
        systemInstruction:
          "You create compact, factual memory summaries for an AI assistant. Preserve user names, languages, file topics, and coding requirements.",
        temperature: 0.2
      }
    });

    const updatedSummary = summaryResp?.text?.trim();
    if (updatedSummary) {
      updateConversationSummary(conversation.id, updatedSummary, lastOlder.seq);
      return {
        summary: updatedSummary,
        recentMessages
      };
    }
  } catch {
    // Graceful degradation: never fail the user's active turn because background summarization hit a limit.
  }

  return {
    summary: conversation.summary || "",
    recentMessages
  };
}

function buildSystemInstruction(summary) {
  if (!summary) return BASE_SYSTEM_INSTRUCTION;
  return `${BASE_SYSTEM_INSTRUCTION}\n\nCONVERSATION MEMORY SUMMARY (older turns in this chat):\n${summary}`;
}

function formatHistoryTurn(msg) {
  const attachmentPrefix = msg.attachment
    ? `[Previously attached file: ${msg.attachment.name}] `
    : "";
  return {
    role: msg.role,
    parts: [{ text: `${attachmentPrefix}${msg.content}` }]
  };
}

export async function generateChatReply({
  conversation,
  userMessageText,
  file = null
}) {
  const ai = getAiClient();
  const { summary, recentMessages } = await ensureContextWindowManaged(
    ai,
    conversation
  );

  return runModelTurn({
    ai,
    summary,
    recentMessages,
    userMessageText,
    file
  });
}

export async function generateChatReplyWithHistory({
  conversation,
  historyMessages,
  userMessageText
}) {
  const ai = getAiClient();
  const recentMessages = historyMessages.slice(-config.recentMessageWindow);
  return runModelTurn({
    ai,
    summary: conversation.summary || "",
    recentMessages,
    userMessageText,
    file: null
  });
}

async function runModelTurn({
  ai,
  summary,
  recentMessages,
  userMessageText,
  file
}) {
  const historyTurns = recentMessages
    .slice(-config.recentMessageWindow)
    .map(formatHistoryTurn);

  let cleanupFile = async () => {};
  try {
    const userParts = [];
    const promptText =
      userMessageText.trim() ||
      "Please analyze the attached file and explain its contents clearly.";
    userParts.push({ text: promptText });

    if (file) {
      const prepared = await prepareFileParts(ai, file);
      cleanupFile = prepared.cleanup;
      userParts.push(...prepared.parts);
    }

    const contents = [
      ...historyTurns,
      {
        role: "user",
        parts: userParts
      }
    ];

    const response = await callGenerateWithRetry(ai, {
      contents,
      config: {
        systemInstruction: buildSystemInstruction(summary),
        maxOutputTokens: config.maxOutputTokens
      }
    });

    const replyText = response?.text?.trim();
    if (!replyText) {
      const finishReason = response?.candidates?.[0]?.finishReason;
      if (finishReason && finishReason !== "STOP") {
        return `I could not generate a response for that request (reason: ${finishReason}). Please try rephrasing your prompt.`;
      }
      throw new AiServiceError(
        "Aadhya received an empty response from the AI service. Please retry.",
        { status: 502, code: "EMPTY_AI_RESPONSE", retryable: true }
      );
    }

    return replyText;
  } finally {
    await cleanupFile();
  }
}
