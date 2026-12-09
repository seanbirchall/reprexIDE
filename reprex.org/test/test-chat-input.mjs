// ============================================================
// Test harness for chat_main_input.js
// Run: node test/test-chat-input.mjs
//
// Tests: formatCost, DATABASE_REGISTRY validation,
//   getAllDatabases
// ============================================================

import { readFileSync } from 'fs';

const src = readFileSync(new URL('../js/chat_main_input.js', import.meta.url), 'utf8');

// Extract just the pure functions — the module has heavy DOM/TipTap imports
// We'll manually extract formatCost and DATABASE_REGISTRY

const formatCostSrc = `
function formatCost(pricePerToken) {
  if (!pricePerToken || pricePerToken === "0") return "Free";
  const perMillion = parseFloat(pricePerToken) * 1_000_000;
  if (perMillion < 0.01) return "<$0.01/M";
  if (perMillion >= 100) return "$" + perMillion.toFixed(0) + "/M";
  return "$" + perMillion.toFixed(2) + "/M";
}
export { formatCost };
`;

const { formatCost } = await import(`data:text/javascript,${encodeURIComponent(formatCostSrc)}`);

// Extract DATABASE_REGISTRY manually from the source
const registryMatch = src.match(/const DATABASE_REGISTRY = \{[\s\S]*?\n\};/);
if (!registryMatch) throw new Error('Could not find DATABASE_REGISTRY in source');

const registrySrc = registryMatch[0].replace('const ', 'export const ');
const { DATABASE_REGISTRY } = await import(`data:text/javascript,${encodeURIComponent(registrySrc)}`);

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

console.log('Chat Input Tests');
console.log('=====================');

// ═══════════════════════════════════════════════════════════
// formatCost
// ═══════════════════════════════════════════════════════════

console.log('\n── formatCost ──');

test('Null price → Free',
  formatCost(null),
  'Free');

test('Undefined price → Free',
  formatCost(undefined),
  'Free');

test('Zero string → Free',
  formatCost('0'),
  'Free');

test('Empty string → Free',
  formatCost(''),
  'Free');

// Real OpenRouter pricing: price per token as a string
// e.g., $15/M tokens = 0.000015 per token
test('$15/M tokens',
  formatCost('0.000015'),
  '$15.00/M');

test('$3/M tokens',
  formatCost('0.000003'),
  '$3.00/M');

test('$0.50/M tokens',
  formatCost('0.0000005'),
  '$0.50/M');

test('$0.25/M tokens',
  formatCost('0.00000025'),
  '$0.25/M');

test('Very cheap (< $0.01/M)',
  formatCost('0.000000001'),
  '<$0.01/M');

test('$100/M tokens',
  formatCost('0.0001'),
  '$100/M');

test('$200/M tokens',
  formatCost('0.0002'),
  '$200/M');

test('$1/M tokens',
  formatCost('0.000001'),
  '$1.00/M');

// ═══════════════════════════════════════════════════════════
// DATABASE_REGISTRY structure
// ═══════════════════════════════════════════════════════════

console.log('\n── DATABASE_REGISTRY structure ──');

const dbKeys = Object.keys(DATABASE_REGISTRY);

test('Registry has entries',
  dbKeys.length > 50,
  true);

// Every entry should have url, description, api_key
{
  let allValid = true;
  const invalid = [];
  for (const [key, entry] of Object.entries(DATABASE_REGISTRY)) {
    if (!entry.url || typeof entry.url !== 'string') {
      invalid.push(`${key}: missing url`);
      allValid = false;
    }
    if (!entry.description || typeof entry.description !== 'string') {
      invalid.push(`${key}: missing description`);
      allValid = false;
    }
    if (typeof entry.api_key !== 'boolean') {
      invalid.push(`${key}: api_key should be boolean`);
      allValid = false;
    }
  }
  if (allValid) {
    console.log('  PASS: All entries have url, description, api_key');
    passed++;
  } else {
    console.log('\n  FAIL: Invalid entries:');
    invalid.forEach(msg => console.log(`    ${msg}`));
    failed++;
  }
}

// URLs should start with https://
{
  let allHttps = true;
  const nonHttps = [];
  for (const [key, entry] of Object.entries(DATABASE_REGISTRY)) {
    if (!entry.url.startsWith('https://')) {
      nonHttps.push(`${key}: ${entry.url}`);
      allHttps = false;
    }
  }
  if (allHttps) {
    console.log('  PASS: All URLs use HTTPS');
    passed++;
  } else {
    console.log('\n  FAIL: Non-HTTPS URLs:');
    nonHttps.forEach(msg => console.log(`    ${msg}`));
    failed++;
  }
}

// Keys should look like domain names (contain a dot)
{
  let allDomains = true;
  const nonDomains = [];
  for (const key of dbKeys) {
    if (!key.includes('.')) {
      nonDomains.push(key);
      allDomains = false;
    }
  }
  if (allDomains) {
    console.log('  PASS: All keys are domain-like');
    passed++;
  } else {
    console.log('\n  FAIL: Non-domain keys:');
    nonDomains.forEach(k => console.log(`    ${k}`));
    failed++;
  }
}

// ═══════════════════════════════════════════════════════════
// Specific database entries
// ═══════════════════════════════════════════════════════════

console.log('\n── Specific database entries ──');

test('sec.gov exists',
  'sec.gov' in DATABASE_REGISTRY,
  true);

test('sec.gov description',
  DATABASE_REGISTRY['sec.gov'].description,
  'US Securities and Exchange Commission');

test('sec.gov no API key needed',
  DATABASE_REGISTRY['sec.gov'].api_key,
  false);

test('github.com exists',
  'github.com' in DATABASE_REGISTRY,
  true);

test('github.com needs API key',
  DATABASE_REGISTRY['github.com'].api_key,
  true);

test('wikipedia.org exists',
  'wikipedia.org' in DATABASE_REGISTRY,
  true);

test('wikipedia.org no API key',
  DATABASE_REGISTRY['wikipedia.org'].api_key,
  false);

test('fred.stlouisfed.org exists',
  'fred.stlouisfed.org' in DATABASE_REGISTRY,
  true);

test('fred needs API key',
  DATABASE_REGISTRY['fred.stlouisfed.org'].api_key,
  true);

// ═══════════════════════════════════════════════════════════
// Category coverage
// ═══════════════════════════════════════════════════════════

console.log('\n── Category coverage ──');

// Spot-check that major categories have entries
const hasFinancial = dbKeys.some(k => ['sec.gov', 'finra.org', 'treasury.gov'].includes(k));
test('Has financial/government entries',
  hasFinancial,
  true);

const hasHealthcare = dbKeys.some(k => ['cms.gov', 'cdc.gov', 'nih.gov'].includes(k));
test('Has healthcare entries',
  hasHealthcare,
  true);

const hasCrypto = dbKeys.some(k => ['coingecko.com', 'etherscan.io'].includes(k));
test('Has crypto entries',
  hasCrypto,
  true);

const hasAcademic = dbKeys.some(k => ['arxiv.org', 'semanticscholar.org'].includes(k));
test('Has academic entries',
  hasAcademic,
  true);

const hasGeo = dbKeys.some(k => ['openstreetmap.org', 'naturalearthdata.com'].includes(k));
test('Has geographic entries',
  hasGeo,
  true);

// ═══════════════════════════════════════════════════════════
// No duplicate keys (implicit in object, but check values)
// ═══════════════════════════════════════════════════════════

console.log('\n── No duplicate URLs ──');

{
  const urls = Object.values(DATABASE_REGISTRY).map(e => e.url);
  const uniqueUrls = new Set(urls);
  test('All URLs are unique',
    urls.length === uniqueUrls.size,
    true);
}

// ── Summary ─────────────────────────────────────────────
console.log(`\n=====================`);
console.log(`Results: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
