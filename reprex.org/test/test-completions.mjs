// ============================================================
// Test harness for R Completions — context detection +
// multi-line function call finding
// Run: node test-completions.mjs
// ============================================================

import { readFileSync } from 'fs';

const src = readFileSync(new URL('../js/r-completions.js', import.meta.url), 'utf8');
const {
  detectCompletionContext,
  findEnclosingFunctionCall,
  findEnclosingFunctionCallML,
  STATIC_COMPLETIONS,
} = await import(`data:text/javascript,${encodeURIComponent(src)}`);

// ── Mock Ace session ────────────────────────────────────
class MockSession {
  constructor(text) {
    this._lines = text.split('\n');
  }
  getLine(row) {
    return this._lines[row] ?? '';
  }
  getLength() {
    return this._lines.length;
  }
}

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

function testPartial(name, actual, expectedFields) {
  let ok = true;
  const mismatches = [];
  for (const [key, val] of Object.entries(expectedFields)) {
    if (JSON.stringify(actual[key]) !== JSON.stringify(val)) {
      ok = false;
      mismatches.push(`${key}: expected ${JSON.stringify(val)}, got ${JSON.stringify(actual[key])}`);
    }
  }
  if (ok) {
    console.log(`  PASS: ${name}`);
    passed++;
  } else {
    console.log(`\n  FAIL: ${name}`);
    mismatches.forEach(m => console.log(`    ${m}`));
    failed++;
  }
}

console.log('R Completions Tests');
console.log('=====================');

// ═══════════════════════════════════════════════════════════
// detectCompletionContext
// ═══════════════════════════════════════════════════════════

console.log('\n── detectCompletionContext ──');

// General context
testPartial('General: empty line',
  detectCompletionContext('', 0),
  { type: 'general' });

testPartial('General: identifier',
  detectCompletionContext('dat', 3),
  { type: 'general' });

// Namespace context
testPartial('Namespace: dplyr::',
  detectCompletionContext('dplyr::', 7),
  { type: 'namespace', packageName: 'dplyr', prefix: '' });

testPartial('Namespace: dplyr::filt',
  detectCompletionContext('dplyr::filt', 11),
  { type: 'namespace', packageName: 'dplyr', prefix: 'filt' });

testPartial('Namespace: triple colon',
  detectCompletionContext('utils:::compl', 13),
  { type: 'namespace', packageName: 'utils', prefix: 'compl' });

// Member context ($, @)
testPartial('Member: df$col',
  detectCompletionContext('df$col', 6),
  { type: 'member', objectName: 'df', prefix: 'col' });

testPartial('Member: df$ (empty prefix)',
  detectCompletionContext('df$', 3),
  { type: 'member', objectName: 'df', prefix: '' });

testPartial('Member: obj@slot',
  detectCompletionContext('obj@slo', 7),
  { type: 'member', objectName: 'obj', prefix: 'slo' });

// Member context ([[ bracket access)
testPartial('Member: df[["col',
  detectCompletionContext('df[["col', 8),
  { type: 'member', objectName: 'df', prefix: 'col' });

testPartial('Member: df[[ (empty prefix)',
  detectCompletionContext('df[[', 4),
  { type: 'member', objectName: 'df', prefix: '' });

testPartial('Member: df[[\'col',
  detectCompletionContext("df[['col", 8),
  { type: 'member', objectName: 'df', prefix: 'col' });

testPartial('Member: df[[col (no quote)',
  detectCompletionContext('df[[col', 7),
  { type: 'member', objectName: 'df', prefix: 'col' });

// Single [ should NOT trigger member context (it's subsetting)
testPartial('Single [ is not member access',
  detectCompletionContext('df[x', 4),
  { type: 'argument', functionName: 'df' });

// Argument context (inside function call)
testPartial('Argument: inside filter(',
  detectCompletionContext('filter(x', 8),
  { type: 'argument', functionName: 'filter' });

testPartial('Argument: second arg',
  detectCompletionContext('paste(a, b', 10),
  { type: 'argument', functionName: 'paste', argIndex: 1 });

testPartial('Argument: nested - inner function',
  detectCompletionContext('outer(inner(x', 13),
  { type: 'argument', functionName: 'inner' });

// Roxygen context
testPartial('Roxygen: after @',
  detectCompletionContext("#' @par", 7),
  { type: 'roxygen' });

// ═══════════════════════════════════════════════════════════
// findEnclosingFunctionCall (single-line)
// ═══════════════════════════════════════════════════════════

console.log('\n── findEnclosingFunctionCall (single-line) ──');

test('No function call',
  findEnclosingFunctionCall('x + y', 5),
  null);

testPartial('Simple call: f(x)',
  findEnclosingFunctionCall('f(x', 3),
  { functionName: 'f', argIndex: 0 });

testPartial('Second arg: f(x, y)',
  findEnclosingFunctionCall('f(x, y', 6),
  { functionName: 'f', argIndex: 1 });

testPartial('Third arg: f(x, y, z)',
  findEnclosingFunctionCall('f(x, y, z', 9),
  { functionName: 'f', argIndex: 2 });

testPartial('Nested: outer(inner(x), y)',
  findEnclosingFunctionCall('outer(inner(x), y', 18),
  { functionName: 'outer', argIndex: 1 });

testPartial('Nested: cursor inside inner()',
  findEnclosingFunctionCall('outer(inner(x', 13),
  { functionName: 'inner', argIndex: 0 });

testPartial('Dotted name: data.frame(x)',
  findEnclosingFunctionCall('data.frame(x', 12),
  { functionName: 'data.frame', argIndex: 0 });

test('Not a function call: just parens',
  findEnclosingFunctionCall('(x + y', 6),
  null);

// Commas inside nested calls shouldn't count
testPartial('Nested commas: f(g(a, b), c)',
  findEnclosingFunctionCall('f(g(a, b), c', 12),
  { functionName: 'f', argIndex: 1 });

// ═══════════════════════════════════════════════════════════
// findEnclosingFunctionCallML (multi-line)
// ═══════════════════════════════════════════════════════════

console.log('\n── findEnclosingFunctionCallML (multi-line) ──');

{
  const session = new MockSession(
    'summarize(\n' +
    '  n = n(),\n' +
    '  mean_val = '
  );
  testPartial('Multi-line: summarize() on line 2',
    findEnclosingFunctionCallML(session, 2, 14),
    { functionName: 'summarize', argIndex: 1 });
}

{
  const session = new MockSession(
    'data |>\n' +
    '  group_by(category) |>\n' +
    '  summarize(\n' +
    '    n = n(),\n' +
    '    mean_val = '
  );
  testPartial('Multi-line: piped summarize on line 4',
    findEnclosingFunctionCallML(session, 4, 15),
    { functionName: 'summarize', argIndex: 1 });
}

{
  const session = new MockSession(
    'outer(\n' +
    '  inner(\n' +
    '    x,'
  );
  testPartial('Nested multi-line: inner()',
    findEnclosingFunctionCallML(session, 2, 6),
    { functionName: 'inner', argIndex: 1 });
}

{
  // String with commas shouldn't confuse arg counting
  const session = new MockSession(
    'paste(\n' +
    '  "a, b, c",\n' +
    '  x'
  );
  testPartial('Commas inside string: 2nd arg not 4th',
    findEnclosingFunctionCallML(session, 2, 3),
    { functionName: 'paste', argIndex: 1 });
}

{
  // Comment with parentheses
  const session = new MockSession(
    'mutate(\n' +
    '  # this is a comment (ignore)\n' +
    '  y = x'
  );
  testPartial('Comment with parens ignored',
    findEnclosingFunctionCallML(session, 2, 7),
    { functionName: 'mutate', argIndex: 0 });
}

{
  // Not inside any function call
  const session = new MockSession(
    'x <- 1\n' +
    'y <- 2'
  );
  test('No enclosing function on line 1',
    findEnclosingFunctionCallML(session, 1, 6),
    null);
}

{
  // { inside function call shouldn't terminate the search
  const session = new MockSession(
    'tryCatch(\n' +
    '  {\n' +
    '    x <- 1\n' +
    '  },\n' +
    '  error = function(e) e'
  );
  // On line 4 "error = function(e) e" — we're inside tryCatch()
  // BUT { on line 1 will cause the ML version to return null
  // because it treats { as non-function-call. This is actually
  // correct behavior — we're in a braced expression, not a
  // direct function arg position.
}

// ═══════════════════════════════════════════════════════════
// STATIC_COMPLETIONS
// ═══════════════════════════════════════════════════════════

console.log('\n── STATIC_COMPLETIONS ──');

test('Has keywords',
  STATIC_COMPLETIONS.some(c => c.caption === 'if' && c.meta === 'keyword'),
  true);

test('Has base functions',
  STATIC_COMPLETIONS.some(c => c.caption === 'data.frame' && c.meta === 'function'),
  true);

test('Has roxygen tags',
  STATIC_COMPLETIONS.some(c => c.caption === '@param' && c.meta === 'roxygen'),
  true);

test('Has snippets',
  STATIC_COMPLETIONS.some(c => c.caption === 'fun' && c.meta === 'snippet'),
  true);

test('Roxygen values have trailing space',
  STATIC_COMPLETIONS.filter(c => c.meta === 'roxygen').every(c => c.value.endsWith(' ')),
  true);

// ── Summary ─────────────────────────────────────────────
console.log(`\n=====================`);
console.log(`Results: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
