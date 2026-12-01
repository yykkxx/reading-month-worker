/* 上游调用 v4：四组上游，按优先级排
 *
 *  0) 免费车道（Worker 内置、免密钥）
 *     - ocfree 直打 opencode zen（官方 CLI 指纹，Authorization: Bearer public）；
 *              额度按出口 IP 算，Cloudflare 共享出口常 429，故通常快速失败后冷却。
 *  a) local-openai（Worker 侧可选：指向自建/隧道暴露的 OpenAI 兼容反代）
 *     - oczen  opencode zen free 反代（base 形如 https://<host>/v1，
 *              模型名形如 opencode-zen/deepseek-v4.1-flash-free）
 *     - kiro   kiro free 反代（kiro2api 这类，同样 OpenAI 兼容）
 *     全部由环境变量驱动：OPENCODE_ZEN_BASE / _KEY / _MODELS，KIRO_BASE / _KEY / _MODEL(S)。
 *     缺变量 → 整组跳过，不报错、不写死任何密钥。这是「本地网页端优先」的第一档。
 *  b) workers-ai（Worker 侧第二档）
 *     - AI binding（deploy.sh 里 "ai":{"binding":"AI"}），env.AI.run() 适配成同一套流式接口。
 *     没有 binding（本地 node / 没加绑定时）→ 整组跳过。限额错误（3040 / quota）当 429 冷却。
 *  c) public（最后一档公共兜底，线上目前主要靠它）
 *     - Kilo 匿名层 / Pollinations / OVHcloud / KeylessAI，原样保留。
 *
 * 轮换策略（沿用 v3，实测结论见 PROBE.md）：
 *   - 每个「厂商 + 模型」是一个候选，按用户选的 model / auto 顺序排；
 *   - 429 / 402 / 5xx / 超时 / 连不上 / 200 但正文空 → 立刻换下一个，并记冷却；
 *   - 冷却时长按厂商配（rateLimitedMs），不直接 sleep 上游给的 retry-after（OVH 会给 32 天）；
 *   - 成功一次也做软冷却（refillMs），避免下一次必然撞限额；
 *   - 判定请求（decide）也走同一套 planChain/orderChain/openOne，429 不会废掉整条回答。
 */

export const EFFORT_DEFAULT = 'medium';
export const EFFORTS = [
  { value: 'low', label: '低', hint: '答得快，最多查 1 轮' },
  { value: 'medium', label: '中', hint: '默认，平衡速度与准确' },
  { value: 'high', label: '高', hint: '多轮检索，答得慢一些' },
];

/* ---------------- 公共免密钥兜底（c 组，保留不动） ---------------- */
const PUBLIC_PROVIDERS = {
  kilo: {
    base: 'https://api.kilo.ai/api/openrouter',
    chatPath: '/chat/completions',
    modelsPath: '/models',
    auth: 'bearer',
    key: 'anonymous',
    supportsTools: true,
    reasoning: 'openrouter', // 认 reasoning:{effort:"high"}
    refillMs: 1500,
    rateLimitedMs: 240_000,
    rateLimitAllModels: true,
  },
  pollinations: {
    base: 'https://text.pollinations.ai/openai',
    chatPath: '',
    modelsPath: '',
    auth: 'none',
    supportsTools: false,
    refillMs: 46_000, // 免费档 1 次 / 45 秒 / IP
    rateLimitedMs: 48_000,
    rateLimitAllModels: true,
  },
  ovh: {
    base: 'https://oai.endpoints.kepler.ai.cloud.ovh.net/v1',
    chatPath: '/chat/completions',
    modelsPath: '/models',
    auth: 'none',
    supportsTools: false,
    refillMs: 31_000, // 每模型 2 RPM
    rateLimitedMs: 45_000,
    rateLimitAllModels: false,
  },
  keylessai: {
    base: 'https://keylessai.thryx.workers.dev/v1',
    chatPath: '/chat/completions',
    modelsPath: '/models',
    auth: 'bearer',
    key: 'not-needed',
    supportsTools: false,
    refillMs: 4_000,
    rateLimitedMs: 60_000,
    rateLimitAllModels: false,
  },
};

export const PUBLIC_MODELS = [
  { key: 'kilo:auto', provider: 'kilo', model: 'kilo-auto/free', label: 'Kilo · 自动路由' },
  { key: 'kilo:nem', provider: 'kilo', model: 'nvidia/nemotron-3-ultra-550b-a55b:free', label: 'Kilo · Nemotron Ultra' },
  { key: 'kilo:ernie', provider: 'kilo', model: 'baidu/ernie-5.5-flash-preview:free', label: 'Kilo · 文心 ERNIE' },
  { key: 'ovh:mistral', provider: 'ovh', model: 'Mistral-Small-3.2-24B-Instruct-2506', label: 'OVH · Mistral Small' },
  { key: 'ovh:llama', provider: 'ovh', model: 'Meta-Llama-3_3-70B-Instruct', label: 'OVH · Llama 3.3 70B' },
  { key: 'ovh:gptoss', provider: 'ovh', model: 'gpt-oss-20b', label: 'OVH · gpt-oss 20B' },
  { key: 'pollinations:fast', provider: 'pollinations', model: 'openai-fast', label: 'Pollinations · Fast' },
  { key: 'keylessai:cf', provider: 'keylessai', model: '@cf/meta/llama-3.3-70b-instruct-fp8-fast', label: 'KeylessAI · Llama 3.3' },
];

/* auto 链的公共兜底顺序：先快且中文好的，撞同一个池就换；OVH 三个模型轮流用（每模型 2 RPM）。
 * keylessai:cf 暂不进 auto：实测从 Cloudflare 侧 530 / 1016（域名解析失败），等恢复再打开。 */
const PUBLIC_AUTO = [
  'kilo:auto',
  'ovh:mistral',
  'kilo:nem',
  'ovh:llama',
  'pollinations:fast',
  'ovh:gptoss',
  'kilo:ernie',
];

/* ---------------- b 组：Workers AI 默认模型链 ----------------
 * 只用 instruct 系（不要推理型：会把 token 全花在 reasoning，正文空）。
 * 可用 CF_MODELS 环境变量覆盖（逗号分隔）。 */
export const CF_DEFAULT_MODELS = [
  '@cf/meta/llama-3.3-70b-instruct-fp8-fast',
  '@cf/meta/llama-4-scout-17b-16e-instruct',
  '@cf/qwen/qwen3.8-27b',
];

const CF_PROVIDER = {
  kind: 'workers-ai',
  supportsTools: false,
  refillMs: 500,
  rateLimitedMs: 120_000, // 账号级日额度 / 3040 一眼，冷却久一点，切公共池
  rateLimitAllModels: true,
};

/* ---------------- 工具函数 ---------------- */
function envStr(env, name) {
  const v = env && env[name];
  return typeof v === 'string' ? v.trim() : '';
}

function envList(env, name) {
  const raw = envStr(env, name);
  if (!raw) return [];
  return raw
    .split(/[,\n]/)
    .map((s) => s.trim())
    .filter(Boolean)
    .slice(0, 12);
}

/* 模型 id → 稳定短 key：opencode-zen/deepseek-v4.1-flash-free → deepseek-v4.1-flash-free
 * 只去掉 vendor 前缀和 `:free` 后缀，保留模型名里的 -free（kiro-free 这类要看得出来）。 */
export function slugOf(modelId) {
  let s = String(modelId || '')
    .trim()
    .replace(/^@cf\//, '')
    .replace(/:free$/i, '');
  const parts = s.split('/').filter(Boolean);
  s = parts[parts.length - 1] || s;
  s = s.replace(/[^a-z0-9._-]+/gi, '-').replace(/-+/g, '-').replace(/^-|-$/g, '');
  return s.slice(0, 32) || 'model';
}

function joinChat(base) {
  const b = String(base || '').replace(/\/+$/, '');
  if (!b) return '';
  if (/\/chat\/completions$/.test(b)) return b;
  return b + '/chat/completions';
}

function joinModels(base) {
  const b = String(base || '').replace(/\/+$/, '');
  if (!b) return '';
  if (/\/chat\/completions$/.test(b)) return b.replace(/\/chat\/completions$/, '/models');
  if (/\/v1$/.test(b)) return b + '/models';
  return b + '/v1/models';
}

/* a 组：本地网页端反代（Worker 侧通过环境变量指向可达地址；浏览器直连那一段在 main/js/ai-local.js） */
function localGroup(env) {
  const out = [];

  const ocBase = envStr(env, 'OPENCODE_ZEN_BASE');
  const ocKey = envStr(env, 'OPENCODE_ZEN_KEY');
  const ocModels = envList(env, 'OPENCODE_ZEN_MODELS');
  if (ocBase && ocKey && ocModels.length) {
    for (const model of ocModels) {
      out.push({
        key: `oczen:${slugOf(model)}`,
        label: `Zen · ${slugOf(model)}`,
        provider: 'oczen',
        kind: 'http',
        base: ocBase,
        chatPath: '/chat/completions',
        modelsPath: '/models',
        auth: 'bearer',
        apiKey: ocKey,
        model,
        supportsTools: true,
        reasoning: '',
        refillMs: 1200,
        rateLimitedMs: 90_000, // free 池限额，冷却 90s 再回来试
        rateLimitAllModels: true,
      });
    }
  }

  const kiroBase = envStr(env, 'KIRO_BASE');
  const kiroKey = envStr(env, 'KIRO_KEY');
  const kiroModels = envList(env, 'KIRO_MODELS');
  const kiroOne = envStr(env, 'KIRO_MODEL');
  if (kiroOne) kiroModels.unshift(kiroOne);
  if (kiroBase && kiroKey && kiroModels.length) {
    for (const model of [...new Set(kiroModels)]) {
      out.push({
        key: `kiro:${slugOf(model)}`,
        label: `Kiro · ${slugOf(model)}`,
        provider: 'kiro',
        kind: 'http',
        base: kiroBase,
        chatPath: '/chat/completions',
        modelsPath: '/models',
        auth: 'bearer',
        apiKey: kiroKey,
        model,
        supportsTools: false,
        reasoning: '',
        refillMs: 1200,
        rateLimitedMs: 120_000, // kiro free 轮次额度，冷却 2 分钟
        rateLimitAllModels: true,
      });
    }
  }

  return out;
}

/* ---------------- c 组：OpenCode Zen 免费车道（本站服务端自己反代，匿名无 Key） ----------------
 * 需求原文：「优先选择本地网页端运行 OpenCode zen free 反代和 kiro free，如果 local
 * 没有额度则使用 workers ai」。这一组就是那个「反代」——只不过反代放在我们自己的
 * Worker 里跑，不依赖访问者设备上装任何东西（浏览器里那套本机网关已经默认关闭）。
 *
 * 上游事实（2026-11 实测）：
 *   - 地址：https://opencode.ai/inference/openai/v1（/models、/chat/completions）
 *   - 鉴权：Authorization: Bearer public（匿名凭据，不需要注册、不需要 Key）
 *   - 指纹：User-Agent 必须是 opencode/latest/<semver>/cli；x-opencode-session 必须是
 *     ses_ + 12 hex + 14 base62，且 hex 段要能解出一个「近期」时间戳（倒序位）；
 *     另外官方 CLI 还会带 x-opencode-client / x-opencode-project / traceparent / b3。
 *   - 额度：按**出口 IP** 计。超了回 429 + Retry-After（实测 1.5 小时），窗口内
 *     整组冷却，自动落到 Workers AI —— 就是需求里的「没额度就用 workers ai」。
 * 免费模型清单跟随上游 /models 刷新（10 分钟），拿不到就用静态兜底，永远不空。
 */
const FREE_BASE = 'https://opencode.ai/inference/openai/v1';
const FREE_UA = 'opencode/latest/2.2.3/cli';
const FREE_FALLBACK_MODELS = ['deepseek-v4.1-flash-free', 'mimo-v2.6-flash-free', 'big-pickle'];
/** 上游清单里不带 -free 后缀、但确实免费的 id */
const FREE_ALWAYS = new Set(['big-pickle', 'space-bunny-free', 'union-alpha']);
const FREE_TTL = 10 * 60 * 1000;
const FREE_FAIL_TTL = 5 * 60 * 1000;
const BASE62 = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
/** 免费车道只留这几首「能写中文长回答」的，按优先级排 */
const FREE_PRIORITY = ['deepseek-v4.1-flash-free', 'mimo-v2.6-flash-free', 'big-pickle'];

const freeState = { at: 0, models: [], probing: false, status: 0, error: '', at_: 0 };
let freeSession = '';
let freeProject = '';

/** ses_ + 12 hex + 14 base62：hex 段 = ~(now*0x1000+seq) 的低 6 字节，官方门会解时间戳 */
function mintFreeSession() {
  const value = ~(BigInt(Date.now()) * 0x1000n + 1n);
  let hex = '';
  for (let i = 0; i < 6; i += 1) {
    hex += Number((value >> BigInt(40 - 8 * i)) & 0xffn)
      .toString(16)
      .padStart(2, '0');
  }
  const rnd = crypto.getRandomValues(new Uint8Array(14));
  let tail = '';
  for (const b of rnd) tail += BASE62[b % 62];
  return `ses_${hex}${tail}`;
}

function hexOf(bytes) {
  let out = '';
  for (const b of bytes) out += b.toString(16).padStart(2, '0');
  return out;
}

async function sha256Hex(text) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return hexOf(new Uint8Array(buf));
}

/** 官方 CLI 的请求头（每请求换 traceparent，session 与 project 在 isolate 内固定） */
export async function freeHeaders() {
  if (!freeSession) freeSession = mintFreeSession();
  if (!freeProject) freeProject = (await sha256Hex('opencode-project\0' + freeSession)).slice(0, 40);
  const t = hexOf(crypto.getRandomValues(new Uint8Array(32)));
  const trace = t.slice(0, 32);
  const span = t.slice(32, 48);
  const parent = t.slice(48);
  return {
    'content-type': 'application/json',
    authorization: 'Bearer public',
    'user-agent': FREE_UA,
    'x-opencode-client': 'cli',
    'x-opencode-session-id': freeSession,
    'x-opencode-project': freeProject,
    'x-session-affinity': freeSession,
    'x-session-id': freeSession,
    'x-opencode-session': freeSession,
    traceparent: `00-${trace}-${span}-01`,
    b3: `${trace}-${span}-1-${parent}`,
    accept: '*/*',
  };
}

function isFreeId(id) {
  const s = String(id || '');
  return /-free$/i.test(s) || FREE_ALWAYS.has(s);
}

/** 免费车道当前可用的模型 id：环境变量 > 上游清单 > 静态兜底 */
export function freeModels(env) {
  const raw = envList(env, 'OPENCODE_FREE_MODELS');
  if (raw.length) return raw.slice(0, 8);
  if (freeState.models.length) return freeState.models;
  return FREE_FALLBACK_MODELS;
}

/** 免费车道开着没有（OPENCODE_FREE=0 可整组关掉） */
export function freeEnabled(env) {
  return envStr(env, 'OPENCODE_FREE') !== '0';
}

/** 探测状态给 /probe 用 */
export function freeStatus() {
  return {
    at: freeState.at,
    status: freeState.status,
    error: freeState.error,
    models: freeState.models.slice(0, 8),
  };
}

async function refreshFreeModels(env) {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), 4000);
  try {
    const res = await fetch(`${FREE_BASE}/models`, { headers: await freeHeaders(), signal: ac.signal });
    freeState.status = res.status;
    if (!res.ok) {
      freeState.error = `HTTP ${res.status}`;
      return;
    }
    const text = await res.text();
    const d = JSON.parse(text);
    const arr = Array.isArray(d) ? d : d.data || d.models || [];
    const ids = arr
      .map((m) => (typeof m === 'string' ? m : m && (m.id || m.name)))
      .filter((id) => isFreeId(id));
    if (!ids.length) {
      freeState.error = 'no_free_ids';
      return;
    }
    const rank = (id) => {
      const i = FREE_PRIORITY.indexOf(id);
      return i >= 0 ? i : 99;
    };
    ids.sort((a, b) => rank(a) - rank(b));
    freeState.models = ids.slice(0, 6);
    freeState.error = '';
  } catch (e) {
    freeState.status = 0;
    freeState.error = String((e && e.message) || e).slice(0, 120);
  } finally {
    clearTimeout(timer);
  }
}

/** 惰性刷新：不阻塞当前请求，下一个请求就能用上新清单 */
export function kickFreeRefresh(env) {
  if (!freeEnabled(env)) return;
  const now = Date.now();
  const ttl = freeState.models.length ? FREE_TTL : FREE_FAIL_TTL;
  if (freeState.probing || now - freeState.at < ttl) return;
  freeState.at = now;
  freeState.probing = true;
  refreshFreeModels(env)
    .catch(() => {
      /* 刷新失败不影响请求 */
    })
    .finally(() => {
      freeState.probing = false;
    });
}

/* a2 组：免费车道候选（kind 仍是 http，只是请求头要换成官方 CLI 指纹） */
function freeGroup(env) {
  if (!freeEnabled(env)) return [];
  kickFreeRefresh(env);
  const base = envStr(env, 'OPENCODE_FREE_PROXY') || FREE_BASE;
  const tag = envStr(env, 'OPENCODE_FREE_PROXY') ? '自建' : 'Zen';
  return freeModels(env)
    .slice(0, 6)
    .map((model) => ({
      key: `ocfree:${slugOf(model)}`,
      label: `${tag} · ${slugOf(model)}`,
      provider: 'ocfree',
      kind: 'http',
      base,
      chatPath: '/chat/completions',
      modelsPath: '/models',
      auth: 'none',
      apiKey: '',
      model,
      supportsTools: false,
      reasoning: '',
      refillMs: 1500,
      rateLimitedMs: 90_000,
      rateLimitAllModels: true, // 免费额度按 IP 算，一个模型 429 就是整条车道没额度
    }));
}

/* b 组：Workers AI（没有 AI binding 就整组跳过） */
function cfGroup(env) {
  const ai = env && env.AI;
  if (!ai || typeof ai.run !== 'function') return [];
  const models = envList(env, 'CF_MODELS');
  const list = models.length ? models : CF_DEFAULT_MODELS;
  return list.slice(0, 6).map((model) => ({
    key: `cf:${slugOf(model)}`,
    label: `CF · ${slugOf(model)}`,
    provider: 'cf',
    kind: 'workers-ai',
    base: '',
    chatPath: '',
    modelsPath: '',
    auth: 'none',
    apiKey: '',
    model,
    supportsTools: false,
    reasoning: '',
    ...CF_PROVIDER,
  }));
}

function publicCandidates() {
  return PUBLIC_MODELS.map((m) => {
    const p = PUBLIC_PROVIDERS[m.provider];
    return {
      key: m.key,
      label: m.label,
      provider: m.provider,
      kind: 'http',
      base: p.base,
      chatPath: p.chatPath || '',
      modelsPath: p.modelsPath || '',
      auth: p.auth,
      apiKey: p.key || '',
      model: m.model,
      supportsTools: !!p.supportsTools,
      reasoning: p.reasoning || '',
      refillMs: p.refillMs || 0,
      rateLimitedMs: p.rateLimitedMs || 60_000,
      rateLimitAllModels: !!p.rateLimitAllModels,
    };
  });
}

/* 当前环境可用的全部候选（含公共兜底）。每次请求重算，环境变量变了立即生效。 */
export function allCandidates(env) {
  return [...freeGroup(env), ...localGroup(env), ...cfGroup(env), ...publicCandidates()];
}

/* GET /api/chat 的 models：auto 在最前，然后免费车道 → 本地反代 → Workers AI → 公共兜底。
 * 只列真的配置了的（缺环境变量/缺 binding 的组不会出现）。 */
export function modelList(env) {
  const free = freeGroup(env);
  const local = localGroup(env);
  const cf = cfGroup(env);
  const out = [{ key: 'auto', provider: 'auto', label: '自动（推荐）', note: '免费车道 → 本地反代 → Workers AI → 公共池' }];
  for (const c of free) out.push({ key: c.key, provider: c.provider, label: c.label, note: '' });
  for (const c of local) out.push({ key: c.key, provider: c.provider, label: c.label, note: '' });
  for (const c of cf) out.push({ key: c.key, provider: c.provider, label: c.label, note: '' });
  for (const m of PUBLIC_MODELS) out.push({ key: m.key, provider: m.provider, label: m.label, note: '' });
  return out;
}

/* 服务端视角的上游分组（/health、GET.models 的 note、探针都用它） */
export function providerGroups(env) {
  const free = freeGroup(env);
  const local = localGroup(env);
  const cf = cfGroup(env);
  return {
    freeLane: free.length > 0,
    freeModels: free.map((c) => c.model),
    local: [...new Set(local.map((c) => c.provider))],
    workersAi: cf.length > 0,
    public: Object.keys(PUBLIC_PROVIDERS),
    total: free.length + local.length + cf.length + PUBLIC_MODELS.length,
  };
}

export function effortList() {
  return EFFORTS.map((e) => ({ ...e }));
}

export function normalizeEffort(v) {
  const s = String(v || '').trim().toLowerCase();
  return EFFORTS.some((e) => e.value === s) ? s : EFFORT_DEFAULT;
}

export function normalizeModel(env, v) {
  const s = String(v || '').trim();
  return modelList(env).some((m) => m.key === s) ? s : 'auto';
}

/* 运维探针用：把每个具体模型都列成候选（不含 auto） */
export function probeTargets(env) {
  return allCandidates(env);
}

/* auto 顺序：免费车道 → 本地反代 → Workers AI → 公共兜底。用户选中的模型排第一。 */
export function planChain(env, modelKey) {
  const free = freeGroup(env);
  const local = localGroup(env);
  const cf = cfGroup(env);
  const byKey = new Map([...free, ...local, ...cf, ...publicCandidates()].map((c) => [c.key, c]));
  const autoOrder = [
    ...free.map((c) => c.key),
    ...local.map((c) => c.key),
    ...cf.map((c) => c.key),
    ...PUBLIC_AUTO,
  ];
  const picked = normalizeModel(env, modelKey);
  const order = picked === 'auto' ? autoOrder.slice() : [picked, ...autoOrder.filter((k) => k !== picked)];

  const seen = new Set();
  const chain = [];
  for (const key of order) {
    const c = byKey.get(key);
    if (!c) continue;
    const sig = c.provider + '|' + c.model;
    if (seen.has(sig)) continue;
    seen.add(sig);
    chain.push(c);
  }
  return chain;
}

export function chatUrl(c) {
  if (c.kind === 'workers-ai') return '';
  return joinChat(c.base || '');
}

export function modelsUrl(c) {
  if (c.kind === 'workers-ai' || !c.modelsPath) return '';
  return joinModels(c.base || '');
}

/* ---------------- 冷却表 ---------------- */
const cooling = new Map(); // key -> 恢复时间戳（单个 isolate 内有效，够用且不占 DO 存储）

function coolingNow(key) {
  return (cooling.get(key) || 0) > Date.now();
}

function coolFor(key, ms) {
  const until = Date.now() + ms;
  if (until > (cooling.get(key) || 0)) cooling.set(key, until);
}

/* 冷却中的排到后面，但仍有后备（全部冷却时按原顺序硬试） */
export function orderChain(chain) {
  const hot = chain.filter((c) => !coolingNow(c.key));
  const cold = chain.filter((c) => coolingNow(c.key));
  return [...hot, ...cold];
}

/* 外部（index.js / agent.js）也可以手动冷却某个候选，比如「打开了却一个字都不吐」 */
export function cooldown(c, ms) {
  if (c && c.key) coolFor(c.key, ms);
}

/** 测试用：清空冷却表（生产没有任何地方调它） */
export function resetCooling() {
  cooling.clear();
}

export function cooldownAll(env, provider, ms) {
  for (const c of allCandidates(env)) if (c.provider === provider) coolFor(c.key, ms);
}

const TOKENS = { low: 320, medium: 470, high: 780 };
const TEMPS = { low: 0.5, medium: 0.6, high: 0.66 };

export const TOOL_DEFS = [
  {
    type: 'function',
    function: {
      name: 'site_search',
      description:
        '查 COSMO 读书月站内的 60 本书（书名/作者/分类/点赞/评论/帖子 id）。问「站里有什么」「推荐哪本」「最热/高赞」「某个分类」或想核对站内数字时优先用它；返回的是站内真实数据，可以直接引用。',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: '关键词：书名、作者、分类或主题，例如“科幻”“余华”“孤独”' },
          category: {
            type: 'string',
            description: '可选，限定分类：科幻 / 小说 / 历史 / 诗歌 / 人文 / 社科 / 生化 / 成长',
          },
          sort: {
            type: 'string',
            enum: ['likes', 'comments', 'views'],
            description: '可选排序，默认 likes（点赞）；也可按 comments（评论）或 views（浏览）',
          },
        },
        required: ['query'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'web_search',
      description:
        '检索互联网上的公开资料，用来核对站外事实（作者、出版年、奖项、书评观点、人物与背景等）。站内书目能回答的问题不要用它；最多调用两次；查询词用中文，尽量具体。',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: '检索词，例如“《百年孤独》 出版年 作者”' },
        },
        required: ['query'],
      },
    },
  },
];

function requestBody(c, messages, effort, useTools, override) {
  const maxTokens = override && override.maxTokens ? override.maxTokens : TOKENS[effort] || TOKENS.medium;
  const temperature =
    override && override.temperature != null ? override.temperature : TEMPS[effort] == null ? TEMPS.medium : TEMPS[effort];
  const body = {
    model: c.model,
    messages,
    stream: true,
    max_tokens: maxTokens,
    temperature,
  };
  if (useTools && c.supportsTools) {
    body.tools = TOOL_DEFS;
    body.tool_choice = 'auto';
  }
  // 只有 Kilo 认 OpenRouter 式 reasoning:{effort}；低/中档干脆不发（默认就几乎不思考）
  if (c.reasoning === 'openrouter' && effort === 'high') {
    body.reasoning = { effort: 'high' };
  }
  return body;
}

async function parseFailure(res) {
  let text = '';
  try {
    text = (await res.text()).slice(0, 500);
  } catch {
    text = '';
  }
  const raw = Number(res.headers.get('retry-after') || 0);
  // OVH 的 retry-after 是年度配额口径（2811076 秒），超过 10 分钟的一律不认
  const retryAfter = Number.isFinite(raw) && raw > 0 && raw <= 600 ? raw : 0;
  return { status: res.status, text, retryAfter };
}

function applyCooldown(env, c, status, body, retryAfter) {
  const coolSameProvider = (ms) => {
    if (c.rateLimitAllModels) {
      for (const cand of allCandidates(env)) {
        if (cand.provider === c.provider) coolFor(cand.key, ms);
      }
    } else {
      coolFor(c.key, ms);
    }
  };
  if (status === 402) {
    // Pollinations：限额在响应文本里写 "Retry after 39s"
    const m = /retry after\s+(\d+)\s*s/i.exec(body || '');
    coolSameProvider(m ? (Number(m[1]) + 3) * 1000 : c.rateLimitedMs);
    return;
  }
  if (status === 429) {
    // 免费车道按出口 IP 记额度：Retry-After 常见 1~6 小时，别 90 秒后又去撞墙
    if (c.provider === 'ocfree') {
      const wait = retryAfter ? Math.min(retryAfter, 6 * 3600) * 1000 : 30 * 60 * 1000;
      coolSameProvider(Math.max(wait, 10 * 60 * 1000));
      return;
    }
    const wait = retryAfter ? retryAfter * 1000 : c.rateLimitedMs;
    coolSameProvider(wait);
    return;
  }
  if (status === 530) {
    // Cloudflare 1016/530：对方域名解析不了（KeylessAI 目前就是这样），别每轮都白试
    coolFor(c.key, 600_000);
  } else if (status >= 500 || status === 0) {
    coolFor(c.key, 45_000);
  } else if (status === 400 || status === 422) {
    coolFor(c.key, 20_000);
  }
}

/* ---------------- Workers AI：env.AI.run() → OpenAI 兼容 SSE ---------------- */
function aiErrorStatus(e) {
  const msg = String((e && (e.message || e)) || '');
  // 3040 = 每日额度/神经元用尽；quota / capacity / rate limit 也按限速处理
  if (/3040|quota|rate.?limit|capacity|too many/i.test(msg)) return 429;
  if (/timeout|timed out|aborted/i.test(msg)) return 0;
  return 502;
}

/* 把 Workers AI 的流（SSE: {"response":"…"}）转成 OpenAI 兼容 SSE，交给 readSSE() 统一解析 */
function aiStreamToSSE(stream) {
  const enc = new TextEncoder();
  const dec = new TextDecoder();
  return new ReadableStream({
    async start(ctl) {
      const reader = stream.getReader();
      let buf = '';
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          buf += dec.decode(value, { stream: true });
          let i;
          while ((i = buf.indexOf('\n')) >= 0) {
            const line = buf.slice(0, i).replace(/\r$/, '');
            buf = buf.slice(i + 1);
            if (!line.startsWith('data:')) continue;
            const p = line.slice(5).trim();
            if (!p || p === '[DONE]') continue;
            let o;
            try {
              o = JSON.parse(p);
            } catch {
              continue;
            }
            let text = '';
            if (typeof o.response === 'string') text = o.response;
            else if (o.choices && o.choices[0] && o.choices[0].delta) text = o.choices[0].delta.content || '';
            if (!text) continue;
            ctl.enqueue(
              enc.encode(`data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: String(text) } }] })}\n\n`),
            );
          }
        }
        ctl.enqueue(enc.encode('data: [DONE]\n\n'));
      } catch (e) {
        ctl.enqueue(enc.encode(`data: ${JSON.stringify({ error: { message: String((e && e.message) || e) } })}\n\n`));
      } finally {
        try {
          ctl.close();
        } catch {
          /* 已关闭 */
        }
      }
    },
  });
}

async function openWorkersAI(env, c, messages, effort, override) {
  const req = requestBody(c, messages, effort, false, override);
  let out;
  try {
    out = await env.AI.run(c.model, {
      messages: req.messages,
      stream: true,
      max_tokens: req.max_tokens,
      temperature: req.temperature,
    });
  } catch (e) {
    const status = aiErrorStatus(e);
    const err = new Error(`upstream_${status}`);
    err.status = status;
    err.retryAfter = 0;
    err.body = String((e && e.message) || e).slice(0, 300);
    applyCooldown(env, c, status, err.body, 0);
    throw err;
  }
  if (c.refillMs && !(override && override.softCool === false)) coolFor(c.key, c.refillMs);
  const res = new Response(aiStreamToSSE(normalizeAiStream(out)), {
    status: 200,
    headers: { 'content-type': 'text/event-stream; charset=utf-8' },
  });
  return { res, usedTools: false };
}

/* AI.run 可能是 ReadableStream / 字符串 / 对象 / AsyncIterable：统一成「Workers AI SSE」流 */
function normalizeAiStream(out) {
  const enc = new TextEncoder();
  if (out && typeof out.getReader === 'function') return out;
  if (typeof out === 'string') {
    return new ReadableStream({
      start(ctl) {
        ctl.enqueue(enc.encode(`data: ${JSON.stringify({ response: out })}\n\n`));
        ctl.close();
      },
    });
  }
  if (out && typeof out[Symbol.asyncIterator] === 'function') {
    return new ReadableStream({
      async start(ctl) {
        try {
          for await (const part of out) {
            ctl.enqueue(enc.encode(`data: ${JSON.stringify({ response: typeof part === 'string' ? part : '' })}\n\n`));
          }
        } finally {
          ctl.close();
        }
      },
    });
  }
  const response = out && (out.response || (out.result && out.result.response)) ? String(out.response || out.result.response) : '';
  return new ReadableStream({
    start(ctl) {
      if (response) ctl.enqueue(enc.encode(`data: ${JSON.stringify({ response })}\n\n`));
      ctl.close();
    },
  });
}

/* 打开一条上游；4xx 参数不兼容时逐级降级（去掉 tools）再试一次 */
export async function openOne(c, messages, effort, wantTools, signal, env, override) {
  if (c.kind === 'workers-ai') return openWorkersAI(env, c, messages, effort, override);

  const variants = [];
  if (wantTools && c.supportsTools) variants.push({ tools: true });
  variants.push({ tools: false });

  let last = null;
  for (const v of variants) {
    const headers = c.provider === 'ocfree'
      ? { ...(await freeHeaders()), accept: 'text/event-stream' }
      : (() => {
          const h = { 'content-type': 'application/json', accept: 'text/event-stream' };
          h['user-agent'] = 'COSMO-ReadingMonth/4.0';
          if (c.auth === 'bearer' && c.apiKey) h.authorization = `Bearer ${c.apiKey}`;
          return h;
        })();
    const ctl = c.provider === 'ocfree' ? new AbortController() : null;
    const ctlTimer = ctl ? setTimeout(() => ctl.abort(), 8000) : null;
    let res;
    try {
      res = await fetch(chatUrl(c), {
        method: 'POST',
        headers,
        body: JSON.stringify(requestBody(c, messages, effort, v.tools, override)),
        signal: ctl ? ctl.signal : signal,
      });
    } catch (e) {
      if (ctlTimer) clearTimeout(ctlTimer);
      const err = new Error(`upstream_timeout`);
      err.status = e && e.name === 'AbortError' ? 0 : 0;
      err.retryAfter = 0;
      err.body = String((e && e.message) || e).slice(0, 200);
      if (c.provider === 'ocfree') {
        // 超时也算「这条车道现在不好使」，冷却 10 分钟再试，本轮直接换下一档
        coolFor(c.key, 10 * 60 * 1000);
      }
      throw err;
    }
    if (ctlTimer) clearTimeout(ctlTimer);
    if (res.ok) {
      if (c.refillMs && !(override && override.softCool === false)) coolFor(c.key, c.refillMs);
      return { res, usedTools: v.tools };
    }
    last = await parseFailure(res);
    // 只有「参数不被接受」才降级重试；限速 / 5xx 直接换上游
    if (!(last.status === 400 || last.status === 422)) break;
  }

  const err = new Error(`upstream_${last ? last.status : 'unknown'}`);
  err.status = last ? last.status : 0;
  err.retryAfter = last ? last.retryAfter : 0;
  err.body = last ? last.text : '';
  if (last) applyCooldown(env, c, last.status, last.text, last.retryAfter);
  throw err;
}

/* 逐行解析 OpenAI 兼容 SSE，产出 {type:'text'|'tool'|'end'|'finish'} */
export async function* readSSE(res) {
  if (!res.body || typeof res.body.getReader !== 'function') {
    yield { type: 'end' };
    return;
  }
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = '';
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      let idx;
      while ((idx = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, idx).replace(/\r$/, '');
        buf = buf.slice(idx + 1);
        if (!line.startsWith('data:')) continue;
        const payload = line.slice(5).trim();
        if (!payload) continue;
        if (payload === '[DONE]') {
          yield { type: 'end' };
          return;
        }
        let obj;
        try {
          obj = JSON.parse(payload);
        } catch {
          continue;
        }
        if (obj.error && obj.error.message) {
          yield { type: 'error', message: String(obj.error.message).slice(0, 200) };
          continue;
        }
        const ch = (obj.choices || [])[0];
        if (!ch) continue;
        const d = ch.delta || ch.message || {};
        if (typeof d.content === 'string' && d.content) yield { type: 'text', text: d.content };
        if (Array.isArray(d.tool_calls) && d.tool_calls.length) yield { type: 'tool', calls: d.tool_calls };
        if (ch.finish_reason) yield { type: 'finish', reason: ch.finish_reason };
      }
    }
    yield { type: 'end' };
  } finally {
    try {
      await reader.cancel();
    } catch {
      /* 已关闭 */
    }
  }
}

/* 把模型吐出的 tool_calls 增量拼成完整调用 */
export function mergeToolCalls(store, calls) {
  for (const part of calls) {
    const i = Number(part.index || 0);
    const cur = store[i] || (store[i] = { id: '', name: '', args: '' });
    if (part.id) cur.id = part.id;
    const fn = part.function || {};
    if (fn.name) cur.name = fn.name;
    if (typeof fn.arguments === 'string') cur.args += fn.arguments;
  }
  return store;
}

/* ---------------- 非流式小请求（判定 / 轻量分类）：走同一套轮换与冷却 ---------------- */
export async function completeOnce(env, messages, { effort = 'low', maxTokens = 120, temperature = 0.2, deadline = 0, signal } = {}) {
  const chain = orderChain(planChain(env, 'auto'));
  const failures = [];
  for (const c of chain) {
    if (deadline && Date.now() > deadline) break;
    let opened;
    try {
      opened = await openOne(c, messages, effort, false, signal, env, { maxTokens, temperature, softCool: false });
    } catch (e) {
      failures.push(`${c.key}:${(e && e.status) || 'err'}`);
      continue;
    }
    let text = '';
    let errored = false;
    try {
      for await (const ev of readSSE(opened.res)) {
        if (ev.type === 'text') text += ev.text;
        else if (ev.type === 'error') {
          errored = true;
          break;
        }
      }
    } catch {
      errored = true;
    }
    if (errored) {
      failures.push(`${c.key}:stream`);
      continue;
    }
    if (!text.trim()) {
      failures.push(`${c.key}:empty`);
      cooldown(c, 30_000);
      continue;
    }
    return { ok: true, text, key: c.key, label: c.label, failures };
  }
  return { ok: false, text: '', key: '', label: '', failures };
}
