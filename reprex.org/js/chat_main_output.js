// chat_output.js
//
// Container for the output.scrapeable.com iframe (chat mode).
// R outputs flow: console.scrapeable.com -> reprex.org -> output.scrapeable.com
//
// This module just provides the container div - ConsoleClient manages the iframe.

import { w2layout } from "/lib/js/w2ui.js";
import { hstyle, pstyle } from "/js/utils.js";

// ============================================================================
// HTML TEMPLATES
// ============================================================================

const headerHTML = `
  <div class="header-panel">
    <span class="header-panel-text">Output</span>
    <div class="header-panel-flex">
      <button id="chat-output-publish" class="button-icon" title="Publish Output">
        <i class="fa fa-share-nodes"></i>
      </button>
      <button id="chat-output-clear" class="button-icon" title="Clear Output">
        <i class="fa-solid fa-broom"></i>
      </button>
    </div>
  </div>
`;

const mainHTML = `
  <div id="output-container" style="width: 100%; height: 100%;"></div>
`;

// ============================================================================
// W2UI LAYOUT
// ============================================================================

export const ChatOutput = new w2layout({
  name: "chatOutput",
  padding: 0,
  panels: [
    {
      type: "top",
      size: 32,
      resizable: false,
      style: hstyle,
      html: headerHTML,
      overflow: "hidden",
    },
    { type: "main", style: pstyle, html: mainHTML, overflow: "hidden" },
  ],
  onRender(event) {
    event.done(() => {
      // Wire up publish button
      const publishBtn = document.getElementById("chat-output-publish");
      if (publishBtn) {
        publishBtn.onclick = () => {
          document.dispatchEvent(new CustomEvent("header:publish", { detail: { source: "output" } }));
        };
      }

      // Wire up clear button
      const clearBtn = document.getElementById("chat-output-clear");
      if (clearBtn) {
        clearBtn.onclick = () => {
          // Import dynamically to avoid circular dependency
          import("/js/editor_console.js").then(({ clearOutput }) => {
            clearOutput();
          });
        };
      }
    });
  },
});
