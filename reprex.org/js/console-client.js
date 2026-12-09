/**
 * Console Client (reprex.org)
 *
 * Client-side module for reprex.org to communicate with:
 * 1. R console sandbox (console.scrapeable.com) - executes R code
 * 2. Viewer sandbox (viewer.scrapeable.com) - renders plots, widgets, data
 *
 * Console output (plots, widgets, views) is automatically routed to the viewer.
 */

export class ConsoleClient {
  constructor(options = {}) {
    // Mode: 'editor' or 'chat' - controls where output is routed
    this.mode = options.mode || "editor";

    // Batch mode: when true, suppress individual message routing to output
    // (ChatClient will send batched messages instead)
    this.batchMode = false;

    // Console iframe config
    this.iframe = options.iframe || null;
    this.container = options.container || null;
    this.sandboxUrl = options.sandboxUrl || "__CONSOLE_ORIGIN__";
    this.sandboxOrigin = new URL(this.sandboxUrl).origin;
    this.isReady = false;
    this.crossOriginIsolated = false;
    this.pendingFsOperations = new Map();
    this.fsOperationId = 0;
    this.ownsIframe = false;

    // Viewer iframe config (editor mode)
    this.viewerIframe = options.viewerIframe || null;
    this.viewerContainer = options.viewerContainer || null;
    this.viewerUrl = options.viewerUrl || "__VIEWER_ORIGIN__";
    this.viewerOrigin = new URL(this.viewerUrl).origin;
    this.viewerReady = false;
    this.ownsViewerIframe = false;
    this.pendingViewerMessages = [];

    // Output iframe config (chat mode)
    this.outputIframe = options.outputIframe || null;
    this.outputContainer = options.outputContainer || null;
    this.outputUrl = options.outputUrl || "__OUTPUT_ORIGIN__";
    this.outputOrigin = new URL(this.outputUrl).origin;
    this.outputReady = false;
    this.ownsOutputIframe = false;
    this.pendingOutputMessages = [];

    // Publish: exclusion tracking
    this.excludedOutputBatches = new Set();
    this.excludedViewerItems = new Set();

    // Publish: viewer item tracking (editor mode)
    this.viewerItems = [];

    // Run history: every user-initiated code execution (for live publish replay)
    this.runHistory = [];

    // Pending operations (for terminal content, etc.)
    this.pendingOperations = new Map();
    this.operationId = 0;

    // Event handlers - Console
    this.onReady = options.onReady || (() => {});
    this.onStdout = options.onStdout || (() => {});
    this.onStderr = options.onStderr || (() => {});
    this.onPrompt = options.onPrompt || (() => {});
    this.onPager = options.onPager || (() => {});
    this.onSessionRefresh = options.onSessionRefresh || (() => {});
    this.onSessionMessage = options.onSessionMessage || (() => {});
    this.onError =
      options.onError || ((msg) => console.error("Console error:", msg));
    this.onClosed = options.onClosed || (() => {});

    // Event handlers - Viewer
    this.onViewerReady = options.onViewerReady || (() => {});
    this.onPlotRendered = options.onPlotRendered || (() => {});
    this.onWidgetRendered = options.onWidgetRendered || (() => {});
    this.onDataRendered = options.onDataRendered || (() => {});
    this.onViewerCleared = options.onViewerCleared || (() => {});
    this.onViewerError =
      options.onViewerError || ((msg) => console.error("Viewer error:", msg));

    // Event handlers - Output (chat mode)
    this.onOutputReady = options.onOutputReady || (() => {});
    this.onOutputError =
      options.onOutputError || ((msg) => console.error("Output error:", msg));

    // Legacy handlers (if user wants to intercept before routing to viewer)
    this.onPlot = options.onPlot || null;
    this.onHtml = options.onHtml || null;
    this.onView = options.onView || null;

    this._handleMessage = this._handleMessage.bind(this);
  }

  /**
   * Set the current mode ('editor' or 'chat')
   * This controls where R output is routed
   */
  setMode(mode) {
    if (mode !== "editor" && mode !== "chat") {
      console.warn("Invalid mode:", mode, '- must be "editor" or "chat"');
      return;
    }
    this.mode = mode;
  }

  async init() {
    // Add single message listener for both iframes
    window.addEventListener("message", this._handleMessage);

    // Initialize both iframes in parallel
    const consolePromise = this._initConsole();
    const viewerPromise = this._initViewer();

    // Wait for both, but console is required, viewer is optional
    try {
      await consolePromise;
    } catch (err) {
      window.removeEventListener("message", this._handleMessage);
      throw err;
    }

    // Viewer can fail without breaking everything
    try {
      await viewerPromise;
    } catch (err) {
      console.warn(
        "Viewer initialization failed, continuing without viewer:",
        err.message,
      );
    }

    return this;
  }

  async _initConsole() {
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        console.error("Timeout waiting for console ready message");
        reject(new Error("Console initialization timeout (30s)"));
      }, 30000);

      this._consoleReadyResolve = () => {
        clearTimeout(timeout);
        resolve();
      };
      this._consoleReadyReject = (err) => {
        clearTimeout(timeout);
        reject(err);
      };

      if (!this.iframe) {
        if (!this.container) {
          reject(
            new Error(
              "Either iframe or container must be provided for console",
            ),
          );
          return;
        }

        this.iframe = document.createElement("iframe");
        this.iframe.src = this.sandboxUrl;
        this.iframe.style.width = "100%";
        this.iframe.style.height = "100%";
        this.iframe.style.border = "none";
        this.ownsIframe = true;

        this.iframe.onerror = (e) => {
          console.error("Console iframe error:", e);
          reject(new Error("Failed to load console iframe"));
        };

        this.container.innerHTML = "";
        this.container.appendChild(this.iframe);
      }

      this._startConsoleInit();
    });
  }

  _startConsoleInit() {
    let initAttempts = 0;
    const maxAttempts = 10;

    const sendInit = () => {
      if (this.isReady) return;

      initAttempts++;
      this._sendToConsole({ type: "init" }, true);

      if (!this.isReady && initAttempts < maxAttempts) {
        setTimeout(sendInit, 500);
      } else if (!this.isReady && initAttempts >= maxAttempts) {
        console.error("Max console init attempts reached");
      }
    };

    if (this.iframe.contentWindow) {
      setTimeout(sendInit, 200);
    } else {
      this.iframe.onload = () => {
        setTimeout(sendInit, 200);
      };
    }
  }

  async _initViewer() {
    return new Promise((resolve, reject) => {
      // Viewer is optional - shorter timeout
      const timeout = setTimeout(() => {
        console.warn("Timeout waiting for viewer ready");
        reject(new Error("Viewer initialization timeout (15s)"));
      }, 15000);

      this._viewerReadyResolve = () => {
        clearTimeout(timeout);
        resolve();
      };
      this._viewerReadyReject = (err) => {
        clearTimeout(timeout);
        reject(err);
      };

      if (!this.viewerIframe && !this.viewerContainer) {
        // No viewer configured - that's OK
        clearTimeout(timeout);
        resolve();
        return;
      }

      if (!this.viewerIframe) {
        this.viewerIframe = document.createElement("iframe");
        this.viewerIframe.src = this.viewerUrl;
        this.viewerIframe.style.width = "100%";
        this.viewerIframe.style.height = "100%";
        this.viewerIframe.style.border = "none";
        this.viewerIframe.allow = "fullscreen";
        this.ownsViewerIframe = true;

        this.viewerIframe.onerror = (e) => {
          console.error("Viewer iframe error:", e);
          reject(new Error("Failed to load viewer iframe"));
        };

        this.viewerContainer.innerHTML = "";
        this.viewerContainer.appendChild(this.viewerIframe);
      }

      this._startViewerInit();
    });
  }

  _startViewerInit() {
    let initAttempts = 0;
    const maxAttempts = 10;

    const sendInit = () => {
      if (this.viewerReady) return;

      initAttempts++;
      this._sendToViewer({ type: "init" }, true);

      if (!this.viewerReady && initAttempts < maxAttempts) {
        setTimeout(sendInit, 500);
      } else if (!this.viewerReady && initAttempts >= maxAttempts) {
        console.warn("Max viewer init attempts reached");
      }
    };

    if (this.viewerIframe.contentWindow) {
      setTimeout(sendInit, 200);
    } else {
      this.viewerIframe.onload = () => {
        setTimeout(sendInit, 200);
      };
    }
  }

  /**
   * Initialize the output iframe (for chat mode)
   * Call this when entering chat mode for the first time
   */
  async initOutput() {
    if (this.outputReady) {
      return;
    }

    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        console.warn("Timeout waiting for output ready");
        reject(new Error("Output initialization timeout (15s)"));
      }, 15000);

      this._outputReadyResolve = () => {
        clearTimeout(timeout);
        resolve();
      };
      this._outputReadyReject = (err) => {
        clearTimeout(timeout);
        reject(err);
      };

      if (!this.outputIframe && !this.outputContainer) {
        clearTimeout(timeout);
        resolve();
        return;
      }

      if (!this.outputIframe) {
        this.outputIframe = document.createElement("iframe");
        this.outputIframe.src = this.outputUrl;
        this.outputIframe.style.width = "100%";
        this.outputIframe.style.height = "100%";
        this.outputIframe.style.border = "none";
        this.ownsOutputIframe = true;

        this.outputIframe.onerror = (e) => {
          console.error("Output iframe error:", e);
          reject(new Error("Failed to load output iframe"));
        };

        this.outputContainer.innerHTML = "";
        this.outputContainer.appendChild(this.outputIframe);
      }

      this._startOutputInit();
    });
  }

  _startOutputInit() {
    let initAttempts = 0;
    const maxAttempts = 10;

    const sendInit = () => {
      if (this.outputReady) return;

      initAttempts++;
      this._sendToOutput({ type: "init" }, true);

      if (!this.outputReady && initAttempts < maxAttempts) {
        setTimeout(sendInit, 500);
      } else if (!this.outputReady && initAttempts >= maxAttempts) {
        console.warn("Max output init attempts reached");
      }
    };

    if (this.outputIframe.contentWindow) {
      setTimeout(sendInit, 200);
    } else {
      this.outputIframe.onload = () => {
        setTimeout(sendInit, 200);
      };
    }
  }

  // ============ Message Handling ============

  _handleMessage(event) {
    // Route to appropriate handler based on origin
    if (event.origin === this.sandboxOrigin) {
      this._handleConsoleMessage(event);
    } else if (event.origin === this.viewerOrigin) {
      this._handleViewerMessage(event);
    } else if (event.origin === this.outputOrigin) {
      this._handleOutputMessage(event);
    }
    // Ignore messages from other origins
  }

  _handleConsoleMessage(event) {
    const { type, ...data } = event.data;

    switch (type) {
      case "ready":
        this.isReady = true;
        this.crossOriginIsolated = data.crossOriginIsolated;
        if (!data.crossOriginIsolated) {
          console.warn("Console sandbox is not cross-origin isolated.");
        }
        this.onReady();
        this._consoleReadyResolve?.();
        break;

      case "exec-started":
        // Sandbox acknowledged execution start — set execId on current batch
        this.onExecStarted?.(data.execId);
        break;

      case "stdout":
        // In chat mode, route to output (unless batch mode - ChatClient handles batching)
        if (this.mode === "chat" && !this.batchMode) {
          this._routeToOutput({ type: "stdout", data: data.data });
        }
        this.onStdout(data.data, data.execId);
        break;

      case "stderr":
        // In chat mode, route to output (unless batch mode - ChatClient handles batching)
        if (this.mode === "chat" && !this.batchMode) {
          this._routeToOutput({ type: "stderr", data: data.data });
        }
        this.onStderr(data.data, data.execId);
        break;

      case "prompt":
        this.onPrompt(data.data, data.execId);
        break;

      // === Viewer content - route based on mode ===
      case "plot":
        // Call legacy handler if provided
        this.onPlot?.(data.dataUrl, data.width, data.height);
        // Route based on mode (unless batch mode)
        if (this.mode === "chat" && !this.batchMode) {
          this._routeToOutput({
            type: "render:plot",
            dataUrl: data.dataUrl,
            width: data.width,
            height: data.height,
          });
        } else if (this.mode === "editor") {
          this._routeToViewer({
            type: "render:plot",
            dataUrl: data.dataUrl,
            width: data.width,
            height: data.height,
          });
        }
        break;

      case "html":
        // Call legacy handler if provided
        this.onHtml?.(data.content);
        // Route based on mode (unless batch mode)
        if (this.mode === "chat" && !this.batchMode) {
          this._routeToOutput({ type: "render:widget", html: data.content });
        } else if (this.mode === "editor") {
          this._routeToViewer({ type: "render:widget", html: data.content });
        }
        break;

      case "view":
        // Call legacy handler if provided
        this.onView?.(data.data, data.title);
        // Route based on mode (unless batch mode)
        if (this.mode === "chat" && !this.batchMode) {
          this._routeToOutput({
            type: "render:data",
            data: data.data,
            title: data.title,
          });
        } else if (this.mode === "editor") {
          this._routeToViewer({
            type: "render:data",
            data: data.data,
            title: data.title,
          });
        }
        break;

      case "pager":
        this.onPager(data.content);
        break;

      case "session:state":
        // If this has an id, it's a response to a requestSessionState() call —
        // resolve the pending operation AND fire the refresh handler.
        if (data.id && this.pendingOperations.has(data.id)) {
          this._handleOperationResult(data);
        }
        this.onSessionRefresh({ type, ...data });
        break;

      case "session:refresh":
        this.onSessionRefresh({ type });
        break;

      case "objects:result":
      case "packages:result":
      case "str:result":
      case "remove:result":
      case "files:result":
        this.onSessionMessage({ type, ...data });
        break;

      case "terminal-content:result":
      case "completion:result":
      case "eval-capture:result":
        this._handleOperationResult(data);
        break;

      case "error":
        // In chat mode, also route errors to output
        if (this.mode === "chat") {
          this._routeToOutput({ type: "error", message: data.message });
        }
        if (data.id) {
          // Check if this is for a pending operation
          if (this.pendingOperations.has(data.id)) {
            this._handleOperationResult({
              ...data,
              success: false,
              error: data.message,
            });
          } else {
            this.onSessionMessage({ type, ...data });
          }
        } else {
          this.onError(data.message);
        }
        break;

      case "closed":
        this.isReady = false;
        this.onClosed();
        break;

      case "fs:result":
        this._handleFsResult(data);
        break;

      default:
        break;
    }
  }

  _handleViewerMessage(event) {
    const { type, ...data } = event.data;

    switch (type) {
      case "viewer:loaded":
        this._sendToViewer({ type: "init" }, true);
        break;

      case "viewer:ready":
        this.viewerReady = true;
        this.onViewerReady();
        this._viewerReadyResolve?.();
        this._flushPendingViewerMessages();
        break;

      case "viewer:plot:rendered":
        this.onPlotRendered();
        break;

      case "viewer:widget:rendered":
        this.onWidgetRendered();
        break;

      case "viewer:data:rendered":
        this.onDataRendered();
        break;

      case "viewer:exclude":
        if (data.excluded) {
          this.excludedViewerItems.add(data.index);
        } else {
          this.excludedViewerItems.delete(data.index);
        }
        break;

      case "viewer:cleared":
        this.onViewerCleared();
        break;

      case "viewer:error":
        this.onViewerError(data.message);
        break;

      default:
        // Ignore unrecognized viewer messages
        break;
    }
  }

  _handleOutputMessage(event) {
    const { type, ...data } = event.data;

    switch (type) {
      case "output:loaded":
        this._sendToOutput({ type: "init" }, true);
        break;

      case "output:ready":
        this.outputReady = true;
        this.onOutputReady();
        this._outputReadyResolve?.();
        this._flushPendingOutputMessages();
        break;

      case "output:error":
        this.onOutputError(data.message);
        break;

      case "output:rerun":
        // Dispatch event for ChatClient to handle re-run
        document.dispatchEvent(
          new CustomEvent("output:rerun", {
            detail: { code: data.code, batchId: data.batchId },
          }),
        );
        break;

      case "output:exclude":
        if (data.excluded) {
          this.excludedOutputBatches.add(data.batchId);
        } else {
          this.excludedOutputBatches.delete(data.batchId);
        }
        break;

      case "output:batch:rendered":
        // Could track this if needed
        break;

      default:
        // Ignore unrecognized output messages
        break;
    }
  }

  // ============ Message Sending ============

  _sendToConsole(message, useWildcard = false) {
    if (!this.iframe?.contentWindow) {
      console.error("Cannot send to console - iframe not available");
      return;
    }
    const targetOrigin = useWildcard ? "*" : this.sandboxOrigin;
    this.iframe.contentWindow.postMessage(message, targetOrigin);
  }

  _sendToViewer(message, useWildcard = false) {
    if (!this.viewerIframe?.contentWindow) {
      console.error("Cannot send to viewer - iframe not available");
      return;
    }
    const targetOrigin = useWildcard ? "*" : this.viewerOrigin;
    this.viewerIframe.contentWindow.postMessage(message, targetOrigin);
  }

  _sendToOutput(message, useWildcard = false) {
    if (!this.outputIframe?.contentWindow) {
      console.error("Cannot send to output - iframe not available");
      return;
    }
    const targetOrigin = useWildcard ? "*" : this.outputOrigin;
    this.outputIframe.contentWindow.postMessage(message, targetOrigin);
  }

  _routeToViewer(message) {
    // Track viewer items for publish
    if (message.type === "render:plot" || message.type === "render:widget" || message.type === "render:data") {
      this.viewerItems.push({ ...message });
    }

    if (this.viewerReady) {
      this._sendToViewer(message);
    } else if (this.viewerIframe) {
      // Queue until viewer is ready
      this.pendingViewerMessages.push(message);
    } else {
      console.warn("No viewer configured, dropping message:", message.type);
    }
  }

  _routeToOutput(message) {
    if (this.outputReady) {
      this._sendToOutput(message);
    } else if (this.outputIframe) {
      // Queue until output is ready
      this.pendingOutputMessages.push(message);
    } else {
      console.warn("No output configured, dropping message:", message.type);
    }
  }

  _flushPendingViewerMessages() {
    if (this.pendingViewerMessages.length > 0) {
      for (const msg of this.pendingViewerMessages) {
        this._sendToViewer(msg);
      }
      this.pendingViewerMessages = [];
    }
  }

  _flushPendingOutputMessages() {
    if (this.pendingOutputMessages.length > 0) {
      for (const msg of this.pendingOutputMessages) {
        this._sendToOutput(msg);
      }
      this.pendingOutputMessages = [];
    }
  }

  // ============ Generic Operation Handling ============

  _handleOperationResult(data) {
    const { id, ...result } = data;
    const pending = this.pendingOperations.get(id);

    if (pending) {
      this.pendingOperations.delete(id);
      if (result.error) {
        pending.reject(new Error(result.error));
      } else {
        pending.resolve(result);
      }
    }
  }

  _operation(message, timeout = 10000) {
    return new Promise((resolve, reject) => {
      const id = `op_${++this.operationId}`;
      this.pendingOperations.set(id, { resolve, reject });
      this._sendToConsole({ ...message, id });

      setTimeout(() => {
        if (this.pendingOperations.has(id)) {
          this.pendingOperations.delete(id);
          reject(new Error("Operation timeout"));
        }
      }, timeout);
    });
  }

  // ============ Public API - Console ============

  /**
   * Send a message to the console sandbox
   */
  send(message) {
    this._sendToConsole(message);
  }

  /**
   * Execute R code
   * @param {string} code - R code to execute
   * @param {object} options - { trackHistory: true } to record in run history (default: true)
   */
  execute(code, { trackHistory = true } = {}) {
    if (!this.isReady) {
      throw new Error("Console not ready");
    }
    if (trackHistory) {
      this.runHistory.push({ code, timestamp: Date.now() });
    }
    this._sendToConsole({ type: "execute", code });
  }

  /**
   * Execute R code with pre-bound variables.
   * Data values are bound to .GlobalEnv via WebR's bind API, bypassing the R parser.
   * After execution, __var__ plumbing is cleaned up automatically.
   *
   * @param {string} code - R code template with __var__ placeholders
   * @param {object} bindings - { __name__: value } map of variables to bind
   */
  executeWithBindings(code, bindings) {
    if (!this.isReady) {
      throw new Error("Console not ready");
    }
    this._sendToConsole({ type: "exec-with-bindings", code, bindings });
  }

  /**
   * Silent R evaluation with captured output.
   * Returns { stdout } on success or throws on error.
   * 30s timeout since library() may need to download packages.
   */
  async evalCapture(code) {
    if (!this.isReady) throw new Error("Console not ready");
    return this._operation({ type: "eval-capture", code }, 30000);
  }

  /**
   * Interrupt R execution
   * Note: This may not work reliably with WebR via postMessage
   */
  interrupt() {
    this._sendToConsole({ type: "interrupt" });
  }

  /**
   * Clear console output
   */
  clear() {
    this._sendToConsole({ type: "clear" });
  }

  /**
   * Resize terminal
   */
  resize(cols, rows) {
    this._sendToConsole({ type: "resize", cols, rows });
  }

  /**
   * Request full session state (objects, packages, files) from the sandbox.
   * Returns a Promise that resolves when the state arrives.
   */
  async requestSessionState() {
    if (!this.isReady) return null;
    return this._operation({ type: "get:session" });
  }

  /**
   * Get terminal content (for copying)
   * @returns {Promise<string>} The terminal content as a string
   */
  async getTerminalContent() {
    if (!this.isReady) {
      throw new Error("Console not ready");
    }
    const result = await this._operation({ type: "get:terminal-content" });
    return result.content;
  }

  /**
   * Copy terminal content to clipboard
   * @returns {Promise<string>} The copied content
   */
  async copyTerminalContent() {
    const content = await this.getTerminalContent();
    await navigator.clipboard.writeText(content);
    return content;
  }

  // ============ Public API - Viewer ============

  /**
   * Clear the viewer
   */
  clearViewer() {
    this.viewerItems = [];
    this.excludedViewerItems.clear();
    this._routeToViewer({ type: "clear" });
  }

  /**
   * Manually render a plot in the viewer
   */
  renderPlot(dataUrl, width, height) {
    this._routeToViewer({ type: "render:plot", dataUrl, width, height });
  }

  /**
   * Manually render an HTML widget in the viewer
   */
  renderWidget(html) {
    this._routeToViewer({ type: "render:widget", html });
  }

  /**
   * Manually render data in the viewer
   */
  renderData(data, title) {
    this._routeToViewer({ type: "render:data", data, title });
  }

  /**
   * Check if viewer is ready
   */
  get isViewerReady() {
    return this.viewerReady;
  }

  // ============ Public API - Output ============

  /**
   * Clear the output
   */
  clearOutput() {
    this.excludedOutputBatches.clear();
    this._routeToOutput({ type: "clear" });
  }

  /**
   * Check if output is ready
   */
  get isOutputReady() {
    return this.outputReady;
  }

  // ============ Public API - Publish ============

  getExcludedOutputBatches() {
    return new Set(this.excludedOutputBatches);
  }

  getExcludedViewerItems() {
    return new Set(this.excludedViewerItems);
  }

  getViewerItems() {
    return [...this.viewerItems];
  }

  getRunHistory() {
    return [...this.runHistory];
  }

  clearRunHistory() {
    this.runHistory = [];
  }

  // ============ Completion API ============

  /**
   * Get general completions for an R code line.
   * Returns raw toJs() output from .reprex.complete().
   */
  async rComplete(line, cursorCol) {
    const result = await this._operation(
      { type: "completion:complete", line, cursorCol },
      5000
    );
    return result.data;
  }

  /**
   * Get function signature (name, args, signature string).
   * Returns raw toJs() output from .reprex.signature().
   */
  async rSignature(fnName) {
    const result = await this._operation(
      { type: "completion:signature", fnName },
      5000
    );
    return result.data;
  }

  /**
   * Get rich exports for a package namespace.
   * Returns raw toJs() output from .reprex.pkg_exports().
   */
  async rPkgExports(pkgName) {
    const result = await this._operation(
      { type: "completion:pkg-exports", pkgName },
      5000
    );
    return result.data;
  }

  /**
   * Get member completions for an object ($ @ [[).
   * Returns raw toJs() output from .reprex.members().
   */
  async rMembers(objName) {
    const result = await this._operation(
      { type: "completion:members", objName },
      5000
    );
    return result.data;
  }

  // ============ File System Operations ============

  _handleFsResult(data) {
    const { id, ...result } = data;
    const pending = this.pendingFsOperations.get(id);

    if (pending) {
      this.pendingFsOperations.delete(id);
      if (result.success) {
        pending.resolve(result);
      } else {
        pending.reject(new Error(result.error || "Unknown error"));
      }
    }
  }

  _fsOperation(message) {
    return new Promise((resolve, reject) => {
      const id = `fs_${++this.fsOperationId}`;
      this.pendingFsOperations.set(id, { resolve, reject });
      this._sendToConsole({ ...message, id });

      setTimeout(() => {
        if (this.pendingFsOperations.has(id)) {
          this.pendingFsOperations.delete(id);
          reject(new Error("File system operation timeout"));
        }
      }, 30000);
    });
  }

  async writeFile(path, content, encoding = "utf8") {
    return this._fsOperation({ type: "fs:write", path, content, encoding });
  }

  async readFile(path, encoding = "utf8") {
    const result = await this._fsOperation({ type: "fs:read", path, encoding });
    return result.content;
  }

  async deleteFile(path) {
    return this._fsOperation({ type: "fs:delete", path });
  }

  async deleteDirectory(path) {
    return this._fsOperation({ type: "fs:rmdir", path });
  }

  async listFiles(path = "/home/web_user") {
    const result = await this._fsOperation({ type: "fs:list", path });
    return result.files;
  }

  async createDirectory(path) {
    return this._fsOperation({ type: "fs:mkdir", path });
  }

  async renamePath(oldPath, newPath) {
    return this._fsOperation({ type: "fs:rename", oldPath, newPath });
  }

  async syncFiles(files) {
    return this._fsOperation({ type: "fs:sync", files });
  }

  // ============ Cleanup ============

  destroy() {
    window.removeEventListener("message", this._handleMessage);

    if (this.ownsIframe && this.iframe) {
      this.iframe.remove();
    }

    if (this.ownsViewerIframe && this.viewerIframe) {
      this.viewerIframe.remove();
    }

    if (this.ownsOutputIframe && this.outputIframe) {
      this.outputIframe.remove();
    }

    this.iframe = null;
    this.viewerIframe = null;
    this.outputIframe = null;
    this.isReady = false;
    this.viewerReady = false;
    this.outputReady = false;
    this.pendingFsOperations.clear();
    this.pendingOperations.clear();
    this.pendingViewerMessages = [];
    this.pendingOutputMessages = [];
  }

  get ready() {
    return this.isReady;
  }
}
