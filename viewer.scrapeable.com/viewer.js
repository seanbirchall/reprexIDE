/**
 * Viewer Sandbox
 * 
 * Isolated viewer for rendering plots and HTML widgets.
 * Stacks all content vertically as it comes in.
 * 
 * Accepts messages from:
 *   - Parent (reprex.org) for relay or control
 *   - Sibling iframe (scrapeable.com console) for direct content
 */

// Allowed origins
const ALLOWED_ORIGINS = [
  '__REPREX_ORIGIN__',
  '__REPREX_WWW_ORIGIN__',
  // Development
  'http://127.0.0.1:5001'
];

// State
let parentOrigin = null;
let consoleOrigin = null;
let viewerItemIndex = 0;

// DOM references
const contentArea = document.getElementById('viewer-content-area');

/**
 * Check if origin is allowed
 */
function isAllowedOrigin(origin) {
  if (ALLOWED_ORIGINS.includes(origin)) return true;
  return false;
}

/**
 * Send message to parent
 */
function sendToParent(message) {
  if (parentOrigin && window.parent !== window) {
    window.parent.postMessage(message, parentOrigin);
  }
}

/**
 * Remove placeholder if present
 */
function removePlaceholder() {
  const placeholder = contentArea.querySelector('.viewer-placeholder');
  if (placeholder) placeholder.remove();
}

/**
 * Show placeholder if no content
 */
function showPlaceholder() {
  if (contentArea.children.length === 0) {
    contentArea.innerHTML = `
      <div class="placeholder">
        <i class="fa-solid fa-image placeholder-icon"></i>
        <p class="placeholder-text">Plots, widgets, apps will appear here</p>
      </div>
    `;
  }
}

/**
 * Add content to the viewer
 * @param {HTMLElement} element - The element to add (img, iframe, etc.)
 */
function addToViewer(element) {
  removePlaceholder();

  // Create wrapper - minimal styling, let content size itself
  const wrapper = document.createElement('div');
  wrapper.className = 'viewer-item';
  const idx = viewerItemIndex++;
  wrapper.dataset.index = idx;
  wrapper.appendChild(element);

  // Exclude toggle button
  const excludeBtn = document.createElement('button');
  excludeBtn.className = 'viewer-exclude-btn';
  excludeBtn.innerHTML = '<i class="fa-solid fa-trash-can"></i>';
  excludeBtn.title = 'Exclude from publish';
  excludeBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    const isExcluded = wrapper.classList.toggle('excluded');
    excludeBtn.title = isExcluded ? 'Include in publish' : 'Exclude from publish';
    sendToParent({
      type: 'viewer:exclude',
      index: idx,
      excluded: isExcluded,
    });
  });
  wrapper.appendChild(excludeBtn);

  // Fullscreen toggle button
  const fsBtn = document.createElement('button');
  fsBtn.className = 'viewer-fs-btn';
  fsBtn.innerHTML = '<i class="fa-solid fa-expand"></i>';
  fsBtn.addEventListener('click', () => {
    if (document.fullscreenElement === wrapper) {
      document.exitFullscreen();
    } else {
      wrapper.requestFullscreen().catch(() => {});
    }
  });
  wrapper.appendChild(fsBtn);

  contentArea.appendChild(wrapper);

  // Scroll to the new content
  contentArea.scrollTop = contentArea.scrollHeight;
}

// Update icon when entering/exiting fullscreen
document.addEventListener('fullscreenchange', () => {
  const fsEl = document.fullscreenElement;
  document.querySelectorAll('.viewer-fs-btn').forEach(btn => {
    const inFs = btn.parentElement === fsEl;
    btn.innerHTML = inFs
      ? '<i class="fa-solid fa-compress"></i>'
      : '<i class="fa-solid fa-expand"></i>';
  });
});

/**
 * Render a plot
 */
function renderPlot(dataUrl, width, height) {
  const img = document.createElement('img');
  img.src = dataUrl;
  img.alt = 'R Plot';

  // Let CSS handle sizing — width: 100% fills container,
  // height: auto preserves the canvas aspect ratio (4:3)
  img.style.width = '100%';
  img.style.height = 'auto';

  addToViewer(img);
  sendToParent({ type: 'viewer:plot:rendered' });
}

/**
 * Render an HTML widget (sandboxed)
 */
function renderWidget(html) {
  const iframe = document.createElement('iframe');
  // allow-scripts: widget JS can run
  // NO allow-same-origin: can't access viewer.scrapeable.com
  iframe.sandbox = 'allow-scripts allow-popups';
  // srcdoc iframes have an opaque origin and no referrer policy by default.
  // External tile servers (OpenStreetMap, etc.) require a Referer header.
  iframe.referrerPolicy = "strict-origin-when-cross-origin";
  iframe.srcdoc = html;
  
  addToViewer(iframe);
  sendToParent({ type: 'viewer:widget:rendered' });
}

/**
 * Render a data view
 */
function renderData(data, title) {
  const container = document.createElement('div');
  container.className = 'data-view';
  
  if (title) {
    const titleEl = document.createElement('h4');
    titleEl.textContent = title;
    container.appendChild(titleEl);
  }
  
  const pre = document.createElement('pre');
  pre.textContent = typeof data === 'string' ? data : JSON.stringify(data, null, 2);
  container.appendChild(pre);
  
  addToViewer(container);
  sendToParent({ type: 'viewer:data:rendered' });
}

/**
 * Clear all viewer outputs
 */
function clearViewer() {
  viewerItemIndex = 0;
  contentArea.innerHTML = `
    <div class="viewer-placeholder">
      <i class="fa-solid fa-image"></i>
      Plots, widgets, apps will appear here
    </div>
  `;
  sendToParent({ type: 'viewer:cleared' });
}

/**
 * Get the current item count
 * @returns {number}
 */
function getViewerItemCount() {
  return contentArea.querySelectorAll('.viewer-item').length;
}

/**
 * Handle incoming messages
 */
function handleMessage(event) {
  if (!isAllowedOrigin(event.origin)) {
    console.warn('Message from untrusted origin:', event.origin);
    return;
  }
  
  // Track origins
  if (event.source === window.parent) {
    parentOrigin = event.origin;
  } else {
    consoleOrigin = event.origin;
  }
  
  const { type, ...data } = event.data;
  
  switch (type) {
    case 'init':
      sendToParent({ type: 'viewer:ready' });
      break;
      
    case 'render:plot':
    case 'plot':
      renderPlot(data.dataUrl, data.width, data.height);
      break;
      
    case 'render:widget':
    case 'widget':
    case 'html':
      renderWidget(data.html || data.content);
      break;
      
    case 'render:data':
    case 'view':
      renderData(data.data, data.title);
      break;
      
    case 'clear':
      clearViewer();
      break;
      
    default:
      break;
  }
}

// Event listeners
window.addEventListener('message', handleMessage);

// Notify parent we're loaded
if (window.parent !== window) {
  window.parent.postMessage({ type: 'viewer:loaded' }, '*');
}

// Debug / public API
window.viewer = {
  clearViewer,
  renderPlot,
  renderWidget,
  renderData,
  getItemCount: getViewerItemCount
};