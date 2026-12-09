// ============================================================
// Test harness for utils.js
// Run: node test/test-utils.mjs
//
// Tests: escapeAttr, sanitizeNodeText, Project store (addFile,
//   getFileContent, setFileContent, removeFile, renameFile,
//   moveFile, hasFile, getFileByPath, getChildrenByPath,
//   clearProject), buildTree, getIconForFile
// ============================================================

import { readFileSync } from 'fs';

const src = readFileSync(new URL('../js/utils.js', import.meta.url), 'utf8');

// utils.js uses document.createElement in escapeHtml — skip that one.
// All other exports are pure JS.
const mod = await import(`data:text/javascript,${encodeURIComponent(src)}`);

const {
  escapeAttr,
  sanitizeNodeText,
  Project,
  addFile,
  getFileContent,
  setFileContent,
  removeFile,
  renameFile,
  moveFile,
  hasFile,
  getFileByPath,
  getChildrenByPath,
  clearProject,
  buildTree,
  getIconForFile,
} = mod;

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

// Reset project store before each section
function resetProject() {
  clearProject();
}

console.log('Utils Tests');
console.log('=====================');

// ═══════════════════════════════════════════════════════════
// escapeAttr
// ═══════════════════════════════════════════════════════════

console.log('\n── escapeAttr ──');

test('Plain text unchanged',
  escapeAttr('hello'),
  'hello');

test('Ampersand escaped',
  escapeAttr('a&b'),
  'a&amp;b');

test('Double quote escaped',
  escapeAttr('a"b'),
  'a&quot;b');

test('Single quote escaped',
  escapeAttr("a'b"),
  'a&#39;b');

test('Less than escaped',
  escapeAttr('a<b'),
  'a&lt;b');

test('Greater than escaped',
  escapeAttr('a>b'),
  'a&gt;b');

test('Multiple special chars',
  escapeAttr('<script>"alert(\'xss\')&"</script>'),
  '&lt;script&gt;&quot;alert(&#39;xss&#39;)&amp;&quot;&lt;/script&gt;');

test('Empty string',
  escapeAttr(''),
  '');

test('Number coerced to string',
  escapeAttr(42),
  '42');

// ═══════════════════════════════════════════════════════════
// sanitizeNodeText
// ═══════════════════════════════════════════════════════════

console.log('\n── sanitizeNodeText ──');

test('Plain text unchanged',
  sanitizeNodeText('hello'),
  'hello');

test('Strips angle brackets',
  sanitizeNodeText('<script>alert(1)</script>'),
  'scriptalert(1)/script');

test('Strips only < and >',
  sanitizeNodeText('a > b < c'),
  'a  b  c');

test('Empty string',
  sanitizeNodeText(''),
  '');

test('No angle brackets unchanged',
  sanitizeNodeText('my-file.R'),
  'my-file.R');

// ═══════════════════════════════════════════════════════════
// Project Store — addFile, hasFile, getFileContent
// ═══════════════════════════════════════════════════════════

console.log('\n── Project Store: addFile / hasFile / getFileContent ──');

resetProject();

test('addFile returns true for new file',
  addFile('f1', 'script.R', '/project/script.R', 'x <- 1'),
  true);

test('hasFile returns true for existing file',
  hasFile('f1'),
  true);

test('hasFile returns false for missing file',
  hasFile('f999'),
  false);

test('getFileContent returns content',
  getFileContent('f1'),
  'x <- 1');

test('getFileContent returns empty string for missing',
  getFileContent('f999'),
  '');

test('addFile returns false for duplicate',
  addFile('f1', 'dup.R', '/project/dup.R', 'y <- 2'),
  false);

// ═══════════════════════════════════════════════════════════
// Project Store — setFileContent
// ═══════════════════════════════════════════════════════════

console.log('\n── Project Store: setFileContent ──');

resetProject();
addFile('f1', 'script.R', '/project/script.R', 'old content');

test('setFileContent returns true',
  setFileContent('f1', 'new content'),
  true);

test('Content is updated',
  getFileContent('f1'),
  'new content');

test('setFileContent returns false for missing',
  setFileContent('f999', 'nope'),
  false);

test('Modified flag is set',
  Project['f1'].modified,
  true);

// ═══════════════════════════════════════════════════════════
// Project Store — removeFile
// ═══════════════════════════════════════════════════════════

console.log('\n── Project Store: removeFile ──');

resetProject();
addFile('f1', 'script.R', '/project/script.R', 'x <- 1');

test('removeFile returns true',
  removeFile('f1'),
  true);

test('File is gone',
  hasFile('f1'),
  false);

test('removeFile returns false for missing',
  removeFile('f1'),
  false);

// ═══════════════════════════════════════════════════════════
// Project Store — renameFile
// ═══════════════════════════════════════════════════════════

console.log('\n── Project Store: renameFile ──');

resetProject();
addFile('f1', 'old.R', '/project/old.R', 'x <- 1');

test('renameFile returns true',
  renameFile('f1', 'new.R'),
  true);

test('Name is updated',
  Project['f1'].name,
  'new.R');

test('Path is updated',
  Project['f1'].path,
  '/project/new.R');

test('renameFile returns false for missing',
  renameFile('f999', 'nope.R'),
  false);

// ═══════════════════════════════════════════════════════════
// Project Store — moveFile
// ═══════════════════════════════════════════════════════════

console.log('\n── Project Store: moveFile ──');

resetProject();
addFile('f1', 'script.R', '/project/script.R', 'x <- 1');

test('moveFile returns true',
  moveFile('f1', '/project/subfolder'),
  true);

test('Path is updated',
  Project['f1'].path,
  '/project/subfolder/script.R');

test('moveFile returns false for missing',
  moveFile('f999', '/nope'),
  false);

// ═══════════════════════════════════════════════════════════
// Project Store — getFileByPath
// ═══════════════════════════════════════════════════════════

console.log('\n── Project Store: getFileByPath ──');

resetProject();
addFile('f1', 'script.R', '/project/script.R', 'x <- 1');

test('getFileByPath finds file',
  getFileByPath('/project/script.R')?.id,
  'f1');

test('getFileByPath returns null for missing',
  getFileByPath('/nope'),
  null);

// ═══════════════════════════════════════════════════════════
// Project Store — getChildrenByPath
// ═══════════════════════════════════════════════════════════

console.log('\n── Project Store: getChildrenByPath ──');

resetProject();
addFile('root', 'project', '/project', '', true);
addFile('f1', 'a.R', '/project/a.R', 'x');
addFile('f2', 'b.R', '/project/b.R', 'y');
addFile('sub', 'subdir', '/project/subdir', '', true);
addFile('f3', 'c.R', '/project/subdir/c.R', 'z');

{
  const children = getChildrenByPath('/project');
  test('Direct children count',
    children.length,
    3);  // a.R, b.R, subdir

  const names = children.map(c => c.name).sort();
  test('Direct children names',
    names,
    ['a.R', 'b.R', 'subdir']);
}

{
  const subChildren = getChildrenByPath('/project/subdir');
  test('Subdir children count',
    subChildren.length,
    1);

  test('Subdir child name',
    subChildren[0].name,
    'c.R');
}

test('Empty path returns empty',
  getChildrenByPath('/nonexistent').length,
  0);

// ═══════════════════════════════════════════════════════════
// Project Store — clearProject
// ═══════════════════════════════════════════════════════════

console.log('\n── Project Store: clearProject ──');

resetProject();
addFile('f1', 'a.R', '/project/a.R', 'x');
addFile('f2', 'b.R', '/project/b.R', 'y');
clearProject();

test('All files removed',
  Object.keys(Project).length,
  0);

// ═══════════════════════════════════════════════════════════
// Project Store — addFile with folder and binary flags
// ═══════════════════════════════════════════════════════════

console.log('\n── Project Store: addFile flags ──');

resetProject();

addFile('dir1', 'src', '/project/src', '', true, false);
test('isFolder flag set',
  Project['dir1'].isFolder,
  true);

test('isBinary default false',
  Project['dir1'].isBinary,
  false);

addFile('img1', 'logo.png', '/project/logo.png', 'base64data', false, true);
test('isBinary flag set',
  Project['img1'].isBinary,
  true);

// ═══════════════════════════════════════════════════════════
// getIconForFile
// ═══════════════════════════════════════════════════════════

console.log('\n── getIconForFile ──');

test('R file icon',
  getIconForFile('script.R'),
  'fa-brands fa-r-project');

test('JS file icon',
  getIconForFile('app.js'),
  'fa-brands fa-js');

test('Python file icon',
  getIconForFile('main.py'),
  'fa-brands fa-python');

test('SQL file icon',
  getIconForFile('query.sql'),
  'fa-solid fa-database');

test('CSS file icon',
  getIconForFile('style.css'),
  'fa-brands fa-css3');

test('HTML file icon',
  getIconForFile('index.html'),
  'fa-brands fa-html5');

test('Markdown icon',
  getIconForFile('README.md'),
  'fa-brands fa-markdown');

test('JSON icon',
  getIconForFile('package.json'),
  'fa-solid fa-file-code');

test('CSV icon',
  getIconForFile('data.csv'),
  'fa-solid fa-file-csv');

test('PNG icon',
  getIconForFile('image.png'),
  'fa-solid fa-file-image');

test('Unknown extension default',
  getIconForFile('file.xyz'),
  'fa-solid fa-file');

test('Case insensitive',
  getIconForFile('SCRIPT.R'),
  'fa-brands fa-r-project');

// ═══════════════════════════════════════════════════════════
// buildTree
// ═══════════════════════════════════════════════════════════

console.log('\n── buildTree ──');

resetProject();

// Build a simple project structure
addFile('root', 'myproject', '/myproject', '', true);
addFile('f1', 'script.R', '/myproject/script.R', 'x <- 1');
addFile('f2', 'data.csv', '/myproject/data.csv', 'a,b\n1,2');
addFile('sub', 'src', '/myproject/src', '', true);
addFile('f3', 'helpers.R', '/myproject/src/helpers.R', 'f <- function() {}');

{
  const tree = buildTree('/myproject');
  test('buildTree returns array',
    Array.isArray(tree),
    true);

  test('buildTree has root node',
    tree.length,
    1);

  test('Root node text',
    tree[0].text,
    'myproject');

  test('Root node is folder',
    tree[0].isFolder,
    true);

  // Children should be sorted: folders first, then alphabetical
  const childTexts = tree[0].nodes.map(n => n.text);
  test('Children sorted (folders first)',
    childTexts[0],
    'src');

  test('Root has 3 children',
    tree[0].nodes.length,
    3);
}

{
  // No files
  resetProject();
  const tree = buildTree('/nonexistent');
  test('buildTree returns empty for missing root',
    tree,
    []);
}

// ── Summary ─────────────────────────────────────────────
console.log(`\n=====================`);
console.log(`Results: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
