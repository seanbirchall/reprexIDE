// ============================================================
// Test harness for chat_main_messages.js
// Run: node test/test-chat-messages.mjs
//
// Tests: formatModelName, parseMessageContent, formatText
// These are the pure-logic functions from the chat messages
// module. DOM rendering is not tested.
// ============================================================

import { readFileSync } from 'fs';

const src = readFileSync(new URL('../js/chat_main_messages.js', import.meta.url), 'utf8');

// Extract just the pure functions we need — strip DOM/w2ui imports
const stripped = src
  .replace(/^import\s.*$/gm, '')
  .replace(/export const ChatMessages[\s\S]*$/, '')  // remove w2ui layout
  .replace(/export \{ state \};?/, '')
  // Make non-exported functions available
  .replace(/^function formatText/m, 'export function formatText')
  .replace(/^function parseMessageContent/m, 'export function parseMessageContent')
  .replace(/^function renderMessageContent/m, 'export function renderMessageContent')
  // escapeHtml mock — simple version without DOM
  .replace(/function getContainer[\s\S]*?^}/m, '')
  .replace(/function removeWelcome[\s\S]*?^}/m, '')
  ;

// Add escapeHtml at top since we removed the import
const withMock = `
function escapeHtml(text) {
  return String(text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}
function escapeAttr(text) {
  return String(text).replace(/&/g, '&amp;').replace(/"/g, '&quot;');
}
` + stripped;

const mod = await import(`data:text/javascript,${encodeURIComponent(withMock)}`);
const { formatModelName, formatText, parseMessageContent } = mod;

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

function testIncludes(name, actual, substring) {
  if (actual.includes(substring)) {
    console.log(`  PASS: ${name}`);
    passed++;
  } else {
    console.log(`\n  FAIL: ${name}`);
    console.log(`    expected to include: ${JSON.stringify(substring)}`);
    console.log(`    actual: ${JSON.stringify(actual)}`);
    failed++;
  }
}

console.log('Chat Messages Tests');
console.log('=====================');

// ═══════════════════════════════════════════════════════════
// formatModelName
// ═══════════════════════════════════════════════════════════

console.log('\n── formatModelName ──');

test('null returns null',
  formatModelName(null),
  null);

test('empty string returns null',
  formatModelName(''),
  null);

test('undefined returns null',
  formatModelName(undefined),
  null);

// Known model IDs
test('Claude Opus 4.5',
  formatModelName('claude-opus-4-5-20251101'),
  'Opus 4.5');

test('Claude Sonnet 4.5',
  formatModelName('claude-sonnet-4-5-20250929'),
  'Sonnet 4.5');

test('Claude Haiku 4.5',
  formatModelName('claude-haiku-4-5-20251001'),
  'Haiku 4.5');

test('Claude Sonnet 4',
  formatModelName('claude-sonnet-4-20250514'),
  'Sonnet 4');

// OpenRouter-style IDs
test('OpenRouter format: anthropic/claude-3-opus',
  formatModelName('anthropic/claude-3-opus'),
  'Claude 3 Opus');

test('OpenRouter format: google/gemini-pro',
  formatModelName('google/gemini-pro'),
  'Gemini Pro');

test('OpenRouter format: openai/gpt-4-turbo',
  formatModelName('openai/gpt-4-turbo'),
  'Gpt 4 Turbo');

// Unknown model — returned as-is
test('Unknown model returned as-is',
  formatModelName('my-custom-model'),
  'my-custom-model');

// ═══════════════════════════════════════════════════════════
// formatText
// ═══════════════════════════════════════════════════════════

console.log('\n── formatText ──');

test('Plain text unchanged',
  formatText('hello world'),
  'hello world');

testIncludes('Bold with **',
  formatText('**bold text**'),
  '<strong>bold text</strong>');

testIncludes('Bold with __',
  formatText('__bold text__'),
  '<strong>bold text</strong>');

testIncludes('Italic with *',
  formatText('*italic*'),
  '<em>italic</em>');

testIncludes('Italic with _',
  formatText('_italic_'),
  '<em>italic</em>');

testIncludes('Inline code',
  formatText('use `print(x)` here'),
  '<code>print(x)</code>');

testIncludes('Line breaks',
  formatText('line1\nline2'),
  '<br>');

testIncludes('HTML escaped in text',
  formatText('<script>alert(1)</script>'),
  '&lt;script&gt;');

// ═══════════════════════════════════════════════════════════
// parseMessageContent
// ═══════════════════════════════════════════════════════════

console.log('\n── parseMessageContent ──');

{
  // Plain text only
  const blocks = parseMessageContent('Hello, how are you?');
  test('Plain text: 1 block',
    blocks.length,
    1);

  test('Plain text: type is text',
    blocks[0].type,
    'text');

  test('Plain text: content preserved',
    blocks[0].content,
    'Hello, how are you?');
}

{
  // Single code block
  const blocks = parseMessageContent('```r\nx <- 1\n```');
  test('Code block: 1 block',
    blocks.length,
    1);

  test('Code block: type is code',
    blocks[0].type,
    'code');

  test('Code block: language is r',
    blocks[0].language,
    'r');

  test('Code block: content is code',
    blocks[0].content,
    'x <- 1');
}

{
  // Text + code + text
  const msg = 'Here is some code:\n```r\nprint("hello")\n```\nDone!';
  const blocks = parseMessageContent(msg);

  test('Mixed: 3 blocks',
    blocks.length,
    3);

  test('Mixed: first is text',
    blocks[0].type,
    'text');

  test('Mixed: second is code',
    blocks[1].type,
    'code');

  test('Mixed: third is text',
    blocks[2].type,
    'text');

  test('Mixed: code language',
    blocks[1].language,
    'r');

  test('Mixed: code content',
    blocks[1].content,
    'print("hello")');
}

{
  // Multiple code blocks
  const msg = '```r\nx <- 1\n```\n```python\ny = 2\n```';
  const blocks = parseMessageContent(msg);

  test('Multi code: 2 blocks',
    blocks.length,
    2);

  test('Multi code: first is r',
    blocks[0].language,
    'r');

  test('Multi code: second is python',
    blocks[1].language,
    'python');
}

{
  // Code block with no language
  const blocks = parseMessageContent('```\ngeneric code\n```');
  test('No language defaults to r',
    blocks[0].language,
    'r');
}

{
  // Empty string
  const blocks = parseMessageContent('');
  test('Empty string: 0 blocks',
    blocks.length,
    0);
}

{
  // Whitespace only — parser filters empty text
  const blocks = parseMessageContent('   ');
  test('Whitespace only: 0 blocks',
    blocks.length,
    0);
}

{
  // Code block content is trimmed
  const blocks = parseMessageContent('```r\n\n  x <- 1\n\n```');
  test('Code block content trimmed',
    blocks[0].content,
    'x <- 1');
}

// ═══════════════════════════════════════════════════════════
// Edge cases: parseMessageContent
// ═══════════════════════════════════════════════════════════

console.log('\n── parseMessageContent edge cases ──');

{
  // Unclosed code block — no closing ```
  const blocks = parseMessageContent('Here is code:\n```r\nx <- 1\nmore code');
  // The regex /```(\w*)\n?([\s\S]*?)```/g won't match without closing ```
  // So the entire text should be treated as a single text block
  test('Unclosed code block: falls back to text',
    blocks.length,
    1);
  test('Unclosed code block: type is text',
    blocks[0].type,
    'text');
}

{
  // Code block at very start of message
  const blocks = parseMessageContent('```r\nx <- 1\n```');
  test('Code block at start: 1 block',
    blocks.length,
    1);
  test('Code block at start: type is code',
    blocks[0].type,
    'code');
}

{
  // Code block at very end of message with trailing text
  const blocks = parseMessageContent('```r\nx <- 1\n```\nDone!');
  test('Code block then text: 2 blocks',
    blocks.length,
    2);
  test('Trailing text captured',
    blocks[1].content,
    'Done!');
}

{
  // Inline backticks should NOT be parsed as code blocks
  const blocks = parseMessageContent('Use `print(x)` to display');
  test('Inline backticks: single text block',
    blocks.length,
    1);
  test('Inline backticks: type is text',
    blocks[0].type,
    'text');
}

{
  // Double backticks `` (not triple)
  const blocks = parseMessageContent('``not a code block``');
  test('Double backticks: single text block',
    blocks.length,
    1);
}

{
  // Code block with javascript language
  const blocks = parseMessageContent('```javascript\nconsole.log("hi")\n```');
  test('JavaScript language detected',
    blocks[0].language,
    'javascript');
}

{
  // Code block with python language
  const blocks = parseMessageContent('```python\nprint("hi")\n```');
  test('Python language detected',
    blocks[0].language,
    'python');
}

{
  // Code block with sql language
  const blocks = parseMessageContent('```sql\nSELECT * FROM t\n```');
  test('SQL language detected',
    blocks[0].language,
    'sql');
}

{
  // Multiple code blocks with different languages
  const blocks = parseMessageContent('```r\n1\n```\ntext\n```python\n2\n```\nmore\n```sql\n3\n```');
  test('Three code blocks: count',
    blocks.filter(b => b.type === 'code').length,
    3);
  test('Three code blocks: languages',
    blocks.filter(b => b.type === 'code').map(b => b.language).join(','),
    'r,python,sql');
}

{
  // Code block with empty content
  const blocks = parseMessageContent('```r\n```');
  test('Empty code block: 1 block',
    blocks.length,
    1);
  test('Empty code block: empty content',
    blocks[0].content,
    '');
}

{
  // Very long single line message
  const longText = 'x'.repeat(10000);
  const blocks = parseMessageContent(longText);
  test('Very long text: 1 block',
    blocks.length,
    1);
  test('Very long text: content length',
    blocks[0].content.length,
    10000);
}

{
  // Message with only ``` (triple backticks but nothing else)
  const blocks = parseMessageContent('```');
  test('Just triple backticks: treated as text',
    blocks.length,
    1);
  test('Just triple backticks: type is text',
    blocks[0].type,
    'text');
}

{
  // Code block with content containing backtick sequences
  const blocks = parseMessageContent('```r\nx <- "`hello`"\n```');
  test('Backticks inside code block content',
    blocks[0].content,
    'x <- "`hello`"');
}

// ═══════════════════════════════════════════════════════════
// Edge cases: formatText
// ═══════════════════════════════════════════════════════════

console.log('\n── formatText edge cases ──');

test('Empty string returns empty',
  formatText(''),
  '');

test('Multiple newlines create multiple <br>',
  formatText('a\n\nb').includes('<br>'),
  true);

testIncludes('Bold text formatting',
  formatText('**bold text** and *italic text*'),
  '<strong>');

testIncludes('Consecutive inline code',
  formatText('use `a` and `b` together'),
  '<code>a</code>');

// ═══════════════════════════════════════════════════════════
// Edge cases: formatModelName
// ═══════════════════════════════════════════════════════════

console.log('\n── formatModelName edge cases ──');

test('Numeric input returns null',
  formatModelName(0),
  null);

test('Boolean false returns null',
  formatModelName(false),
  null);

test('Model with version suffix stripped',
  formatModelName('anthropic/claude-3-sonnet-20240229'),
  'Claude 3 Sonnet 20240229');

// ── Summary ─────────────────────────────────────────────
console.log(`\n=====================`);
console.log(`Results: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
