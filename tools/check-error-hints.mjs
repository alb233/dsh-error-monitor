/**
 * The cause table lives inside the client bundle, so this script lifts the marked
 * block out of client.js verbatim and exercises it on the signatures the panel
 * meets in practice. Run: node tools/check-error-hints.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const file = path.join(here, '..', 'client.js');
const src = fs.readFileSync(file, 'utf8');

const OPEN = '/* --- error causes (start) --- */';
const CLOSE = '/* --- error causes (end) --- */';
const start = src.indexOf(OPEN);
const end = src.indexOf(CLOSE);
if (start === -1 || end === -1 || end < start) {
  console.error('cause block markers not found in client.js');
  process.exit(1);
}
const body = src.slice(start + OPEN.length, end);
const { explainFailure } = new Function(body + '\nreturn { explainFailure };')();

const cases = [
  [
    'grep search failed (exit 2): rg: C:\\p\\backend\\workspace_lock.py: IO error for operation on C:\\p\\backend\\workspace_lock.py: 系统找不到指定的文件。 (os error 2)',
    'cause.enoent',
  ],
  ['[sandbox: file access denied under workspace-write mode]', 'cause.sandbox'],
  ['EPERM: cannot open named pipe for capture', 'cause.pipe'],
  ['Workspace is already in use by another Sharp GUI service (PID 2068): C:\\w', 'cause.inuse'],
  ['connect ECONNREFUSED 127.0.0.1:5050', 'cause.refused'],
  ['request ETIMEDOUT after 30000ms', 'cause.timeout'],
  ['HTTP 401 Unauthorized', 'cause.auth'],
  ['HTTP 403 OWNER_REQUIRED', 'cause.forbidden'],
  ['ModuleNotFoundError: No module named "torch"', 'cause.module'],
  ["'foo' 不是内部或外部命令，也不是可运行的程序", 'cause.command'],
  ['fatal: not a git repository (or any of the parent directories): .git', 'cause.nogit'],
  ['Traceback (most recent call last):\n  File "app.py", line 10, in <module>\nZeroDivisionError: division by zero', 'cause.traceback'],
  ['  File "train.py", line 42\n    for i in range(n)\n                    ^\nSyntaxError: expected \':\'', 'cause.syntax'],
  ['npm ERR! code ERESOLVE\nnpm ERR! ERESOLVE unable to resolve dependency tree', 'cause.eresolve'],
  ['npm ERR! Missing script: "build"', 'cause.npm'],
  ['sqlite3.OperationalError: no such table: sessions', 'cause.sqlite'],
  ['UnicodeDecodeError: \'gbk\' codec can\'t decode byte 0x80 in position 12', 'cause.encoding'],
  ['yaml.scanner.ScannerError: mapping values are not allowed here', 'cause.yaml'],
  ['json.decoder.JSONDecodeError: Expecting property name enclosed in double quotes: line 2', 'cause.json'],
  ['torch.cuda.OutOfMemoryError: CUDA out of memory. Tried to allocate 2.50 GiB', 'cause.oom'],
  ['OSError: [WinError 10048] 通常每个套接字地址(协议/网络地址/端口)只允许使用一次。 : bind: 0.0.0.0:5050', 'cause.port'],
  ['OSError: [Errno 28] No space left on device', 'cause.nospace'],
  ['grep search failed (exit 137): signal: killed', 'cause.killed'],
  ['HTTP 502 Bad Gateway from upstream proxy', 'cause.gateway'],
  ['getaddrinfo ENOTFOUND registry.npmjs.org', 'cause.dns'],
  ['unable to verify the first certificate (self-signed certificate in certificate chain)', 'cause.tls'],
  ['Insufficient Balance (request_id: 1260010a) [ACCOUNT_QUOTA]', 'cause.quota'],
  ['HTTP 429 Too Many Requests, rate limit exceeded', 'cause.rate'],
  // The signatures that repeat hundreds of times in real sessions: a broken
  // tool-call format, the host refusing the call, and state machines. They cost
  // more than every content-level error together, so they are pinned here.
  ['Error: unknown tool ""', 'cause.toolname'],
  ['Error: unknown tool "skill({\\"name\\": \\"remotion-video-toolkit\\"})"', 'cause.toolname'],
  [
    'Error: BLOCKED by CC Safety Net Reason: CC Safety Net could not check this tool call because it arrived without a usable tool name or arguments',
    'cause.safetynet',
  ],
  ['Error: cannot modify "D:\\\\p\\\\a.md": file has not been read — read the file, then retry', 'cause.notread'],
  ['Error: invalid arguments: missing required property "name"', 'cause.invalidargs'],
  ['Error: [Compression FAILED: Requested range(s) cannot be anchored (e.g. m00392..m00411)]', 'cause.compress'],
  ['Error: cannot read "C:\\\\p\\\\a.png" as an image: model "deepseek-v4.1-flash" does not support image input', 'cause.vision'],
  ['Error: 非法闭环迁移：reported → done', 'cause.state'],
  ['Error: status 必须是 pending / in_progress / done / blocked', 'cause.state'],
  ['Error: cross-origin redirect to https://cn.bing.com is not followed automatically; retry against that URL directly', 'cause.redirect'],
  ['Error: grep search failed (exit 2): rg: C:\\\\a\\\\app.asar\\\\dsh: IO error for operation', 'cause.asarpath'],
  // app.asar also appears in every DSH stack frame URL — it must not swallow
  // the exception that actually happened.
  [
    'Error: code run failed (exception): ReferenceError: g3 is not defined at eval (eval at evaluate (file:///C:/Programs/DeepSeek%20Harness/resources/app.asar/dsh/process.js:1293:33), <anonymous>:1:1)',
    'cause.jstype',
  ],
  // 48 occurrences across 13 sessions: the fetch never left the machine, and the
  // raw text says "TypeError", which used to file it as a JavaScript bug.
  ['web fetch failed: TypeError: fetch failed', 'cause.webnet'],
  // 15 occurrences across 10 sessions: a provider key that expired mid-session.
  ['Error: api key provided is invalid: sk-abc', 'cause.auth'],
  ['some unrelated failure text', null],
  // Mined from 633 local sessions (1669 tool errors): the signatures that
  // recurred but had no cause line yet.
  ['Error: cannot edit "D:\\p\\a.md": file changed since it was read — re-read the file, then retry', 'cause.stale'],
  ['Error: source path must stay inside the workspace: C:/work/out.md', 'cause.pathguard'],
  ['Error: dsh auto-denied this action: approval prompts are disabled in this session, so nobody was asked.', 'cause.approvaloff'],
  ['Error: unknown tool "bash"', 'cause.unknownTool'],
  ['Error: Host Cordis inspect Config.listConfigs rejected input: "input" must be an object', 'cause.invalidargs'],
  ['Error: the user cancelled ask_user_question [ASK_CANCELLED]', 'cause.askcancelled'],
  // Extended signatures: an image refusal worded differently, a compression that
  // was refused instead of failing on anchors, and a missing provider key.
  ['Error: cannot read "a.png" as an image: model "deepseek-v4.1-flash" does not declare image input', 'cause.vision'],
  ['Error: [Compression refused: no net shrink — the summary you supplied is not smaller than the range it replaces]', 'cause.compressnoop'],
  ['Error: [Compression FAILED: Total compressible content too small (4981 chars across 1 range(s), min 5000). Combine more messages into one call.]', 'cause.compresssmall'],
  ['Error: [Compression FAILED: no valid ranges parsed (kind=content-not-array, dropped=1). Rejected entries: entry 1: content is not an array]', 'cause.compressformat'],
  ['Error: [Compression FAILED: Batch rejected before folding any range — 1 of 1 requested range(s) failed during application: range m00100..m00140: Range would split 1 turn(s) at the protected-zone boundary]', 'cause.compresssplit'],
  ['Tool call "pwsh": Unexpected non-whitespace character after JSON at position 120 (line 1 column 121). Received arguments: {"command":"dir"}{"description":"x"} [MALFORMED_RESPONSE]', 'cause.malformed'],
  ['read :: cannot read "C:\\\\p\\\\a.md": not found', 'cause.enoent'],
  ['present :: Cannot present C:\\\\p\\\\a.md: file not found. Check the path, create the file if needed, and retry.', 'cause.enoent'],
  ['mnemon_subagent_result :: result.result must be an object', 'cause.invalidargs'],
  ['session_event_search :: event_types must contain at least one value when supplied', 'cause.invalidargs'],
  ['novel_project_create :: title 与 premise 都必须非空', 'cause.invalidargs'],
  ['Upstream response stream was interrupted [PI_AI_ERROR]', 'cause.reset'],
  ['context deadline exceeded [PI_AI_ERROR]', 'cause.timeout'],
  ['Error: DeepSeek search has no API key for "DEEPSEEK_API_KEY" [WEB_PROVIDER_CREDENTIAL_MISSING]', 'cause.auth'],
  // Preflight denials mined from actual sessions (path hard-gate, exit code):
  // keep them specific instead of letting generic "not found" or "timeout" win.
  ['rejected: PATH_RESTRICTED inspect_local_file: Links, reparse points are not traversed', 'cause.pathguard'],
  ['[stderr] no index.html in /tmp/webgl-probe [EXIT_CODE; effects: unknown] Inspect the exit code and output', 'cause.exitcode'],
  // Full-session scan (824 logs, 2114 failures): recurring unattributed texts.
  ['Error: cannot read "a.md": the .md extension does not declare a supported image format', 'cause.imgtype'],
  ['Error: unsupported content type "application/javascript"', 'cause.imgtype'],
  ['Error: 路径硬门拒绝：非完整绝对路径的产物路径，不能放行', 'cause.abspath'],
  ['Error: Client inspect query Slots.listSubTree has no connected Harness page', 'cause.offline'],
  ['Error: mcp-client(shakeink): server is disconnected', 'cause.offline'],
  ['Error: subagent limit reached (active child limit: 8)', 'cause.limit'],
  ['Error: read_page needs an http(s) "url"', 'cause.invalidargs'],
  ['Error: old_string and new_string must differ', 'cause.invalidargs'],
  ['Error: grep pattern rejected by ripgrep: regex parse error: look-around is not supported', 'cause.invalidargs'],
  ['read :: File does not exist.', 'cause.enoent'],
  ['Error: cannot resolve host "example.invalid"', 'cause.dns'],
  ['pwsh :: The tool call was interrupted after it was recorded, but no result was durably recorded', 'cause.abort'],
  ['job_kill :: Error: unknown job ch3-draft', 'cause.missing'],
  ['update_goal :: Error: no current goal', 'cause.missing'],
  ['edit :: Error: invalid escalation: justification is only valid together with sandbox_permissions', 'cause.invalidargs'],
  ['subagent :: Error: child LLM reasoning_effort requires both provider and model', 'cause.invalidargs'],
];

let failed = 0;
for (const [text, want] of cases) {
  const got = explainFailure(text);
  const ok = got === want;
  if (!ok) failed += 1;
  console.log((ok ? 'PASS' : 'FAIL') + '  ' + String(got) + '  <- ' + text.slice(0, 72));
}
// A session rule must match repeated failures across volatile details (seq,
// paths, numbers) while keeping a user's wording ahead of the built-in table.
const matcherSrc = src.slice(src.indexOf('function normalizeRuleText('), src.indexOf('function describeError('));
const matcherBody = matcherSrc.slice(0, matcherSrc.lastIndexOf('}') + 1);
const extra = new Function('isRecord', matcherBody + '\nreturn { normalizeRuleText, ruleHaystack, sessionRulePattern, matchSessionRule };')((v) => v !== null && typeof v === 'object' && !Array.isArray(v));
const ruleRecord = { message: 'tool failed at seq=17 on C:\\p\\a.md', code: 'INVALID_ARGUMENT', tool: 'edit', path: 'C:\\p\\a.md', args: '', raw: '' };
const rulePattern = extra.sessionRulePattern(ruleRecord);
const learnedRule = { id: 'cause.invalidargs|edit', pattern: rulePattern, causeZh: '参数错误', causeEn: 'bad args', nextZh: '处理建议：改参数', nextEn: 'Fix the args', enabled: true };
const matched = extra.matchSessionRule({ ...ruleRecord, message: 'tool failed at seq=99 on C:\\p\\b.md' }, [learnedRule]);
const notMatched = extra.matchSessionRule({ message: 'totally different', tool: 'read' }, [learnedRule]);
for (const [label, ok] of [
  ['session rule matches across volatile text', matched === learnedRule],
  ['session rule does not match unrelated failure', notMatched === undefined],
]) {
  if (!ok) failed += 1;
  console.log((ok ? 'PASS' : 'FAIL') + '  ' + label);
}
console.log(failed === 0 ? '\nall ' + cases.length + ' cases pass' : '\n' + failed + ' failing');
process.exit(failed === 0 ? 0 : 1);
