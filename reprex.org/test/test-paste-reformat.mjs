// ============================================================
// Test harness for paste-reformat.js
// Run: node test/test-paste-reformat.mjs
//
// Tests: PasteReformatter.reformat — adjusts pasted code
//   indentation to match insertion context
// ============================================================

import { readFileSync } from 'fs';

const engineSrc = readFileSync(new URL('../js/r-indent-engine.js', import.meta.url), 'utf8');
const { RIndentEngine } = await import(`data:text/javascript,${encodeURIComponent(engineSrc)}`);

const pasteSrc = readFileSync(new URL('../js/paste-reformat.js', import.meta.url), 'utf8');
const { PasteReformatter } = await import(`data:text/javascript,${encodeURIComponent(pasteSrc)}`);

// ── Mock Document ───────────────────────────────────────
class MockDocument {
  constructor(text) {
    this._lines = text.split('\n');
  }
  getLine(row) {
    return this._lines[row] ?? '';
  }
  getLength() {
    return this._lines.length;
  }
  on() {}
}

// ── Test runner ─────────────────────────────────────────
let passed = 0;
let failed = 0;

function test(name, actual, expected) {
  if (actual === expected) {
    console.log(`  PASS: ${name}`);
    passed++;
  } else {
    console.log(`\n  FAIL: ${name}`);
    console.log(`    expected: ${JSON.stringify(expected)}`);
    console.log(`    actual:   ${JSON.stringify(actual)}`);
    failed++;
  }
}

console.log('Paste Reformat Tests');
console.log('=====================');

// ═══════════════════════════════════════════════════════════
// Single line paste — no change
// ═══════════════════════════════════════════════════════════

console.log('\n── Single line paste ──');

{
  const doc = new MockDocument('x <- 1');
  const engine = new RIndentEngine(doc, { tabSize: 2, useSoftTabs: true });
  const reformatter = new PasteReformatter(engine);

  test('Single line returned unchanged',
    reformatter.reformat('print("hello")', 0, 0),
    'print("hello")');
}

// ═══════════════════════════════════════════════════════════
// All blank lines — no change
// ═══════════════════════════════════════════════════════════

console.log('\n── All blank lines ──');

{
  const doc = new MockDocument('x <- 1');
  const engine = new RIndentEngine(doc, { tabSize: 2, useSoftTabs: true });
  const reformatter = new PasteReformatter(engine);

  test('All blank lines returned unchanged',
    reformatter.reformat('\n\n\n', 0, 0),
    '\n\n\n');
}

// ═══════════════════════════════════════════════════════════
// Paste at top level — shift base-0 code
// ═══════════════════════════════════════════════════════════

console.log('\n── Paste at top level ──');

{
  // Document: cursor on row 0, top level (indent = '')
  const doc = new MockDocument('');
  const engine = new RIndentEngine(doc, { tabSize: 2, useSoftTabs: true });
  const reformatter = new PasteReformatter(engine);

  // Paste code that is already at indent 0
  const pasteText = 'x <- 1\ny <- 2\nz <- 3';
  test('Base-0 paste at top level unchanged',
    reformatter.reformat(pasteText, 0, 0),
    'x <- 1\ny <- 2\nz <- 3');
}

// ═══════════════════════════════════════════════════════════
// Paste indented code into top level — shift left
// ═══════════════════════════════════════════════════════════

console.log('\n── Shift left when pasting indented code at top level ──');

{
  const doc = new MockDocument('');
  const engine = new RIndentEngine(doc, { tabSize: 2, useSoftTabs: true });
  const reformatter = new PasteReformatter(engine);

  // Code pasted from inside a function body (2-space indent)
  const pasteText = '  x <- 1\n  y <- 2\n    z <- 3';
  test('Shift left preserving relative indent',
    reformatter.reformat(pasteText, 0, 0),
    'x <- 1\ny <- 2\n  z <- 3');
}

// ═══════════════════════════════════════════════════════════
// Paste at function body level — shift right
// ═══════════════════════════════════════════════════════════

console.log('\n── Shift right when pasting base-0 code into function body ──');

{
  // Document: inside function body, cursor at row 1
  const doc = new MockDocument('f <- function() {\n\n}');
  const engine = new RIndentEngine(doc, { tabSize: 2, useSoftTabs: true });
  const reformatter = new PasteReformatter(engine);

  // Plain code from top level
  const pasteText = 'x <- 1\ny <- 2\n  z <- 3';
  const result = reformatter.reformat(pasteText, 1, 0);
  test('Shift right into function body',
    result,
    '  x <- 1\n  y <- 2\n    z <- 3');
}

// ═══════════════════════════════════════════════════════════
// Preserve blank lines
// ═══════════════════════════════════════════════════════════

console.log('\n── Preserve blank lines ──');

{
  const doc = new MockDocument('f <- function() {\n\n}');
  const engine = new RIndentEngine(doc, { tabSize: 2, useSoftTabs: true });
  const reformatter = new PasteReformatter(engine);

  const pasteText = 'x <- 1\n\ny <- 2';
  const result = reformatter.reformat(pasteText, 1, 0);
  test('Blank lines preserved as empty',
    result,
    '  x <- 1\n\n  y <- 2');
}

// ═══════════════════════════════════════════════════════════
// Relative indentation preserved
// ═══════════════════════════════════════════════════════════

console.log('\n── Relative indentation preserved ──');

{
  const doc = new MockDocument('f <- function() {\n\n}');
  const engine = new RIndentEngine(doc, { tabSize: 2, useSoftTabs: true });
  const reformatter = new PasteReformatter(engine);

  // Code with nested structure
  const pasteText = 'if (TRUE) {\n  x <- 1\n  if (FALSE) {\n    y <- 2\n  }\n}';
  const result = reformatter.reformat(pasteText, 1, 0);
  test('Nested structure shifted preserving relative indent',
    result,
    '  if (TRUE) {\n    x <- 1\n    if (FALSE) {\n      y <- 2\n    }\n  }');
}

// ═══════════════════════════════════════════════════════════
// First non-blank line determines base indent
// ═══════════════════════════════════════════════════════════

console.log('\n── First non-blank line determines base ──');

{
  const doc = new MockDocument('');
  const engine = new RIndentEngine(doc, { tabSize: 2, useSoftTabs: true });
  const reformatter = new PasteReformatter(engine);

  // Paste with leading blank line
  const pasteText = '\n    x <- 1\n    y <- 2';
  const result = reformatter.reformat(pasteText, 0, 0);
  test('Leading blank line, base from first non-blank',
    result,
    '\nx <- 1\ny <- 2');
}

// ═══════════════════════════════════════════════════════════
// Double-nested paste — deeper indent
// ═══════════════════════════════════════════════════════════

console.log('\n── Double-nested context ──');

{
  const doc = new MockDocument('f <- function() {\n  if (TRUE) {\n\n  }\n}');
  const engine = new RIndentEngine(doc, { tabSize: 2, useSoftTabs: true });
  const reformatter = new PasteReformatter(engine);

  // Paste code at row 2 (inside if inside function)
  const pasteText = 'a <- 1\nb <- 2';
  const result = reformatter.reformat(pasteText, 2, 0);
  test('Paste into double-nested context',
    result,
    '    a <- 1\n    b <- 2');
}

// ═══════════════════════════════════════════════════════════
// Edge cases
// ═══════════════════════════════════════════════════════════

console.log('\n── Edge: empty / minimal paste ──');

{
  const doc = new MockDocument('x <- 1');
  const engine = new RIndentEngine(doc, { tabSize: 2, useSoftTabs: true });
  const reformatter = new PasteReformatter(engine);

  test('Empty string returns empty',
    reformatter.reformat('', 0, 0),
    '');
}

{
  const doc = new MockDocument('x <- 1');
  const engine = new RIndentEngine(doc, { tabSize: 2, useSoftTabs: true });
  const reformatter = new PasteReformatter(engine);

  // Two empty lines (multi-line but all blank)
  test('Two blank lines returned as-is',
    reformatter.reformat('\n', 0, 0),
    '\n');
}

console.log('\n── Edge: paste with tabs ──');

{
  const doc = new MockDocument('f <- function() {\n\n}');
  const engine = new RIndentEngine(doc, { tabSize: 2, useSoftTabs: true });
  const reformatter = new PasteReformatter(engine);

  // Code with tab indentation — tabs are treated as characters
  const pasteText = '\tx <- 1\n\t\ty <- 2';
  const result = reformatter.reformat(pasteText, 1, 0);
  // Tab is 1 char, so base indent is 1 char (tab), target is 2 spaces
  // relative indent of y = 2 - 1 = 1, so new = 2 + 1 = 3
  test('Tab-indented paste shifts to spaces',
    result.startsWith('  '),
    true);
}

console.log('\n── Edge: paste triple-nested ──');

{
  const doc = new MockDocument('f <- function() {\n  if (TRUE) {\n    for (i in 1:10) {\n\n    }\n  }\n}');
  const engine = new RIndentEngine(doc, { tabSize: 2, useSoftTabs: true });
  const reformatter = new PasteReformatter(engine);

  // Paste into triple-nested (row 3, inside for > if > function)
  const pasteText = 'a <- 1\n  b <- 2';
  const result = reformatter.reformat(pasteText, 3, 0);
  test('Triple-nested paste gets 6-space indent',
    result,
    '      a <- 1\n        b <- 2');
}

console.log('\n── Edge: paste code with deeper nesting ──');

{
  const doc = new MockDocument('');
  const engine = new RIndentEngine(doc, { tabSize: 2, useSoftTabs: true });
  const reformatter = new PasteReformatter(engine);

  // Paste code where some lines are less indented than the base
  const pasteText = '    x <- 1\n  y <- 2\n    z <- 3';
  const result = reformatter.reformat(pasteText, 0, 0);
  // base indent is 4 (first non-blank), target is 0
  // x: relative 0 → 0, y: relative -2 → clamp to 0, z: relative 0 → 0
  test('Lines less indented than base get clamped to 0',
    result,
    'x <- 1\ny <- 2\nz <- 3');
}

console.log('\n── Edge: paste with only trailing content ──');

{
  const doc = new MockDocument('f <- function() {\n\n}');
  const engine = new RIndentEngine(doc, { tabSize: 2, useSoftTabs: true });
  const reformatter = new PasteReformatter(engine);

  // Paste where first lines are blank, content only at end
  const pasteText = '\n\n\nx <- 1\ny <- 2';
  const result = reformatter.reformat(pasteText, 1, 0);
  test('Multiple leading blanks before content',
    result,
    '\n\n\n  x <- 1\n  y <- 2');
}

console.log('\n── Edge: paste closing bracket ──');

{
  const doc = new MockDocument('f <- function() {\n\n}');
  const engine = new RIndentEngine(doc, { tabSize: 2, useSoftTabs: true });
  const reformatter = new PasteReformatter(engine);

  // Paste just closing brackets
  const pasteText = '}\n}\n}';
  const result = reformatter.reformat(pasteText, 1, 0);
  test('Pasting closing brackets shifts to context',
    result,
    '  }\n  }\n  }');
}

// ── Summary ─────────────────────────────────────────────
console.log(`\n=====================`);
console.log(`Results: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
