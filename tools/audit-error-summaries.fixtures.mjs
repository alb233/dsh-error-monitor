/**
 * Regression cases for the folding rules the 会话报错 panel and the audit script
 * share. `node tools/audit-error-summaries.mjs --self-test` replays them and
 * compares the rendered card text, the attributed cause and the next-step
 * advice, so a rule change is caught without hand-building a session log.
 *
 * `cause` is the key the plugin's signature table attributes; `causeText` and
 * `nextText` are the card's wording in both locales ({ zh, en }). The wording
 * lives in client.js and is read from there at run time — if you change a
 * message there, update the expectation here in the same commit.
 *
 * Keep these in sync with `client.js`: the script mirrors it, and a deliberate
 * behaviour change should show up as a fixture diff in the same commit.
 */

export const CASES = [
  {
    name: 'turn error parses the provider envelope',
    events: [
      {
        type: 'assistant/message',
        seq: 1,
        time: 1,
        data: { turn: 1, step: 1, usage: { inputTokens: 177658, cacheReadTokens: 2688, outputTokens: 425 } },
      },
      {
        type: 'turn/end',
        seq: 2,
        time: 2,
        data: {
          turn: 1,
          step: 2,
          reason: {
            kind: 'error',
            error: {
              message: '400: {"message":"Invalid request parameter","type":"invalid_request_error","param":"","code":null}',
              code: 'INVALID_REQUEST',
            },
          },
        },
      },
    ],
    expect: [
      {
        source: 'turn',
        code: 'INVALID_REQUEST',
        message: 'Invalid request parameter (400)',
        usage: { input: 177658, cache: 2688 },
        cause: null,
        causeText: { zh: '', en: '' },
        nextText: {
          zh: '点卡片上的「直接修复」，让模型读原始事件和原文后动手修；别在参数上瞎试',
          en: 'Click "Fix it now" on the card so the model reads the original event and the raw payload, instead of guessing at the arguments',
        },
      },
    ],
  },
  {
    name: 'turn error without an envelope keeps the plain message',
    events: [
      {
        type: 'turn/end',
        seq: 1,
        time: 1,
        data: { turn: 2, step: 3, reason: { kind: 'error', error: { message: 'socket hang up', code: 'ECONNRESET' } } },
      },
    ],
    expect: [
      {
        source: 'turn',
        code: 'ECONNRESET',
        message: 'socket hang up [ECONNRESET]',
        cause: 'cause.reset',
        causeText: {
          zh: '请求中途连接断开：网络抖动或上游断流，直接重试即可',
          en: 'The connection dropped mid-request — network hiccup or the upstream stream died; just retry',
        },
        nextText: {
          zh: '检查网络、代理与 VPN 再重跑；连续失败就先停',
          en: 'Check network, proxy and VPN, then rerun; stop after repeated failures',
        },
      },
    ],
  },
  {
    name: 'tool failure drops model-facing escalation hints',
    events: [
      {
        type: 'tool/call',
        seq: 1,
        time: 1,
        data: { callId: 'call_1', name: 'edit', arguments: '{"file_path":"C:\\\\x\\\\README.md"}' },
      },
      {
        type: 'tool/result',
        seq: 2,
        time: 2,
        data: {
          callId: 'call_1',
          error: {},
          message: {
            toolCallId: 'call_1',
            content: [
              {
                type: 'text',
                text: '[sandbox: file access denied under workspace-write mode] [sandbox: escalation available — retry this exact operation once with sandbox_permissions (the narrative)]',
              },
            ],
          },
        },
      },
    ],
    expect: [
      {
        source: 'tool',
        code: null,
        message: 'edit · C:\\x\\README.md — [sandbox: file access denied under workspace-write mode]',
        cause: 'cause.sandbox',
        causeText: {
          zh: '被文件沙箱拒绝：该路径不在本会话可操作范围',
          en: 'The file sandbox rejected this path — it is outside this session’s reach',
        },
        nextText: {
          zh: '把文件放进工作区内，或给这一步提权后重跑',
          en: 'Put the file inside the workspace, or rerun this step with escalated permission',
        },
      },
    ],
  },
  {
    name: 'subagent notices: only abnormal ends are carded, closing words stay out',
    events: [
      {
        type: 'user/message',
        seq: 1,
        time: 1,
        data: {
          role: 'user',
          content: [
            {
              type: 'text',
              text: 'Background subagent aaaa1111-0000-0000-0000-000000000001 finished and will do no further work unless you send it more.',
            },
          ],
          source: { kind: 'subagent-settled', form: 'notice', senderSessionId: 'aaaa1111-0000-0000-0000-000000000001' },
          id: 'm1',
        },
      },
      {
        type: 'user/message',
        seq: 2,
        time: 2,
        data: {
          role: 'user',
          content: [
            {
              type: 'text',
              text: 'Background subagent bbbb2222-0000-0000-0000-000000000002 failed before it finished. Its closing message: I stopped at the second file.',
            },
          ],
          source: { kind: 'subagent-settled', form: 'notice', senderSessionId: 'bbbb2222-0000-0000-0000-000000000002' },
          id: 'm2',
        },
      },
      {
        type: 'user/message',
        seq: 3,
        time: 3,
        data: { role: 'user', content: [{ type: 'text', text: 'ordinary user message' }], id: 'm3' },
      },
    ],
    expect: [
      {
        source: 'subagent',
        code: null,
        message: 'subagent bbbb2222 — Background subagent bbbb2222-0000-0000-0000-000000000002 failed before it finished.',
        cause: null,
        causeText: { zh: '', en: '' },
        nextText: {
          zh: '点卡片上的「直接修复」，让模型读原始事件和原文后动手修；别在参数上瞎试',
          en: 'Click "Fix it now" on the card so the model reads the original event and the raw payload, instead of guessing at the arguments',
        },
      },
    ],
  },
  {
    name: 'repeated failures collapse into one group',
    events: [
      {
        type: 'tool/call',
        seq: 1,
        time: 1,
        data: { callId: 'call_1', name: 'edit', arguments: '{"file_path":"C:\\\\x\\\\README.md"}' },
      },
      ...[2, 3, 4].map((seq) => ({
        type: 'tool/result',
        seq,
        time: seq,
        data: {
          callId: 'call_1',
          error: {},
          message: {
            toolCallId: 'call_1',
            content: [{ type: 'text', text: '[sandbox: file access denied under workspace-write mode]' }],
          },
        },
      })),
    ],
    expect: [
      {
        source: 'tool',
        code: null,
        message: 'edit · C:\\x\\README.md — [sandbox: file access denied under workspace-write mode]',
        cause: 'cause.sandbox',
      },
      {
        source: 'tool',
        code: null,
        message: 'edit · C:\\x\\README.md — [sandbox: file access denied under workspace-write mode]',
        cause: 'cause.sandbox',
      },
      {
        source: 'tool',
        code: null,
        message: 'edit · C:\\x\\README.md — [sandbox: file access denied under workspace-write mode]',
        cause: 'cause.sandbox',
      },
    ],
    expectGroups: [
      {
        count: 3,
        seqs: [4, 3, 2],
        cause: 'cause.sandbox',
        // From the third identical failure the advice stops offering the same call again.
        nextText: {
          zh: '先别重发这次调用——把文件放进工作区内，或给这一步提权后重跑',
          en: 'Stop resending this call — Put the file inside the workspace, or rerun this step with escalated permission',
        },
      },
    ],
  },
  {
    name: 'a missing file from the file tools is enoent, not an HTTP 404',
    events: [
      {
        type: 'tool/call',
        seq: 1,
        time: 1,
        data: { callId: 'call_1', name: 'read', arguments: '{"file_path":"C:\\\\x\\\\docs\\\\upgrade-guide\\\\README.md"}' },
      },
      {
        type: 'tool/result',
        seq: 2,
        time: 2,
        data: {
          callId: 'call_1',
          error: { name: 'FsError', code: 'FS_NOT_FOUND' },
          message: {
            toolCallId: 'call_1',
            isError: true,
            content: [
              {
                type: 'text',
                text: 'Error: cannot read "C:\\x\\docs\\upgrade-guide\\README.md": not found',
              },
            ],
          },
        },
      },
    ],
    expect: [
      {
        source: 'tool',
        code: 'FS_NOT_FOUND',
        message: 'read · C:\\x\\docs\\upgrade-guide\\README.md — cannot read "C:\\x\\docs\\upgrade-guide\\README.md": not found',
        cause: 'cause.enoent',
        causeText: {
          zh: '路径不存在：文件或目录名写错，或该文件尚未创建',
          en: 'The path does not exist — the file or directory is misnamed or was never created',
        },
        nextText: {
          zh: '路径写错或文件没了：先列目录确认',
          en: 'The path is wrong or the file is gone — list the directory first',
        },
      },
    ],
  },
  {
    name: 'a refused compression says which refusal it was, not "anchors aged out"',
    events: [
      {
        type: 'tool/call',
        seq: 1,
        time: 1,
        data: { callId: 'call_1', name: 'compress', arguments: '{}' },
      },
      {
        type: 'tool/result',
        seq: 2,
        time: 2,
        data: {
          callId: 'call_1',
          error: {},
          message: {
            toolCallId: 'call_1',
            content: [{ type: 'text', text: 'Compression refused: Total compressible content too small (1200 chars < 5000).' }],
          },
        },
      },
    ],
    expect: [
      {
        source: 'tool',
        code: null,
        message: 'compress — Compression refused: Total compressible content too small (1200 chars < 5000).',
        cause: 'cause.compresssmall',
        causeText: {
          zh: '没有折叠：要压的范围不足最小可压缩量（5000 字符），调用在动手前就被拒了',
          en: 'Nothing was folded: the ranges held less than the minimum compressible size (5000 chars), so the call was refused before any work',
        },
        nextText: {
          zh: '把更多内容并进一次调用（多几条消息、超过 5000 字符），或干脆不压这段',
          en: 'Fold more into one call (several messages, over 5000 chars), or leave the range uncompressed',
        },
      },
    ],
  },
];
