/**
 * Checks for user-defined cause overrides (src/custom-causes.js):
 * JSON validation, built-in override, command/advice injection and clean reset.
 *
 *   node tools/check-custom-causes.mjs
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CAUSES, NEXT_ACTIONS, FIX_COMMANDS, FIX_COMMANDS_POSIX, causeKeyOf } from '../src/causes.js';
import {
  CUSTOM_CAUSES_KEY,
  CUSTOM_CAUSES_CAP,
  CUSTOM_CAUSES_EXAMPLE,
  normalizeCustomCauses,
  applyCustomCauses,
} from '../src/custom-causes.js';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const client = fs.readFileSync(path.join(root, 'client.js'), 'utf8');
assert.ok(client.includes(CUSTOM_CAUSES_KEY), 'client.js must use the custom-causes storage key');
assert.ok(client.includes('inlined from src/custom-causes.js'), 'client.js must inline src/custom-causes.js');
assert.ok(client.includes('CUSTOM_CAUSES_EXAMPLE'), 'client.js must offer an editable example');

const BASE_CAUSE_COUNT = CAUSES.length;
const BASE_NEXT = Object.assign({}, NEXT_ACTIONS);

assert.deepEqual(normalizeCustomCauses(''), { rules: [], error: null });
assert.equal(normalizeCustomCauses('{').error, 'invalid_json');
assert.equal(normalizeCustomCauses('{}').error, 'invalid_shape');
assert.equal(normalizeCustomCauses('[{}]').error, 'invalid_match');
assert.equal(normalizeCustomCauses('[{"match":"a"},{"match":"A"}]').error, 'duplicate_match');
assert.equal(normalizeCustomCauses('[{"match":"a","cause":"bad"}]').error, 'invalid_cause');
assert.equal(normalizeCustomCauses('[{"match":"a","next":"' + 'x'.repeat(401) + '"}]').error, 'invalid_next');
assert.equal(normalizeCustomCauses('[{"match":"a","commands":{"win32":["x","y","z","w"]}}]').error, 'invalid_commands');
for (const badCmd of ['echo hi;calc', 'echo hi && calc', 'echo hi || calc', 'echo $(calc)', 'echo `calc`', 'echo hi > a.txt']) {
  assert.equal(
    normalizeCustomCauses(JSON.stringify([{ match: 'a', commands: { win32: [badCmd] } }])).error,
    'invalid_commands',
    'custom command must reject shell chaining: ' + badCmd,
  );
}
assert.equal(normalizeCustomCauses(JSON.stringify([{ match: 'a', commands: { win32: ['netstat -ano | findstr 3000'] } }])).error, null);
assert.equal(
  normalizeCustomCauses(JSON.stringify(Array.from({ length: CUSTOM_CAUSES_CAP + 1 }, (_, i) => ({ match: 'm' + i })))).error,
  'too_many',
);

const rules = JSON.stringify([
  {
    match: 'Err_My_Custom 123',
    cause: 'cause.custom.my_case',
    next: 'Restart the local service.',
    commands: { win32: ['echo win'], posix: ['echo posix'] },
  },
]);
const applied = applyCustomCauses(rules);
assert.equal(applied.error, null);
assert.equal(applied.count, 1);
assert.equal(CAUSES.length, BASE_CAUSE_COUNT + 1);
assert.equal(NEXT_ACTIONS['cause.custom.my_case'], 'Restart the local service.');
assert.deepEqual(FIX_COMMANDS['cause.custom.my_case'], ['echo win']);
assert.deepEqual(FIX_COMMANDS_POSIX['cause.custom.my_case'], ['echo posix']);
assert.equal(causeKeyOf({ message: 'ERR_MY_CUSTOM 123 failed', raw: '' }), 'cause.custom.my_case');

// Invalid input leaves the previously applied rules intact (no wipe on a bad edit).
const bad = applyCustomCauses('not json');
assert.equal(bad.error, 'invalid_json');
assert.equal(CAUSES.length, BASE_CAUSE_COUNT + 1);
assert.equal(causeKeyOf({ message: 'ERR_MY_CUSTOM 123 failed', raw: '' }), 'cause.custom.my_case');

// The shipped example parses and applies cleanly.
assert.equal(applyCustomCauses(CUSTOM_CAUSES_EXAMPLE).error, null);
// Empty input restores every built-in table.
assert.equal(applyCustomCauses('').count, 0);
assert.equal(CAUSES.length, BASE_CAUSE_COUNT);
assert.equal(causeKeyOf({ message: 'ERR_MY_CUSTOM 123 failed', raw: '' }), null);
assert.deepEqual(NEXT_ACTIONS, BASE_NEXT);

console.log('custom causes: validation, override, rollback and reset OK');
