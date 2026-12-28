/**
 * Pure cause attribution, next-step advice and repair commands. No React, DOM,
 * storage or timers; tools/build-bundle.mjs inlines this module into client.js,
 * and the checks import it directly as an ES module.
 */
/* --- error causes (start) --- */

/**
 * Raw stderr rarely names its own cause: “系统找不到指定的文件。(os error 2)” is a
 * path problem, but a reader has to know that “2” means ENOENT. This table maps
 * the recurring signatures onto a locale key, so the card can state the cause in
 * one plain sentence instead of leaving the reader to decode it.
 *
 * Order carries the whole weight, because the first match wins: a specific
 * signature is always tested before a broad one. “403 insufficient balance” is a
 * billing failure and not a permission one, so quota is tested before forbidden;
 * the generic words (timeout, reset, abort) sit at the very end and only fire
 * when nothing more specific did. An unrecognised failure gets no cause line
 * rather than a wrong guess.
 */
export const CAUSES = [
  // Protocol and guard-rail failures happen before any content is touched, so
  // they are tested first: a broken tool-call format repeats on every step of
  // the session and would otherwise be filed as whatever word it happens to
  // contain. “unknown tool” is the runtime, “CC Safety Net” is the host.
  // The host block comes first: its own reason text quotes the broken call,
  // and the block — not the call — is what the reader can act on.
  { key: 'cause.safetynet', re: /CC Safety Net|BLOCKED by CC Safety Net/i },
  { key: 'cause.exitcode', re: /\[EXIT_CODE;/i },
  // Tool-level input/format errors mined from 824 sessions: these are the
  // recurring ones that had no cause line at all.
  { key: 'cause.imgtype', re: /does not declare a supported image format|unsupported content type/i },
  { key: 'cause.abspath', re: /路径硬门拒绝|非完整绝对路径|must be an absolute path/i },
  { key: 'cause.offline', re: /no connected Harness page|server is disconnected|is unavailable in this agent.s scope/i },
  { key: 'cause.limit', re: /subagent limit reached|active child limit/i },
  { key: 'cause.toolname', re: /unknown tool ""|unknown tool "[^"]*[({]/i },
  { key: 'cause.malformed', re: /MALFORMED_RESPONSE|Unexpected non-whitespace character after JSON|after property value in JSON|after array element in JSON/i },
  { key: 'cause.unknownTool', re: /unknown tool "(?!")[^"]+"|UNKNOWN_TOOL/i },
  { key: 'cause.askcancelled', re: /ASK_CANCELLED|user cancelled ask_user_question/i },
  { key: 'cause.notread', re: /file has not been read|FS_NOT_OBSERVED|has not been read yet/i },
  { key: 'cause.stale', re: /file changed since it was read|FS_STALE_VERSION/i },
  { key: 'cause.invalidargs', re: /invalid arguments|INVALID_ARGS|missing required (property|parameter)|rejected input: "[^"]+" must be|needs an http\(s\)|old_string and new_string must differ|regex parse error|look-around, including look-ahead and look-behind, is not supported|not a regular file|invalid escalation|justification is only valid together with sandbox_permissions|reasoning_effort.{0,6}requires both|is invalid; use 1-32 lower-case|must be an object|(?:result(?:\.\w+)?|content|input|summary|name|title|premise) is required|must contain at least one value|都必须非空/i },
  // A refused compression has four distinct fixes; filing them all under
  // "anchors aged out" told the reader to fetch fresh refs when the range
  // was simply too small or the summary was not shorter than the range.
  { key: 'cause.compresssmall', re: /Total compressible content too small/i },
  { key: 'cause.compressnoop', re: /not smaller than the range it replaces|no net shrink/i },
  { key: 'cause.compressformat', re: /no valid ranges parsed|carried no content at all|missing-content|content-not-array|Rejected entries/i },
  { key: 'cause.compresssplit', re: /protected-zone boundary|Batch rejected before folding/i },
  { key: 'cause.compress', re: /cannot be anchored|COMPRESS_ANCHOR|Compression FAILED|Compression refused/i },
  { key: 'cause.vision', re: /does not support image|No vision provider|vision provider is not set|does not declare image/i },
  { key: 'cause.asarpath', re: /\.asar[\\/]|app\.asar/i },
  { key: 'cause.state', re: /非法闭环迁移|状态必须|status 必须是|invalid (status )?transition/i },
  { key: 'cause.redirect', re: /cross-origin redirect|is not followed automatically/i },
  // A fetch that dies before any status exists is a network fault, not a page
  // fault — and it repeats on every URL until the proxy is fixed.
  { key: 'cause.webnet', re: /web fetch failed|TypeError: fetch failed/i },
  { key: 'cause.quota', re: /ACCOUNT_QUOTA|insufficient balance|insufficient_quota|quota exceeded|billing_error|余额不足/i },
  { key: 'cause.rate', re: /(?<![0-9])(429|424)(?![0-9])|Too Many Requests|rate[ _-]?limit|bili_throttle|throttl|限流/i },
  { key: 'cause.auth', re: /(?<![0-9])401(?![0-9])|Unauthorized|authentication required|invalid api key|api key [^.\n]*is invalid|incorrect api key|has no API key for|CREDENTIAL_MISSING/i },
  { key: 'cause.forbidden', re: /(?<![0-9])403(?![0-9])|Forbidden|OWNER_REQUIRED|权限被拒/i },
  { key: 'cause.payload', re: /(?<![0-9])413(?![0-9])|Payload Too Large|request entity too large/i },
  { key: 'cause.gateway', re: /(?<![0-9])50[234](?![0-9])|Bad Gateway|Service Unavailable|Gateway Timeout/i },
  { key: 'cause.jstype', re: /ReferenceError|TypeError|is not defined|Cannot read propert|Cannot access|undefined is not/i },
  { key: 'cause.syntax', re: /SyntaxError|IndentationError|TabError/i },
  { key: 'cause.module', re: /ModuleNotFoundError|No module named|ModuleNotFound|Cannot find module|ERR_MODULE_NOT_FOUND/i },
  { key: 'cause.coderun', re: /CODE_RUN_FAILED|CodeRunFailedError|code run failed/i },
  { key: 'cause.review', re: /AUTO_REVIEW_FAILED|AutoReviewFailedError|auto-review|auto review failed/i },
  // "file not found" and `cannot read "<path>": not found` are the file
  // tools' own wording; without them the case-insensitive `Not Found` in
  // cause.missing filed every missing file as an HTTP 404 resource.
  { key: 'cause.enoent', re: /os error 2(?![0-9])|ENOENT|No such file or directory|系统找不到指定的文件|找不到指定的文件|The system cannot find the file|FileNotFoundError|File does not exist|file not found|": not found\b/i },
  { key: 'cause.notdir', re: /os error 3(?![0-9])|ENOTDIR|不是目录/i },
  { key: 'cause.inuse', re: /already in use by another|已有另一个|已被占用|being used by another process|另一个程序正在使用/i },
  { key: 'cause.busy', re: /os error 32(?![0-9])|EBUSY/i },
  { key: 'cause.pipe', re: /named pipe|命名管道|EPERM.*pipe|pipe.*EPERM/i },
  { key: 'cause.pathguard', re: /rejected: PATH_RESTRICTED|must stay inside the workspace|path must stay inside/i },
  { key: 'cause.approvaloff', re: /approval prompts are disabled|auto-denied this action/i },
  { key: 'cause.sandbox', re: /sandbox: file access denied|sandbox denied|sandbox: denied|sandbox blocked/i },
  { key: 'cause.denied', re: /os error 5(?![0-9])|EACCES|EPERM|PermissionError|Permission denied|拒绝访问|Access is denied/i },
  { key: 'cause.command', re: /command not found|不是内部或外部命令|Executable not found/i },
  { key: 'cause.encoding', re: /UnicodeDecodeError|UnicodeEncodeError|codec can.t decode|codec can.t encode|GBK|gb18030/i },
  { key: 'cause.sqlite', re: /sqlite3[.]|no such table|database is locked|UNIQUE constraint failed|OperationalError/i },
  { key: 'cause.yaml', re: /yaml[.]scanner|YAMLException|mapping values are not allowed/i },
  { key: 'cause.json', re: /EJSONPARSE|JSONDecodeError|Unexpected token .* in JSON|Unexpected end of JSON/i },
  { key: 'cause.eresolve', re: /ERESOLVE|peer dep/i },
  { key: 'cause.npm', re: /npm ERR!|pnpm ERR|ELIFECYCLE/i },
  { key: 'cause.oom', re: /MemoryError|out of memory|CUDA out of memory|OOM/i },
  { key: 'cause.cuda', re: /CUDA error|no CUDA-capable device|cuDNN|CUBLAS/i },
  { key: 'cause.refused', re: /ECONNREFUSED|Connection refused|拒绝连接|actively refused/i },
  { key: 'cause.port', re: /EADDRINUSE|Address already in use|端口.*被占用|10048/i },
  { key: 'cause.dns', re: /getaddrinfo|ENOTFOUND|could not resolve host|cannot resolve host|Name or service not known/i },
  { key: 'cause.tls', re: /CERT_HAS_EXPIRED|certificate verify failed|self.signed certificate|SSL handshake|TLS handshake/i },
  { key: 'cause.nospace', re: /ENOSPC|No space left on device|磁盘空间不足/i },
  { key: 'cause.readonly', re: /EROFS|read-only file system|只读文件系统/i },
  { key: 'cause.mfile', re: /EMFILE|too many open files/i },
  { key: 'cause.killed', re: /exit code 137|SIGKILL|signal: killed/i },
  { key: 'cause.nogit', re: /not a git repository/i },
  { key: 'cause.editmatch', re: /FS_EDIT_NOT_FOUND|old_string was not found|String to replace not found|replace_all.*not found/i },
  { key: 'cause.editambig', re: /FS_AMBIGUOUS_EDIT|old_string matched \d+ times|matched multiple times|is not unique/i },
  { key: 'cause.missing', re: /(?<![0-9])404(?![0-9])|Not Found|unknown job|no current goal/i },
  { key: 'cause.traceback', re: /Traceback .most recent call last./i },
  { key: 'cause.timeout', re: /ETIMEDOUT|timed out|timeout|deadline exceeded|超时/i },
  { key: 'cause.reset', re: /ECONNRESET|ECONNABORTED|EPIPE|socket hang up|connection reset|fetch failed|unexpected EOF|Empty reply from server|network error|stream was interrupted/i },
  { key: 'cause.abort', re: /aborted|request was aborted|AbortError|operation was canceled|operation cancelled|was interrupted after it was recorded/i },
];

/**
 * The locale key of the most likely cause, or null when nothing matches.
 * The runtime appends its own notices to tool output ("[sandbox: escalation
 * available ...]"); those name the sandbox and a denial, so a table running
 * over the raw text would blame them. They are removed before any signature
 * is tested.
 */
export function explainFailure(text) {
  if (typeof text !== 'string' || text === '') return null;
  const clean = stripHintNoise(text);
  // DSH itself runs from app.asar, so every run_code stack frame carries a
  // file:///.../app.asar/... URL. Testing the asar-path signature against
  // URL-free text keeps a JavaScript exception from being filed as a path
  // error; every other cause still sees the untouched text.
  const noStackUrls = clean.replace(/file:\/\/\S+/gi, ' ');
  for (const cause of CAUSES) {
    const haystack = cause.key === 'cause.asarpath' ? noStackUrls : clean;
    if (cause.re.test(haystack)) return cause.key;
  }
  return null;
}

/**
 * Host notices that ride along with tool output. They are not part of the
 * failure, so they must not decide what the failure is called.
 */
export const NEXT_ACTIONS = {
  'cause.toolname': 'next.toolname',
  'cause.malformed': 'next.malformed',
  'cause.unknownTool': 'next.unknownTool',
  'cause.askcancelled': 'next.askcancelled',
  'cause.stale': 'next.stale',
  'cause.exitcode': 'next.exitcode',
  'cause.imgtype': 'next.imgtype',
  'cause.abspath': 'next.abspath',
  'cause.offline': 'next.offline',
  'cause.limit': 'next.limit',
  'cause.pathguard': 'next.pathguard',
  'cause.approvaloff': 'next.approvaloff',
  'cause.safetynet': 'next.safetynet',
  'cause.notread': 'next.notread',
  'cause.invalidargs': 'next.invalidargs',
  'cause.compress': 'next.compress',
  'cause.compresssmall': 'next.compresssmall',
  'cause.compressnoop': 'next.compressnoop',
  'cause.compressformat': 'next.compressformat',
  'cause.compresssplit': 'next.compresssplit',
  'cause.vision': 'next.vision',
  'cause.asarpath': 'next.asarpath',
  'cause.state': 'next.state',
  'cause.webnet': 'next.webnet',
  'cause.redirect': 'next.redirect',
  'cause.quota': 'next.quota',
  'cause.rate': 'next.rate',
  'cause.auth': 'next.auth',
  'cause.forbidden': 'next.forbidden',
  'cause.editmatch': 'next.editmatch',
  'cause.editambig': 'next.editambig',
  'cause.sandbox': 'next.sandbox',
  'cause.denied': 'next.denied',
  'cause.timeout': 'next.timeout',
  'cause.payload': 'next.payload',
  'cause.module': 'next.module',
  'cause.coderun': 'next.coderun',
  'cause.review': 'next.review',
  'cause.enoent': 'next.enoent',
  'cause.dns': 'next.net',
  'cause.refused': 'next.net',
  'cause.reset': 'next.net',
  'cause.gateway': 'next.gateway',
  'cause.jstype': 'next.jstype',
  'cause.syntax': 'next.syntax',
  'cause.notdir': 'next.notdir',
  'cause.inuse': 'next.inuse',
  'cause.busy': 'next.busy',
  'cause.pipe': 'next.pipe',
  'cause.command': 'next.command',
  'cause.encoding': 'next.encoding',
  'cause.sqlite': 'next.sqlite',
  'cause.yaml': 'next.yaml',
  'cause.json': 'next.json',
  'cause.eresolve': 'next.eresolve',
  'cause.npm': 'next.npm',
  'cause.oom': 'next.oom',
  'cause.cuda': 'next.cuda',
  'cause.port': 'next.port',
  'cause.tls': 'next.tls',
  'cause.nospace': 'next.nospace',
  'cause.readonly': 'next.readonly',
  'cause.mfile': 'next.mfile',
  'cause.killed': 'next.killed',
  'cause.nogit': 'next.nogit',
  'cause.missing': 'next.missing',
  'cause.traceback': 'next.traceback',
  'cause.abort': 'next.abort',
};

/* --- repair commands (start) --- */

/**
 * The causes whose fix is a terminal command and not a reasoning step. The
 * card lists these under the advice, ready to copy: fixing a stuck port or a
 * missing module costs no model turn, so it should not need one.
 *
 * A cause whose repair needs judgement (a bad argument, a wrong anchor, an
 * unclear 4xx) stays out of this table — it belongs to the repair prompt,
 * where the agent can look at the real error first. The same holds for
 * anything that would touch files outside the workspace.
 *
 * {placeholders} are filled from the failure itself; one that cannot be read
 * stays visible in upper case, because silently substituting a guessed path
 * would send the reader to the wrong file.
 */
export const FIX_COMMANDS = {
  'cause.port': [
    'Get-NetTCPConnection -LocalPort {port} -ErrorAction SilentlyContinue | Select-Object -First 5 LocalAddress,OwningProcess',
  ],
  'cause.enoent': [
    "Test-Path -LiteralPath '{path}'",
    "Get-ChildItem -LiteralPath '{dir}' -Force | Select-Object -First 20 Name,Length",
  ],
  'cause.notdir': ["Get-Item -LiteralPath '{path}' | Select-Object FullName,PSIsContainer"],
    'cause.module': ['python -m pip show {module}'],
  'cause.command': ["Get-Command '{command}' -ErrorAction SilentlyContinue | Select-Object Name,Source", "Get-Command '{command}' -ErrorAction SilentlyContinue | Select-Object -ExpandProperty Source"],
  'cause.nospace': [
    "Get-PSDrive -PSProvider FileSystem | Select-Object Name,@{n='FreeGB';e={[math]::Round($_.Free/1GB,1)}}",
  ],
  'cause.nogit': [
    'git rev-parse --show-toplevel',
    'Get-ChildItem -Force -Directory | Select-Object -First 20 Name',
  ],
  'cause.eresolve': ['pnpm install --no-strict-peer-dependencies'],
  'cause.npm': ['pnpm install'],
  'cause.encoding': ["Get-Content -LiteralPath '{path}' -Encoding UTF8 -TotalCount 5"],
  'cause.dns': ['Resolve-DnsName {host}'],
  'cause.refused': ['Test-NetConnection -ComputerName {host} -Port {port} -InformationLevel Quiet'],
  'cause.tls': ["curl.exe -vI '{url}' 2>&1 | Select-String -Pattern 'SSL|certificate|expire'"],
  'cause.webnet': ["curl.exe -sI --max-time 10 '{url}'"],
};

/**
 * The same repairs for a POSIX shell. Rendered only when the failure itself
 * points at one (a /abs/path, bash: or sh: text): a PowerShell line on a mac
 * is a command that fails, which is worse than no command at all.
 */
export const FIX_COMMANDS_POSIX = {
  'cause.port': ["ss -ltnp 'sport = :{port}' 2>/dev/null || lsof -nP -iTCP:{port} -sTCP:LISTEN"],
  'cause.enoent': ["test -e '{path}' && ls -ld '{path}' || ls -la '{dir}' | head -20"],
  'cause.notdir': ["ls -ld '{path}'"],
  'cause.module': ['python -m pip show {module}'],
  'cause.command': ["command -v '{command}' || type -a '{command}'"],
  'cause.nospace': ['df -h .'],
  'cause.nogit': ['git rev-parse --show-toplevel', 'ls -la | head -20'],
  'cause.eresolve': ['pnpm install --no-strict-peer-dependencies'],
  'cause.npm': ['pnpm install'],
  'cause.encoding': ["file '{path}' && head -c 200 '{path}' | iconv -f utf-8 -t utf-8 >/dev/null && echo utf8-ok"],
  'cause.dns': ['getent hosts {host} || nslookup {host}'],
  'cause.refused': ["timeout 5 bash -c 'exec 3<>/dev/tcp/{host}/{port}' && echo open || echo blocked"],
  'cause.tls': ["curl -vI '{url}' 2>&1 | grep -iE 'ssl|certificate|expire'"],
  'cause.webnet': ["curl -sI --max-time 10 '{url}'"],
};

function firstMatch(text, re) {
  if (typeof text !== 'string' || text === '') return '';
  const match = re.exec(text);
  return match === null ? '' : String(match[1] === undefined ? match[0] : match[1]).trim();
}

/**
 * Values spliced into a command without quotes must be exactly the thing
 * they claim to be. Error text echoes whatever a server, file name or URL
 * carried, so a "host" with a semicolon or a command name starting with a
 * dash is unreadable, not runnable: the whole block is hidden instead.
 */
const REPAIR_UNQUOTED = {
  host: /^[A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?$/,
  port: /^\d{2,5}$/,
  module: /^[A-Za-z0-9_][A-Za-z0-9_.-]*$/,
  command: /^[A-Za-z0-9_][A-Za-z0-9_.-]*$/,
};

function readableValue(value, pattern) {
  return typeof value === 'string' && pattern.test(value) ? value : '';
}

/**
 * The values a repair command needs, read from the failure itself. The call
 * arguments are the best source for a path — that is the exact string the
 * call was made with — and the raw body is the fallback for everything else.
 * Quoted values have their quote character escaped for the target shell;
 * a value with a control character is rejected outright.
 */
function repairValues(record, raw) {
  const argPath =
    typeof record.path === 'string' && record.path !== ''
      ? record.path
      : typeof record.args === 'string'
        ? firstMatch(record.args, /"(?:path|file_path|filePath|file)"\s*:\s*"([^"]+)"/)
        : '';
  const path =
    argPath !== ''
      ? argPath
      : firstMatch(raw, /([A-Za-z]:\\[^\s"'`<>|*?]+)/) || firstMatch(raw, /(?:^|[\s'"])(\/[^\s'"]+)/);
  const dir =
    path === ''
      ? ''
      : path.replace(/[\\/][^\\/]*$/, '') || path;
  const url = firstMatch(raw, /(https?:\/\/[^\s'"`)\]<>]+)/);
  const hostFromUrl = firstMatch(url, /^https?:\/\/([^\/:?#]+)/);
  const host = readableValue(
    hostFromUrl !== ''
      ? hostFromUrl
      : firstMatch(raw, /(?:getaddrinfo|resolve host|hostname|Name or service not known)[^\n]*?([a-z0-9][a-z0-9.-]*\.[a-z]{2,})/i),
    REPAIR_UNQUOTED.host,
  );
  const port = readableValue(
    firstMatch(raw, /:(\d{2,5})(?![\d])/) || firstMatch(raw, /\bport\s+(\d{2,5})(?![\d])/i),
    REPAIR_UNQUOTED.port,
  );
  const moduleName = readableValue(
    firstMatch(raw, /No module named ['"]([^'"]+)['"]/) ||
      firstMatch(raw, /No module named ([\w.]+)/) ||
      firstMatch(raw, /(?:Cannot find module|ERR_MODULE_NOT_FOUND)[^\n'"]*['"]([^'"]+)['"]/),
    REPAIR_UNQUOTED.module,
  );
  // The whole token between its quotes is the candidate, never the word in
  // front of it: `pwsh: The term 'x;calc' is not recognized` names `x;calc`,
  // and that token must be rejected rather than shortened to something that
  // looks harmless.
  const command = readableValue(
    firstMatch(raw, /['"`]([^'"`\n]+)['"`] (?:is not recognized as|不是内部或外部命令)/i) ||
      firstMatch(raw, /([\w.-]+) 不是内部或外部命令/) ||
      firstMatch(raw, /([\w.-]+): command not found/i) ||
      firstMatch(raw, /(?:command not found|找不到)[:\s]*([\w.-]+)/i) ||
      firstMatch(raw, /(?:^|:\s)([\w.-]+): not found\b/),
    REPAIR_UNQUOTED.command,
  );
  const unixPath = path.charAt(0) === '/';
  const windowsPath = /^[A-Za-z]:[\\/]/.test(path);
  const unixText = /\bash:|\/bin\/sh\b|\bsh: \d+:/i.test(raw) || /command not found/i.test(raw);
  const windowsText = /\b(?:PowerShell|WinError|cmd\.exe|PS C:\\)/i.test(raw) ||
    /不是内部或外部命令|系统找不到/i.test(raw);
  // A drive path is the strongest host signal; otherwise prefer an explicit
  // shell marker, and treat mixed Windows/POSIX wording as ambiguous -> ps.
  const platform = windowsPath || (!unixPath && !unixText) || windowsText ? 'ps' : 'posix';
  // PowerShell closes a literal quote by doubling it; a POSIX shell closes
  // the string, escapes the quote and reopens it.
  const quoted = (value) => {
    if (value === '' || value.length > 512 || /[\u0000-\u001f]/.test(value)) return '';
    return platform === 'ps' ? value.replace(/'/g, "''") : value.replace(/'/g, "'\\''");
  };
  return {
    path: quoted(path),
    dir: quoted(dir),
    url: quoted(url),
    host,
    port,
    module: moduleName,
    command,
    platform,
  };
}

/**
 * The command lines for one card, or an empty list. A line whose value could
 * not be read from the failure is not shown at all: a half-filled command such
 * as Stop-Process -Id <PID> reads as an instruction and fails when run, which
 * is worse than offering no shortcut. Cards with such a cause keep the repair
 * prompt only.
 */
export function repairCommands(record, causeKey) {
  if (causeKey === null) return [];
  const raw = [record.detail, record.message, record.code, record.raw, record.args]
    .filter((part) => typeof part === 'string' && part !== '')
    .join('\n');
  const values = repairValues(record, raw);
  const table = values.platform === 'posix' ? FIX_COMMANDS_POSIX : FIX_COMMANDS;
  const templates = table[causeKey];
  if (templates === undefined) return [];
  let complete = true;
  const lines = templates.map((line) =>
    line.replace(/\{(\w+)\}/g, (whole, name) => {
      const value = values[name];
      if (typeof value === 'string' && value !== '') return value;
      complete = false;
      return '';
    }),
  );
  return complete ? lines : [];
}

/* --- repair commands (end) --- */

export function stripHintNoise(text) {
  if (typeof text !== 'string' || text === '') return '';
  return text
    .replace(/\[[^\]]*escalation available[^\]]*\]/gi, ' ')
    .replace(/retry this exact operation once with sandbox_permissions[^\n]* /gi, ' ');
}

/**
 * The cause of one record. Attribution reads the whole raw payload and not
 * only the visible summary: the class of a failure often appears only in the
 * untouched error body.
 */
export function causeKeyOf(record) {
  if (record === undefined || record === null) return null;
  const parts = [
    record.detail,
    record.message,
    record.code === null || record.code === undefined ? '' : String(record.code),
    record.raw,
  ];
  const text = parts
    .filter((part) => typeof part === 'string' && part !== '')
    .join('\n');
  return explainFailure(text);
}

/* --- error causes (end) --- */
