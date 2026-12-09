/**
 * Chat Messages Module (reprex.org)
 *
 * Chain-style layout: AI turns group messages + tool calls
 * with a vertical timeline line and status dots.
 */

import { w2layout } from "/lib/js/w2ui.js";
import { hstyle, pstyle, escapeHtml, escapeAttr } from "/js/utils.js";
import { getChatClient } from "/js/chat-client.js";

// =============================================================================
// STATE
// =============================================================================

const state = {
  streamingElement: null,
  streamingText: "",
  toolCalls: new Map(),
  currentAiTurn: null,
};

// =============================================================================
// HTML TEMPLATES
// =============================================================================

const headerHTML = `
  <div class="header-panel">
    <span class="header-panel-text">Chat</span>
    <div class="header-panel-flex">
      <button id="chat-messages-clear" class="button-icon" title="Clear Chat">
        <i class="fa-solid fa-broom"></i>
      </button>
    </div>
  </div>
`;

const welcomeHTML = `
  <div class="chat-welcome">
    <div class="placeholder">
      <i class="fa-solid fa-comments placeholder-icon"></i>
      <p class="placeholder-text">Ask questions about your data. Type <code>@</code> for packages.</p>
    </div>
  </div>
`;

const mainHTML = `
  <div id="chat-messages">${welcomeHTML}</div>
`;

// =============================================================================
// MARKDOWN RENDERING (marked + DOMPurify)
// =============================================================================

const SANITIZE_CONFIG = {
  ALLOWED_TAGS: [
    "p", "h1", "h2", "h3", "h4", "h5", "h6",
    "strong", "em", "del", "code", "pre",
    "ul", "ol", "li",
    "table", "thead", "tbody", "tr", "th", "td",
    "br", "hr", "a", "blockquote", "img",
    "span", "div", "sub", "sup",
  ],
  ALLOWED_ATTR: ["href", "title", "alt", "src", "class"],
  ALLOW_DATA_ATTR: false,
};

function renderMarkdown(text) {
  if (!text) return "";
  if (typeof marked === "undefined" || typeof DOMPurify === "undefined") {
    return escapeHtml(text).replace(/\n/g, "<br>");
  }
  const rawHtml = marked.parse(text, { breaks: true });
  return DOMPurify.sanitize(rawHtml, SANITIZE_CONFIG);
}

// =============================================================================
// UTILITY FUNCTIONS
// =============================================================================

function getContainer() {
  return document.getElementById("chat-messages");
}

function removeWelcome() {
  const container = getContainer();
  const welcome = container?.querySelector(".chat-welcome");
  if (welcome) welcome.remove();
}

/**
 * Get or create the current AI turn container.
 * All assistant messages and tool calls within a single AI response
 * are grouped inside one ai-turn div with a vertical chain line.
 */
function getOrCreateAiTurn() {
  if (state.currentAiTurn) return state.currentAiTurn;

  const container = getContainer();
  if (!container) return null;

  const turn = document.createElement("div");
  turn.className = "ai-turn";
  container.appendChild(turn);
  state.currentAiTurn = turn;
  return turn;
}

/**
 * Format tool arguments for compact inline display.
 */
function formatToolArgs(args) {
  if (!args) return "";
  const parts = [];
  for (const [key, val] of Object.entries(args)) {
    if (typeof val === "string") {
      let display = val;
      if (key === "code" || key === "command") {
        display = val.split("\n")[0];
      }
      if (display.length > 60) display = display.slice(0, 60) + "\u2026";
      parts.push(
        `<span class="ak">${escapeHtml(key)}:</span> ${escapeHtml(display)}`,
      );
    } else if (typeof val === "boolean" || typeof val === "number") {
      parts.push(`<span class="ak">${escapeHtml(key)}:</span> ${val}`);
    } else if (Array.isArray(val)) {
      parts.push(
        `<span class="ak">${escapeHtml(key)}:</span> [${val.length} items]`,
      );
    }
  }
  return parts.join("&nbsp;&nbsp;");
}

// =============================================================================
// MESSAGE RENDERING
// =============================================================================

/**
 * Add a complete message to the UI
 * @param {string} text - Message text
 * @param {string} role - 'user' | 'assistant' | 'error' | 'system'
 * @param {object} options - Optional settings
 * @param {string} options.icon - FontAwesome icon class for system messages
 * @param {string} options.type - System message type: 'info' | 'warning' | 'success' | 'error'
 * @param {string} options.model - Model name for assistant messages
 */
export function addMessage(text, role, options = {}) {
  const container = getContainer();
  if (!container) return null;

  removeWelcome();

  // --- User message: standalone bubble, closes current AI turn ---
  if (role === "user") {
    state.currentAiTurn = null;

    const turnEl = document.createElement("div");
    turnEl.className = "human-turn";
    const bubbleEl = document.createElement("div");
    bubbleEl.className = "human-bubble";
    bubbleEl.innerHTML = escapeHtml(text);
    turnEl.appendChild(bubbleEl);
    container.appendChild(turnEl);
    container.scrollTop = container.scrollHeight;
    return turnEl;
  }

  // --- System message: standalone centered pill ---
  if (role === "system") {
    const el = document.createElement("div");
    el.className = "system-msg";
    if (options.type) el.classList.add(`system-${options.type}`);

    const ALLOWED_ICONS = new Set([
      "fa-solid fa-info-circle",
      "fa-solid fa-circle-info",
      "fa-solid fa-triangle-exclamation",
      "fa-solid fa-circle-check",
      "fa-solid fa-circle-xmark",
      "fa-solid fa-hand",
      "fa-solid fa-gauge-high",
    ]);
    const icon = ALLOWED_ICONS.has(options.icon)
      ? options.icon
      : "fa-solid fa-info-circle";
    el.innerHTML = `<i class="${icon} system-icon"></i><span>${escapeHtml(text)}</span>`;
    container.appendChild(el);
    container.scrollTop = container.scrollHeight;
    return el;
  }

  // --- Assistant or error: inside an AI turn ---
  const aiTurn = getOrCreateAiTurn();
  const msgEl = document.createElement("div");
  msgEl.className = role === "error" ? "ai-msg error-msg" : "ai-msg";

  const contentEl = document.createElement("div");
  contentEl.className = "message-content";
  contentEl.innerHTML = renderMarkdown(text);
  msgEl.appendChild(contentEl);

  aiTurn.appendChild(msgEl);
  container.scrollTop = container.scrollHeight;
  return msgEl;
}

/**
 * Format model string to a friendly display name
 */
export function formatModelName(modelString) {
  if (!modelString) return null;

  const modelMap = {
    "claude-opus-4-5-20251101": "Opus 4.5",
    "claude-sonnet-4-5-20250929": "Sonnet 4.5",
    "claude-haiku-4-5-20251001": "Haiku 4.5",
    "claude-opus-4-1-20250805": "Opus 4.1",
    "claude-sonnet-4-20250514": "Sonnet 4",
  };

  if (modelMap[modelString]) return modelMap[modelString];

  if (modelString.includes("/")) {
    const modelPart = modelString.split("/").pop();
    return modelPart
      .replace(/-/g, " ")
      .replace(/\b\w/g, (c) => c.toUpperCase());
  }

  return modelString;
}

/**
 * Add a system message with predefined styling
 */
export function addSystemMessage(text, type = "info") {
  const icons = {
    info: "fa-solid fa-circle-info",
    warning: "fa-solid fa-triangle-exclamation",
    success: "fa-solid fa-circle-check",
    error: "fa-solid fa-circle-xmark",
    stopped: "fa-solid fa-hand",
    limit: "fa-solid fa-gauge-high",
  };

  return addMessage(text, "system", {
    icon: icons[type] || icons.info,
    type,
  });
}

// =============================================================================
// STREAMING
// =============================================================================

/**
 * Create a streaming message placeholder inside the current AI turn
 */
export function createStreamingMessage() {
  const container = getContainer();
  if (!container) return null;

  removeWelcome();

  const aiTurn = getOrCreateAiTurn();

  const msgEl = document.createElement("div");
  msgEl.className = "ai-msg streaming";
  msgEl.id = "streaming-message";
  msgEl.innerHTML = '<span class="streaming-cursor"></span>';

  aiTurn.appendChild(msgEl);
  container.scrollTop = container.scrollHeight;

  state.streamingElement = msgEl;
  state.streamingText = "";
  return msgEl;
}

/**
 * Update streaming message with new text
 */
export function updateStreamingMessage(text) {
  if (!state.streamingElement) return;

  state.streamingText = text;
  state.streamingElement.innerHTML =
    escapeHtml(text) + '<span class="streaming-cursor"></span>';

  const container = getContainer();
  if (container) container.scrollTop = container.scrollHeight;
}

/**
 * Finalize streaming message — render markdown, remove cursor
 */
export function finalizeStreamingMessage(text) {
  if (!state.streamingElement) return;

  state.streamingElement.classList.remove("streaming");
  state.streamingElement.id = "";

  const contentEl = document.createElement("div");
  contentEl.className = "message-content";
  contentEl.innerHTML = renderMarkdown(text || state.streamingText);
  state.streamingElement.innerHTML = "";
  state.streamingElement.appendChild(contentEl);

  state.streamingElement = null;
  state.streamingText = "";
}

/**
 * Remove streaming message (e.g., on abort)
 */
export function removeStreamingMessage() {
  if (state.streamingElement) {
    state.streamingElement.remove();
    state.streamingElement = null;
    state.streamingText = "";
  }
}

// =============================================================================
// TOOL CALL CHAIN
// =============================================================================

/**
 * Add a tool call as a compact inline row inside the current AI turn.
 * Shows: [dot] toolName  key: value  key: value
 */
export function addToolCall(toolUseId, toolName, args) {
  const container = getContainer();
  if (!container) return null;

  removeWelcome();

  const aiTurn = getOrCreateAiTurn();

  const el = document.createElement("div");
  el.className = "tool-row";
  el.dataset.toolId = toolUseId;

  el.innerHTML = `
    <span class="tool-dot dot-run"></span>
    <span class="tool-row-label">${escapeHtml(toolName)}</span>
    <span class="tool-row-input">${formatToolArgs(args)}</span>
  `;

  aiTurn.appendChild(el);
  container.scrollTop = container.scrollHeight;

  state.toolCalls.set(toolUseId, {
    element: el,
    toolName,
    args,
    result: null,
    success: null,
  });
  return el;
}

/**
 * Finalize a tool call — just swap the dot color.
 */
export function finalizeToolCall(toolUseId, success, result) {
  const entry = state.toolCalls.get(toolUseId);
  if (!entry) return;

  entry.result = result;
  entry.success = success;

  const dot = entry.element.querySelector(".tool-dot");
  if (dot) {
    dot.classList.remove("dot-run");
    dot.classList.add(success ? "dot-ok" : "dot-err");
  }

  const container = getContainer();
  if (container) container.scrollTop = container.scrollHeight;
}

/**
 * Render an ExitPlanMode review panel inline in the current AI turn.
 * Plan body renders as markdown; caller provides approve/reject callbacks.
 *
 * @param {string} summary - Plan summary markdown
 * @param {object} handlers - { onApprove: () => void, onReject: (feedback|null) => void }
 * @param {AbortSignal} [signal] - Optional signal; aborting auto-rejects
 * @returns {HTMLElement|null}
 */
export function addPlanReview(summary, handlers, signal) {
  const container = getContainer();
  if (!container) return null;

  removeWelcome();
  const aiTurn = getOrCreateAiTurn();

  const el = document.createElement("div");
  el.className = "plan-review";
  el.innerHTML = `
    <div class="plan-review-header">
      <i class="fa-solid fa-clipboard-list"></i>
      <span>Plan ready for review</span>
    </div>
    <div class="plan-review-body">${renderMarkdown(summary || "")}</div>
    <div class="plan-review-actions" data-role="actions">
      <button class="plan-review-btn primary" data-action="approve">Approve &amp; Implement</button>
      <button class="plan-review-btn" data-action="reject">Reject with feedback</button>
    </div>
    <div class="plan-review-feedback" data-role="feedback" style="display:none;">
      <input type="text" class="plan-review-input" placeholder="What should change?" />
      <button class="plan-review-btn primary" data-action="send-feedback">Send</button>
    </div>
  `;

  aiTurn.appendChild(el);
  container.scrollTop = container.scrollHeight;

  const actionsRow = el.querySelector('[data-role="actions"]');
  const feedbackRow = el.querySelector('[data-role="feedback"]');
  const feedbackInput = feedbackRow.querySelector(".plan-review-input");
  const feedbackSubmit = feedbackRow.querySelector('[data-action="send-feedback"]');

  let settled = false;

  function lock(resolutionText) {
    if (settled) return;
    settled = true;
    actionsRow.style.display = "none";
    feedbackRow.style.display = "none";
    el.classList.add("resolved");
    if (resolutionText) {
      const note = document.createElement("div");
      note.className = "plan-review-resolution";
      note.textContent = resolutionText;
      el.appendChild(note);
    }
    if (signal) signal.removeEventListener("abort", onAbort);
  }

  function onAbort() {
    lock("Cancelled");
    handlers.onReject?.(null);
  }

  if (signal) {
    if (signal.aborted) { onAbort(); return el; }
    signal.addEventListener("abort", onAbort, { once: true });
  }

  el.querySelector('[data-action="approve"]').onclick = () => {
    lock("Approved");
    handlers.onApprove?.();
  };

  el.querySelector('[data-action="reject"]').onclick = () => {
    actionsRow.style.display = "none";
    feedbackRow.style.display = "flex";
    feedbackInput.focus();
  };

  const sendFeedback = () => {
    const text = feedbackInput.value.trim() || null;
    lock(text ? `Rejected: ${text}` : "Rejected");
    handlers.onReject?.(text);
  };

  feedbackSubmit.onclick = sendFeedback;
  feedbackInput.onkeydown = (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      sendFeedback();
    }
  };

  return el;
}

/**
 * Get the number of active (running) tool calls
 */
export function getActiveToolCallCount() {
  let count = 0;
  for (const entry of state.toolCalls.values()) {
    if (entry.success === null) count++;
  }
  return count;
}

/**
 * Get total tool call count for current conversation
 */
export function getToolCallCount() {
  return state.toolCalls.size;
}

/**
 * Remove all running tool call entries (e.g., on user stop)
 */
export function removeRunningToolCalls() {
  for (const [id, entry] of state.toolCalls) {
    if (entry.success === null) {
      entry.element.remove();
      state.toolCalls.delete(id);
    }
  }
}

/**
 * Reset tool call state (e.g., on clear)
 */
export function resetToolCallState() {
  for (const entry of state.toolCalls.values()) {
    entry.element.remove();
  }
  state.toolCalls.clear();
}

// =============================================================================
// CLEAR / RESET
// =============================================================================

export function clearMessages() {
  const container = getContainer();
  if (container) {
    container.innerHTML = welcomeHTML;
  }

  state.streamingElement = null;
  state.streamingText = "";
  state.toolCalls.clear();
  state.currentAiTurn = null;
}

export function showWelcome() {
  const container = getContainer();
  if (container && container.children.length === 0) {
    container.innerHTML = welcomeHTML;
  }
}

// =============================================================================
// W2UI LAYOUT
// =============================================================================

export const ChatMessages = new w2layout({
  name: "chatMessages",
  padding: 0,
  panels: [
    {
      type: "top",
      size: 32,
      resizable: false,
      style: hstyle,
      html: headerHTML,
      overflow: "hidden",
    },
    { type: "main", style: pstyle, html: mainHTML, overflow: "hidden" },
  ],
  onRender(event) {
    event.done(() => {
      const clearBtn = document.getElementById("chat-messages-clear");
      if (clearBtn) {
        clearBtn.onclick = () => {
          const chatClient = getChatClient();
          if (chatClient) {
            chatClient.clearMessages();
          }
          clearMessages();
        };
      }
      fixMessageContainerHeight();
    });
  },
  onResize(event) {
    event.done(() => {
      fixMessageContainerHeight();
    });
  },
});

/**
 * Fix the message container height to enable scrolling
 */
function fixMessageContainerHeight() {
  const panel = ChatMessages.get("main");
  if (!panel) return;

  const panelBox = document.querySelector(
    `#layout_chatMessages_panel_main .w2ui-panel-content`,
  );
  if (!panelBox) return;

  const container = document.getElementById("chat-messages");
  if (!container) return;

  container.style.position = "absolute";
  container.style.top = "0";
  container.style.left = "0";
  container.style.right = "0";
  container.style.bottom = "0";
  container.style.overflowY = "auto";
  container.style.overflowX = "hidden";
}

// =============================================================================
// EXPORTS
// =============================================================================

export { state };
