#!/usr/bin/env node
// ============================================================
// Run all test files in the test/ directory
// Usage: node test/run-all.mjs
// ============================================================

import { readdirSync } from 'fs';
import { execSync } from 'child_process';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';

const __dirname = dirname(fileURLToPath(import.meta.url));

const testFiles = readdirSync(__dirname)
  .filter(f => f.startsWith('test-') && f.endsWith('.mjs'))
  .sort();

console.log(`\nRunning ${testFiles.length} test files...\n`);
console.log('='.repeat(60));

let totalPassed = 0;
let totalFailed = 0;
const results = [];

for (const file of testFiles) {
  const filePath = join(__dirname, file);
  try {
    const output = execSync(`node "${filePath}"`, {
      encoding: 'utf8',
      timeout: 30000,
      cwd: dirname(__dirname),
    });

    // Parse pass/fail from output
    const match = output.match(/Results:\s*(\d+)\s*passed,\s*(\d+)\s*failed/);
    const passed = match ? parseInt(match[1]) : 0;
    const failed = match ? parseInt(match[2]) : 0;
    totalPassed += passed;
    totalFailed += failed;

    if (failed > 0) {
      console.log(`\n  FAIL  ${file} (${passed} passed, ${failed} failed)`);
      // Show failing lines
      output.split('\n')
        .filter(l => l.includes('FAIL') || l.includes('expected:') || l.includes('actual:'))
        .forEach(l => console.log(`    ${l.trim()}`));
      results.push({ file, status: 'FAIL', passed, failed });
    } else {
      console.log(`  PASS  ${file} (${passed} passed)`);
      results.push({ file, status: 'PASS', passed, failed: 0 });
    }
  } catch (err) {
    console.log(`\n  ERROR ${file}`);
    const output = (err.stdout || '') + (err.stderr || '');
    // Show last 15 lines of output for debugging
    const lines = output.split('\n').filter(l => l.trim());
    lines.slice(-15).forEach(l => console.log(`    ${l}`));
    totalFailed++;
    results.push({ file, status: 'ERROR', passed: 0, failed: 1, error: true });
  }
}

console.log('\n' + '='.repeat(60));
console.log(`\nTotal: ${totalPassed} passed, ${totalFailed} failed across ${testFiles.length} files\n`);

const failedFiles = results.filter(r => r.status !== 'PASS');
if (failedFiles.length > 0) {
  console.log('Failed files:');
  failedFiles.forEach(r => console.log(`  - ${r.file} (${r.status})`));
  console.log('');
  process.exit(1);
} else {
  console.log('All tests passed!\n');
}
