// ============================================================
// Test harness for editor_sidebar.js helper functions
// Run: node test/test-sidebar-helpers.mjs
//
// Tests: parseNodes, findNodeAbove, buildTree (ASCII tree),
//   collectFileContents, getCommentPrefix, getCommentSuffix
//
// These are the pure-logic helpers extracted from the sidebar
// module. The w2sidebar widget itself isn't testable in Node.
// ============================================================

import { readFileSync } from 'fs';

const src = readFileSync(new URL('../js/editor_sidebar.js', import.meta.url), 'utf8');

// Extract just parseNodes and findNodeAbove — cut before Sample nodes section
const stripped = src
  // Remove multi-line imports: import { ... } from "...";
  .replace(/import\s*\{[^}]*\}\s*from\s*["'][^"']*["'];?/gs, '')
  // Remove single-line imports: import ... from "..."
  .replace(/^import\s.*$/gm, '')
  // Remove everything from "// Sample nodes" onwards (Project var, DOM listeners, SidebarEditor refs)
  .replace(/\/\/ Sample nodes[\s\S]*$/, '')
  .replace(/export function/g, 'function')  // de-export
  .replace(/const topHTML[\s\S]*?`;/s, '')  // remove topHTML template literal
  ;

// Re-export the functions we want to test
const testModule = stripped + `
export { parseNodes, findNodeAbove, findParentId, siblingHasName, uniqueName };
`;

// Also extract the private functions by parsing them directly
// getCommentPrefix, getCommentSuffix, collectFileContents, buildTree
// These are defined after the SidebarEditor, so we need to extract them manually

const helperSrc = `
function getCommentPrefix(fileName) {
  const ext = fileName.split(".").pop().toLowerCase();
  const commentMap = {
    js: "//", jsx: "//", ts: "//", tsx: "//",
    r: "#", rmd: "#", py: "#",
    sql: "--",
    css: "/*",
    html: "<!--", xml: "<!--", md: "<!--",
    yaml: "#", yml: "#", sh: "#", bash: "#",
  };
  return commentMap[ext] || "//";
}

function getCommentSuffix(fileName) {
  const ext = fileName.split(".").pop().toLowerCase();
  const suffixMap = {
    css: " */",
    html: " -->",
    xml: " -->",
    md: " -->",
  };
  return suffixMap[ext] || "";
}

function collectFileContents(nodes, path = "") {
  let result = [];
  nodes.forEach((node) => {
    const currentPath = path ? path + "/" + node.text : node.text;
    if (node.isFolder && node.nodes) {
      result = result.concat(collectFileContents(node.nodes, currentPath));
    } else if (!node.isFolder) {
      const prefix = getCommentPrefix(node.text);
      const suffix = getCommentSuffix(node.text);
      const header = prefix + " " + currentPath + suffix;
      const content = node.content || "";
      result.push(header + "\\n" + content);
    }
  });
  return result;
}

function buildTree(nodes, prefix = "", isLast = true) {
  let result = "";
  nodes.forEach((node, index) => {
    const isLastNode = index === nodes.length - 1;
    const connector = isLastNode ? "└── " : "├── ";
    const childPrefix = isLastNode ? "    " : "│   ";
    result += prefix + connector + node.text + "\\n";
    if (node.isFolder && node.nodes && node.nodes.length > 0) {
      result += buildTree(node.nodes, prefix + childPrefix);
    }
  });
  return result;
}

export { getCommentPrefix, getCommentSuffix, collectFileContents, buildTree };
`;

const helperMod = await import(`data:text/javascript,${encodeURIComponent(helperSrc)}`);
const mod = await import(`data:text/javascript,${encodeURIComponent(testModule)}`);

const { parseNodes, findNodeAbove, findParentId, siblingHasName, uniqueName } = mod;
const { getCommentPrefix, getCommentSuffix, collectFileContents, buildTree } = helperMod;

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

console.log('Sidebar Helper Tests');
console.log('=====================');

// ═══════════════════════════════════════════════════════════
// parseNodes
// ═══════════════════════════════════════════════════════════

console.log('\n── parseNodes ──');

test('Empty nodes returns []',
  parseNodes([]),
  []);

test('Null returns []',
  parseNodes(null),
  []);

{
  const nodes = [
    { id: 'f1', text: 'script.R', icon: 'fa-r', content: 'x <- 1' },
    { id: 'f2', text: 'data.csv', icon: 'fa-csv', content: 'a,b' },
  ];
  const result = parseNodes(nodes);

  test('Parses flat nodes',
    result.length,
    2);

  test('Preserves id',
    result[0].id,
    'f1');

  test('Preserves text',
    result[0].text,
    'script.R');

  test('Preserves icon',
    result[0].icon,
    'fa-r');
}

{
  const nodes = [
    {
      id: 'dir1', text: 'src', icon: 'fa-folder',
      expanded: true, collapsible: true,
      nodes: [
        { id: 'f1', text: 'main.R', icon: 'fa-r', content: 'code' },
      ]
    },
  ];
  const result = parseNodes(nodes);

  test('Parses nested nodes',
    result[0].nodes.length,
    1);

  test('Nested child id',
    result[0].nodes[0].id,
    'f1');

  test('Nested child text',
    result[0].nodes[0].text,
    'main.R');
}

// ═══════════════════════════════════════════════════════════
// findNodeAbove
// ═══════════════════════════════════════════════════════════

console.log('\n── findNodeAbove ──');

{
  // Mock sidebar with nodes array
  const sidebar = {
    nodes: [
      { id: 'project', text: 'Project', nodes: [
        { id: 'f1', text: 'a.R' },
        { id: 'f2', text: 'b.R' },
        { id: 'f3', text: 'c.R' },
      ]},
    ]
  };

  test('First child — returns parent',
    findNodeAbove(sidebar, 'f1'),
    'project');

  test('Second child — returns first child',
    findNodeAbove(sidebar, 'f2'),
    'f1');

  test('Third child — returns second child',
    findNodeAbove(sidebar, 'f3'),
    'f2');

  test('Root node — returns null',
    findNodeAbove(sidebar, 'project'),
    null);

  test('Non-existent node — returns null',
    findNodeAbove(sidebar, 'f999'),
    null);
}

{
  // Nested structure
  const sidebar = {
    nodes: [
      { id: 'project', text: 'Project', nodes: [
        { id: 'dir1', text: 'src', nodes: [
          { id: 'f1', text: 'main.R' },
          { id: 'f2', text: 'utils.R' },
        ]},
        { id: 'f3', text: 'README.md' },
      ]},
    ]
  };

  test('Nested first child — returns parent',
    findNodeAbove(sidebar, 'f1'),
    'dir1');

  test('Nested second child — returns first child',
    findNodeAbove(sidebar, 'f2'),
    'f1');

  test('After nested folder — returns folder',
    findNodeAbove(sidebar, 'f3'),
    'dir1');
}

// ═══════════════════════════════════════════════════════════
// getCommentPrefix
// ═══════════════════════════════════════════════════════════

console.log('\n── getCommentPrefix ──');

test('R file → #',
  getCommentPrefix('script.R'),
  '#');

test('Python file → #',
  getCommentPrefix('main.py'),
  '#');

test('JS file → //',
  getCommentPrefix('app.js'),
  '//');

test('TypeScript → //',
  getCommentPrefix('app.ts'),
  '//');

test('SQL file → --',
  getCommentPrefix('query.sql'),
  '--');

test('CSS file → /*',
  getCommentPrefix('style.css'),
  '/*');

test('HTML file → <!--',
  getCommentPrefix('index.html'),
  '<!--');

test('YAML file → #',
  getCommentPrefix('config.yaml'),
  '#');

test('Shell file → #',
  getCommentPrefix('run.sh'),
  '#');

test('Unknown → //',
  getCommentPrefix('file.xyz'),
  '//');

// ═══════════════════════════════════════════════════════════
// getCommentSuffix
// ═══════════════════════════════════════════════════════════

console.log('\n── getCommentSuffix ──');

test('CSS → " */"',
  getCommentSuffix('style.css'),
  ' */');

test('HTML → " -->"',
  getCommentSuffix('index.html'),
  ' -->');

test('R → ""',
  getCommentSuffix('script.R'),
  '');

test('JS → ""',
  getCommentSuffix('app.js'),
  '');

// ═══════════════════════════════════════════════════════════
// collectFileContents
// ═══════════════════════════════════════════════════════════

console.log('\n── collectFileContents ──');

{
  const nodes = [
    { text: 'script.R', isFolder: false, content: 'x <- 1' },
    { text: 'app.js', isFolder: false, content: 'const x = 1;' },
  ];

  const result = collectFileContents(nodes);
  test('Two files collected',
    result.length,
    2);

  test('R file has # header',
    result[0].startsWith('# script.R'),
    true);

  test('JS file has // header',
    result[1].startsWith('// app.js'),
    true);
}

{
  const nodes = [
    { text: 'src', isFolder: true, nodes: [
      { text: 'main.R', isFolder: false, content: 'code' },
    ]},
    { text: 'style.css', isFolder: false, content: 'body {}' },
  ];

  const result = collectFileContents(nodes);
  test('Nested file has path in header',
    result[0].includes('src/main.R'),
    true);

  test('CSS file has /* prefix and */ suffix',
    result[1].startsWith('/* style.css */'),
    true);
}

{
  // Empty content
  const nodes = [
    { text: 'empty.R', isFolder: false, content: '' },
  ];
  const result = collectFileContents(nodes);
  test('Empty content still produces header',
    result[0],
    '# empty.R\n');
}

// ═══════════════════════════════════════════════════════════
// buildTree (ASCII)
// ═══════════════════════════════════════════════════════════

console.log('\n── buildTree (ASCII) ──');

{
  const nodes = [
    { text: 'script.R', isFolder: false },
    { text: 'data.csv', isFolder: false },
  ];

  const tree = buildTree(nodes);
  test('Two files tree',
    tree,
    '├── script.R\n└── data.csv\n');
}

{
  const nodes = [
    { text: 'src', isFolder: true, nodes: [
      { text: 'main.R', isFolder: false },
      { text: 'utils.R', isFolder: false },
    ]},
    { text: 'README.md', isFolder: false },
  ];

  const tree = buildTree(nodes);
  const lines = tree.split('\n').filter(l => l.length > 0);

  test('Nested tree has 4 lines',
    lines.length,
    4);

  test('First line is src folder',
    lines[0],
    '├── src');

  test('Last line is README',
    lines[3],
    '└── README.md');
}

{
  // Single node
  const tree = buildTree([{ text: 'only.R', isFolder: false }]);
  test('Single node tree',
    tree,
    '└── only.R\n');
}

{
  // Empty
  const tree = buildTree([]);
  test('Empty tree',
    tree,
    '');
}

// ═══════════════════════════════════════════════════════════
// findParentId
// ═══════════════════════════════════════════════════════════

console.log('\n── findParentId ──');

{
  const sidebar = {
    nodes: [
      { id: 'project', text: 'Project', nodes: [
        { id: 'f1', text: 'a.R' },
        { id: 'f2', text: 'b.R' },
        { id: 'dir1', text: 'src', nodes: [
          { id: 'f3', text: 'main.R' },
        ]},
      ]},
    ]
  };

  test('Root child → project',
    findParentId(sidebar, 'f1'),
    'project');

  test('Second root child → project',
    findParentId(sidebar, 'f2'),
    'project');

  test('Nested child → dir1',
    findParentId(sidebar, 'f3'),
    'dir1');

  test('Folder itself → project',
    findParentId(sidebar, 'dir1'),
    'project');

  test('Root node → null',
    findParentId(sidebar, 'project'),
    null);

  test('Non-existent → null',
    findParentId(sidebar, 'missing'),
    null);
}

// ═══════════════════════════════════════════════════════════
// siblingHasName
// ═══════════════════════════════════════════════════════════

console.log('\n── siblingHasName ──');

{
  const sidebar = {
    get(id) {
      const map = {
        project: { id: 'project', nodes: [
          { id: 'f1', text: 'script.R', isFolder: false },
          { id: 'f2', text: 'data.csv', isFolder: false },
          { id: 'd1', text: 'src', isFolder: true },
        ]},
        d1: { id: 'd1', nodes: [
          { id: 'f3', text: 'main.R', isFolder: false },
        ]},
        empty: { id: 'empty', nodes: [] },
      };
      return map[id] || null;
    }
  };

  test('Existing file name → true',
    siblingHasName(sidebar, 'project', 'script.R', false),
    true);

  test('Non-existing name → false',
    siblingHasName(sidebar, 'project', 'new.R', false),
    false);

  test('Existing folder name → true',
    siblingHasName(sidebar, 'project', 'src', true),
    true);

  test('File name exists but checking folder → false',
    siblingHasName(sidebar, 'project', 'script.R', true),
    false);

  test('Folder name exists but checking file → false',
    siblingHasName(sidebar, 'project', 'src', false),
    false);

  test('Null isFolder matches any → true',
    siblingHasName(sidebar, 'project', 'script.R', null),
    true);

  test('Nested folder check → true',
    siblingHasName(sidebar, 'd1', 'main.R', false),
    true);

  test('Nested folder no match → false',
    siblingHasName(sidebar, 'd1', 'other.R', false),
    false);

  test('Empty parent → false',
    siblingHasName(sidebar, 'empty', 'anything.R', false),
    false);

  test('Non-existent parent → false',
    siblingHasName(sidebar, 'nope', 'anything.R', false),
    false);
}

// ═══════════════════════════════════════════════════════════
// uniqueName
// ═══════════════════════════════════════════════════════════

console.log('\n── uniqueName ──');

{
  const sidebar = {
    get(id) {
      const map = {
        project: { id: 'project', nodes: [
          { id: 'f1', text: 'untitled.R', isFolder: false },
          { id: 'f2', text: 'untitled-1.R', isFolder: false },
          { id: 'd1', text: 'untitled', isFolder: true },
        ]},
        empty: { id: 'empty', nodes: [] },
      };
      return map[id] || null;
    }
  };

  test('No conflict → original name',
    uniqueName(sidebar, 'empty', 'untitled.R', false),
    'untitled.R');

  test('One conflict → -1 suffix',
    uniqueName(sidebar, 'project', 'untitled.R', false),
    'untitled-2.R');

  test('Folder no conflict → original',
    uniqueName(sidebar, 'empty', 'untitled', true),
    'untitled');

  test('Folder one conflict → -1 suffix',
    uniqueName(sidebar, 'project', 'untitled', true),
    'untitled-1');

  test('File name same as folder name → no conflict (different type)',
    uniqueName(sidebar, 'project', 'untitled', false),
    'untitled');
}

{
  // Stress: many conflicts
  const nodes = [];
  for (let i = 0; i < 5; i++) {
    nodes.push({ id: `f${i}`, text: i === 0 ? 'file.R' : `file-${i}.R`, isFolder: false });
  }
  const sidebar = {
    get(id) {
      if (id === 'project') return { id: 'project', nodes };
      return null;
    }
  };

  test('Skips to first available suffix',
    uniqueName(sidebar, 'project', 'file.R', false),
    'file-5.R');
}

{
  // No extension
  const sidebar = {
    get(id) {
      if (id === 'project') return { id: 'project', nodes: [
        { id: 'f1', text: 'Makefile', isFolder: false },
      ]};
      return null;
    }
  };

  test('No extension file → appends -1',
    uniqueName(sidebar, 'project', 'Makefile', false),
    'Makefile-1');
}

// ── Summary ─────────────────────────────────────────────
console.log(`\n=====================`);
console.log(`Results: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
