// popups.js
// Centralized modal logic for header buttons.
// Self-registers event listeners on import.

import { escapeHtml, escapeAttr, clearProject, getIconForFile, sanitizeNodeText } from "/js/utils.js";
import { getChatClient } from "/js/chat-client.js";
import { getConsoleClient } from "/js/editor_console.js";
import { addMessage, addToolCall, finalizeToolCall, clearMessages } from "/js/chat_main_messages.js";
import { SidebarEditor, nodeToVFSPath } from "/js/editor_sidebar.js";
import { getSession } from "/js/editor-client.js";
import { resetEditor, getSessionContent, getOpenTabIds } from "/js/editor_edit.js";
import { writeFile, syncFiles, deleteDirectory, onWebRReady, setWorkingDirectory } from "/js/editor_console.js";

// =============================================================================
// MODAL SYSTEM
// =============================================================================

const overlay = document.createElement("div");
overlay.className = "modal-overlay hidden";
overlay.innerHTML = `
  <div class="modal">
    <div class="modal-header">
      <span class="modal-title"></span>
      <button class="modal-close">&times;</button>
    </div>
    <div class="modal-body"></div>
  </div>
`;
document.body.appendChild(overlay);

const modalEl = overlay.querySelector(".modal");
const titleEl = overlay.querySelector(".modal-title");
const bodyEl = overlay.querySelector(".modal-body");
const closeBtn = overlay.querySelector(".modal-close");

function openModal(title, bodyHtml, width) {
  titleEl.textContent = title;
  bodyEl.innerHTML = bodyHtml;
  modalEl.style.width = width ? `${width}px` : "";
  overlay.classList.remove("hidden");
  return bodyEl;
}

function closeModal() {
  overlay.classList.add("hidden");
  bodyEl.innerHTML = "";
}

// Close on × button
closeBtn.onclick = closeModal;

// Close on overlay click (not modal itself)
overlay.addEventListener("click", (e) => {
  if (e.target === overlay) closeModal();
});

// =============================================================================
// SAVE PROJECT
// =============================================================================

async function collectProjectData(projectName) {
  // Flush open Ace sessions to VFS first
  for (const tabId of getOpenTabIds()) {
    const content = getSessionContent(tabId);
    if (content !== null) {
      const path = nodeToVFSPath(tabId);
      if (path) {
        const node = SidebarEditor.get(tabId);
        const isBinary = node?.isBinary;
        try {
          await writeFile(path, content, isBinary ? "base64" : "utf8");
        } catch (e) { /* VFS not ready — files will have stale content */ }
      }
    }
  }

  // Read all files from VFS via session sync
  const session = getSession();
  session.projectName = projectName || session.projectName;
  await session.syncFromVFS();

  // Collect chat state
  const chatClient = getChatClient();
  const chatData = {
    messages: chatClient ? chatClient.getMessages() : [],
    model: chatClient ? chatClient.getModel() : "",
  };

  // Collect run history
  const consoleClient = getConsoleClient();
  const runHistory = consoleClient ? consoleClient.getRunHistory() : [];

  return {
    version: 1,
    savedAt: new Date().toISOString(),
    project: {
      id: session.id,
      projectName: session.projectName,
      files: session.files,
      created: session.created,
      modified: session.modified,
    },
    chat: chatData,
    runHistory,
  };
}

async function downloadProjectJson(projectName) {
  const projectData = await collectProjectData(projectName);
  const blob = new Blob([JSON.stringify(projectData, null, 2)], {
    type: "application/json",
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `${projectName || "reprex-project"}-${Date.now()}.json`;
  a.click();
  URL.revokeObjectURL(url);
}

async function saveToCloud(title, appState, { share = false } = {}) {
  const response = await fetch("/api/projects/save", {
    method: "POST",
    credentials: "include",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ title, appState, share }),
  });
  if (!response.ok) {
    const err = await response.json().catch(() => ({}));
    throw new Error(err.error || `Save failed (HTTP ${response.status})`);
  }
  return response.json();
}

function saveProject() {
  const projectNode = SidebarEditor.get("project");
  const currentName = projectNode ? projectNode.text : "Project";

  const body = openModal("Save Project", `
    <div style="margin-bottom: 14px;">
      <label class="modal-label">Project Name</label>
      <input type="text" id="popup-project-name" class="modal-input"
             value="${escapeAttr(currentName)}">
    </div>
    <div id="save-status" class="modal-status"></div>
    <div style="margin-bottom: 16px;">
      <button id="popup-download-json" class="modal-btn-link">
        <i class="fa fa-download" style="margin-right: 4px;"></i>Download as JSON
      </button>
    </div>
    <div class="modal-actions">
      <button id="modal-cancel" class="modal-btn-secondary">Cancel</button>
      <button id="modal-save" class="modal-btn-primary">Save</button>
    </div>
  `, 460);

  body.querySelector("#modal-cancel").onclick = closeModal;

  body.querySelector("#popup-download-json").addEventListener("click", async () => {
    const nameInput = document.getElementById("popup-project-name");
    const name = nameInput?.value.trim() || currentName;
    await downloadProjectJson(name);
  });

  body.querySelector("#modal-save").addEventListener("click", async () => {
    const nameInput = document.getElementById("popup-project-name");
    const name = nameInput?.value.trim() || currentName;
    const statusEl = document.getElementById("save-status");
    const saveBtn = body.querySelector("#modal-save");

    SidebarEditor.set("project", { text: sanitizeNodeText(name) });
    SidebarEditor.refresh();

    try {
      saveBtn.disabled = true;
      if (statusEl) statusEl.textContent = "Saving to cloud...";
      const projectData = await collectProjectData(name);
      await saveToCloud(name, projectData);
      if (statusEl) {
        statusEl.style.color = "#27ae60";
        statusEl.textContent = "Saved to cloud!";
      }
      setTimeout(closeModal, 1000);
    } catch (err) {
      console.error("Cloud save failed:", err);
      if (statusEl) {
        statusEl.style.color = "#e74c3c";
        statusEl.textContent = `Save failed: ${err.message}`;
      }
    } finally {
      saveBtn.disabled = false;
    }
  });
}

// =============================================================================
// NEW PROJECT
// =============================================================================

function newProject() {
  const body = openModal("New Project", `
    <p style="color: #666; margin: 0 0 20px;">Any unsaved changes will be lost. Start a new project?</p>
    <div class="modal-actions">
      <button id="modal-cancel" class="modal-btn-secondary">Cancel</button>
      <button id="modal-confirm" class="modal-btn-primary">Start New</button>
    </div>
  `, 420);

  body.querySelector("#modal-cancel").onclick = closeModal;

  body.querySelector("#modal-confirm").addEventListener("click", async () => {
    closeModal();

    // Delete old project directory from VFS
    const oldProjectName = SidebarEditor.get("project")?.text;
    if (oldProjectName) {
      deleteDirectory(`/home/web_user/${oldProjectName}`).catch(console.warn);
    }

    // Clear project store
    clearProject();

    // Reset sidebar to empty project
    SidebarEditor.nodes = [];
    SidebarEditor.add([
      {
        id: "project",
        text: "Project",
        icon: "fa fa-folder",
        isFolder: true,
        expanded: true,
        collapsible: true,
        nodes: [],
      },
    ]);
    SidebarEditor.refresh();

    // Clear editor
    resetEditor();

    // Clear chat
    const chatClient = getChatClient();
    if (chatClient) {
      chatClient.clearMessages();
    }
    clearMessages();

    // Clear run history
    const consoleClient = getConsoleClient();
    if (consoleClient) {
      consoleClient.clearRunHistory();
    }
  });
}

// =============================================================================
// LOAD PROJECT
// =============================================================================

function timeAgo(unixSeconds) {
  const now = Math.floor(Date.now() / 1000);
  const diff = now - unixSeconds;
  if (diff < 60) return "just now";
  if (diff < 3600) return `${Math.floor(diff / 60)}m ago`;
  if (diff < 86400) return `${Math.floor(diff / 3600)}h ago`;
  if (diff < 604800) return `${Math.floor(diff / 86400)}d ago`;
  const d = new Date(unixSeconds * 1000);
  return d.toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

function renderProjectList(projects, container) {
  if (projects.length === 0) {
    container.innerHTML = `<p style="color: #888; font-size: 13px; text-align: center; padding: 20px 0;">No projects match your filter</p>`;
    return;
  }
  container.innerHTML = "";
  for (const p of projects) {
    const row = document.createElement("div");
    row.className = "project-row";
    const title = p.title || "Untitled";
    const time = p.updated_at ? timeAgo(p.updated_at) : "";
    const badge = p.is_shared ? `<span class="project-badge">shared</span>` : "";
    row.innerHTML = `
      <span class="project-title">${title.replace(/</g, "&lt;")}</span>
      <span class="project-meta">${time} ${badge}</span>
    `;
    row.onclick = async () => {
      closeModal();
      await loadProjectFromUrl(p.id);
    };
    container.appendChild(row);
  }
}

async function fetchAndRenderProjects(body) {
  const listEl = body.querySelector("#project-list");
  const filterInput = body.querySelector("#project-filter");
  let allProjects = [];

  try {
    const res = await fetch("/api/projects/list", { credentials: "include" });
    if (res.status === 401) {
      listEl.innerHTML = `<p style="color: #888; font-size: 13px; text-align: center; padding: 20px 0;">Sign in to view saved projects</p>`;
      return;
    }
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    allProjects = data.projects || [];

    if (allProjects.length === 0) {
      listEl.innerHTML = `<p style="color: #888; font-size: 13px; text-align: center; padding: 20px 0;">No projects saved yet</p>`;
      return;
    }

    renderProjectList(allProjects, listEl);
  } catch (err) {
    listEl.innerHTML = `<p style="color: #cc3333; font-size: 13px; text-align: center; padding: 20px 0;">Failed to load projects</p>`;
    return;
  }

  filterInput.addEventListener("input", () => {
    const q = filterInput.value.toLowerCase();
    const filtered = q
      ? allProjects.filter((p) => (p.title || "").toLowerCase().includes(q))
      : allProjects;
    renderProjectList(filtered, listEl);
  });
}

function loadProject() {
  const body = openModal("Load Project", `
    <div style="margin-bottom: 12px;">
      <input type="text" id="project-filter" class="modal-input" placeholder="Filter projects...">
    </div>
    <div id="project-list" style="max-height: 250px; overflow-y: auto; margin-bottom: 16px; border: 1px solid #eee; border-radius: 6px;">
      <p style="color: #888; font-size: 13px; text-align: center; padding: 20px 0;">Loading...</p>
    </div>
    <div style="border-top: 1px solid #eee; padding-top: 16px;">
      <label class="modal-label">Load from file</label>
      <p style="color: #666; font-size: 12px; margin: 0 0 10px;">
        Select a .json project file exported from reprex.org
      </p>
      <input type="file" id="popup-load-file" class="modal-input" accept=".json">
    </div>
    <div id="load-error" class="modal-error hidden"></div>
    <div class="modal-actions">
      <button id="modal-cancel" class="modal-btn-secondary">Cancel</button>
    </div>
  `, 500);

  body.querySelector("#modal-cancel").onclick = closeModal;
  fetchAndRenderProjects(body);

  const fileInput = body.querySelector("#popup-load-file");
  if (fileInput) {
    fileInput.addEventListener("change", (e) => {
      const file = e.target.files?.[0];
      if (!file) return;

      const reader = new FileReader();
      reader.onload = async (event) => {
        try {
          const data = JSON.parse(event.target.result);
          await restoreProject(data);
          closeModal();
        } catch (err) {
          const errorEl = document.getElementById("load-error");
          if (errorEl) {
            errorEl.textContent = "Invalid project file. Please select a valid .json file.";
            errorEl.classList.remove("hidden");
          }
        }
      };
      reader.readAsText(file);
    });
  }
}

async function restoreProject(data) {
  if (!data.project) return;

  // Clear current state
  clearProject();

  // Rebuild sidebar from session files
  SidebarEditor.nodes = [];
  SidebarEditor.add([
    {
      id: "project",
      text: sanitizeNodeText(data.project.projectName || "Project"),
      icon: "fa fa-folder",
      isFolder: true,
      expanded: true,
      collapsible: true,
      nodes: [],
    },
  ]);

  // Add files back to sidebar (no content — content goes to VFS)
  const restoredProjectName = data.project.projectName || "Project";
  const filesToSync = [];
  if (data.project.files) {
    const projectName = restoredProjectName;
    const targetBase = `/home/web_user/${projectName}`;
    for (const file of data.project.files) {
      // Strip any /home/web_user/<name>/ prefix to get the relative path
      let relativePath = file.path;
      const vfsMatch = relativePath.match(/^\/home\/web_user\/[^/]+\/(.+)$/);
      if (vfsMatch) {
        relativePath = vfsMatch[1];
      } else if (relativePath.startsWith("/")) {
        relativePath = relativePath.slice(1);
      }

      const fileName = relativePath.split("/").pop();
      const isBinary = file.encoding === "base64";

      SidebarEditor.add("project", {
        id: crypto.randomUUID(),
        text: sanitizeNodeText(fileName),
        icon: getIconForFile(fileName),
        isFolder: false,
        isBinary,
      });

      // Queue file for VFS write — always use the target project path
      filesToSync.push({
        path: `${targetBase}/${relativePath}`,
        content: file.content || "",
        encoding: file.encoding || "utf8",
      });
    }
  }

  SidebarEditor.refresh();

  // Write all files to VFS
  if (filesToSync.length > 0) {
    try {
      await syncFiles(filesToSync);
      setWorkingDirectory(`/home/web_user/${restoredProjectName}`);
    } catch (e) {
      // WebR not ready — retry when it is
      console.warn("VFS not ready for project restore, queuing:", e);
      const pending = [...filesToSync];
      onWebRReady(async () => {
        try { await syncFiles(pending); } catch (err) { console.warn(err); }
        setWorkingDirectory(`/home/web_user/${restoredProjectName}`);
      });
    }
  } else {
    // No files to sync, but still set the working directory
    setWorkingDirectory(`/home/web_user/${restoredProjectName}`);
  }

  // Restore chat
  const chatClient = getChatClient();
  if (chatClient && data.chat) {
    chatClient.clearMessages();
    clearMessages();
    if (data.chat.messages) {
      chatClient.setMessages(data.chat.messages);

      // Build a map of tool_call_id → tool result content for finalizing tool calls
      const toolResultMap = new Map();
      for (const msg of data.chat.messages) {
        if (msg.role === "tool" && msg.tool_call_id) {
          toolResultMap.set(msg.tool_call_id, msg.content || "");
        }
      }

      // Render all messages into the DOM (user, assistant text, tool calls)
      for (const msg of data.chat.messages) {
        if (msg.role === "user") {
          addMessage(msg.content, "user");
        } else if (msg.role === "assistant") {
          // Render text content if present
          if (msg.content) {
            addMessage(msg.content, "assistant", { model: msg.model || data.chat.model || "" });
          }
          // Render tool call timeline entries if present
          if (msg.tool_calls && msg.tool_calls.length > 0) {
            for (const tc of msg.tool_calls) {
              let args;
              try {
                args = typeof tc.function.arguments === "string"
                  ? JSON.parse(tc.function.arguments)
                  : tc.function.arguments;
              } catch {
                args = { raw: tc.function.arguments };
              }
              addToolCall(tc.id, tc.function.name, args);

              // Finalize with result if available (tool result was saved in history)
              const resultContent = toolResultMap.get(tc.id);
              if (resultContent !== undefined) {
                const hasError = resultContent.startsWith("ERROR:\n")
                  || resultContent.includes("\nERROR:\n");
                finalizeToolCall(tc.id, !hasError, {
                  stdout: hasError ? "" : resultContent,
                  stderr: "",
                  error: hasError ? resultContent : null,
                  outputs: [],
                });
              } else {
                // No result found — mark as completed (may have been interrupted)
                finalizeToolCall(tc.id, true, {
                  stdout: "(result not available)",
                  stderr: "",
                  error: null,
                  outputs: [],
                });
              }
            }
          }
        }
        // Skip 'tool' role messages — their content was consumed via toolResultMap above
      }
    }
    if (data.chat.model) {
      chatClient.setModel(data.chat.model);
    }
  }

  // Restore run history
  const consoleClient = getConsoleClient();
  if (consoleClient) {
    consoleClient.clearRunHistory();
    if (Array.isArray(data.runHistory)) {
      for (const entry of data.runHistory) {
        consoleClient.runHistory.push(entry);
      }
    }
  }

  // Clear editor
  resetEditor();
}

// =============================================================================
// LOAD PROJECT FROM URL (query param)
// =============================================================================

/**
 * Fetch and load a project by ID from the server
 * Called on page load when ?id=UUID is present
 */
export async function loadProjectFromUrl(projectId) {
  // Validate UUID format
  const uuidRegex =
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  if (!uuidRegex.test(projectId)) {
    console.error("Invalid project ID format:", projectId);
    return;
  }

  const apiUrl = `/api/projects/${encodeURIComponent(projectId)}`;

  try {
    const response = await fetch(apiUrl);
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const data = await response.json();
    await restoreProject(data);
  } catch (err) {
    console.error("Failed to load project from URL:", err);
  }
}

// =============================================================================
// NEW DOMAIN
// =============================================================================

function extractDomain(input) {
  let value = input.trim();
  if (!value) return "";
  // If it looks like a URL, parse out the hostname
  if (/^https?:\/\//i.test(value)) {
    try {
      const url = new URL(value);
      value = url.hostname;
    } catch {
      return "";
    }
  }
  // Strip www. prefix
  value = value.replace(/^www\./i, "");
  // Strip any trailing path/query that wasn't caught (bare domain with path)
  value = value.split("/")[0].split("?")[0].split("#")[0];
  return value.toLowerCase();
}

const DOMAIN_RE = /^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$/i;

function openNewDomain() {
  const body = openModal("New Domain / API Spec", `
    <div style="margin-bottom: 14px;">
      <label class="modal-label">Domain or URL</label>
      <input type="text" id="popup-domain-name" class="modal-input"
             placeholder="e.g. api.example.com or https://api.example.com/docs">
    </div>
    <div style="margin-bottom: 14px;">
      <label class="modal-label">API Specification</label>
      <textarea id="popup-domain-spec" class="modal-input" style="height: 180px;"
                placeholder="Paste code, api docs, links, and describe what you want... &#10;&#10;Some useful things include:&#10; - api / developer pages&#10; - network requests / HAR file (undocumented apis)&#10; - existing packages (any language)"></textarea>
    </div>
    <div id="domain-error" class="modal-error hidden"></div>
    <div id="domain-submit-status" class="modal-status"></div>
    <div class="modal-actions">
      <button id="modal-cancel" class="modal-btn-secondary">Cancel</button>
      <button id="modal-submit" class="modal-btn-primary">Submit</button>
    </div>
  `, 540);

  body.querySelector("#modal-cancel").onclick = closeModal;

  body.querySelector("#modal-submit").addEventListener("click", async () => {
    const nameInput = document.getElementById("popup-domain-name");
    const specInput = document.getElementById("popup-domain-spec");
    const statusEl = document.getElementById("domain-submit-status");
    const errorEl = document.getElementById("domain-error");
    const submitBtn = body.querySelector("#modal-submit");

    const rawDomain = nameInput?.value.trim() || "";
    const spec = specInput?.value.trim() || "";

    // Reset error
    errorEl.classList.add("hidden");

    if (!rawDomain) {
      errorEl.textContent = "Please enter a domain or URL.";
      errorEl.classList.remove("hidden");
      return;
    }

    const domain = extractDomain(rawDomain);

    if (!domain || !DOMAIN_RE.test(domain)) {
      errorEl.textContent = "Could not extract a valid domain. Try e.g. api.example.com or https://api.example.com";
      errorEl.classList.remove("hidden");
      return;
    }

    try {
      submitBtn.disabled = true;
      if (statusEl) {
        statusEl.style.color = "#666";
        statusEl.textContent = "Submitting...";
      }

      const response = await fetch("/api/spec", {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ domain, spec }),
      });

      if (!response.ok) {
        const err = await response.json().catch(() => ({}));
        throw new Error(err.error || `Submit failed (HTTP ${response.status})`);
      }

      if (statusEl) {
        statusEl.style.color = "#27ae60";
        statusEl.textContent = "Submitted!";
      }
      setTimeout(closeModal, 1000);
    } catch (err) {
      console.error("Domain spec submit failed:", err);
      if (statusEl) {
        statusEl.style.color = "#e74c3c";
        statusEl.textContent = `Failed: ${err.message}`;
      }
    } finally {
      submitBtn.disabled = false;
    }
  });
}

// =============================================================================
// SHARE
// =============================================================================

async function openShare() {
  // Show loading state
  const body = openModal("Share Project", `
    <div id="share-content" style="text-align: center; padding: 40px 0;">
      <i class="fa fa-spinner fa-spin" style="font-size: 24px; color: #999;"></i>
      <p style="color: #666; margin-top: 12px;">Saving project...</p>
    </div>
    <div class="modal-actions">
      <button id="modal-close" class="modal-btn-secondary">Close</button>
    </div>
  `, 540);

  body.querySelector("#modal-close").onclick = closeModal;

  try {
    const projectNode = SidebarEditor.get("project");
    const projectName = projectNode ? projectNode.text : "Project";
    const projectData = await collectProjectData(projectName);
    const result = await saveToCloud(projectName, projectData, { share: true });

    const shareLinks = [
      {
        label: "Full App State",
        url: result.links.app,
        description: "Share the complete project and chat state",
      },
    ];
    if (result.links.viewer) {
      shareLinks.push({
        label: "Viewer",
        url: result.links.viewer,
        description: "Share all visuals and plots",
      });
    }
    if (result.links.output) {
      shareLinks.push({
        label: "Output",
        url: result.links.output,
        description: "Share all chat code outputs",
      });
    }

    const linksHtml = shareLinks
      .map(
        (link, i) => `
        <div style="margin-bottom: 14px;">
          <label class="modal-label">${escapeHtml(link.label)}</label>
          <p style="color: #888; font-size: 11px; margin: 0 0 6px;">${escapeHtml(link.description)}</p>
          <div style="display: flex; gap: 6px;">
            <input type="text" id="share-link-${i}" class="modal-input" style="flex: 1; margin-bottom: 0;"
                   value="${escapeAttr(link.url)}" readonly>
            <button class="share-copy-btn modal-btn-secondary" data-target="share-link-${i}"
                    style="white-space: nowrap;">
              <i class="fa-solid fa-copy"></i> Copy
            </button>
          </div>
        </div>
      `,
      )
      .join("");

    const container = document.getElementById("share-content");
    if (container) {
      container.style.textAlign = "";
      container.style.paddingTop = "";
      container.innerHTML = linksHtml;

      // Attach copy handlers
      container.querySelectorAll(".share-copy-btn").forEach((btn) => {
        btn.addEventListener("click", () => {
          const targetId = btn.dataset.target;
          const input = document.getElementById(targetId);
          if (input) {
            navigator.clipboard.writeText(input.value).then(() => {
              const originalHtml = btn.innerHTML;
              btn.innerHTML = '<i class="fa-solid fa-check"></i> Copied!';
              setTimeout(() => { btn.innerHTML = originalHtml; }, 1500);
            });
          }
        });
      });
    }
  } catch (err) {
    console.error("Share failed:", err);
    const container = document.getElementById("share-content");
    if (container) {
      container.innerHTML = `
        <div style="text-align: center; padding: 30px 0;">
          <i class="fa fa-exclamation-triangle" style="font-size: 24px; color: #e74c3c; margin-bottom: 12px;"></i>
          <p style="color: #666;">Failed to save project: ${escapeHtml(err.message)}</p>
          <p style="color: #888; font-size: 12px; margin-top: 8px;">Make sure you are signed in.</p>
        </div>
      `;
    }
  }
}

// =============================================================================
// USER ACCOUNT
// =============================================================================

function openUserAccount() {
  const body = openModal("Account", `
    <div style="text-align: center; padding: 20px 0;">
      <i class="fa fa-user" style="font-size: 32px; color: #999; margin-bottom: 12px;"></i>
      <p style="color: #666;">Account features coming soon.</p>
    </div>
    <div class="modal-actions">
      <button id="modal-close" class="modal-btn-secondary">Close</button>
    </div>
  `, 400);

  body.querySelector("#modal-close").onclick = closeModal;
}

// =============================================================================
// PUBLISH
// =============================================================================

function collectPublishChunks(source) {
  const consoleClient = getConsoleClient();
  if (!consoleClient) return [];

  if (source === "output") {
    // Chat mode: collect completed batches from ChatClient
    const chatClient = getChatClient();
    if (!chatClient) return [];
    const batches = chatClient.getBatches();
    const excluded = consoleClient.getExcludedOutputBatches();
    return batches
      .filter((b) => !excluded.has(b.id) && !excluded.has(String(b.id)))
      .map((b, i) => ({
        type: "output",
        order: i,
        batchId: b.id,
        code: b.code,
        stdout: b.stdout,
        stderr: b.stderr,
        outputs: b.outputs,
        error: b.error,
        duration: b.endTime ? b.endTime - b.startTime : null,
      }));
  }

  if (source === "viewer") {
    // Editor mode: collect viewer items from ConsoleClient
    const items = consoleClient.getViewerItems();
    const excluded = consoleClient.getExcludedViewerItems();
    return items
      .filter((_, i) => !excluded.has(i))
      .map((item, i) => {
        if (item.type === "render:plot") {
          return { type: "viewer", order: i, viewerType: "plot", dataUrl: item.dataUrl, width: item.width, height: item.height };
        } else if (item.type === "render:widget") {
          return { type: "viewer", order: i, viewerType: "widget", html: item.html };
        } else if (item.type === "render:data") {
          return { type: "viewer", order: i, viewerType: "data", data: item.data, title: item.title };
        }
        return null;
      })
      .filter(Boolean);
  }

  return [];
}

async function openPublish(event) {
  const source = event?.detail?.source || "output";
  const projectNode = SidebarEditor.get("project");
  const defaultTitle = projectNode ? projectNode.text : "Untitled";

  const body = openModal("Publish", `
    <div style="margin-bottom: 14px;">
      <label class="modal-label">Title</label>
      <input type="text" id="publish-title" class="modal-input"
             value="${escapeAttr(defaultTitle)}">
    </div>
    <div style="margin-bottom: 14px; display: flex; gap: 8px; align-items: center;">
      <label class="modal-label" style="margin: 0;">Mode</label>
      <button id="publish-mode-snapshot" class="modal-btn-secondary" style="font-size: 12px; padding: 4px 12px; border-radius: 4px; background: #1a73e8; color: #fff; border-color: #1a73e8;">Snapshot</button>
      <button id="publish-mode-live" class="modal-btn-secondary" style="font-size: 12px; padding: 4px 12px; border-radius: 4px;">Live</button>
    </div>
    <div id="publish-chunk-info" style="color: #666; font-size: 12px; margin-bottom: 14px;"></div>
    <div id="publish-status" class="modal-status"></div>
    <div class="modal-actions">
      <button id="modal-cancel" class="modal-btn-secondary">Cancel</button>
      <button id="modal-publish" class="modal-btn-primary">Publish</button>
    </div>
  `, 460);

  // Mode toggle
  let selectedMode = "snapshot";
  const snapshotBtn = body.querySelector("#publish-mode-snapshot");
  const liveBtn = body.querySelector("#publish-mode-live");

  function setMode(mode) {
    selectedMode = mode;
    if (mode === "snapshot") {
      snapshotBtn.style.background = "#1a73e8";
      snapshotBtn.style.color = "#fff";
      snapshotBtn.style.borderColor = "#1a73e8";
      liveBtn.style.background = "";
      liveBtn.style.color = "";
      liveBtn.style.borderColor = "";
    } else {
      liveBtn.style.background = "#34a853";
      liveBtn.style.color = "#fff";
      liveBtn.style.borderColor = "#34a853";
      snapshotBtn.style.background = "";
      snapshotBtn.style.color = "";
      snapshotBtn.style.borderColor = "";
    }
  }
  snapshotBtn.addEventListener("click", () => setMode("snapshot"));
  liveBtn.addEventListener("click", () => setMode("live"));

  const chunks = collectPublishChunks(source);
  const infoEl = body.querySelector("#publish-chunk-info");
  if (infoEl) {
    if (chunks.length === 0) {
      infoEl.textContent = "No output to publish. Run some code first.";
    } else {
      infoEl.textContent = `${chunks.length} chunk${chunks.length !== 1 ? "s" : ""} will be published (source: ${source})`;
    }
  }

  body.querySelector("#modal-cancel").onclick = closeModal;

  body.querySelector("#modal-publish").addEventListener("click", async () => {
    const titleInput = document.getElementById("publish-title");
    const title = titleInput?.value.trim() || defaultTitle;
    const statusEl = document.getElementById("publish-status");
    const publishBtn = body.querySelector("#modal-publish");

    if (chunks.length === 0) {
      if (statusEl) {
        statusEl.style.color = "#e74c3c";
        statusEl.textContent = "Nothing to publish. Run some code first.";
      }
      return;
    }

    try {
      publishBtn.disabled = true;
      if (statusEl) {
        statusEl.style.color = "#666";
        statusEl.textContent = "Saving project...";
      }

      // Auto-save + share the project so the backlink works
      const projectData = await collectProjectData(title);
      const saveResult = await saveToCloud(title, projectData, { share: true });

      if (statusEl) {
        statusEl.textContent = "Publishing...";
      }

      // Include run history for live mode replay
      const consoleClient = getConsoleClient();
      const runHistory = consoleClient ? consoleClient.getRunHistory() : [];

      const response = await fetch("/api/publish", {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title,
          projectId: saveResult.id,
          mode: selectedMode,
          chunks,
          runHistory,
        }),
      });

      if (!response.ok) {
        const err = await response.json().catch(() => ({}));
        throw new Error(err.error || `Publish failed (HTTP ${response.status})`);
      }

      const result = await response.json();
      const publishUrl = result.url || `__PUBLISH_ORIGIN__/${result.id}`;

      // Show success with copy link
      if (statusEl) {
        statusEl.style.color = "";
        statusEl.innerHTML = "";
      }
      const successHtml = `
        <div style="margin-bottom: 14px;">
          <label class="modal-label">Published!</label>
          <div style="display: flex; gap: 6px;">
            <input type="text" id="publish-url" class="modal-input" style="flex: 1; margin-bottom: 0;"
                   value="${escapeAttr(publishUrl)}" readonly>
            <button id="publish-copy" class="modal-btn-secondary" style="white-space: nowrap;">
              <i class="fa-solid fa-copy"></i> Copy
            </button>
          </div>
        </div>
      `;
      body.querySelector(".modal-actions").innerHTML = `
        <button id="modal-close-done" class="modal-btn-primary">Done</button>
      `;
      if (statusEl) {
        statusEl.innerHTML = successHtml;
      }

      document.getElementById("publish-copy")?.addEventListener("click", () => {
        const input = document.getElementById("publish-url");
        if (input) {
          navigator.clipboard.writeText(input.value).then(() => {
            const btn = document.getElementById("publish-copy");
            if (btn) {
              btn.innerHTML = '<i class="fa-solid fa-check"></i> Copied!';
              setTimeout(() => { btn.innerHTML = '<i class="fa-solid fa-copy"></i> Copy'; }, 1500);
            }
          });
        }
      });
      document.getElementById("modal-close-done")?.addEventListener("click", closeModal);
    } catch (err) {
      console.error("Publish failed:", err);
      if (statusEl) {
        statusEl.style.color = "#e74c3c";
        statusEl.textContent = `Failed: ${err.message}`;
      }
    } finally {
      publishBtn.disabled = false;
    }
  });
}

// =============================================================================
// EVENT LISTENERS (self-registering)
// =============================================================================

document.addEventListener("header:save", saveProject);
document.addEventListener("header:newProject", newProject);
document.addEventListener("header:loadProject", loadProject);
document.addEventListener("header:newDomain", openNewDomain);
document.addEventListener("header:share", openShare);
document.addEventListener("header:publish", openPublish);
document.addEventListener("header:user", openUserAccount);
