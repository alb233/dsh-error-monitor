/**
 * The repair handshake: the marker line the agent is asked to end its reply
 * with, and the scan that turns it into a resolved mark.
 *
 * The scan is deliberately conservative. It trusts only a final answer (an
 * assistant message that makes no tool calls), ignores fenced code blocks, and
 * accepts only standalone marker lines that form the trailing block of the
 * visible reply. A model explaining the protocol, quoting it, or claiming
 * success before it has finished verifying therefore cannot tick a card off.
 * What the marker proves is the model's report; the plugin does not re-run the
 * verification itself.
 */

/**
 * The seqs the agent reported as fixed. Child sequences restart at 1, so a
 * child card must name its child. `sid` is a short fingerprint of the session
 * that issued the prompt, so a marker pasted from another session cannot tick
 * off a card here; markers without `sid` remain valid for backward compat.
 * An optional `nonce` is a per-session random challenge: when the monitor
 * issues one, only a marker carrying that exact sid and nonce is accepted,
 * so another session's prompt cannot be replayed to tick off a card here.
 */
export const FIXED_MARKER = /^ERROR-MONITOR-FIXED[ \t]+seq=(\d+)(?:[ \t]+child=([A-Za-z0-9_.:-]+))?(?:[ \t]+sid=([A-Za-z0-9_-]{1,32}))?(?:[ \t]+nonce=([A-Za-z0-9_-]{1,32}))?$/;

/** Short, stable fingerprint of a session id (FNV-1a, base36). */
export function sessionTagOf(sessionId) {
  if (typeof sessionId !== 'string' || sessionId === '') return '';
  let hash = 2166136261;
  for (let i = 0; i < sessionId.length; i += 1) {
    hash ^= sessionId.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(36);
}

/** Build the exact marker line the agent must copy at the end of its answer. */
export function markerOf(record, sessionId, nonce) {
  if (record === undefined || record === null) return '';
  let text = 'ERROR-MONITOR-FIXED seq=' + String(record.seq);
  if (typeof record.child === 'string' && record.child !== '') text += ' child=' + record.child;
  const sid = sessionTagOf(sessionId);
  if (sid !== '') text += ' sid=' + sid;
  if (typeof nonce === 'string' && /^[A-Za-z0-9_-]{1,32}$/.test(nonce)) text += ' nonce=' + nonce;
  return text;
}

function isPlainRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function durableEventOf(entry) {
  if (!isPlainRecord(entry) || !isPlainRecord(entry.event)) return undefined;
  if (entry.type !== 'event' && entry.type !== 'durable') return undefined;
  return entry.event;
}

/** Drops fenced code blocks; an unclosed fence hides everything after it. */
function withoutFences(text) {
  const lines = text.split(/\r?\n/);
  const kept = [];
  let fenced = false;
  for (const line of lines) {
    if (/^\s*(```|~~~)/.test(line)) {
      fenced = !fenced;
      continue;
    }
    if (!fenced) kept.push(line);
  }
  return kept;
}

/** Marker seqs in the trailing block of standalone marker lines, or [] when the reply ends with anything else. */
function trailingMarkers(text) {
  const lines = withoutFences(text);
  const found = [];
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const line = lines[i].trim();
    if (line === '') continue;
    const match = FIXED_MARKER.exec(line);
    if (match === null) break;
    const seq = Number(match[1]);
    if (Number.isFinite(seq)) {
      found.push({
        seq,
        child: typeof match[2] === 'string' ? match[2] : '',
        sid: typeof match[3] === 'string' ? match[3] : '',
        nonce: typeof match[4] === 'string' ? match[4] : '',
      });
    }
  }
  return found;
}

export function fixedSeqsIn(entries, expectedSid, expectedNonce) {
  const parent = new Set();
  const children = new Map();
  if (!Array.isArray(entries)) return { parent, children };
  const wantSid = typeof expectedSid === 'string' ? expectedSid : '';
  const wantNonce = typeof expectedNonce === 'string' ? expectedNonce : '';
  // Only the newest assistant message is the final answer. A marker written
  // earlier, before the agent went on calling tools, is not a final report.
  let finalText = '';
  for (const entry of entries) {
    const event = durableEventOf(entry);
    if (event === undefined || event.type !== 'assistant/message') continue;
    const data = isPlainRecord(event.data) ? event.data : {};
    const message = isPlainRecord(data.message) ? data.message : undefined;
    const content = message !== undefined && Array.isArray(message.content) ? message.content : [];
    // A message that still calls tools is not the final answer.
    if (content.some((part) => isPlainRecord(part) && (part.type === 'tool-call' || part.type === 'tool_use'))) continue;
    const parts = content
      .filter((part) => isPlainRecord(part) && part.type === 'text' && typeof part.text === 'string')
      .map((part) => part.text);
    // Position compatibility: some surfaces carry plain text on the event or
    // message itself instead of a content-part array.
    if (parts.length === 0 && typeof data.text === 'string') parts.push(data.text);
    if (parts.length === 0 && typeof data.content === 'string') parts.push(data.content);
    if (parts.length === 0 && message !== undefined && typeof message.text === 'string') parts.push(message.text);
    if (parts.length === 0 && message !== undefined && typeof message.content === 'string') parts.push(message.content);
    const text = parts.join('\n');
    if (text !== '') finalText = text;
  }
  if (finalText === '') return { parent, children };
  for (const marker of trailingMarkers(finalText)) {
    if (wantNonce !== '') {
      // A nonce-bearing card is strict: no sid, wrong sid or wrong nonce
      // (including another session's replay) cannot resolve it.
      if (marker.nonce !== wantNonce || marker.sid !== wantSid) continue;
    } else if (wantSid !== '' && marker.sid !== '' && marker.sid !== wantSid) {
      continue;
    }
    if (marker.child === '') {
      parent.add(marker.seq);
      continue;
    }
    const bucket = children.get(marker.child) ?? new Set();
    bucket.add(marker.seq);
    children.set(marker.child, bucket);
  }
  return { parent, children };
}
