/**
 * Chat Input Module (reprex.org)
 *
 * TipTap-based input with:
 * - @ mentions for databases/context
 * - Enter to send (when dropdown not open)
 * - Max iterations control
 * - Model selection
 */

import { w2layout, w2popup } from "/lib/js/w2ui.js";
import { Editor } from "@tiptap/core";
import StarterKit from "@tiptap/starter-kit";
import Mention from "@tiptap/extension-mention";
import Placeholder from "@tiptap/extension-placeholder";
import tippy from "tippy.js";
import { pstyle, escapeHtml, escapeAttr } from "/js/utils.js";
import { getChatClient } from "/js/chat-client.js";
import { getConsoleClient } from "/js/editor_console.js";
import {
  addMessage,
  addSystemMessage,
  addPlanReview,
  removeStreamingMessage,
  removeRunningToolCalls,
  getToolCallCount,
  formatModelName,
} from "/js/chat_main_messages.js";

// =============================================================================
// STATE
// =============================================================================

const state = {
  editor: null,
  editorContent: "",
  isGenerating: false,
  maxIterations: 100,
  model: "", // Selected via OpenRouter model picker
  uploadedFiles: [],
  isMentionOpen: false, // Track if mention dropdown is open
};

// OpenRouter models cache
let openRouterModels = null;
let modelsLastFetched = 0;
const MODELS_CACHE_TTL = 5 * 60 * 1000; // 5 minutes

// =============================================================================
// PACKAGE REGISTRY (for @ mentions — fetched from repo.scrapeable.com)
// =============================================================================

let repoPackages = [];

async function fetchRepoPackages() {
  try {
    const resp = await fetch(
      "https://repo.scrapeable.com/packages/webr/bin/emscripten/contrib/4.5/PACKAGES",
    );
    if (!resp.ok) return;
    const text = await resp.text();
    repoPackages = text
      .split("\n")
      .filter((line) => line.startsWith("Package: "))
      .map((line) => line.slice(9).trim());
  } catch (e) {
    console.warn("Failed to fetch repo packages:", e);
  }
}

// Fire on module load (non-blocking)
fetchRepoPackages();

function getPackageList() {
  return repoPackages;
}


// =============================================================================
// ICONS
// =============================================================================

const ICONS = {
  package: "fa-solid fa-cube",
};

// =============================================================================
// MENTION SUGGESTION (@ mentions)
// =============================================================================

function createMentionSuggestion() {
  return {
    char: "@",

    command: ({ editor, range, props }) => {
      editor
        .chain()
        .focus()
        .insertContentAt(range, [
          {
            type: "mention",
            attrs: { id: props.id, label: props.label, type: props.type },
          },
          { type: "text", text: " " },
        ])
        .run();
    },

    items: ({ query }) => [],

    render: () => {
      let dropdown,
        popup,
        selectedIdx = 0,
        items = [],
        query = "";

      const getItems = () => {
        const q = query.toLowerCase();
        return getPackageList()
          .filter((pkg) => pkg.toLowerCase().includes(q))
          .sort((a, b) => {
            const aStarts = a.toLowerCase().startsWith(q);
            const bStarts = b.toLowerCase().startsWith(q);
            if (aStarts && !bStarts) return -1;
            if (bStarts && !aStarts) return 1;
            return a.localeCompare(b);
          })
          .slice(0, 10)
          .map((pkg) => ({
            id: `pkg:${pkg}`,
            label: pkg,
            kind: "package",
          }));
      };

      const render = () => {
        items = getItems();
        selectedIdx = Math.min(selectedIdx, Math.max(0, items.length - 1));

        let html = '<div class="dropdown-items">';
        if (items.length === 0) {
          html += '<div class="dropdown-empty">No matches</div>';
        } else {
          html += '<div class="dropdown-section">PACKAGES</div>';
          html += items
            .map(
              (item, idx) => `
            <div class="dropdown-item ${idx === selectedIdx ? "active" : ""}" data-idx="${idx}">
              <i class="item-icon ${ICONS[item.kind] || ""} ${escapeAttr(item.kind)}"></i>
              <span class="item-label">${escapeHtml(item.label)}</span>
            </div>
          `,
            )
            .join("");
        }
        html += "</div>";
        html += `<div class="dropdown-footer">
          <span><kbd>↑↓</kbd> nav</span>
          <span><kbd>↵</kbd> select</span>
        </div>`;

        dropdown.innerHTML = html;
        bindEvents();
      };

      const bindEvents = () => {
        dropdown.querySelectorAll(".dropdown-item").forEach((el) => {
          const idx = +el.dataset.idx;
          el.addEventListener("click", () => {
            selectedIdx = idx;
            confirm();
          });
          el.addEventListener("mouseenter", () => {
            selectedIdx = idx;
            updateActive();
          });
        });
      };

      const updateActive = () => {
        dropdown
          .querySelectorAll(".dropdown-item")
          .forEach((el) =>
            el.classList.toggle("active", +el.dataset.idx === selectedIdx),
          );
      };

      const scrollSelectedIntoView = (direction) => {
        const selected = dropdown.querySelector(".dropdown-item.active");
        if (selected) {
          if (direction === "up") {
            const itemsContainer = dropdown.querySelector(".dropdown-items");
            const headerHeight = 28;
            const selectedTop = selected.offsetTop - headerHeight;
            if (itemsContainer.scrollTop > selectedTop) {
              itemsContainer.scrollTop = selectedTop;
            }
          } else {
            selected.scrollIntoView({ block: "nearest" });
          }
        }
      };

      let currentProps;

      const confirm = () => {
        const item = items[selectedIdx];
        if (!item) {
          popup[0].hide();
          return;
        }
        currentProps.command({
          id: item.id,
          label: item.label,
          type: item.kind,
        });
      };

      return {
        onStart: (props) => {
          state.isMentionOpen = true;
          currentProps = props;
          dropdown = document.createElement("div");
          dropdown.className = "mention-dropdown";
          dropdown.addEventListener("mousedown", (e) => e.preventDefault());

          popup = tippy("body", {
            getReferenceClientRect: props.clientRect,
            appendTo: () => document.body,
            content: dropdown,
            showOnCreate: true,
            interactive: true,
            trigger: "manual",
            placement: "top-start",
            offset: [0, 4],
            popperOptions: {
              modifiers: [
                { name: 'flip', enabled: false },
              ],
            },
          });

          query = props.query || "";
          render();
        },

        onUpdate: (props) => {
          currentProps = props;
          query = props.query || "";
          render();
          popup[0].setProps({ getReferenceClientRect: props.clientRect });
        },

        onKeyDown: ({ event }) => {
          if (!popup?.[0]?.state?.isVisible || items.length === 0) {
            return false;
          }
          const key = event.key;
          if (key === "ArrowDown") {
            selectedIdx = Math.min(selectedIdx + 1, items.length - 1);
            render();
            scrollSelectedIntoView("down");
            return true;
          }
          if (key === "ArrowUp") {
            selectedIdx = Math.max(selectedIdx - 1, 0);
            render();
            scrollSelectedIntoView("up");
            return true;
          }
          if (key === "Enter") {
            event.preventDefault();
            confirm();
            return true;
          }
          if (key === "Escape") {
            popup[0].hide();
            return true;
          }
          return false;
        },

        onExit: () => {
          state.isMentionOpen = false;
          popup[0].destroy();
        },
      };
    },
  };
}

// =============================================================================
// CUSTOM MENTION EXTENSION
// =============================================================================

const CustomMention = Mention.extend({
  addAttributes() {
    return {
      id: { default: null },
      label: { default: null },
      type: { default: null },
    };
  },
  renderHTML({ node }) {
    return [
      "span",
      {
        class: `mention ${node.attrs.type || ""}`,
        "data-type": node.attrs.type,
        "data-id": node.attrs.id,
      },
      `@${node.attrs.label}`,
    ];
  },
});

// =============================================================================
// HTML TEMPLATE
// =============================================================================

//<div id="chat-controls-left">
//        <button id="chat-upload-btn" class="chat-btn secondary" title="Upload file">
//          <i class="fa-solid fa-plus"></i>
//        </button>
//        <input type="file" id="chat-file-input" style="display: none;" multiple>
//      </div>

const inputHTML = `
  <div id="chat-input-area">
    <div id="chat-editor" class="tiptap-container"></div>
    <div id="chat-input-controls">
      <div id="chat-controls-left"></div>
      <div id="chat-controls-right">
        <button id="chat-model-btn" class="model-selector-btn" title="Select Model">
          <span id="chat-model-name">Select model...</span>
          <i class="fa-solid fa-chevron-down"></i>
        </button>
        <div id="chat-iterations-control" class="iterations-control" title="Max Tool Iterations">
          <i class="fa-solid fa-repeat"></i>
          <input type="number" id="chat-max-iterations" min="1" max="100000" value="100">
        </div>
        <div id="chat-buttons">
          <button id="chat-stop-btn" class="chat-btn danger" title="Stop Generating" style="display: none;">
            <i class="fa-solid fa-stop"></i>
          </button>
          <button id="chat-send-btn" class="chat-btn primary" title="Enter to Send">
            <i class="fa-solid fa-paper-plane"></i>
          </button>
        </div>
      </div>
    </div>
  </div>
`;

// =============================================================================
// EDITOR INITIALIZATION
// =============================================================================

function initializeEditor() {
  const editorEl = document.getElementById("chat-editor");
  if (!editorEl || state.editor) return;

  state.editor = new Editor({
    element: editorEl,
    extensions: [
      StarterKit.configure({ history: true }),
      Placeholder.configure({
        placeholder:
          "Ask a question... Type @ for packages... Enter to send, shift + enter for new line.",
      }),
      CustomMention.configure({
        HTMLAttributes: { class: "mention" },
        suggestion: createMentionSuggestion(),
      }),
    ],
    editorProps: {
      attributes: { class: "editor" },
      handleKeyDown: (view, event) => {
        // Enter to send (but not if mention dropdown is open or shift is held)
        if (event.key === "Enter" && !event.shiftKey && !state.isMentionOpen) {
          event.preventDefault();
          sendMessage();
          return true;
        }
        return false;
      },
    },
    content: state.editorContent,
    onUpdate: ({ editor }) => {
      state.editorContent = editor.getHTML();
    },
  });

  state.editor.commands.focus();
}

function destroyEditor() {
  if (state.editor) {
    state.editorContent = state.editor.getHTML();
    state.editor.destroy();
    state.editor = null;
  }
}

// =============================================================================
// SEND MESSAGE
// =============================================================================

function extractMentionsFromHTML(html) {
  const mentions = [];
  const parser = new DOMParser();
  const doc = parser.parseFromString(html, "text/html");

  doc.querySelectorAll(".mention").forEach((el) => {
    mentions.push({
      type: el.dataset.type,
      id: el.dataset.id,
      label: el.textContent.replace("@", ""),
    });
  });

  return mentions;
}

/**
 * Load package contexts for @ mentions.
 * For each package: library() it, find its *_context() function, call it.
 * Uses cat() inside capture.output to get raw text (no [1] formatting).
 */
async function loadPackageContexts(packageMentions) {
  const consoleClient = getConsoleClient();
  if (!consoleClient) {
    console.warn("loadPackageContexts: consoleClient not available");
    return [];
  }

  const contexts = [];
  for (const mention of packageMentions) {
    const pkg = mention.label;
    try {
      // 1. Load the package
      console.log(`[pkg-context] Loading library: ${pkg}`);
      const libResult = await consoleClient.evalCapture(
        `library("${pkg}", character.only = TRUE)`,
      );
      console.log(`[pkg-context] library() result:`, libResult);

      // 2. Find and call *_context() function (use cat() for raw output)
      console.log(`[pkg-context] Looking for _context function in ${pkg}`);
      const result = await consoleClient.evalCapture(
        `local({
          ns <- asNamespace("${pkg}")
          fns <- ls(ns)
          ctx_fn <- fns[grepl("_context$", fns)]
          if (length(ctx_fn) == 1) cat(get(ctx_fn, envir = ns)()) else cat("")
        })`,
      );
      console.log(`[pkg-context] _context result:`, result);

      if (result.stdout && result.stdout.trim()) {
        contexts.push(result.stdout.trim());
      }
    } catch (e) {
      console.warn(`[pkg-context] Failed for package ${pkg}:`, e);
    }
  }
  console.log(`[pkg-context] Total contexts collected: ${contexts.length}`);
  return contexts;
}

async function sendMessage() {
  if (!state.editor || state.isGenerating) return;

  const html = state.editor.getHTML();
  const text = state.editor.getText().trim();
  if (!text) return;

  const mentions = extractMentionsFromHTML(html);

  // Add user message to UI
  addMessage(text, "user");

  // Clear editor
  state.editor.commands.clearContent();
  state.editorContent = "";

  // Validate model is selected
  if (!state.model) {
    addMessage(
      "Please select a model first using the model picker.",
      "error",
    );
    return;
  }

  // Set generating state
  setGeneratingState(true);

  // Get chat client (should be initialized by app.js)
  const chatClient = getChatClient();
  if (!chatClient) {
    console.error("ChatClient not initialized");
    addMessage(
      "Error: Chat not initialized. Please refresh the page.",
      "error",
    );
    setGeneratingState(false);
    return;
  }

  // Wire up the max iterations callback for this request
  const originalOnMaxIterationsReached = chatClient.onMaxIterationsReached;
  chatClient.onMaxIterationsReached = (iterations) => {
    removeRunningToolCalls();
    addSystemMessage(
      `Reached maximum of ${iterations} iterations. You can adjust this limit or continue the conversation.`,
      "limit",
    );
    setGeneratingState(false);
    // Restore original callback
    chatClient.onMaxIterationsReached = originalOnMaxIterationsReached;
  };

  // Load package context for any @ package mentions
  let messageForLLM = text;
  const packageMentions = mentions.filter((m) => m.type === "package");
  console.log(`[send] mentions:`, mentions, `package mentions:`, packageMentions);
  if (packageMentions.length > 0) {
    addSystemMessage(
      `Loading context for ${packageMentions.map((m) => m.label).join(", ")}...`,
      "info",
    );
    const contexts = await loadPackageContexts(packageMentions);
    console.log(`[send] contexts loaded:`, contexts.length, contexts);
    if (contexts.length > 0) {
      messageForLLM =
        text +
        "\n\n<package-context>\n" +
        contexts.join("\n\n") +
        "\n</package-context>";
    }
  }
  console.log(`[send] messageForLLM length: ${messageForLLM.length}, has context: ${messageForLLM !== text}`);

  // Send to LLM with max iterations and model
  try {
    await chatClient.send(messageForLLM, {
      mentions,
      maxIterations: state.maxIterations,
      model: state.model,
      files: state.uploadedFiles,
    });
  } finally {
    setGeneratingState(false);
    // Ensure callback is restored even if something goes wrong
    chatClient.onMaxIterationsReached = originalOnMaxIterationsReached;
    // Clear uploaded files after sending
    clearUploadedFiles();
  }
}

function stopGeneration() {
  const chatClient = getChatClient();
  const toolCount = getToolCallCount();

  // Remove any running tool call entries
  removeRunningToolCalls();

  // Remove any streaming message in progress
  removeStreamingMessage();

  if (chatClient) {
    chatClient.stop();
  }

  // Show single system message about stopping
  const stopText =
    toolCount > 0
      ? `Generation stopped by user after ${toolCount} tool call${toolCount !== 1 ? "s" : ""}.`
      : "Generation stopped by user.";

  addSystemMessage(stopText, "stopped");

  setGeneratingState(false);
}

function setGeneratingState(isGenerating) {
  state.isGenerating = isGenerating;

  const stopBtn = document.getElementById("chat-stop-btn");
  const sendBtn = document.getElementById("chat-send-btn");
  const iterationsControl = document.getElementById("chat-iterations-control");

  if (stopBtn) stopBtn.style.display = isGenerating ? "flex" : "none";
  if (sendBtn) sendBtn.style.display = isGenerating ? "none" : "flex";
  if (iterationsControl)
    iterationsControl.style.opacity = isGenerating ? "0.5" : "1";
}

// =============================================================================
// MODEL & ITERATIONS
// =============================================================================

/**
 * Get the current max iterations setting
 */
export function getMaxIterations() {
  return state.maxIterations;
}

/**
 * Set the max iterations
 */
export function setMaxIterations(value) {
  state.maxIterations = Math.max(1, Math.min(100000, value));
  const input = document.getElementById("chat-max-iterations");
  if (input) input.value = state.maxIterations;
}

/**
 * Get the current model
 */
export function getModel() {
  return state.model;
}

/**
 * Set the model
 */
export function setModel(model) {
  state.model = model;

  // Persist to localStorage
  try { localStorage.setItem("reprex_model", model); } catch {}

  // Update button text
  const nameEl = document.getElementById("chat-model-name");
  if (nameEl) {
    nameEl.textContent = formatModelName(model) || model;
  }

  // Update chat client
  const chatClient = getChatClient();
  if (chatClient) {
    chatClient.setModel(model);
  }
}

// =============================================================================
// FILE UPLOAD
// =============================================================================

/**
 * Handle file upload
 */
async function handleFileUpload(files) {
  for (const file of files) {
    state.uploadedFiles.push({
      name: file.name,
      type: file.type,
      size: file.size,
      file: file,
    });
  }

  updateUploadButton();
}

/**
 * Update upload button to show file count
 */
function updateUploadButton() {
  const btn = document.getElementById("chat-upload-btn");
  if (!btn) return;

  const count = state.uploadedFiles.length;
  if (count > 0) {
    btn.innerHTML = `<span class="upload-count">${count}</span>`;
    btn.classList.add("has-files");
  } else {
    btn.innerHTML = '<i class="fa-solid fa-plus"></i>';
    btn.classList.remove("has-files");
  }
}

/**
 * Clear uploaded files
 */
export function clearUploadedFiles() {
  state.uploadedFiles = [];
  updateUploadButton();
}

/**
 * Get uploaded files
 */
export function getUploadedFiles() {
  return [...state.uploadedFiles];
}

// =============================================================================
// MODEL PICKER (OpenRouter)
// =============================================================================

/**
 * Fetch models from OpenRouter API, with caching
 */
async function fetchOpenRouterModels() {
  const now = Date.now();
  if (openRouterModels && now - modelsLastFetched < MODELS_CACHE_TTL) {
    return openRouterModels;
  }

  const h = window.location.hostname;
  const modelsUrl = (h === "127.0.0.1" || h === "localhost")
    ? "http://localhost:8789/api/chat/models"
    : "/api/chat/models";
  const response = await fetch(modelsUrl);
  if (!response.ok) {
    throw new Error(`Failed to fetch models: ${response.status}`);
  }

  const data = await response.json();

  // Filter to only models that support tool calling
  const toolModels = (data.data || []).filter((model) => {
    const params = model.supported_parameters || [];
    return params.includes("tools");
  });

  // Sort by name
  toolModels.sort((a, b) => (a.name || a.id).localeCompare(b.name || b.id));

  openRouterModels = toolModels;
  modelsLastFetched = now;
  return toolModels;
}

/**
 * Format pricing for display (per-token string to $/M tokens)
 */
function formatCost(pricePerToken) {
  if (!pricePerToken || pricePerToken === "0") return "Free";
  const perMillion = parseFloat(pricePerToken) * 1_000_000;
  if (perMillion < 0.01) return "<$0.01/M";
  if (perMillion >= 100) return `$${perMillion.toFixed(0)}/M`;
  return `$${perMillion.toFixed(2)}/M`;
}

/**
 * Open the model picker popup
 */
function openModelPicker() {
  w2popup.open({
    title: "Select Model",
    width: 600,
    height: 500,
    body: `
      <div class="model-picker">
        <div class="model-picker-search">
          <input type="text" id="model-search-input" placeholder="Search models...">
        </div>
        <div id="model-picker-list" class="model-picker-list">
          <div class="model-picker-loading">
            <i class="fa-solid fa-spinner fa-spin"></i>
            <span>Loading models...</span>
          </div>
        </div>
      </div>
    `,
    actions: {
      Cancel() {
        w2popup.close();
      },
    },
    onOpen(event) {
      event.done(() => {
        const searchInput = document.getElementById("model-search-input");
        const listEl = document.getElementById("model-picker-list");

        if (searchInput) searchInput.focus();

        fetchOpenRouterModels()
          .then((models) => {
            renderModelList(models, listEl, "");

            if (searchInput) {
              searchInput.addEventListener("input", (e) => {
                const query = e.target.value.trim().toLowerCase();
                renderModelList(models, listEl, query);
              });
            }
          })
          .catch((err) => {
            listEl.innerHTML = `<div class="model-picker-empty">
              Failed to load models: ${escapeHtml(err.message)}
            </div>`;
          });
      });
    },
  });
}

/**
 * Render filtered model list
 */
function renderModelList(models, container, query) {
  const filtered = query
    ? models.filter((m) => {
        const name = (m.name || m.id).toLowerCase();
        const id = m.id.toLowerCase();
        return name.includes(query) || id.includes(query);
      })
    : models;

  if (filtered.length === 0) {
    container.innerHTML =
      '<div class="model-picker-empty">No models match your search</div>';
    return;
  }

  const html = filtered
    .map((model) => {
      const isSelected = model.id === state.model;
      const inputCost = formatCost(model.pricing?.prompt);
      const outputCost = formatCost(model.pricing?.completion);
      const displayName = escapeHtml(model.name || model.id);

      return `<div class="model-picker-item${isSelected ? " selected" : ""}"
                   data-model-id="${escapeAttr(model.id)}"
                   data-model-name="${escapeAttr(model.name || model.id)}">
        <span class="model-picker-item-name">${displayName}</span>
        <span class="model-picker-item-cost">In: ${inputCost} | Out: ${outputCost}</span>
      </div>`;
    })
    .join("");

  container.innerHTML = html;

  // Bind click events
  container.querySelectorAll(".model-picker-item").forEach((el) => {
    el.addEventListener("click", () => {
      const modelId = el.dataset.modelId;
      const modelName = el.dataset.modelName;
      selectModel(modelId, modelName);
      w2popup.close();
    });
  });

  // Scroll selected into view
  const selectedEl = container.querySelector(".model-picker-item.selected");
  if (selectedEl) {
    selectedEl.scrollIntoView({ block: "center" });
  }
}

/**
 * Select a model and update all state
 */
function selectModel(modelId, modelName) {
  state.model = modelId;

  // Persist to localStorage
  try { localStorage.setItem("reprex_model", modelId); } catch {}

  const nameEl = document.getElementById("chat-model-name");
  if (nameEl) {
    nameEl.textContent = modelName || formatModelName(modelId) || modelId;
  }

  const chatClient = getChatClient();
  if (chatClient) {
    chatClient.setModel(modelId);
  }
}

// =============================================================================
// W2UI LAYOUT
// =============================================================================

export const ChatInput = new w2layout({
  name: "chatInput",
  padding: 0,
  panels: [
    { type: "main", style: pstyle, html: inputHTML, overflow: "hidden" },
  ],
  onRender(event) {
    event.done(() => {
      initializeEditor();

      // Wire up buttons
      const sendBtn = document.getElementById("chat-send-btn");
      const stopBtn = document.getElementById("chat-stop-btn");
      const maxIterationsInput = document.getElementById("chat-max-iterations");
      const modelBtn = document.getElementById("chat-model-btn");
      const uploadBtn = document.getElementById("chat-upload-btn");
      const fileInput = document.getElementById("chat-file-input");

      if (sendBtn) sendBtn.onclick = sendMessage;
      if (stopBtn) stopBtn.onclick = stopGeneration;

      if (maxIterationsInput) {
        maxIterationsInput.value = state.maxIterations;
        maxIterationsInput.onchange = (e) => {
          state.maxIterations = Math.max(
            1,
            Math.min(50, parseInt(e.target.value) || 10),
          );
          e.target.value = state.maxIterations;
        };
      }

      if (modelBtn) {
        modelBtn.onclick = openModelPicker;
      }

      // Restore last-used model from localStorage
      try {
        const savedModel = localStorage.getItem("reprex_model");
        if (savedModel && !state.model) {
          setModel(savedModel);
        }
      } catch {}

      if (uploadBtn && fileInput) {
        uploadBtn.onclick = () => fileInput.click();
        fileInput.onchange = (e) => {
          const files = Array.from(e.target.files || []);
          if (files.length > 0) {
            handleFileUpload(files);
          }
          // Reset input so same file can be selected again
          fileInput.value = "";
        };
      }
    });
  },
  onDestroy() {
    destroyEditor();
  },
});

// =============================================================================
// ASK USER QUESTION (tool-initiated modal overlay)
// =============================================================================

document.addEventListener("chat:askUser", (event) => {
  const { question, options, resolve, signal } = event.detail;

  const inputArea = document.getElementById("chat-input-area");
  if (!inputArea) {
    resolve("(No response — input area not available)");
    return;
  }

  // Create overlay
  const overlay = document.createElement("div");
  overlay.className = "ask-user-overlay";

  let optionsHTML = "";
  if (options.length > 0) {
    optionsHTML = `<div class="ask-user-options">
      ${options.map((opt) => `<button class="ask-user-option">${escapeHtml(opt)}</button>`).join("")}
    </div>`;
  }

  overlay.innerHTML = `
    <div class="ask-user-question">${escapeHtml(question)}</div>
    ${optionsHTML}
    <div class="ask-user-input-row">
      <input type="text" class="ask-user-input" placeholder="Type your answer..." />
      <button class="ask-user-submit chat-btn primary">Send</button>
    </div>
  `;

  inputArea.appendChild(overlay);

  const input = overlay.querySelector(".ask-user-input");
  const submitBtn = overlay.querySelector(".ask-user-submit");

  let settled = false;
  const unhook = wireAbort(signal, () => submit("(Cancelled)"));

  function submit(answer) {
    if (settled) return;
    settled = true;
    unhook();
    overlay.remove();
    resolve(answer || "(No response)");
  }

  // Option buttons
  overlay.querySelectorAll(".ask-user-option").forEach((btn) => {
    btn.onclick = () => submit(btn.textContent);
  });

  // Text input + submit
  submitBtn.onclick = () => submit(input.value.trim());
  input.onkeydown = (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      submit(input.value.trim());
    }
  };

  input.focus();
});

// =============================================================================
// PLAN MODE APPROVAL OVERLAYS (tool-initiated)
//
// EnterPlanMode: user approves/rejects the request to enter plan mode.
// ExitPlanMode:  user approves the plan summary, or rejects with feedback.
//
// Both resolve exactly once. If the ChatClient is stopped while the overlay
// is open, the abort signal (if present) dismisses it and resolves with a
// rejection so the tool promise never leaks.
// =============================================================================

function mountOverlay(inputArea, contents) {
  const overlay = document.createElement("div");
  overlay.className = "ask-user-overlay";
  overlay.innerHTML = contents;
  inputArea.appendChild(overlay);
  return overlay;
}

function wireAbort(signal, onAbort) {
  if (!signal) return () => {};
  if (signal.aborted) {
    onAbort();
    return () => {};
  }
  signal.addEventListener("abort", onAbort, { once: true });
  return () => signal.removeEventListener("abort", onAbort);
}

document.addEventListener("chat:enterPlanMode", (event) => {
  const { reason, resolve, signal } = event.detail;

  const inputArea = document.getElementById("chat-input-area");
  if (!inputArea) {
    resolve(false);
    return;
  }

  const overlay = mountOverlay(
    inputArea,
    `
    <div class="ask-user-question">Enter Plan Mode?</div>
    <div style="font-size:12px;color:var(--text-secondary);max-width:400px;text-align:center;">${escapeHtml(reason || "")}</div>
    <div class="ask-user-options">
      <button class="ask-user-option primary" data-action="approve">Approve</button>
      <button class="ask-user-option" data-action="reject">Reject</button>
    </div>
    `,
  );

  let settled = false;
  const unhook = wireAbort(signal, () => finish(false));

  function finish(approved) {
    if (settled) return;
    settled = true;
    unhook();
    overlay.remove();
    resolve(approved);
  }

  overlay.querySelector('[data-action="approve"]').onclick = () => finish(true);
  overlay.querySelector('[data-action="reject"]').onclick = () => finish(false);
});

// ExitPlanMode: render the full plan inline in the chat messages area so the
// markdown body has real room to breathe. Buttons + optional feedback live in
// the same panel. The input-area overlay isn't used for this — the input area
// is cramped and clips long plans.
document.addEventListener("chat:exitPlanMode", (event) => {
  const { summary, resolve, signal } = event.detail;

  const panel = addPlanReview(
    summary,
    {
      onApprove: () => resolve(true, null),
      onReject: (feedback) => resolve(false, feedback),
    },
    signal,
  );

  if (!panel) {
    resolve(false, null);
  }
});

// =============================================================================
// PUBLIC API
// =============================================================================

export function focusInput() {
  if (state.editor) {
    state.editor.commands.focus();
  }
}

export function clearInput() {
  if (state.editor) {
    state.editor.commands.clearContent();
    state.editorContent = "";
  }
}

/**
 * Check if mention dropdown is currently open
 */
export function isMentionDropdownOpen() {
  return state.isMentionOpen;
}

export { state };
