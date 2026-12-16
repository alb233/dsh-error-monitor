/**
 * Pure triage: which grouped failures need attention, which are history, and
 * which form a thrashing loop. The result is a property of the data only —
 * callers filter the annotated entries afterwards, so a source chip or
 * "unread only" can never move a card between the main list and the quiet fold.
 *
 * No React, DOM, storage or timers; inlined into client.js by
 * tools/build-bundle.mjs and imported directly by the checks.
 */

/**
 * How many identical failures turn an incident into a loop. Three is the
 * point where “just try again” has already been disproved twice, so the card
 * stops offering the same call and says what to change instead.
 */
export const LOOP_MIN_COUNT = 3;

/**
 * A loop that changes its arguments every time still shows one tool and one
 * cause again and again. Identical-text counting misses it; counting the pair
 * catches the agent thrashing without merging unrelated failures that merely
 * share a tool.
 */
export const THRASH_MIN_COUNT = 3;

export function thrashKeyOf(group) {
  const tool = typeof group.tool === 'string' ? group.tool : '';
  const cause = typeof group.cause === 'string' ? group.cause : '';
  return tool === '' || cause === '' ? '' : tool + String.fromCharCode(0) + cause;
}

/**
 * @param {Array<object>} groups newest-first failure groups (already merged by root cause)
 * @param {object} options
 * @param {(group: object) => string} options.keyOf stable group key (resolved marks hang off it)
 * @param {(key: string) => boolean} options.isResolved whether the user/model already resolved that key
 * @param {(group: object) => number} options.freshCountOf how many occurrences in the group arrived after the reader's watermark
 * @returns {{
 *   thrashCounts: Map<string, number>,
 *   thrashOf: (group: object) => number,
 *   entries: Array<{group: object, key: string, resolved: boolean, note: boolean, thrashCount: number, fresh: number}>,
 *   attentionNew: number,
 * }}
 */
export function triageGroups(groups, options) {
  const list = Array.isArray(groups) ? groups : [];
  const keyOf = options.keyOf;
  const isResolved = options.isResolved;
  const freshCountOf = options.freshCountOf;

  // Counted over every unresolved group, never over a filtered view. A resolved
  // group is history; it neither joins nor breaks a loop count.
  const thrashCounts = new Map();
  for (const group of list) {
    if (group.source === 'turn' || group.source === 'subagent') continue;
    if (isResolved(keyOf(group))) continue;
    const key = thrashKeyOf(group);
    if (key === '') continue;
    thrashCounts.set(key, (thrashCounts.get(key) ?? 0) + 1);
  }
  const thrashOf = (group) => {
    const key = thrashKeyOf(group);
    return key === '' ? 0 : (thrashCounts.get(key) ?? 0);
  };

  const entries = list.map((group) => {
    const key = keyOf(group);
    const resolved = isResolved(key);
    const count = typeof group.count === 'number' ? group.count : 1;
    // A resolved group is history: it reports no thrash count of its own.
    const thrashCount = resolved ? 0 : thrashOf(group);
    // A failure the agent recovered from on its own is history, not a task.
    // Turn errors, settled subagents and proven loops stay in the main list.
    const note =
      !resolved &&
      group.source !== 'turn' &&
      group.source !== 'subagent' &&
      count < LOOP_MIN_COUNT &&
      thrashCount < THRASH_MIN_COUNT;
    const fresh = typeof freshCountOf === 'function' ? Number(freshCountOf(group)) || 0 : 0;
    return { group, key, resolved, note, thrashCount, fresh };
  });

  // "3 new" reads as three failures. Only actionable entries count: a
  // self-recovered note never raises the banner, while a resolved root cause
  // with fresh occurrences does — the mark must not swallow new evidence.
  let attentionNew = 0;
  for (const entry of entries) {
    if (entry.note) continue;
    if (entry.fresh > 0) attentionNew += entry.fresh;
  }

  return { thrashCounts, thrashOf, entries, attentionNew };
}
