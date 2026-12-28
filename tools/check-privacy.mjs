/**
 * Privacy regression check: no real user identity may appear in tracked plugin files.
 * Uses the same policy as scripts/release.mjs so local code and npm tarballs agree.
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { PRIVACY, scanFiles, scanLine } from './privacy-scan.mjs';

const root = execFileSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8' }).trim();
const tracked = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', '-z'], { cwd: root, encoding: 'utf8' })
  .split('\0')
  .filter(Boolean);

// The detector itself must be live, not silently disabled.
assert.ok(scanLine(['C:', 'Users', 'someone', 'file.txt'].join('\\')).length > 0, 'privacy detector is inactive');
assert.ok(scanLine(['', 'Users', 'someone', 'file.txt'].join('/')).length > 0, 'macOS home detector is inactive');
assert.ok(scanLine('token=ghp_' + 'A'.repeat(36)).some((h) => h.includes('GitHub token')));
assert.ok(scanLine(['203', '0', '113', '42'].join('.')).some((h) => h.includes('IP address')));
assert.equal(scanLine('connect ECONNREFUSED 127.0.0.1:3000').length, 0, 'loopback must be allowed');
assert.ok(
  scanLine(['203', '0', '113', '42'].join('.') + ' and ' + ['198', '51', '100', '7'].join('.')).filter((h) => h.includes('IP address')).length === 2,
  'privacy detector must catch every occurrence on a line',
);

const localConfig = tracked.find((f) => f === 'release.local.json' || f.endsWith('/release.local.json'));
assert.equal(localConfig, undefined, 'release.local.json must stay gitignored');

const files = tracked.map((f) => root + '/' + f);
const hits = scanFiles(files, PRIVACY);
assert.deepEqual(hits, [], 'personal information found in tracked files:\n  ' + hits.slice(0, 20).join('\n  '));

console.log('privacy OK: ' + files.length + ' tracked file(s), ' + PRIVACY.length + ' rules, 0 hits');
