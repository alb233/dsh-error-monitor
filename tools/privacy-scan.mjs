/**
 * Shared privacy policy for release.mjs and tools/check-privacy.mjs.
 *
 * Nothing published or committed by this plugin may carry a machine identity:
 * home paths, profile paths, host names, OS user names, keys, or real emails.
 * Rules are generic; current-machine identity values are added at runtime only.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const BINARY = /\.(png|jpe?g|gif|webp|ico|mp4|mov|zip|tgz|gz|woff2?|ttf|pdf)$/i;
export const ALLOWED_EMAILS = /@users\.noreply\.github\.com$|@example\.(com|org)$/i;

const BASE = [
  { re: /[A-Za-z]:\\Users\\[^\\\s"']+/i, why: 'Windows home path' },
  { re: /[A-Za-z]:\/Users\/[^/\s"']+/i, why: 'Windows home path (slash)' },
  { re: /\/Users\/[A-Za-z0-9._-]+\//, why: 'macOS home path' },
  { re: /\/home\/[A-Za-z0-9._-]+\//, why: 'Linux home path' },
  { re: /\.dsh-created-plugins[\\/]/, why: 'local DSH plugin directory' },
  { re: /\.dsh[\\/]profiles[\\/]/, why: 'local DSH profile directory' },
  { re: /AppData[\\/]/i, why: 'Windows AppData path' },
  { re: /\\\\[^\\\s"']+\\Users\\/i, why: 'UNC home path' },
  { re: /npm_[A-Za-z0-9]{36}/, why: 'npm token' },
  { re: /ghp_[A-Za-z0-9]{36}/, why: 'GitHub token' },
  { re: /github_pat_[A-Za-z0-9_]{20,}/, why: 'GitHub token' },
  { re: /sk-[A-Za-z0-9]{20,}/, why: 'API key' },
  { re: /AKIA[0-9A-Z]{16}/, why: 'AWS key' },
  { re: /-----BEGIN [A-Z ]*PRIVATE KEY-----/, why: 'private key' },
  { re: /Bearer\s+[A-Za-z0-9._~+/=-]{24,}/, why: 'authorization header' },
  { re: /[?&](?:token|access_token|api_key|apikey|secret)=[A-Za-z0-9._~+/=-]{12,}/i, why: 'credential in URL' },
  {
    re: /(?<![\d.\-A-Za-z])(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(?![\d.\-A-Za-z])/,
    why: 'IP address',
    allow: (value) =>
      value === '127.0.0.1' || value === '0.0.0.0' || value === '255.255.255.255' || value.startsWith('127.'),
  },
];

/** Current machine's identity, never written into any rule description or file. */
function dynamicRules() {
  const out = [];
  const home = os.homedir();
  const base = path.basename(home);
  const host = os.hostname();
  let user = '';
  try {
    user = os.userInfo().username;
  } catch {
    /* unavailable */
  }
  const identity = [
    { value: home.replace(/\\/g, '\\\\'), why: 'this machine home directory' },
    { value: base, why: 'this machine user name' },
    { value: host, why: 'this machine host name' },
    { value: user, why: 'this machine account name' },
  ];
  for (const item of identity) {
    if (typeof item.value !== 'string' || item.value.length < 3) continue;
    const escaped = item.value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    out.push({ re: new RegExp('\\b' + escaped + '\\b', 'i'), why: item.why });
  }
  return out;
}

function globalRule(rule) {
  const flags = rule.re.flags.includes('g') ? rule.re.flags : rule.re.flags + 'g';
  return { ...rule, re: new RegExp(rule.re.source, flags) };
}

export const PRIVACY = BASE.concat(dynamicRules()).map(globalRule);

/** SVG path geometry contains decimal runs that look like IPv4 literals; strip them. */
function scrubGeometry(line) {
  return line.replace(/\bd:\s*(['"])[^'"]*\1/g, "d: ''");
}

/** Returns human-readable hits for one text line (empty when clean). */
export function scanLine(line, rules = PRIVACY) {
  const hits = [];
  const scrubbed = scrubGeometry(line);
  for (const rule of rules) {
    // Every occurrence on a line matters, not just the first one: a log line
    // can carry two IPs or two tokens and a single-match scan misses the second.
    const matches = [...scrubbed.matchAll(rule.re)].map((m) => m[0]);
    const sensitive = rule.allow ? matches.filter((m) => !rule.allow(m)) : matches;
    for (const value of sensitive) hits.push(rule.why + '  ' + value);
  }
  const emails = line.match(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g) || [];
  for (const email of emails) if (!ALLOWED_EMAILS.test(email)) hits.push('email address  ' + email);
  return hits;
}

/** Scans a set of file paths; returns `${file}:${line}  ${reason}` strings. */
export function scanFiles(files, rules = PRIVACY) {
  const hits = [];
  for (const file of files) {
    if (BINARY.test(file)) continue;
    let text;
    try {
      text = fs.readFileSync(file, 'utf8');
    } catch {
      continue;
    }
    const lines = text.split('\n');
    for (let i = 0; i < lines.length; i += 1) {
      for (const why of scanLine(lines[i], rules)) {
        hits.push(file + ':' + (i + 1) + '  ' + why + '  ' + lines[i].trim().slice(0, 120));
      }
    }
  }
  return hits;
}
