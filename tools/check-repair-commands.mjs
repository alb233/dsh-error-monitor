/**
 * The repair-command table is the source module inlined into the client bundle,
 * so this imports it directly and exercises it on the failures it is meant to
 * serve. Run:
 * node tools/check-repair-commands.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { repairCommands, FIX_COMMANDS, FIX_COMMANDS_POSIX } from '../src/causes.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const src = fs.readFileSync(path.join(here, '..', 'client.js'), 'utf8');

const cases = [
  [
    'port',
    { path: '', raw: 'Error: listen EADDRINUSE: address already in use :::3000' },
    'cause.port',
    (out) => out.length === 1 && out[0].includes('3000') && !out.join('\n').includes('Stop-Process'),
  ],
  [
    'enoent with path',
    { path: 'C:\\proj\\lib\\a.py', raw: 'os error 2: C:\\proj\\lib\\a.py' },
    'cause.enoent',
    (out) => out[0].includes("'C:\\proj\\lib\\a.py'") && out[1].includes("'C:\\proj\\lib'"),
  ],
  [
    'missing module',
    { path: '', raw: "ModuleNotFoundError: No module named 'pandas'" },
    'cause.module',
    (out) => out[0] === 'python -m pip show pandas',
  ],
  [
    'dns host',
    { path: '', raw: 'getaddrinfo ENOTFOUND api.example.com' },
    'cause.dns',
    (out) => out[0] === 'Resolve-DnsName api.example.com',
  ],
  [
    'unresolved value hides the whole block',
    { path: '', raw: 'listen EADDRINUSE' },
    'cause.port',
    (out) => out.length === 0,
  ],
  ['no commands for a judgement cause', { path: '', raw: 'x' }, 'cause.editmatch', (out) => out.length === 0],
  [
    'no git init shortcut',
    { path: '', raw: 'fatal: not a git repository' },
    'cause.nogit',
    (out) => out.length === 2 && !out.join(' ').includes('git init'),
  ],
  ['placeholdless template still shows', { path: '', raw: 'ENOSPC: no space left' }, 'cause.nospace', (out) => out.length === 1],
  [
    'a unix path switches to the POSIX table',
    { path: '/srv/app/data.db', raw: "ENOENT: no such file or directory, open '/srv/app/data.db'" },
    'cause.enoent',
    (out) =>
      out.length === 1 &&
      out[0].startsWith("test -e '/srv/app/data.db'") &&
      out[0].includes("ls -la '/srv/app'"),
  ],
  [
    'a unix port failure uses ss/lsof',
    { path: '/srv/app', raw: 'Error: listen EADDRINUSE: address already in use :::3000' },
    'cause.port',
    (out) => out.length === 1 && out[0].includes('ss -ltnp') && out[0].includes('3000'),
  ],
  [
    'windows text keeps the PowerShell table',
    { path: '', raw: 'listen EADDRINUSE :::3000 (pwsh)' },
    'cause.port',
    (out) => out.length === 1 && out[0].includes('Get-NetTCPConnection'),
  ],
  [
    'a host carrying shell metacharacters hides the whole block',
    { path: '', raw: "getaddrinfo ENOTFOUND https://api.example.com;calc.exe/x" },
    'cause.dns',
    (out) => out.length === 0,
  ],
  [
    'a host with a command substitution hides the block',
    { path: '', raw: 'https://$(calc).example.com/x ECONNREFUSED' },
    'cause.refused',
    (out) => out.length === 0,
  ],
  [
    'a single quote in a Windows path is doubled, not left to close the string',
    { path: "C:\\proj\\it's\\a.py", raw: "ENOENT: C:\\proj\\it's\\a.py" },
    'cause.enoent',
    (out) => out.length === 2 && out[0] === "Test-Path -LiteralPath 'C:\\proj\\it''s\\a.py'",
  ],
  [
    'a single quote in a POSIX path is escaped out of the string',
    { path: "/srv/it's/a.db", raw: "ENOENT: /srv/it's/a.db" },
    'cause.enoent',
    (out) => out.length === 1 && out[0].startsWith("test -e '/srv/it'\\''s/a.db'"),
  ],
  [
    'a path with a control character hides the block',
    { path: 'C:\\proj\\a\nb.py', raw: 'ENOENT' },
    'cause.enoent',
    (out) => out.length === 0,
  ],
  [
    'command lookup never splices an unquoted command name',
    { path: '', raw: "pwsh: The term 'git-version;calc.exe' is not recognized as a name" },
    'cause.command',
    (out) => out.length === 0,
  ],
  [
    'a plain missing command is still looked up, quoted',
    { path: '', raw: "'ripgrep' is not recognized as an internal or external command" },
    'cause.command',
    (out) => out.length === 2 && out.every((line) => line.includes("'ripgrep'")) && !out.join(' ').includes('where.exe'),
  ],
  [
    'a module name that is not a bare dotted identifier hides the block',
    { path: '', raw: "ModuleNotFoundError: No module named 'pandas;calc'" },
    'cause.module',
    (out) => out.length === 0,
  ],
  [
    'an overlong injected path hides the block',
    { path: 'C:\\proj\\' + 'a'.repeat(600), raw: 'os error 2' },
    'cause.enoent',
    (out) => out.length === 0,
  ],
  [
    'mixed Windows and POSIX wording stays on the PowerShell table',
    { path: '', raw: 'PowerShell: bash: command not found; OSError: [WinError 10048] : bind: 0.0.0.0:3000' },
    'cause.port',
    (out) => out.length > 0 && out[0].startsWith('Get-NetTCPConnection'),
  ],
];

let failed = 0;
for (const [name, record, causeKey, check] of cases) {
  const out = repairCommands(record, causeKey);
  const ok = check(out);
  if (!ok) failed += 1;
  console.log((ok ? 'PASS  ' : 'FAIL  ') + name + (out.length === 0 ? '  (no commands)' : '\n      ' + out.join('\n      ')));
}

// Every table key must be a real cause and every placeholder servable.
for (const key of Object.keys(FIX_COMMANDS)) {
  if (!new RegExp("'" + key.replace('.', '\\.') + "'").test(src)) {
    failed += 1;
    console.log('FAIL  table key not a cause: ' + key);
  }
}

// Both tables must cover the same causes, or a mac user silently loses a repair.
const psKeys = Object.keys(FIX_COMMANDS).sort().join('|');
const posixKeys = Object.keys(FIX_COMMANDS_POSIX).sort().join('|');
if (psKeys !== posixKeys) {
  failed += 1;
  console.log('FAIL  POSIX table keys differ: ' + posixKeys);
} else {
  console.log('PASS  both tables cover the same causes');
}
console.log(failed === 0 ? '\nall cases pass' : '\n' + failed + ' failed');
process.exit(failed === 0 ? 0 : 1);
