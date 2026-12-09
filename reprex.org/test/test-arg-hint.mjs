// ============================================================
// Test harness for arg-hint.js
// Run: node test/test-arg-hint.mjs
//
// Tests: ArgumentHintManager — _escape, _render logic
// We mock the editor and DOM elements to test the core logic.
// ============================================================

import { readFileSync } from 'fs';

// Load r-completions first (arg-hint imports from it)
const completionsSrc = readFileSync(new URL('../js/r-completions.js', import.meta.url), 'utf8');
const completionsMod = await import(`data:text/javascript,${encodeURIComponent(completionsSrc)}`);

// Inject r-completions into the data URI for arg-hint
const argHintSrc = readFileSync(new URL('../js/arg-hint.js', import.meta.url), 'utf8');

// Replace the import path to use inline module
const modifiedSrc = argHintSrc.replace(
  `import { findEnclosingFunctionCallML } from './r-completions.js';`,
  `const findEnclosingFunctionCallML = ${completionsMod.findEnclosingFunctionCallML.toString()};`
);

const { ArgumentHintManager } = await import(`data:text/javascript,${encodeURIComponent(modifiedSrc)}`);

// ── Test runner ─────────────────────────────────────────
let passed = 0;
let failed = 0;

function test(name, actual, expected) {
  const actualStr = JSON.stringify(actual);
  const expectedStr = JSON.stringify(expected);
  if (actualStr === expectedStr) {
    console.log(`  PASS: ${name}`);
    passed++;
  } else {
    console.log(`\n  FAIL: ${name}`);
    console.log(`    expected: ${expectedStr}`);
    console.log(`    actual:   ${actualStr}`);
    failed++;
  }
}

// ── Mock Editor & Element ───────────────────────────────
class MockElement {
  constructor() {
    this.innerHTML = '';
    this.style = { display: '', left: '', top: '' };
  }
}

class MockSession {
  constructor() {
    this.$modeId = 'ace/mode/r';
    this._listeners = {};
  }
  on(event, fn) { this._listeners[event] = fn; }
  off(event, fn) {}
  getLine(row) { return ''; }
  getLength() { return 1; }
}

class MockEditor {
  constructor() {
    this.session = new MockSession();
    this._listeners = {};
  }
  on(event, fn) { this._listeners[event] = fn; }
  getCursorPosition() { return { row: 0, column: 0 }; }
  renderer = {
    lineHeight: 18,
    textToScreenCoordinates(row, col) {
      return { pageX: col * 8, pageY: row * 18 };
    }
  };
}

console.log('Argument Hint Manager Tests');
console.log('=====================');

// ═══════════════════════════════════════════════════════════
// _escape
// ═══════════════════════════════════════════════════════════

console.log('\n── _escape ──');

{
  const el = new MockElement();
  const editor = new MockEditor();
  const manager = new ArgumentHintManager(editor, el);

  test('Plain text unchanged',
    manager._escape('hello'),
    'hello');

  test('Ampersand escaped',
    manager._escape('x & y'),
    'x &amp; y');

  test('Less than escaped',
    manager._escape('x < y'),
    'x &lt; y');

  test('Greater than escaped',
    manager._escape('x > y'),
    'x &gt; y');

  test('All special chars',
    manager._escape('<div class="x">&</div>'),
    '&lt;div class="x"&gt;&amp;&lt;/div&gt;');

  test('Empty string',
    manager._escape(''),
    '');
}

// ═══════════════════════════════════════════════════════════
// _render
// ═══════════════════════════════════════════════════════════

console.log('\n── _render ──');

{
  const el = new MockElement();
  const editor = new MockEditor();
  const manager = new ArgumentHintManager(editor, el);

  // Simple signature with 3 args
  const sig = {
    name: 'paste',
    argStrings: ['...', 'sep = " "', 'collapse = NULL'],
  };

  manager._render(sig, 0);
  test('Render highlights first arg',
    el.innerHTML.includes('<span class="current-arg">...</span>'),
    true);

  test('Render shows function name',
    el.innerHTML.includes('<span class="fn-name">paste</span>'),
    true);

  test('Element displayed',
    el.style.display,
    'block');

  // Highlight second arg
  manager._render(sig, 1);
  test('Render highlights second arg',
    el.innerHTML.includes('<span class="current-arg">sep = " "</span>'),
    true);

  // First arg NOT highlighted when second is
  test('First arg not highlighted',
    el.innerHTML.includes('<span class="current-arg">...</span>'),
    false);
}

{
  const el = new MockElement();
  const editor = new MockEditor();
  const manager = new ArgumentHintManager(editor, el);

  // Single arg
  const sig = { name: 'print', argStrings: ['x'] };
  manager._render(sig, 0);
  test('Single arg highlighted',
    el.innerHTML.includes('<span class="current-arg">x</span>'),
    true);
}

{
  const el = new MockElement();
  const editor = new MockEditor();
  const manager = new ArgumentHintManager(editor, el);

  // Empty args
  const sig = { name: 'ls', argStrings: [] };
  manager._render(sig, 0);
  test('No args — just parens',
    el.innerHTML,
    '<span class="fn-name">ls</span>()');
}

{
  const el = new MockElement();
  const editor = new MockEditor();
  const manager = new ArgumentHintManager(editor, el);

  // Args with special HTML chars
  const sig = { name: 'f', argStrings: ['x = "<value>"'] };
  manager._render(sig, 0);
  test('Args with HTML chars escaped',
    el.innerHTML.includes('&lt;value&gt;'),
    true);
}

// ═══════════════════════════════════════════════════════════
// hide
// ═══════════════════════════════════════════════════════════

console.log('\n── hide ──');

{
  const el = new MockElement();
  const editor = new MockEditor();
  const manager = new ArgumentHintManager(editor, el);

  el.style.display = 'block';
  manager.currentFunction = 'paste';
  manager.currentSignature = { name: 'paste' };

  manager.hide();

  test('Display set to none',
    el.style.display,
    'none');

  test('currentFunction cleared',
    manager.currentFunction,
    null);

  test('currentSignature cleared',
    manager.currentSignature,
    null);
}

// ═══════════════════════════════════════════════════════════
// setCompletionBridge
// ═══════════════════════════════════════════════════════════

console.log('\n── setCompletionBridge ──');

{
  const el = new MockElement();
  const editor = new MockEditor();
  const manager = new ArgumentHintManager(editor, el);

  test('Bridge is null initially',
    manager.bridge,
    null);

  const fakeBridge = { getFunctionSignature: () => null };
  manager.setCompletionBridge(fakeBridge);

  test('Bridge is set',
    manager.bridge === fakeBridge,
    true);
}

// ═══════════════════════════════════════════════════════════
// _position
// ═══════════════════════════════════════════════════════════

console.log('\n── _position ──');

{
  const el = new MockElement();
  const editor = new MockEditor();
  const manager = new ArgumentHintManager(editor, el);

  manager._position({ row: 5, column: 10 });

  test('Left position set',
    el.style.left,
    '80px');

  test('Top position set (above cursor)',
    el.style.top,
    `${5 * 18 - 18 - 8}px`);
}

// ═══════════════════════════════════════════════════════════
// _render with args fallback
// ═══════════════════════════════════════════════════════════

console.log('\n── _render with args fallback ──');

{
  const el = new MockElement();
  const editor = new MockEditor();
  const manager = new ArgumentHintManager(editor, el);

  // Use args instead of argStrings
  const sig = { name: 'mean', args: ['x', 'na.rm'] };
  manager._render(sig, 1);
  test('Falls back to args when no argStrings',
    el.innerHTML.includes('<span class="current-arg">na.rm</span>'),
    true);
}

// ── Summary ─────────────────────────────────────────────
console.log(`\n=====================`);
console.log(`Results: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
