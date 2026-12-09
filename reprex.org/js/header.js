// header.js
import { w2layout } from "/lib/js/w2ui.js";
import { setMode, toggleSidebar, getSidebarState } from "/app.js";
import { escapeHtml, escapeAttr } from "/js/utils.js";

const uiMain = `
  <div class="header-bar">
    <div class="header-left">
      <div class="header-logo-wrapper">
        <img src="/img/logo.svg" alt="Logo" class="header-logo">
        <span class="header-logo-text">reprex<span>.org</span></span>
      </div>
      <div class="header-divider"></div>
      <button class="header-btn header-btn-icon header-sidebar-toggle" id="header-sidebar-toggle" title="Toggle Sidebar">
        <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16" class="sidebar-toggle-icon" aria-hidden="true" role="img">
          <path fill-rule="evenodd" d="M11.354 1.646a.5.5 0 0 1 0 .708L5.707 8l5.647 5.646a.5.5 0 0 1-.708.708l-6-6a.5.5 0 0 1 0-.708l6-6a.5.5 0 0 1 .708 0z"></path>
        </svg>
      </button>
      <button class="header-btn header-btn-text" id="header-file" title="File Menu">
        <i class="fa fa-bars" style="margin-right: 4px; font-size: 11px;"></i>
        <span>File</span>
      </button>
      <div class="header-dropdown hidden" id="file-dropdown">
        <button class="header-dropdown-item" id="header-save">
          <i class="fa fa-floppy-disk"></i> Save Project
        </button>
        <button class="header-dropdown-item" id="header-new">
          <i class="fa fa-file-circle-plus"></i> New Project
        </button>
        <button class="header-dropdown-item" id="header-load">
          <i class="fa fa-folder-open"></i> Load Project
        </button>
      </div>
      <button class="header-btn header-btn-action" id="header-library" title="R Package Library Settings">
        <i class="fa fa-cubes"></i>
        <span>Library</span>
      </button>
      <button class="header-btn header-btn-text header-openrouter-btn" id="header-openrouter" title="Connect OpenRouter to Chat">
        <i class="fa fa-plug" style="margin-right: 4px; font-size: 11px;"></i>
        <span>Connect OpenRouter</span>
      </button>
    </div>

    <div class="header-center">
      <div class="header-mode-toggle">
        <button class="header-mode-btn active" id="header-editor" title="Editor Interface">Editor</button>
        <button class="header-mode-btn" id="header-chat" title="Chat Interface">Chat</button>
      </div>
      <button class="header-btn header-btn-run" id="header-run" title="Run Code">
        <i class="fa fa-play"></i>
        <span>Run</span>
      </button>
    </div>

    <div class="header-right">
      <button class="header-btn header-btn-action" id="header-webinspect" title="WebInspect">
        <i class="fa fa-tower-broadcast"></i>
        <span id="wi-btn-label">WebInspect</span>
      </button>
      <button class="header-btn header-btn-action" id="header-submit" title="Submit New Client Spec">
        <i class="fa fa-clipboard-list"></i>
        <span>New Domain</span>
      </button>
      <button class="header-btn header-btn-action" id="header-share" title="Share Project">
        <i class="fa fa-share-nodes"></i>
        <span>Share</span>
      </button>
      <div class="header-divider"></div>
      <div class="header-auth-wrapper" id="header-auth-wrapper">
        <!-- Unauthenticated: sign-in button -->
        <button class="header-btn header-btn-icon" id="header-user-unauth" title="Sign In">
          <i class="fa fa-user"></i>
        </button>
        <!-- Authenticated: user button with tier chip (hidden initially) -->
        <button class="header-user-btn" id="header-user-auth" style="display:none;">
          <i class="fa fa-user-check" style="font-size:11px;"></i>
          <span class="tier-chip free" id="userTierChip">Free</span>
        </button>
        <!-- Auth dropdown (shown on click for unauthenticated) -->
        <div class="auth-dropdown hidden" id="auth-dropdown"></div>
      </div>
    </div>
  </div>
`;

// ─── State ────────────────────────────────────────────────────────────────────

const headerState = {
  tier: "free",       // 'free' | 'pro'
  source: "byok",     // 'byok' | 'platform'
  byokConnected: false,
  orPopOpen: false,
  userDDOpen: false,
  authUser: null,
};

export const Header = new w2layout({
  name: "header",
  padding: 0,
  panels: [
    {
      type: "main",
      html: uiMain,
      overflow: "hidden",
    },
  ],
  onRender(event) {
    event.done(() => {
      const editorBtn = document.getElementById("header-editor");
      const chatBtn = document.getElementById("header-chat");
      const runBtn = document.getElementById("header-run");
      const sidebarToggle = document.getElementById("header-sidebar-toggle");

      editorBtn.onclick = () => {
        editorBtn.classList.add("active");
        chatBtn.classList.remove("active");
        runBtn.style.display = "flex";
        setMode("editor");
        document.dispatchEvent(
          new CustomEvent("mode:change", { detail: { mode: "editor" } }),
        );
      };

      chatBtn.onclick = () => {
        chatBtn.classList.add("active");
        editorBtn.classList.remove("active");
        runBtn.style.display = "none";
        setMode("chat");
        document.dispatchEvent(
          new CustomEvent("mode:change", { detail: { mode: "chat" } }),
        );
      };

      runBtn.onclick = () => {
        document.dispatchEvent(new CustomEvent("header:run"));
      };

      sidebarToggle.onclick = () => {
        const isVisible = toggleSidebar();
        sidebarToggle.classList.toggle("collapsed", !isVisible);
      };

      // --- File dropdown ---
      const fileBtn = document.getElementById("header-file");
      const fileDropdown = document.getElementById("file-dropdown");
      document.body.appendChild(fileDropdown);

      fileBtn.onclick = (e) => {
        e.stopPropagation();
        const rect = fileBtn.getBoundingClientRect();
        fileDropdown.style.top = `${rect.bottom + 4}px`;
        fileDropdown.style.left = `${rect.left}px`;
        fileDropdown.classList.toggle("hidden");
        closeOrPop();
        closeUserDD();
        signInDropdown.classList.add("hidden");
      };

      fileDropdown.addEventListener("click", (e) => {
        e.stopPropagation();
        const item = e.target.closest(".header-dropdown-item");
        if (!item) return;

        fileDropdown.classList.add("hidden");

        switch (item.id) {
          case "header-save":
            document.dispatchEvent(new CustomEvent("header:save"));
            break;
          case "header-new":
            document.dispatchEvent(new CustomEvent("header:newProject"));
            break;
          case "header-load":
            document.dispatchEvent(new CustomEvent("header:loadProject"));
            break;
        }
      });

      // --- OpenRouter button + popover ---
      const openrouterBtn = document.getElementById("header-openrouter");

      // Create the popover and append to body (escapes w2ui overflow)
      const orPopover = document.createElement("div");
      orPopover.className = "or-popover";
      orPopover.id = "orPop";
      orPopover.innerHTML = `
        <div class="op-header">
          <div class="or-dot off" id="opDot"></div>
          <span class="op-title" id="opTitle">OpenRouter</span>
        </div>
        <div class="op-body">
          <div class="op-row" id="opRowPlatform">
            <div class="op-radio" id="opRdPlatform"></div>
            <span class="op-radio-label">Platform</span>
            <span class="op-radio-hint" id="opHintPlatform">upgrade required</span>
          </div>
          <div class="op-row" id="opRowByok">
            <div class="op-radio sel" id="opRdByok"></div>
            <span class="op-radio-label">Your own key</span>
            <span class="op-radio-hint ok" id="opHintByok" style="display:none;">✓ connected</span>
          </div>
          <div class="op-byok-detail show" id="opByokDetail">
            <div class="op-byok-inner">
              <span class="op-byok-label">OpenRouter <b id="opByokStatus">· not connected</b></span>
              <button class="op-byok-btn" id="opByokBtn">Connect</button>
            </div>
          </div>
        </div>
        <div class="op-upgrade" id="opUpgrade" style="display:none;">
          <div class="op-upgrade-copy" id="opUpgradeCopy"></div>
          <button class="op-upgrade-btn" id="opUpgradeBtn"></button>
        </div>
      `;
      document.body.appendChild(orPopover);

      // Create the user dropdown and append to body
      const userDropdown = document.createElement("div");
      userDropdown.className = "user-dropdown";
      userDropdown.id = "userDD";
      userDropdown.innerHTML = `
        <div class="dd-top">
          <div class="dd-email" id="ddEmail"></div>
          <div class="dd-plan-row">
            <span class="dd-plan-label">Plan</span>
            <span class="tier-chip free" id="ddTierChip">Free</span>
          </div>
        </div>
        <div class="dd-upgrade" id="ddUpgrade">
          <div class="dd-upgrade-copy" id="ddUpgradeCopy"></div>
          <button class="dd-upgrade-cta" id="ddUpgradeCta"></button>
        </div>
        <div class="dd-footer">
          <button class="dd-item" id="dd-settings">
            <i class="fa fa-gear"></i>
            Account settings
          </button>
          <button class="dd-item danger" id="dd-signout">
            <i class="fa fa-right-from-bracket"></i>
            Sign out
          </button>
        </div>
      `;
      document.body.appendChild(userDropdown);

      function renderOpenRouterBtn(connected) {
        headerState.byokConnected = connected;
        if (connected) {
          openrouterBtn.innerHTML = `<i class="fa fa-plug-circle-check" style="margin-right: 4px; font-size: 11px;"></i><span>OpenRouter Connected</span>`;
          openrouterBtn.classList.add("openrouter-connected");
        } else {
          openrouterBtn.innerHTML = `<i class="fa fa-plug" style="margin-right: 4px; font-size: 11px;"></i><span>Connect OpenRouter</span>`;
          openrouterBtn.classList.remove("openrouter-connected");
        }
      }

      openrouterBtn.onclick = (e) => {
        e.stopPropagation();
        headerState.orPopOpen = !headerState.orPopOpen;
        if (headerState.orPopOpen) {
          headerState.userDDOpen = false;
          fileDropdown.classList.add("hidden");
          signInDropdown.classList.add("hidden");
        }
        renderPopovers();
      };

      // Platform row click
      orPopover.querySelector("#opRowPlatform").onclick = (e) => {
        e.stopPropagation();
        if (headerState.tier === "free") return;
        headerState.source = "platform";
        renderPopovers();
      };

      // BYOK row click
      orPopover.querySelector("#opRowByok").onclick = (e) => {
        e.stopPropagation();
        headerState.source = "byok";
        renderPopovers();
      };

      // BYOK connect/disconnect button
      orPopover.querySelector("#opByokBtn").onclick = (e) => {
        e.stopPropagation();
        if (headerState.byokConnected) {
          // Disconnect
          fetch(`${getOpenRouterBase()}/auth/openrouter/logout`, {
            method: "POST",
            credentials: "include",
          }).then(() => {
            renderOpenRouterBtn(false);
            renderPopovers();
          });
        } else {
          // Connect — navigate to OpenRouter OAuth
          window.location.href = `${getOpenRouterBase()}/auth/openrouter`;
        }
      };

      // Prevent popover clicks from closing
      orPopover.addEventListener("click", (e) => e.stopPropagation());
      userDropdown.addEventListener("click", (e) => e.stopPropagation());

      // --- New Domain & Share ---
      document.getElementById("header-submit").onclick = () => {
        document.dispatchEvent(new CustomEvent("header:newDomain"));
      };

      document.getElementById("header-share").onclick = () => {
        document.dispatchEvent(new CustomEvent("header:share"));
      };

      // --- WebInspect ---
      const wiBtn = document.getElementById("header-webinspect");
      const wiBtnLabel = document.getElementById("wi-btn-label");

      const wiDropdown = document.createElement("div");
      wiDropdown.className = "wi-dropdown";
      wiDropdown.innerHTML = `
        <div id="wi-idle">
          <div class="wi-field">
            <label class="wi-label">URL</label>
            <input type="url" id="wi-url" class="wi-input" placeholder="https://example.com" />
          </div>
          <div class="wi-field">
            <label class="wi-label">Name</label>
            <input type="text" id="wi-name" class="wi-input" value="network_requests" />
          </div>
          <button class="wi-action-btn" id="wi-record">Start Recording</button>
          <div class="wi-error hidden" id="wi-error"></div>
        </div>
        <div id="wi-active" style="display:none;">
          <div class="wi-status-row">
            <div class="wi-pulse-dot"></div>
            <span>Recording — <b id="wi-count">0</b> requests</span>
          </div>
          <button class="wi-action-btn wi-stop" id="wi-stop">Stop Recording</button>
        </div>
        <div id="wi-missing" style="display:none;">
          <p class="wi-missing-text">WebInspect extension not detected.</p>
          <p class="wi-missing-hint">Load the extension in chrome://extensions</p>
        </div>
      `;
      document.body.appendChild(wiDropdown);

      let wiInstalled = false;
      let wiRecordingTabId = null;
      let wiDropdownOpen = false;
      let wiPollTimer = null;
      const wiPending = {};
      let wiMsgId = 0;

      function wiSend(payload) {
        return new Promise((resolve, reject) => {
          const id = ++wiMsgId;
          wiPending[id] = { resolve, reject };
          window.postMessage({ type: "__wi_request", id, payload }, "*");
          setTimeout(() => {
            if (wiPending[id]) {
              delete wiPending[id];
              reject(new Error("timeout"));
            }
          }, 5000);
        });
      }

      window.addEventListener("message", (e) => {
        if (e.source !== window) return;
        if (e.data?.type === "__webinspect_ready") {
          wiInstalled = true;
          setWiState("idle");
          return;
        }
        if (e.data?.type === "__wi_response") {
          const { id, result, error } = e.data;
          if (!wiPending[id]) return;
          const { resolve, reject } = wiPending[id];
          delete wiPending[id];
          error ? reject(new Error(error)) : resolve(result);
        }
      });

      setTimeout(() => {
        if (!wiInstalled) setWiState("not-installed");
      }, 2000);

      function setWiState(state) {
        wiDropdown.querySelector("#wi-idle").style.display = state === "idle" ? "block" : "none";
        wiDropdown.querySelector("#wi-active").style.display = state === "recording" ? "block" : "none";
        wiDropdown.querySelector("#wi-missing").style.display = state === "not-installed" ? "block" : "none";
        if (state === "recording") {
          wiBtnLabel.textContent = "\u25CF Recording";
          wiBtn.classList.add("wi-recording");
        } else {
          wiBtnLabel.textContent = "WebInspect";
          wiBtn.classList.remove("wi-recording");
        }
      }

      function closeWi() {
        wiDropdownOpen = false;
        wiDropdown.classList.remove("open");
      }

      wiBtn.onclick = (e) => {
        e.stopPropagation();
        wiDropdownOpen = !wiDropdownOpen;
        if (wiDropdownOpen) {
          const rect = wiBtn.getBoundingClientRect();
          wiDropdown.style.top = `${rect.bottom + 4}px`;
          wiDropdown.style.right = `${window.innerWidth - rect.right}px`;
          wiDropdown.classList.add("open");
          fileDropdown.classList.add("hidden");
          closeOrPop();
          closeUserDD();
          signInDropdown.classList.add("hidden");
        } else {
          closeWi();
        }
      };

      wiDropdown.addEventListener("click", (e) => e.stopPropagation());

      // Close WI when other header buttons open their dropdowns
      fileBtn.addEventListener("click", closeWi);
      openrouterBtn.addEventListener("click", closeWi);

      // Close WI on outside click
      document.addEventListener("click", closeWi);

      // Enter in URL field starts recording
      wiDropdown.querySelector("#wi-url").addEventListener("keydown", (e) => {
        if (e.key === "Enter") wiDropdown.querySelector("#wi-record").click();
      });

      // Record
      wiDropdown.querySelector("#wi-record").onclick = async () => {
        const urlInput = wiDropdown.querySelector("#wi-url");
        const errorEl = wiDropdown.querySelector("#wi-error");
        const url = urlInput.value.trim();
        if (!url) {
          errorEl.textContent = "Enter a URL";
          errorEl.classList.remove("hidden");
          return;
        }
        let finalUrl = url;
        if (!/^https?:\/\//i.test(finalUrl)) finalUrl = "https://" + finalUrl;
        errorEl.classList.add("hidden");
        try {
          const result = await wiSend({ action: "OPEN_AND_CAPTURE", url: finalUrl });
          if (!result.ok) {
            errorEl.textContent = result.error === "devtools_open"
              ? "Close DevTools on that tab first"
              : result.error;
            errorEl.classList.remove("hidden");
            return;
          }
          wiRecordingTabId = result.tabId;
          setWiState("recording");
          startWiPolling();
        } catch (err) {
          errorEl.textContent = "Extension not responding";
          errorEl.classList.remove("hidden");
        }
      };

      // Stop
      wiDropdown.querySelector("#wi-stop").onclick = async () => {
        stopWiPolling();
        try {
          await wiSend({ action: "STOP_CAPTURE", tabId: wiRecordingTabId });
          const { captures } = await wiSend({ action: "COLLECT", tabId: wiRecordingTabId });
          await wiSend({ action: "CLEAR", tabId: wiRecordingTabId });
          const name = wiDropdown.querySelector("#wi-name").value.trim() || "network_requests";
          console.log(`[WebInspect] Captured ${captures.length} requests as "${name}"`, captures);
          // Phase 3: push captures into webR
          document.dispatchEvent(new CustomEvent("webinspect:captured", {
            detail: { name, captures },
          }));
          wiRecordingTabId = null;
          setWiState("idle");
        } catch (err) {
          console.error("[WebInspect] Stop failed:", err);
          wiRecordingTabId = null;
          setWiState("idle");
        }
      };

      function startWiPolling() {
        stopWiPolling();
        wiPollTimer = setInterval(async () => {
          try {
            const status = await wiSend({ action: "GET_STATUS", tabId: wiRecordingTabId });
            wiDropdown.querySelector("#wi-count").textContent = status.count;
            if (!status.active) {
              wiDropdown.querySelector("#wi-stop").click();
            }
          } catch (e) { /* extension went away */ }
        }, 2000);
      }

      function stopWiPolling() {
        if (wiPollTimer) {
          clearInterval(wiPollTimer);
          wiPollTimer = null;
        }
      }

      // --- Library dropdown ---
      const libraryBtn = document.getElementById("header-library");
      const libraryDropdown = document.createElement("div");
      libraryDropdown.className = "library-dropdown";
      libraryDropdown.innerHTML = `
        <div class="library-section-title">R Package Library</div>
        <label class="library-radio-row">
          <input type="radio" name="persist-library" value="off">
          <div class="library-radio-text">
            <div class="library-radio-label">Don't persist</div>
            <div class="library-radio-hint">Fast first install, re-downloads on reload</div>
          </div>
        </label>
        <label class="library-radio-row">
          <input type="radio" name="persist-library" value="on">
          <div class="library-radio-text">
            <div class="library-radio-label">Persist to browser storage</div>
            <div class="library-radio-hint">Slower first install, instant reloads</div>
          </div>
        </label>
        <div class="library-footer hidden" id="library-reload-bar">
          <span class="library-footer-text">Reload R to apply</span>
          <button class="library-reload-btn" id="library-reload-btn">Reload</button>
        </div>
      `;
      document.body.appendChild(libraryDropdown);

      let libraryDropdownOpen = false;
      function readPersistLibrary() {
        return localStorage.getItem("reprex_persist_library") === "on" ? "on" : "off";
      }

      function syncLibraryUI() {
        const current = readPersistLibrary();
        libraryDropdown.querySelectorAll('input[name="persist-library"]').forEach((el) => {
          el.checked = el.value === current;
        });
      }

      function closeLibrary() {
        libraryDropdownOpen = false;
        libraryDropdown.classList.remove("open");
      }

      libraryBtn.onclick = (e) => {
        e.stopPropagation();
        libraryDropdownOpen = !libraryDropdownOpen;
        if (libraryDropdownOpen) {
          const rect = libraryBtn.getBoundingClientRect();
          libraryDropdown.style.top = `${rect.bottom + 4}px`;
          libraryDropdown.style.left = `${rect.left}px`;
          libraryDropdown.classList.add("open");
          fileDropdown.classList.add("hidden");
          closeOrPop();
          closeUserDD();
          signInDropdown.classList.add("hidden");
          closeWi();
          syncLibraryUI();
        } else {
          closeLibrary();
        }
      };

      libraryDropdown.addEventListener("click", (e) => e.stopPropagation());

      // Radio change → update localStorage, show reload banner
      libraryDropdown.querySelectorAll('input[name="persist-library"]').forEach((el) => {
        el.addEventListener("change", (e) => {
          const prev = readPersistLibrary();
          const next = e.target.value;
          if (next === prev) return;
          localStorage.setItem("reprex_persist_library", next);
          libraryDropdown.querySelector("#library-reload-bar").classList.remove("hidden");
        });
      });

      libraryDropdown.querySelector("#library-reload-btn").onclick = () => {
        window.location.reload();
      };

      // Close Library dropdown when other header UI opens / on outside click
      fileBtn.addEventListener("click", closeLibrary);
      openrouterBtn.addEventListener("click", closeLibrary);
      wiBtn.addEventListener("click", closeLibrary);
      document.addEventListener("click", closeLibrary);

      // --- Auth UI ---
      const unauthBtn = document.getElementById("header-user-unauth");
      const authBtn = document.getElementById("header-user-auth");
      const signInDropdown = document.getElementById("auth-dropdown");
      document.body.appendChild(signInDropdown);

      unauthBtn.onclick = (e) => {
        e.stopPropagation();
        const rect = unauthBtn.getBoundingClientRect();
        signInDropdown.style.top = `${rect.bottom + 4}px`;
        signInDropdown.style.right = `${window.innerWidth - rect.right}px`;
        signInDropdown.classList.toggle("hidden");
        fileDropdown.classList.add("hidden");
        closeOrPop();
        closeUserDD();
      };

      authBtn.onclick = (e) => {
        e.stopPropagation();
        headerState.userDDOpen = !headerState.userDDOpen;
        if (headerState.userDDOpen) {
          headerState.orPopOpen = false;
          fileDropdown.classList.add("hidden");
          signInDropdown.classList.add("hidden");
        }
        renderPopovers();
      };

      // Sign out
      userDropdown.querySelector("#dd-signout").onclick = async (e) => {
        e.stopPropagation();
        await fetch("/auth/logout", { method: "POST", credentials: "include" });
        headerState.userDDOpen = false;
        renderAuthUI(null);
        document.dispatchEvent(new CustomEvent("auth:ready", { detail: { user: null } }));
      };

      // Close all popovers when clicking outside
      document.addEventListener("click", () => {
        headerState.orPopOpen = false;
        headerState.userDDOpen = false;
        fileDropdown.classList.add("hidden");
        signInDropdown.classList.add("hidden");
        renderPopovers();
      });

      signInDropdown.addEventListener("click", (e) => e.stopPropagation());

      // --- Helpers ---
      function closeOrPop() {
        headerState.orPopOpen = false;
        renderPopovers();
      }

      function closeUserDD() {
        headerState.userDDOpen = false;
        renderPopovers();
      }

      function isProduction() {
        const h = window.location.hostname;
        return h !== "127.0.0.1" && h !== "localhost";
      }

      function getAuthBase() {
        return isProduction() ? "" : "http://localhost:8787";
      }

      function getOpenRouterBase() {
        return isProduction() ? "" : "http://localhost:8788";
      }

      // --- Render popover positions and state ---
      function renderPopovers() {
        const { tier, source, byokConnected, orPopOpen, userDDOpen } = headerState;

        const byokOn = source === "byok" && byokConnected;
        const platformOn = source === "platform" && tier !== "free";
        const llmOn = platformOn || byokOn;

        // Position and toggle OR popover
        if (orPopOpen) {
          const rect = openrouterBtn.getBoundingClientRect();
          orPopover.style.top = `${rect.bottom + 4}px`;
          orPopover.style.left = `${rect.left}px`;
        }
        orPopover.classList.toggle("open", orPopOpen);

        // Popover content
        document.getElementById("opDot").className = "or-dot " + (llmOn ? "on" : "off");
        document.getElementById("opTitle").textContent = llmOn
          ? (source === "platform" ? "Platform connected" : "Your key connected")
          : "Not connected";

        document.getElementById("opRdPlatform").className = "op-radio" + (source === "platform" ? " sel" : "");
        document.getElementById("opRdByok").className = "op-radio" + (source === "byok" ? " sel" : "");
        document.getElementById("opRowPlatform").style.opacity = tier === "free" ? "0.4" : "1";

        const hp = document.getElementById("opHintPlatform");
        hp.textContent = tier === "free" ? "upgrade required" : "included";
        hp.className = "op-radio-hint" + (tier !== "free" ? " ok" : "");

        const hb = document.getElementById("opHintByok");
        hb.style.display = byokConnected ? "inline" : "none";

        document.getElementById("opByokDetail").className = "op-byok-detail" + (source === "byok" ? " show" : "");
        const bStatus = document.getElementById("opByokStatus");
        bStatus.textContent = byokConnected ? "· connected ✓" : "· not connected";
        bStatus.style.color = byokConnected ? "#1aab6d" : "#868c9e";
        const bBtn = document.getElementById("opByokBtn");
        bBtn.textContent = byokConnected ? "Disconnect" : "Connect";
        bBtn.className = "op-byok-btn" + (byokConnected ? " dc" : "");

        // Upgrade CTA in OR popover
        const opUp = document.getElementById("opUpgrade");
        if (tier === "free" && source === "platform") {
          opUp.style.display = "block";
          document.getElementById("opUpgradeCopy").innerHTML = 'Platform LLM requires <strong>Pro</strong> or higher.';
          document.getElementById("opUpgradeBtn").textContent = "Upgrade to Pro \u2014 $25/mo \u2192";
        } else {
          opUp.style.display = "none";
        }

        // Position and toggle user dropdown
        if (userDDOpen) {
          const rect = authBtn.getBoundingClientRect();
          userDropdown.style.top = `${rect.bottom + 4}px`;
          userDropdown.style.right = `${window.innerWidth - rect.right}px`;
        }
        userDropdown.classList.toggle("open", userDDOpen);
        authBtn.classList.toggle("open", userDDOpen);

        // Tier chips
        const tierLabel = { free: "Free", pro: "Pro" }[tier] || "Free";
        const utc = document.getElementById("userTierChip");
        if (utc) {
          utc.className = "tier-chip " + tier;
          utc.textContent = tierLabel;
        }
        const dtc = document.getElementById("ddTierChip");
        dtc.className = "tier-chip " + tier;
        dtc.textContent = tierLabel;

        // Upgrade CTA in user dropdown
        const ddUp = document.getElementById("ddUpgrade");
        if (tier === "pro") {
          ddUp.style.display = "none";
        } else {
          ddUp.style.display = "block";
          document.getElementById("ddUpgradeCopy").innerHTML =
            'Upgrade to <strong>Pro</strong> for network access, platform LLM, and R data clients.';
          document.getElementById("ddUpgradeCta").textContent = "Upgrade to Pro \u2014 $25/mo \u2192";
        }
      }

      function renderAuthUI(user) {
        headerState.authUser = user;

        if (user) {
          unauthBtn.style.display = "none";
          authBtn.style.display = "inline-flex";

          if (user.avatar_url) {
            authBtn.innerHTML = `
              <img src="${escapeAttr(user.avatar_url)}" alt="" class="auth-avatar">
              <span class="tier-chip ${escapeAttr(headerState.tier)}" id="userTierChip">${escapeHtml({ free: "Free", pro: "Pro" }[headerState.tier] || "Free")}</span>
            `;
          } else {
            authBtn.innerHTML = `
              <i class="fa fa-user-check" style="font-size:11px;"></i>
              <span class="tier-chip ${escapeAttr(headerState.tier)}" id="userTierChip">${escapeHtml({ free: "Free", pro: "Pro" }[headerState.tier] || "Free")}</span>
            `;
          }

          document.getElementById("ddEmail").textContent = user.email || user.display_name || "User";
          signInDropdown.classList.add("hidden");
        } else {
          unauthBtn.style.display = "inline-flex";
          authBtn.style.display = "none";
          headerState.userDDOpen = false;

          const base = getAuthBase();
          signInDropdown.innerHTML = `
            <a class="auth-dropdown-item" href="${base}/auth/github/login">
              <i class="fa-brands fa-github"></i> Sign in with GitHub
            </a>
            <a class="auth-dropdown-item" href="${base}/auth/google/login">
              <i class="fa-brands fa-google"></i> Sign in with Google
            </a>
            <div class="auth-dropdown-divider"></div>
            <button class="auth-dropdown-item" id="auth-email-btn">
              <i class="fa fa-envelope"></i> Sign in with Email
            </button>
          `;
        }

        renderPopovers();
      }

      // --- Email auth modal ---
      const modal = document.createElement("div");
      modal.className = "auth-modal-overlay hidden";
      modal.innerHTML = `
        <div class="auth-modal">
          <div class="auth-modal-header">
            <span id="auth-modal-title">Sign In</span>
            <button class="auth-modal-close" id="auth-modal-close">&times;</button>
          </div>
          <form id="auth-email-form" autocomplete="on">
            <div class="auth-modal-error hidden" id="auth-modal-error"></div>
            <input type="email" id="auth-email" class="auth-modal-input" placeholder="Email" required autocomplete="email">
            <input type="password" id="auth-password" class="auth-modal-input" placeholder="Password" required autocomplete="current-password">
            <input type="password" id="auth-password-confirm" class="auth-modal-input hidden" placeholder="Confirm Password" autocomplete="new-password">
            <button type="submit" class="auth-modal-submit" id="auth-modal-submit">Sign In</button>
          </form>
          <div class="auth-modal-footer">
            <span id="auth-modal-toggle-text">No account?</span>
            <button class="auth-modal-toggle" id="auth-modal-toggle">Sign Up</button>
          </div>
        </div>
      `;
      document.body.appendChild(modal);

      let isSignUp = false;
      const modalTitle = modal.querySelector("#auth-modal-title");
      const modalSubmit = modal.querySelector("#auth-modal-submit");
      const modalToggle = modal.querySelector("#auth-modal-toggle");
      const modalToggleText = modal.querySelector("#auth-modal-toggle-text");
      const modalConfirm = modal.querySelector("#auth-password-confirm");
      const modalError = modal.querySelector("#auth-modal-error");
      const modalForm = modal.querySelector("#auth-email-form");

      function showModal(signUp = false) {
        isSignUp = signUp;
        modalTitle.textContent = signUp ? "Sign Up" : "Sign In";
        modalSubmit.textContent = signUp ? "Sign Up" : "Sign In";
        modalToggle.textContent = signUp ? "Sign In" : "Sign Up";
        modalToggleText.textContent = signUp ? "Already have an account?" : "No account?";
        modalConfirm.classList.toggle("hidden", !signUp);
        modalConfirm.required = signUp;
        modalError.classList.add("hidden");
        modalForm.reset();
        modal.classList.remove("hidden");
      }

      function hideModal() {
        modal.classList.add("hidden");
        modalForm.reset();
        modalError.classList.add("hidden");
      }

      signInDropdown.addEventListener("click", (e) => {
        if (e.target.closest("#auth-email-btn")) {
          signInDropdown.classList.add("hidden");
          showModal(false);
        }
      });

      modal.querySelector("#auth-modal-close").onclick = hideModal;
      modal.addEventListener("click", (e) => {
        if (e.target === modal) hideModal();
      });

      modalToggle.onclick = () => showModal(!isSignUp);

      modalForm.onsubmit = async (e) => {
        e.preventDefault();
        modalError.classList.add("hidden");

        const email = modal.querySelector("#auth-email").value;
        const password = modal.querySelector("#auth-password").value;

        if (isSignUp) {
          const confirm = modal.querySelector("#auth-password-confirm").value;
          if (password !== confirm) {
            modalError.textContent = "Passwords do not match";
            modalError.classList.remove("hidden");
            return;
          }
        }

        modalSubmit.disabled = true;
        modalSubmit.textContent = isSignUp ? "Signing up..." : "Signing in...";

        try {
          const base = getAuthBase();
          const endpoint = isSignUp ? "/auth/signup" : "/auth/login";
          const res = await fetch(`${base}${endpoint}`, {
            method: "POST",
            credentials: "include",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ email, password }),
          });

          if (res.redirected || res.status === 302) {
            const meRes = await fetch(`${base}/auth/me`, { credentials: "include" });
            const { user } = await meRes.json();
            renderAuthUI(user);
            document.dispatchEvent(new CustomEvent("auth:ready", { detail: { user } }));
            hideModal();
            return;
          }

          const data = await res.json();

          if (!res.ok) {
            modalError.textContent = data.error || "Something went wrong";
            modalError.classList.remove("hidden");
            return;
          }

          const meRes = await fetch(`${base}/auth/me`, { credentials: "include" });
          const { user } = await meRes.json();
          if (user) {
            renderAuthUI(user);
            document.dispatchEvent(new CustomEvent("auth:ready", { detail: { user } }));
            hideModal();
          }
        } catch (err) {
          modalError.textContent = "Connection error. Please try again.";
          modalError.classList.remove("hidden");
        } finally {
          modalSubmit.disabled = false;
          modalSubmit.textContent = isSignUp ? "Sign Up" : "Sign In";
        }
      };

      // --- Check session on load ---
      const authBase = getAuthBase();
      fetch(`${authBase}/auth/me`, { credentials: "include" })
        .then((r) => r.json())
        .then(({ user }) => {
          renderAuthUI(user);
          document.dispatchEvent(new CustomEvent("auth:ready", { detail: { user } }));
        })
        .catch(() => {
          renderAuthUI(null);
          document.dispatchEvent(new CustomEvent("auth:ready", { detail: { user: null } }));
        });

      // --- Check OpenRouter connection on load ---
      const orBase = getOpenRouterBase();
      fetch(`${orBase}/auth/openrouter/status`, { credentials: "include" })
        .then((r) => r.json())
        .then(({ connected }) => {
          renderOpenRouterBtn(connected);
          renderPopovers();
        })
        .catch(() => {
          renderOpenRouterBtn(false);
          renderPopovers();
        });
    });
  },
});
