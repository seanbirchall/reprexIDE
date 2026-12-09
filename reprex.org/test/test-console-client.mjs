// ============================================================
// Test harness for console-client.js
// Run: node test/test-console-client.mjs
//
// Tests: ConsoleClient — mode management, message routing,
//   operation handling, busy state
//
// We mock window, document, iframe, postMessage to test
// the client's logic without a browser.
// ============================================================

import { readFileSync } from 'fs';

const src = readFileSync(new URL('../js/console-client.js', import.meta.url), 'utf8');

// Mock browser globals
globalThis.window = {
  addEventListener: () => {},
  removeEventListener: () => {},
  location: { hostname: 'reprex.org' },
};
globalThis.document = {
  createElement: (tag) => ({
    tagName: tag,
    src: '',
    style: {},
    remove: () => {},
    setAttribute: () => {},
    set allow(v) {},
    get contentWindow() { return null; },
    set onerror(fn) {},
    set onload(fn) {},
  }),
  dispatchEvent: () => {},
};
globalThis.navigator = { clipboard: { writeText: async () => {} } };

const { ConsoleClient } = await import(`data:text/javascript,${encodeURIComponent(src)}`);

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

console.log('Console Client Tests');
console.log('=====================');

// ═══════════════════════════════════════════════════════════
// Constructor defaults
// ═══════════════════════════════════════════════════════════

console.log('\n── Constructor defaults ──');

{
  const client = new ConsoleClient();

  test('Default mode is editor',
    client.mode,
    'editor');

  test('Not ready by default',
    client.isReady,
    false);

  test('Not busy by default',
    client.batchMode,
    false);

  test('Viewer not ready',
    client.viewerReady,
    false);

  test('Output not ready',
    client.outputReady,
    false);

  test('Pending viewer messages empty',
    client.pendingViewerMessages.length,
    0);

  test('Pending output messages empty',
    client.pendingOutputMessages.length,
    0);
}

// ═══════════════════════════════════════════════════════════
// setMode
// ═══════════════════════════════════════════════════════════

console.log('\n── setMode ──');

{
  const client = new ConsoleClient();

  client.setMode('chat');
  test('Mode set to chat',
    client.mode,
    'chat');

  client.setMode('editor');
  test('Mode set back to editor',
    client.mode,
    'editor');

  // Invalid mode should not change
  client.setMode('invalid');
  test('Invalid mode ignored',
    client.mode,
    'editor');
}

// ═══════════════════════════════════════════════════════════
// ready getter
// ═══════════════════════════════════════════════════════════

console.log('\n── ready getter ──');

{
  const client = new ConsoleClient();

  test('ready returns isReady (false)',
    client.ready,
    false);

  client.isReady = true;
  test('ready returns isReady (true)',
    client.ready,
    true);
}

// ═══════════════════════════════════════════════════════════
// isViewerReady / isOutputReady getters
// ═══════════════════════════════════════════════════════════

console.log('\n── Viewer/Output ready getters ──');

{
  const client = new ConsoleClient();

  test('isViewerReady default false',
    client.isViewerReady,
    false);

  client.viewerReady = true;
  test('isViewerReady true',
    client.isViewerReady,
    true);

  test('isOutputReady default false',
    client.isOutputReady,
    false);

  client.outputReady = true;
  test('isOutputReady true',
    client.isOutputReady,
    true);
}

// ═══════════════════════════════════════════════════════════
// execute / throw when not ready
// ═══════════════════════════════════════════════════════════

console.log('\n── execute when not ready ──');

{
  const client = new ConsoleClient();

  let threwError = false;
  try {
    client.execute('x <- 1');
  } catch (e) {
    threwError = true;
  }
  test('execute throws when not ready',
    threwError,
    true);
}

// ═══════════════════════════════════════════════════════════
// _handleOperationResult
// ═══════════════════════════════════════════════════════════

console.log('\n── _handleOperationResult ──');

{
  const client = new ConsoleClient();

  // Set up a pending operation
  let resolvedValue = null;
  let rejectedError = null;
  client.pendingOperations.set('op_1', {
    resolve: (v) => { resolvedValue = v; },
    reject: (e) => { rejectedError = e; },
  });

  // Simulate successful result
  client._handleOperationResult({ id: 'op_1', data: 'hello' });

  test('Operation resolved',
    resolvedValue?.data,
    'hello');

  test('Operation removed from pending',
    client.pendingOperations.has('op_1'),
    false);
}

{
  const client = new ConsoleClient();

  let rejectedError = null;
  client.pendingOperations.set('op_2', {
    resolve: () => {},
    reject: (e) => { rejectedError = e; },
  });

  // Simulate error result
  client._handleOperationResult({ id: 'op_2', error: 'something went wrong' });

  test('Operation rejected on error',
    rejectedError?.message,
    'something went wrong');
}

{
  const client = new ConsoleClient();

  // No pending operation — should not throw
  let threwError = false;
  try {
    client._handleOperationResult({ id: 'op_999', data: 'orphan' });
  } catch {
    threwError = true;
  }
  test('No throw for unknown operation ID',
    threwError,
    false);
}

// ═══════════════════════════════════════════════════════════
// _handleFsResult
// ═══════════════════════════════════════════════════════════

console.log('\n── _handleFsResult ──');

{
  const client = new ConsoleClient();

  let resolvedValue = null;
  client.pendingFsOperations.set('fs_1', {
    resolve: (v) => { resolvedValue = v; },
    reject: () => {},
  });

  client._handleFsResult({ id: 'fs_1', success: true, content: 'file data' });

  test('FS operation resolved',
    resolvedValue?.content,
    'file data');

  test('FS operation removed from pending',
    client.pendingFsOperations.has('fs_1'),
    false);
}

{
  const client = new ConsoleClient();

  let rejectedError = null;
  client.pendingFsOperations.set('fs_2', {
    resolve: () => {},
    reject: (e) => { rejectedError = e; },
  });

  client._handleFsResult({ id: 'fs_2', success: false, error: 'not found' });

  test('FS operation rejected on failure',
    rejectedError?.message,
    'not found');
}

// ═══════════════════════════════════════════════════════════
// _handleMessage routing
// ═══════════════════════════════════════════════════════════

console.log('\n── _handleMessage routing ──');

{
  const client = new ConsoleClient({
    sandboxUrl: 'https://console.scrapeable.com',
    viewerUrl: 'https://viewer.scrapeable.com',
    outputUrl: 'https://output.scrapeable.com',
  });

  // Track which handler was called
  let consoleHandled = false;
  let viewerHandled = false;
  let outputHandled = false;

  client._handleConsoleMessage = () => { consoleHandled = true; };
  client._handleViewerMessage = () => { viewerHandled = true; };
  client._handleOutputMessage = () => { outputHandled = true; };

  // Console origin
  client._handleMessage({ origin: 'https://console.scrapeable.com', data: {} });
  test('Console origin routes to console handler',
    consoleHandled,
    true);

  // Viewer origin
  client._handleMessage({ origin: 'https://viewer.scrapeable.com', data: {} });
  test('Viewer origin routes to viewer handler',
    viewerHandled,
    true);

  // Output origin
  client._handleMessage({ origin: 'https://output.scrapeable.com', data: {} });
  test('Output origin routes to output handler',
    outputHandled,
    true);

  // Unknown origin — ignored
  let unknownHandled = false;
  const origConsole = client._handleConsoleMessage;
  client._handleConsoleMessage = () => { unknownHandled = true; };
  client._handleMessage({ origin: 'https://evil.com', data: {} });
  test('Unknown origin ignored',
    unknownHandled,
    false);
}

// ═══════════════════════════════════════════════════════════
// Pending message queuing
// ═══════════════════════════════════════════════════════════

console.log('\n── Pending message queuing ──');

{
  const client = new ConsoleClient({
    sandboxUrl: 'https://console.scrapeable.com',
    viewerUrl: 'https://viewer.scrapeable.com',
  });
  // _routeToViewer requires viewerIframe to be set for queueing
  client.viewerIframe = { contentWindow: { postMessage: () => {} } };

  // Viewer not ready — should queue
  client._routeToViewer({ type: 'render:plot' });
  test('Message queued when viewer not ready',
    client.pendingViewerMessages.length,
    1);

  test('Queued message type',
    client.pendingViewerMessages[0].type,
    'render:plot');
}

{
  const client = new ConsoleClient({
    sandboxUrl: 'https://console.scrapeable.com',
    outputUrl: 'https://output.scrapeable.com',
  });
  // _routeToOutput requires outputIframe to be set for queueing
  client.outputIframe = { contentWindow: { postMessage: () => {} } };

  // Output not ready — should queue
  client._routeToOutput({ type: 'stdout', data: 'hello' });
  test('Message queued when output not ready',
    client.pendingOutputMessages.length,
    1);
}

// ═══════════════════════════════════════════════════════════
// Flush pending messages
// ═══════════════════════════════════════════════════════════

console.log('\n── Flush pending messages ──');

{
  const client = new ConsoleClient();

  const sent = [];
  client._sendToViewer = (msg) => { sent.push(msg); };
  client.pendingViewerMessages = [
    { type: 'render:plot' },
    { type: 'render:widget' },
  ];

  client._flushPendingViewerMessages();

  test('All pending viewer messages sent',
    sent.length,
    2);

  test('Pending viewer queue cleared',
    client.pendingViewerMessages.length,
    0);
}

{
  const client = new ConsoleClient();

  const sent = [];
  client._sendToOutput = (msg) => { sent.push(msg); };
  client.pendingOutputMessages = [
    { type: 'stdout', data: 'hello' },
  ];

  client._flushPendingOutputMessages();

  test('Pending output messages sent',
    sent.length,
    1);

  test('Pending output queue cleared',
    client.pendingOutputMessages.length,
    0);
}

// ═══════════════════════════════════════════════════════════
// destroy
// ═══════════════════════════════════════════════════════════

console.log('\n── destroy ──');

{
  const client = new ConsoleClient();
  client.isReady = true;
  client.viewerReady = true;
  client.outputReady = true;
  client.pendingOperations.set('op_1', {});
  client.pendingFsOperations.set('fs_1', {});
  client.pendingViewerMessages = [{ type: 'test' }];
  client.pendingOutputMessages = [{ type: 'test' }];

  client.destroy();

  test('isReady false after destroy',
    client.isReady,
    false);

  test('viewerReady false after destroy',
    client.viewerReady,
    false);

  test('outputReady false after destroy',
    client.outputReady,
    false);

  test('iframe null after destroy',
    client.iframe,
    null);

  test('viewerIframe null after destroy',
    client.viewerIframe,
    null);

  test('outputIframe null after destroy',
    client.outputIframe,
    null);

  test('Pending operations cleared',
    client.pendingOperations.size,
    0);

  test('Pending FS operations cleared',
    client.pendingFsOperations.size,
    0);

  test('Pending viewer messages cleared',
    client.pendingViewerMessages.length,
    0);

  test('Pending output messages cleared',
    client.pendingOutputMessages.length,
    0);
}

// ═══════════════════════════════════════════════════════════
// Constructor with custom options
// ═══════════════════════════════════════════════════════════

console.log('\n── Constructor with options ──');

{
  let readyCalled = false;
  let errorMsg = null;

  const client = new ConsoleClient({
    mode: 'chat',
    sandboxUrl: 'https://custom-console.example.com',
    viewerUrl: 'https://custom-viewer.example.com',
    outputUrl: 'https://custom-output.example.com',
    onReady: () => { readyCalled = true; },
    onError: (msg) => { errorMsg = msg; },
  });

  test('Custom mode',
    client.mode,
    'chat');

  test('Custom sandbox origin',
    client.sandboxOrigin,
    'https://custom-console.example.com');

  test('Custom viewer origin',
    client.viewerOrigin,
    'https://custom-viewer.example.com');

  test('Custom output origin',
    client.outputOrigin,
    'https://custom-output.example.com');
}

// ═══════════════════════════════════════════════════════════
// Edge cases: lifecycle & destroy
// ═══════════════════════════════════════════════════════════

console.log('\n── Lifecycle edge cases ──');

{
  // Double destroy should not throw
  const client = new ConsoleClient();
  client.isReady = true;
  let threw = false;
  try {
    client.destroy();
    client.destroy();
  } catch (e) {
    threw = true;
  }
  test('Double destroy does not throw', threw, false);
  test('Still not ready after double destroy', client.isReady, false);
}

{
  // Operations resolve/reject after destroy — orphaned operations
  const client = new ConsoleClient();
  let resolved = false;
  let rejected = false;
  client.pendingOperations.set('op_orphan', {
    resolve: () => { resolved = true; },
    reject: (e) => { rejected = true; },
  });

  client.destroy();
  test('Pending operations cleared by destroy',
    client.pendingOperations.size, 0);
  // Neither resolve nor reject was called — just cleared
  test('Orphaned operation not resolved', resolved, false);
  test('Orphaned operation not rejected', rejected, false);
}

{
  // setMode back and forth
  const client = new ConsoleClient();
  client.setMode('chat');
  test('Mode switch to chat', client.mode, 'chat');
  client.setMode('editor');
  test('Mode switch back to editor', client.mode, 'editor');
  client.setMode('chat');
  client.setMode('chat');
  test('Redundant mode set is idempotent', client.mode, 'chat');
}

{
  // Flush when queue is already empty
  const client = new ConsoleClient();
  const sent = [];
  client._sendToViewer = (msg) => { sent.push(msg); };
  client.pendingViewerMessages = [];
  client._flushPendingViewerMessages();
  test('Flush empty viewer queue: nothing sent', sent.length, 0);
}

{
  // _handleOperationResult with error property
  const client = new ConsoleClient();
  let rejectedError = null;
  client.pendingOperations.set('op_err', {
    resolve: () => {},
    reject: (e) => { rejectedError = e; },
  });
  client._handleOperationResult({ id: 'op_err', error: 'timeout' });
  test('Operation error creates Error object',
    rejectedError instanceof Error, true);
  test('Operation error has correct message',
    rejectedError?.message, 'timeout');
}

{
  // Multiple operations pending simultaneously
  const client = new ConsoleClient();
  const results = [];
  for (let i = 0; i < 5; i++) {
    client.pendingOperations.set(`multi_${i}`, {
      resolve: (v) => { results.push({ id: i, data: v?.data }); },
      reject: () => {},
    });
  }

  // Resolve them out of order
  client._handleOperationResult({ id: 'multi_3', data: 'third' });
  client._handleOperationResult({ id: 'multi_0', data: 'zeroth' });
  client._handleOperationResult({ id: 'multi_4', data: 'fourth' });

  test('Out-of-order resolution: 3 resolved', results.length, 3);
  test('Remaining pending: 2', client.pendingOperations.size, 2);
  test('Correct ops remain', client.pendingOperations.has('multi_1'), true);
  test('Correct ops remain', client.pendingOperations.has('multi_2'), true);
}

console.log('\n── Edge: message routing with batch mode ──');

{
  const client = new ConsoleClient();
  test('batchMode default false', client.batchMode, false);
  client.batchMode = true;
  test('batchMode set to true', client.batchMode, true);
  client.batchMode = false;
  test('batchMode set back to false', client.batchMode, false);
}

console.log('\n── Edge: URL origin parsing ──');

{
  // Verify origins are parsed correctly from URLs with paths
  const client = new ConsoleClient({
    sandboxUrl: 'https://console.scrapeable.com/some/path',
    viewerUrl: 'https://viewer.scrapeable.com:8080',
  });
  test('Origin strips path',
    client.sandboxOrigin,
    'https://console.scrapeable.com');
  test('Origin preserves port',
    client.viewerOrigin,
    'https://viewer.scrapeable.com:8080');
}

{
  // ready getter reflects isReady
  const client = new ConsoleClient();
  test('ready getter: false initially', client.ready, false);
  client.isReady = true;
  test('ready getter: true after set', client.ready, true);
  client.isReady = false;
  test('ready getter: false after unset', client.ready, false);
}

// ── Summary ─────────────────────────────────────────────
console.log(`\n=====================`);
console.log(`Results: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
