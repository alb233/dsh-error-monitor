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

/** The seqs the agent reported as fixed. Child sequences restart at 1, so a child card must name its child. */
export const FIXED_MARKER = /^ERROR-MONITOR-FIXED[ \t]+seq=(\d+)(?:[ \t]+child=([A-Za-z0-9_.:-]+))?$/;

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
    if (Number.isFinite(seq)) found.push({ seq, child: typeof match[2] === 'string' ? match[2] : '' });
  }
  return found;
}

export function fixedSeqsIn(entries) {
  const parent = new Set();
  const children = new Map();
  if (!Array.isArray(entries)) return { parent, children };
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
    const text = content
      .filter((part) => isPlainRecord(part) && part.type === 'text' && typeof part.text === 'string')
      .map((part) => part.text)
      .join('\n');
    if (text !== '') finalText = text;
  }
  if (finalText === '') return { parent, children };
  for (const marker of trailingMarkers(finalText)) {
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
