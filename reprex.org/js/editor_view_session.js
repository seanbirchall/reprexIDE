import { w2grid } from "/lib/js/w2ui.js";
import {
  getConsoleClient,
  onSessionRefresh,
  onReady,
} from "./editor_console.js";
import { escapeHtml, escapeAttr } from "./utils.js";

// Pending requests for sandbox operations
const pendingRequests = new Map();
let requestId = 0;

// Objects grid (top) - session variables
export const ObjectsGrid = new w2grid({
  name: "sessionObjectsGrid",
  show: {
    header: false,
    toolbar: false,
    footer: false,
    lineNumbers: false,
    selectColumn: false,
    expandColumn: true,
  },
  multiSelect: false,
  reorderRows: false,
  expandDuration: 0,
  columns: [
    {
      field: "name",
      text: "Object",
      size: "55%",
      sortable: true,
      render(record) {
        return `<span style="font-family: monospace; font-size: 12px;">${escapeHtml(record.name)}</span>`;
      },
    },
    {
      field: "class",
      text: "Class",
      size: "45%",
      sortable: true,
      render(record) {
        return `<span style="color: #666; font-size: 12px;">${escapeHtml(record.class)}</span>`;
      },
    },
    {
      field: "remove",
      text: "",
      size: "32px",
      sortable: false,
      style: "text-align: center; padding: 0;",
      render(record) {
        return `
          <span class="remove-object" data-name="${escapeAttr(record.name)}"
                style="display: inline-flex; align-items: center; justify-content: center;
                       width: 20px; height: 20px; border-radius: 3px;
                       color: #999; cursor: pointer; font-size: 14px;
                       transition: all 0.15s ease;"
                title="Remove ${escapeAttr(record.name)}">
              <i class="fa-solid fa-trash-can" style="font-size: 11px; pointer-events: none;"></i>
          </span>
        `;
      },
    },
  ],
  records: [],
  onExpand(event) {
    const grid = this;
    const recid = event.recid ?? event.detail?.recid;
    const record = grid.get(recid);
    const boxId = event.detail?.box_id;
    const fboxId = event.detail?.fbox_id;

    if (!record) {
      console.warn("Record not found for recid:", recid);
      return;
    }

    const objectName = record.name;

    event.done(() => {
      const el = fboxId ? document.getElementById(fboxId) : null;
      const el2 = boxId ? document.getElementById(boxId) : null;

      const setLoading = (element) => {
        if (!element) return;
        element.style.height = "40px";
        element.style.overflow = "visible";
        element.innerHTML = `
          <div style="padding: 10px; background: #f8f9fa; font-family: monospace; font-size: 11px;">
            Loading...
          </div>
        `;
      };

      const setContent = (element, content) => {
        if (!element) return;
        element.innerHTML = `<div style="padding: 10px; background: #f8f9fa; font-family: 'Monaco', 'Menlo', 'Ubuntu Mono', monospace; font-size: 11px; white-space: pre; overflow-x: auto; overflow-y: auto; max-height: 200px; color: #333;">${escapeHtml(content)}</div>`;
        element.style.height = "auto";
        element.style.overflow = "visible";
        const contentHeight = Math.min(element.scrollHeight, 220);
        element.style.height = contentHeight + "px";
      };

      setLoading(el2);
      if (el) {
        el.style.height = "40px";
        el.innerHTML = "";
      }

      getObjectStr(objectName)
        .then((strOutput) => {
          setContent(el2, strOutput);
          if (el) {
            el.style.height = el2 ? el2.style.height : "auto";
          }
        })
        .catch((err) => {
          console.error("getObjectStr error:", err);
          setContent(el2, "Error loading object details");
        });
    });
  },
  onClick(event) {
    const target =
      event.originalEvent?.target || event.detail?.originalEvent?.target;
    const removeEl = target?.classList?.contains("remove-object")
      ? target
      : target?.closest?.(".remove-object");

    if (removeEl) {
      const name = removeEl.dataset.name;
      event.preventDefault();
      removeObject(name);
    }
  },
  onContextMenu(event) {
    event.preventDefault();
    return false;
  },
});

// Packages grid (bottom) - loaded packages
export const PackagesGrid = new w2grid({
  name: "sessionPackagesGrid",
  show: {
    header: false,
    toolbar: false,
    footer: false,
    lineNumbers: false,
    selectColumn: false,
  },
  onContextMenu(event) {
    event.preventDefault();
    return false;
  },
  multiSelect: false,
  columns: [
    {
      field: "package",
      text: "Package",
      size: "30%",
      sortable: true,
      render(record) {
        return `<span style="font-family: monospace; font-size: 12px;">${escapeHtml(record.package)}</span>`;
      },
    },
    {
      field: "title",
      text: "Title",
      size: "50%",
      sortable: true,
      render(record) {
        return `<span style="font-size: 12px; color: #333;" title="${escapeAttr(record.title)}">${escapeHtml(record.title)}</span>`;
      },
    },
    {
      field: "version",
      text: "Version",
      size: "20%",
      sortable: true,
      render(record) {
        return `<span style="font-size: 12px; color: #666;">${escapeHtml(record.version)}</span>`;
      },
    },
  ],
  records: [],
});

/**
 * Send a request to the sandbox and wait for response
 */
function sendRequest(type, data = {}) {
  return new Promise((resolve, reject) => {
    const client = getConsoleClient();
    if (!client?.ready) {
      reject(new Error("Console not ready"));
      return;
    }

    const id = `req_${++requestId}`;

    const timeout = setTimeout(() => {
      pendingRequests.delete(id);
      reject(new Error(`Request ${type} timed out`));
    }, 10000);

    pendingRequests.set(id, { resolve, reject, timeout });

    client.send({ type, id, ...data });
  });
}

/**
 * Handle responses from sandbox
 */
export function handleSandboxResponse(message) {
  const { type, id, ...data } = message;

  // Handle session state (broadcast after each command)
  if (type === "session:state") {
    updateFromSessionState(data);
    return;
  }

  // Handle specific request responses
  if (id) {
    const pending = pendingRequests.get(id);
    if (pending) {
      clearTimeout(pending.timeout);
      pendingRequests.delete(id);

      if (data.error || type === "error") {
        pending.reject(
          new Error(data.error || data.message || "Unknown error"),
        );
      } else {
        pending.resolve(data);
      }
    }
  }
}

/**
 * Update grids from session state
 */
function updateFromSessionState(state) {
  if (state.objects) {
    updateObjectsGrid(state.objects);
  }
  if (state.packages) {
    updatePackagesGrid(state.packages);
  }
}

/**
 * Update objects grid with data
 */
function updateObjectsGrid(objects) {
  const records = objects.map((obj, i) => ({
    recid: i + 1,
    name: obj.name,
    class: obj.class,
    w2ui: { expandable: true },
  }));

  ObjectsGrid.records = records;
  ObjectsGrid.refresh();
}

/**
 * Update packages grid with data
 */
function updatePackagesGrid(packages) {
  const records = packages.map((pkg, i) => ({
    recid: i + 1,
    package: pkg.package,
    title: pkg.title || "",
    version: pkg.version || "",
  }));

  PackagesGrid.records = records;
  PackagesGrid.refresh();
}

/**
 * Get str() output for an R object
 */
async function getObjectStr(objectName) {
  const client = getConsoleClient();
  if (!client?.ready) {
    return "Console not available";
  }

  try {
    const result = await sendRequest("get:str", { name: objectName });
    return result.content || "Empty result";
  } catch (error) {
    console.error("getObjectStr error:", error);
    return `Error: ${error.message}`;
  }
}

/**
 * Remove an object from the R global environment
 */
async function removeObject(objectName) {
  const client = getConsoleClient();
  if (!client?.ready) {
    console.warn("Console not available");
    return;
  }

  try {
    const result = await sendRequest("remove:object", { name: objectName });

    if (result.objects) {
      updateObjectsGrid(result.objects);
    }
  } catch (error) {
    console.error(`Error removing object ${objectName}:`, error);
  }
}

/**
 * Manually refresh objects from sandbox
 */
export async function refreshObjects() {
  const client = getConsoleClient();
  if (!client?.ready) {
    console.warn("Console not available for refreshObjects");
    return [];
  }

  try {
    const result = await sendRequest("get:objects");
    updateObjectsGrid(result.objects || []);
    return result.objects || [];
  } catch (error) {
    console.error("Error refreshing objects:", error);
    return [];
  }
}

/**
 * Manually refresh packages from sandbox
 */
export async function refreshPackages() {
  const client = getConsoleClient();
  if (!client?.ready) {
    console.warn("Console not available for refreshPackages");
    return [];
  }

  try {
    const result = await sendRequest("get:packages");
    updatePackagesGrid(result.packages || []);
    return result.packages || [];
  } catch (error) {
    console.error("Error refreshing packages:", error);
    return [];
  }
}

/**
 * Refresh both objects and packages
 */
export async function refreshSession() {
  const [objects, packages] = await Promise.all([
    refreshObjects(),
    refreshPackages(),
  ]);
  return { objects, packages };
}

// Debounced version
let refreshTimeout = null;
export function refreshSessionDebounced(delay = 100) {
  if (refreshTimeout) {
    clearTimeout(refreshTimeout);
  }
  refreshTimeout = setTimeout(() => {
    refreshSession();
  }, delay);
}

/**
 * Initialize event handlers - call this after modules are loaded
 */
export function initSessionHandlers() {
  // Set up automatic refresh when session changes
  onSessionRefresh((data) => {
    if (data) {
      handleSandboxResponse(data);
    } else {
      refreshSessionDebounced();
    }
  });

  // Initial refresh when console is ready
  onReady(() => {
    refreshSession();
  });
}

// Defer initialization to avoid circular dependency issues
// Use setTimeout to ensure all modules are fully loaded
setTimeout(() => {
  initSessionHandlers();
}, 0);
