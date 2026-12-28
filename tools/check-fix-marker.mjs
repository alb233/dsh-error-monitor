/**
 * Guards the repair handshake. The scan itself is a pure module (src/markers.js),
 * imported here directly and exercised on synthetic events; the prompt templates
 * it depends on are checked against the bundle that actually ships.
 *
 * The scan is deliberately conservative: only a final answer's trailing block
 * of standalone marker lines counts. A fenced example, a quoted line, a remark
 * after the marker, or a message that still calls tools must never resolve a
 * card. Run: node tools/check-fix-marker.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { fixedSeqsIn, markerOf, sessionTagOf } from '../src/markers.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const src = fs.readFileSync(path.join(here, '..', 'client.js'), 'utf8');

const message = (seq, parts) => ({
  type: 'event',
  event: { type: 'assistant/message', seq, time: seq, data: { message: { role: 'assistant', content: parts } } },
});
const text = (body) => ({ type: 'text', text: body });
const reasoning = (body) => ({ type: 'reasoning', text: body });
const call = { type: 'tool-call', id: 'c', name: 'pwsh', arguments: '{}' };

const parents = (result) => [...result.parent].sort((a, b) => a - b);
const children = (result) =>
  Object.fromEntries([...result.children].map(([id, set]) => [id, [...set].sort((a, b) => a - b)]));

const cases = [
  ['single marker trailing the final answer', [message(9, [text('修好了。\nERROR-MONITOR-FIXED seq=123')])], [123], {}],
  ['marker inside a fenced code block is an example, not a report', [message(9, [text('```\nERROR-MONITOR-FIXED seq=44\n```')])], [], {}],
  ['marker inside an unclosed fence is ignored', [message(9, [text('```text\nERROR-MONITOR-FIXED seq=45')])], [], {}],
  ['marker in inline code is a quotation', [message(9, [text('末尾写 `ERROR-MONITOR-FIXED seq=46`')])], [], {}],
  ['marker followed by more prose is not the closing line', [message(9, [text('ERROR-MONITOR-FIXED seq=47\n希望有帮助。')])], [], {}],
  ['marker preceded by prose and a closed code block still counts', [message(9, [text('重跑通过：\n```sh\nnpm test\n```\nERROR-MONITOR-FIXED seq=6')])], [6], {}],
  ['several markers in one trailing block', [message(9, [text('ERROR-MONITOR-FIXED seq=7\nERROR-MONITOR-FIXED seq=8')])], [7, 8], {}],
  ['trailing spaces around the marker line are tolerated', [message(9, [text('  ERROR-MONITOR-FIXED seq=9  ')])], [9], {}],
  ['child marker goes into its own bucket, parent untouched', [message(9, [text('ERROR-MONITOR-FIXED seq=12 child=agent-3')])], [], { 'agent-3': [12] }],
  ['same seq for parent and child stay apart', [message(9, [text('ERROR-MONITOR-FIXED seq=12\nERROR-MONITOR-FIXED seq=12 child=ab')])], [12], { ab: [12] }],
  ['reasoning text alone must not count', [message(9, [reasoning('ERROR-MONITOR-FIXED seq=5')])], [], {}],
  ['prose without the marker', [message(9, [text('已修好，重跑成功。')])], [], {}],
  ['malformed marker (no seq)', [message(9, [text('ERROR-MONITOR-FIXED ok')])], [], {}],
  ['tool-call parts are ignored', [message(9, [call])], [], {}],
  ['a message that still calls tools is not the final answer', [message(9, [text('ERROR-MONITOR-FIXED seq=13'), call])], [], {}],
  ['an earlier report superseded by later work does not resolve anything', [message(8, [text('ERROR-MONITOR-FIXED seq=14')]), message(9, [text('继续排查别的问题')])], [], {}],
  ['only the newest assistant message is read', [message(8, [text('ERROR-MONITOR-FIXED seq=15')]), message(9, [text('好了，重跑成功。\nERROR-MONITOR-FIXED seq=16')])], [16], {}],
  ['sid fingerprint matches the session', [message(9, [text('ERROR-MONITOR-FIXED seq=21 sid=' + sessionTagOf('sess-a'))])], [21], {}],
  ['plain text on the event is read', [{ type: 'event', event: { type: 'assistant/message', seq: 9, data: { text: 'ERROR-MONITOR-FIXED seq=23' } } }], [23], {}],
  ['plain content string on the message is read', [{ type: 'event', event: { type: 'assistant/message', seq: 9, data: { message: { role: 'assistant', content: 'ERROR-MONITOR-FIXED seq=24' } } } }], [24], {}],
];

let failed = 0;
for (const [name, entries, wantParent, wantChildren] of cases) {
  const result = fixedSeqsIn(entries);
  const gotParent = parents(result);
  const gotChildren = children(result);
  const ok =
    JSON.stringify(gotParent) === JSON.stringify(wantParent) &&
    JSON.stringify(gotChildren) === JSON.stringify(Object.fromEntries(Object.entries(wantChildren).sort()));
  if (!ok) failed += 1;
  console.log(
    (ok ? 'PASS' : 'FAIL') + '  ' + name + '  -> parent [' + gotParent.join(', ') + '] children ' + JSON.stringify(gotChildren),
  );
}

// The prompt must not hard-code a bare seq: the card fills {marker} in, and that
// marker carries child=<id> for child cards. A prompt that spells the marker out
// itself would silently tick off the wrong parent card.
const checks = [
  [
    'send.fix templates use {marker}',
    (src.match(/\{marker\} \(verbatim\)/g) || []).length + (src.match(/\{marker\}（原样照抄）/g) || []).length === 2,
  ],
  ['no template hard-codes a bare seq marker', !src.includes('ERROR-MONITOR-FIXED seq={seq}')],
  ['marker is built by markerOf with sid and nonce', src.includes('markerOf(record, sessionId, sessionNonceOf(sessionId))') && markerOf({ seq: 30 }, 'sess-a', 'nonce1') === 'ERROR-MONITOR-FIXED seq=30 sid=' + sessionTagOf('sess-a') + ' nonce=nonce1'],
  ['child cards carry child=<id>', markerOf({ seq: 31, child: 'agent-3' }, 'sess-a', 'nonce1') === 'ERROR-MONITOR-FIXED seq=31 child=agent-3 sid=' + sessionTagOf('sess-a') + ' nonce=nonce1'],
  ['fixedSeqsIn checks sid and nonce in the monitor', src.includes('fixedSeqsIn(isRecord(settled.entries) ? settled.entries.entries : undefined, sessionTagOf(sessionId), sessionNonceOf(sessionId))')],
  ['verify step is per-origin', src.includes("verifyStep: childId === '' ? t('send.verifyParent') : t('send.verifyChild')")],
  ['child prompt tells the agent the session ended', src.includes('which has already ended') || src.includes('已经结束的子智能体会话')],
  ['the prompt still asks for a line of its own at the end', src.includes('end the reply with a line of its own: {marker}') || src.includes('才在回复最后单独写一行：{marker}')],
];
for (const [name, ok] of checks) {
  if (!ok) failed += 1;
  console.log((ok ? 'PASS' : 'FAIL') + '  ' + name);
}

// Sid-scoped cases are exercised with expectedSid; default calls stay backward compatible.
const sidCases = [
  ['matching sid accepted', 'sess-a', [message(9, [text('ERROR-MONITOR-FIXED seq=40 sid=' + sessionTagOf('sess-a'))])], [40]],
  ['foreign sid rejected', 'sess-a', [message(9, [text('ERROR-MONITOR-FIXED seq=41 sid=' + sessionTagOf('sess-b'))])], []],
  ['legacy marker without sid accepted', 'sess-a', [message(9, [text('ERROR-MONITOR-FIXED seq=42')])], [42]],
];
for (const [name, sid, entries, want] of sidCases) {
  const got = parents(fixedSeqsIn(entries, sessionTagOf(sid)));
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) failed += 1;
  console.log((ok ? 'PASS' : 'FAIL') + '  ' + name + '  -> parent [' + got.join(', ') + ']');
}

// Nonce-scoped mode: a prompt from another session, or a hand-forged sid,
// cannot tick off a card even if it carries the right seq.
const nonceCases = [
  ['matching sid and nonce accepted', [message(9, [text(markerOf({ seq: 50 }, 'sess-a', 'nonce1'))])], [50], {}],
  ['wrong nonce rejected', [message(9, [text('ERROR-MONITOR-FIXED seq=51 sid=' + sessionTagOf('sess-a') + ' nonce=other')])], [], {}],
  ['missing nonce rejected', [message(9, [text('ERROR-MONITOR-FIXED seq=52 sid=' + sessionTagOf('sess-a'))])], [], {}],
  ['wrong sid rejected even with nonce', [message(9, [text('ERROR-MONITOR-FIXED seq=53 sid=' + sessionTagOf('sess-b') + ' nonce=nonce1')])], [], {}],
  ['child marker carries nonce in its own bucket', [message(9, [text(markerOf({ seq: 54, child: 'agent-3' }, 'sess-a', 'nonce1'))])], [], { 'agent-3': [54] }],
];
for (const [name, entries, wantParent, wantChildren] of nonceCases) {
  const result = fixedSeqsIn(entries, sessionTagOf('sess-a'), 'nonce1');
  const gotParent = parents(result);
  const gotChildren = children(result);
  const ok =
    JSON.stringify(gotParent) === JSON.stringify(wantParent) &&
    JSON.stringify(gotChildren) === JSON.stringify(Object.fromEntries(Object.entries(wantChildren).sort()));
  if (!ok) failed += 1;
  console.log((ok ? 'PASS' : 'FAIL') + '  ' + name + '  -> parent [' + gotParent.join(', ') + '] children ' + JSON.stringify(gotChildren));
}
console.log(failed === 0 ? '\nall ' + (cases.length + checks.length + sidCases.length + nonceCases.length) + ' cases pass' : '\n' + failed + ' failing');
process.exit(failed === 0 ? 0 : 1);
