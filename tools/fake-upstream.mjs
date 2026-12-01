/* 本地假上游：模拟 OpenAI 兼容反代（opencode zen / kiro 的形态），给 agent 循环做端到端测试用。
 * 不是生产代码，不部署、不进 main/。
 *
 *   node tools/fake-upstream.mjs            # 单独起在 4010（手动 curl 调试）
 *   import { start, state } from './fake-upstream.mjs'   # 测试里内嵌使用
 *
 * 支持的开关（测试直接改 state）：
 *   state.oczenStatus / state.kiroStatus   该路径所有请求的状态码（429 用来测轮换）
 *   state.decide                           'json' | 'garbage' | '429' | '500'
 *   state.decideSearch / decideQuery / decideReason
 *   state.answer                           最终回答的正文
 *   state.decideCalls                      已收到的判定请求数（第 1 次用 decideSearch，之后默认 false）
 */
import http from 'node:http';

export const state = {
  oczenStatus: 200,
  kiroStatus: 200,
  ocfreeStatus: 200,
  decide: 'json',
  decideSearch: true,
  decideQuery: '沙丘 弗兰克·赫伯特',
  decideReason: '需要核对作者与出版信息',
  answer: '《沙丘》是弗兰克·赫伯特 1965 年出版的科幻长篇小说，讲的是厄拉科斯星球上的香料与家族兴衰。',
  /* 按 provider 覆盖回答（测「200 但正文空 → 换下一个」） */
  oczenAnswer: null,
  kiroAnswer: null,
  ocfreeAnswer: null,
  decideCalls: 0,
  /* 多轮判定脚本：数组里第 n 个决定第 n 次判定（用完后按 decideSearch=false 处理） */
  decidePlan: null,
  answerCalls: 0,
  /* 每个 provider 收到的回答请求数（oczen / kiro / ocfree） */
  calls: { oczen: 0, kiro: 0, ocfree: 0 },
  /* 测试用：最后一条回答请求的 messages（用来核对注入内容） */
  lastAnswerMessages: null,
};

const JSON_BODY = (o, status = 200) => {
  const s = JSON.stringify(o);
  return { status, body: s, type: 'application/json' };
};

function isDecideRequest(body) {
  const sys = (body.messages || [])
    .filter((m) => m && m.role === 'system')
    .map((m) => String(m.content || ''))
    .join('\n');
  return sys.includes('检索调度器');
}

function chunkText(text, size = 12) {
  const arr = [];
  const chars = [...String(text)];
  for (let i = 0; i < chars.length; i += size) arr.push(chars.slice(i, i + size).join(''));
  return arr.length ? arr : [''];
}

function writeSSE(res, text) {
  res.writeHead(200, {
    'content-type': 'text/event-stream; charset=utf-8',
    'cache-control': 'no-store',
    connection: 'keep-alive',
  });
  for (const part of chunkText(text)) {
    res.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: part } }] })}\n\n`);
  }
  res.write('data: [DONE]\n\n');
  res.end();
}

function handle(pathname, body, res) {
  const provider = pathname.startsWith('/oczen')
    ? 'oczen'
    : pathname.startsWith('/kiro')
      ? 'kiro'
      : pathname.startsWith('/ocfree')
        ? 'ocfree'
        : '';
  const status =
    provider === 'oczen'
      ? state.oczenStatus
      : provider === 'kiro'
        ? state.kiroStatus
        : provider === 'ocfree'
          ? state.ocfreeStatus
          : 0;

  if (provider) {
    if (state.calls[provider] == null) state.calls[provider] = 0;
    state.calls[provider] += 1;
  }

  if (!provider) {
    const out = JSON_BODY({ error: { message: 'unknown path' } }, 404);
    res.writeHead(out.status, { 'content-type': out.type });
    res.end(out.body);
    return;
  }

  if (pathname.endsWith('/models')) {
    const out = JSON_BODY({ data: [{ id: `${provider}-fake-model` }] });
    res.writeHead(out.status, { 'content-type': out.type });
    res.end(out.body);
    return;
  }

  if (status !== 200) {
    const out = JSON_BODY({ error: { message: `fake ${provider} ${status}` } }, status);
    res.writeHead(out.status, { 'content-type': out.type });
    res.end(out.body);
    return;
  }

  if (isDecideRequest(body)) {
    state.decideCalls += 1;
    if (state.decide === '429') {
      res.writeHead(429, { 'content-type': 'application/json', 'retry-after': '2' });
      res.end(JSON.stringify({ error: { message: 'fake decide 429' } }));
      return;
    }
    if (state.decide === '500') {
      res.writeHead(500, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: { message: 'fake decide 500' } }));
      return;
    }
    if (state.decide === 'garbage') {
      writeSSE(res, '这道题我不太会判断，你看着办吧。');
      return;
    }
    const plan = Array.isArray(state.decidePlan) ? state.decidePlan[state.decideCalls - 1] : null;
    if (plan) {
      writeSSE(res, JSON.stringify({ search: !!plan.search, query: plan.query || '', reason: plan.reason || '按计划' }));
      return;
    }
    const first = state.decideCalls === 1;
    const useSearch = first ? state.decideSearch : false;
    writeSSE(
      res,
      JSON.stringify({
        search: useSearch,
        query: useSearch ? state.decideQuery : '',
        reason: useSearch ? state.decideReason : '资料够用，不再检索',
      }),
    );
    return;
  }

  state.answerCalls += 1;
  state.lastAnswerMessages = body.messages || null;
  const text =
    provider === 'oczen' && state.oczenAnswer != null
      ? state.oczenAnswer
      : provider === 'kiro' && state.kiroAnswer != null
        ? state.kiroAnswer
        : provider === 'ocfree' && state.ocfreeAnswer != null
          ? state.ocfreeAnswer
          : state.answer;
  writeSSE(res, text);
}

export function start(port = 0) {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const chunks = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => {
        let body = {};
        try {
          body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
        } catch {
          body = {};
        }
        try {
          handle(new URL(req.url, 'http://127.0.0.1').pathname, body, res);
        } catch (e) {
          res.writeHead(500, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ error: { message: String(e && e.message) } }));
        }
      });
    });
    server.listen(port, '127.0.0.1', () => {
      const addr = server.address();
      resolve({
        port: addr.port,
        url: `http://127.0.0.1:${addr.port}`,
        close: () => new Promise((r) => server.close(r)),
      });
    });
  });
}

if (process.argv[1] && process.argv[1].endsWith('fake-upstream.mjs')) {
  const s = await start(Number(process.env.PORT || 4010));
  console.log(`fake upstream on ${s.url}  (/oczen/v1, /kiro/v1)`);
}
