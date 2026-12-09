import { w2layout } from "/lib/js/w2ui.js";
import { ObjectsGrid, PackagesGrid } from "./editor_view_session.js";
import { clearViewer } from "./editor_console.js";
import { hstyle, pstyle } from "./utils.js";

// Track current view
let currentView = "session";

// Header HTML with tabs and clear button
const uiTop = `
  <div id="view-header" class="header-panel">
    <div style="display: flex;">
      <button id="view-tab-session" class="button-tab active" data-view="session" title="Objects in Session">Session</button>
      <button id="view-tab-viewer" class="button-tab" data-view="viewer" title="Outputs from Code">Viewer</button>
    </div>
    <div class="header-panel-flex">
      <button id="viewer-publish" class="button-icon hidden" title="Publish Viewer">
        <i class="fa fa-share-nodes"></i>
      </button>
      <button id="viewer-clear" class="button-icon hidden" title="Clear Viewer">
        <i class="fa-solid fa-broom"></i>
      </button>
    </div>
  </div>
`;

// Content containers
const uiMain = `
  <div id="view-container" style="height: 100%; width: 100%;">
    <div id="content-session" class="content-view" data-view="session">
      <div id="objects-grid-container" style="flex: 1; min-height: 0;"></div>
      <div id="packages-grid-container" style="flex: 1; min-height: 0;"></div>
    </div>
    <div id="content-viewer" class="content-view hidden" data-view="viewer">
        <div id="viewer-output-container" style="height: 100%; width: 100%; overflow: hidden; padding-right: 2px;"></div>
    </div>
    <div id="content-chat" class="content-view hidden" data-view="chat">
        <div id="chat-panel-container" style="height: 100%; width: 100%;"></div>
    </div>
  </div>
`;

/**
 * Update clear button visibility based on current view
 */
function updateViewerButtonVisibility() {
  const isViewer = currentView === "viewer";
  const clearBtn = document.getElementById("viewer-clear");
  if (clearBtn) clearBtn.classList.toggle("hidden", !isViewer);
  const publishBtn = document.getElementById("viewer-publish");
  if (publishBtn) publishBtn.classList.toggle("hidden", !isViewer);
}

/**
 * Switch to a specific view tab
 * @param {string} viewName - 'session', 'viewer', or 'chat'
 */
export function switchToView(viewName) {
  // Update tab buttons
  document.querySelectorAll(".button-tab").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.view === viewName);
  });

  // Update content visibility
  document.querySelectorAll(".content-view").forEach((content) => {
    const isActive = content.dataset.view === viewName;
    content.classList.toggle("hidden", !isActive);
  });

  currentView = viewName;
  updateViewerButtonVisibility();
}

/**
 * Get the current active view
 * @returns {string}
 */
export function getCurrentView() {
  return currentView;
}

// Tab click handler
document.addEventListener("click", (e) => {
  if (e.target.matches(".button-tab")) {
    const targetView = e.target.dataset.view;
    switchToView(targetView);
  }
});

// Main Viewer layout
export const Viewer = new w2layout({
  name: "viewer",
  padding: 0,
  panels: [
    {
      type: "top",
      size: 30,
      resizable: false,
      style: hstyle,
      html: uiTop,
      overflow: "hidden",
    },
    { type: "main", style: pstyle, html: uiMain },
  ],
  onRender(event) {
    event.done(() => {
      // Wire up publish button
      const publishBtn = document.getElementById("viewer-publish");
      if (publishBtn) {
        publishBtn.onclick = () => {
          document.dispatchEvent(new CustomEvent("header:publish", { detail: { source: "viewer" } }));
        };
      }

      // Wire up clear button
      const clearBtn = document.getElementById("viewer-clear");
      if (clearBtn) {
        clearBtn.onclick = () => {
          clearViewer();
        };
      }

      // Render grids
      ObjectsGrid.render("#objects-grid-container");
      PackagesGrid.render("#packages-grid-container");
    });
  },
});
