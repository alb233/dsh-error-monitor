/**
 * Pure grouping primitives: how one failure record becomes a stable group key
 * and how records collapse into newest-first groups. No React, DOM, storage or
 * timers — tools/build-bundle.mjs inlines this module into client.js, and the
 * checks import it directly as an ES module.
 */

/**
 * A failure's position in the parent's ordering. A child generation keeps its
 * own seq space, so its slot in this session is the orderSeq the merge gave it;
 * reading the raw seq would compare two different clocks.
 */
export function watermarkOf(record) {
  return typeof record.orderSeq === 'number' ? record.orderSeq : record.seq;
}

export function sortRecords(records) {
  return records.slice().sort((left, right) => {
    const l = typeof left.orderSeq === 'number' ? left.orderSeq : left.seq;
    const r = typeof right.orderSeq === 'number' ? right.orderSeq : right.seq;
    return r - l;
  });
}

/**
 * Binds grouping to the bundle's cause attribution. `causeKeyOf` is only
 * consulted for records that were not attributed during the fold; everything
 * the fold produced already carries its own `cause`.
 */
export function createGrouping(causeKeyOf) {
  /**
   * A cause already attributed during the fold is reused instead of re-running
   * the whole signature table on every render, filter and export.
   */
  function ownedCause(record) {
    if (record !== null && typeof record === 'object' && Object.prototype.hasOwnProperty.call(record, 'cause')) {
      return record.cause;
    }
    return typeof causeKeyOf === 'function' ? causeKeyOf(record) : null;
  }

  function groupKey(record) {
    // Child records carry their own sequence space; prefixing the key keeps two
    // children with the same failure from collapsing into one group. Parent keys
    // stay byte-for-byte identical so saved resolved marks keep working.
    const child = record.childId === undefined || record.childId === '' ? '' : String(record.childId) + String.fromCharCode(1);
    const cause = ownedCause(record);
    if (cause !== null) {
      return child + [
        record.source,
        cause,
        record.tool === null ? '' : String(record.tool),
        record.path === null ? '' : String(record.path),
      ].join(String.fromCharCode(1));
    }
    return child + [
      record.source,
      record.code === null ? '' : String(record.code),
      record.tool === null ? '' : String(record.tool),
      record.path === null ? '' : String(record.path),
      record.message,
    ].join(String.fromCharCode(1));
  }

  function groupRecords(records) {
    const groups = new Map();
    const grouped = [];
    for (const record of records) {
      const key = groupKey(record);
      const existing = groups.get(key);
      if (existing === undefined) {
        const copy = Object.assign({}, record, { count: 1, seqs: [record.seq], firstAt: record.at });
        groups.set(key, copy);
        grouped.push(copy);
        continue;
      }
      // The input is newest first, so the first copy already holds the newest
      // slot (a parent's seq, a child's orderSeq). A merge must never move it.
      existing.count += 1;
      existing.seqs.push(record.seq);
      // Records arrive newest first, so the last merge carries the oldest time.
      if (typeof record.at === 'number') existing.firstAt = record.at;
    }
    return grouped;
  }

  return { ownedCause, groupKey, groupRecords };
}
