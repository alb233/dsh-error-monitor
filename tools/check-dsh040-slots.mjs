/**
 * DSH 0.4 slot-contract smoke test.
 *
 * Checks that the seats and hooks this plugin relies on still exist in the local
 * DSH runtime (or in the pinned 0.4.0-rc.1 contract snapshot when no checkout is
 * available), and that the plugin only injects known slot names.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { findDshCheckout, satisfiesRange } from './dsh-compat.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const client = fs.readFileSync(path.join(root, 'client.js'), 'utf8');

/** Contract observed on DSH 0.4.0-rc.1 (used only when no checkout is present). */
const CONTRACT_040 = {
  version: '0.4.0-rc.1',
  slots: {
    'conversation.view': { kind: 'list', scope: 'session', useSessionStatus: true },
    'sidebar.session.row.leading': { kind: 'list', scope: 'root', useSessionStatus: true },
    'sidebar.session.row.trailing': { kind: 'list', scope: 'root', useSessionStatus: true },
  },
  sessionsUsing: true,
};

function readCatalog(dir) {
  const file = path.join(dir, 'node_modules', '@deepseek-ai', 'dsh-cordis-client-runner', 'src', 'client', 'slot-catalog.ts');
  if (!fs.existsSync(file)) return null;
  const text = fs.readFileSync(file, 'utf8');
  const entries = new Map();
  const re = /\{\s*\n\s*key:\s*'([^']+)'/g;
  let m;
  while ((m = re.exec(text)) !== null) {
    const start = m.index;
    const next = text.indexOf('\n  {\n    key:', start + 1);
    const block = text.slice(start, next < 0 ? start + 6000 : next);
    const kind = /\bkind:\s*'([^']+)'/.exec(block);
    const scope = /\bscope:\s*'([^']+)'/.exec(block);
    entries.set(m[1], {
      kind: kind ? kind[1] : '',
      scope: scope ? scope[1] : '',
      useSessionStatus: block.includes("'useSessionStatus: UseSessionStatus'"),
    });
  }
  return entries.size > 0 ? entries : null;
}

function hasSessionsUsing(dir) {
  const readme = path.join(dir, 'node_modules', '@deepseek-ai', 'dsh-api-session-controller', 'README.md');
  if (!fs.existsSync(readme)) return false;
  return fs.readFileSync(readme, 'utf8').includes('sessions.using(');
}

const checkout = findDshCheckout(root);
let observed = null;
let source;
if (checkout) {
  const entries = readCatalog(checkout.dir);
  if (entries) {
    observed = {
      version: checkout.version,
      slots: entries,
      sessionsUsing: hasSessionsUsing(checkout.dir),
    };
    source = 'local DSH ' + checkout.version + ' slot catalog';
  } else {
    source = 'pinned 0.4.0-rc.1 snapshot (slot catalog not found)';
  }
} else {
  source = 'pinned 0.4.0-rc.1 snapshot (no local DSH checkout)';
}

// The pinned snapshot is a contract declaration, not a runtime observation:
// never assert it against itself (that would pass even if DSH broke the slots).
assert.ok(
  satisfiesRange(CONTRACT_040.version, pkg.engines.dsh),
  'engines.dsh ' + pkg.engines.dsh + ' does not cover the pinned ' + CONTRACT_040.version + ' contract',
);
if (observed) {
  assert.ok(
    satisfiesRange(observed.version, pkg.engines.dsh),
    'DSH ' + observed.version + ' does not satisfy engines.dsh ' + pkg.engines.dsh,
  );
}

for (const [key, expected] of Object.entries(CONTRACT_040.slots)) {
  if (!observed) continue;
  const actual = observed.slots.get(key);
  assert.ok(actual, 'missing slot contract: ' + key);
  assert.equal(actual.kind, expected.kind, key + ' kind changed');
  assert.equal(actual.scope, expected.scope, key + ' scope changed');
  if (expected.useSessionStatus) {
    assert.ok(actual.useSessionStatus, key + ' no longer exposes useSessionStatus');
  }
}
if (observed) assert.ok(observed.sessionsUsing, 'sessions.using() contract is missing');

const injected = Array.from(client.matchAll(/slots\.inject\('([^']+)'/g), (m) => m[1]);
assert.ok(injected.length > 0, 'client.js injects no slots');
for (const key of injected) {
  assert.ok(key in CONTRACT_040.slots, 'client.js injects an unverified slot: ' + key);
  if (observed) assert.ok(observed.slots.has(key), 'client.js injects a slot absent from ' + source + ': ' + key);
}

console.log(
  (observed ? 'DSH slot contract OK' : 'DSH slot contract (snapshot only; runtime check skipped)') +
    ' (' + source + '): ' +
    Object.keys(CONTRACT_040.slots).length + ' slots, sessions.using, ' +
    injected.length + ' injections, engines.dsh ' + pkg.engines.dsh,
);
