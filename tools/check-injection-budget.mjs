/**
 * Tests the pure rate-limit / backoff arithmetic for automatic rule injections.
 * Run: node tools/check-injection-budget.mjs
 */
import assert from 'node:assert/strict';
import {
  INJECTION_MAX_PER_SESSION,
  INJECTION_WINDOW_MS,
  INJECTION_COOLDOWN_MS,
  INJECTION_MAX_BACKOFF_MS,
  INJECTION_MAX_FAILURES,
  injectionBudgetOf,
  injectionDelayMs,
  injectionBackoffMs,
  recordInjectionFailure,
  recordInjectionSuccess,
} from '../src/injection.js';

const store = new Map();
const t0 = 1_700_000_000_000;
const a = injectionBudgetOf(store, 'sess-a');
assert.equal(injectionBudgetOf(store, 'sess-a'), a, 'budget is stable per session');
assert.notEqual(injectionBudgetOf(store, 'sess-b'), a, 'sessions are isolated');
assert.equal(injectionDelayMs(a, t0), 0, 'fresh session injects immediately');

for (let i = 0; i < INJECTION_MAX_PER_SESSION; i++) recordInjectionSuccess(a, t0 + i * 100);
const delay = injectionDelayMs(a, t0 + 10000);
assert.ok(delay > 0 && delay <= INJECTION_WINDOW_MS, 'window cap defers further injections');
assert.ok(injectionDelayMs(injectionBudgetOf(store, 'sess-b'), t0 + 10000) === 0, 'other session unaffected');
assert.equal(injectionDelayMs(a, t0 + INJECTION_WINDOW_MS + 200), 0, 'window expiry clears the cap');

for (let n = 1; n <= INJECTION_MAX_FAILURES; n++) {
  assert.equal(injectionBackoffMs(n), Math.min(INJECTION_COOLDOWN_MS * 2 ** (n - 1), INJECTION_MAX_BACKOFF_MS));
}
const b = injectionBudgetOf(store, 'sess-c');
const backoff1 = recordInjectionFailure(b, t0);
assert.equal(backoff1, INJECTION_COOLDOWN_MS);
assert.equal(injectionDelayMs(b, t0 + 1000), backoff1 - 1000, 'cooldown blocks retries');
const backoff2 = recordInjectionFailure(b, t0 + backoff1);
assert.equal(backoff2, INJECTION_COOLDOWN_MS * 2);
assert.equal(recordInjectionFailure(injectionBudgetOf(store, 'sess-d'), t0) > 0, true, 'failure backs off independently');
recordInjectionSuccess(b, t0 + backoff1 + backoff2);
assert.equal(b.failures, 0, 'success clears the failure streak');
assert.equal(b.cooldownUntil, 0, 'success clears the cooldown');
assert.equal(injectionDelayMs(b, t0 + backoff1 + backoff2 + 1), 0, 'next injection is immediate after success');

console.log('PASS injection budget: window cap, per-session isolation, exponential backoff, success reset');
