import { w2layout } from "/lib/js/w2ui.js";
import { getNode, nodeToVFSPath } from "./editor_sidebar.js";
import { executeFromEditor, onWebRReady, getCompletionBridge, writeFile, readFile } from "./editor_console.js";
import { syncBeforeRun } from "./editor-client.js";
import { hstyle, pstyle, tstyle, sanitizeNodeText } from "./utils.js";
import { STATIC_COMPLETIONS, createRCompleter } from "./r-completions.js";
// import { ArgumentHintManager } from "./arg-hint.js"; // disabled
import { RIndentEngine } from "./r-indent-engine.js";
import { PasteReformatter } from "./paste-reformat.js";

// ui components
const uiMain = `
  <div id="editor-file-container" class="container">
    <div id="editor-file-editor" class="container hidden"></div>
    <div id="editor-file-placeholder" class="placeholder">
      <i class="fa fa-code placeholder-icon"></i>
      <p class="placeholder-text">No file selected.</p>
    </div>
  </div>
`;

// Track active tab
let activeTabId = null;

// Per-tab Ace sessions: tabId → { session, engine }
// Each file gets its own EditSession so undo history, cursor, and selections are isolated.
const tabSessions = new Map();

/**
 * Get or create an Ace EditSession for a tab.
 * On first call, creates the session with content + mode and wires up
 * a per-session change handler + indent engine. Subsequent calls return
 * the existing session (preserving undo history, cursor, etc.).
 */
function getOrCreateSession(tabId, content, modePath) {
  if (tabSessions.has(tabId)) {
    return tabSessions.get(tabId);
  }

  const session = ace.createEditSession(content, modePath);
  session.setUseWrapMode(true);
  session.setTabSize(2);
  session.setUseSoftTabs(true);

  // Per-session indent engine
  const engine = new RIndentEngine(session.doc, {
    tabSize: session.getTabSize(),
    useSoftTabs: session.getUseSoftTabs(),
  });

  // Re-apply indent overrides when mode finishes loading (async)
  session.on("changeMode", () => {
    if (window.aceEditor?.session === session) {
      applyRModeOverrides(window.aceEditor);
    }
  });

  const entry = { session, engine };
  tabSessions.set(tabId, entry);
  return entry;
}

// Create Editor layout with tabs
export const Editor = new w2layout({
  name: "editor",
  padding: 2,
  panels: [
    {
      type: "top",
      size: 30,
      resizable: false,
      style: hstyle,
      overflow: "hidden",
      tabs: {
        name: "files",
        reorder: true,
        style: tstyle,
        tabs: [],
        onClick(event) {
          setActiveTab(event.target);
        },
        onClose(event) {
          event.preventDefault();
          handleTabClose(event.target);
        },
        onRefresh(event) {},
      },
    },
    {
      type: "main",
      html: uiMain,
      style: pstyle,
    },
  ],
});

// Add keyboard shortcuts
document.addEventListener("keydown", async (e) => {
  if (!activeTabId || !window.aceEditor || !window.aceEditor.isFocused())
    return;

  // Ctrl+S - Save current file to VFS
  if ((e.ctrlKey || e.metaKey) && e.key === "s") {
    e.preventDefault();
    const path = nodeToVFSPath(activeTabId);
    if (path) {
      const isBinary = activeTabId && getNode(activeTabId)?.isBinary;
      writeFile(path, window.aceEditor.getValue(), isBinary ? "base64" : "utf8")
        .catch((err) => console.warn("Save to VFS failed:", err));
    }
    return;
  }

  // Ctrl+Enter - Run current line or selection
  if ((e.ctrlKey || e.metaKey) && e.key === "Enter" && !e.shiftKey) {
    e.preventDefault();

    const editor = window.aceEditor;
    let codeToRun = editor.getSelectedText();

    if (!codeToRun) {
      const currentRow = editor.getCursorPosition().row;
      codeToRun = editor.session.getLine(currentRow);
      editor.moveCursorTo(currentRow + 1, 0);
    }

    if (codeToRun.trim()) {
      await syncBeforeRun(); // <-- Add this
      executeFromEditor(codeToRun);
    }
  }

  // Ctrl+Shift+Enter - Run entire file
  if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key === "Enter") {
    e.preventDefault();

    const content = getCurrentFileContent();
    if (content && content.trim()) {
      await syncBeforeRun(); // <-- Add this
      executeFromEditor(content);
    }
  }
});

// --- Header Run button ---
document.addEventListener("header:run", async () => {
  if (!activeTabId || !window.aceEditor) return;

  const editor = window.aceEditor;
  const selected = editor.getSelectedText();

  if (selected && selected.trim()) {
    // Run selection
    await syncBeforeRun();
    executeFromEditor(selected);
  } else {
    // Run entire file
    const content = getCurrentFileContent();
    if (content && content.trim()) {
      await syncBeforeRun();
      executeFromEditor(content);
    }
  }
});

// let argHintManager = null; // disabled with arg-hint

// Initialize ace editor once (session config is per-tab, not here)
function initAceEditor() {
  if (!window.aceEditor) {
    // Configure Ace: set base path, disable workers and fix mode file name mismatches
    ace.config.set("basePath", "/lib/js/");
    ace.config.set("useWorker", false);
    ace.config.setModuleUrl("ace/mode/javascript", "/lib/js/mode-js.js");
    ace.config.setModuleUrl("ace/mode/python", "/lib/js/mode-py.js");
    ace.config.setModuleUrl("ace/mode/rmarkdown", "/lib/js/mode-rmd.js");

    window.aceEditor = ace.edit("editor-file-editor");
    window.aceEditor.setFontSize(12);

    // Set up completions (editor-level, shared across sessions)
    setupCompletions(window.aceEditor);

    // Set up paste reformatter (editor-level, reads current indentEngine)
    setupPasteReformat(window.aceEditor);
  }
  return window.aceEditor;
}

// Set up Ace completions system
function setupCompletions(editor) {
  const langTools = ace.require("ace/ext/language_tools");
  if (!langTools) {
    console.warn("language_tools not loaded — completions disabled");
    return;
  }

  // Enable autocomplete
  editor.setOptions({
    enableBasicAutocompletion: true,
    enableSnippets: false,
    enableLiveAutocompletion: true,
  });

  // Start with static completions only (keywords, base R, snippets)
  langTools.setCompleters([]);
  langTools.addCompleter({
    getCompletions(ed, session, pos, prefix, callback) {
      if (!(session.$modeId || "").endsWith("/r")) return callback(null, []);
      if (prefix.length < 1) return callback(null, []);
      const lower = prefix.toLowerCase();
      const filtered = STATIC_COMPLETIONS.filter(
        (c) => (c.caption || c.value || "").toLowerCase().startsWith(lower),
      );
      callback(null, filtered);
    },
  });

  // Trigger characters: $, @, ::, (, [[ (R files only)
  editor.commands.on("afterExec", (e) => {
    if (e.command.name !== "insertstring") return;
    if (!(editor.session.$modeId || "").endsWith("/r")) return;

    const triggers = ["$", "@", "(", "[", ":"];
    if (triggers.includes(e.args)) {
      // Small delay so Ace updates cursor position first
      setTimeout(() => editor.execCommand("startAutocomplete"), 10);
    }
  });

  // Wire up WebR-backed completer + arg hints when R is ready
  onWebRReady(() => {
    const bridge = getCompletionBridge();
    if (!bridge) {
      console.warn("WebR ready but no completion bridge");
      return;
    }

    // Add the WebR-backed completer (alongside the static one)
    langTools.addCompleter(createRCompleter(bridge));

    // Argument hint tooltip disabled — too intrusive
    // let tooltipEl = document.getElementById("arg-hint");
    // if (!tooltipEl) {
    //   tooltipEl = document.createElement("div");
    //   tooltipEl.id = "arg-hint";
    //   document.body.appendChild(tooltipEl);
    // }
    // argHintManager = new ArgumentHintManager(editor, tooltipEl);
    // argHintManager.setCompletionBridge(bridge);
  });
}

// Current tab's indent engine (swapped on tab switch)
let indentEngine = null;

// Set up paste reformatting (editor-level, reads current indentEngine)
function setupPasteReformat(editor) {
  editor.on("paste", (pasteData) => {
    if (!indentEngine) return;
    const modeId = editor.session.$modeId || "";
    if (!modeId.endsWith("/r")) return;
    const pos = editor.getCursorPosition();
    const reformatter = new PasteReformatter(indentEngine);
    pasteData.text = reformatter.reformat(
      pasteData.text,
      pos.row,
      pos.column,
    );
  });
}

// Override Ace R mode's indent/outdent with our engine
function applyRModeOverrides(editor) {
  if (!indentEngine) return;
  const modeId = editor.session.$modeId || "";
  if (!modeId.endsWith("/r")) return;
  const mode = editor.session.$mode;
  if (!mode) return;

  const engine = indentEngine;

  // Auto-indent on Enter
  mode.getNextLineIndent = function (state, line, tab) {
    const row = editor.getCursorPosition().row;
    return engine.getIndentForRow(row, state);
  };

  // Check if we should auto-outdent after typing a bracket
  mode.checkOutdent = function (state, line, input) {
    return /^\s*[\}\)\]\{]/.test(line + input);
  };

  // Perform the auto-outdent
  mode.autoOutdent = function (state, doc, row) {
    const trimmed = doc.getLine(row).trimStart();
    let indent = null;

    if (/^[\}\)\]]/.test(trimmed)) {
      indent = engine.getDedentForClosingBracket(row);
    } else if (/^\{/.test(trimmed)) {
      indent = engine.getDedentForOpenBrace(row);
    }

    if (indent !== null) {
      const currentLine = doc.getLine(row);
      const currentIndent = currentLine.match(/^\s*/)[0];
      if (currentIndent !== indent) {
        doc.replace(
          {
            start: { row, column: 0 },
            end: { row, column: currentIndent.length },
          },
          indent,
        );
      }
    }
  };
}

// Get file extension and set appropriate ace mode
function getAceMode(fileName) {
  const ext = fileName.split(".").pop().toLowerCase();
  const modeMap = {
    js: "javascript",
    jsx: "jsx",
    ts: "typescript",
    tsx: "tsx",
    html: "html",
    css: "css",
    scss: "scss",
    json: "json",
    xml: "xml",
    py: "python",
    r: "r",
    rmd: "rmarkdown",
    sql: "sql",
    md: "markdown",
    yaml: "yaml",
    yml: "yaml",
    sh: "sh",
    bash: "sh",
    txt: "text",
  };
  return `ace/mode/${modeMap[ext] || "text"}`;
}

// Open a file in the editor
export async function openFile(node) {
  const tabs = Editor.panels[0].tabs;

  let existingTab = tabs.get(node.id);

  if (!existingTab) {
    tabs.add({
      id: node.id,
      text: sanitizeNodeText(node.text),
      closable: true,
    });
  }

  await setActiveTab(node.id);
  tabs.refresh();
}

// Set active tab and swap to its session
async function setActiveTab(tabId) {
  if (!tabId) return;

  const tabs = Editor.panels[0].tabs;
  activeTabId = tabId;

  tabs.select(tabId);

  const editorEl = document.getElementById("editor-file-editor");
  const placeholder = document.getElementById("editor-file-placeholder");

  if (editorEl) {
    editorEl.classList.remove("hidden");
  }
  if (placeholder) {
    placeholder.classList.add("hidden");
  }

  const editor = initAceEditor();

  const node = getNode(tabId);
  if (node) {
    if (tabSessions.has(tabId)) {
      // Existing session — just swap to it
      const { session, engine } = tabSessions.get(tabId);
      editor.setSession(session);
      indentEngine = engine;
      applyRModeOverrides(editor);
    } else {
      // First open — read content from WebR VFS
      let content = "";
      try {
        const path = nodeToVFSPath(tabId);
        if (path) {
          const isBinary = node.isBinary;
          content = await readFile(path, isBinary ? "base64" : "utf8");
        }
      } catch (e) {
        // VFS not ready or file doesn't exist yet — start empty
      }

      const { session, engine } = getOrCreateSession(
        tabId,
        content,
        getAceMode(node.text),
      );

      editor.setSession(session);
      indentEngine = engine;
      applyRModeOverrides(editor);
    }
  }
}

// Handle tab close — flush content to VFS before closing
async function handleTabClose(tabId, { skipVFSWrite = false } = {}) {
  const tabs = Editor.panels[0].tabs;

  // Write content to VFS before closing (skip if file is being deleted)
  if (!skipVFSWrite && activeTabId === tabId && window.aceEditor) {
    try {
      const path = nodeToVFSPath(tabId);
      if (path) {
        const node = getNode(tabId);
        const isBinary = node?.isBinary;
        await writeFile(path, window.aceEditor.getValue(), isBinary ? "base64" : "utf8");
      }
    } catch (e) {
      console.warn("Could not save to VFS on tab close:", e);
    }
  }

  tabs.remove(tabId);
  tabSessions.delete(tabId);

  const remainingTabs = tabs.tabs;

  if (remainingTabs.length > 0) {
    let nextTab = remainingTabs[0].id;
    await setActiveTab(nextTab);
  } else {
    activeTabId = null;
    indentEngine = null;
    const editorEl = document.getElementById("editor-file-editor");
    const placeholder = document.getElementById("editor-file-placeholder");

    if (editorEl) {
      editorEl.classList.add("hidden");
    }
    if (placeholder) {
      placeholder.classList.remove("hidden");
    }

    // Detach the closed tab's session so it gets garbage collected
    if (window.aceEditor) {
      window.aceEditor.setSession(ace.createEditSession("", "ace/mode/text"));
    }
  }

  tabs.refresh();
}

// Export function to close a specific tab
export async function closeTab(nodeId, { skipVFSWrite = false } = {}) {
  const tabs = Editor.panels[0].tabs;
  if (tabs.get(nodeId)) {
    await handleTabClose(nodeId, { skipVFSWrite });
  }
}

// Export function to get current file content (from Ace session)
export function getCurrentFileContent() {
  if (activeTabId && window.aceEditor) {
    return window.aceEditor.getValue();
  }
  return "";
}

// Export function to update current file content
export function updateCurrentFileContent(content) {
  if (activeTabId && window.aceEditor) {
    window.aceEditor.setValue(content, -1);
  }
}

// Export function to update node content (called after R creates/modifies files)
export function updateNodeContent(nodeId, content) {
  const entry = tabSessions.get(nodeId);
  if (entry) {
    // Skip if content is already identical (avoid cursor reset)
    if (entry.session.getValue() === content) return;

    // Preserve cursor position and scroll across setValue
    const cursor = entry.session.selection.getCursor();
    const scrollTop = entry.session.getScrollTop();
    entry.session.setValue(content, -1);
    entry.session.selection.moveCursorToPosition(cursor);
    entry.session.selection.clearSelection();
    entry.session.setScrollTop(scrollTop);
  }
}

// Export function to get content from a specific tab's Ace session (or null if not open)
export function getSessionContent(nodeId) {
  const entry = tabSessions.get(nodeId);
  return entry ? entry.session.getValue() : null;
}

// Export function to get all open tab IDs
export function getOpenTabIds() {
  return [...tabSessions.keys()];
}

// Export function to get all open files
export function getOpenFiles() {
  const result = {};
  const tabs = Editor.panels[0].tabs.tabs;
  tabs.forEach((tab) => {
    const node = getNode(tab.id);
    if (node) {
      const entry = tabSessions.get(tab.id);
      result[tab.id] = {
        name: node.text,
        content: entry ? entry.session.getValue() : "",
      };
    }
  });
  return result;
}

// Reset editor to initial empty state (no tabs, placeholder visible)
export function resetEditor() {
  const tabs = Editor.panels[0]?.tabs;
  if (tabs) {
    const tabIds = tabs.tabs.map((t) => t.id);
    tabIds.forEach((id) => tabs.remove(id));
    tabs.refresh();
  }

  activeTabId = null;
  tabSessions.clear();
  indentEngine = null;

  const editorEl = document.getElementById("editor-file-editor");
  const placeholder = document.getElementById("editor-file-placeholder");

  if (editorEl) {
    editorEl.classList.add("hidden");
  }
  if (placeholder) {
    placeholder.classList.remove("hidden");
  }

  if (window.aceEditor) {
    window.aceEditor.setValue("", -1);
    window.aceEditor.session.setMode("ace/mode/text");
  }
}

// Export function to rename tab
export function renameTab(nodeId, newName) {
  const tabs = Editor.panels[0].tabs;
  if (tabs.get(nodeId)) {
    tabs.set(nodeId, { text: sanitizeNodeText(newName) });

    if (activeTabId === nodeId) {
      const editor = window.aceEditor;
      if (editor) {
        editor.session.setMode(getAceMode(newName));
        applyRModeOverrides(editor);
      }
    }

    tabs.refresh();
  }
}
