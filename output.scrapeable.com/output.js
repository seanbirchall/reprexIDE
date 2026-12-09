/**
 * Output Sandbox (output.scrapeable.com)
 *
 * Isolated output viewer for chat mode.
 * Receives ALL R output: stdout, stderr, errors, plots, widgets, data views.
 * Batches from LLM tool calls are displayed with output always visible
 * and code hidden in a collapsible toggle.
 *
 * Accepts messages from parent (reprex.org):
 *   - batch: Grouped R code execution (from RunR / Bash tools)
 *   - stdout / stderr / error: Standalone output
 *   - render:plot / plot: Plot images
 *   - render:widget / widget / html: HTML widgets
 *   - render:data / view: Data views
 *   - clear: Clear all output
 *   - init: Initialize/ready handshake
 */

// Allowed origins
const ALLOWED_ORIGINS = [
  "__REPREX_ORIGIN__",
  "__REPREX_WWW_ORIGIN__",
  // Development
  "http://127.0.0.1:5001",
];

// State
let parentOrigin = null;

// DOM references
const contentArea = document.getElementById("output-content-area");

// =============================================================================
// UTILITIES
// =============================================================================

function isAllowedOrigin(origin) {
  return ALLOWED_ORIGINS.includes(origin);
}

function sendToParent(message) {
  if (parentOrigin && window.parent !== window) {
    window.parent.postMessage(message, parentOrigin);
  }
}

function truncateOutput(text, maxLines = 50) {
  const lines = text.split("\n");
  if (lines.length <= maxLines) return text;
  return (
    lines.slice(0, maxLines).join("\n") +
    `\n... (${lines.length - maxLines} more lines)`
  );
}

// =============================================================================
// PLACEHOLDER
// =============================================================================

function removePlaceholder() {
  const placeholder = contentArea.querySelector(".placeholder");
  if (placeholder) placeholder.remove();
}

function showPlaceholder() {
  if (contentArea.children.length === 0) {
    contentArea.innerHTML = `
      <div class="placeholder">
        <i class="fa-solid fa-terminal placeholder-icon"></i>
        <p class="placeholder-text">Outputs will appear here.</p>
      </div>
    `;
  }
}

// =============================================================================
// STANDALONE RENDERERS (for non-batch messages)
// =============================================================================

function addToOutput(element, className = "") {
  removePlaceholder();
  const wrapper = document.createElement("div");
  wrapper.className = "output-item" + (className ? " " + className : "");
  wrapper.appendChild(element);
  contentArea.appendChild(wrapper);
  contentArea.scrollTop = contentArea.scrollHeight;
}

function renderStdout(data) {
  const pre = document.createElement("pre");
  pre.textContent = data;
  addToOutput(pre);
}

function renderStderr(data) {
  const pre = document.createElement("pre");
  pre.textContent = data;
  addToOutput(pre);
}

function renderError(message) {
  const pre = document.createElement("pre");
  pre.textContent = message;
  addToOutput(pre, "error");
}

function renderPlot(dataUrl, width, height) {
  const img = document.createElement("img");
  img.src = dataUrl;
  img.alt = "R Plot";
  img.style.width = "100%";
  img.style.height = "auto";
  addToOutput(img, "plot");
  sendToParent({ type: "output:plot:rendered" });
}

function renderWidget(html) {
  const iframe = document.createElement("iframe");
  iframe.sandbox = "allow-scripts allow-popups";
  iframe.referrerPolicy = "strict-origin-when-cross-origin";
  iframe.srcdoc = html;
  addToOutput(iframe, "widget");
  sendToParent({ type: "output:widget:rendered" });
}

function renderData(data, title) {
  const container = document.createElement("div");
  container.className = "data-view";
  if (title) {
    const titleEl = document.createElement("h4");
    titleEl.textContent = title;
    container.appendChild(titleEl);
  }
  const pre = document.createElement("pre");
  pre.textContent =
    typeof data === "string" ? data : JSON.stringify(data, null, 2);
  container.appendChild(pre);
  addToOutput(container, "data");
  sendToParent({ type: "output:data:rendered" });
}

// =============================================================================
// BATCH RENDERER
// =============================================================================

/**
 * Render a batch (grouped R code execution from LLM tool use)
 *
 * DOM structure:
 *   .output-batch
 *   ├── details.batch-code (collapsed by default)
 *   │   ├── summary
 *   │   │   ├── i.code-chevron
 *   │   │   ├── span.code-label "R"
 *   │   │   ├── span.code-duration "(123ms)"
 *   │   │   └── button.code-copy-btn
 *   │   └── pre (the source code)
 *   └── .batch-output (always visible)
 *       ├── pre (stdout text)
 *       ├── pre (stderr text)
 *       ├── .batch-error (if error)
 *       ├── img (plots)
 *       ├── iframe (widgets)
 *       └── .data-view (data views)
 */
function renderBatch(batch) {
  removePlaceholder();

  const container = document.createElement("div");
  container.className = "output-batch";
  container.dataset.batchId = batch.id || "";
  container.dataset.toolUseId = batch.toolUseId || "";

  // --- Exclude toggle button ---
  const excludeBtn = document.createElement("button");
  excludeBtn.className = "batch-exclude-btn";
  excludeBtn.innerHTML = '<i class="fa-solid fa-trash-can"></i>';
  excludeBtn.title = "Exclude from publish";
  excludeBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    const isExcluded = container.classList.toggle("excluded");
    excludeBtn.title = isExcluded ? "Include in publish" : "Exclude from publish";
    sendToParent({
      type: "output:exclude",
      batchId: batch.id || "",
      excluded: isExcluded,
    });
  });
  container.appendChild(excludeBtn);

  // --- Code toggle (collapsed by default) ---
  if (batch.code) {
    const details = document.createElement("details");
    details.className = "batch-code";

    const summary = document.createElement("summary");

    // Chevron
    const chevron = document.createElement("i");
    chevron.className = "fa-solid fa-chevron-right code-chevron";
    summary.appendChild(chevron);

    // Label
    const label = document.createElement("span");
    label.className = "code-label";
    label.textContent = "R";
    summary.appendChild(label);

    // Duration
    if (batch.duration) {
      const duration = document.createElement("span");
      duration.className = "code-duration";
      duration.textContent = `(${batch.duration}ms)`;
      summary.appendChild(duration);
    }

    // Copy button
    const copyBtn = document.createElement("button");
    copyBtn.className = "code-copy-btn";
    copyBtn.innerHTML = '<i class="fa-solid fa-copy"></i> Copy';
    copyBtn.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      // Copy via parent (reprex.org) — Clipboard API doesn't work in cross-origin iframes
      window.parent.postMessage({ type: "clipboard:copy", text: batch.code }, "*");
      copyBtn.innerHTML = '<i class="fa-solid fa-check"></i> Copied';
      copyBtn.classList.add("copied");
      setTimeout(() => {
        copyBtn.innerHTML = '<i class="fa-solid fa-copy"></i> Copy';
        copyBtn.classList.remove("copied");
      }, 2000);
    });
    summary.appendChild(copyBtn);

    details.appendChild(summary);

    // Code content
    const codePre = document.createElement("pre");
    codePre.textContent = batch.code;
    details.appendChild(codePre);

    container.appendChild(details);
  }

  // --- Output section (always visible) ---
  const output = document.createElement("div");
  output.className = "batch-output";

  // Stdout
  if (batch.stdout && batch.stdout.length > 0) {
    const stdoutText = Array.isArray(batch.stdout)
      ? batch.stdout.join("\n")
      : batch.stdout;
    if (stdoutText.trim()) {
      const pre = document.createElement("pre");
      pre.textContent = truncateOutput(stdoutText);
      output.appendChild(pre);
    }
  }

  // Stderr
  if (batch.stderr && batch.stderr.length > 0) {
    const stderrText = Array.isArray(batch.stderr)
      ? batch.stderr.join("\n")
      : batch.stderr;
    if (stderrText.trim()) {
      const pre = document.createElement("pre");
      pre.textContent = truncateOutput(stderrText);
      output.appendChild(pre);
    }
  }

  // Error
  if (batch.error) {
    const errorDiv = document.createElement("div");
    errorDiv.className = "batch-error";
    errorDiv.textContent = batch.error;
    output.appendChild(errorDiv);
  }

  // Visual outputs (plots, widgets, data)
  if (batch.outputs && batch.outputs.length > 0) {
    for (const item of batch.outputs) {
      if (item.type === "plot") {
        const img = document.createElement("img");
        img.src = item.dataUrl;
        img.alt = "R Plot";
        img.style.width = "100%";
        img.style.height = "auto";
        output.appendChild(img);
      } else if (item.type === "widget") {
        const iframe = document.createElement("iframe");
        iframe.sandbox = "allow-scripts allow-popups";
        iframe.referrerPolicy = "strict-origin-when-cross-origin";
        iframe.srcdoc = item.html;
        output.appendChild(iframe);
      } else if (item.type === "data") {
        const dataContainer = document.createElement("div");
        dataContainer.className = "data-view";
        if (item.title) {
          const title = document.createElement("h4");
          title.textContent = item.title;
          dataContainer.appendChild(title);
        }
        const dataPre = document.createElement("pre");
        dataPre.textContent =
          typeof item.data === "string"
            ? item.data
            : JSON.stringify(item.data, null, 2);
        dataContainer.appendChild(dataPre);
        output.appendChild(dataContainer);
      }
    }
  }

  // Only add output section if it has content
  if (output.children.length > 0) {
    container.appendChild(output);
  }

  contentArea.appendChild(container);
  contentArea.scrollTop = contentArea.scrollHeight;

  sendToParent({ type: "output:batch:rendered", batchId: batch.id });
}

// =============================================================================
// CLEAR / RESET
// =============================================================================

function clearOutput() {
  contentArea.innerHTML = "";
  showPlaceholder();
  sendToParent({ type: "output:cleared" });
}

function getOutputItemCount() {
  return contentArea.querySelectorAll(".output-item, .output-batch").length;
}

// =============================================================================
// MESSAGE HANDLER
// =============================================================================

function handleMessage(event) {
  if (!isAllowedOrigin(event.origin)) {
    console.warn("Message from untrusted origin:", event.origin);
    return;
  }

  if (event.source === window.parent) {
    parentOrigin = event.origin;
  }

  const { type, ...data } = event.data;

  switch (type) {
    case "init":
      sendToParent({ type: "output:ready" });
      break;

    case "batch":
      renderBatch(data);
      break;

    case "stdout":
      renderStdout(data.data);
      break;

    case "stderr":
      renderStderr(data.data);
      break;

    case "error":
      renderError(data.message);
      break;

    case "render:plot":
    case "plot":
      renderPlot(data.dataUrl, data.width, data.height);
      break;

    case "render:widget":
    case "widget":
    case "html":
      renderWidget(data.html || data.content);
      break;

    case "render:data":
    case "view":
      renderData(data.data, data.title);
      break;

    case "clear":
      clearOutput();
      break;

    default:
      break;
  }
}

// =============================================================================
// INIT
// =============================================================================

window.addEventListener("message", handleMessage);

if (window.parent !== window) {
  window.parent.postMessage({ type: "output:loaded" }, "*");
}

showPlaceholder();

// Public API
window.output = {
  clearOutput,
  renderStdout,
  renderStderr,
  renderError,
  renderPlot,
  renderWidget,
  renderData,
  renderBatch,
  getItemCount: getOutputItemCount,
};
