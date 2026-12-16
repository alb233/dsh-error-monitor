/**
 * Behavior tests for the triage layer (src/triage.js + src/groups.js). These
 * are plain functions, so the cases run them directly instead of grepping the
 * bundle for source strings.
 *
 * Pinned behaviors:
 *   1. a loop that keeps changing its arguments is caught by tool + cause;
 *   2. such a group is never folded as self-heal;
 *   3. turn errors and settled subagent failures are never folded;
 *   4. resolved groups are history and neither join nor break a thrash count;
 *   5. the new-error count covers fresh occurrences of actionable entries only,
 *      including a resolved root cause that failed again.
 *   6. a source filter is applied after triage and never changes a classification.
 * Run: node tools/check-triage.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createGrouping } from '../src/groups.js';
import { LOOP_MIN_COUNT, THRASH_MIN_COUNT, thrashKeyOf, triageGroups } from '../src/triage.js';

const { groupKey, groupRecords } = createGrouping(() => null);

function record(over) {
  return Object.assign(
    { id: 'tool:' + over.seq, seq: 1, source: 'tool', at: 0, tool: 'glob', path: null, code: null, cause: 'cause.x', message: 'm' },
    over,
  );
}

/** Group once, triage those same group objects, and hand both back for assertions. */
function run(records, options = {}) {
  const groups = groupRecords(records);
  const resolved = options.resolved || new Set();
  const fresh = options.fresh || (() => 0);
  const result = triageGroups(groups, {
    keyOf: groupKey,
    isResolved: (key) => resolved.has(key),
    freshCountOf: fresh,
  });
  const entryOf = (group) => {
    const entry = result.entries.find((item) => item.group === group);
    assert.ok(entry, 'no triage entry for the group');
    return entry;
  };
  return { groups, result, entryOf };
}

test('thrash is counted by tool + cause across distinct groups, not by identical text', () => {
  const records = ['a.txt', 'b.txt', 'c.txt'].map((path, i) => record({ seq: 3 - i, path }));
  const { groups, entryOf } = run(records);
  assert.equal(groups.length, 3, 'different paths must stay separate groups');
  for (const group of groups) {
    const entry = entryOf(group);
    assert.equal(entry.thrashCount, THRASH_MIN_COUNT);
    assert.equal(entry.note, false, 'a thrashing group is pulled out of the self-heal fold');
  }
  assert.equal(thrashKeyOf({ tool: 'glob', cause: 'cause.x' }), 'glob' + String.fromCharCode(0) + 'cause.x');
  assert.equal(thrashKeyOf({ tool: '', cause: 'cause.x' }), '', 'a group without a tool never thrashes');
});

test('a different cause or a different tool does not join the thrash count', () => {
  const records = [
    record({ seq: 3, path: 'a', cause: 'cause.x' }),
    record({ seq: 2, path: 'b', cause: 'cause.x' }),
    record({ seq: 1, path: 'c', cause: 'cause.y' }),
    record({ seq: 4, path: 'd', cause: 'cause.x', tool: 'read' }),
  ];
  const { groups, entryOf } = run(records);
  const byPath = (path) => groups.find((g) => g.path === path);
  assert.equal(entryOf(byPath('a')).thrashCount, 2);
  assert.equal(entryOf(byPath('b')).thrashCount, 2);
  assert.equal(entryOf(byPath('c')).thrashCount, 1, 'another cause is another thrash key');
  assert.equal(entryOf(byPath('d')).thrashCount, 1, 'another tool is another thrash key');
  for (const group of groups) assert.equal(entryOf(group).note, true, 'below the threshold a single-step failure is still a note');
});

test('a repeated identical failure reaches the loop threshold on its own', () => {
  const records = [3, 2, 1].map((seq) => record({ seq, path: 'same.txt' }));
  const { groups, entryOf } = run(records);
  assert.equal(groups.length, 1);
  assert.equal(groups[0].count, LOOP_MIN_COUNT);
  assert.equal(entryOf(groups[0]).note, false, 'three identical failures are a loop, not self-heal');
});

test('turn errors and settled subagent failures are never folded', () => {
  const records = [
    record({ seq: 2, source: 'turn', tool: null, cause: 'cause.turn' }),
    record({ seq: 1, source: 'subagent', tool: null, cause: 'cause.sub' }),
  ];
  const { groups, result, entryOf } = run(records);
  for (const group of groups) {
    const entry = entryOf(group);
    assert.equal(entry.note, false);
    assert.equal(entry.thrashCount, 0);
  }
  assert.equal(result.thrashCounts.size, 0, 'turn/subagent failures do not take part in thrash counting');
});

test('a resolved group is history: it neither joins nor breaks a thrash count', () => {
  const records = ['a', 'b', 'c'].map((path, i) => record({ seq: 3 - i, path }));
  const resolved = new Set([groupKey(groupRecords(records)[0])]);
  const { groups, entryOf } = run(records, { resolved });
  assert.equal(entryOf(groups[0]).resolved, true);
  assert.equal(entryOf(groups[0]).note, false, 'a resolved card is not a self-heal note');
  assert.equal(entryOf(groups[0]).thrashCount, 0, 'a resolved group reports no thrash count');
  for (const group of groups.slice(1)) {
    assert.equal(entryOf(group).thrashCount, 2, 'only the two unresolved groups count');
    assert.equal(entryOf(group).note, true, 'two remaining groups are below the thrash threshold');
  }
});

test('new-error attention counts fresh occurrences of actionable entries only', () => {
  const records = [
    record({ seq: 5, path: 'single.txt' }),
    record({ seq: 4, path: 'same.txt' }),
    record({ seq: 3, path: 'same.txt' }),
    record({ seq: 2, path: 'same.txt' }),
    record({ seq: 1, source: 'turn', tool: null, cause: 'cause.turn' }),
  ];
  const fresh = (g) => (g.path === 'single.txt' ? 1 : g.path === 'same.txt' ? 3 : 1);
  const { groups, result, entryOf } = run(records, { fresh });
  const single = groups.find((g) => g.path === 'single.txt');
  const loop = groups.find((g) => g.path === 'same.txt');
  assert.equal(entryOf(single).note, true);
  assert.equal(entryOf(loop).note, false);
  // single is a self-heal note: its fresh occurrence is not attention.
  // loop (3) + turn (1) are actionable.
  assert.equal(result.attentionNew, 4);
});

test('a resolved root cause that fails again still raises the new-error count', () => {
  const records = [record({ seq: 10, path: 'a' }), record({ seq: 3, path: 'a' })];
  const resolved = new Set([groupKey(groupRecords(records)[0])]);
  const { groups, result, entryOf } = run(records, { resolved, fresh: (g) => (g.path === 'a' ? 1 : 0) });
  assert.equal(groups.length, 1, 'same root cause and path merge into one group');
  const group = groups[0];
  assert.equal(group.count, 2);
  const entry = entryOf(group);
  assert.equal(entry.resolved, true);
  assert.equal(entry.note, false);
  assert.equal(result.attentionNew, 1, 'the mark must not swallow the fresh repeat');
});

test('with no fresh occurrences nothing asks for attention', () => {
  const records = [record({ seq: 3, path: 'a' }), record({ seq: 2, source: 'turn', tool: null, cause: 'cause.turn' })];
  const { result } = run(records, { fresh: () => 0 });
  assert.equal(result.attentionNew, 0);
});

test('the same triage result is returned whatever the caller later filters', () => {
  // Filtering happens on annotated entries; the classification of each entry
  // never depends on which other entries the caller keeps.
  const records = ['a', 'b', 'c', 'd'].map((path, i) => record({ seq: 4 - i, path }));
  const { groups, result, entryOf } = run(records);
  const full = groups.map((g) => ({ note: entryOf(g).note, thrashCount: entryOf(g).thrashCount }));
  for (const sourceFilter of ['tool', 'turn', 'runtime']) {
    const visible = result.entries.filter((entry) => sourceFilter === 'all' || entry.group.source === sourceFilter);
    for (const entry of visible) {
      const index = groups.indexOf(entry.group);
      assert.deepEqual({ note: entry.note, thrashCount: entry.thrashCount }, full[index]);
    }
  }
  // A subset view built by the caller keeps the counts computed over all groups.
  const onlyA = result.entries.filter((entry) => entry.group.path === 'a');
  assert.equal(onlyA[0].thrashCount, 4, 'all four unresolved groups share the tool+cause key');
  assert.equal(onlyA[0].note, false);
});
