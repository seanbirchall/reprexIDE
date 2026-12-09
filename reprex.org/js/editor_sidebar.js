import { w2sidebar } from "/lib/js/w2ui.js";
import {
  openFile,
  renameTab,
  closeTab,
  getSessionContent,
} from "./editor_edit.js";
import { getIconForFile, sanitizeNodeText } from "./utils.js";
import { writeFile, readFile, deleteFile, deleteDirectory, createDirectory, renamePath, queueVFSOp, setWorkingDirectory } from "./editor_console.js";

// Recursively close all file tabs inside a folder node
function closeDescendantTabs(node, { skipVFSWrite = false } = {}) {
  if (!node?.nodes) return;
  for (const child of node.nodes) {
    if (child.isFolder) {
      closeDescendantTabs(child, { skipVFSWrite });
    } else {
      closeTab(child.id, { skipVFSWrite });
    }
  }
}

// topHTML
const topHTML = `
  <div class="header-panel">
  <span class="header-panel-text">files</span>
    <div class="header-panel-flex">
      <button id="editor-sidebar-file" class="button-icon" title="Add New File">
        <i class="fa-solid fa-file"></i>
      </button>
      <button id="editor-sidebar-folder" class="button-icon" title="Add New Folder">
        <i class="fa-solid fa-folder"></i>
      </button>
      <button id="editor-sidebar-tree" class="button-icon" title="Copy Project Tree">
        <i class="fa-solid fa-tree"></i>
      </button>
      <button id="editor-sidebar-copy" class="button-icon" title="Copy Project Files">
        <i class="fa-solid fa-copy"></i>
      </button>
    </div>
  </div>
`;

// Helper functions
export function parseNodes(nodes) {
  let result = [];
  if (!nodes) return result;

  nodes.forEach((node) => {
    const nodeInfo = {
      id: node.id,
      text: node.text,
      icon: node.icon,
      expanded: node.expanded || false,
      selected: node.selected || false,
      collapsible: node.collapsible || false,
    };

    if (node.nodes && node.nodes.length > 0) {
      nodeInfo.nodes = parseNodes(node.nodes);
    }

    result.push(nodeInfo);
  });
  return result;
}

export function findNodeAbove(sidebar, targetId) {
  let result = null;
  let found = false;

  function traverse(nodes, parent) {
    if (!nodes || found) return;

    for (let i = 0; i < nodes.length; i++) {
      if (nodes[i].id === targetId) {
        found = true;
        result = i > 0 ? nodes[i - 1].id : parent ? parent.id : null;
        return;
      }

      if (nodes[i].nodes) {
        traverse(nodes[i].nodes, nodes[i]);
      }

      if (found) return;
    }
  }

  traverse(sidebar.nodes, null);
  return result;
}


/**
 * Find the parent node ID of a given node.
 * Returns null if nodeId is the root or not found.
 */
export function findParentId(sidebar, nodeId) {
  function search(nodes, parentId) {
    for (const node of nodes || []) {
      if (node.id === nodeId) return parentId;
      if (node.nodes) {
        const found = search(node.nodes, node.id);
        if (found !== null) return found;
      }
    }
    return null;
  }
  return search(sidebar.nodes, null);
}

/**
 * Check if a parent node already has a child with the given name.
 * Matches against isFolder when provided (so a file and folder can share a name — unlikely but valid in VFS).
 */
export function siblingHasName(sidebar, parentId, name, isFolder = null) {
  const parent = sidebar.get(parentId);
  if (!parent?.nodes) return false;
  return parent.nodes.some(
    (n) =>
      n.text === name && (isFolder === null || !!n.isFolder === !!isFolder),
  );
}

/**
 * Generate a unique name among siblings of parentId.
 * "script.R" → "script-1.R" → "script-2.R" ...
 * "Folder"   → "Folder-1"   → "Folder-2"   ...
 */
export function uniqueName(sidebar, parentId, baseName, isFolder = false) {
  if (!siblingHasName(sidebar, parentId, baseName, isFolder)) return baseName;

  const dotIdx = isFolder ? -1 : baseName.lastIndexOf(".");
  const stem = dotIdx > 0 ? baseName.slice(0, dotIdx) : baseName;
  const ext = dotIdx > 0 ? baseName.slice(dotIdx) : "";

  let i = 1;
  while (true) {
    const candidate = `${stem}-${i}${ext}`;
    if (!siblingHasName(sidebar, parentId, candidate, isFolder)) return candidate;
    i++;
  }
}

// Sample nodes
let Project = [
  {
    id: "project",
    text: "Project",
    icon: "fa fa-folder",
    isFolder: true,
    expanded: true,
    collapsible: true,
    nodes: [],
  },
];

// Track interaction type
let lastInteractionWasMouse = false;

document.addEventListener(
  "mousedown",
  function () {
    lastInteractionWasMouse = true;
  },
  true,
);

document.addEventListener(
  "keydown",
  function (e) {
    if (
      e.key === "ArrowUp" ||
      e.key === "ArrowDown" ||
      e.key === "ArrowLeft" ||
      e.key === "ArrowRight" ||
      e.key === "Enter" ||
      e.key === " " ||
      e.key === "Tab"
    ) {
      lastInteractionWasMouse = false;
    }
  },
  true,
);

// Export function to get node by id
export function getNode(nodeId) {
  if (!SidebarEditor) return null;
  return SidebarEditor.get(nodeId);
}

/**
 * Resolve a sidebar node ID to its full WebR VFS path.
 * Traverses the sidebar tree from root to find the node,
 * building the path as: /home/web_user/{projectName}/{folders...}/{file}
 */
export function nodeToVFSPath(nodeId) {
  if (!SidebarEditor) return null;
  const projectNode = SidebarEditor.get("project");
  if (!projectNode) return null;

  const basePath = `/home/web_user/${projectNode.text}`;
  if (nodeId === "project") return basePath;

  // Depth-first search through the tree to find the node and build path
  function findPath(nodes, prefix) {
    for (const node of nodes || []) {
      const fullPath = `${prefix}/${node.text}`;
      if (node.id === nodeId) return fullPath;
      if (node.nodes) {
        const found = findPath(node.nodes, fullPath);
        if (found) return found;
      }
    }
    return null;
  }

  return findPath(projectNode.nodes, basePath);
}

// Create and export Sidebar
export const SidebarEditor = new w2sidebar({
  name: "sidebar",
  editable: true,
  reorder: true,
  topHTML: topHTML,
  nodes: Project,
  onDragStart: (event) => {
    if (event.detail.node.id === "project") {
      event.preventDefault();
    }
  },
  onKeydown: (event) => {
    let key = event.detail.originalEvent.key;
    let code = event.detail.originalEvent.code;
    let nodeId = event.owner.selected;

    // Handle F2 for rename
    if (key === "F2" && nodeId) {
      if (nodeId === "project") {
        return;
      }
      event.owner.edit(nodeId);
      event.preventDefault();
      return;
    }

    // Handle Delete key
    if (code === "Delete" && nodeId && nodeId !== "project") {
      // Compute VFS path BEFORE removing from sidebar
      const deletedNode = event.owner.get(nodeId);
      const vfsPath = nodeToVFSPath(nodeId);

      // Close tabs — skip VFS write since file is about to be deleted
      if (deletedNode?.isFolder) {
        closeDescendantTabs(deletedNode, { skipVFSWrite: true });
      } else {
        closeTab(nodeId, { skipVFSWrite: true });
      }

      let parentId = findNodeAbove(event.owner, nodeId);
      let parentNode = event.owner.get(parentId);
      let isFolder = parentNode?.isFolder;
      event.owner.remove(nodeId);
      if (isFolder) {
        parentNode.collapsible = true;
      }
      event.done(() => {
        parseNodes(event.owner.nodes);
      });

      // Delete from VFS (tracked — flushed before next code execution)
      if (vfsPath) {
        if (deletedNode?.isFolder) {
          queueVFSOp(() => deleteDirectory(vfsPath));
        } else {
          queueVFSOp(() => deleteFile(vfsPath));
        }
      }
    }
  },
  onRename: (event) => {
    const nodeId = event.target;
    const node = event.owner.get(nodeId);
    const sanitized = sanitizeNodeText(event.detail.text_new);

    // Block w2ui from rendering the raw text (XSS: it renders node.text as HTML)
    event.preventDefault();

    // Reject empty or unchanged names — still refresh to close inline editor
    if (!sanitized || sanitized === event.detail.text_previous) {
      event.owner.refresh();
      return;
    }

    // Reject if a sibling already has this name (skip self)
    const parentId = findParentId(event.owner, nodeId);
    if (parentId) {
      const parent = event.owner.get(parentId);
      const hasDuplicate = parent?.nodes?.some(
        (n) => n.id !== nodeId && n.text === sanitized && !!n.isFolder === !!node?.isFolder,
      );
      if (hasDuplicate) {
        event.owner.refresh();
        return;
      }
    }

    // Compute old VFS path BEFORE applying the rename
    const oldVFSPath = nodeToVFSPath(nodeId);

    // Apply sanitized text manually
    event.owner.set(nodeId, { text: sanitized });

    if (nodeId === "project") {
      // Project rename — old directory will be cleaned up by syncBeforeRun
      document.dispatchEvent(
        new CustomEvent("project:renamed", {
          detail: { oldName: event.detail.text_previous, newName: sanitized },
        }),
      );
      // Immediately update R working directory so LLM tools work in the new location
      setWorkingDirectory(`/home/web_user/${sanitized}`);
      event.owner.refresh();
      parseNodes(event.owner.nodes);
      return;
    }

    if (node?.isFolder) {
      event.owner.refresh();
      parseNodes(event.owner.nodes);
      // Rename folder in VFS (tracked)
      const newVFSPath = nodeToVFSPath(nodeId);
      if (oldVFSPath && newVFSPath && oldVFSPath !== newVFSPath) {
        queueVFSOp(() => renamePath(oldVFSPath, newVFSPath));
      }
      return;
    }

    // File rename
    renameTab(nodeId, sanitized);
    const newExt = sanitized.split(".").pop().toLowerCase();
    const oldExt = event.detail.text_previous.split(".").pop().toLowerCase();
    if (newExt !== oldExt) {
      event.owner.set(nodeId, { icon: getIconForFile(sanitized) });
    }

    event.owner.refresh();
    parseNodes(event.owner.nodes);

    // Rename file in VFS (tracked)
    const newVFSPath = nodeToVFSPath(nodeId);
    if (oldVFSPath && newVFSPath && oldVFSPath !== newVFSPath) {
      queueVFSOp(() => renamePath(oldVFSPath, newVFSPath));
    }
  },
  onClick: (event) => {
    if (lastInteractionWasMouse) {
      const node = event.owner.get(event.target);
      let nodeIsFolder = node?.collapsible;
      if (nodeIsFolder === true) {
        return;
      }
      // Open file in editor
      openFile(node);
    }
  },
  onRefresh: (event) => {
    let file = document.getElementById("editor-sidebar-file");
    if (file) {
      file.replaceWith(file.cloneNode(true));
      file = document.getElementById("editor-sidebar-file");
      file.addEventListener("click", (e) => {
        const id = crypto.randomUUID();
        const fileName = uniqueName(event.owner, "project", "untitled.R", false);
        event.owner.add("project", {
          collapsible: false,
          count: null,
          disabled: false,
          expanded: true,
          grouped: false,
          groupShowHide: true,
          hidden: false,
          icon: getIconForFile(fileName),
          id,
          text: fileName,
          isFolder: false,
        });
        parseNodes(event.owner.nodes);
        // Create empty file in VFS (tracked)
        const path = nodeToVFSPath(id);
        if (path) queueVFSOp(() => writeFile(path, "", "utf8"));
        // Deselect current node and select the new one for edit
        if (event.owner.selected) event.owner.unselect(event.owner.selected);
        event.owner.select(id);
        setTimeout(() => event.owner.edit(id), 50);
      });
    }

    let folder = document.getElementById("editor-sidebar-folder");
    if (folder) {
      folder.replaceWith(folder.cloneNode(true));
      folder = document.getElementById("editor-sidebar-folder");
      folder.addEventListener("click", (e) => {
        const id = crypto.randomUUID();
        const folderName = uniqueName(event.owner, "project", "untitled", true);
        event.owner.add("project", {
          collapsible: true,
          count: null,
          disabled: false,
          expanded: true,
          grouped: true,
          groupShowHide: true,
          hidden: false,
          icon: "fa fa-folder",
          id,
          nodes: [],
          text: folderName,
          isFolder: true,
        });
        parseNodes(event.owner.nodes);
        // Create directory in VFS (tracked)
        const path = nodeToVFSPath(id);
        if (path) queueVFSOp(() => createDirectory(path));
        // Deselect current node and select the new one for edit
        if (event.owner.selected) event.owner.unselect(event.owner.selected);
        event.owner.select(id);
        setTimeout(() => event.owner.edit(id), 50);
      });
    }

    let copy = document.getElementById("editor-sidebar-copy");
    if (copy) {
      copy.replaceWith(copy.cloneNode(true));
      copy = document.getElementById("editor-sidebar-copy");
      copy.addEventListener("click", (e) => {
        copyProjectFiles(event.owner);
      });
    }

    let tree = document.getElementById("editor-sidebar-tree");
    if (tree) {
      tree.replaceWith(tree.cloneNode(true));
      tree = document.getElementById("editor-sidebar-tree");
      tree.addEventListener("click", (e) => {
        copyProjectTree(event.owner);
      });
    }
  },
  onReorder: (event) => {
    event.done(() => {
      parseNodes(event.owner.nodes);
    });

    let nodeId = event.target;

    // "append" means the node was dragged out and dropped at project root
    if (event.detail.append) {
      let node = event.owner.get(nodeId);
      // Reject if project root already has a node with the same name
      if (siblingHasName(event.owner, "project", node.text, !!node.isFolder)) {
        event.preventDefault();
        return;
      }
      // Capture old VFS path before modifying sidebar
      const oldVFSPath = nodeToVFSPath(nodeId);
      let parentId = findNodeAbove(event.owner, nodeId);
      let parentNode = event.owner.get(parentId);
      let wasInFolder = parentNode?.isFolder;
      event.owner.remove(nodeId);
      if (wasInFolder) {
        parentNode.collapsible = true;
      }
      event.owner.add("project", node);
      parseNodes(event.owner.nodes);
      // Sync VFS — path changed if it moved out of a subfolder (tracked)
      const newVFSPath = nodeToVFSPath(nodeId);
      if (oldVFSPath && newVFSPath && oldVFSPath !== newVFSPath) {
        queueVFSOp(() => renamePath(oldVFSPath, newVFSPath));
      }
      event.preventDefault();
      return;
    }

    let beforeId = event.detail.moveBefore;
    if (beforeId === null || beforeId === undefined) {
      return;
    }

    if (beforeId === "project") {
      event.preventDefault();
      return;
    }

    // Check if the node is moving to a different parent
    let node = event.owner.get(nodeId);
    let currentParentId = findParentId(event.owner, nodeId);
    let targetParentId = findParentId(event.owner, beforeId);

    // If moving between parents, check for name conflicts in the target
    if (currentParentId !== targetParentId && targetParentId) {
      if (siblingHasName(event.owner, targetParentId, node.text, !!node.isFolder)) {
        event.preventDefault();
        return;
      }
    }

    // Check if dropping onto/into a folder (the node above beforeId is a folder)
    let aboveId = findNodeAbove(event.owner, beforeId);
    if (beforeId && aboveId) {
      let aboveNode = event.owner.get(aboveId);
      if (aboveNode?.collapsible === true) {
        // Reject if target folder already has a node with the same name
        if (siblingHasName(event.owner, aboveId, node.text, !!node.isFolder)) {
          event.preventDefault();
          return;
        }
        // Capture old VFS path before modifying sidebar
        const oldVFSPath = nodeToVFSPath(nodeId);
        event.owner.remove(nodeId);
        event.owner.add(aboveId, node);
        parseNodes(event.owner.nodes);
        // Sync VFS (tracked)
        const newVFSPath = nodeToVFSPath(nodeId);
        if (oldVFSPath && newVFSPath && oldVFSPath !== newVFSPath) {
          queueVFSOp(() => renamePath(oldVFSPath, newVFSPath));
        }
        event.preventDefault();
        return;
      }
    }

    // Simple reorder within same parent — capture old path, let w2ui reorder,
    // then check if path changed (it shouldn't for same-level reorder)
    if (currentParentId !== targetParentId) {
      const oldVFSPath = nodeToVFSPath(nodeId);
      event.done(() => {
        const newVFSPath = nodeToVFSPath(nodeId);
        if (oldVFSPath && newVFSPath && oldVFSPath !== newVFSPath) {
          queueVFSOp(() => renamePath(oldVFSPath, newVFSPath));
        }
      });
    }
  },
});

// Comment prefix based on file extension
function getCommentPrefix(fileName) {
  const ext = fileName.split(".").pop().toLowerCase();
  const commentMap = {
    js: "//",
    jsx: "//",
    ts: "//",
    tsx: "//",
    r: "#",
    rmd: "#",
    py: "#",
    sql: "--",
    css: "/*",
    html: "<!--",
    xml: "<!--",
    md: "<!--",
    yaml: "#",
    yml: "#",
    sh: "#",
    bash: "#",
  };
  return commentMap[ext] || "//";
}

function getCommentSuffix(fileName) {
  const ext = fileName.split(".").pop().toLowerCase();
  const suffixMap = {
    css: " */",
    html: " -->",
    xml: " -->",
    md: " -->",
  };
  return suffixMap[ext] || "";
}

// Recursively collect all file contents (async — reads from Ace sessions or VFS)
async function collectFileContents(nodes, path = "") {
  let result = [];

  for (const node of nodes) {
    const currentPath = path ? `${path}/${node.text}` : node.text;

    if (node.isFolder && node.nodes) {
      const sub = await collectFileContents(node.nodes, currentPath);
      result = result.concat(sub);
    } else if (!node.isFolder) {
      const prefix = getCommentPrefix(node.text);
      const suffix = getCommentSuffix(node.text);
      const header = `${prefix} ${currentPath}${suffix}`;

      // Try Ace session first, then VFS
      let content = getSessionContent(node.id);
      if (content === null) {
        try {
          const vfsPath = nodeToVFSPath(node.id);
          if (vfsPath) content = await readFile(vfsPath);
          else content = "";
        } catch (e) {
          content = "";
        }
      }

      result.push(`${header}\n${content}`);
    }
  }

  return result;
}

// Copy all file contents to clipboard
export async function copyProjectFiles(sidebar) {
  const projectNode = sidebar.get("project");
  if (!projectNode || !projectNode.nodes) {
    return;
  }

  const allContents = await collectFileContents(projectNode.nodes, "");
  const combined = allContents.join("\n\n");

  // Check size and alert if too large
  const sizeMB = new Blob([combined]).size / 1024 / 1024;
  const maxSizeMB = 2;

  if (sizeMB > maxSizeMB) {
    alert(
      `Project content is ${sizeMB.toFixed(1)}MB which exceeds the ${maxSizeMB}MB limit. Try copying individual folders or files instead.`,
    );
    return;
  }

  navigator.clipboard
    .writeText(combined)
    .catch((err) => {
      console.error("Failed to copy:", err);
    });
}

// Generate ASCII tree
function buildTree(nodes, prefix = "", isLast = true) {
  let result = "";

  nodes.forEach((node, index) => {
    const isLastNode = index === nodes.length - 1;
    const connector = isLastNode ? "└── " : "├── ";
    const childPrefix = isLastNode ? "    " : "│   ";

    result += `${prefix}${connector}${node.text}\n`;

    if (node.isFolder && node.nodes && node.nodes.length > 0) {
      result += buildTree(node.nodes, prefix + childPrefix);
    }
  });

  return result;
}

// Copy tree structure to clipboard
export function copyProjectTree(sidebar) {
  const projectNode = sidebar.get("project");
  if (!projectNode) {
    return;
  }

  let tree = `${projectNode.text}\n`;

  if (projectNode.nodes && projectNode.nodes.length > 0) {
    tree += buildTree(projectNode.nodes);
  }

  navigator.clipboard
    .writeText(tree)
    .catch((err) => {
      console.error("Failed to copy:", err);
    });
}
