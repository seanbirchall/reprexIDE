// ============================================================
// Test harness for completion-bridge.js
// Run: node test/test-completion-bridge.mjs
//
// Tests: CompletionBridge — caching, filtering, scoring,
//   data extraction (without actual WebR/iframe)
// ============================================================

import { readFileSync } from 'fs';

const src = readFileSync(new URL('../js/completion-bridge.js', import.meta.url), 'utf8');
const { CompletionBridge } = await import(`data:text/javascript,${encodeURIComponent(src)}`);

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

// ── Mock ConsoleClient ──────────────────────────────────
class MockClient {
  constructor() {
    this._completions = null;
    this._signature = null;
    this._pkgExports = null;
    this._members = null;
  }
  async rComplete(line, col) { return this._completions; }
  async rSignature(fnName) { return this._signature; }
  async rPkgExports(pkgName) { return this._pkgExports; }
  async rMembers(objName) { return this._members; }
}

console.log('Completion Bridge Tests');
console.log('=====================');

// ═══════════════════════════════════════════════════════════
// init / ready state
// ═══════════════════════════════════════════════════════════

console.log('\n── init / ready state ──');

{
  const client = new MockClient();
  const bridge = new CompletionBridge(client);

  test('Not ready before init',
    bridge.ready,
    false);

  await bridge.init();

  test('Ready after init',
    bridge.ready,
    true);
}

// ═══════════════════════════════════════════════════════════
// setBusy / gating
// ═══════════════════════════════════════════════════════════

console.log('\n── setBusy / gating ──');

{
  const client = new MockClient();
  const bridge = new CompletionBridge(client);
  await bridge.init();

  test('Not busy by default',
    bridge.busy,
    false);

  bridge.setBusy(true);
  test('Busy after setBusy(true)',
    bridge.busy,
    true);

  // getCompletions should return empty when busy
  const results = await bridge.getCompletions('x', 1);
  test('getCompletions returns [] when busy',
    results,
    []);

  bridge.setBusy(false);
  test('Not busy after setBusy(false)',
    bridge.busy,
    false);
}

// ═══════════════════════════════════════════════════════════
// _extractRichCompletions
// ═══════════════════════════════════════════════════════════

console.log('\n── _extractRichCompletions ──');

{
  const client = new MockClient();
  const bridge = new CompletionBridge(client);

  // Simulate toJs() output shape
  const data = {
    type: 'list',
    names: ['values', 'types', 'metas'],
    values: [
      { type: 'character', values: ['filter', 'mutate', 'select'] },
      { type: 'character', values: ['function', 'function', 'function'] },
      { type: 'character', values: ['dplyr', 'dplyr', 'dplyr'] },
    ]
  };

  const results = bridge._extractRichCompletions(data);
  test('Extracts 3 completions',
    results.length,
    3);

  test('First completion value',
    results[0].value,
    'filter');

  test('First completion type',
    results[0].type,
    'function');

  test('First completion meta',
    results[0].meta,
    'dplyr');
}

{
  const client = new MockClient();
  const bridge = new CompletionBridge(client);

  // Null data
  test('null data returns []',
    bridge._extractRichCompletions(null),
    []);

  // Missing names
  test('no names returns []',
    bridge._extractRichCompletions({ values: [] }),
    []);

  // Missing values key
  test('no values key returns []',
    bridge._extractRichCompletions({ names: ['other'], values: [{ values: [] }] }),
    []);
}

// ═══════════════════════════════════════════════════════════
// _extractStringArray
// ═══════════════════════════════════════════════════════════

console.log('\n── _extractStringArray ──');

{
  const client = new MockClient();
  const bridge = new CompletionBridge(client);

  test('From toJs character vector',
    bridge._extractStringArray({ type: 'character', values: ['a', 'b', 'c'] }),
    ['a', 'b', 'c']);

  test('Filters non-strings',
    bridge._extractStringArray({ values: ['a', null, 42, 'b'] }),
    ['a', 'b']);

  test('Plain array',
    bridge._extractStringArray(['x', 'y']),
    ['x', 'y']);

  test('null returns []',
    bridge._extractStringArray(null),
    []);

  test('undefined returns []',
    bridge._extractStringArray(undefined),
    []);
}

// ═══════════════════════════════════════════════════════════
// _extractSingleString
// ═══════════════════════════════════════════════════════════

console.log('\n── _extractSingleString ──');

{
  const client = new MockClient();
  const bridge = new CompletionBridge(client);

  test('Plain string',
    bridge._extractSingleString('hello'),
    'hello');

  test('From toJs values',
    bridge._extractSingleString({ values: ['world'] }),
    'world');

  test('null returns empty',
    bridge._extractSingleString(null),
    '');
}

// ═══════════════════════════════════════════════════════════
// _filterByPrefix
// ═══════════════════════════════════════════════════════════

console.log('\n── _filterByPrefix ──');

{
  const client = new MockClient();
  const bridge = new CompletionBridge(client);

  const items = [
    { value: 'filter' },
    { value: 'find' },
    { value: 'mutate' },
    { value: 'Fit' },
  ];

  test('Filter by "fi" (case insensitive)',
    bridge._filterByPrefix(items, 'fi').map(i => i.value),
    ['filter', 'find', 'Fit']);

  test('Filter by "mut"',
    bridge._filterByPrefix(items, 'mut').map(i => i.value),
    ['mutate']);

  test('Empty prefix returns all',
    bridge._filterByPrefix(items, '').length,
    4);

  test('No matches returns []',
    bridge._filterByPrefix(items, 'xyz'),
    []);
}

// ═══════════════════════════════════════════════════════════
// _scoreForType
// ═══════════════════════════════════════════════════════════

console.log('\n── _scoreForType ──');

{
  const client = new MockClient();
  const bridge = new CompletionBridge(client);

  test('argument score',
    bridge._scoreForType('argument'),
    800);

  test('function score',
    bridge._scoreForType('function'),
    650);

  test('package score',
    bridge._scoreForType('package'),
    500);

  test('unknown type default score',
    bridge._scoreForType('custom_thing'),
    600);
}

// ═══════════════════════════════════════════════════════════
// packageCache
// ═══════════════════════════════════════════════════════════

console.log('\n── packageCache ──');

{
  const client = new MockClient();
  client._pkgExports = {
    names: ['values', 'types'],
    values: [
      { values: ['filter', 'mutate', 'select', 'arrange'] },
      { values: ['function', 'function', 'function', 'function'] },
    ]
  };

  const bridge = new CompletionBridge(client);
  await bridge.init();

  // First call — fetches from client
  const results = await bridge.getNamespaceCompletions('dplyr', '');
  test('Namespace returns 4 results',
    results.length,
    4);

  // Should be cached now
  test('Package cached',
    bridge.packageCache.has('dplyr'),
    true);

  // Second call with prefix — uses cache
  const filtered = await bridge.getNamespaceCompletions('dplyr', 'fil');
  test('Cached + filtered returns 1',
    filtered.length,
    1);
  test('Filtered result is filter',
    filtered[0].value,
    'filter');
}

// ═══════════════════════════════════════════════════════════
// signatureCache
// ═══════════════════════════════════════════════════════════

console.log('\n── signatureCache ──');

{
  const client = new MockClient();
  client._signature = {
    names: ['name', 'args', 'signature', 'arg_strings'],
    values: [
      { values: ['filter'] },
      { values: ['.data', '...', '.by', '.preserve'] },
      { values: ['filter(.data, ..., .by = NULL, .preserve = FALSE)'] },
      { values: ['.data', '...', '.by = NULL', '.preserve = FALSE'] },
    ]
  };

  const bridge = new CompletionBridge(client);
  await bridge.init();

  const sig = await bridge.getFunctionSignature('filter');
  test('Signature name',
    sig.name,
    'filter');

  test('Signature args count',
    sig.args.length,
    4);

  test('Signature string',
    sig.signature,
    'filter(.data, ..., .by = NULL, .preserve = FALSE)');

  test('argStrings count',
    sig.argStrings.length,
    4);

  // Should be cached
  test('Signature cached',
    bridge.signatureCache.has('filter'),
    true);

  // Second call should use cache (even if client returns different data)
  client._signature = null;
  const sig2 = await bridge.getFunctionSignature('filter');
  test('Cached signature returned',
    sig2.name,
    'filter');
}

// ═══════════════════════════════════════════════════════════
// invalidateRuntimeCache
// ═══════════════════════════════════════════════════════════

console.log('\n── invalidateRuntimeCache ──');

{
  const client = new MockClient();
  const bridge = new CompletionBridge(client);
  bridge.signatureCache.set('test', { name: 'test' });
  bridge.packageCache.set('dplyr', [{ value: 'filter' }]);

  bridge.invalidateRuntimeCache();

  test('Signature cache cleared',
    bridge.signatureCache.size,
    0);

  test('Package cache preserved',
    bridge.packageCache.size,
    1);
}

// ═══════════════════════════════════════════════════════════
// getArgumentCompletions
// ═══════════════════════════════════════════════════════════

console.log('\n── getArgumentCompletions ──');

{
  const client = new MockClient();
  client._signature = {
    names: ['name', 'args', 'signature'],
    values: [
      { values: ['paste'] },
      { values: ['...', 'sep', 'collapse'] },
      { values: ['paste(..., sep = " ", collapse = NULL)'] },
    ]
  };

  const bridge = new CompletionBridge(client);
  await bridge.init();

  const args = await bridge.getArgumentCompletions('paste', '');
  test('All args returned',
    args.length,
    3);

  test('Arg format: name + " = "',
    args[1].value,
    'sep = ');

  test('Arg meta is "argument"',
    args[0].meta,
    'argument');

  // Filter by prefix
  const filtered = await bridge.getArgumentCompletions('paste', 'se');
  test('Filter args by prefix',
    filtered.length,
    1);
  test('Filtered arg is sep',
    filtered[0].value,
    'sep = ');
}

// ═══════════════════════════════════════════════════════════
// getCompletions returns empty when not ready
// ═══════════════════════════════════════════════════════════

console.log('\n── Not ready returns empty ──');

{
  const client = new MockClient();
  const bridge = new CompletionBridge(client);
  // Don't call init()

  const results = await bridge.getCompletions('x', 1);
  test('getCompletions empty when not ready',
    results,
    []);

  const ns = await bridge.getNamespaceCompletions('dplyr', '');
  test('getNamespaceCompletions empty when not ready',
    ns,
    []);

  const members = await bridge.getMemberCompletions('df', '');
  test('getMemberCompletions empty when not ready',
    members,
    []);
}

// ── Summary ─────────────────────────────────────────────
console.log(`\n=====================`);
console.log(`Results: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
