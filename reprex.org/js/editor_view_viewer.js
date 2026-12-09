// Track if initialized
let initialized = false;

/**
 * Initialize the viewer container with toolbar
 */
function initViewerContainer() {
  const container = document.getElementById("viewer-output-container");
  if (!container) return null;

  if (!initialized) {
    container.className = "viewer-container";
    container.innerHTML = `
            <div class="viewer-toolbar">
                <button class="viewer-clear-btn" id="viewer-clear" title="Clear All">
                    <i class="fa-solid fa-trash"></i>
                </button>
            </div>
            <div class="viewer-content-area" id="viewer-content-area">
                <div class="viewer-placeholder">
                    <i class="fa-solid fa-image"></i>
                    Plots, widgets, apps will appear here
                </div>
            </div>
        `;

    document
      .getElementById("viewer-clear")
      ?.addEventListener("click", clearViewer);
    initialized = true;
  }

  return document.getElementById("viewer-content-area");
}

/**
 * Add content to the viewer
 * @param {HTMLElement} element - The element to add (img, iframe, etc.)
 * @param {string} type - Type of content: 'plot', 'widget', 'data', 'output'
 */
export function addToViewer(element, type = "output") {
  // Use setTimeout to ensure DOM is ready after view switch
  setTimeout(() => {
    const contentArea = initViewerContainer();
    if (!contentArea) return;

    // Remove placeholder if present
    const placeholder = contentArea.querySelector(".viewer-placeholder");
    if (placeholder) placeholder.remove();

    // Create wrapper - minimal styling, let content size itself
    const wrapper = document.createElement("div");
    wrapper.className = "viewer-item";
    wrapper.appendChild(element);
    contentArea.appendChild(wrapper);

    // Scroll to the new content
    contentArea.scrollTop = contentArea.scrollHeight;
  }, 0);
}

/**
 * Clear all viewer outputs
 */
export function clearViewer() {
  const contentArea = document.getElementById("viewer-content-area");
  if (contentArea) {
    contentArea.innerHTML = `
            <div class="viewer-placeholder">
                <i class="fa-solid fa-image"></i>
                Plots and widgets will appear here
            </div>
        `;
  }
}

/**
 * Get the current item count
 * @returns {number}
 */
export function getViewerItemCount() {
  const contentArea = document.getElementById("viewer-content-area");
  if (!contentArea) return 0;
  return contentArea.querySelectorAll(".viewer-item").length;
}
