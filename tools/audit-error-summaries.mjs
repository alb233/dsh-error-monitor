/**
 * Offline audit of how the 会话报错 plugin renders each failure it recorded.
 *
 * Why this exists: a summary can only be judged by looking at it, and asking the
 * user to press 发回对话 for every new kind of failure is unacceptable. This script
 * replays a session log through the same folding rules the plugin uses and prints
 * exactly what the card and the outgoing prompt would say — no tokens, no clicks.
 *
 * It mirrors `describeError` / `foldErrors` / `groupRecords` in `client.js` in this
 * repository, and lifts the cause table and its wording straight out of the bundle
 * so every record is also printed with the cause and the next step the card gives.
 * When that plugin's extraction changes, change this file in the same commit.
 *
 * Usage:
 *   node tools/audit-error-summaries.mjs            # newest session of this workspace
 *   node tools/audit-error-summaries.mjs --all      # every session found
 *   node tools/audit-error-summaries.mjs --file <session.v4.jsonl.zstd>
 *   node tools/audit-error-summaries.mjs --children # subagent sessions of that session
 *   node tools/audit-error-summaries.mjs --children --file <parent session.v4.jsonl.zstd>
 *   node tools/audit-error-summaries.mjs --self-test  # replay the fixtures, no log needed
 *   node tools/audit-error-summaries.mjs --locale en  # cause/next wording in English (default zh)
 *
 * `--children` takes the newest session as the parent unless `--file` names one;
 * `--all` is ignored in that mode. A parent that never delegated prints
 * `(no subagent session recorded for this session)`.
 */

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { CASES } from './audit-error-summaries.fixtures.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const SESSIONS_ROOT = path.join(os.homedir(), '.dsh', 'sessions');

/* ---------------------------------------------------- cause attribution */

/**
 * The cause table, the next-step table and both dictionaries live inside the
 * plugin bundle. Lift them out of `../client.js` instead of copying them here:
 * the audit then tests the exact signatures the panel ships with, and a rule
 * added to the plugin shows up in the next audit run without a second edit.
 */
function loadAttribution() {
  const file = path.join(here, '..', 'client.js');
  if (!fs.existsSync(file)) return null;
  const src = fs.readFileSync(file, 'utf8');
  const OPEN = '/* --- error causes (start) --- */';
  const CLOSE = '/* --- error causes (end) --- */';
  const start = src.indexOf(OPEN);
  const end = src.indexOf(CLOSE);
  if (start === -1 || end === -1 || end < start) return null;
  const body = src.slice(start + OPEN.length, end);
  const { explainFailure, NEXT_ACTIONS } = new Function(body + '\nreturn { explainFailure, NEXT_ACTIONS };')();
  const marker = 'const MESSAGES = ';
  const from = src.indexOf(marker);
  const anchor = src.indexOf('const PLACEHOLDER', from);
  const to = src.lastIndexOf('};', anchor);
  const MESSAGES =
    from === -1 || anchor === -1 || to < from
      ? null
      : new Function('return ' + src.slice(from + marker.length, to + 1))();
  const loop = /const LOOP_MIN_COUNT = (\d+)/.exec(src);
  return { explainFailure, NEXT_ACTIONS, MESSAGES, LOOP_MIN_COUNT: loop === null ? 3 : Number(loop[1]) };
}

const ATTRIBUTION = loadAttribution();

/** The fold's `causeKeyOf(record)`: same four fields, same order, same signature table. */
function causeKeyOf(record) {
  if (ATTRIBUTION === null) return null;
  const parts = [record.detail, record.message, record.code === null || record.code === undefined ? '' : String(record.code), record.raw];
  const text = parts.filter((part) => typeof part === 'string' && part !== '').join('\n');
  return ATTRIBUTION.explainFailure(text);
}

/** Same lookup and placeholder rules as translator() in the bundle. */
function translate(locale, key, params) {
  const tables = ATTRIBUTION === null ? null : ATTRIBUTION.MESSAGES;
  if (tables === null) return '';
  let text = (tables[locale] || tables.en || {})[key];
  if (text === undefined) text = (tables.en || {})[key];
  if (text === undefined) return '';
  if (params === undefined) return text;
  return text.replace(/\{(\w+)\}/g, (whole, name) =>
    Object.prototype.hasOwnProperty.call(params, name) ? String(params[name]) : whole,
  );
}

/**
 * A card's cause line and its next step: the attributed key, the cause sentence
 * the reader sees, and the advice under it (including the loop wording once a
 * failure has repeated to the plugin's threshold).
 */
function explainRecord(record, locale) {
  const cause = typeof record.cause === 'string' ? record.cause : null;
  const causeText = cause === null ? '' : translate(locale, cause);
  const nextKey = (cause !== null && ATTRIBUTION.NEXT_ACTIONS[cause]) || 'next.default';
  const plain = translate(locale, nextKey);
  const loop = typeof record.count === 'number' && record.count >= ATTRIBUTION.LOOP_MIN_COUNT;
  const nextText = loop ? translate(locale, 'next.loop', { next: plain }) : plain;
  return { cause, causeText, nextText };
}

/* ---------------------------------------------------------- plugin mirror */

const isRecord = (value) => typeof value === 'object' && value !== null;

function codeOf(raw) {
  if (!isRecord(raw)) return null;
  for (const candidate of [raw.code, raw.status, raw.type]) {
    if (typeof candidate === 'string' && candidate !== '') return candidate;
    if (typeof candidate === 'number') return String(candidate);
  }
  return null;
}

function messageOf(raw) {
  if (typeof raw === 'string') return raw;
  if (!isRecord(raw)) return raw === undefined || raw === null ? '' : String(raw);
  const parts = [];
  if (typeof raw.message === 'string' && raw.message !== '') parts.push(raw.message);
  else if (typeof raw.detail === 'string' && raw.detail !== '') parts.push(raw.detail);
  else if (typeof raw.reason === 'string' && raw.reason !== '') parts.push(raw.reason);
  if (typeof raw.reason === 'string' && raw.reason !== '' && parts[0] !== raw.reason) parts.push(raw.reason);
  if (typeof raw.code === 'string' && raw.code !== '') parts.push('[' + raw.code + ']');
  return parts.length === 0 ? JSON.stringify(raw) : parts.join(' ');
}

/**
 * A turn error often arrives as `400: {"message":"…","param":"","code":null}`:
 * a gateway envelope wrapped in a string. Parse it so the card reads like a
 * sentence; the untouched envelope stays in the raw detail.
 */
function turnDetail(raw) {
  const fallback = messageOf(raw);
  if (!isRecord(raw) || typeof raw.message !== 'string') return fallback;
  const match = /^(\d{3}):\s*(\{[\s\S]*\})$/.exec(raw.message.trim());
  if (match === null) return fallback;
  let inner;
  try {
    inner = JSON.parse(match[2]);
  } catch {
    return fallback;
  }
  if (!isRecord(inner) || typeof inner.message !== 'string' || inner.message === '') return fallback;
  const status = match[1];
  const param = typeof inner.param === 'string' && inner.param !== '' ? ' param: ' + inner.param : '';
  return inner.message + ' (' + status + ')' + param;
}

function stripMarkup(text) {
  if (typeof text !== 'string' || text === '') return '';
  let out = text;
  if (/<[a-z!/][^>]*>/i.test(out)) {
    out = out.replace(/<script[\s\S]*?<\/script>/gi, ' ');
    out = out.replace(/<style[\s\S]*?<\/style>/gi, ' ');
    out = out.replace(/<!--[\s\S]*?-->/g, ' ');
    out = out.replace(/<[^>]+>/g, ' ');
  }
  return out
    .replace(/&nbsp;/gi, ' ')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&amp;/gi, '&')
    .replace(/\s+/g, ' ')
    .trim();
}

function resultText(data) {
  const message = isRecord(data) ? data.message : undefined;
  const content = isRecord(message) ? message.content : undefined;
  if (!Array.isArray(content)) return '';
  for (const block of content) {
    if (isRecord(block) && block.type === 'text' && typeof block.text === 'string' && block.text.trim() !== '') {
      return block.text.trim().replace(/^Error:\s*/i, '');
    }
  }
  return '';
}

const TOOL_HINTS = ['[sandbox: escalation available', 'retry this exact operation once', 'sandbox_permissions'];

function stripToolHints(text) {
  if (typeof text !== 'string' || text === '') return '';
  let out = text;
  for (const marker of TOOL_HINTS) {
    const at = out.indexOf(marker);
    if (at !== -1) out = out.slice(0, at);
  }
  return out.trim().replace(/[\s\-–—(]+$/, '').trim();
}

function contentText(content) {
  if (!Array.isArray(content)) return '';
  for (const block of content) {
    if (isRecord(block) && block.type === 'text' && typeof block.text === 'string' && block.text.trim() !== '') {
      return block.text.trim();
    }
  }
  return '';
}

/**
 * A subagent settles into the parent as a `user/message` notice, not an error
 * event. Its only status is the wording: a clean finish says the child
 * "finished and will do no further work", anything else ended abnormally.
 */
function subagentNotice(data) {
  if (!isRecord(data)) return null;
  const source = isRecord(data.source) ? data.source : null;
  if (source === null || source.kind !== 'subagent-settled') return null;
  const text = contentText(data.content);
  if (text === '') return null;
  // The child's own closing words follow this marker; they stay in the raw
  // record, never on the card.
  const head = text.split('Its closing message:')[0].trim();
  if (head === '' || /finished and will do no further work/i.test(head)) return null;
  return {
    child: typeof source.senderSessionId === 'string' ? source.senderSessionId : null,
    text: head,
  };
}

function argumentPath(argumentsText) {
  if (typeof argumentsText !== 'string' || argumentsText === '') return null;
  let parsed;
  try {
    parsed = JSON.parse(argumentsText);
  } catch {
    return null;
  }
  if (!isRecord(parsed)) return null;
  for (const key of ['path', 'file_path', 'filePath', 'notebook_path', 'target_file', 'file']) {
    const value = parsed[key];
    if (typeof value === 'string' && value !== '') return value;
  }
  return null;
}

function formatTokens(value) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return '';
  if (value < 1000) return String(value);
  const thousands = value / 1000;
  const shown = thousands >= 100 ? Math.round(thousands) : Math.round(thousands * 10) / 10;
  return String(shown) + 'K';
}

function formatCount(value) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '0';
  return String(Math.round(value)).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

function describeError(record) {
  const bits = [];
  if (typeof record.tool === 'string' && record.tool !== '') bits.push(record.tool);
  if (typeof record.path === 'string' && record.path !== '') bits.push(record.path);
  if (typeof record.child === 'string' && record.child !== '') bits.push('subagent ' + record.child.slice(0, 8));
  const head = bits.join(' · ');
  const code = typeof record.code === 'string' && record.code !== '' ? record.code : null;
  const detail = stripMarkup(typeof record.detail === 'string' ? record.detail : '');
  const tail = detail !== '' ? detail : code === null ? 'error' : '[' + code + ']';
  const shown = head === '' ? tail : head + ' — ' + tail;
  return shown.length <= 300 ? shown : shown.slice(0, 300) + '…';
}

function foldErrors(events) {
  const records = [];
  const calls = new Map();
  for (const event of events) {
    if (event.type !== 'tool/call') continue;
    const data = isRecord(event.data) ? event.data : {};
    if (typeof data.callId !== 'string') continue;
    calls.set(data.callId, { name: typeof data.name === 'string' ? data.name : null, path: argumentPath(data.arguments) });
  }

  // A turn error is often a provider rejecting the request before it emits
  // anything; the last completed request's usage is the closest size clue the
  // window holds, so it rides along on that card.
  let lastUsage = null;

  for (const event of events) {
    const data = isRecord(event.data) ? event.data : {};
    const seq = Number(event.seq);
    const turn = typeof data.turn === 'number' ? data.turn : null;

    if (event.type === 'assistant/message') {
      const usage = isRecord(data.usage) ? data.usage : null;
      if (usage !== null && typeof usage.inputTokens === 'number') {
        lastUsage = {
          input: usage.inputTokens,
          cache: typeof usage.cacheReadTokens === 'number' ? usage.cacheReadTokens : 0,
          output: typeof usage.outputTokens === 'number' ? usage.outputTokens : 0,
          seq,
        };
      }
      continue;
    }

    if (event.type === 'turn/end') {
      const reason = data.reason;
      if (!isRecord(reason) || reason.kind !== 'error') continue;
      const raw = reason.error;
      const record = {
        source: 'turn',
        seq,
        turn,
        tool: null,
        path: null,
        step: typeof data.step === 'number' ? data.step : null,
        code: codeOf(raw),
        usage: lastUsage,
        detail: turnDetail(raw),
      };
      record.message = describeError(record);
      records.push(record);
      continue;
    }

    if (event.type === 'tool/result') {
      const error = data.error;
      const resultMessage = isRecord(data.message) ? data.message : undefined;
      const body = resultText(data);
      if (!isRecord(error) && !(resultMessage && resultMessage.isError === true)) continue;
      const message = isRecord(data.message) ? data.message : undefined;
      const source = isRecord(message) && isRecord(message.source) ? message.source : undefined;
      const callId =
        typeof data.callId === 'string'
          ? data.callId
          : typeof message?.toolCallId === 'string'
            ? message.toolCallId
            : typeof source?.callId === 'string'
              ? source.callId
              : null;
      const call = callId !== null ? calls.get(callId) : undefined;
      const tool = call ? call.name : null;
      const target = call ? call.path : null;
      const explicit = isRecord(error) && typeof error.reason === 'string' && error.reason !== '' ? error.reason : '';
      const record = {
        source: 'tool',
        seq,
        turn,
        step: typeof data.step === 'number' ? data.step : null,
        tool,
        path: target,
        code: codeOf(error),
        detail: stripToolHints(explicit !== '' ? explicit : body),
      };
      record.message = describeError(record);
      records.push(record);
      continue;
    }

    if (event.type === 'user/message') {
      const notice = subagentNotice(data);
      if (notice !== null) {
        const record = {
          source: 'subagent',
          seq,
          turn: null,
          tool: null,
          path: null,
          step: null,
          child: notice.child,
          code: null,
          detail: notice.text,
        };
        record.message = describeError(record);
        records.push(record);
      }
      continue;
    }

    if (event.type === 'command/done' && data.kind === 'error') {
      const record = {
        source: 'command',
        seq,
        turn: null,
        tool: typeof data.name === 'string' && data.name !== '' ? data.name : null,
        path: null,
        step: null,
        code: null,
        detail: typeof data.text === 'string' && data.text !== '' ? data.text : messageOf(data),
      };
      record.message = describeError(record);
      records.push(record);
    }
  }
  return records.sort((left, right) => right.seq - left.seq);
}

/**
 * Failures that repeat verbatim are one problem, not many. The card keeps the
 * newest copy and counts the rest; the offline audit must group the same way or
 * it would report a list the panel never renders.
 */
function groupKey(record) {
  return [
    record.source,
    record.code === null ? '' : String(record.code),
    record.tool === null ? '' : String(record.tool),
    record.path === null ? '' : String(record.path),
    record.message,
  ].join('\u0001');
}

function groupRecords(records) {
  const groups = new Map();
  const grouped = [];
  for (const record of records) {
    const key = groupKey(record);
    const existing = groups.get(key);
    if (existing === undefined) {
      const copy = Object.assign({}, record, { count: 1, seqs: [record.seq], firstTime: record.time });
      groups.set(key, copy);
      grouped.push(copy);
      continue;
    }
    existing.count += 1;
    existing.seqs.push(record.seq);
    if (record.time !== undefined) existing.firstTime = record.time;
  }
  return grouped;
}

/* ------------------------------------------------------------------ driver */

/**
 * A session log is several independently compressed zstd frames concatenated.
 * zstdDecompressSync only decodes the first one, which silently hides every
 * later event — split on the frame magic and decode each frame in turn.
 */
function decompressAll(buf) {
  const MAGIC = Buffer.from([0x28, 0xb5, 0x2f, 0xfd]);
  const starts = [];
  for (let i = buf.indexOf(MAGIC); i >= 0; i = buf.indexOf(MAGIC, i + 4)) starts.push(i);
  if (starts.length === 0) return buf.toString('utf8');
  const parts = [];
  for (let k = 0; k < starts.length; k++) {
    const end = k + 1 < starts.length ? starts[k + 1] : buf.length;
    parts.push(zlib.zstdDecompressSync(buf.subarray(starts[k], end)));
  }
  return Buffer.concat(parts).toString('utf8');
}

function readHeader(file) {
  const text = decompressAll(fs.readFileSync(file));
  const first = text.split('\n').find((line) => line.trim());
  if (first === undefined) return undefined;
  const record = JSON.parse(first);
  // The first line is the header itself on this format; older shapes nest it.
  return record.session ?? record;
}

function findLogs() {
  const found = [];
  const walk = (dir) => {
    for (const name of fs.readdirSync(dir)) {
      const full = path.join(dir, name);
      let stat;
      try {
        stat = fs.statSync(full);
      } catch {
        continue;
      }
      if (stat.isDirectory()) walk(full);
      else if (name.endsWith('.jsonl.zstd')) found.push({ file: full, mtime: stat.mtimeMs });
    }
  };
  if (fs.existsSync(SESSIONS_ROOT)) walk(SESSIONS_ROOT);
  return found.sort((left, right) => right.mtime - left.mtime);
}

function readEvents(file) {
  const text = decompressAll(fs.readFileSync(file));
  const events = [];
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    let parsed;
    try {
      parsed = JSON.parse(line);
    } catch {
      continue;
    }
    events.push(parsed.event ?? parsed);
  }
  return events;
}

function summarize(records) {
  const bySource = new Map();
  for (const record of records) bySource.set(record.source, (bySource.get(record.source) ?? 0) + 1);
  const codes = new Map();
  for (const record of records) {
    const key = record.source + ':' + (record.code ?? '(none)');
    codes.set(key, (codes.get(key) ?? 0) + 1);
  }
  return { bySource: Object.fromEntries(bySource), byCode: Object.fromEntries(codes) };
}

function audit(file, locale) {
  const records = foldErrors(readEvents(file));
  // The panel attributes each record during the fold (`record.cause = causeKeyOf(record)`);
  // doing it here with the same table is what lets the audit print the card's cause.
  for (const record of records) record.cause = causeKeyOf(record);
  const groups = groupRecords(records);
  const causeBySeq = new Map(records.map((record) => [record.seq, record.cause]));
  for (const group of groups) group.cause = causeBySeq.get(group.seq) ?? null;
  const { bySource, byCode } = summarize(records);
  const causes = new Map();
  for (const record of records) {
    const key = record.cause === null ? '(none)' : record.cause;
    causes.set(key, (causes.get(key) ?? 0) + 1);
  }
  const attributed = records.filter((record) => record.cause !== null).length;
  console.log('session:', file);
  console.log('records:', records.length, '| groups:', groups.length, '| by source:', JSON.stringify(bySource));
  console.log('by code:', JSON.stringify(byCode));
  console.log('causes:', JSON.stringify(Object.fromEntries(causes)), '| attributed', attributed + '/' + records.length);
  console.log('');
  for (const record of groups.slice(0, 20)) {
    const repeat = record.count > 1 ? ' | ×' + record.count + ' seqs ' + record.seqs.join(',') : '';
    console.log('· seq', record.seq, repeat, '| turn', record.turn, '| step', record.step, '| code', record.code);
    console.log('  card/prompt:', record.message);
    const { cause, causeText, nextText } = explainRecord(record, locale);
    console.log('  cause:', cause === null ? '(none)' : cause, causeText === '' ? '' : '— ' + causeText);
    console.log('  next:', nextText === '' ? '(none)' : nextText);
    if (record.usage !== undefined && record.usage !== null) {
      const total = record.usage.input + record.usage.cache;
      console.log(
        '  scale: ≈' + formatTokens(total) + ' tokens (input ' + formatCount(record.usage.input) + ' · cache ' + formatCount(record.usage.cache) + ')',
      );
    }
  }
}

/**
 * A subagent is its own Session: the header names its parent and marks the origin.
 * The Host's session list hides them, so they are found by reading headers here.
 */
function childrenOf(parentFile) {
  const parent = readHeader(parentFile);
  if (parent === undefined || typeof parent.id !== 'string') return [];
  const children = [];
  for (const log of findLogs()) {
    let header;
    try {
      header = readHeader(log.file);
    } catch {
      continue;
    }
    if (header === undefined || header.origin !== 'subagent') continue;
    if (header.parentSession !== parent.id) continue;
    children.push({ file: log.file, header, mtime: log.mtime });
  }
  return children.sort((left, right) => right.mtime - left.mtime);
}

function auditChildren(parentFile, locale) {
  const parent = readHeader(parentFile);
  const children = childrenOf(parentFile);
  console.log('parent session:', parent === undefined ? '(unknown)' : parent.id);
  console.log('subagent sessions:', children.length);
  if (children.length === 0) {
    console.log('(no subagent session recorded for this session)');
    return;
  }
  let total = 0;
  for (const child of children) {
    const records = foldErrors(readEvents(child.file));
    for (const record of records) record.cause = causeKeyOf(record);
    total += records.length;
    const { bySource, byCode } = summarize(records);
    const depth = typeof child.header.delegationDepth === 'number' ? child.header.delegationDepth : '?';
    console.log('');
    console.log('· subagent', String(child.header.id).slice(0, 8), '| depth', depth, '| records', records.length);
    if (records.length > 0) {
      console.log('  by source:', JSON.stringify(bySource));
      console.log('  by code:', JSON.stringify(byCode));
      for (const record of records.slice(0, 5)) {
        const { cause, causeText, nextText } = explainRecord(record, locale);
        console.log('    seq', record.seq, '| code', record.code, '→', record.message);
        console.log('      cause:', cause === null ? '(none)' : cause, causeText === '' ? '' : '— ' + causeText);
        console.log('      next:', nextText === '' ? '(none)' : nextText);
      }
    }
  }
  console.log('');
  console.log('total failures in subagent sessions:', total);
}

function runSelfTest(locale) {
  let failed = 0;
  if (ATTRIBUTION === null) {
    console.log('FAIL could not load the cause table and messages from ../client.js');
    console.log('');
    console.log('self-test: attribution unavailable');
    process.exit(1);
  }
  for (const testCase of CASES) {
    const records = foldErrors(testCase.events);
    for (const record of records) record.cause = causeKeyOf(record);
    const groups = groupRecords(records);
    for (const group of groups) {
      const source = records.find((record) => record.seq === group.seq);
      if (source !== undefined) group.cause = source.cause;
    }
    const problems = [];
    for (const record of records) {
      if (record.cause === null) continue;
      for (const which of ['causeText', 'nextText']) {
        for (const loc of ['zh', 'en']) {
          if (explainRecord(record, loc)[which] === '') {
            problems.push('seq ' + record.seq + ' ' + record.cause + ' has no ' + which + ' in ' + loc);
          }
        }
      }
    }
    if (records.length !== testCase.expect.length) {
      problems.push('records: expected ' + testCase.expect.length + ', got ' + records.length);
    }
    testCase.expect.forEach((want, index) => {
      const got = records[index];
      if (got === undefined) return;
      for (const key of ['source', 'code', 'message']) {
        if (got[key] !== want[key]) {
          problems.push('#' + index + ' ' + key + ': expected ' + JSON.stringify(want[key]) + ', got ' + JSON.stringify(got[key]));
        }
      }
      if (want.usage !== undefined) {
        const usage = got.usage === undefined || got.usage === null ? {} : got.usage;
        if (usage.input !== want.usage.input || usage.cache !== want.usage.cache) {
          problems.push(
            '#' + index + ' usage: expected ' + JSON.stringify(want.usage) + ', got ' + JSON.stringify({ input: usage.input, cache: usage.cache }),
          );
        }
      }
      if (want.cause !== undefined) {
        const gotCause = got.cause === null ? null : got.cause;
        if (gotCause !== want.cause) {
          problems.push('#' + index + ' cause: expected ' + JSON.stringify(want.cause) + ', got ' + JSON.stringify(gotCause));
        }
      }
      if (want.causeText !== undefined || want.nextText !== undefined) {
        for (const which of ['causeText', 'nextText']) {
          if (want[which] === undefined) continue;
          const expected = want[which][locale];
          if (expected === undefined) {
            problems.push('#' + index + ' ' + which + ': fixture has no ' + locale + ' wording');
            continue;
          }
          const gotText = explainRecord(got, locale)[which];
          if (gotText !== expected) {
            problems.push('#' + index + ' ' + which + ' (' + locale + '): expected ' + JSON.stringify(expected) + ', got ' + JSON.stringify(gotText));
          }
        }
      }
    });
    if (testCase.expectGroups !== undefined) {
      if (groups.length !== testCase.expectGroups.length) {
        problems.push('groups: expected ' + testCase.expectGroups.length + ', got ' + groups.length);
      }
      testCase.expectGroups.forEach((want, index) => {
        const got = groups[index];
        if (got === undefined) return;
        if (got.count !== want.count) {
          problems.push('group #' + index + ' count: expected ' + want.count + ', got ' + got.count);
        }
        if (want.seqs !== undefined && got.seqs.join(',') !== want.seqs.join(',')) {
          problems.push(
            'group #' + index + ' seqs: expected ' + want.seqs.join(',') + ', got ' + got.seqs.join(','),
          );
        }
        if (want.cause !== undefined && got.cause !== want.cause) {
          problems.push('group #' + index + ' cause: expected ' + JSON.stringify(want.cause) + ', got ' + JSON.stringify(got.cause));
        }
        if (want.nextText !== undefined) {
          const expected = want.nextText[locale];
          if (expected === undefined) {
            problems.push('group #' + index + ' nextText: fixture has no ' + locale + ' wording');
          } else {
            const gotText = explainRecord(got, locale).nextText;
            if (gotText !== expected) {
              problems.push('group #' + index + ' nextText (' + locale + '): expected ' + JSON.stringify(expected) + ', got ' + JSON.stringify(gotText));
            }
          }
        }
      });
    }
    if (problems.length === 0) {
      console.log('PASS', testCase.name);
    } else {
      failed++;
      console.log('FAIL', testCase.name);
      for (const problem of problems) console.log('  -', problem);
    }
  }
  console.log('');
  console.log(failed === 0 ? 'self-test: ' + CASES.length + ' case(s) passed' : 'self-test: ' + failed + ' case(s) failed');
  process.exit(failed === 0 ? 0 : 1);
}

const args = process.argv.slice(2);
const localeIndex = args.indexOf('--locale');
const locale = localeIndex >= 0 && args[localeIndex + 1] === 'en' ? 'en' : 'zh';
if (args.includes('--self-test')) {
  runSelfTest(locale);
}
const fileIndex = args.indexOf('--file');
const explicit = fileIndex >= 0 && args[fileIndex + 1] ? args[fileIndex + 1] : undefined;
const logs = findLogs();
const newest = explicit ?? (logs.length === 0 ? undefined : logs[0].file);

if (newest === undefined) {
  console.log('no session logs under', SESSIONS_ROOT);
  process.exit(0);
}

if (args.includes('--children')) {
  auditChildren(newest, locale);
} else if (args.includes('--all')) {
  for (const target of logs) audit(target.file, locale);
} else {
  audit(newest, locale);
}
