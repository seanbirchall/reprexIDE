// ============================================================
// Argument Hint Manager
//
// Shows a floating tooltip with the function signature when
// the cursor is inside a function call's parentheses.
// Highlights the current argument.
//
// Reference:
//   rstudio/src/gwt/src/org/rstudio/studio/client/workbench/
//     views/source/editors/text/r/SignatureToolTipManager.java
// ============================================================

import { findEnclosingFunctionCallML } from './r-completions.js';

export class ArgumentHintManager {
  /**
   * @param {AceEditor} editor
   * @param {HTMLElement} tooltipEl - The #arg-hint element
   */
  constructor(editor, tooltipEl) {
    this.editor = editor;
    this.el = tooltipEl;
    this.bridge = null;
    this.currentFunction = null;
    this.currentSignature = null;

    // Editor-level event — survives session swaps
    editor.on('changeSelection', () => {
      this._onCursorChange();
    });

    // Hide on scroll — bind to current session, rebind on swap
    this._onScroll = () => this.hide();
    editor.session.on('changeScrollTop', this._onScroll);

    editor.on('changeSession', ({ oldSession, session }) => {
      if (oldSession) oldSession.off('changeScrollTop', this._onScroll);
      session.on('changeScrollTop', this._onScroll);
      this.hide();
    });
  }

  /**
   * Connect to WebR for signature lookups.
   * Before this is called, the tooltip won't appear.
   */
  setCompletionBridge(bridge) {
    this.bridge = bridge;
  }

  hide() {
    this.el.style.display = 'none';
    this.currentFunction = null;
    this.currentSignature = null;
  }

  // ── Private ────────────────────────────────────────────

  async _onCursorChange() {
    if (!this.bridge) return;

    // R files only
    const modeId = this.editor.session.$modeId || '';
    if (!modeId.endsWith('/r')) { this.hide(); return; }

    const pos = this.editor.getCursorPosition();
    const session = this.editor.session;
    const ctx = findEnclosingFunctionCallML(session, pos.row, pos.column);

    if (!ctx) {
      this.hide();
      return;
    }

    if (ctx.functionName === this.currentFunction && this.currentSignature) {
      // Same function, just update which arg is highlighted
      this._render(this.currentSignature, ctx.argIndex);
      this._position(pos);
      return;
    }

    // New function — fetch signature
    this.currentFunction = ctx.functionName;
    const sig = await this.bridge.getFunctionSignature(ctx.functionName);

    if (!sig) {
      this.hide();
      return;
    }

    // Make sure cursor hasn't moved while we were fetching
    const currentPos = this.editor.getCursorPosition();
    const currentCtx = findEnclosingFunctionCallML(session, currentPos.row, currentPos.column);

    if (!currentCtx || currentCtx.functionName !== ctx.functionName) {
      this.hide();
      return;
    }

    this.currentSignature = sig;
    this._render(sig, currentCtx.argIndex);
    this._position(currentPos);
  }

  _render(sig, argIndex) {
    const parts = [];
    parts.push(`<span class="fn-name">${this._escape(sig.name)}</span>(`);

    const argStrings = sig.argStrings || sig.args || [];
    argStrings.forEach((arg, i) => {
      if (i > 0) parts.push(', ');
      if (i === argIndex) {
        parts.push(`<span class="current-arg">${this._escape(arg)}</span>`);
      } else {
        parts.push(this._escape(arg));
      }
    });

    parts.push(')');
    this.el.innerHTML = parts.join('');
    this.el.style.display = 'block';
  }

  _position(cursorPos) {
    const renderer = this.editor.renderer;
    const lineHeight = renderer.lineHeight || 18;

    // Convert editor position to pixel coordinates
    const screenPos = this.editor.renderer.textToScreenCoordinates(
      cursorPos.row,
      cursorPos.column
    );

    // Position above the cursor
    this.el.style.left = `${screenPos.pageX}px`;
    this.el.style.top = `${screenPos.pageY - lineHeight - 8}px`;
  }

  _escape(str) {
    return str
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');
  }
}