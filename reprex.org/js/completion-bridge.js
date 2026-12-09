// ============================================================
// Completion Bridge (Production)
//
// Connects the Ace editor's completion system to WebR running
// in an iframe via ConsoleClient postMessage API.
//
// All R evaluation happens in the iframe (silent evalR calls).
// This module handles caching, scoring, busy-state gating,
// and translating raw R results into Ace-friendly objects.
//
// Usage:
//   const bridge = new CompletionBridge(consoleClient);
//   await bridge.init();
//   langTools.addCompleter(createRCompleter(bridge));
//   argHintManager.setCompletionBridge(bridge);
// ============================================================

export class CompletionBridge {
  /**
   * @param {ConsoleClient} client - Initialized ConsoleClient with rComplete/rSignature/etc.
   */
  constructor(client) {
    this.client = client;
    this.ready = false;
    this.busy = false;

    // Cache: packageName → [{ value, type, meta, score }]
    this.packageCache = new Map();

    // Cache: functionName → { name, args, argStrings, signature }
    this.signatureCache = new Map();
  }

  /**
   * Mark R as busy (user code executing) or idle.
   * While busy, completions serve cached data only — no iframe calls.
   */
  setBusy(busy) {
    this.busy = busy;
  }

  /**
   * Initialize the bridge.
   * R completion helpers are installed by webr-runtime.js in the iframe
   * during initWebR(), so this just flips the ready flag.
   */
  async init() {
    this.ready = true;
  }

  // ── Public API ─────────────────────────────────────────

  /**
   * General completions for the current line.
   * Returns rich objects with type, meta, and score.
   */
  async getCompletions(line, cursorCol) {
    if (!this.ready || this.busy) return [];

    try {
      const data = await this.client.rComplete(line, cursorCol);
      return this._extractRichCompletions(data);
    } catch (e) {
      console.warn('[completions] getCompletions error:', e.message);
      return [];
    }
  }

  /**
   * Package namespace completions (after :: or :::).
   */
  async getNamespaceCompletions(packageName, prefix) {
    if (!this.ready) return [];

    const cached = this.packageCache.get(packageName);
    if (cached && cached.length > 0) {
      return this._filterByPrefix(cached, prefix);
    }

    if (this.busy) return [];

    try {
      const data = await this.client.rPkgExports(packageName);
      const exports = this._extractRichCompletions(data);

      if (exports.length > 0) {
        this.packageCache.set(packageName, exports);
      }
      return this._filterByPrefix(exports, prefix);
    } catch (e) {
      console.warn('[completions] namespace error:', e.message);
      return [];
    }
  }

  /**
   * Member completions (after $, @, or [[).
   */
  async getMemberCompletions(objectName, prefix) {
    if (!this.ready || this.busy) return [];

    try {
      const data = await this.client.rMembers(objectName);
      const members = this._extractRichCompletions(data);
      return this._filterByPrefix(members, prefix);
    } catch (e) {
      console.warn('[completions] member error:', e.message);
      return [];
    }
  }

  /**
   * Function argument completions.
   * Reuses the signature cache to avoid redundant iframe calls.
   */
  async getArgumentCompletions(functionName, prefix) {
    try {
      const sig = await this.getFunctionSignature(functionName);
      if (!sig || !sig.args || sig.args.length === 0) return [];

      const lower = (prefix || '').toLowerCase();
      return sig.args
        .map(a => ({
          value: a + ' = ',
          type: 'argument',
          meta: 'argument',
          score: 800,
        }))
        .filter(item => item.value.toLowerCase().startsWith(lower));
    } catch (e) {
      console.warn('[completions] args error:', e.message);
      return [];
    }
  }

  /**
   * Get function signature for the argument hint tooltip.
   */
  async getFunctionSignature(functionName) {
    if (this.signatureCache.has(functionName)) {
      return this.signatureCache.get(functionName);
    }

    if (this.busy) return null;

    try {
      const data = await this.client.rSignature(functionName);
      if (!data || !data.values) return null;

      const nameIdx = data.names?.indexOf('name');
      const argsIdx = data.names?.indexOf('args');
      const sigIdx = data.names?.indexOf('signature');
      const argStrIdx = data.names?.indexOf('arg_strings');

      const name = nameIdx >= 0
        ? this._extractSingleString(data.values[nameIdx])
        : functionName;
      const args = argsIdx >= 0
        ? this._extractStringArray(data.values[argsIdx])
        : [];
      const signature = sigIdx >= 0
        ? this._extractSingleString(data.values[sigIdx])
        : `${functionName}()`;
      const argStrings = argStrIdx >= 0
        ? this._extractStringArray(data.values[argStrIdx])
        : args;

      const parsed = { name, args, argStrings, signature };
      this.signatureCache.set(functionName, parsed);
      return parsed;
    } catch (e) {
      console.warn('[completions] signature error:', e.message);
      return null;
    }
  }

  /**
   * Pre-warm the cache for a package.
   * Call when you detect library()/require()/install.packages() in executed code.
   */
  async prewarmPackage(packageName) {
    const cached = this.packageCache.get(packageName);
    if (cached && cached.length > 0) return;

    try {
      const data = await this.client.rPkgExports(packageName);
      const exports = this._extractRichCompletions(data);

      if (exports.length > 0) {
        this.packageCache.set(packageName, exports);
      }
    } catch (e) {
      console.warn(`[completions] Prewarm ${packageName}:`, e.message);
    }
  }

  /**
   * Invalidate caches after code execution that might change state.
   * Keeps package cache (stable), clears signature cache (functions may be redefined).
   */
  invalidateRuntimeCache() {
    this.signatureCache.clear();
  }

  // ── Private: toJs() result extraction ──────────────────
  //
  // The iframe's webR calls return toJs() output via postMessage.
  // Shape for list(values, types, metas):
  //   { type: "list", names: ["values","types","metas"], values: [
  //       { type: "character", values: [...] },
  //       { type: "character", values: [...] },
  //       { type: "character", values: [...] }
  //   ]}

  _extractRichCompletions(data) {
    if (!data || !data.names || !data.values) return [];

    const valIdx = data.names.indexOf('values');
    const typeIdx = data.names.indexOf('types');
    const metaIdx = data.names.indexOf('metas');
    if (valIdx < 0) return [];

    const values = this._extractStringArray(data.values[valIdx]);
    const types = typeIdx >= 0 ? this._extractStringArray(data.values[typeIdx]) : [];
    const metas = metaIdx >= 0 ? this._extractStringArray(data.values[metaIdx]) : [];

    return values.map((value, i) => {
      const type = types[i] || 'object';
      const meta = metas[i] || type;
      return { value, type, meta, score: this._scoreForType(type) };
    });
  }

  _extractStringArray(data) {
    if (!data) return [];
    if (data.values && Array.isArray(data.values)) {
      return data.values.filter(v => typeof v === 'string');
    }
    if (Array.isArray(data)) {
      return data.filter(v => typeof v === 'string');
    }
    return [];
  }

  _extractSingleString(data) {
    if (typeof data === 'string') return data;
    if (data?.values?.[0]) return String(data.values[0]);
    return '';
  }

  _filterByPrefix(items, prefix) {
    const lower = (prefix || '').toLowerCase();
    if (!lower) return items;
    return items.filter(item => item.value.toLowerCase().startsWith(lower));
  }

  _scoreForType(type) {
    switch (type) {
      case 'argument': return 800;
      case 'column': return 750;
      case 'data.frame': return 700;
      case 'function': return 650;
      case 'list': return 640;
      case 'vector': return 630;
      case 'environment': return 620;
      case 'package': return 500;
      default: return 600;
    }
  }
}
