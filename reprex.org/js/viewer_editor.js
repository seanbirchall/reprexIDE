import { w2layout } from "/lib/js/w2ui.js";

// Viewer styles
const hstyle = "background-color: rgba(33,37,41, 0.03); padding: 0;";
const pstyle =
  "background-color: white; border: 2px solid #efefef; padding: 5px;";

// Create header HTML with buttons
const headerHTML = `
    <div id="viewer-header" style="height: 100%; display: flex; align-items: flex-end; justify-content: space-between; padding: 0 5px;">
        <div style="display: flex;">
            <button class="viewer-tab active" data-view="session" title="Objects in session">Session</button>
            <button class="viewer-tab" data-view="viewer" title="Outputs from code">Viewer</button>
            <button class="viewer-tab" data-view="chat" title="Talk to agent">Chat</button>
            <button class="viewer-tab" data-view="conncetions" title="Database connections">Connections</button>
        </div>
        <button id="clearViewerBtn" style="
            display: none;
            padding: 2px 8px;
            margin-bottom: 2px;
            font-size: 11px;
            border: 1px solid #ccc;
            background: white;
            border-radius: 3px;
            cursor: pointer;
        ">Clear</button>
    </div>
`;

// Content for different views
const mainHTML = `
    <div id="viewer-container">
        <div class="viewer-content active" data-view="session">
            <div style="color: #666; font-size: 12px;">Session</div>
            <div style="margin-top: 10px;">
                <div style="font-family: monospace; font-size: 11px; color: #333;">
                    No objects in session
                </div>
            </div>
        </div>
        <div class="viewer-content" data-view="viewer">
            <div id="viewer-output-container"></div>
        </div>
        <div class="viewer-content" data-view="chat">
            <div style="color: #666; font-size: 12px;">Chat Assistant</div>
            <div style="margin-top: 10px;">
                <div style="color: #666; font-size: 12px;">
                    Chat interface coming soon...
                </div>
            </div>
        </div>
    </div>
`;

// Set up event delegation
document.addEventListener("click", (e) => {
  if (e.target.matches(".viewer-tab")) {
    const targetView = e.target.dataset.view;

    // Update active button
    document.querySelectorAll(".viewer-tab").forEach((btn) => {
      btn.classList.remove("active");
    });
    e.target.classList.add("active");

    // Update active content
    document.querySelectorAll(".viewer-content").forEach((content) => {
      if (content.dataset.view === targetView) {
        content.classList.add("active");
      } else {
        content.classList.remove("active");
      }
    });

    // Show/hide clear button for viewer tab
    const clearBtn = document.getElementById("clearViewerBtn");
    if (clearBtn) {
      clearBtn.style.display = targetView === "viewer" ? "block" : "none";
    }
  }

  if (e.target.id === "clearViewerBtn") {
    clearViewer();
  }
});

// Create Viewer layout
export const Viewer = new w2layout({
  name: "viewer",
  padding: 2,
  panels: [
    {
      type: "top",
      size: 25,
      resizable: false,
      style: hstyle,
      html: headerHTML,
      overflow: "hidden",
    },
    {
      type: "main",
      style: pstyle,
      html: mainHTML,
    },
  ],
});

// Add content to viewer
export function addToViewer(element, type = "general") {
  const container = document.getElementById("viewer-output-container");
  if (!container) return;

  // Wrap element in a container with styling
  const wrapper = document.createElement("div");
  wrapper.style.marginBottom = "10px";
  wrapper.style.borderBottom = "1px solid #eee";
  wrapper.style.paddingBottom = "10px";

  // Add timestamp/label
  const label = document.createElement("div");
  label.style.fontSize = "11px";
  label.style.color = "#666";
  label.style.marginBottom = "5px";
  label.textContent = `[${new Date().toLocaleTimeString()}] ${type}`;

  wrapper.appendChild(label);
  wrapper.appendChild(element);
  container.appendChild(wrapper);

  // Scroll to bottom
  const viewerContent = container.parentElement;
  if (viewerContent) {
    viewerContent.scrollTop = viewerContent.scrollHeight;
  }
}

// Clear viewer output
export function clearViewer() {
  const container = document.getElementById("viewer-output-container");
  if (container) {
    container.innerHTML = "";
  }
}

// Switch to a specific view
export function switchToView(viewName) {
  const button = document.querySelector(`.viewer-tab[data-view="${viewName}"]`);
  if (button) {
    button.click();
  }
}

// Update session content
export function updateSession(content) {
  const envDiv = document.querySelector('.viewer-content[data-view="session"]');
  if (envDiv) {
    envDiv.innerHTML = `
            <div style="color: #666; font-size: 12px;">Session</div>
            <div style="margin-top: 10px;">${content}</div>
        `;
  }
}

// Update chat content
export function updateChat(content) {
  const chatDiv = document.querySelector('.viewer-content[data-view="chat"]');
  if (chatDiv) {
    chatDiv.innerHTML = `
            <div style="color: #666; font-size: 12px;">Chat Assistant</div>
            <div style="margin-top: 10px;">${content}</div>
        `;
  }
}
