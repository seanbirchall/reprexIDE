// editor-client.js

import {
  listFiles,
  readFile,
  writeFile,
  syncFiles,
  deleteDirectory,
  onSessionRefresh,
  onWebRReady,
  setWorkingDirectory,
  flushPendingVFSOps,
} from "./editor_console.js";
import { SidebarEditor, nodeToVFSPath } from "./editor_sidebar.js";
import { getIconForFile, sanitizeNodeText } from "./utils.js";
import { getSessionContent, getOpenTabIds, updateNodeContent, closeTab } from "./editor_edit.js";

// ============ Session Class ============

export class Session {
  constructor(id = crypto.randomUUID()) {
    this.id = id;
    this.created = Date.now();
    this.modified = Date.now();
    this.projectName = "Project";
    this.files = []; // { path, content, encoding, modified }
    this.dirs = []; // VFS directory paths (strings)
    this.chat = {
      messages: [], // OpenAI format: { role, content, tool_calls?, tool_call_id?, model? }
    };
  }

  // ============ Binary detection ============

  static BINARY_EXTENSIONS = new Set([
    "xlsx",
    "xls",
    "pdf",
    "png",
    "jpg",
    "jpeg",
    "gif",
    "webp",
    "zip",
    "tar",
    "gz",
    "rds",
    "rdata",
    "rda",
    "docx",
    "pptx",
    "bmp",
    "ico",
  ]);

  static isBinaryFile(filename) {
    const ext = filename.split(".").pop()?.toLowerCase() || "";
    return Session.BINARY_EXTENSIONS.has(ext);
  }

  // ============ Sidebar → Session ============

  /**
   * Convert w2ui sidebar tree → Session
   */
  static fromSidebar(sidebar, existingSession = null) {
    const session = existingSession
      ? Object.assign(new Session(existingSession.id), {
          created: existingSession.created,
          chat: existingSession.chat,
        })
      : new Session();

    const projectNode = sidebar.get("project");
    if (!projectNode) return session;

    session.projectName = projectNode.text;
    session.files = [];
    session.modified = Date.now();

    const basePath = `/home/web_user/${projectNode.text}`;

    function traverse(nodes, pathPrefix) {
      for (const node of nodes || []) {
        const fullPath = `${pathPrefix}/${node.text}`;

        if (node.isFolder) {
          traverse(node.nodes, fullPath);
        } else {
          const isBinary = Session.isBinaryFile(node.text);
          session.files.push({
            path: fullPath,
            content: "",  // Content lives in VFS, not on sidebar nodes
            encoding: isBinary ? "base64" : "utf8",
            modified: Date.now(),
          });
        }
      }
    }

    traverse(projectNode.nodes, basePath);
    return session;
  }

  // ============ Session → Sidebar ============

  /**
   * Convert Session → w2ui sidebar nodes
   * Used when loading a shared session
   */
  toSidebarNodes() {
    const root = {
      id: "project",
      text: sanitizeNodeText(this.projectName),
      icon: "fa fa-folder",
      isFolder: true,
      expanded: true,
      collapsible: true,
      nodes: [],
    };

    const prefix = `/home/web_user/${this.projectName}/`;

    for (const file of this.files) {
      if (!file.path.startsWith(prefix)) continue;

      const relativePath = file.path.slice(prefix.length);
      const parts = relativePath.split("/");
      const fileName = parts.pop();

      // Navigate/create folder structure
      let current = root;
      for (const folderName of parts) {
        const safeFolderName = sanitizeNodeText(folderName);
        let folder = current.nodes.find(
          (n) => n.text === safeFolderName && n.isFolder,
        );
        if (!folder) {
          folder = {
            id: crypto.randomUUID(),
            text: safeFolderName,
            icon: "fa fa-folder",
            isFolder: true,
            expanded: true,
            collapsible: true,
            nodes: [],
          };
          current.nodes.push(folder);
        }
        current = folder;
      }

      // Add file node (content lives in VFS, not on the node)
      current.nodes.push({
        id: crypto.randomUUID(),
        text: sanitizeNodeText(fileName),
        icon: getIconForFile(fileName),
        isFolder: false,
        collapsible: false,
      });
    }

    return root;
  }

  // ============ Session → WebR VFS ============

  /**
   * Push Session files to WebR VFS
   * Call this before executing code
   */
  async syncToVFS() {
    if (this.files.length === 0) {
      // Even with no files, create the project directory
      try {
        await syncFiles([
          {
            path: `/home/web_user/${this.projectName}/.keep`,
            content: "",
            encoding: "utf8",
          },
        ]);
      } catch (e) {
        console.warn("Could not create project directory:", e);
      }
      return;
    }

    const filesToSync = this.files.map((f) => ({
      path: f.path,
      content: f.content,
      encoding: f.encoding,
    }));

    await syncFiles(filesToSync);
  }

  // ============ WebR VFS → Session ============

  /**
   * Pull files from WebR VFS into Session
   * Call this after code execution completes
   */
  async syncFromVFS() {
    const basePath = `/home/web_user/${this.projectName}`;

    const newFiles = [];
    const newDirs = [];

    async function readDirRecursive(dirPath) {
      let entries;
      try {
        entries = await listFiles(dirPath);
      } catch (e) {
        console.warn(`Could not list ${dirPath}:`, e);
        return;
      }

      for (const entry of entries) {
        if (entry.isDirectory) {
          newDirs.push(entry.path);
          await readDirRecursive(entry.path);
        } else {
          const isBinary = Session.isBinaryFile(entry.name);
          const encoding = isBinary ? "base64" : "utf8";

          try {
            const content = await readFile(entry.path, encoding);
            newFiles.push({
              path: entry.path,
              content,
              encoding,
              modified: Date.now(),
            });
          } catch (e) {
            console.warn(`Failed to read ${entry.path}:`, e);
          }
        }
      }
    }

    // First check if our project directory exists
    try {
      const rootEntries = await listFiles("/home/web_user");

      const projectDir = rootEntries.find(
        (e) => e.isDirectory && e.name === this.projectName,
      );

      if (projectDir) {
        await readDirRecursive(basePath);
        this.files = newFiles;
        this.dirs = newDirs;
        this.modified = Date.now();
      }
    } catch (e) {
      console.warn("Could not sync from VFS:", e);
    }
  }

  // ============ Chat ============

  addMessage(role, content) {
    this.chat.messages.push({
      role,
      content,
      timestamp: Date.now(),
    });
    this.modified = Date.now();
  }

  clearChat() {
    this.chat.messages = [];
    this.modified = Date.now();
  }

  // ============ Serialization ============

  toJSON() {
    return {
      id: this.id,
      created: this.created,
      modified: this.modified,
      projectName: this.projectName,
      files: this.files,
      chat: this.chat,
    };
  }

  static fromJSON(json) {
    const session = new Session(json.id);
    session.created = json.created;
    session.modified = json.modified;
    session.projectName = json.projectName;
    session.files = json.files || [];
    session.chat = json.chat || { messages: [] };
    return session;
  }
}

// ============ Global Session Instance ============

let currentSession = new Session();
let sidebarSyncEnabled = true;
let pendingSync = false;
let needsInitialSetwd = true;
let vfsWrittenContent = new Map(); // path → content written by syncBeforeRun

export function markPendingSync() {
  pendingSync = true;
}

export function getSession() {
  return currentSession;
}

export function setSession(session) {
  currentSession = session;
}

export function disableSidebarSync() {
  sidebarSyncEnabled = false;
}

export function enableSidebarSync() {
  sidebarSyncEnabled = true;
}

/**
 * Flush open Ace sessions to VFS and handle project renames.
 * Call this before any code execution.
 * VFS already has content for closed files (written on tab close).
 * We only need to push content for currently-open Ace sessions.
 */
export async function syncBeforeRun() {
  // Wait for any pending sidebar VFS ops (deletes, renames, creates)
  await flushPendingVFSOps();

  const projectNode = SidebarEditor.get("project");
  if (!projectNode) return;

  const oldProjectName = currentSession.projectName;
  const newProjectName = projectNode.text;

  // Detect project rename
  if (oldProjectName && oldProjectName !== newProjectName) {
    try {
      await deleteDirectory(`/home/web_user/${oldProjectName}`);
    } catch (e) {
      console.warn("Could not delete old project folder:", e);
    }
  }

  currentSession.projectName = newProjectName;

  // Flush all open Ace sessions to VFS and snapshot what we wrote
  vfsWrittenContent.clear();
  const openTabIds = getOpenTabIds();
  for (const tabId of openTabIds) {
    const content = getSessionContent(tabId);
    if (content !== null) {
      const path = nodeToVFSPath(tabId);
      if (path) {
        vfsWrittenContent.set(path, content);
        const node = SidebarEditor.get(tabId);
        const isBinary = node?.isBinary;
        try {
          await writeFile(path, content, isBinary ? "base64" : "utf8");
        } catch (e) {
          console.warn(`Could not flush ${path} to VFS:`, e);
        }
      }
    }
  }

  // setwd on first sync, or when project was renamed
  const renamed = oldProjectName && oldProjectName !== newProjectName;
  if (needsInitialSetwd || renamed) {
    needsInitialSetwd = false;
    setWorkingDirectory(`/home/web_user/${newProjectName}`);
  }
}

/**
 * Sync VFS back to session and optionally update sidebar
 * Called automatically after code execution via onSessionRefresh
 */
export async function syncAfterRun() {
  // Snapshot old state: paths and content
  const oldFileMap = new Map(currentSession.files.map((f) => [f.path, f.content]));
  const oldDirs = new Set(currentSession.dirs || []);

  await currentSession.syncFromVFS();

  if (!sidebarSyncEnabled) return;

  const newFileMap = new Map(currentSession.files.map((f) => [f.path, f.content]));

  // Detect new directories (in VFS but not in old state)
  const newDirs = (currentSession.dirs || []).filter((d) => !oldDirs.has(d));
  if (newDirs.length > 0) {
    addDirsToSidebar(newDirs);
  }

  // Detect new files (in VFS but not in old state)
  const newFiles = currentSession.files.filter((f) => !oldFileMap.has(f.path));
  if (newFiles.length > 0) {
    addFilesToSidebar(newFiles);
  }

  // Detect deleted files (in old state but not in VFS)
  const deletedPaths = [...oldFileMap.keys()].filter((p) => !newFileMap.has(p));
  if (deletedPaths.length > 0) {
    removeFilesFromSidebar(deletedPaths);
  }

  // Detect deleted directories and prune from sidebar
  const currentDirs = new Set(currentSession.dirs || []);
  const deletedDirs = [...oldDirs].filter((d) => !currentDirs.has(d));
  if (deletedDirs.length > 0) {
    removeDirsFromSidebar(deletedDirs);
  }

  // Detect files modified by R (VFS content differs from what we wrote)
  for (const [path, newContent] of newFileMap) {
    // Only update Ace if R actually changed the file — compare against
    // what syncBeforeRun wrote to VFS, not stale session.files
    const writtenContent = vfsWrittenContent.get(path);
    if (writtenContent !== undefined && writtenContent === newContent) {
      // VFS content matches what we wrote — R didn't touch this file
      continue;
    }

    // For files we didn't write (closed tabs), compare against old session state
    const oldContent = oldFileMap.get(path);
    if (oldContent === undefined || oldContent === newContent) continue;

    const nodeId = vfsPathToNodeId(path);
    if (nodeId) {
      updateNodeContent(nodeId, newContent);
    }
  }
}

/**
 * Add files from session to sidebar (for new files created by R)
 */
function addFilesToSidebar(files) {
  const prefix = `/home/web_user/${currentSession.projectName}/`;

  for (const file of files) {
    if (!file.path.startsWith(prefix)) continue;

    const relativePath = file.path.slice(prefix.length);
    const parts = relativePath.split("/");
    const fileName = parts.pop();

    // Skip .keep files (used to create empty directories)
    if (fileName === ".keep") continue;

    // Find or create parent folder
    let parentId = "project";

    for (const folderName of parts) {
      const safeFolderName = sanitizeNodeText(folderName);
      const parent = SidebarEditor.get(parentId);
      const existingFolder = parent?.nodes?.find(
        (n) => n.text === safeFolderName && n.isFolder,
      );

      if (existingFolder) {
        parentId = existingFolder.id;
      } else {
        // Create folder
        const folderId = crypto.randomUUID();
        SidebarEditor.add(parentId, {
          id: folderId,
          text: safeFolderName,
          icon: "fa fa-folder",
          isFolder: true,
          expanded: true,
          collapsible: true,
          nodes: [],
        });
        parentId = folderId;
      }
    }

    // Check if file already exists in this folder
    const safeFileName = sanitizeNodeText(fileName);
    const parentNode = SidebarEditor.get(parentId);
    const existingFile = parentNode?.nodes?.find(
      (n) => n.text === safeFileName && !n.isFolder,
    );

    if (!existingFile) {
      SidebarEditor.add(parentId, {
        id: crypto.randomUUID(),
        text: safeFileName,
        icon: getIconForFile(fileName),
        isFolder: false,
        collapsible: false,
      });
    }
    // Content is already in VFS — no need to store on sidebar node.
    // If the file is open in an Ace tab, the user can reopen it to see changes.
  }

  SidebarEditor.refresh();
}

/**
 * Add empty directories to sidebar (for dirs created by R code).
 */
function addDirsToSidebar(dirPaths) {
  const prefix = `/home/web_user/${currentSession.projectName}/`;

  for (const dirPath of dirPaths) {
    if (!dirPath.startsWith(prefix)) continue;

    const relativePath = dirPath.slice(prefix.length);
    const parts = relativePath.split("/");

    let parentId = "project";

    for (const folderName of parts) {
      const safeFolderName = sanitizeNodeText(folderName);
      const parent = SidebarEditor.get(parentId);
      const existingFolder = parent?.nodes?.find(
        (n) => n.text === safeFolderName && n.isFolder,
      );

      if (existingFolder) {
        parentId = existingFolder.id;
      } else {
        const folderId = crypto.randomUUID();
        SidebarEditor.add(parentId, {
          id: folderId,
          text: safeFolderName,
          icon: "fa fa-folder",
          isFolder: true,
          expanded: true,
          collapsible: true,
          nodes: [],
        });
        parentId = folderId;
      }
    }
  }

  SidebarEditor.refresh();
}

/**
 * Remove directories from sidebar that were deleted in VFS.
 */
function removeDirsFromSidebar(dirPaths) {
  const projectNode = SidebarEditor.get("project");
  if (!projectNode) return;

  const prefix = `/home/web_user/${currentSession.projectName}/`;

  for (const dirPath of dirPaths) {
    if (!dirPath.startsWith(prefix)) continue;

    const relativePath = dirPath.slice(prefix.length);
    const parts = relativePath.split("/");

    // Walk the sidebar tree to find the folder node
    let currentNodes = projectNode.nodes || [];
    let nodeId = null;
    for (let i = 0; i < parts.length; i++) {
      const match = currentNodes.find(
        (n) => n.text === parts[i] && n.isFolder,
      );
      if (!match) break;
      if (i === parts.length - 1) nodeId = match.id;
      currentNodes = match.nodes || [];
    }

    if (nodeId) {
      SidebarEditor.remove(nodeId);
    }
  }

  SidebarEditor.refresh();
}

/**
 * Resolve a VFS path to its sidebar node ID.
 * Walks the sidebar tree matching path segments.
 */
function vfsPathToNodeId(vfsPath) {
  const projectNode = SidebarEditor.get("project");
  if (!projectNode) return null;

  const prefix = `/home/web_user/${projectNode.text}/`;
  if (!vfsPath.startsWith(prefix)) return null;

  const relativePath = vfsPath.slice(prefix.length);
  const parts = relativePath.split("/");

  let currentNodes = projectNode.nodes || [];
  for (let i = 0; i < parts.length; i++) {
    const isLast = i === parts.length - 1;
    const part = parts[i];
    const match = currentNodes.find((n) => n.text === part);
    if (!match) return null;
    if (isLast) return match.id;
    currentNodes = match.nodes || [];
  }
  return null;
}

/**
 * Remove deleted files from sidebar (files deleted by R code).
 * Also closes any open editor tabs for those files.
 */
function removeFilesFromSidebar(deletedPaths) {
  const projectNode = SidebarEditor.get("project");
  if (!projectNode) return;

  for (const path of deletedPaths) {
    const nodeId = vfsPathToNodeId(path);
    if (!nodeId) continue;

    // Close open editor tab (no VFS write needed — file is already gone)
    closeTab(nodeId, { skipVFSWrite: true });

    // Remove from sidebar
    SidebarEditor.remove(nodeId);
  }

  // Clean up empty folders that no longer exist in VFS
  const vfsDirs = new Set(currentSession.dirs || []);
  pruneEmptyFolders(projectNode, vfsDirs);
  SidebarEditor.refresh();
}

/**
 * Recursively remove empty folders from the sidebar tree,
 * but only if they no longer exist in the VFS.
 */
function pruneEmptyFolders(node, vfsDirs) {
  if (!node?.nodes) return;
  for (let i = node.nodes.length - 1; i >= 0; i--) {
    const child = node.nodes[i];
    if (child.isFolder) {
      pruneEmptyFolders(child, vfsDirs);
      if (!child.nodes || child.nodes.length === 0) {
        // Only prune if the directory no longer exists in VFS
        const vfsPath = nodeToVFSPath(child.id);
        if (!vfsPath || !vfsDirs.has(vfsPath)) {
          SidebarEditor.remove(child.id);
        }
      }
    }
  }
}

/**
 * Initialize session sync - call once at app startup
 */
export function initSessionSync() {
  const projectNode = SidebarEditor.get("project");
  if (projectNode) {
    currentSession.projectName = projectNode.text;
  }

  // Eagerly set working directory as soon as WebR is ready,
  // before any user or LLM code can run
  onWebRReady(() => {
    const pNode = SidebarEditor.get("project");
    if (pNode) {
      setWorkingDirectory(`/home/web_user/${pNode.text}`);
      needsInitialSetwd = false;
    }
  });

  onSessionRefresh(async (data) => {
    // Only sync VFS after explicit code execution
    if (
      pendingSync &&
      (data?.type === "session:state" || data?.type === "session:refresh")
    ) {
      pendingSync = false;
      await syncAfterRun();
    }
  });
}

/**
 * Load a session (from shared link)
 */
export function loadSession(session) {
  currentSession = session;

  // Clear existing sidebar children
  const projectNode = SidebarEditor.get("project");
  if (projectNode?.nodes) {
    const childIds = projectNode.nodes.map((n) => n.id);
    childIds.forEach((id) => SidebarEditor.remove(id));
  }

  // Rebuild from session
  const newTree = session.toSidebarNodes();
  SidebarEditor.set("project", { text: newTree.text });

  for (const node of newTree.nodes || []) {
    SidebarEditor.add("project", node);
  }

  SidebarEditor.refresh();
}
