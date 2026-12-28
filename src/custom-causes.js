/**
 * User-defined cause overrides. Stored as a JSON array in localStorage; each
 * rule matches a case-insensitive substring of the normalized error signature
 * and can override the cause, next-step advice and repair commands. Built-in
 * rules stay untouched: applying custom rules prepends them and rolls back to
 * the original tables on every edit.
 *
 * tools/build-bundle.mjs inlines this module into client.js, and
 * tools/check-custom-causes.mjs imports it directly as an ES module.
 */
import { CAUSES, NEXT_ACTIONS, FIX_COMMANDS, FIX_COMMANDS_POSIX } from './causes.js';

export const CUSTOM_CAUSES_KEY = '@alb233/dsh-error-monitor.custom-causes.v1';
export const CUSTOM_CAUSES_CAP = 50;
const CAUSE_BASE = CAUSES.slice();
const NEXT_BASE = Object.assign({}, NEXT_ACTIONS);
const WIN_BASE = Object.assign({}, FIX_COMMANDS);
const POSIX_BASE = Object.assign({}, FIX_COMMANDS_POSIX);
const CAUSE_NAME = /^cause\.custom\.[a-z0-9][a-z0-9_.-]{0,59}$/;

function escapeRe(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Parse and validate the editor text, returning normalized rules or an error code. */
export function normalizeCustomCauses(raw) {
  if (typeof raw !== 'string' || raw.trim() === '') return { rules: [], error: null };
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { rules: [], error: 'invalid_json' };
  }
  if (!Array.isArray(parsed)) return { rules: [], error: 'invalid_shape' };
  if (parsed.length > CUSTOM_CAUSES_CAP) return { rules: [], error: 'too_many' };
  const rules = [];
  const seen = new Set();
  for (let i = 0; i < parsed.length; i += 1) {
    const item = parsed[i];
    if (!item || typeof item !== 'object' || Array.isArray(item)) return { rules: [], error: 'invalid_shape' };
    const match = typeof item.match === 'string' ? item.match.trim() : '';
    if (match === '' || match.length > 200) return { rules: [], error: 'invalid_match' };
    const key = match.toLowerCase();
    if (seen.has(key)) return { rules: [], error: 'duplicate_match' };
    seen.add(key);
    let cause = typeof item.cause === 'string' ? item.cause.trim() : '';
    if (cause === '') cause = 'cause.custom.' + (i + 1);
    if (!CAUSE_NAME.test(cause)) return { rules: [], error: 'invalid_cause' };
    const next = typeof item.next === 'string' ? item.next.trim() : '';
    if (next.length > 400) return { rules: [], error: 'invalid_next' };
    const commands = item.commands && typeof item.commands === 'object' && !Array.isArray(item.commands)
      ? item.commands
      : {};
    const win32 = normalizeCommands(commands.win32);
    const posix = normalizeCommands(commands.posix);
    if (win32 === null || posix === null) return { rules: [], error: 'invalid_commands' };
    rules.push({ match, cause, next, win32, posix });
  }
  return { rules, error: null };
}

function normalizeCommands(value) {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value) || value.length > 3) return null;
  const out = [];
  for (const cmd of value) {
    if (typeof cmd !== 'string' || cmd.trim() === '' || cmd.length > 300) return null;
    const line = cmd.trim();
    // Custom rules come from user-edited JSON: allow a single pipe for
    // filtering, never shell chaining, substitution or redirection.
    if (/[\u0000-\u001f\u007f]|(?:\$\()|[`;&<>]|\|\|/.test(line)) return null;
    out.push(line);
  }
  return out;
}

/** Reset to built-in tables, then prepend validated rules. Returns { count, error }. */
export function applyCustomCauses(raw) {
  const parsed = normalizeCustomCauses(raw);
  // A failed edit must not wipe the rules that are already working.
  if (parsed.error) return { count: 0, error: parsed.error };
  CAUSES.splice(0, CAUSES.length, ...CAUSE_BASE);
  for (const key of Object.keys(NEXT_ACTIONS)) if (!(key in NEXT_BASE)) delete NEXT_ACTIONS[key];
  for (const key of Object.keys(FIX_COMMANDS)) if (!(key in WIN_BASE)) delete FIX_COMMANDS[key];
  for (const key of Object.keys(FIX_COMMANDS_POSIX)) if (!(key in POSIX_BASE)) delete FIX_COMMANDS_POSIX[key];
  Object.assign(NEXT_ACTIONS, NEXT_BASE);
  Object.assign(FIX_COMMANDS, WIN_BASE);
  Object.assign(FIX_COMMANDS_POSIX, POSIX_BASE);
  const custom = parsed.rules.map((rule) => {
    return {
      re: new RegExp(escapeRe(rule.match), 'i'),
      key: rule.cause,
    };
  });
  CAUSES.unshift(...custom);
  for (const rule of parsed.rules) {
    if (rule.next !== '') NEXT_ACTIONS[rule.cause] = rule.next;
    if (rule.win32.length > 0) FIX_COMMANDS[rule.cause] = rule.win32;
    if (rule.posix.length > 0) FIX_COMMANDS_POSIX[rule.cause] = rule.posix;
  }
  return { count: parsed.rules.length, error: null };
}

export const CUSTOM_CAUSES_EXAMPLE = JSON.stringify(
  [
    {
      match: 'ECONNREFUSED 127.0.0.1:3000',
      cause: 'cause.custom.local_daemon',
      next: 'Start the local daemon and rerun the failed step.',
      commands: { win32: ['netstat -ano | findstr 3000'], posix: ['lsof -i :3000'] },
    },
  ],
  null,
  2,
);
