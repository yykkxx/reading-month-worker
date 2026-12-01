# reading-month-ai

COSMO 读书月「问书」的 AI 后端（纯 API Worker，无前端）。

> **归档说明（2026-12-01）**：上游 Cloudflare 资源已拆除——Pages 项目 `reading-month` 与
> Worker `reading-month-ai` 均已删除，线上不再有 `reading-month.pages.dev` / `*.workers.dev`
> 入口。本仓库只作源码存档；要再跑起来按下面「部署」一节重新创建账号侧资源即可。
> 注意源码内含系统提示词与免费车道的请求指纹，公开前请自行评估。

## 结构

```
worker-ai/
├── deploy.sh          # 纯 curl 部署（不装 wrangler），成功后确认 workers.dev 仍关闭
├── API-V4.md          # 前后端契约 v4（思考链 think/decide/search + agent 循环 + 上游四档）★现行
├── API-V3.md          # 前后端契约 v3（v4 仍兼容，保留为基线）
├── API-V2.md          # 前后端契约 v2（model/effort/usage/status；v3 全部向后兼容）
├── PROBE.md           # 四个免密钥上游的实测报告（2026-11-29）
├── src/
│   ├── index.js       # 路由 /chat、/health、/probe；内部密钥；SSE；agent 循环编排
│   ├── agent.js       # 思考链：检索轮数、判定提示词/解析/启发式兜底、steps 记录器
│   ├── prompt.js      # 系统提示词 + 思考强度提示 + 站内匹配块 + 输入/输出审核
│   ├── providers.js   # 上游四档：免费车道(ocfree) / 自建反代(oczen·kiro) / Workers AI / 公共兜底；冷却、轮换、SSE 解析
│   ├── search.js      # 联网检索（≤6 条）+ 注入清洗 + 事件载荷
│   ├── gate.js        # Durable Object：单 IP 限流 + 全局并发排队 + 每日额度 + usage 快照
│   └── catalog.js     # 站内 60 本书快照（由 main/mock/api/feed.json 生成）+ 站内检索函数
├── tools/
│   ├── fake-upstream.mjs  # 本地假上游（OpenAI 兼容 + 429/垃圾判定开关），只在本地跑
│   ├── agent-test.mjs     # 端到端测试（18 项）：事件序列 / 多轮检索 / 429 轮换 / 免费车道 / 判定降级 / Workers AI
│   └── local-proxy.mjs    # 本机反代（零依赖）：把 OpenCode 免费车道跑在住宅 IP 上，给页面或 Worker 用
├── package.json       # type:module（给本地测试用，不发 npm）
```

## 部署

```bash
cd worker-ai
CF_ACC=<账号 ID> CLOUDFLARE_API_TOKEN=<令牌> ./deploy.sh            # 上传脚本（含 agent.js）+ 关闭 workers.dev
./deploy.sh --dev      # 临时开 workers.dev 调试（调完必须再跑一次普通部署关掉）
```

v4 起 `deploy.sh` 会自动加 `"ai":{"binding":"AI"}`（Workers AI）并把 `OPENCODE_ZEN_*` / `KIRO_*` / `CF_MODELS`
从**当前 shell 环境**读成绑定（没设置就不加，绝不写死密钥）。

**免费车道（2026-12-01 起）**：`ocfree` 档内置，不需要任何环境变量——Worker 自己带官方 CLI 指纹
（`Authorization: Bearer public` + `ses_` 会话 + `traceparent`）去 `https://opencode.ai/inference/openai/v1`。
额度按**出口 IP** 算：Cloudflare 共享出口实测常年 429（`FreeUsageLimitError`），所以它通常是
「一次快速失败 → 冷却 → 落 Workers AI」。想真吃到额度有两种办法：
1. 本机跑 `node tools/local-proxy.mjs --port 8899`（零依赖），页面设置里填 `http://127.0.0.1:8899/v1`；
2. 把它用隧道/VPS 暴露成 https，然后 `OPENCODE_FREE_PROXY=https://<域名>/v1 ./deploy.sh`。
`OPENCODE_FREE=0` 可整组关掉；`OPENCODE_FREE_MODELS=a,b` 可写死模型清单。

需要的两样东西（都不进仓库）：

- `CLOUDFLARE_API_TOKEN` —— Cloudflare API 令牌（Workers 写 + 账号读）
- `~/.rm-internal-key` —— Pages Function 与 Worker 之间的内部密钥（48 位十六进制，没现成的会自动生成）

改完密钥要**两边都更新**：`./deploy.sh` 重传 Worker，然后
`PATCH /accounts/<acc>/pages/projects/reading-month` 写入 `deployment_configs.production.env_vars.INTERNAL_KEY`，
再触发一次 Pages 部署（环境变量只在部署时生效）。

## 上游（四档，优先级从高到低）

| 档 | provider | 配置 | 说明 |
| --- | --- | --- | --- |
| 0 免费车道 | `ocfree` | `OPENCODE_FREE_PROXY`（可选）/ `OPENCODE_FREE_MODELS`（可选） | 内置官方 CLI 指纹直打 opencode Zen，免密钥；`OPENCODE_FREE=0` 整组关 |
| 1 自建反代 | `oczen` | `OPENCODE_ZEN_BASE` / `_KEY` / `_MODELS` | opencode zen free 反代（OpenAI 兼容）。缺变量整组跳过 |
| 1 自建反代 | `kiro` | `KIRO_BASE` / `KIRO_KEY` / `KIRO_MODEL`(或 `KIRO_MODELS`) | kiro free 反代。缺变量整组跳过 |
| 2 Workers AI | `cf` | `deploy.sh` 的 AI binding（`CF_MODELS` 可覆盖模型链） | 默认 llama-3.3-70b-fp8-fast / llama-4-scout-17b / qwen3.8-27b；没有 binding 整组跳过 |
| 3 公共兜底 | `kilo` / `pollinations` / `ovh` / `keylessai` | 免密钥（Kilo 字面量 `anonymous`） | 原样保留，auto 链尾部；线上目前主要靠 Kilo |

- 429 / 402 / 5xx / 超时 / 200 但正文空 → 立刻换下一个并记冷却；冷却时长按厂商配（oczen 90s、kiro 120s、cf 120s、kilo 240s、pollinations 48s、ovh 45s、keylessai 600s）。
- Workers AI 的 `3040` / quota / capacity 错误**当 429 处理**，冷却后切公共池。
- 「本地」在 Worker 侧指环境变量里配置的**可达地址**；浏览器直连本地网关那段在 `main/js/ai-local.js`。
- 模型清单、auto 顺序、冷却策略都在 `src/providers.js`；实测细节见 `PROBE.md`。

## 接口

**v4 契约见 [`API-V4.md`](./API-V4.md)**（v2/v3 字段全部保留，前端可按 `capabilities.agent` 启用思考链）：

- `GET /chat` → `{ok, live, limits, effort, models, providers, search, capabilities, site, usage}`
  - `capabilities`：`{siteBooks, tools, refs:true, suggest:true, agent:{decide,thinkChain,searchRounds}}`
  - `models` 只列真的配置了的候选：`auto` / `oczen:*` / `kiro:*` / `cf:*` / 公共兜底
- `GET /chat?usage=1` → `{ok, usage}`（Pages Function 保留 query）
- `POST /chat` `{messages, model?, effort?}` → `text/event-stream`：
  `meta` → `think(plan)` → `decide` → `search(run/done)` → `think(reflect)` → … → `think(compose)` → `delta`* → `done{steps,toolRounds,refs,suggest,search,modelKey}`；错误 `error`
  - 第二次 `meta` 在上游**真的吐出第一个字**时才发，带 `modelKey`（实际服务的候选，如 `oczen:deepseek-v4.1-flash-free`）
  - `done` 带 `refs`（正文提到的站内书 ≤3，含 `postId`）、`suggest`（2–3 条中文追问）、`search`（`{ok,hits,backend}` 或 `null`）
- agent 循环：先轻量判定「要不要检索」（模型回 JSON，失败降级启发式）→ 检索（≤6 条，只给标题/域名/摘要）→ 结果当数据注入再思考 → 0–3 轮（low 1 / medium 2 / high 3）→ 逐字回答
- 站内匹配始终注入系统消息并优先于联网结果；站内/写作/寒暄/模糊短句的启发式判定不联网
- 本站闸门 429 带 `code` / `retryAfter` / `usage`；上游全挂是 SSE `error` 事件
- 探针（内部）：`GET /api/chat?probe=<INTERNAL_KEY>&provider=kilo|list=<provider>|search=<关键词>`
- 均需 `x-rm-key: <INTERNAL_KEY>`（Pages Function 自动补）；IP 由 Pages 用 `x-rm-ip` 传进来

Worker 没有 route、workers.dev 关闭，只有 Pages 项目的服务绑定 `AI_WORKER` 能调它。

## 配置项（`deploy.sh` 里的 plain_text 绑定）

| 名 | 默认 | 说明 |
| --- | --- | --- |
| `PER_MINUTE` / `PER_HOUR` | 4 / 25 | 单 IP 频率 |
| `DAILY_BUDGET` | 800 | 本站全局每天请求数（**不是**上游额度） |
| `MAX_CONCURRENCY` | 3 | 同时进行的上游请求 |
| `WAIT_MS` | 3500 | 排队等待上限，超时回 429 busy |
| `BUDGET_MS` | 22000 | 整个「轮换所有上游 + 工具轮」的时间预算 |
| `SEARCH_ENABLED` / `SEARCH_MS` | 1 / 2600 | 关掉联网检索就设 0 |
| `OPENCODE_ZEN_*` / `KIRO_*` / `CF_MODELS` | 空 | 可选：本地反代与 Workers AI 模型链，见 `deploy.sh` 顶部注释 |

本地自测：`node tools/agent-test.mjs`（内嵌假上游，离线跑完整事件序列 / 429 轮换 / 判定降级 / Workers AI 适配）。
