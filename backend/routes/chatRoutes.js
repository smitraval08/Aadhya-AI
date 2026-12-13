import { Router } from "express";
import { config } from "../config/env.js";
import {
  addMessage,
  autoTitleConversation,
  clearConversation,
  createConversation,
  deleteConversation,
  deleteLastModelMessage,
  getConversation,
  getConversationWithMessages,
  getMessages,
  listConversations,
  renameConversation
} from "../db/database.js";
import { handleSingleUpload } from "../middleware/upload.js";
import {
  generateChatReply,
  generateChatReplyWithHistory,
  normalizeAiError
} from "../services/aiService.js";
import { safeDeleteLocalFile } from "../services/fileService.js";
import { reserveDailyTokenBudget, settleDailyTokenBudget } from "../middleware/tokenQuota.js";

const router = Router();

router.get("/conversations", (_req, res) => {
  const conversations = listConversations();
  res.json({ conversations });
});

router.post("/conversations", (req, res) => {
  const title = typeof req.body?.title === "string" ? req.body.title : "New Chat";
  const conversation = createConversation(title);
  res.status(201).json({ conversation });
});

router.get("/conversations/:id", (req, res) => {
  const data = getConversationWithMessages(req.params.id);
  if (!data) {
    return res.status(404).json({
      error: "Conversation not found.",
      code: "CONVERSATION_NOT_FOUND"
    });
  }
  res.json(data);
});

router.patch("/conversations/:id", (req, res) => {
  const title = typeof req.body?.title === "string" ? req.body.title.trim() : "";
  if (!title) {
    return res.status(400).json({
      error: "Conversation title cannot be empty.",
      code: "INVALID_TITLE"
    });
  }

  const updated = renameConversation(req.params.id, title);
  if (!updated) {
    return res.status(404).json({
      error: "Conversation not found.",
      code: "CONVERSATION_NOT_FOUND"
    });
  }

  res.json({ conversation: updated });
});

router.delete("/conversations/:id", (req, res) => {
  const deleted = deleteConversation(req.params.id);
  if (!deleted) {
    return res.status(404).json({
      error: "Conversation not found.",
      code: "CONVERSATION_NOT_FOUND"
    });
  }
  res.json({ deleted: true, id: req.params.id });
});

router.post("/conversations/:id/clear", (req, res) => {
  const cleared = clearConversation(req.params.id);
  if (!cleared) {
    return res.status(404).json({
      error: "Conversation not found.",
      code: "CONVERSATION_NOT_FOUND"
    });
  }
  res.json({ conversation: cleared, messages: [] });
});

router.post("/conversations/:id/regenerate", async (req, res) => {
  try {
    const conversation = getConversation(req.params.id);
    if (!conversation) {
      return res.status(404).json({
        error: "Conversation not found.",
        code: "CONVERSATION_NOT_FOUND"
      });
    }

    const messages = getMessages(conversation.id);
    if (messages.length === 0) {
      return res.status(400).json({
        error: "There are no messages to regenerate in this conversation.",
        code: "NO_MESSAGES"
      });
    }

    const lastMessage = messages[messages.length - 1];
    const hasTrailingModel = lastMessage.role === "model";
    const precedingMessages = hasTrailingModel
      ? messages.slice(0, -1)
      : messages;

    const lastUserMessage = [...precedingMessages]
      .reverse()
      .find((m) => m.role === "user");

    if (!lastUserMessage) {
      return res.status(400).json({
        error: "No user prompt found to regenerate a response for.",
        code: "NO_USER_PROMPT"
      });
    }

    // Build history excluding the trailing model message we are replacing.
    const virtualConversation = {
      ...conversation
    };

    // Temporarily generate using stored messages up to the last user turn.
    // Note: if the last message is a model message, we generate against history before deleting it,
    // by passing the prompt text and letting aiService read history if we remove first?
    // Better: generate first with a clean snapshot, then commit DB swap atomically.
    const historyWithoutLastModel = precedingMessages.slice(0, -1);
    const reply = await generateReplyFromSnapshot({
      conversation: virtualConversation,
      precedingHistory: historyWithoutLastModel,
      userMessage: lastUserMessage
    });

    if (hasTrailingModel) {
      deleteLastModelMessage(conversation.id);
    }

    const assistantMessage = addMessage({
      conversationId: conversation.id,
      role: "model",
      content: reply
    });

    const updatedConversation = getConversation(conversation.id);
    res.json({
      conversation: updatedConversation,
      assistantMessage
    });
  } catch (err) {
    const normalized = normalizeAiError(err);
    console.error(`[Regenerate Error] ${normalized.code}: ${normalized.message}`);
    res.status(normalized.status).json({
      error: normalized.message,
      code: normalized.code,
      retryable: normalized.retryable
    });
  }
});

async function generateReplyFromSnapshot({
  conversation,
  precedingHistory,
  userMessage
}) {
  // Re-use generateChatReply by passing the user message text.
  // If there was an attachment on that past turn, note that raw files are not retained on disk for privacy.
  const attachmentNote = userMessage.attachment
    ? `[Note: The user originally attached "${userMessage.attachment.name}", which is not stored permanently on disk for privacy. Answer based on the conversation text context.]\n\n`
    : "";

  // Temporarily delete trailing model only in memory? generateChatReply reads DB messages.
  // So let's handle regeneration cleanly: if last message in DB is model, delete it ONLY after verifying?
  // Wait: generateChatReply reads getMessages(conversation.id) from DB.
  // Let's pass a virtual helper or ensure generateChatReply doesn't include the trailing model turn!
  const cleanText = `${attachmentNote}${userMessage.content}`;
  return generateChatReplyWithHistory({
    conversation,
    historyMessages: precedingHistory,
    userMessageText: cleanText
  });
}

router.post("/chat", handleSingleUpload, async (req, res) => {
  const uploadedFile = req.file || null;

  try {
    const rawMessage =
      typeof req.body?.message === "string" ? req.body.message : "";
    const trimmedMessage = rawMessage.trim();
    const requestedConvId =
      typeof req.body?.conversationId === "string"
        ? req.body.conversationId.trim()
        : "";

    if (!trimmedMessage && !uploadedFile) {
      return res.status(400).json({
        error: "Please type a message or attach a supported file.",
        code: "EMPTY_INPUT",
        retryable: false
      });
    }

    if (rawMessage.length > config.maxMessageLength) {
      return res.status(400).json({
        error: `Message is too long. Please keep messages under ${config.maxMessageLength.toLocaleString()} characters.`,
        code: "MESSAGE_TOO_LONG",
        retryable: false
      });
    }

    let conversation = null;
    let isNewConversation = false;

    if (requestedConvId) {
      conversation = getConversation(requestedConvId);
      if (!conversation) {
        return res.status(404).json({
          error: "Selected conversation was not found. Please start a new chat.",
          code: "CONVERSATION_NOT_FOUND",
          retryable: false
        });
      }
    } else {
      isNewConversation = true;
      conversation = {
        id: null,
        title: "New Chat",
        summary: "",
        summarizedUntilSeq: 0
      };
    }

    const userContentForDb =
      trimmedMessage || "Please examine the attached file and explain its contents.";
    const quotaReservation = reserveDailyTokenBudget(req, res, trimmedMessage || uploadedFile?.originalname || "file upload");
    if (!quotaReservation) return;

    const reply = await generateChatReply({
      conversation,
      userMessageText: trimmedMessage,
      file: uploadedFile
    });
    settleDailyTokenBudget(quotaReservation, trimmedMessage || uploadedFile?.originalname || "file upload", reply);

    if (isNewConversation) {
      conversation = createConversation("New Chat");
    }

    const attachmentMeta = uploadedFile
      ? {
          name: uploadedFile.originalname,
          mimeType:
            uploadedFile.aadhyaMeta?.effectiveMime || uploadedFile.mimetype,
          size: uploadedFile.size
        }
      : null;

    const userMessage = addMessage({
      conversationId: conversation.id,
      role: "user",
      content: userContentForDb,
      attachment: attachmentMeta
    });

    const assistantMessage = addMessage({
      conversationId: conversation.id,
      role: "model",
      content: reply
    });

    const updatedConversation = autoTitleConversation(
      conversation.id,
      trimmedMessage,
      uploadedFile?.originalname
    );

    res.json({
      conversation: updatedConversation,
      userMessage,
      assistantMessage
    });
  } catch (err) {
    const normalized = normalizeAiError(err);
    console.error(`[Chat Error] ${normalized.code}: ${normalized.message}`);
    res.status(normalized.status).json({
      error: normalized.message,
      code: normalized.code,
      retryable: normalized.retryable
    });
  } finally {
    await safeDeleteLocalFile(uploadedFile?.path);
  }
});

export default router;
