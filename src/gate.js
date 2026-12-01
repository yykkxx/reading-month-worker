/* 并发闸门 + 限流 + 每日额度。单实例 DO，全局排队。
 * 所有计数都在这里，Pages 与浏览器看不到任何额度逻辑。
 * v2：/enter 与 /usage 都会返回一份 usage，供页面显示「今天还剩多少次」。 */

export class Gate {
  constructor(state, env) {
    this.state = state;
    this.env = env;
    this.inflight = 0;
    this.ipMin = new Map();
    this.ipHour = new Map();
    this.dayKey = '';
    this.dayCount = 0;
    this.ready = this.load();
  }

  async load() {
    try {
      const d = await this.state.storage.get('day');
      if (d && d.d) {
        this.dayKey = d.d;
        this.dayCount = d.n | 0;
      }
    } catch {
      /* 冷启动失败就当 0 */
    }
  }

  static dayOf(now) {
    // 用北京时间算「今天」，避免 UTC 0 点（北京 8 点）重置得莫名其妙
    return new Date(now + 8 * 3600 * 1000).toISOString().slice(0, 10);
  }

  prune(minute, hour) {
    for (const k of this.ipMin.keys()) {
      const m = Number(k.split('|')[1]);
      if (m < minute - 2) this.ipMin.delete(k);
    }
    for (const k of this.ipHour.keys()) {
      const h = Number(k.split('|')[1]);
      if (h < hour - 1) this.ipHour.delete(k);
    }
  }

  ensureDay(now) {
    const day = Gate.dayOf(now);
    if (this.dayKey !== day) {
      this.dayKey = day;
      this.dayCount = 0;
    }
  }

  /* 给前端的额度快照。不会写入存储。 */
  snapshot(o, ipRaw) {
    const now = Date.now();
    this.ensureDay(now);
    const ip = String(ipRaw || 'unknown').slice(0, 64);
    const minute = Math.floor(now / 60000);
    const hour = Math.floor(now / 3600000);
    const mc = this.ipMin.get(`${ip}|${minute}`) || 0;
    const hc = this.ipHour.get(`${ip}|${hour}`) || 0;
    const budget = o.dailyBudget | 0;
    const perMinute = o.perMinute | 0;
    const perHour = o.perHour | 0;
    return {
      dayBudget: budget,
      dayUsed: this.dayCount,
      dayLeft: Math.max(0, budget - this.dayCount),
      minuteLimit: perMinute,
      minuteLeft: Math.max(0, perMinute - mc),
      hourLimit: perHour,
      hourLeft: Math.max(0, perHour - hc),
      resetInSeconds: 60 - (Math.floor(now / 1000) % 60),
    };
  }

  async enter(o) {
    await this.ready;
    const now = Date.now();
    const ip = (o.ip || 'unknown').slice(0, 64);
    const minute = Math.floor(now / 60000);
    const hour = Math.floor(now / 3600000);
    const mk = `${ip}|${minute}`;
    const hk = `${ip}|${hour}`;

    this.ensureDay(now);
    const day = this.dayKey;

    const mc = this.ipMin.get(mk) || 0;
    if (mc >= o.perMinute) {
      return {
        ok: false,
        reason: 'minute',
        retryAfter: 60 - (Math.floor(now / 1000) % 60),
        usage: this.snapshot(o, ip),
      };
    }
    const hc = this.ipHour.get(hk) || 0;
    if (hc >= o.perHour) {
      return { ok: false, reason: 'hour', retryAfter: 600, usage: this.snapshot(o, ip) };
    }

    if (this.dayCount >= o.dailyBudget) {
      return { ok: false, reason: 'quota', retryAfter: 1800, usage: this.snapshot(o, ip) };
    }

    const t0 = Date.now();
    while (this.inflight >= o.maxConcurrency) {
      if (Date.now() - t0 > o.waitMs) {
        return { ok: false, reason: 'busy', retryAfter: 3, usage: this.snapshot(o, ip) };
      }
      await new Promise((r) => setTimeout(r, 150));
    }

    this.inflight += 1;
    this.ipMin.set(mk, mc + 1);
    this.ipHour.set(hk, hc + 1);
    this.dayCount += 1;
    this.prune(minute, hour);
    try {
      await this.state.storage.put('day', { d: day, n: this.dayCount });
    } catch {
      /* 忽略 */
    }
    return { ok: true, waited: Date.now() - t0, usage: this.snapshot(o, ip) };
  }

  leave() {
    this.inflight = Math.max(0, this.inflight - 1);
  }

  async fetch(req) {
    const url = new URL(req.url);
    if (url.pathname === '/enter') {
      const o = await req.json();
      return Response.json(await this.enter(o));
    }
    if (url.pathname === '/leave') {
      this.leave();
      return Response.json({ ok: true });
    }
    if (url.pathname === '/usage') {
      const o = await req.json();
      await this.ready;
      return Response.json({ ok: true, usage: this.snapshot(o, o.ip) });
    }
    if (url.pathname === '/stats') {
      await this.ready;
      return Response.json({ inflight: this.inflight, day: this.dayKey, used: this.dayCount });
    }
    return Response.json({ error: 'not_found' }, { status: 404 });
  }
}
