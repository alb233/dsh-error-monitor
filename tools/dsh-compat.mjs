/**
 * DSH version and slot-contract helpers shared by release.mjs and the smoke tests.
 * Pure local inspection: no absolute machine path is baked into the plugin.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/** Parse a semver-ish version (prerelease supported) into comparable parts. */
export function parseVersion(raw) {
  const m = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?/.exec(String(raw || '').trim());
  if (!m) return null;
  const pre = m[4] ? m[4].split('.') : [];
  return { major: Number(m[1]), minor: Number(m[2]), patch: Number(m[3]), pre };
}

function comparePre(a, b) {
  if (a.length === 0 && b.length === 0) return 0;
  if (a.length === 0) return 1; // release > prerelease
  if (b.length === 0) return -1;
  const n = Math.max(a.length, b.length);
  for (let i = 0; i < n; i += 1) {
    const x = a[i];
    const y = b[i];
    if (x === undefined) return -1;
    if (y === undefined) return 1;
    if (x === y) continue;
    const xn = /^\d+$/.test(x);
    const yn = /^\d+$/.test(y);
    if (xn && yn) return Number(x) - Number(y);
    if (xn) return -1; // numeric identifiers sort before alphanumeric
    if (yn) return 1;
    return x < y ? -1 : 1;
  }
  return 0;
}

export function compareVersions(a, b) {
  const left = parseVersion(a);
  const right = parseVersion(b);
  if (!left || !right) return null;
  for (const key of ['major', 'minor', 'patch']) {
    if (left[key] !== right[key]) return left[key] - right[key];
  }
  return comparePre(left.pre, right.pre);
}

/** Evaluates simple npm ranges: space-separated comparators, || alternatives, ^ and ~. */
export function satisfiesRange(version, range) {
  const parsed = parseVersion(version);
  const expr = String(range || '').trim();
  if (!parsed || expr === '' || expr === '*') return true;
  for (const branch of expr.split('||')) {
    const parts = branch.trim().split(/\s+/);
    let ok = true;
    for (const token of parts) {
      let op = '=';
      let rest = token;
      const prefixed = /^(\^|~|>=|<=|>|<|=)(.+)$/.exec(token);
      if (prefixed) {
        op = prefixed[1];
        rest = prefixed[2];
      } else if (/^\d+\.\d+\.x$/i.test(rest) || /^\d+\.x$/i.test(rest) || /^\d+\.x\.x$/i.test(rest)) {
        op = '^';
      }
      const base = parseVersion(rest);
      if (!base) continue;
      let cmp;
      if (op === '^') {
        const upper = base.major > 0
          ? (base.major + 1) + '.0.0-0'
          : base.minor > 0
            ? '0.' + (base.minor + 1) + '.0-0'
            : '0.0.' + (base.patch + 1) + '-0';
        cmp = compareVersions(version, rest) >= 0 && compareVersions(version, upper) < 0;
      } else if (op === '~') {
        const upper = base.major + '.' + (base.minor + 1) + '.0-0';
        cmp = compareVersions(version, rest) >= 0 && compareVersions(version, upper) < 0;
      } else {
        const raw = compareVersions(version, rest);
        cmp = op === '>=' ? raw >= 0 : op === '<=' ? raw <= 0 : op === '>' ? raw > 0 : op === '<' ? raw < 0 : raw === 0;
      }
      if (!cmp) {
        ok = false;
        break;
      }
    }
    if (ok) return true;
  }
  return false;
}

/** Reads the gitignored local config if present; never fails on missing/private data. */
export function readLocalConfig(root) {
  try {
    const file = path.join(root, 'release.local.json');
    if (!fs.existsSync(file)) return {};
    return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
  } catch {
    return {};
  }
}

function readPackageVersion(dir) {
  if (!dir) return null;
  const file = path.join(dir, 'package.json');
  try {
    const pkg = JSON.parse(fs.readFileSync(file, 'utf8'));
    return typeof pkg.version === 'string' ? pkg.version : null;
  } catch {
    return null;
  }
}

/** Locates a DSH runtime checkout without hardcoding any user or machine path. */
export function findDshCheckout(root = process.cwd()) {
  const cfg = readLocalConfig(root);
  const candidates = [
    process.env.DSH_DIR,
    process.env.DSH_RUNTIME_DIR,
    process.env.DSH_CHECKOUT,
    cfg.dshDir,
    cfg.dshRuntimeDir,
  ].filter((p) => typeof p === 'string' && p !== '');

  // Walk upward from cwd and repo root for a DSH runtime directory.
  for (const start of [root, process.cwd()]) {
    let dir = path.resolve(start);
    for (let i = 0; i < 6; i += 1) {
      candidates.push(path.join(dir, 'resources', 'app', 'dsh'));
      const parent = path.dirname(dir);
      if (parent === dir) break;
      dir = parent;
    }
  }

  // Common local install roots (home + standard program directories).
  const appRoots = [
    path.join(os.homedir(), '.dsh'),
    process.env.LOCALAPPDATA,
    process.env.PROGRAMFILES,
    process.env['PROGRAMFILES(X86)'],
    '/Applications',
  ].filter(Boolean);
  for (const appRoot of appRoots) {
    if (!fs.existsSync(appRoot)) continue;
    candidates.push(path.join(appRoot, 'dsh'));
    candidates.push(path.join(appRoot, 'resources', 'app', 'dsh'));
    try {
      for (const name of fs.readdirSync(appRoot)) {
        candidates.push(path.join(appRoot, name, 'resources', 'app', 'dsh'));
      }
    } catch {
      /* unreadable */
    }
  }

  for (const dir of candidates) {
    const abs = path.resolve(dir);
    const version = readPackageVersion(abs) || readPackageVersion(path.join(abs, 'node_modules', '@deepseek-ai', 'dsh'));
    if (version && fs.existsSync(path.join(abs, 'package.json'))) return { dir: abs, version };
  }
  return null;
}
