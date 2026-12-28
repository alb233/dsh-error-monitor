#!/usr/bin/env node
/**
 * One-command release for @alb233/dsh-error-monitor.
 *
 *   node scripts/release.mjs                        # release the version in package.json as-is
 *   node scripts/release.mjs --bump patch --yes     # bump first (patch | minor | major), no prompt
 *   node scripts/release.mjs --dry-run              # print what would happen, touch nothing
 *   node scripts/release.mjs --sync-only             # check DSH compatibility and sync the local profile
 *   node scripts/release.mjs --sync-only --pnpm      # same, but install into the profile via pnpm add
 *
 * This repository is the source of truth: client.js and README.md are published
 * from here and are never copied from an installed plugin directory. The version
 * only changes when --bump asks for it; without it the current package.json
 * version is released, and the preflight stops if npm already has that version.
 *
 * The script never rewrites history: it commits, pushes a fast-forward and
 * publishes. Anything it cannot prove — clean tree, in sync with origin, version still
 * free upstream — stops it before the first irreversible step.
 *
 * Network notes: this machine cannot reach github.com directly, so a failed fetch
 * retries through a local proxy port before giving up; a registry that lags behind
 * publish is a warning, not a failure.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import readline from 'node:readline/promises';
import os from 'node:os';
import { PRIVACY, scanFiles } from '../tools/privacy-scan.mjs';
import { findDshCheckout, readLocalConfig, satisfiesRange } from '../tools/dsh-compat.mjs';

const REGISTRY = 'https://registry.npmjs.org';
const PKG = '@alb233/dsh-error-monitor';
/** Local ports that are commonly an HTTP proxy on a Windows dev box. */
const PROXIES = [
  'http://127.0.0.1:10808',
  'http://127.0.0.1:7890',
  'http://127.0.0.1:7897',
  'http://127.0.0.1:10809',
  'http://127.0.0.1:1080',
  'http://127.0.0.1:8888',
];
/** The registry can take a minute or two to expose a fresh version. */
const REGISTRY_WAIT_MS = 180_000;

/** Every file npm would put in the tarball, plus package.json itself. */
function publishFiles() {
  const out = new Set();
  const add = (p) => {
    if (!fs.existsSync(p) || fs.lstatSync(p).isSymbolicLink()) return;
    if (fs.statSync(p).isFile()) out.add(p);
  };
  const walk = (p) => {
    if (!fs.existsSync(p) || fs.lstatSync(p).isSymbolicLink()) return;
    if (fs.statSync(p).isFile()) {
      add(p);
      return;
    }
    for (const name of fs.readdirSync(p)) walk(path.join(p, name));
  };
  for (const entry of pkg.files || []) {
    if (entry.includes('*')) {
      const dir = path.dirname(entry);
      const pattern = new RegExp('^' + path.basename(entry).replace(/[.+^$()|[\]\\]/g, '\\$&').replace(/\*/g, '.*') + '$');
      if (fs.existsSync(dir)) for (const name of fs.readdirSync(dir)) if (pattern.test(name)) add(path.join(dir, name));
    } else {
      walk(entry);
    }
  }
  add('package.json');
  return out;
}

/** Refuse to publish anything that names this machine, its user, or a secret. */
function privacyGate() {
  const files = publishFiles();
  const tracked = execFileSync('git', ['ls-files', '-z'], { encoding: 'utf8' })
    .split('\0')
    .filter(Boolean)
    .map((f) => path.resolve(f));
  const hits = scanFiles(Array.from(new Set([...[...files].map((f) => path.resolve(f)), ...tracked])), PRIVACY);
  if (hits.length === 0) {
    console.log('privacy   ' + files.size + ' publishable + ' + tracked.length + ' tracked file(s) clean');
    return;
  }
  const report = hits.slice(0, 20).join('\n  ');
  if (dryRun) {
    warn('privacy scan found ' + hits.length + ' hit(s) (a real run would stop):\n  ' + report);
    return;
  }
  die(
    'privacy scan found ' + hits.length + ' hit(s) in files that would be published:\n  ' +
      report +
      '\nRemove them before releasing.',
  );
}

const argv = process.argv.slice(2);
const flag = (name) => argv.includes('--' + name);
const opt = (name, fallback) => {
  const i = argv.indexOf('--' + name);
  return i >= 0 && i + 1 < argv.length ? argv[i + 1] : fallback;
};

const dryRun = flag('dry-run');
const yes = flag('yes');
const bump = opt('bump', 'none');
const syncOnly = flag('sync-only');
const usePnpm = flag('pnpm');
const NPM = process.platform === 'win32' ? 'npm.cmd' : 'npm';
const npmWin = (cmd) => cmd === NPM && process.platform === 'win32';
const startedAt = Date.now();

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const warn = (text) => console.warn('NOTE: ' + text);
const die = (text) => {
  console.error('\nSTOP: ' + text);
  process.exit(1);
};

/** Run a command and fail the release when it does. */
const run = (cmd, args, opts = {}) => {
  if (dryRun && opts.mutating) {
    console.log('   [dry] ' + cmd + ' ' + args.join(' '));
    return '';
  }
  try {
    return execFileSync(npmWin(cmd) ? [cmd].concat(args).join(' ') : cmd, npmWin(cmd) ? [] : args, {
      stdio: opts.quiet ? 'pipe' : 'inherit',
      encoding: 'utf8',
      shell: npmWin(cmd),
    });
  } catch {
    die(cmd + ' ' + args.join(' ') + ' failed' + (opts.hint ? ' — ' + opts.hint : ''));
  }
};

/** Run a command whose failure is handled by the caller; returns undefined on failure. */
const tryRun = (cmd, args) => {
  try {
    return execFileSync(npmWin(cmd) ? [cmd].concat(args).join(' ') : cmd, npmWin(cmd) ? [] : args, {
      stdio: 'pipe',
      encoding: 'utf8',
      shell: npmWin(cmd),
    });
  } catch {
    return undefined;
  }
};

const portOpen = (target) =>
  new Promise((resolve) => {
    const { hostname, port } = new URL(target);
    const socket = net.connect({ host: hostname, port: Number(port) });
    const done = (ok) => {
      socket.destroy();
      resolve(ok);
    };
    socket.setTimeout(1500);
    socket.once('connect', () => done(true));
    socket.once('timeout', () => done(false));
    socket.once('error', () => done(false));
  });

/**
 * Fetch origin, and when the network refuses, retry through the first local proxy
 * that answers. The proxy is remembered in this repository's .git/config, so the
 * next release starts there directly.
 */
async function ensureOrigin() {
  if (tryRun('git', ['fetch', '--quiet', 'origin']) !== undefined) return;
  if (dryRun) {
    warn('origin is unreachable; a real run would retry through a local proxy');
    return;
  }
  for (const proxy of PROXIES) {
    if (!(await portOpen(proxy))) continue;
    tryRun('git', ['config', '--local', 'http.proxy', proxy]);
    if (tryRun('git', ['fetch', '--quiet', 'origin']) !== undefined) {
      warn('origin reached through ' + proxy + ' (saved for this repository)');
      return;
    }
  }
  die('cannot reach origin. Set a proxy for git, then retry:\n  git config --local http.proxy http://127.0.0.1:<port>');
}

/** Registry metadata with a few retries; undefined when the registry stays unreachable. */
async function registryInfo() {
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    try {
      const response = await fetch(REGISTRY + '/' + PKG.replace('/', '%2f'), {
        headers: { 'cache-control': 'no-cache' },
        signal: AbortSignal.timeout(15000),
      });
      if (response.ok) return await response.json();
    } catch {
      /* retried below */
    }
    if (attempt < 3) await sleep(2000);
  }
  return undefined;
}

/** Pushes are the one step that meets a flaky network; give them a few tries. */
async function pushWithRetry(attempts = 3) {
  if (dryRun) {
    console.log('   [dry] git push origin HEAD:main');
    return;
  }
  for (let i = 1; i <= attempts; i += 1) {
    if (i > 1) console.log('   retry ' + i + '/' + attempts);
    if (tryRun('git', ['push', 'origin', 'HEAD:main']) !== undefined) {
      const local = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
      if (tryRun('git', ['fetch', '--quiet', 'origin']) === undefined) {
        warn('pushed, but could not re-read origin/main to verify');
        return;
      }
      const remote = execFileSync('git', ['rev-parse', 'origin/main'], { encoding: 'utf8' }).trim();
      if (local === remote) return;
    }
    await sleep(2000);
  }
  die('push never reached origin/main; the commit stays local — push it later with: git push origin HEAD:main');
}

if (argv.includes('--bump') && !['patch', 'minor', 'major'].includes(bump)) {
  die('--bump expects patch, minor or major (got ' + (bump === 'none' ? 'nothing' : bump) + ')');
}
if (argv.includes('--readme')) {
  die('--readme is gone: README.md is published from this repository, never copied from an installed plugin');
}
if (argv.includes('--message')) {
  die('--message is gone: commit your source changes first; the release only commits its own version bump');
}

const root = execFileSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8' }).trim();
process.chdir(root);
const pkg = JSON.parse(fs.readFileSync('package.json', 'utf8'));
if (pkg.name !== PKG) die('package.json is ' + pkg.name + ', expected ' + PKG);

/* Where the plugin is installed on this machine is machine-specific — never commit it. */
const configured = readLocalConfig(root).pluginDir || '';
const pluginDir = opt('plugin', process.env.DSH_ERROR_MONITOR_PLUGIN || configured);

/** Checks the local DSH version against engines.dsh before touching the profile. */
function checkLocalDsh() {
  const found = findDshCheckout(root);
  const range = pkg.engines && pkg.engines.dsh;
  if (!found) {
    warn('local DSH checkout not found; skipping version compatibility check');
    return null;
  }
  console.log('local dsh  ' + found.version + ' (engines.dsh ' + (range || 'unset') + ')');
  if (range && !satisfiesRange(found.version, range)) {
    const msg = 'local DSH ' + found.version + ' does not satisfy engines.dsh ' + range;
    if (dryRun) warn(msg + ' (a real run would stop)');
    else die(msg + '; upgrade DSH or update engines.dsh before releasing');
  }
  return found;
}

/** Finds the DSH profile whose package.json pins installed plugins. */
function findProfile() {
  // DSH_PROFILE may be a directory or just the profile name (e.g. "desktop").
  const explicit = opt('profile', process.env.DSH_PROFILE || '');
  if (explicit) {
    const candidates = [path.resolve(explicit)];
    if (!path.isAbsolute(explicit)) {
      candidates.push(path.join(os.homedir(), '.dsh', 'profiles', explicit));
    }
    for (const dir of candidates) if (fs.existsSync(path.join(dir, 'package.json'))) return dir;
  }
  if (pluginDir) {
    let dir = path.resolve(pluginDir);
    for (let i = 0; i < 6; i += 1) {
      try {
        const content = fs.readFileSync(path.join(dir, 'package.json'), 'utf8').replace(/^\uFEFF/, '');
        const json = JSON.parse(content);
        if (json.dsh && json.dsh.profile) return dir;
      } catch {
        /* keep climbing */
      }
      const parent = path.dirname(dir);
      if (parent === dir) break;
      dir = parent;
    }
  }
  const profilesDir = process.env.DSH_PROFILES_DIR || path.join(os.homedir(), '.dsh', 'profiles');
  if (fs.existsSync(profilesDir)) {
    for (const name of fs.readdirSync(profilesDir).sort()) {
      const dir = path.join(profilesDir, name);
      if (fs.existsSync(path.join(dir, 'package.json'))) return dir;
    }
  }
  return null;
}

/**
 * Keeps the local profile pinned to the released version and its installed copy
 * in sync with every published file — the installed copy is never a source.
 */
function syncInstalledProfile(version, published) {
  const profile = findProfile();
  if (!profile) {
    warn('no DSH profile directory found; skipped profile sync');
    return;
  }
  const pkgFile = path.join(profile, 'package.json');
  let profilePkg;
  try {
    profilePkg = JSON.parse(fs.readFileSync(pkgFile, 'utf8').replace(/^\uFEFF/, ''));
  } catch {
    warn('cannot read ' + pkgFile + '; skipped profile sync');
    return;
  }
  const installed = path.join(profile, 'node_modules', ...PKG.split('/'));
  if (!published) {
    warn(version + ' is not on npm yet; leaving the profile pin unchanged');
  } else if (usePnpm) {
    if (dryRun) {
      console.log('   [dry] (cd ' + profile + ' && pnpm add ' + PKG + '@' + version + ')');
    } else {
      try {
        execFileSync('pnpm', ['add', PKG + '@' + version], { cwd: profile, stdio: 'inherit' });
      } catch {
        die('pnpm add failed in ' + profile + '; sync the profile manually');
      }
    }
  } else {
    const deps = profilePkg.dependencies || {};
    if (deps[PKG] !== version) {
      if (dryRun) console.log('   [dry] pin ' + PKG + '@' + version + ' in ' + pkgFile);
      else {
        deps[PKG] = version;
        profilePkg.dependencies = deps;
        fs.writeFileSync(pkgFile, JSON.stringify(profilePkg, null, 2) + '\n');
      }
      console.log('   pinned ' + PKG + '@' + version + ' in profile ' + path.basename(profile));
    } else {
      console.log('   profile ' + path.basename(profile) + ' already pins ' + version);
    }
  }

  if (!fs.existsSync(installed)) {
    warn('installed directory not found (' + installed + '); skipped file sync');
    return;
  }
  const installedName = (() => {
    try {
      return JSON.parse(fs.readFileSync(path.join(installed, 'package.json'), 'utf8')).name || '';
    } catch {
      return '';
    }
  })();
  if (installedName !== PKG) {
    warn('installed copy is ' + (installedName || 'not a package') + ', not ' + PKG + '; skipped file sync');
    return;
  }
  const files = Array.from(publishFiles());
  if (dryRun) {
    console.log('   [dry] sync ' + files.length + ' published file(s) -> ' + installed);
  } else {
    for (const rel of files) {
      const dst = path.join(installed, rel);
      fs.mkdirSync(path.dirname(dst), { recursive: true });
      fs.copyFileSync(rel, dst);
    }
    console.log('   synced ' + files.length + ' published file(s) -> ' + installed);
  }
  console.log('   fully quit and restart DSH to load ' + version);
}

const [major, minor, patch] = pkg.version.split('.').map(Number);
const next =
  bump === 'major'
    ? major + 1 + '.0.0'
    : bump === 'minor'
      ? major + '.' + (minor + 1) + '.0'
      : bump === 'patch'
        ? major + '.' + minor + '.' + (patch + 1)
        : pkg.version;

console.log('repo      ' + root);
console.log('package   ' + PKG);
console.log('version   ' + (bump === 'none' ? pkg.version + ' (as in package.json; pass --bump to change it)' : pkg.version + ' -> ' + next + ' (' + bump + ')'));
console.log('sources   client.js and README.md are published as they are in the repo');
console.log('');

/* --sync-only is the local post-release step: check compatibility + sync profile -- */
if (syncOnly) {
  privacyGate();
  checkLocalDsh();
  const infoSync = await registryInfo();
  const published = Boolean(infoSync && infoSync.versions && infoSync.versions[next]);
  if (!published) warn(next + ' is not listed on npm yet; skipping the dependency pin');
  syncInstalledProfile(next, published);
  console.log('\nSYNC DONE  ' + PKG + '@' + next);
  process.exit(0);
}

/* ---- preflight: nothing that would make the push or the publish fail ---- */

const dirty = execFileSync('git', ['status', '--porcelain'], { encoding: 'utf8' }).trim();
if (dirty !== '') {
  const lines = dirty.split('\n').map((line) => line.trim()).filter(Boolean);
  if (dryRun) warn('uncommitted changes would stop a real run (commit them first):\n' + lines.join('\n'));
  else die('working tree is not clean; commit these changes first:\n' + lines.join('\n'));
}

await ensureOrigin();
privacyGate();
checkLocalDsh();
const head = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
const upstream = execFileSync('git', ['rev-parse', 'origin/main'], { encoding: 'utf8' }).trim();
if (head !== upstream) die('local main is not origin/main; run git pull --ff-only first');

const npmUser = tryRun(NPM, ['whoami', '--registry', REGISTRY]);
if (npmUser === undefined || npmUser.trim() === '') {
  die('npm is not logged in for ' + REGISTRY + '; run: npm login --registry ' + REGISTRY);
}
console.log('npm user  ' + npmUser.trim());

const ghReady = tryRun('gh', ['auth', 'status']) !== undefined;
if (!ghReady) warn('gh is not available; the GitHub release will be skipped (tag and npm still go out)');

const info = await registryInfo();
if (info === undefined) die('cannot read ' + REGISTRY + ' — check the network and retry');
if (info.versions && info.versions[next]) {
  die('version ' + next + ' already exists on npm; bump the version first (--bump patch | minor | major)');
}

if (!yes && !dryRun) {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const answer = await rl.question('Proceed with ' + next + '? [y/N] ');
  rl.close();
  if (!/^y(es)?$/i.test(answer.trim())) die('cancelled');
}

/* ---- the release itself ---- */
console.log('\n1/7 ' + (bump === 'none' ? 'keeping the version from package.json' : 'bumping the version'));
if (bump === 'none') {
  console.log('   ' + next + ' (unchanged)');
} else if (dryRun) {
  console.log('   [dry] write package.json version ' + next + ' and commit "' + next + ': release"');
} else {
  pkg.version = next;
  fs.writeFileSync('package.json', JSON.stringify(pkg, null, 2) + '\n');
  run('git', ['add', 'package.json'], { mutating: true });
  run('git', ['commit', '-m', next + ': release'], { mutating: true });
}

console.log('2/7 verifying the committed release sources');
if (dryRun) {
  console.log('   [dry] would check that the release commit sits directly on origin/main');
} else {
  const headNow = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  const base = bump === 'none' ? headNow : execFileSync('git', ['rev-parse', 'HEAD^'], { encoding: 'utf8' }).trim();
  if (base !== upstream) die('HEAD moved during the release; origin/main is still ' + upstream);
  if (execFileSync('git', ['status', '--porcelain'], { encoding: 'utf8' }).trim() !== '') die('working tree is no longer clean');
}
console.log('   client.js and README.md are the committed repo files, as privacyGate scanned them');

console.log('3/7 pushing to origin/main');
await pushWithRetry();

/* The GitHub release follows the tag, so the repository and the release never drift. */
const readmeNotes = (version) => {
  try {
    const md = fs.readFileSync('README.md', 'utf8');
    const i = md.indexOf('### ' + version);
    if (i < 0) return version;
    const j = md.indexOf('\n### ', i + 4);
    const body = md.slice(i, j < 0 ? undefined : j).split('\n').slice(2).join('\n').trim();
    return body === '' ? version : body;
  } catch {
    return version;
  }
};
/**
 * `gh release create` meets the same flaky network as push; give it a few tries.
 * Verifies with `gh release view` in case gh created it but still exited non-zero.
 */
async function createReleaseWithRetry(tag, notes, attempts = 3) {
  if (!ghReady) return;
  let lastErr = '';
  for (let i = 1; i <= attempts; i += 1) {
    if (i > 1) console.log('   retry ' + i + '/' + attempts);
    try {
      execFileSync('gh', ['release', 'create', tag, '--title', tag, '--notes', notes], {
        stdio: 'pipe',
        encoding: 'utf8',
      });
      return;
    } catch (e) {
      lastErr = String((e && e.stderr) || (e && e.message) || '').trim().split('\n')[0];
    }
    if (tryRun('gh', ['release', 'view', tag]) !== undefined) {
      console.log('   release ' + tag + ' already exists — treated as created');
      return;
    }
    await sleep(2000);
  }
  warn(
    'GitHub release not created after ' + attempts + ' attempts' +
      (lastErr ? ' (last error: ' + lastErr + ')' : '') +
      '; retry later with: gh release create ' + tag
  );
}

const tag = next; // existing tags in this repo are bare versions
const notes = readmeNotes(next);
console.log('\n4/7 tagging ' + tag + ' and creating the GitHub release');
if (flag('no-release')) {
  console.log('   skipped (--no-release)');
} else if (dryRun) {
  console.log('   [dry] git tag -a ' + tag + ' && git push origin ' + tag);
  console.log('   [dry] gh release create ' + tag + ' --notes <README ' + next + ' section>');
} else {
  if (execFileSync('git', ['tag', '-l', tag], { encoding: 'utf8' }).trim() === '') {
    run('git', ['tag', '-a', tag, '-m', tag], { mutating: true });
  } else {
    console.log('   tag ' + tag + ' already exists');
  }
  if (tryRun('git', ['push', 'origin', tag]) === undefined) {
    warn('tag not pushed; retry later with: git push origin ' + tag);
  }
  await createReleaseWithRetry(tag, notes);
}

if (flag('no-publish')) {
  console.log('\n5/7 publishing skipped (--no-publish)');
} else {
  console.log('\n5/7 publishing to npm');
  run(NPM, ['publish', '--registry', REGISTRY], {
    mutating: true,
    hint: 'check npm auth with: npm whoami --registry ' + REGISTRY,
  });
  if (!dryRun) {
    console.log('   waiting up to ' + REGISTRY_WAIT_MS / 1000 + 's for the registry to expose ' + next + ' ...');
    const deadline = Date.now() + REGISTRY_WAIT_MS;
    let listed = false;
    while (Date.now() < deadline) {
      await sleep(3000);
      const latest = await registryInfo();
      if (latest !== undefined && latest.versions && latest.versions[next]) {
        listed = true;
        console.log('   registry has ' + next + ' (latest: ' + latest['dist-tags'].latest + ')');
        break;
      }
    }
    if (!listed) {
      /* The tarball was accepted; only the public index lags. Never bury that. */
      warn('published, but the registry index has not exposed ' + next + ' after ' + REGISTRY_WAIT_MS / 1000 + 's');
      warn('do not republish: check npm view ' + PKG + ' version --registry ' + REGISTRY);
    }
  }
}

/* The installed copy is a consumer of the release, never a source for it. */
console.log('\n6/7 syncing the installed profile and plugin copy (optional)');
syncInstalledProfile(next, !flag('no-publish') && !dryRun);

console.log(
  dryRun
    ? '\nDRY RUN — nothing was copied, committed, pushed or published'
    : '\nDONE  ' + PKG + '@' + next + '  (' + Math.round((Date.now() - startedAt) / 1000) + 's)',
);
console.log('install: dsh plugin add ' + PKG + '@' + next + '   (desktop: fully quit and restart DSH)');
