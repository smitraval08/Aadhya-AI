import { api } from "./api.js";
import { escapeHtml, renderMarkdown } from "./markdown.js";
import { createSpeechRecognition, detectVoiceCapabilities, speakText, stopSpeaking } from "./voice.js";

const ACTIVE_CHAT_STORAGE_KEY = "aadhya_active_conversation_id";

const SUPPORTED_EXTENSIONS = new Set([
  ".pdf", ".jpg", ".jpeg", ".png", ".webp",
  ".txt", ".md", ".markdown", ".csv", ".json",
  ".js", ".mjs", ".cjs", ".ts", ".tsx", ".jsx",
  ".py", ".java", ".c", ".cpp", ".h", ".hpp",
  ".html", ".htm", ".css", ".scss", ".xml",
  ".yaml", ".yml", ".sql", ".log"
]);

const els = {
  sidebar: document.getElementById("sidebar"),
  sidebarBackdrop: document.getElementById("sidebarBackdrop"),
  menuToggleBtn: document.getElementById("menuToggleBtn"),
  themeToggleBtn: document.getElementById("themeToggleBtn"),
  closeSidebarBtn: document.getElementById("closeSidebarBtn"),
  newChatBtn: document.getElementById("newChatBtn"),
  chatSearchInput: document.getElementById("chatSearchInput"),
  conversationList: document.getElementById("conversationList"),

  activeChatTitle: document.getElementById("activeChatTitle"),
  headerRenameBtn: document.getElementById("headerRenameBtn"),
  clearChatBtn: document.getElementById("clearChatBtn"),
  statusPill: document.getElementById("statusPill"),
  statusText: document.getElementById("statusText"),
  configWarningBanner: document.getElementById("configWarningBanner"),
  configWarningText: document.getElementById("configWarningText"),

  chatScrollArea: document.getElementById("chatScrollArea"),
  welcomeSection: document.getElementById("welcomeSection"),
  starterGrid: document.getElementById("starterGrid"),
  messagesContainer: document.getElementById("messagesContainer"),
  loadingIndicator: document.getElementById("loadingIndicator"),

  errorBanner: document.getElementById("errorBanner"),
  errorTitle: document.getElementById("errorTitle"),
  errorMessage: document.getElementById("errorMessage"),
  retryBtn: document.getElementById("retryBtn"),
  dismissErrorBtn: document.getElementById("dismissErrorBtn"),

  attachmentPreview: document.getElementById("attachmentPreview"),
  attachmentName: document.getElementById("attachmentName"),
  attachmentSize: document.getElementById("attachmentSize"),
  removeAttachmentBtn: document.getElementById("removeAttachmentBtn"),

  chatForm: document.getElementById("chatForm"),
  fileInput: document.getElementById("fileInput"),
  attachLabel: document.getElementById("attachLabel"),
  userInput: document.getElementById("userInput"),
  sendBtn: document.getElementById("sendBtn"),
  maxSizeLabel: document.getElementById("maxSizeLabel"),

  voiceInfoBtn: document.getElementById("voiceInfoBtn"),
  micInputBtn: document.getElementById("micInputBtn"),
  inputLanguageSelect: document.getElementById("inputLanguageSelect"),
  voiceChatBtn: document.getElementById("voiceChatBtn"),
  voiceChatOverlay: document.getElementById("voiceChatOverlay"),
  voiceChatCloseBtn: document.getElementById("voiceChatCloseBtn"),
  voiceLanguageSelect: document.getElementById("voiceLanguageSelect"),
  voiceChatStatus: document.getElementById("voiceChatStatus"),
  voiceTranscript: document.getElementById("voiceTranscript"),
  voiceListenBtn: document.getElementById("voiceListenBtn"),
  voiceStopBtn: document.getElementById("voiceStopBtn"),

  modalOverlay: document.getElementById("modalOverlay"),
  modalTitle: document.getElementById("modalTitle"),
  modalBody: document.getElementById("modalBody"),
  modalActions: document.getElementById("modalActions"),
  modalCloseBtn: document.getElementById("modalCloseBtn")
};

const state = {
  conversations: [],
  activeConversationId: null,
  activeConversation: null,
  messages: [],
  pendingFile: null,
  isProcessing: false,
  searchQuery: "",
  maxFileSizeMb: 20,
  apiKeyConfigured: true,
  lastFailedRequest: null,
  optimisticRow: null,
  dictationRecognition: null,
  voiceChatRecognition: null,
  voiceChatBusy: false
};


function applyTheme(theme) {
  const selected = theme === "dark" ? "dark" : "light";
  document.documentElement.dataset.theme = selected;
  localStorage.setItem("aadhya_theme", selected);
  if (els.themeToggleBtn) {
    els.themeToggleBtn.textContent = selected === "light" ? "☀️ Light" : "🌙 Dark";
    els.themeToggleBtn.setAttribute("aria-label", `Switch to ${selected === "light" ? "dark" : "light"} theme`);
    els.themeToggleBtn.title = `Switch to ${selected === "light" ? "dark" : "light"} theme`;
  }
}

function initTheme() {
  let saved = "light";
  try { saved = localStorage.getItem("aadhya_theme") || "light"; } catch { /* storage may be unavailable */ }
  applyTheme(saved);
}

function formatFileSize(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 KB";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function formatTime(isoString) {
  if (!isoString) return "";
  try {
    return new Date(isoString).toLocaleTimeString([], {
      hour: "2-digit",
      minute: "2-digit"
    });
  } catch {
    return "";
  }
}

function getFileExtension(filename = "") {
  const idx = filename.lastIndexOf(".");
  return idx >= 0 ? filename.slice(idx).toLowerCase() : "";
}

async function copyToClipboard(text, buttonEl, defaultLabel = "Copy") {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
    } else {
      const ta = document.createElement("textarea");
      ta.value = text;
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.select();
      document.execCommand("copy");
      ta.remove();
    }
    if (buttonEl) {
      buttonEl.textContent = "Copied!";
      setTimeout(() => {
        buttonEl.textContent = defaultLabel;
      }, 1600);
    }
  } catch {
    showError("Clipboard Error", "Could not copy text to your clipboard.", false);
  }
}

function setStatus(mode, label) {
  els.statusPill.className = `status-pill ${mode}`;
  els.statusText.textContent = label;
}

function showError(title, message, retryable = false) {
  els.errorTitle.textContent = title;
  els.errorMessage.textContent = message;
  els.retryBtn.hidden = !retryable;
  els.errorBanner.hidden = false;
  scrollToBottom();
}

function clearError() {
  els.errorBanner.hidden = true;
  els.errorMessage.textContent = "";
  els.retryBtn.hidden = true;
}

function scrollToBottom() {
  requestAnimationFrame(() => {
    els.chatScrollArea.scrollTop = els.chatScrollArea.scrollHeight;
  });
}

function autoResizeTextarea() {
  els.userInput.style.height = "auto";
  els.userInput.style.height = `${Math.min(els.userInput.scrollHeight, 150)}px`;
}

function setProcessing(processing) {
  state.isProcessing = processing;
  els.sendBtn.disabled = processing;
  els.userInput.disabled = processing;
  els.fileInput.disabled = processing;
  els.micInputBtn.disabled = processing;
  els.attachLabel.classList.toggle("disabled", processing);
  els.loadingIndicator.hidden = !processing;
  els.clearChatBtn.disabled = processing;

  document.querySelectorAll(".regenerate-btn").forEach((btn) => {
    btn.disabled = processing;
  });

  if (processing) {
    setStatus("working", "Thinking...");
    scrollToBottom();
  } else {
    setStatus(
      state.apiKeyConfigured ? "online" : "degraded",
      state.apiKeyConfigured ? "Online" : "API Key Missing"
    );
  }
}

function closeMobileSidebar() {
  els.sidebar.classList.remove("mobile-open");
  els.sidebarBackdrop.hidden = true;
}

function toggleSidebar() {
  const isMobile = window.matchMedia("(max-width: 820px)").matches;
  if (isMobile) {
    const opening = !els.sidebar.classList.contains("mobile-open");
    els.sidebar.classList.toggle("mobile-open", opening);
    els.sidebarBackdrop.hidden = !opening;
  } else {
    els.sidebar.classList.toggle("collapsed");
  }
}

function updateAttachmentUI() {
  if (!state.pendingFile) {
    els.attachmentPreview.hidden = true;
    els.attachmentName.textContent = "";
    els.attachmentSize.textContent = "";
    return;
  }

  els.attachmentName.textContent = state.pendingFile.name;
  els.attachmentSize.textContent = formatFileSize(state.pendingFile.size);
  els.attachmentPreview.hidden = false;
}

function clearPendingAttachment() {
  state.pendingFile = null;
  els.fileInput.value = "";
  updateAttachmentUI();
}

function renderSidebar() {
  const query = state.searchQuery.trim().toLowerCase();
  const filtered = query
    ? state.conversations.filter((c) =>
        (c.title || "").toLowerCase().includes(query)
      )
    : state.conversations;

  els.conversationList.innerHTML = "";

  if (filtered.length === 0) {
    const empty = document.createElement("div");
    empty.className = "conv-empty";
    empty.textContent = query
      ? "No matching conversations."
      : "No saved chats yet. Start a conversation!";
    els.conversationList.appendChild(empty);
    return;
  }

  for (const conv of filtered) {
    const item = document.createElement("div");
    item.className = `conv-item${conv.id === state.activeConversationId ? " active" : ""}`;
    item.dataset.id = conv.id;

    const mainBtn = document.createElement("button");
    mainBtn.type = "button";
    mainBtn.className = "conv-item-main";
    mainBtn.innerHTML = `
      <span class="conv-title">${escapeHtml(conv.title || "New Chat")}</span>
      <span class="conv-meta">${conv.messageCount ? `${conv.messageCount} msgs` : "Empty chat"}</span>
    `;
    mainBtn.addEventListener("click", () => {
      if (state.isProcessing) return;
      selectConversation(conv.id);
      closeMobileSidebar();
    });

    const actions = document.createElement("div");
    actions.className = "conv-actions";

    const renameBtn = document.createElement("button");
    renameBtn.type = "button";
    renameBtn.className = "conv-action-btn";
    renameBtn.title = "Rename chat";
    renameBtn.setAttribute("aria-label", `Rename ${conv.title}`);
    renameBtn.textContent = "✎";
    renameBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      openRenameModal(conv);
    });

    const deleteBtn = document.createElement("button");
    deleteBtn.type = "button";
    deleteBtn.className = "conv-action-btn danger";
    deleteBtn.title = "Delete chat";
    deleteBtn.setAttribute("aria-label", `Delete ${conv.title}`);
    deleteBtn.textContent = "🗑";
    deleteBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      openDeleteModal(conv);
    });

    actions.appendChild(renameBtn);
    actions.appendChild(deleteBtn);

    item.appendChild(mainBtn);
    item.appendChild(actions);
    els.conversationList.appendChild(item);
  }
}

function updateHeader() {
  const conv = state.activeConversation;
  if (!conv) {
    els.activeChatTitle.textContent = "New Chat";
    els.headerRenameBtn.hidden = true;
    els.clearChatBtn.hidden = true;
    return;
  }

  els.activeChatTitle.textContent = conv.title || "New Chat";
  els.headerRenameBtn.hidden = false;
  els.clearChatBtn.hidden = state.messages.length === 0;
}

function createMessageElement(msg, { isLatestBot = false } = {}) {
  const row = document.createElement("div");
  row.className = `message-row ${msg.role === "user" ? "user" : "bot"}`;

  const avatar = document.createElement("div");
  avatar.className = `message-avatar ${msg.role === "user" ? "user-avatar" : "bot-avatar"}`;
  avatar.setAttribute("aria-hidden", "true");
  avatar.textContent = msg.role === "user" ? "You" : "A";
  if (msg.role === "user") avatar.style.fontSize = "11px";

  const col = document.createElement("div");
  col.className = "message-content-col";

  const meta = document.createElement("div");
  meta.className = "message-meta";
  meta.innerHTML = `
    <span>${msg.role === "user" ? "You" : "Aadhya"}</span>
    ${msg.createdAt ? `<span>· ${escapeHtml(formatTime(msg.createdAt))}</span>` : ""}
  `;

  const bubble = document.createElement("div");
  bubble.className = `message-bubble ${msg.role === "user" ? "user-bubble" : "bot-bubble md-body"}`;

  if (msg.role === "user") {
    if (msg.attachment?.name) {
      const badge = document.createElement("div");
      badge.className = "message-attachment-badge";
      badge.textContent = `📎 ${msg.attachment.name}`;
      bubble.appendChild(badge);
    }
    const textDiv = document.createElement("div");
    textDiv.textContent = msg.content;
    bubble.appendChild(textDiv);
  } else {
    const { html, codeBlocks } = renderMarkdown(msg.content);
    bubble.innerHTML = html;
    bubble.querySelectorAll(".copy-code-btn").forEach((btn) => {
      const idx = Number(btn.dataset.codeIndex);
      btn.addEventListener("click", () => {
        copyToClipboard(codeBlocks[idx] || "", btn, "Copy code");
      });
    });
  }

  col.appendChild(meta);
  col.appendChild(bubble);

  if (msg.role === "model") {
    const actions = document.createElement("div");
    actions.className = "message-actions";

    const copyBtn = document.createElement("button");
    copyBtn.type = "button";
    copyBtn.className = "msg-action-btn";
    copyBtn.textContent = "Copy response";
    copyBtn.addEventListener("click", () => {
      copyToClipboard(msg.content, copyBtn, "Copy response");
    });
    actions.appendChild(copyBtn);

    if (isLatestBot) {
      const regenBtn = document.createElement("button");
      regenBtn.type = "button";
      regenBtn.className = "msg-action-btn regenerate-btn";
      regenBtn.textContent = "↻ Regenerate";
      regenBtn.disabled = state.isProcessing;
      regenBtn.addEventListener("click", handleRegenerate);
      actions.appendChild(regenBtn);
    }

    col.appendChild(actions);
  }

  row.appendChild(avatar);
  row.appendChild(col);
  return row;
}

function renderMessages() {
  if (state.optimisticRow) {
    state.optimisticRow.remove();
    state.optimisticRow = null;
  }

  els.messagesContainer.innerHTML = "";
  const hasMessages = state.messages.length > 0;
  els.welcomeSection.hidden = hasMessages;

  if (!hasMessages) {
    updateHeader();
    return;
  }

  let lastModelIndex = -1;
  for (let i = state.messages.length - 1; i >= 0; i--) {
    if (state.messages[i].role === "model") {
      lastModelIndex = i;
      break;
    }
  }

  state.messages.forEach((msg, idx) => {
    const el = createMessageElement(msg, {
      isLatestBot: idx === lastModelIndex
    });
    els.messagesContainer.appendChild(el);
  });

  updateHeader();
  scrollToBottom();
}

async function refreshConversations() {
  const data = await api.listConversations();
  state.conversations = data.conversations || [];
  renderSidebar();
}

async function selectConversation(id) {
  clearError();
  state.lastFailedRequest = null;
  if (state.optimisticRow) {
    state.optimisticRow.remove();
    state.optimisticRow = null;
  }

  const data = await api.getConversation(id);
  state.activeConversationId = data.conversation.id;
  state.activeConversation = data.conversation;
  state.messages = data.messages || [];
  localStorage.setItem(ACTIVE_CHAT_STORAGE_KEY, state.activeConversationId);

  renderSidebar();
  renderMessages();
}

async function startNewChat() {
  if (state.isProcessing) return;
  clearError();
  state.lastFailedRequest = null;
  clearPendingAttachment();

  const { conversation } = await api.createConversation("New Chat");
  state.activeConversationId = conversation.id;
  state.activeConversation = conversation;
  state.messages = [];
  localStorage.setItem(ACTIVE_CHAT_STORAGE_KEY, conversation.id);

  await refreshConversations();
  renderMessages();
  closeMobileSidebar();
  els.userInput.focus();
}

async function sendChatPayload({ conversationId, message, file, isRetry = false }) {
  if (state.isProcessing) return;

  clearError();

  if (!isRetry) {
    if (state.optimisticRow) {
      state.optimisticRow.remove();
      state.optimisticRow = null;
    }

    els.welcomeSection.hidden = true;
    const optimisticMsg = {
      role: "user",
      content: message || "Please examine the attached file.",
      attachment: file ? { name: file.name } : null,
      createdAt: new Date().toISOString()
    };
    state.optimisticRow = createMessageElement(optimisticMsg);
    els.messagesContainer.appendChild(state.optimisticRow);

    els.userInput.value = "";
    autoResizeTextarea();
    clearPendingAttachment();
  }

  setProcessing(true);

  try {
    const res = await api.sendMessage({
      conversationId,
      message,
      file
    });

    state.lastFailedRequest = null;
    state.activeConversationId = res.conversation.id;
    state.activeConversation = res.conversation;
    localStorage.setItem(ACTIVE_CHAT_STORAGE_KEY, res.conversation.id);

    state.messages.push(res.userMessage, res.assistantMessage);
    renderMessages();
    await refreshConversations();
    return res.assistantMessage?.content || "";
  } catch (err) {
    state.lastFailedRequest = { conversationId, message, file };
    showError(
      err.code === "RATE_LIMIT" ? "Rate Limit Reached" : "Message Failed",
      err.message || "Something went wrong while contacting Aadhya.",
      err.retryable !== false
    );
    return null;
  } finally {
    setProcessing(false);
    if (els.voiceChatOverlay.hidden) els.userInput.focus();
  }
}

async function handleFormSubmit(event) {
  event.preventDefault();
  if (state.isProcessing) return;

  const message = els.userInput.value.trim();
  const file = state.pendingFile;

  if (!message && !file) {
    showError(
      "Empty Message",
      "Please enter a message or attach a supported file before sending.",
      false
    );
    els.userInput.focus();
    return;
  }

  await sendChatPayload({
    conversationId: state.activeConversationId,
    message,
    file,
    isRetry: false
  });
}

async function handleRegenerate() {
  if (state.isProcessing || !state.activeConversationId) return;
  clearError();
  setProcessing(true);

  try {
    const res = await api.regenerateResponse(state.activeConversationId);
    state.activeConversation = res.conversation;

    if (
      state.messages.length > 0 &&
      state.messages[state.messages.length - 1].role === "model"
    ) {
      state.messages.pop();
    }
    state.messages.push(res.assistantMessage);

    renderMessages();
    await refreshConversations();
  } catch (err) {
    showError(
      "Regenerate Failed",
      err.message || "Could not regenerate the response.",
      false
    );
  } finally {
    setProcessing(false);
  }
}

function handleFileSelection() {
  const file = els.fileInput.files?.[0];
  if (!file) return;

  clearError();
  const ext = getFileExtension(file.name);
  const maxBytes = state.maxFileSizeMb * 1024 * 1024;

  if (!SUPPORTED_EXTENSIONS.has(ext)) {
    els.fileInput.value = "";
    showError(
      "Unsupported File",
      `".${ext.replace(".", "") || "unknown"}" files are not supported. Allowed: PDF, JPG, PNG, WEBP, TXT, MD, CSV, JSON, and code files.`,
      false
    );
    return;
  }

  if (file.size > maxBytes) {
    els.fileInput.value = "";
    showError(
      "File Too Large",
      `"${file.name}" (${formatFileSize(file.size)}) exceeds the ${state.maxFileSizeMb} MB limit.`,
      false
    );
    return;
  }

  state.pendingFile = file;
  updateAttachmentUI();
}

/* Modal System */
function closeModal() {
  els.modalOverlay.hidden = true;
  els.modalBody.innerHTML = "";
  els.modalActions.innerHTML = "";
}

function openModal({ title, bodyNode, actions }) {
  els.modalTitle.textContent = title;
  els.modalBody.innerHTML = "";
  els.modalActions.innerHTML = "";
  els.modalBody.appendChild(bodyNode);

  for (const act of actions) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = act.className || "secondary-btn";
    btn.textContent = act.label;
    btn.addEventListener("click", act.onClick);
    els.modalActions.appendChild(btn);
  }

  els.modalOverlay.hidden = false;
}

function openRenameModal(conv) {
  const wrapper = document.createElement("div");
  const input = document.createElement("input");
  input.type = "text";
  input.className = "modal-input";
  input.maxLength = 80;
  input.value = conv.title || "";
  input.placeholder = "Enter conversation title...";
  wrapper.appendChild(input);

  const submitRename = async () => {
    const newTitle = input.value.trim();
    if (!newTitle) return;
    try {
      const res = await api.renameConversation(conv.id, newTitle);
      if (state.activeConversationId === conv.id) {
        state.activeConversation = res.conversation;
        updateHeader();
      }
      await refreshConversations();
      closeModal();
    } catch (err) {
      showError("Rename Failed", err.message, false);
      closeModal();
    }
  };

  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      submitRename();
    }
  });

  openModal({
    title: "Rename Conversation",
    bodyNode: wrapper,
    actions: [
      { label: "Cancel", className: "secondary-btn", onClick: closeModal },
      { label: "Save", className: "primary-btn", onClick: submitRename }
    ]
  });

  setTimeout(() => {
    input.focus();
    input.select();
  }, 20);
}

function openDeleteModal(conv) {
  const p = document.createElement("p");
  p.style.margin = "0";
  p.textContent = `Delete "${conv.title}"? All messages in this conversation will be permanently removed.`;

  openModal({
    title: "Delete Conversation",
    bodyNode: p,
    actions: [
      { label: "Cancel", className: "secondary-btn", onClick: closeModal },
      {
        label: "Delete",
        className: "danger-btn",
        onClick: async () => {
          try {
            await api.deleteConversation(conv.id);
            if (state.activeConversationId === conv.id) {
              localStorage.removeItem(ACTIVE_CHAT_STORAGE_KEY);
              state.activeConversationId = null;
              state.activeConversation = null;
              state.messages = [];
            }
            await refreshConversations();
            if (!state.activeConversationId && state.conversations.length > 0) {
              await selectConversation(state.conversations[0].id);
            } else {
              renderMessages();
            }
            closeModal();
          } catch (err) {
            showError("Delete Failed", err.message, false);
            closeModal();
          }
        }
      }
    ]
  });
}

function openClearChatModal() {
  if (!state.activeConversationId) return;
  const p = document.createElement("p");
  p.style.margin = "0";
  p.textContent = "Clear all messages in the current conversation? The conversation title will remain in your sidebar.";

  openModal({
    title: "Clear Chat",
    bodyNode: p,
    actions: [
      { label: "Cancel", className: "secondary-btn", onClick: closeModal },
      {
        label: "Clear Messages",
        className: "danger-btn",
        onClick: async () => {
          try {
            const res = await api.clearConversation(state.activeConversationId);
            state.activeConversation = res.conversation;
            state.messages = [];
            clearError();
            renderMessages();
            await refreshConversations();
            closeModal();
          } catch (err) {
            showError("Clear Failed", err.message, false);
            closeModal();
          }
        }
      }
    ]
  });
}

function openVoiceInfoModal() {
  const caps = detectVoiceCapabilities();
  const container = document.createElement("div");
  const languages = caps.localeSupport.map((item) =>
    `<li>${item.label}: ${item.ttsVoiceCount ? `${item.ttsVoiceCount} device voice(s) detected` : "No matching device voice detected; browser fallback may be used"}</li>`
  ).join("");
  container.innerHTML = `
    <p style="margin-top:0">Voice features use your browser's built-in speech services. Availability and language quality depend on your browser, operating system and installed voices.</p>
    <ul style="margin:0;padding-left:18px">
      <li>Speech recognition: <strong>${caps.browserSttSupported ? "Available" : "Not supported in this browser"}</strong></li>
      <li>Speech output: <strong>${caps.browserTtsSupported ? "Available" : "Not supported"}</strong></li>
      ${languages}
    </ul>
    <p style="margin-bottom:0">Microphone audio may be processed by your browser's speech provider. Use voice features only when you are comfortable with that.</p>
  `;
  openModal({
    title: "Voice Compatibility",
    bodyNode: container,
    actions: [{ label: "Close", className: "primary-btn", onClick: closeModal }]
  });
}

function stopDictation() {
  if (state.dictationRecognition) {
    try { state.dictationRecognition.abort(); } catch { /* already stopped */ }
    state.dictationRecognition = null;
  }
  els.micInputBtn.classList.remove("recording");
  els.micInputBtn.title = "Speak your message";
  els.micInputBtn.setAttribute("aria-label", "Dictate a message");
}

function startDictation() {
  if (state.isProcessing) return;
  if (state.dictationRecognition) {
    stopDictation();
    return;
  }
  const lang = els.inputLanguageSelect.value || "en-IN";
  let finalTranscript = "";
  const recognition = createSpeechRecognition({
    lang,
    onText: ({ finalText }) => { if (finalText) finalTranscript += `${finalTranscript ? " " : ""}${finalText}`; },
    onError: (error) => {
      if (error === "not-allowed" || error === "service-not-allowed") {
        showError("Microphone Permission", "Allow microphone access in your browser settings, then try again.", false);
      } else if (error !== "no-speech" && error !== "aborted") {
        showError("Voice Input Error", `Speech recognition could not start (${error}).`, false);
      }
    },
    onEnd: () => {
      if (finalTranscript) {
        const existing = els.userInput.value.trim();
        els.userInput.value = `${existing}${existing ? " " : ""}${finalTranscript}`;
        autoResizeTextarea();
        els.userInput.focus();
      }
      state.dictationRecognition = null;
      els.micInputBtn.classList.remove("recording");
      els.micInputBtn.title = "Speak your message";
      els.micInputBtn.setAttribute("aria-label", "Dictate a message");
    }
  });
  if (!recognition) {
    openVoiceInfoModal();
    return;
  }
  state.dictationRecognition = recognition;
  els.micInputBtn.classList.add("recording");
  els.micInputBtn.title = "Listening... click to stop";
  els.micInputBtn.setAttribute("aria-label", "Stop dictation");
  try {
    recognition.start();
  } catch {
    stopDictation();
    showError("Voice Input Unavailable", "The microphone is busy or could not be started. Try again.", false);
  }
}

function closeVoiceChat() {
  if (state.voiceChatRecognition) {
    try { state.voiceChatRecognition.abort(); } catch { /* already stopped */ }
    state.voiceChatRecognition = null;
  }
  stopSpeaking();
  els.voiceChatOverlay.hidden = true;
  els.voiceListenBtn.disabled = false;
  els.voiceListenBtn.classList.remove("recording");
  els.voiceListenBtn.innerHTML = '<span aria-hidden="true">🎙</span> Tap to speak';
  els.voiceChatStatus.textContent = "Voice chat ended.";
}

function openVoiceChat() {
  const caps = detectVoiceCapabilities();
  if (!caps.browserSttSupported) {
    openVoiceInfoModal();
    return;
  }
  els.voiceChatOverlay.hidden = false;
  els.voiceChatStatus.textContent = "Ready when you are. Tap to speak.";
  els.voiceTranscript.textContent = "Your spoken message will appear here.";
  els.voiceListenBtn.disabled = false;
  els.voiceStopBtn.disabled = true;
}

async function handleVoiceChatUtterance(text) {
  const message = text.trim();
  if (!message || state.voiceChatBusy) return;
  state.voiceChatBusy = true;
  els.voiceTranscript.textContent = message;
  els.voiceChatStatus.textContent = "Aadhya is thinking...";
  els.voiceListenBtn.disabled = true;
  try {
    const reply = await sendChatPayload({
      conversationId: state.activeConversationId,
      message,
      file: null
    });
    if (!reply) {
      els.voiceChatStatus.textContent = "I couldn't get a reply. You can try speaking again.";
      return;
    }
    if (els.voiceChatOverlay.hidden) return;
    els.voiceTranscript.textContent = reply;
    els.voiceChatStatus.textContent = "Aadhya is speaking...";
    els.voiceStopBtn.disabled = false;
    const spoken = await speakText(reply, els.voiceLanguageSelect.value);
    els.voiceStopBtn.disabled = true;
    els.voiceChatStatus.textContent = spoken
      ? "Aadhya replied. Tap to speak again."
      : "Reply received. Speech output is unavailable; tap to speak again.";
  } finally {
    state.voiceChatBusy = false;
    if (!els.voiceChatOverlay.hidden) {
      els.voiceListenBtn.disabled = false;
      els.voiceListenBtn.innerHTML = '<span aria-hidden="true">🎙</span> Tap to speak';
      els.voiceStopBtn.disabled = true;
    }
  }
}

function startVoiceChatListening() {
  if (state.voiceChatBusy || state.voiceChatRecognition) return;
  const lang = els.voiceLanguageSelect.value || "en-IN";
  const recognition = createSpeechRecognition({
    lang,
    onText: ({ finalText, interimText }) => {
      if (interimText) els.voiceTranscript.textContent = interimText;
      if (finalText) {
        els.voiceTranscript.textContent = finalText;
        handleVoiceChatUtterance(finalText);
      }
    },
    onError: (error) => {
      if (error === "not-allowed" || error === "service-not-allowed") {
        els.voiceChatStatus.textContent = "Microphone permission denied. Allow access and try again.";
      } else if (error === "no-speech") {
        els.voiceChatStatus.textContent = "No speech detected. Tap to try again.";
      } else if (error !== "aborted") {
        els.voiceChatStatus.textContent = `Voice input error: ${error}.`;
      }
    },
    onEnd: () => {
      state.voiceChatRecognition = null;
      els.voiceListenBtn.classList.remove("recording");
      els.voiceListenBtn.innerHTML = '<span aria-hidden="true">🎙</span> Tap to speak';
      if (!state.voiceChatBusy) els.voiceListenBtn.disabled = false;
      if (!state.voiceChatBusy && els.voiceChatStatus.textContent === "Listening...") {
        els.voiceChatStatus.textContent = "Ready. Tap to speak again.";
      }
    }
  });
  if (!recognition) {
    els.voiceChatStatus.textContent = "Speech recognition is not supported in this browser.";
    return;
  }
  state.voiceChatRecognition = recognition;
  els.voiceListenBtn.classList.add("recording");
  els.voiceListenBtn.disabled = true;
  els.voiceListenBtn.innerHTML = '<span aria-hidden="true">●</span> Listening...';
  els.voiceChatStatus.textContent = "Listening...";
  try {
    recognition.start();
  } catch {
    state.voiceChatRecognition = null;
    els.voiceListenBtn.classList.remove("recording");
    els.voiceListenBtn.disabled = false;
    els.voiceListenBtn.innerHTML = '<span aria-hidden="true">🎙</span> Tap to speak';
    els.voiceChatStatus.textContent = "Could not start the microphone. Try again.";
  }
}

async function initApp() {
  // Check server health
  try {
    const health = await api.getHealth();
    state.maxFileSizeMb = health.maxFileSizeMb || 20;
    state.apiKeyConfigured = Boolean(health.apiKeyConfigured);
    els.maxSizeLabel.textContent = String(state.maxFileSizeMb);

    if (!state.apiKeyConfigured) {
      setStatus("degraded", "API Key Missing");
      els.configWarningText.textContent =
        "GEMINI_API_KEY is not configured in .env on the server. Add your key and restart the backend to enable AI replies.";
      els.configWarningBanner.hidden = false;
    } else {
      setStatus("online", "Online");
    }
  } catch {
    setStatus("offline", "Offline");
    showError(
      "Server Unreachable",
      "Could not connect to the Aadhya AI backend server.",
      false
    );
  }

  // Load saved conversations from SQLite
  try {
    await refreshConversations();
    const savedActiveId = localStorage.getItem(ACTIVE_CHAT_STORAGE_KEY);
    if (
      savedActiveId &&
      state.conversations.some((c) => c.id === savedActiveId)
    ) {
      await selectConversation(savedActiveId);
    } else {
      renderMessages();
    }
  } catch (err) {
    showError("History Load Error", err.message, false);
  }
}

/* Event Bindings */
els.menuToggleBtn.addEventListener("click", toggleSidebar);
els.themeToggleBtn.addEventListener("click", () => {
  applyTheme(document.documentElement.dataset.theme === "dark" ? "light" : "dark");
});
els.closeSidebarBtn.addEventListener("click", closeMobileSidebar);
els.sidebarBackdrop.addEventListener("click", closeMobileSidebar);

els.newChatBtn.addEventListener("click", startNewChat);
els.chatSearchInput.addEventListener("input", (e) => {
  state.searchQuery = e.target.value || "";
  renderSidebar();
});

els.headerRenameBtn.addEventListener("click", () => {
  if (state.activeConversation) openRenameModal(state.activeConversation);
});
els.clearChatBtn.addEventListener("click", openClearChatModal);

els.starterGrid.addEventListener("click", (e) => {
  const card = e.target.closest(".starter-card");
  if (!card || state.isProcessing) return;
  const prompt = card.dataset.prompt || "";
  els.userInput.value = prompt;
  autoResizeTextarea();
  els.userInput.focus();
});

els.fileInput.addEventListener("change", handleFileSelection);
els.removeAttachmentBtn.addEventListener("click", clearPendingAttachment);

els.userInput.addEventListener("input", autoResizeTextarea);
els.userInput.addEventListener("keydown", (e) => {
  if (e.key === "Enter" && !e.shiftKey) {
    e.preventDefault();
    els.chatForm.requestSubmit();
  }
});

els.chatForm.addEventListener("submit", handleFormSubmit);

els.retryBtn.addEventListener("click", () => {
  if (!state.lastFailedRequest || state.isProcessing) return;
  sendChatPayload({ ...state.lastFailedRequest, isRetry: true });
});

els.dismissErrorBtn.addEventListener("click", clearError);
els.voiceInfoBtn.addEventListener("click", openVoiceInfoModal);
els.micInputBtn.addEventListener("click", startDictation);
els.voiceChatBtn.addEventListener("click", openVoiceChat);
els.voiceChatCloseBtn.addEventListener("click", closeVoiceChat);
els.voiceListenBtn.addEventListener("click", startVoiceChatListening);
els.voiceStopBtn.addEventListener("click", stopSpeaking);

els.modalCloseBtn.addEventListener("click", closeModal);
els.modalOverlay.addEventListener("click", (e) => {
  if (e.target === els.modalOverlay) closeModal();
});
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && !els.modalOverlay.hidden) {
    closeModal();
  }
  if (e.key === "Escape" && !els.voiceChatOverlay.hidden) {
    closeVoiceChat();
  }
});

initTheme();
initApp();
