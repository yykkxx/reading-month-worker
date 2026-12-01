/* 导读员 agent 循环（v4）：先判断要不要检索 → 检索 → 再思考 → … → 逐字回答。
 *
 * 这个文件只放「可展示的思考链」相关的纯逻辑：
 *   - 每档 effort 允许的检索轮数（low 0–1 / medium 1–2 / high 2–3）；
 *   - 「要不要检索」的轻量判定（模型回 JSON；解析失败 → 关键词启发式兜底）；
 *   - steps 记录器（对外只发 ≤24 字的步骤摘要，绝不发模型原始 reasoning token）。
 *
 * 不上传思考内容：reason 只用模型给的一句理由（并再次截短），没有理由就用固定短句。
 */

import { shouldWebSearch, questionIntent, sanitizeQuery } from './search.js';

export const SEARCH_MAX_HITS = 6;

const ROUNDS = { low: 1, medium: 2, high: 3 };

export function maxRoundsFor(effort) {
  return ROUNDS[effort] == null ? 2 : ROUNDS[effort];
}

/* 步骤短句（≤24 字，给用户看，不是 CoT） */
export const LABELS = {
  plan: '读懂问题',
  decide: '判断要不要查资料',
  reflect: '对照资料再想',
  compose: '开始回答',
};

const DECIDE_SYSTEM = [
  '你是「星图导读员」的检索调度器，只做一件事：判断回答用户问题之前是否需要联网检索。',
  '只输出一行 JSON，不要解释、不要 markdown 代码块：',
  '{"search":true或false,"query":"检索词","reason":"给用户看的一句短理由（不超过 20 字）"}',
  '',
  '判断规则：',
  '· 需要检索：具体书的作者 / 出版年 / 奖项 / 人物 / 结局 / 评价 / 背景等站外事实，或需要核对信息。query 用中文，尽量具体（书名 + 作者/年份等）。',
  '· 需要检索（重要）：问题里出现《书名》或具体书名，而这本书不在站内书目里 —— 你不知道它，必须查。',
  '· 不需要检索：寒暄；问站里有什么书 / 推荐 / 最热 / 分类 / 活动 / 投稿（站内书目已经有了）；怎么读书 / 怎么写读后感；模糊短句。',
  '· 已经在上一轮拿到资料且足够回答时，search 给 false，不要为了显得认真而重复检索。',
  '· reason 是一句给普通读者看的话，例如「需要核对作者和出版信息」。',
].join('\n');

function tailHistory(history, limit = 4) {
  return (Array.isArray(history) ? history : [])
    .filter((m) => m && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string' && m.content.trim())
    .slice(-limit)
    .map((m) => `${m.role === 'user' ? '用户' : '导读员'}：${m.content.slice(0, 200)}`);
}

/* 判定请求：轻量、短上下文、非流式 */
export function decideMessages({ question, history, prior = [] }) {
  const lines = [];
  const hist = tailHistory(history);
  if (hist.length) lines.push('【最近对话】', ...hist, '');
  lines.push('【这次的问题】', String(question || '').slice(0, 300));
  if (prior.length) {
    lines.push('', '【已经检索过的资料（标题）】');
    for (const p of prior.slice(-2)) {
      const titles = (p.hits || []).slice(0, 4).map((h) => h.title).join('；');
      lines.push(`· 检索「${p.query}」：${titles || '没有结果'}`);
    }
    lines.push('如果这些资料已经够回答，search 给 false。');
  }
  return [
    { role: 'system', content: DECIDE_SYSTEM },
    { role: 'user', content: lines.join('\n') },
  ];
}

/* 从模型输出里抠出 JSON；容错 ```json 代码块、前后废话、「search: true」这种残句 */
export function parseDecision(text) {
  const raw = String(text || '').trim();
  if (!raw) return null;

  const tryParse = (s) => {
    try {
      const o = JSON.parse(s);
      return o && typeof o === 'object' ? o : null;
    } catch {
      return null;
    }
  };

  let obj = tryParse(raw);
  if (!obj) {
    const fence = /```(?:json)?\s*([\s\S]*?)```/i.exec(raw);
    if (fence) obj = tryParse(fence[1].trim());
  }
  if (!obj) {
    const first = raw.indexOf('{');
    const last = raw.lastIndexOf('}');
    if (first >= 0 && last > first) obj = tryParse(raw.slice(first, last + 1));
  }
  if (!obj) {
    const m = /"search"\s*:\s*(true|false)/i.exec(raw);
    if (m) obj = { search: m[1].toLowerCase() === 'true' };
  }
  if (!obj) return null;
  if (typeof obj.search !== 'boolean') {
    if (obj.search === 'true') obj.search = true;
    else if (obj.search === 'false') obj.search = false;
    else return null;
  }
  return obj;
}

const REASON_OK = /^[\u4e00-\u9fa5a-zA-Z0-9，。、·：；（）() \s]{2,40}$/;

function cleanReason(reason, fallback) {
  let s = String(reason == null ? '' : reason)
    .replace(/[\r\n]+/g, ' ')
    .replace(/["“”'`]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!s || !REASON_OK.test(s)) return fallback;
  return [...s].slice(0, 24).join('');
}

/* 检索词清洗：去掉疑问词、事实名词与语气词，避免拿「《沙丘》的作者是谁？」整句去搜。
 * 注意：中文人名里的「·」（弗兰克·赫伯特）要保留，不能当标点删。 */
const LEAD_POLITE = /^(请问|想问一下|问一下|想问问|帮我|麻烦|你能|你可以|请)+/;
const FACT_NOUN =
  /(出版社|出版年份|出版年|出版时间|出版日期|首版年份|年份|作者|译者|主角|结局|评价|内容|简介|梗概|主题|背景|奖项|销量|页数|字数)/g;
const ASK_PHRASE = /((讲|说)(的)?(是)?(什么|啥|哪些|哪)|写了(什么|啥)|关于(什么|啥)|获得过(什么|哪些)|拿过(什么|哪些))/g;
const Q_PHRASE = /(是谁|是什么|是哪一年|哪一年|是哪年|哪年|多少|怎么样|怎么|如何|为什么|哪个|哪些|什么|啥)/g;
const TAIL_PARTICLE = /[的了吗呢啊呀吧么]+$/;

export function cleanSearchQuery(raw, fallback = '') {
  let q = sanitizeQuery(raw);
  q = q.replace(LEAD_POLITE, ' ');
  q = q.replace(FACT_NOUN, ' ');
  q = q.replace(ASK_PHRASE, ' ');
  q = q.replace(Q_PHRASE, ' ');
  q = q.replace(/[《》〈〉「」『』“”"？?！!。.，,；;：:、…~～]/g, ' ');
  q = q.replace(/\s+/g, ' ').trim();
  q = q.replace(TAIL_PARTICLE, '').trim();
  if (!q) q = sanitizeQuery(fallback || raw);
  return q.slice(0, 80);
}

/* 关键词启发式兜底：判定请求挂了 / 返回解析不了，都不能让整条回答挂掉 */
export function heuristicDecision(question, history, prior = []) {
  const q = String(question || '').trim();
  const intent = questionIntent(q, history);
  const want = shouldWebSearch(q, history);
  const query = cleanSearchQuery(q);
  const reason =
    intent === 'site'
      ? '先看站内书目'
      : intent === 'writing'
        ? '这类不用查资料'
        : intent === 'greeting'
          ? '先打个招呼'
          : want
            ? '需要核对书外的事实'
            : '问题比较宽泛，先不查';
  return {
    search: !!want && prior.length === 0,
    query: want ? query : '',
    reason: cleanReason(reason, want ? '需要核对书外的事实' : '先不查资料'),
    source: 'heuristic',
  };
}

/* 把模型的判定结果收敛成固定形状；不合法就返回 null，交给 heuristic */
export function normalizeDecision(obj, question, fallbackQuery = '') {
  if (!obj || typeof obj.search !== 'boolean') return null;
  const query = cleanSearchQuery(obj.query || fallbackQuery || question);
  if (obj.search && !query) return null;
  return {
    search: obj.search,
    query: obj.search ? query : '',
    reason: cleanReason(obj.reason, obj.search ? '需要核对书外的事实' : '资料够用，不再检索'),
    source: 'model',
  };
}

/* steps 里的 kind：给前端直接按类型渲染用（think / decide / search / answer） */
export function kindOf(id) {
  if (id === 'decide') return 'decide';
  if (id === 'search') return 'search';
  if (id === 'compose') return 'answer';
  return 'think';
}

/* ---------------- steps 记录器 ----------------
 * steps 按发生顺序记，随 done 一起发；每个 think 事件有 run → done。
 * 额外字段 seq / round 允许前端按顺序渲染（不改动契约里的既有字段语义）。 */
export function createStepTracker(send) {
  const steps = [];
  let seq = 0;

  function track(id, label, round = 0, detail = '') {
    seq += 1;
    const t0 = Date.now();
    const step = { id, kind: kindOf(id), label, status: 'run', round, seq };
    if (detail) step.detail = detail;
    steps.push(step);
    send({ type: 'think', id, label, detail: detail || undefined, status: 'run', round, seq });

    let ended = false;
    return {
      get seq() {
        return step.seq;
      },
      finish(extra = {}) {
        if (ended) return;
        ended = true;
        step.status = 'done';
        step.ms = Date.now() - t0;
        if (extra.detail) step.detail = extra.detail;
        send({
          type: 'think',
          id,
          status: 'done',
          ms: step.ms,
          round,
          seq: step.seq,
          detail: step.detail,
        });
      },
      fail(extra = {}) {
        if (ended) return;
        ended = true;
        step.status = 'error';
        step.ms = Date.now() - t0;
        if (extra.detail) step.detail = extra.detail;
        send({ type: 'think', id, status: 'error', ms: step.ms, round, seq: step.seq, detail: step.detail });
      },
    };
  }

  /* 非 think 类型的步骤（decide / search）也记进 steps，但只发对应的事件 */
  function record(id, label, extra = {}) {
    seq += 1;
    const step = {
      id,
      kind: kindOf(id),
      label,
      status: 'done',
      ms: extra.ms || 0,
      round: extra.round || 0,
      seq,
    };
    if (extra.detail) step.detail = extra.detail;
    // search 步骤额外带上 query / results，前端恢复会话时能重画资料列表
    if (extra.query) step.query = extra.query;
    if (Array.isArray(extra.results) && extra.results.length) step.results = extra.results;
    steps.push(step);
    return step;
  }

  function list() {
    return steps.map((s) => ({ ...s }));
  }

  return { track, record, list };
}
