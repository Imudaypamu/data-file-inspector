'use strict';
/* Tiny zero-dependency test harness. Run: node test/run.js */
const tests = [];
let current = '';
function describe(name, fn) { const prev = current; current = current ? current + ' › ' + name : name; fn(); current = prev; }
function test(name, fn) { tests.push({ name: current ? current + ' › ' + name : name, fn }); }
async function run() {
  let pass = 0; let fail = 0; const started = Date.now();
  for (const t of tests) {
    try { await t.fn(); pass++; console.log('  ✓ ' + t.name); }
    catch (e) { fail++; console.log('  ✗ ' + t.name + '\n      ' + (e && e.stack ? e.stack.split('\n').slice(0, 3).join('\n      ') : e)); }
  }
  console.log(`\n${pass} passed, ${fail} failed (${Date.now() - started} ms)`);
  if (fail) process.exitCode = 1;
  return { pass, fail };
}
module.exports = { describe, test, run, assert: require('assert') };
