// query params
// ?editor=
// ?data=
// ?app=

// Sanitization utilities
export function escapeHtml(text) {
  const div = document.createElement("div");
  div.textContent = String(text);
  return div.innerHTML;
}

export function escapeAttr(text) {
  return String(text)
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

/**
 * Strip HTML-dangerous characters from text used in w2ui node/tab labels.
 * w2ui renders node.text as raw HTML, so angle brackets cause XSS.
 * These chars are invalid in filenames anyway (Windows forbids < > in paths).
 */
export function sanitizeNodeText(text) {
  return String(text).replace(/[<>]/g, "");
}

// panel header h and p style
export const hstyle =
  "background-color: rgba(33,37,41, 0.03); padding: 0px; margin: 0px;";
export const pstyle =
  "background-color: white; border: 1px solid #efefef; padding: 0;";
export const tstyle = "background-color: rgba(33,37,41, 0.03);";

// Project store - central source of truth
export const Project = {};

export function getFileContent(id) {
  return Project[id]?.content ?? "";
}

export function setFileContent(id, content) {
  if (Project[id]) {
    Project[id].content = content;
    Project[id].updatedAt = Date.now();
    Project[id].modified = true;
    return true;
  }
  return false;
}

export function addFile(
  id,
  name,
  path,
  content = "",
  isFolder = false,
  isBinary = false,
) {
  if (Project[id]) return false;
  Project[id] = {
    id,
    name,
    path,
    content,
    isFolder,
    isBinary,
    modified: false,
    createdAt: Date.now(),
    updatedAt: Date.now(),
  };
  return true;
}

export function removeFile(id) {
  if (Project[id]) {
    delete Project[id];
    return true;
  }
  return false;
}

export function renameFile(id, newName) {
  if (Project[id]) {
    const oldPath = Project[id].path;
    const parentPath = oldPath.substring(0, oldPath.lastIndexOf("/"));
    Project[id].name = newName;
    Project[id].path = `${parentPath}/${newName}`;
    Project[id].updatedAt = Date.now();
    return true;
  }
  return false;
}

export function moveFile(id, newParentPath) {
  if (Project[id]) {
    const name = Project[id].name;
    Project[id].path = `${newParentPath}/${name}`;
    Project[id].updatedAt = Date.now();
    return true;
  }
  return false;
}

export function hasFile(id) {
  return id in Project;
}

export function getFileByPath(path) {
  return Object.values(Project).find((f) => f.path === path) || null;
}

export function getChildrenByPath(parentPath) {
  return Object.values(Project).filter((f) => {
    if (f.path === parentPath) return false;
    if (!f.path.startsWith(parentPath + "/")) return false;
    const remainder = f.path.slice(parentPath.length + 1);
    return !remainder.includes("/");
  });
}

export function clearProject() {
  for (const key in Project) {
    delete Project[key];
  }
}

// Binary file extensions
const binaryExtensions = new Set([
  "png",
  "jpg",
  "jpeg",
  "gif",
  "webp",
  "ico",
  "bmp",
  "pdf",
  "xlsx",
  "xls",
  "docx",
  "doc",
  "pptx",
  "ppt",
  "zip",
  "tar",
  "gz",
  "7z",
  "rar",
  "mp3",
  "wav",
  "ogg",
  "mp4",
  "webm",
  "mov",
  "woff",
  "woff2",
  "ttf",
  "eot",
  "db",
  "sqlite",
  "duckdb",
  "rds",
  "rdata",
  "rda",
  "parquet",
  "feather",
  "arrow",
]);

function isBinaryFile(fileName) {
  const ext = fileName.split(".").pop().toLowerCase();
  return binaryExtensions.has(ext);
}

// Export project as zip blob
export async function exportProjectZip() {
  const files = {};

  for (const file of Object.values(Project)) {
    if (file.isFolder) continue;

    // Remove leading slash for zip paths
    const zipPath = file.path.startsWith("/") ? file.path.slice(1) : file.path;

    if (file.isBinary) {
      // Decode base64 to Uint8Array
      const binary = atob(file.content);
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i++) {
        bytes[i] = binary.charCodeAt(i);
      }
      files[zipPath] = bytes;
    } else {
      // Text as Uint8Array
      files[zipPath] = fflate.strToU8(file.content || "");
    }
  }

  return new Promise((resolve, reject) => {
    fflate.zip(files, { level: 6 }, (err, data) => {
      if (err) reject(err);
      else resolve(new Blob([data], { type: "application/zip" }));
    });
  });
}

// Import project from zip blob/file
export async function importProjectZip(zipFile) {
  clearProject();

  const arrayBuffer = await zipFile.arrayBuffer();
  const zipData = new Uint8Array(arrayBuffer);

  return new Promise((resolve, reject) => {
    fflate.unzip(zipData, (err, files) => {
      if (err) {
        reject(err);
        return;
      }

      const folders = new Set();

      // Collect folder paths
      for (const relativePath of Object.keys(files)) {
        const parts = relativePath.split("/");
        let currentPath = "";
        for (let i = 0; i < parts.length - 1; i++) {
          currentPath += (currentPath ? "/" : "") + parts[i];
          folders.add("/" + currentPath);
        }
      }

      // Add folders
      for (const folderPath of folders) {
        const name = folderPath.split("/").pop();
        addFile(crypto.randomUUID(), name, folderPath, "", true, false);
      }

      // Add files
      for (const [relativePath, data] of Object.entries(files)) {
        // Skip directory entries
        if (relativePath.endsWith("/")) continue;

        const fileName = relativePath.split("/").pop();
        const filePath = "/" + relativePath;
        const binary = isBinaryFile(fileName);

        let content;
        if (binary) {
          // Convert Uint8Array to base64
          let binaryStr = "";
          for (let i = 0; i < data.length; i++) {
            binaryStr += String.fromCharCode(data[i]);
          }
          content = btoa(binaryStr);
        } else {
          content = fflate.strFromU8(data);
        }

        addFile(
          crypto.randomUUID(),
          fileName,
          filePath,
          content,
          false,
          binary,
        );
      }

      resolve();
    });
  });
}

// Build nested tree structure for w2sidebar
export function buildTree(rootPath = null) {
  // Find root if not specified (first folder at top level)
  if (!rootPath) {
    const topLevel = Object.values(Project).find((f) => {
      const slashes = (f.path.match(/\//g) || []).length;
      return f.isFolder && slashes === 1;
    });
    if (!topLevel) return [];
    rootPath = topLevel.path;
  }

  const root = getFileByPath(rootPath);
  if (!root) return [];

  function buildNode(file) {
    const node = {
      id: file.id,
      text: sanitizeNodeText(file.name),
      icon: file.isFolder ? "fa fa-folder" : getIconForFile(file.name),
      isFolder: file.isFolder,
      isBinary: file.isBinary || false,
    };

    if (file.isFolder) {
      node.expanded = true;
      node.collapsible = true;
      node.nodes = getChildrenByPath(file.path)
        .sort((a, b) => {
          if (a.isFolder && !b.isFolder) return -1;
          if (!a.isFolder && b.isFolder) return 1;
          return a.name.localeCompare(b.name);
        })
        .map((child) => buildNode(child));
    }

    return node;
  }

  return [buildNode(root)];
}

export function getIconForFile(fileName) {
  const ext = fileName.split(".").pop().toLowerCase();
  const iconMap = {
    r: "fa-brands fa-r-project",
    rmd: "fa-brands fa-r-project",
    js: "fa-brands fa-js",
    sql: "fa-solid fa-database",
    duckdb: "fa-solid fa-database",
    db: "fa-solid fa-database",
    css: "fa-brands fa-css3",
    html: "fa-brands fa-html5",
    py: "fa-brands fa-python",
    md: "fa-brands fa-markdown",
    json: "fa-solid fa-file-code",
    xml: "fa-solid fa-file-code",
    yml: "fa-solid fa-file-code",
    yaml: "fa-solid fa-file-code",
    txt: "fa-solid fa-file-text",
    pdf: "fa-solid fa-file-pdf",
    csv: "fa-solid fa-file-csv",
    xlsx: "fa-solid fa-file-excel",
    xls: "fa-solid fa-file-excel",
    docx: "fa-solid fa-file-word",
    doc: "fa-solid fa-file-word",
    pptx: "fa-solid fa-file-powerpoint",
    ppt: "fa-solid fa-file-powerpoint",
    png: "fa-solid fa-file-image",
    jpg: "fa-solid fa-file-image",
    jpeg: "fa-solid fa-file-image",
    gif: "fa-solid fa-file-image",
    webp: "fa-solid fa-file-image",
  };
  return iconMap[ext] || "fa-solid fa-file";
}
