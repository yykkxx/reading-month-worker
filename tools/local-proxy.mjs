#!/usr/bin/env node
/* ==========================================================================
 * local-proxy.mjs —— 本机反代（零依赖 Node ≥18）
 *
 * 为什么需要它：OpenCode Zen 的免费额度按**出口 IP** 算。Cloudflare Worker 的
 * 共享出口基本常年被限流（实测 429 FreeUsageLimitError），换成家宽出口通常还有额度。
 * 这个脚本把免费车道在本机跑起来，给两种用法：
 *
 *   1) 同机浏览器直连：问书页设置里填 http://127.0.0.1:8899/v1
 *      （js/ai-local.js 走这个地址，事件与后端 SSE 同构）
 *   2) 给线上 Worker 用：把本机端口用隧道暴露成 https 地址，然后
 *      OPENCODE_FREE_PROXY=https://<隧道域名>/v1 ./deploy.sh
 *      ——注意 Worker 访问不到 127.0.0.1，必须公网可达。
 *
 * 接口（OpenAI 兼容）：
 *   GET  /health                 → {ok, session, models}
 *   GET  /v1/models              → 上游免费模型清单（过滤 -free / 常驻免费 id）
 *   POST /v1/chat/completions    → 原样转发（含 SSE），429 原样传回
 *   ANY  /kiro/v1/*              → 只有设置了 KIRO_BASE（+KIRO_KEY）才挂载
 *
 * 用法：
 *   node tools/local-proxy.mjs                 # 127.0.0.1:8899
 *   node tools/local-proxy.mjs --host 0.0.0.0 --port 8899
 *   KIRO_BASE=https://... KIRO_KEY=... node tools/local-proxy.mjs
 *
 * 隧道（任选其一）：
 *   cloudflared tunnel --url http://127.0.0.1:8899
 *   # 或用路由器端口映射 / frp / tailscale funnel
 * ========================================================================== */
import http from 'node:http';
import crypto from 'node:crypto';

const UPSTREAM = process.env.OPENCODE_FREE_BASE || 'https://opencode.ai/inference/openai';
const KIRO_BASE = (process.env.KIRO_BASE || '').replace(/\/+$/, '');
const KIRO_KEY = process.env.KIRO_KEY || '';
const BASE62 = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
const FREE_ALWAYS = new Set(['big-pickle', 'space-bunny-free', 'union-alpha']);

const args = process.argv.slice(2);
const argOf = (name, dflt) => {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] ? args[i + 1] : dflt;
};
const HOST = argOf('--host', '127.0.0.1');
const PORT = Number(argOf('--port', '8899'));

/* ses_ + 12 hex + 14 base62：hex 段 = ~(now*0x1000+seq) 的低 6 字节，官方门会解时间戳 */
function mintSession() {
  const value = ~(BigInt(Date.now()) * 0x1000n + 1n);
  let hex = '';
  for (let i = 0; i < 6; i += 1) {
    hex += Number((value >> BigInt(40 - 8 * i)) & 0xffn)
      .toString(16)
      .padStart(2, '0');
  }
  let tail = '';
  for (const b of crypto.randomBytes(14)) tail += BASE62[b % 62];
  return `ses_${hex}${tail}`;
}

const SESSION = mintSession();
const PROJECT = crypto.createHash('sha256').update(`opencode-project\0${SESSION}`).digest('hex').slice(0, 40);

function upHeaders(accept) {
  const t = crypto.randomBytes(32).toString('hex');
  return {
    'content-type': 'application/json',
    authorization: 'Bearer public',
    'user-agent': 'opencode/latest/2.2.3/cli',
    'x-opencode-client': 'cli',
    'x-opencode-session-id': SESSION,
    'x-opencode-project': PROJECT,
    'x-session-affinity': SESSION,
    'x-session-id': SESSION,
    'x-opencode-session': SESSION,
    traceparent: `00-${t.slice(0, 32)}-${t.slice(32, 48)}-01`,
    b3: `${t.slice(0, 32)}-${t.slice(32, 48)}-1-${t.slice(48)}`,
    accept: accept || '*/*',
  };
}

const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);

function send(res, status, obj, extra) {
  const body = typeof obj === 'string' ? obj : JSON.stringify(obj);
  res.writeHead(status, {
    'content-type': typeof obj === 'string' ? 'text/plain; charset=utf-8' : 'application/json; charset=utf-8',
    'access-control-allow-origin': '*',
    'cache-control': 'no-store',
    ...(extra || {}),
  });
  res.end(body);
}

async function pipe(res, upstream) {
  res.writeHead(upstream.status, {
    'content-type': upstream.headers.get('content-type') || 'text/event-stream; charset=utf-8',
    'access-control-allow-origin': '*',
    'cache-control': 'no-store',
    'x-accel-buffering': 'no',
  });
  if (!upstream.body) return res.end();
  const reader = upstream.body.getReader();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      res.write(Buffer.from(value));
    }
  } catch (e) {
    log('stream aborted:', e.message);
  } finally {
    res.end();
  }
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > 256 * 1024) {
        reject(new Error('body too large'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
  const p = url.pathname.replace(/\/+$/, '') || '/';

  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      'access-control-allow-origin': '*',
      'access-control-allow-methods': 'GET, POST, OPTIONS',
      'access-control-allow-headers': '*',
      'access-control-max-age': '86400',
    });
    return res.end();
  }

  if (p === '/health') {
    return send(res, 200, { ok: true, upstream: UPSTREAM, session: SESSION.slice(0, 16) + '…', kiro: !!KIRO_BASE });
  }

  if (p === '/v1/models' && req.method === 'GET') {
    try {
      const r = await fetch(`${UPSTREAM}/v1/models`, { headers: upHeaders('application/json') });
      const text = await r.text();
      if (!r.ok) return send(res, r.status, text);
      const d = JSON.parse(text);
      const ids = (d.data || [])
        .map((m) => m.id)
        .filter((id) => /-free$/i.test(id) || FREE_ALWAYS.has(id));
      return send(res, 200, { object: 'list', data: ids.map((id) => ({ id, object: 'model' })) });
    } catch (e) {
      return send(res, 502, { error: { message: String(e.message || e) } });
    }
  }

  if (p === '/v1/chat/completions' && req.method === 'POST') {
    let body;
    try {
      body = await readBody(req);
    } catch (e) {
      return send(res, 413, { error: { message: String(e.message || e) } });
    }
    const t0 = Date.now();
    try {
      const upstream = await fetch(`${UPSTREAM}/v1/chat/completions`, {
        method: 'POST',
        headers: upHeaders(req.headers.accept || 'text/event-stream'),
        body,
      });
      let model = '';
      try {
        model = JSON.parse(body).model || '';
      } catch {
        /* 忽略 */
      }
      log(`chat ${upstream.status} ${Date.now() - t0}ms ${model}`);
      if (!upstream.ok) {
        const text = await upstream.text();
        return send(res, upstream.status, text, { 'retry-after': upstream.headers.get('retry-after') || '' });
      }
      return pipe(res, upstream);
    } catch (e) {
      log('chat error:', e.message);
      return send(res, 502, { error: { message: String(e.message || e) } });
    }
  }

  if (KIRO_BASE && p.startsWith('/kiro/v1/')) {
    const tail = p.slice('/kiro'.length);
    const body = req.method === 'POST' ? await readBody(req) : undefined;
    try {
      const upstream = await fetch(KIRO_BASE + tail, {
        method: req.method,
        headers: {
          'content-type': 'application/json',
          accept: req.headers.accept || 'text/event-stream',
          ...(KIRO_KEY ? { authorization: `Bearer ${KIRO_KEY}` } : {}),
        },
        body,
      });
      log(`kiro ${upstream.status} ${tail}`);
      if (!upstream.ok) return send(res, upstream.status, await upstream.text());
      return pipe(res, upstream);
    } catch (e) {
      return send(res, 502, { error: { message: String(e.message || e) } });
    }
  }

  return send(res, 404, { error: { message: 'not found', paths: ['/health', '/v1/models', '/v1/chat/completions'] } });
});

server.listen(PORT, HOST, () => {
  log(`local-free-lane proxy → ${UPSTREAM}`);
  log(`listening http://${HOST}:${PORT}  (浏览器直连填 http://127.0.0.1:${PORT}/v1)`);
  log('给线上 Worker 用：OPENCODE_FREE_PROXY=https://<公网>/v1 ./deploy.sh（Worker 到不了 127.0.0.1）');
  if (KIRO_BASE) log(`kiro lane → ${KIRO_BASE}`);
});