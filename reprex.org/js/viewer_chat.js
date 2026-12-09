import { w2layout } from "/lib/js/w2ui.js";
import { hstyle, pstyle, escapeHtml } from "/js/utils.js";

// Track artifacts
let artifacts = [];
let currentTab = "preview";

// topHTML
const topHTML = `
    <div style="height: 30px; background-color: #f8f9fa; border-bottom: 1px solid #dee2e6; padding: 5px; display: flex; justify-content: space-between; align-items: center;">
        <span style="font-size: 11px; color: #666; text-transform: uppercase; font-weight: 600; padding-left: 5px;">artifacts</span>
    </div>
`;

// Empty state helper
function renderEmptyState(type) {
  const icon = type === "preview" ? "fa-cube" : "fa-code";
  const title = type === "preview" ? "No artifacts yet" : "No code generated";
  const desc =
    type === "preview"
      ? "Code, charts, and other outputs will appear here"
      : "Generated code snippets will appear here";

  return `
        <div class="empty-state" style="
            display: flex;
            flex-direction: column;
            align-items: center;
            justify-content: center;
            height: 300px;
            color: #888;
            text-align: center;
        ">
            <i class="fa ${icon}" style="font-size: 48px; margin-bottom: 16px; color: #ccc;"></i>
            <div style="font-size: 14px; font-weight: 500; margin-bottom: 4px;">${title}</div>
            <div style="font-size: 13px;">${desc}</div>
        </div>
    `;
}

// Main content HTML
const mainHTML = `
    <div id="viewer-chat-container">
        <div id="preview-tab" class="artifact-content active" data-tab="preview">
            ${renderEmptyState("preview")}
        </div>
        <div id="code-tab" class="artifact-content" data-tab="code" style="display: none;">
            ${renderEmptyState("code")}
        </div>
    </div>
`;

// Event delegation for tabs and buttons
document.addEventListener("click", (e) => {
  // Tab switching
  if (e.target.matches(".artifact-tab")) {
    const tabName = e.target.dataset.tab;
    currentTab = tabName;

    // Update tab buttons
    document.querySelectorAll(".artifact-tab").forEach((tab) => {
      tab.classList.toggle("active", tab.dataset.tab === tabName);
    });

    // Update content visibility
    document.querySelectorAll(".artifact-content").forEach((content) => {
      content.style.display =
        content.dataset.tab === tabName ? "block" : "none";
    });

    // Show/hide clear button when artifacts exist
    const clearBtn = document.getElementById("clearArtifactsBtn");
    if (clearBtn && artifacts.length > 0) {
      clearBtn.style.display = "block";
    }
  }

  // Clear button
  if (e.target.id === "clearArtifactsBtn") {
    clearArtifacts();
  }

  // Copy button
  if (
    e.target.id === "copyArtifactBtn" ||
    e.target.closest("#copyArtifactBtn")
  ) {
    copyCurrentArtifact();
  }

  // Insert button
  if (
    e.target.id === "insertArtifactBtn" ||
    e.target.closest("#insertArtifactBtn")
  ) {
    insertToEditor();
  }
});

// Create ViewerChat layout
export const ViewerChat = new w2layout({
  name: "viewer-chat",
  padding: 2,
  panels: [
    {
      type: "top",
      size: 25,
      resizable: false,
      // style: hstyle,
      html: topHTML,
      overflow: "hidden",
    },
    {
      type: "main",
      style: pstyle,
      html: mainHTML,
    },
  ],
});

// Add artifact to viewer
export function addArtifact(artifact) {
  // artifact = { type: 'code'|'html'|'chart', title: string, content: string }
  artifacts.push(artifact);

  const container = document.getElementById("preview-tab");
  if (!container) return;

  // Remove empty state
  const emptyState = container.querySelector(".empty-state");
  if (emptyState) emptyState.remove();

  // Show clear button
  const clearBtn = document.getElementById("clearArtifactsBtn");
  if (clearBtn) clearBtn.style.display = "block";

  const icon =
    artifact.type === "code"
      ? "fa-code"
      : artifact.type === "chart"
        ? "fa-chart-bar"
        : "fa-file-code";

  const artifactEl = document.createElement("div");
  artifactEl.className = "artifact-item";
  artifactEl.dataset.index = artifacts.length - 1;
  artifactEl.style.cssText = `
        background: white;
        border: 1px solid #e0e0e0;
        border-radius: 8px;
        margin-bottom: 12px;
        overflow: hidden;
    `;

  artifactEl.innerHTML = `
        <div style="padding: 12px; border-bottom: 1px solid #e0e0e0; display: flex; align-items: center; justify-content: space-between;">
            <div style="display: flex; align-items: center; gap: 8px;">
                <i class="fa ${icon}" style="color: #666;"></i>
                <span style="font-size: 13px; font-weight: 500;">${escapeHtml(artifact.title)}</span>
            </div>
            <div style="display: flex; gap: 4px;">
                <button id="copyArtifactBtn" style="padding: 4px 8px; border: 1px solid #ddd; background: white; border-radius: 4px; cursor: pointer; font-size: 11px;" title="Copy">
                    <i class="fa fa-copy"></i>
                </button>
                <button id="insertArtifactBtn" style="padding: 4px 8px; border: 1px solid #ddd; background: white; border-radius: 4px; cursor: pointer; font-size: 11px;" title="Insert to Editor">
                    <i class="fa fa-file-import"></i>
                </button>
            </div>
        </div>
        <div style="padding: 12px; font-family: monospace; font-size: 12px; background: #fafafa; max-height: 200px; overflow: auto;">
            <pre style="margin: 0; white-space: pre-wrap;">${escapeHtml(artifact.content)}</pre>
        </div>
    `;

  container.appendChild(artifactEl);
}

// Copy current artifact to clipboard
export function copyCurrentArtifact() {
  if (artifacts.length === 0) return;
  const latest = artifacts[artifacts.length - 1];
  navigator.clipboard.writeText(latest.content);
}

// Insert artifact to editor (triggers custom event)
export function insertToEditor() {
  if (artifacts.length === 0) return;
  const latest = artifacts[artifacts.length - 1];
  document.dispatchEvent(
    new CustomEvent("artifact-insert", {
      detail: { artifact: latest },
    }),
  );
}

// Clear all artifacts
export function clearArtifacts() {
  artifacts = [];

  const previewTab = document.getElementById("preview-tab");
  if (previewTab) {
    previewTab.innerHTML = renderEmptyState("preview");
  }

  const codeTab = document.getElementById("code-tab");
  if (codeTab) {
    codeTab.innerHTML = renderEmptyState("code");
  }

  // Hide clear button
  const clearBtn = document.getElementById("clearArtifactsBtn");
  if (clearBtn) clearBtn.style.display = "none";
}

// Switch to specific tab
export function switchTab(tabName) {
  const tab = document.querySelector(`.artifact-tab[data-tab="${tabName}"]`);
  if (tab) tab.click();
}

// Get all artifacts
export function getArtifacts() {
  return [...artifacts];
}

// Get current tab
export function getCurrentTab() {
  return currentTab;
}

export default ViewerChat;
