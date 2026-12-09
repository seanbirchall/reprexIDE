// ============================================================
// Test harness for editor-client.js — Session class
// Run: node test/test-session.mjs
//
// Tests: Session.isBinaryFile, toJSON, fromJSON, addMessage,
//   clearChat, toSidebarNodes
// ============================================================

import { readFileSync } from 'fs';

// editor-client.js imports from other modules that need DOM.
// We extract the Session class by rewriting imports.
const src = readFileSync(new URL('../js/editor-client.js', import.meta.url), 'utf8');

// Strip imports and extract only the Session class (cut everything after it)
const stripped = src
  // Remove multi-line imports: import { ... } from "...";
  .replace(/import\s*\{[^}]*\}\s*from\s*["'][^"']*["'];?/gs, '')
  // Remove single-line imports: import ... from "..."
  .replace(/^import\s.*$/gm, '')
  // Remove everything after Session class: global functions that use DOM/SidebarEditor
  .replace(/\/\/ ={3,} Global Session Instance ={3,}[\s\S]*$/, '')
  // Replace the global randomUUID with a stub
  .replace(/crypto\.randomUUID\(\)/g, '"test-uuid-" + Math.random().toString(36).slice(2,8)')
  // Replace sanitizeNodeText calls (it's from utils.js)
  .replace(/sanitizeNodeText\(/g, '((t) => String(t).replace(/[<>]/g, ""))(')
  // Replace getIconForFile calls
  .replace(/getIconForFile\(/g, '((f) => "fa-solid fa-file")(');

const { Session } = await import(`data:text/javascript,${encodeURIComponent(stripped)}`);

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

console.log('Session Tests');
console.log('=====================');

// ═══════════════════════════════════════════════════════════
// Constructor
// ═══════════════════════════════════════════════════════════

console.log('\n── Constructor ──');

{
  const session = new Session('test-id-123');
  test('ID from constructor',
    session.id,
    'test-id-123');

  test('Default project name',
    session.projectName,
    'Project');

  test('Empty files',
    session.files,
    []);

  test('Empty chat messages',
    session.chat.messages,
    []);

  test('created is a number',
    typeof session.created,
    'number');
}

{
  const session = new Session();
  test('Auto-generated ID is string',
    typeof session.id,
    'string');

  test('Auto-generated ID is not empty',
    session.id.length > 0,
    true);
}

// ═══════════════════════════════════════════════════════════
// isBinaryFile (static)
// ═══════════════════════════════════════════════════════════

console.log('\n── isBinaryFile ──');

test('xlsx is binary',
  Session.isBinaryFile('data.xlsx'),
  true);

test('xls is binary',
  Session.isBinaryFile('report.xls'),
  true);

test('pdf is binary',
  Session.isBinaryFile('doc.pdf'),
  true);

test('png is binary',
  Session.isBinaryFile('image.png'),
  true);

test('jpg is binary',
  Session.isBinaryFile('photo.jpg'),
  true);

test('jpeg is binary',
  Session.isBinaryFile('photo.jpeg'),
  true);

test('gif is binary',
  Session.isBinaryFile('anim.gif'),
  true);

test('zip is binary',
  Session.isBinaryFile('archive.zip'),
  true);

test('rds is binary',
  Session.isBinaryFile('model.rds'),
  true);

test('rdata is binary',
  Session.isBinaryFile('workspace.rdata'),
  true);

test('rda is binary',
  Session.isBinaryFile('data.rda'),
  true);

test('R file is not binary',
  Session.isBinaryFile('script.R'),
  false);

test('csv is not binary',
  Session.isBinaryFile('data.csv'),
  false);

test('js is not binary',
  Session.isBinaryFile('app.js'),
  false);

test('html is not binary',
  Session.isBinaryFile('index.html'),
  false);

test('txt is not binary',
  Session.isBinaryFile('notes.txt'),
  false);

test('Case insensitive — PNG',
  Session.isBinaryFile('IMAGE.PNG'),
  true);

test('No extension returns false',
  Session.isBinaryFile('Makefile'),
  false);

// ═══════════════════════════════════════════════════════════
// addMessage / clearChat
// ═══════════════════════════════════════════════════════════

console.log('\n── addMessage / clearChat ──');

{
  const session = new Session('test');

  session.addMessage('user', 'Hello!');
  test('One message added',
    session.chat.messages.length,
    1);

  test('Message role',
    session.chat.messages[0].role,
    'user');

  test('Message content',
    session.chat.messages[0].content,
    'Hello!');

  test('Message has timestamp',
    typeof session.chat.messages[0].timestamp,
    'number');

  session.addMessage('assistant', 'Hi there!');
  test('Two messages now',
    session.chat.messages.length,
    2);

  session.clearChat();
  test('Chat cleared',
    session.chat.messages.length,
    0);
}

// ═══════════════════════════════════════════════════════════
// toJSON / fromJSON
// ═══════════════════════════════════════════════════════════

console.log('\n── toJSON / fromJSON ──');

{
  const session = new Session('json-test');
  session.projectName = 'TestProject';
  session.files = [
    { path: '/home/web_user/TestProject/script.R', content: 'x <- 1', encoding: 'utf8', modified: 123 },
  ];
  session.addMessage('user', 'test message');

  const json = session.toJSON();

  test('JSON has id',
    json.id,
    'json-test');

  test('JSON has projectName',
    json.projectName,
    'TestProject');

  test('JSON has files',
    json.files.length,
    1);

  test('JSON has chat',
    json.chat.messages.length,
    1);

  // Round-trip
  const restored = Session.fromJSON(json);

  test('Restored id',
    restored.id,
    'json-test');

  test('Restored projectName',
    restored.projectName,
    'TestProject');

  test('Restored files count',
    restored.files.length,
    1);

  test('Restored file content',
    restored.files[0].content,
    'x <- 1');

  test('Restored chat messages',
    restored.chat.messages.length,
    1);

  test('Restored message content',
    restored.chat.messages[0].content,
    'test message');
}

{
  // fromJSON with missing fields
  const restored = Session.fromJSON({
    id: 'minimal',
    created: 100,
    modified: 200,
    projectName: 'Minimal',
  });

  test('Missing files defaults to []',
    restored.files,
    []);

  test('Missing chat defaults',
    restored.chat.messages,
    []);
}

// ═══════════════════════════════════════════════════════════
// toSidebarNodes
// ═══════════════════════════════════════════════════════════

console.log('\n── toSidebarNodes ──');

{
  const session = new Session('sidebar-test');
  session.projectName = 'MyApp';
  session.files = [
    { path: '/home/web_user/MyApp/script.R', content: 'x <- 1', encoding: 'utf8' },
    { path: '/home/web_user/MyApp/data/raw.csv', content: 'a,b', encoding: 'utf8' },
    { path: '/home/web_user/MyApp/src/utils.R', content: 'f <- 1', encoding: 'utf8' },
  ];

  const root = session.toSidebarNodes();

  test('Root id is "project"',
    root.id,
    'project');

  test('Root text is project name',
    root.text,
    'MyApp');

  test('Root is folder',
    root.isFolder,
    true);

  test('Root is expanded',
    root.expanded,
    true);

  // Should have: script.R, data/ folder, src/ folder
  test('Root has 3 children',
    root.nodes.length,
    3);

  // Find the data folder
  const dataFolder = root.nodes.find(n => n.text === 'data');
  test('data folder exists',
    dataFolder !== undefined,
    true);

  test('data folder is folder',
    dataFolder?.isFolder,
    true);

  test('data folder has 1 child',
    dataFolder?.nodes?.length,
    1);

  test('data folder child is raw.csv',
    dataFolder?.nodes?.[0]?.text,
    'raw.csv');
}

{
  // Empty session
  const session = new Session('empty');
  session.projectName = 'Empty';
  session.files = [];

  const root = session.toSidebarNodes();
  test('Empty session has no children',
    root.nodes.length,
    0);
}

{
  // Files outside project path are skipped
  const session = new Session('skip');
  session.projectName = 'Proj';
  session.files = [
    { path: '/other/path/file.R', content: '', encoding: 'utf8' },
  ];

  const root = session.toSidebarNodes();
  test('Files outside project path skipped',
    root.nodes.length,
    0);
}

// ═══════════════════════════════════════════════════════════
// BINARY_EXTENSIONS set
// ═══════════════════════════════════════════════════════════

console.log('\n── BINARY_EXTENSIONS ──');

test('BINARY_EXTENSIONS is a Set',
  Session.BINARY_EXTENSIONS instanceof Set,
  true);

test('Has common binary extensions',
  ['xlsx', 'pdf', 'png', 'zip', 'rds'].every(ext => Session.BINARY_EXTENSIONS.has(ext)),
  true);

test('Does not have text extensions',
  ['r', 'csv', 'js', 'html', 'txt'].every(ext => !Session.BINARY_EXTENSIONS.has(ext)),
  true);

// ═══════════════════════════════════════════════════════════
// Edge cases: round-trip integrity
// ═══════════════════════════════════════════════════════════

console.log('\n── Round-trip edge cases ──');

{
  // Unicode content in files and project name
  const session = new Session('unicode-test');
  session.projectName = 'Análisis_日本語';
  session.files = [
    { path: '/home/web_user/Análisis_日本語/données.R', content: 'x <- "héllo wörld 🎉"', encoding: 'utf8', modified: 1 },
  ];
  session.addMessage('user', 'Tëst with üñicödé 🚀');

  const json = session.toJSON();
  const restored = Session.fromJSON(json);

  test('Unicode project name round-trips',
    restored.projectName,
    'Análisis_日本語');

  test('Unicode file content round-trips',
    restored.files[0].content,
    'x <- "héllo wörld 🎉"');

  test('Unicode chat message round-trips',
    restored.chat.messages[0].content,
    'Tëst with üñicödé 🚀');
}

{
  // Deeply nested folder structure
  const session = new Session('deep-folders');
  session.projectName = 'Deep';
  session.files = [
    { path: '/home/web_user/Deep/a/b/c/d/e/file.R', content: 'x <- 1', encoding: 'utf8' },
    { path: '/home/web_user/Deep/a/b/other.R', content: 'y <- 2', encoding: 'utf8' },
  ];

  const root = session.toSidebarNodes();
  // Navigate: root → a → b → c → d → e → file.R
  const a = root.nodes.find(n => n.text === 'a');
  test('Deep: folder a exists', a !== undefined, true);
  const b = a?.nodes?.find(n => n.text === 'b');
  test('Deep: folder b exists', b !== undefined, true);
  // b should have c (folder) and other.R (file)
  test('Deep: b has 2 children', b?.nodes?.length, 2);
  const c = b?.nodes?.find(n => n.text === 'c');
  test('Deep: folder c exists', c !== undefined, true);
  const d = c?.nodes?.find(n => n.text === 'd');
  const e = d?.nodes?.find(n => n.text === 'e');
  const file = e?.nodes?.find(n => n.text === 'file.R');
  // Content no longer stored on sidebar nodes (lives in VFS)
  test('Deep: file.R at 5 levels deep', file?.text, 'file.R');
}

{
  // Round-trip with empty file content
  const session = new Session('empty-files');
  session.projectName = 'EmptyProj';
  session.files = [
    { path: '/home/web_user/EmptyProj/empty.R', content: '', encoding: 'utf8' },
    { path: '/home/web_user/EmptyProj/also-empty.csv', content: '', encoding: 'utf8' },
  ];

  const json = session.toJSON();
  const restored = Session.fromJSON(json);

  test('Empty file content preserved',
    restored.files[0].content, '');
  test('Both empty files preserved',
    restored.files.length, 2);
}

{
  // Binary file entries
  const session = new Session('binary-test');
  session.projectName = 'BinProj';
  session.files = [
    { path: '/home/web_user/BinProj/data.xlsx', content: 'base64data...', encoding: 'base64' },
    { path: '/home/web_user/BinProj/image.png', content: 'iVBORw0K...', encoding: 'base64' },
  ];

  const root = session.toSidebarNodes();
  const xlsx = root.nodes.find(n => n.text === 'data.xlsx');
  test('Binary file appears in sidebar', xlsx !== undefined, true);
  test('Binary file node created', xlsx?.text, 'data.xlsx');
}

console.log('\n── Malformed JSON edge cases ──');

{
  // fromJSON with null projectName
  const restored = Session.fromJSON({
    id: 'null-proj',
    created: 100,
    modified: 200,
    projectName: null,
  });
  test('Null projectName handled',
    restored.projectName, null);
}

{
  // fromJSON with extra unknown fields — should not throw
  let threw = false;
  try {
    const restored = Session.fromJSON({
      id: 'extra-fields',
      created: 100,
      modified: 200,
      projectName: 'Test',
      unknownField: 'should be ignored',
      anotherField: { nested: true },
    });
    test('Extra fields: id preserved', restored.id, 'extra-fields');
  } catch (e) {
    threw = true;
  }
  test('Extra fields do not throw', threw, false);
}

{
  // fromJSON with empty string id
  const restored = Session.fromJSON({
    id: '',
    created: 100,
    modified: 200,
    projectName: 'Test',
  });
  test('Empty string id preserved', restored.id, '');
}

{
  // Multiple addMessage then clearChat then addMessage again
  const session = new Session('multi-clear');
  session.addMessage('user', 'msg1');
  session.addMessage('assistant', 'msg2');
  session.addMessage('user', 'msg3');
  test('3 messages added', session.chat.messages.length, 3);

  session.clearChat();
  test('Chat cleared to 0', session.chat.messages.length, 0);

  session.addMessage('user', 'msg4');
  test('Message after clear', session.chat.messages.length, 1);
  test('Message after clear content', session.chat.messages[0].content, 'msg4');

  // Double clear
  session.clearChat();
  session.clearChat();
  test('Double clear safe', session.chat.messages.length, 0);
}

console.log('\n── toSidebarNodes edge cases ──');

{
  // Files with special characters in names
  const session = new Session('special-chars');
  session.projectName = 'Proj';
  session.files = [
    { path: '/home/web_user/Proj/file with spaces.R', content: 'code', encoding: 'utf8' },
    { path: '/home/web_user/Proj/data.2024.csv', content: 'data', encoding: 'utf8' },
    { path: '/home/web_user/Proj/.hidden', content: 'hidden', encoding: 'utf8' },
  ];

  const root = session.toSidebarNodes();
  test('File with spaces exists',
    root.nodes.some(n => n.text === 'file with spaces.R'), true);
  test('File with dots exists',
    root.nodes.some(n => n.text === 'data.2024.csv'), true);
  test('Hidden file exists',
    root.nodes.some(n => n.text === '.hidden'), true);
}

{
  // Duplicate file names in DIFFERENT folders — both should exist
  const session = new Session('dup-names');
  session.projectName = 'DupProj';
  session.files = [
    { path: '/home/web_user/DupProj/src/utils.R', content: 'src utils', encoding: 'utf8' },
    { path: '/home/web_user/DupProj/test/utils.R', content: 'test utils', encoding: 'utf8' },
  ];

  const root = session.toSidebarNodes();
  const src = root.nodes.find(n => n.text === 'src');
  const tst = root.nodes.find(n => n.text === 'test');
  test('src folder has utils.R',
    src?.nodes?.[0]?.text, 'utils.R');
  test('test folder has utils.R',
    tst?.nodes?.[0]?.text, 'utils.R');
  // Content no longer stored on sidebar nodes (lives in VFS)
  test('Both files exist as separate nodes',
    src?.nodes?.[0]?.text === 'utils.R' && tst?.nodes?.[0]?.text === 'utils.R', true);
}

{
  // Large number of files
  const session = new Session('many-files');
  session.projectName = 'BigProj';
  session.files = [];
  for (let i = 0; i < 100; i++) {
    session.files.push({
      path: `/home/web_user/BigProj/file_${i}.R`,
      content: `x_${i} <- ${i}`,
      encoding: 'utf8',
    });
  }

  const json = session.toJSON();
  const restored = Session.fromJSON(json);
  test('100 files round-trip count', restored.files.length, 100);
  test('100 files: last file correct',
    restored.files[99].content, 'x_99 <- 99');

  const root = session.toSidebarNodes();
  test('100 files in sidebar', root.nodes.length, 100);
}

{
  // File path with trailing slash (malformed)
  const session = new Session('trailing-slash');
  session.projectName = 'Proj';
  session.files = [
    { path: '/home/web_user/Proj/', content: '', encoding: 'utf8' },
  ];

  // Should not throw
  let threw = false;
  try {
    session.toSidebarNodes();
  } catch (e) {
    threw = true;
  }
  test('Trailing slash path does not throw', threw, false);
}

// ── Summary ─────────────────────────────────────────────
console.log(`\n=====================`);
console.log(`Results: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
