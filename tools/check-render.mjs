/**
 * Component-level render test for the error-monitor view.
 *
 * Why this exists: check-client-load.mjs only DEFINES the React components —
 * its stub never calls them. The white-screen bug (a dependency array reading a
 * local en/zh variable from inside an effect callback) passed all four checks
 * because no check ever ran the Monitor function body. This harness renders
 * Monitor with real hook semantics, so a ReferenceError or a bad effect blows
 * up here. Run: node tools/check-render.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { markerOf } from '../src/markers.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const clientFile = process.env.CLIENT_FILE || path.join(here, '..', 'client.js');
const rawSrc = fs.readFileSync(clientFile, 'utf8');
const nonceSrc = rawSrc.replace(
  "(Date.now().toString(36) + Math.random().toString(36).slice(2, 8)).slice(0, 16)",
  "'testnonce'",
);
const pkgMatch = rawSrc.match(/const PACKAGE = '([^']+)'/);
const PACKAGE = pkgMatch ? pkgMatch[1] : '@alb233/dsh-error-monitor';

function fail(seq, text) {
  return {
    type: 'durable',
    event: {
      type: 'tool/result',
      seq,
      time: Date.now(),
      data: {
        message: { isError: true, role: 'tool', content: [{ type: 'text', text }] },
      },
    },
  };
}

function harness(src, options) {
  const opts = options || {};
  const locale = opts.locale === undefined ? 'zh' : opts.locale;
  const seedSeen = opts.seedSeen === undefined ? 0 : opts.seedSeen;
  const entries = opts.entries || [];
  const storage = new Map();
  for (const [k, v] of Object.entries(opts.seedStorage || {})) storage.set(k, String(v));
  const seenKey = PACKAGE + '.seen.S1';
  const rulesKey = PACKAGE + '.sessionRules.S1';
  const autoRulesKey = PACKAGE + '.autoRules.';
  if (seedSeen !== null && !storage.has(seenKey)) storage.set(seenKey, String(seedSeen));
  // Automatic rule learning/injection is opt-in (off by default). Tests that
  // exercise injection must explicitly seed the key to 1.
  if (opts.autoRules) storage.set(autoRulesKey, '1');
  const localStorage = {
    getItem(k) { return storage.has(k) ? storage.get(k) : null; },
    setItem(k, v) { storage.set(k, String(v)); },
    removeItem(k) { storage.delete(k); },
    clear() { storage.clear(); },
    key(i) { return [...storage.keys()][i] ?? null; },
    get length() { return storage.size; },
  };
  let timer = 0;
  let sandbox;
  const timeoutCalls = [];
  const windowStub = {
    __ModuleLoader__: { load(mod) { sandbox.__mod = mod; } },
    localStorage,
    setTimeout(fn, ms) {
      const id = ++timer;
      timeoutCalls.push({ id, fn, ms });
      return id;
    },
    clearTimeout(id) {
      const at = timeoutCalls.findIndex((call) => call.id === id);
      if (at !== -1) timeoutCalls.splice(at, 1);
    },
    setInterval() { return ++timer; },
    clearInterval() {},
  };
  /** Simulate the clock passing: run every pending timeout, then let effects settle. */
  const runTimers = () => {
    let ran = 0;
    while (timeoutCalls.length > 0 && ran < 100) {
      const call = timeoutCalls.shift();
      call.fn();
      ran += 1;
    }
    return ran;
  };
  sandbox = { console, window: windowStub };
  vm.createContext(sandbox);
  vm.runInContext(src, sandbox, { filename: 'client.js' });
  const mod = sandbox.__mod;
  assert.ok(mod && typeof mod.factory === 'function', 'module loader did not capture the bundle');

  let cursor = 0;
  let states = [];
  let effects = [];
  let cleanups = [];
  // Taps let a test reach controls inside the tree (click the "unread only"
  // chip, click an auto-resolved card's toggle) without a DOM.
  let pendingTap = null;
  let handlers = null;
  const React = {
    createElement(type, props) {
      const rest = Array.prototype.slice.call(arguments, 2);
      if (typeof type === 'function') {
        let tap = null;
        if (pendingTap !== null) {
          const matched = pendingTap(type, props || {});
          if (matched !== false && matched !== null && matched !== undefined) {
            tap = matched === true ? {} : matched;
            pendingTap = null;
          }
        }
        return type(tap === null ? props : Object.assign({}, props, { __tap: tap }));
      }
      const node = { type, props: props || {}, children: rest };
      if (handlers !== null && typeof node.props.onClick === 'function') handlers.push(node);
      return node;
    },
    useState(init) {
      const i = cursor++;
      if (!(i in states)) states[i] = typeof init === 'function' ? init() : init;
      const set = (v) => { states[i] = typeof v === 'function' ? v(states[i]) : v; };
      return [states[i], set];
    },
    useRef(init) {
      const i = cursor++;
      if (!(i in states)) states[i] = { current: init };
      return states[i];
    },
    useEffect(fn, deps) {
      const i = cursor++;
      const previous = states[i];
      const changed =
        previous === undefined || !Array.isArray(deps) || deps.length !== previous.deps.length || deps.some((value, k) => !Object.is(value, previous.deps[k]));
      if (changed) {
        states[i] = { deps: Array.isArray(deps) ? deps.slice() : null };
        effects.push({ fn, index: i });
      }
      return () => {};
    },
    useMemo(fn) { return fn(); },
    useCallback(fn) { return fn; },
    useSyncExternalStore(_subscribe, getSnapshot) { return getSnapshot(); },
  };

  const prompts = [];
  const captured = [];
  const promptResults = opts.promptResults || [];
  // A subscribable store: the shared sidebar counter relies on real subscribe
  // notifications and coalesces them, so the harness must be able to fire them.
  const store = (getSnapshot) => {
    const listeners = new Set();
    return {
      subscribe(listener) {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      getSnapshot,
      notify() {
        for (const listener of listeners) listener();
      },
    };
  };
  const sessionStub = {
    id: 'S1',
    eventSource: store(() => ({ entries, hasMore: false })),
    ...store(() => ({ loadingOlder: false })),
    prompt(msgs, mode) {
      const i = prompts.length;
      prompts.push({ msgs, mode });
      const settled = i < promptResults.length ? promptResults[i] : undefined;
      if (settled && settled.reject) return Promise.reject(settled.error || new Error('prompt rejected'));
      const value = settled && 'value' in settled ? settled.value : undefined;
      return Promise.resolve(value);
    },
    loadOlder() {},
  };
  // The sidebar row reads its own Session object and may be given a second
  // session (S2) to check that in-flight guards are per-session.
  const sessionsById = new Map([['S1', sessionStub]]);
  const sessions = {
    list: store(() => []),
    binding(sessionId) {
      if (!sessionsById.has(sessionId)) {
        const ownState = store(() => ({ loadingOlder: false }));
        const own = Object.assign({}, sessionStub, {
          id: sessionId,
          eventSource: store(() => ({ entries: [], hasMore: false })),
          subscribe: ownState.subscribe,
          getSnapshot: ownState.getSnapshot,
          notify: ownState.notify,
          prompt: sessionStub.prompt,
        });
        sessionsById.set(sessionId, own);
      }
      return { session: sessionsById.get(sessionId) };
    },
  };
  const localeSvc = {
    active: locale,
    getLocale() { return { active: locale }; },
    subscribe() { return () => {}; },
  };
  const ctx = {
    get(name) {
      if (name === 'locale') return localeSvc;
      if (name === 'sessions') return sessions;
      if (name === 'sidebarRight') return { mounted: store(() => []) };
      return undefined;
    },
    slots: {
      inject(name, fn) { return fn(); },
      register(def, comp) { captured.push({ name: def.name, id: def.id, comp }); },
    },
    effect(fn) { return fn(); },
  };

  let exportsObj;
  try {
    exportsObj = mod.factory((name) => {
      if (name === 'react') return React;
      throw new Error('unexpected require: ' + String(name));
    });
  } catch (error) {
    throw new Error('factory threw: ' + (error && error.stack ? error.stack : error));
  }
  exportsObj.apply(ctx);
  const monitor = captured.find((c) => c.name === 'conversation.view');
  assert.ok(monitor && typeof monitor.comp === 'function', 'Monitor component was not registered');

  function render(props) {
    cursor = 0;
    effects = [];
    const tree = monitor.comp(props || { sessionId: 'S1' });
    for (const fn of effects) fn.fn();
    return tree;
  }
  /**
   * Render with a tap on a child component instance. `tap` is called as
   * `(type, props)` for every function component until it returns truthy; the
   * returned value is passed to that instance as `__tap`.
   */
  function renderWithTap(props, tap) {
    pendingTap = typeof tap === 'function' ? tap : null;
    handlers = [];
    const tree = render(props);
    const collected = handlers.slice();
    pendingTap = null;
    handlers = null;
    return { tree, handlers: collected };
  }
  /** Render the sidebar row decoration registered on sidebar.session.row.leading. */
  const rowStates = [];
  function renderRow(sessionId) {
    const row = captured.find((c) => c.name === 'sidebar.session.row.leading');
    assert.ok(row && typeof row.comp === 'function', 'RowAlert component was not registered');
    const saved = states;
    states = rowStates;
    cursor = 0;
    effects = [];
    try {
      const tree = row.comp({ sessionId });
      for (const fn of effects) fn.fn();
      return tree;
    } finally {
      states = saved;
    }
  }
  /** Render the trailing row decoration registered on sidebar.session.row.trailing. */
  function renderRowTrailing(sessionId, status) {
    const row = captured.find((c) => c.name === 'sidebar.session.row.trailing' && c.id === PACKAGE + ':alertTrailing');
    assert.ok(row && typeof row.comp === 'function', 'trailing RowAlert component was not registered');
    const saved = states;
    states = rowStates;
    cursor = 0;
    effects = [];
    try {
      const tree = row.comp({
        sessionId,
        useSessionStatus: (selector) => selector(new Map([[sessionId, status]])),
      });
      for (const fn of effects) fn.fn();
      return tree;
    } finally {
      states = saved;
    }
  }
  return {
    render,
    renderWithTap,
    renderRow,
    renderRowTrailing,
    notifySession(sessionId) {
      const session = sessionsById.get(sessionId);
      if (session === undefined) return;
      session.eventSource.notify();
      session.notify();
    },
    sessionStubOf(sessionId) {
      return sessionsById.get(sessionId);
    },
    timeoutCalls,
    runTimers,
    storage,
    prompts,
    captured,
    seenKey,
    rulesKey,
    autoRulesKey,
    packageName: PACKAGE,
    flush: () => new Promise((resolve) => setImmediate(resolve)),
  };
}

function opsFailures() {
  return [
    fail(3, 'error: INVALID_ARGUMENT glob: invalid type: string, expected a sequence'),
    fail(2, 'error: INVALID_ARGUMENT glob: invalid type: string, expected a sequence'),
    fail(1, 'error: INVALID_ARGUMENT glob: invalid type: string, expected a sequence'),
  ];
}

test('Monitor renders without throwing (catches white-screen bugs)', () => {
  const h = harness(rawSrc, { entries: [] });
  const tree = h.render({ sessionId: 'S1' });
  assert.ok(tree, 'Monitor returned no element');
  assert.ok(Array.isArray(tree.children) && tree.children.length > 0, 'Monitor produced an empty panel');
});

function findAll(node, out) {
  if (!node || typeof node !== 'object') return out;
  if (node.props && node.props.role === 'switch') out.push(node);
  for (const child of node.children || []) findAll(child, out);
  return out;
}

test('auto rule learning is OFF by default — repeated failures inject nothing until enabled', () => {
  const h = harness(rawSrc, { locale: 'zh', seedSeen: 0, entries: opsFailures() });
  const tree = h.render({ sessionId: 'S1' });
  assert.equal(h.prompts.length, 0, 'prompt injected while autoRules is off by default');
  assert.equal(h.storage.get(h.rulesKey), undefined, 'rule learned while autoRules is off by default');
  const switches = findAll(tree, []);
  assert.equal(switches.length, 1, 'autoRules control must be a single role=switch element');
  assert.equal(switches[0].props['aria-checked'], false, 'switch must render unchecked by default');
  assert.ok(String(switches[0].props.className).indexOf('emx-switch') !== -1, 'switch must use toggle-switch styling');
  const kids = switches[0].children || [];
  const labelIdx = kids.findIndex((c) => c && c.children && c.children[0] === '自动规则注入');
  const trackIdx = kids.findIndex((c) => c && c.props && c.props.className === 'emx-switchTrack');
  assert.ok(labelIdx !== -1 && trackIdx !== -1 && labelIdx < trackIdx, 'switch label must render before the slider track');
});

test('autoRules switch renders checked when enabled', () => {
  const h = harness(rawSrc, { locale: 'zh', seedSeen: 0, entries: [], autoRules: true });
  const tree = h.render({ sessionId: 'S1' });
  const switches = findAll(tree, []);
  assert.equal(switches.length, 1, 'autoRules control must be a single role=switch element');
  assert.equal(switches[0].props['aria-checked'], true, 'switch must render checked when enabled');
});

test('repeated failures learn a rule, inject Chinese prompt, auto-mark read on acceptance', async () => {
  const h = harness(rawSrc, { locale: 'zh', seedSeen: 0, entries: opsFailures(), autoRules: true });
  h.render({ sessionId: 'S1' });
  const rulesRaw = h.storage.get(h.rulesKey);
  assert.ok(rulesRaw, 'no session rule was learned');
  const rules = JSON.parse(rulesRaw);
  assert.ok(Array.isArray(rules) && rules.length >= 1, 'learned rule list is empty');
  assert.ok(h.prompts.length >= 1, 'no rule reminder was injected');
  const promptText = h.prompts[0].msgs.map((m) => m.text).join('\n');
  assert.ok(promptText.indexOf('本会话因重复报错形成了一条规则') !== -1, 'injected prompt not Chinese template: ' + promptText);
  assert.ok(promptText.indexOf('处理建议：') !== -1, 'injected prompt lacks 处理建议 prefix');
  assert.equal(Number(h.storage.get(h.seenKey)), 0, 'queued-but-unaccepted reminder must not mark failures read');
  await h.flush();
  const seen = Number(h.storage.get(h.seenKey));
  assert.ok(seen >= 3, 'auto-read did not advance watermark: seen=' + seen);
});

function injectedLedger(h) {
  const key = h.rulesKey.replace('.sessionRules.', '.sessionRulesInjected.');
  return JSON.parse(h.storage.get(key) || '{}');
}

test('injection ledger is written only after the prompt is accepted', async () => {
  const h = harness(rawSrc, { locale: 'zh', seedSeen: 0, entries: opsFailures(), autoRules: true });
  h.render({ sessionId: 'S1' });
  assert.ok(h.prompts.length >= 1, 'no reminder was queued');
  // Before the prompt promise settles, the ledger must stay empty — a queued
  // draft can still be cancelled, so it is not "injected" yet.
  assert.equal(Object.keys(injectedLedger(h)).length, 0, 'ledger written before prompt acceptance');
  await h.flush();
  const ledger = injectedLedger(h);
  assert.ok(Object.keys(ledger).length >= 1, 'ledger not written after prompt acceptance');
  assert.ok(Object.values(ledger).every((v) => typeof v === 'number'), 'ledger timestamps are not numbers');
});

test('a rejected prompt does NOT poison the injection ledger (retry stays possible)', async () => {
  const h = harness(rawSrc, { locale: 'zh', seedSeen: 0, entries: opsFailures(), autoRules: true, promptResults: [{ reject: true }] });
  h.render({ sessionId: 'S1' });
  assert.ok(h.prompts.length >= 1, 'no reminder was queued');
  await h.flush();
  assert.equal(Object.keys(injectedLedger(h)).length, 0, 'rejected prompt must not write the ledger');
});

test('a prompt result with ok:false does NOT mark the rule as injected', async () => {
  const h = harness(rawSrc, { locale: 'zh', seedSeen: 0, entries: opsFailures(), autoRules: true, promptResults: [{ value: { ok: false } }] });
  h.render({ sessionId: 'S1' });
  await h.flush();
  assert.equal(Object.keys(injectedLedger(h)).length, 0, 'ok:false prompt must not write the ledger');
});

test('in-flight guard prevents a second queue before the first prompt settles', async () => {
  const h = harness(rawSrc, { locale: 'zh', seedSeen: 0, entries: opsFailures(), autoRules: true });
  h.render({ sessionId: 'S1' });
  const first = h.prompts.length;
  assert.ok(first >= 1, 'no reminder was queued');
  // Re-render while the first prompt is still pending. The in-flight guard
  // (pendingInjections) must stop a duplicate queue.
  h.render({ sessionId: 'S1' });
  assert.equal(h.prompts.length, first, 'duplicate queue while prompt is in flight');
  await h.flush();
  assert.ok(Object.keys(injectedLedger(h)).length >= 1, 'ledger not written after acceptance');
});

test('in-flight guard is per-session (one session pending does not suppress another)', async () => {
  // Both sessions repeat the same cause|tool, so they share the announcedKey.
  // The module-global pendingInjections must be keyed by sessionId or the
  // second session's injection is silently skipped while the first is pending.
  const h = harness(rawSrc, { locale: 'zh', seedSeen: 0, entries: opsFailures(), autoRules: true });
  h.render({ sessionId: 'S1' });
  assert.equal(h.prompts.length, 1, 'S1 should queue one reminder');
  // S2 renders while S1's prompt is still pending. It must queue its own.
  h.render({ sessionId: 'S2' });
  assert.equal(h.prompts.length, 2, 'S2 injection was suppressed by S1 pending guard');
  await h.flush();
  const ledger1 = JSON.parse(h.storage.get(PACKAGE + '.sessionRulesInjected.S1') || '{}');
  const ledger2 = JSON.parse(h.storage.get(PACKAGE + '.sessionRulesInjected.S2') || '{}');
  assert.ok(Object.keys(ledger1).length >= 1, 'S1 ledger not written');
  assert.ok(Object.keys(ledger2).length >= 1, 'S2 ledger not written');
});

test('fixed marker auto-marks the failure group resolved (eventSource entries unwrapped)', () => {
  // Regression guard: the autofold effect must unwrap settled.entries before
  // handing it to fixedSeqsIn. The real eventSource is {entries, hasMore},
  // not a bare array — passing the wrapper made fixedSeqsIn return empty and
  // the card never folded. This harness feeds that exact wrapper shape.
  const PATH = 'C:/rule-test-target.txt';
  const markerText = '修复完成\n' + markerOf({ seq: 13 }, 'S1', 'testnonce') + '\n';
  const entries = [];
  for (const s of [11, 12, 13]) {
    entries.push({
      type: 'durable',
      event: { type: 'tool/call', seq: s, time: 0, data: { callId: 'c' + s, name: 'edit', arguments: { path: PATH } } },
    });
    entries.push(fail(s, 'error: INVALID_ARGUMENT glob: invalid type: string, expected a sequence'));
  }
  entries.push({
    type: 'durable',
    event: { type: 'assistant/message', seq: 99, time: 4, data: { message: { role: 'assistant', content: [{ type: 'text', text: markerText }] } } },
  });
  const h = harness(nonceSrc, { locale: 'zh', seedSeen: 0, entries });
  h.render({ sessionId: 'S1' });
  const resolvedRaw = h.storage.get(PACKAGE + '.resolved.S1');
  assert.ok(resolvedRaw, 'fixed marker did not auto-mark the failure group resolved — settled.entries unwrapping is broken');
  const resolved = JSON.parse(resolvedRaw);
  assert.ok(Object.keys(resolved).length >= 1, 'resolved map is empty despite a matching marker');
});

test('render test detects the dependency-array white-screen regression (mutation)', () => {
  const good = '[autoRules, grouped, thrashOf, session, sessionId, t, locale, markReadThrough]);';
  const bad = '[autoRules, grouped, thrashOf, session, sessionId, t, locale, en, zh]);';
  assert.ok(rawSrc.indexOf(good) !== -1, 'expected dependency array not found — adjust mutation anchor');
  const mutated = rawSrc.replace(good, bad);
  const h = harness(mutated, { entries: [] });
  assert.throws(
    () => h.render({ sessionId: 'S1' }),
    (err) => err && err.name === 'ReferenceError' && /en is not defined/.test(err.message),
    'render test failed to catch the en/zh dependency-array regression',
  );
});
// --- panel simplification / regression guards -------------------------------

test('panel uses a single quiet fold and one unified notice bar', () => {
  assert.ok(rawSrc.indexOf('const [quietOpen, setQuietOpen]') !== -1, 'quiet fold state missing');
  assert.ok(rawSrc.indexOf('panel.quietFold') !== -1, 'combined fold label missing');
  assert.ok((rawSrc.match(/className: 'emx-quietSection'/g) || []).length >= 2, 'quiet fold must hold two sections');
  assert.ok(rawSrc.indexOf("const noticeKey = attentionNew > 0 ? 'new' : autoTicked > 0 ? 'auto' : ruleLearned !== '' ? 'rule' : '';") !== -1, 'unified notice chain missing');
  assert.ok(rawSrc.indexOf('className: \'emx-banner\' + (noticeKey === \'new\' ? \'\' : \' emx-bannerQuiet\')') !== -1, 'unified notice bar rendering missing');
});

test('removed dead UI is really gone (no stale references)', () => {
  for (const dead of ['emx-searchTip', 'emx-foot', 'filter.unresolved', 'panel.windowNote', 'setNotesOpen', 'setResolvedOpen', 'emx-search', 'filter.search', 'filter.searchHint', 'setQuery', 'const needle', 'const needles']) {
    assert.ok(rawSrc.indexOf(dead) === -1, 'stale reference still present: ' + dead);
  }
  // The autoRules switch must live in the filters bar (where the search box was),
  // with its hint shown inline as text rather than a hover title.
  assert.ok(rawSrc.indexOf("'filter.autoRulesHint'))") !== -1, 'autoRules hint must render inline, not on hover');
  assert.ok(rawSrc.indexOf("className: 'emx-autoRules'") !== -1, 'autoRules switch must sit in the filters row');
});

test('rule learning effect dependency array is in the safe form', () => {
  const expected = '[autoRules, grouped, thrashOf, session, sessionId, t, locale, markReadThrough]);';
  assert.ok(rawSrc.indexOf(expected) !== -1, 'unexpected rule-learning effect dependencies');
});

test('cancel-injection control is gone (no button, no handler, no i18n key)', () => {
  for (const dead of ['disableSessionRule', 'rule.cancel', 'emx-ruleCancel']) {
    assert.ok(rawSrc.indexOf(dead) === -1, 'cancel-injection artifact still present: ' + dead);
  }
  // The rules block still renders (read-only), it just has no cancel button.
  const h = harness(rawSrc, { locale: 'zh', seedSeen: 0, entries: opsFailures(), autoRules: true });
  const tree = h.render({ sessionId: 'S1' });
  const rulesRaw = h.storage.get(h.rulesKey);
  assert.ok(rulesRaw, 'rule display vanished along with the button');
});

// --- triage behaviour: filters are views, not classifiers -------------------

function textOf(node) {
  if (node === null || node === undefined || node === false) return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(textOf).join(' ');
  if (typeof node === 'object' && node.children) return textOf(node.children);
  return '';
}

function findAllByClass(node, cls, out) {
  if (!node || typeof node !== 'object') return out;
  if (Array.isArray(node)) {
    for (const child of node) findAllByClass(child, cls, out);
    return out;
  }
  const own = node.props && typeof node.props.className === 'string' ? node.props.className.split(/\s+/) : [];
  if (own.includes(cls)) out.push(node);
  for (const child of node.children || []) findAllByClass(child, cls, out);
  return out;
}

/** Three glob failures that share tool and cause but differ in path: a thrash. */
function thrashEntries() {
  const entries = [];
  ['a.txt', 'b.txt', 'c.txt'].forEach((name, i) => {
    const seq = i + 1;
    const callId = 'call-' + seq;
    entries.push({
      type: 'durable',
      event: { type: 'tool/call', seq: seq * 10, time: 0, data: { callId, name: 'glob', arguments: JSON.stringify({ path: name }) } },
    });
    entries.push({
      type: 'durable',
      event: {
        type: 'tool/result',
        seq: seq * 10 + 1,
        time: seq * 10 + 1,
        data: { callId, message: { isError: true, role: 'tool', content: [{ type: 'text', text: 'Error: connect ECONNREFUSED 127.0.0.1:9222' }] } },
      },
    });
  });
  return entries;
}

function turnFail(seq, text) {
  return {
    type: 'durable',
    event: { type: 'turn/end', seq, time: Date.now(), data: { turn: 1, reason: { kind: 'error', error: { message: text } } } },
  };
}

test('thrashing failures stay in the main list under the unread and source filters', () => {
  const entries = thrashEntries();
  const h = harness(rawSrc, { locale: 'zh', seedSeen: 0, entries });
  const before = h.renderWithTap({ sessionId: 'S1' });
  assert.equal(findAllByClass(before.tree, 'emx-card', []).length, 3, 'three distinct paths should render three cards');
  assert.equal(findAllByClass(before.tree, 'emx-noteFold', []).length, 0, 'a thrash is actionable, not a quiet-fold note');
  assert.equal(findAllByClass(before.tree, 'emx-thrashHint', []).length, 3, 'each thrashing card should carry the thrash hint');

  const unreadChip = before.handlers.find((n) => textOf(n).includes('只看未读'));
  assert.ok(unreadChip, 'unread-only chip missing');
  unreadChip.props.onClick();
  const afterUnread = h.renderWithTap({ sessionId: 'S1' });
  assert.equal(findAllByClass(afterUnread.tree, 'emx-card', []).length, 3, 'turning on "unread only" must not hide thrashing cards');
  assert.equal(findAllByClass(afterUnread.tree, 'emx-noteFold', []).length, 0, 'turning on "unread only" must not reclassify a thrash as history');
  assert.equal(findAllByClass(afterUnread.tree, 'emx-thrashHint', []).length, 3, 'thrash hint must survive the filter');

  const toolChip = afterUnread.handlers.find((n) => /工具失败 3/.test(textOf(n)));
  assert.ok(toolChip, 'tool source chip missing');
  toolChip.props.onClick();
  const afterSource = h.renderWithTap({ sessionId: 'S1' });
  assert.equal(findAllByClass(afterSource.tree, 'emx-card', []).length, 3, 'selecting the tool source chip must not reclassify thrashing cards');
  assert.equal(findAllByClass(afterSource.tree, 'emx-noteFold', []).length, 0, 'selecting a source chip must not move cards into the quiet fold');
});

test('a resolved root cause that fails again raises the banner and the row alert', () => {
  const entries = [turnFail(5, 'upstream gateway returned 502 Bad Gateway')];
  const h = harness(rawSrc, { locale: 'zh', seedSeen: 0, entries });
  const first = h.renderWithTap({ sessionId: 'S1' });
  const resolveBtn = first.handlers.find((n) => textOf(n).includes('标记已解决'));
  assert.ok(resolveBtn, 'resolve button missing on a fresh card');
  resolveBtn.props.onClick();
  const resolvedRaw = h.storage.get(PACKAGE + '.resolved.S1');
  assert.ok(resolvedRaw, 'resolving a card did not persist its mark');
  assert.equal(Object.keys(JSON.parse(resolvedRaw)).length, 1, 'one resolved mark expected');

  // After resolving, the banner is gone and the row has nothing to report.
  h.runTimers();
  const settled = h.render({ sessionId: 'S1' });
  assert.equal(findAllByClass(settled, 'emx-banner', []).length, 0, 'banner should clear once the failure is resolved');
  assert.equal(h.renderRow('S1'), null, 'row alert should clear once the failure is resolved');

  // The same root cause fails again later.
  entries.push(turnFail(6, 'upstream gateway returned 502 Bad Gateway'));
  h.notifySession('S1');
  h.runTimers();
  const again = h.render({ sessionId: 'S1' });
  const banner = findAllByClass(again, 'emx-banner', [])[0];
  assert.ok(banner, 'a fresh repeat of a resolved cause must raise the banner');
  assert.ok(textOf(banner).includes('新报错'), 'banner should be the new-failure notice, got: ' + textOf(banner));
  const row = h.renderRow('S1');
  assert.ok(row, 'sidebar row alert missing for a fresh repeat of a resolved cause');
  assert.equal(row.props['aria-label'], '本会话有未读报错');
});

test('trailing row alert covers active sessions without duplicating the idle triangle', () => {
  const entries = [turnFail(5, 'upstream gateway returned 502 Bad Gateway')];
  const h = harness(rawSrc, { locale: 'zh', seedSeen: 0, entries });
  h.renderWithTap({ sessionId: 'S1' });
  assert.ok(h.renderRow('S1'), 'leading row alert should be present for the unread failure');
  const idle = { running: false, pendingInteraction: undefined, completionUnread: false };
  const running = { running: true, pendingInteraction: undefined, completionUnread: false };
  assert.equal(h.renderRowTrailing('S1', idle), null, 'idle row must not show two triangles');
  assert.ok(h.renderRowTrailing('S1', running), 'running row should show the alert in the trailing seat');
});

test('sidebar rows share one coalesced counter across a burst of events and sessions', () => {
  const entries = [turnFail(5, 'upstream gateway returned 502 Bad Gateway')];
  const h = harness(rawSrc, { locale: 'zh', seedSeen: 0, entries });
  assert.ok(h.renderRow('S1'), 'leading row alert should be present for the unread failure');
  assert.equal(h.renderRow('S2'), null, 'an unrelated session has no unread failures');

  // Count how many times the shared counter reads the eventSource snapshot.
  // The initial compute already happened during renderRow above, so a burst of
  // 20 synchronous notifications must add exactly one recompute (not 20).
  let reads = 0;
  const eventSource = h.sessionStubOf('S1').eventSource;
  const originalSnapshot = eventSource.getSnapshot;
  eventSource.getSnapshot = () => {
    reads += 1;
    return originalSnapshot();
  };
  for (let i = 0; i < 20; i += 1) h.notifySession('S1');
  assert.equal(h.timeoutCalls.length, 1, 'twenty synchronous notifications must coalesce into one flush');
  h.runTimers();
  assert.equal(reads, 1, 'a burst must trigger one recompute, not one per notification');
  assert.ok(h.renderRow('S1'), 'the row alert survives a coalesced burst');
  assert.equal(h.renderRow('S2'), null, 'a burst in S1 must not light up S2');
});

test('a repeated failure is labelled "fix the cause" when auto rules are off, and "rule" only when on', () => {
  const off = harness(rawSrc, { locale: 'zh', seedSeen: 0, entries: opsFailures() });
  const offTree = off.render({ sessionId: 'S1' });
  const offText = textOf(offTree);
  assert.ok(offText.includes('重复出错，先修根因'), 'autoRules off should label repeats as needing a root-cause fix');
  assert.ok(!offText.includes('可注入规则避免'), 'autoRules off must not promise a rule that is never injected');
  assert.equal(off.prompts.length, 0);

  const on = harness(rawSrc, { locale: 'zh', seedSeen: 0, entries: opsFailures(), autoRules: true });
  const onText = textOf(on.render({ sessionId: 'S1' }));
  assert.ok(onText.includes('可注入规则避免'), 'autoRules on should label repeats as preventable by a rule');
  assert.ok(!onText.includes('重复出错，先修根因'), 'autoRules on must not show the autoRules-off label');
});

test('a fix marker inside a fenced code block does not resolve anything', () => {
  const entries = [];
  for (const s of [11, 12, 13]) entries.push(fail(s, 'error: INVALID_ARGUMENT glob: invalid type: string, expected a sequence'));
  entries.push({
    type: 'durable',
    event: {
      type: 'assistant/message',
      seq: 99,
      time: 4,
      data: { message: { role: 'assistant', content: [{ type: 'text', text: '示例：\n```\nERROR-MONITOR-FIXED seq=13\n```\n' }] } },
    },
  });
  const h = harness(rawSrc, { locale: 'zh', seedSeen: 0, entries });
  h.render({ sessionId: 'S1' });
  assert.equal(h.storage.get(PACKAGE + '.resolved.S1'), undefined, 'a marker quoted inside a code fence must not tick cards off');
});

test('the auto-resolved notice stays until dismissed and never expires on a timer', () => {
  const entries = [];
  for (const s of [11, 12, 13]) entries.push(fail(s, 'error: INVALID_ARGUMENT glob: invalid type: string, expected a sequence'));
  entries.push({
    type: 'durable',
    event: {
      type: 'assistant/message',
      seq: 99,
      time: 4,
      data: { message: { role: 'assistant', content: [{ type: 'text', text: '已修复并重跑验证。\n' + markerOf({ seq: 13 }, 'S1', 'testnonce') + '\n' }] } },
    },
  });
  const h = harness(nonceSrc, { locale: 'zh', seedSeen: 0, entries });
  h.render({ sessionId: 'S1' });
  assert.ok(h.storage.get(PACKAGE + '.resolved.S1'), 'trailing marker should auto-resolve the group');
  assert.ok(Number(h.storage.get(h.seenKey)) >= 13, 'auto-resolved failure should stop counting as new');
  assert.ok(h.timeoutCalls.every((call) => call.ms === 200), 'only the feed throttle may be scheduled; the notice must not arm a dismissal timer');

  const shown = h.renderWithTap({ sessionId: 'S1' });
  const banner = findAllByClass(shown.tree, 'emx-banner', [])[0];
  assert.ok(banner, 'auto-resolved notice missing after the marker was applied');
  assert.ok(textOf(banner).includes('张卡片已按模型的修复回报自动标为已解决'), 'unexpected notice text: ' + textOf(banner));
  assert.ok(h.timeoutCalls.every((call) => call.ms === 200), 'rendering the notice must not arm a dismissal timer');

  h.runTimers();
  const still = h.render({ sessionId: 'S1' });
  const stillBanner = findAllByClass(still, 'emx-banner', [])[0];
  assert.ok(stillBanner, 'notice disappeared without being dismissed');
  assert.ok(textOf(stillBanner).includes('自动标为已解决'));

  const dismiss = shown.handlers.find((n) => textOf(n) === '×');
  assert.ok(dismiss, 'dismiss control missing on the quiet notice');
  dismiss.props.onClick();
  h.runTimers();
  const gone = h.render({ sessionId: 'S1' });
  assert.equal(findAllByClass(gone, 'emx-banner', []).length, 0, 'dismissing the notice should hide it');
});

// --- module id and storage migration ----------------------------------------

test('the bundle registers under the package name, not the local scaffold id', () => {
  assert.equal(PACKAGE, '@alb233/dsh-error-monitor');
  const mod = vm.runInNewContext(
    rawSrc.replace(/window\.__ModuleLoader__\.load\(\{/, '({').replace(/\}\);\s*$/, '})'),
    {},
  );
  assert.equal(mod.id, '@alb233/dsh-error-monitor', 'factory registration id must equal the package name');
});

test('keys stored under the old scaffold id move to the package prefix on first load', () => {
  const old = '@dsh-local/view-ad2ab3ad-8a5c-4e88-a7bf-ee0bb5b23776';
  const seed = {
    [old + '.seen.S1']: '7',
    [old + '.seen.index']: '["S1"]',
    [old + '.resolved.S1']: '{"tool:1":1700000000000}',
    [old + '.autoRules.']: '1',
    [old + '.hideResolvedByDefault.']: '0',
    [old + '.seen.S2']: '3',
    'unrelated.key': 'keep',
  };
  const h = harness(rawSrc, { entries: [], seedSeen: null, seedStorage: seed });
  assert.equal(h.storage.get(PACKAGE + '.seen.S1'), '7', 'watermark not migrated');
  assert.equal(h.storage.get(PACKAGE + '.seen.index'), '["S1"]');
  assert.equal(h.storage.get(PACKAGE + '.resolved.S1'), '{"tool:1":1700000000000}');
  assert.equal(h.storage.get(PACKAGE + '.autoRules.'), '1', 'preference not migrated');
  assert.equal(h.storage.get(PACKAGE + '.hideResolvedByDefault.'), '0');
  assert.equal(h.storage.get(PACKAGE + '.seen.S2'), '3');
  for (const key of h.storage.keys()) assert.ok(!key.startsWith(old), 'legacy key left behind: ' + key);
  assert.equal(h.storage.get('unrelated.key'), 'keep', 'foreign keys are untouched');
});

test('migration keeps a value already written under the new prefix', () => {
  const old = '@dsh-local/view-ad2ab3ad-8a5c-4e88-a7bf-ee0bb5b23776';
  const h = harness(rawSrc, {
    entries: [],
    seedSeen: null,
    seedStorage: { [PACKAGE + '.seen.S1']: '9', [old + '.seen.S1']: '7', [old + '.autoRules.']: '1' },
  });
  assert.equal(h.storage.get(PACKAGE + '.seen.S1'), '9', 'newer value overwritten by stale legacy value');
  assert.equal(h.storage.get(PACKAGE + '.autoRules.'), '1', 'other legacy keys still migrate');
  assert.equal(h.storage.has(old + '.seen.S1'), false, 'stale legacy key should be removed');
});

test('a resolved card migrated from the old id stays folded and silent', () => {
  const old = '@dsh-local/view-ad2ab3ad-8a5c-4e88-a7bf-ee0bb5b23776';
  // Learn the real group key from a first run where the user clicks resolve.
  const learn = harness(rawSrc, { entries: opsFailures(), seedSeen: 0 });
  const first = learn.renderWithTap({ sessionId: 'S1' });
  assert.equal(findAllByClass(first.tree, 'emx-card', []).length, 1, 'three identical failures collapse into one card');
  const resolveBtn = first.handlers.find((n) => textOf(n).includes('标记已解决'));
  assert.ok(resolveBtn, 'resolve control missing');
  resolveBtn.props.onClick();
  const resolvedNow = JSON.parse(learn.storage.get(PACKAGE + '.resolved.S1'));
  assert.equal(Object.keys(resolvedNow).length, 1, 'one card resolved');
  const folded = learn.render({ sessionId: 'S1' });
  assert.equal(findAllByClass(folded, 'emx-card', []).length, 0, 'sanity: resolving removes the card from the main list');

  const h = harness(rawSrc, {
    entries: opsFailures(),
    seedSeen: null,
    seedStorage: {
      [old + '.seen.S1']: '3',
      [old + '.resolved.S1']: JSON.stringify(resolvedNow),
    },
  });
  const tree = h.render({ sessionId: 'S1' });
  assert.equal(findAllByClass(tree, 'emx-card', []).length, 0, 'the migrated resolved mark should still hide the card');
  assert.ok(findAllByClass(tree, 'emx-noteFold', []).length > 0, 'migrated resolved marks should still fold cards');
  assert.equal(findAllByClass(tree, 'emx-banner', []).length, 0, 'old errors must not light up as new after migration');
  assert.equal(h.storage.has(old + '.resolved.S1'), false, 'legacy resolved key should be removed');
  assert.equal(h.storage.get(PACKAGE + '.seen.S1'), '3', 'legacy watermark migrated');
  assert.equal(h.storage.has(old + '.seen.S1'), false, 'legacy watermark key removed');
});

test('a nonce-bound marker cannot tick off a card in another session', () => {
  const entries = [];
  for (const s of [11, 12, 13]) entries.push(fail(s, 'error: INVALID_ARGUMENT glob: invalid type: string, expected a sequence'));
  entries.push({
    type: 'durable',
    event: {
      type: 'assistant/message',
      seq: 99,
      time: 4,
      data: { message: { role: 'assistant', content: [{ type: 'text', text: '已修复。\n' + markerOf({ seq: 13 }, 'S2', 'testnonce') + '\n' }] } },
    },
  });
  const h = harness(nonceSrc, { locale: 'zh', seedSeen: 0, entries });
  h.render({ sessionId: 'S1' });
  assert.equal(h.storage.has(PACKAGE + '.resolved.S1'), false, 'S1 must not be resolved by an S2 marker');
  h.render({ sessionId: 'S2' });
  assert.ok(h.storage.has(PACKAGE + '.resolved.S2'), 'S2 marker should resolve its own group');
});
