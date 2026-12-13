export class ApiError extends Error {
  constructor(message, { status = 0, code = "NETWORK_ERROR", retryable = true } = {}) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
    this.retryable = retryable;
  }
}

async function requestJson(url, options = {}) {
  let response;
  try {
    response = await fetch(url, options);
  } catch {
    throw new ApiError(
      "Unable to reach the Aadhya AI server. Please check that the server is running and your network is connected.",
      { status: 0, code: "NETWORK_ERROR", retryable: true }
    );
  }

  let data = null;
  try {
    data = await response.json();
  } catch {
    data = null;
  }

  if (!response.ok) {
    throw new ApiError(
      data?.error || `Request failed with status ${response.status}.`,
      {
        status: response.status,
        code: data?.code || "HTTP_ERROR",
        retryable: data?.retryable ?? response.status >= 500
      }
    );
  }

  return data;
}

export const api = {
  getHealth() {
    return requestJson("/api/health");
  },

  listConversations() {
    return requestJson("/api/conversations");
  },

  createConversation(title = "New Chat") {
    return requestJson("/api/conversations", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ title })
    });
  },

  getConversation(id) {
    return requestJson(`/api/conversations/${encodeURIComponent(id)}`);
  },

  renameConversation(id, title) {
    return requestJson(`/api/conversations/${encodeURIComponent(id)}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ title })
    });
  },

  deleteConversation(id) {
    return requestJson(`/api/conversations/${encodeURIComponent(id)}`, {
      method: "DELETE"
    });
  },

  clearConversation(id) {
    return requestJson(`/api/conversations/${encodeURIComponent(id)}/clear`, {
      method: "POST"
    });
  },

  sendMessage({ conversationId, message, file }) {
    const formData = new FormData();
    if (conversationId) {
      formData.append("conversationId", conversationId);
    }
    formData.append("message", message || "");
    if (file) {
      formData.append("file", file);
    }

    return requestJson("/api/chat", {
      method: "POST",
      body: formData
    });
  },

  regenerateResponse(conversationId) {
    return requestJson(
      `/api/conversations/${encodeURIComponent(conversationId)}/regenerate`,
      { method: "POST" }
    );
  }
};
