# 免密钥 OpenAI 兼容上游探测报告

探测时间：2026-11-29 19:07–19:24（Asia/Shanghai），本机 Linux 容器环境，`curl --max-time 60`，全部原始响应落盘在 `/tmp/probe/`。
被测：Kilo Code 匿名层、OVHcloud AI Endpoints、Pollinations、KeylessAI（不可达）。
约定：本文件只做结论与证据摘要，不含任何凭据。

---

## ① 结论摘要

1. **Kilo 匿名层可用，且是唯一「中文质量 + tools + 思考参数 + 流式」四项齐全的上游**：`Authorization: Bearer anonymous` 直连 `https://api.kilo.ai/api/openrouter/chat/completions`。但它是**上游共享池 TPM 限流**，不是按 IP 的 RPM——**快速连发 5 次，第 3 次就 429**，无 `Retry-After`、无 `x-ratelimit-*` 头，约 5–7 分钟后自愈。
2. **推理型模型在这个项目里是负资产**：`nvidia/nemotron-3.5-lightning:free` 在 max_tokens=300 与 900 两种设置下都是 `finish_reason=length`、**正文全空**，token 全被 reasoning 吃掉；OVH `Qwen3.6-27B` 同样 300 tokens 全是 reasoning。Worker 现有 `max_tokens:420` + `BUDGET_MS:16000` 的组合会直接踩这个坑。
3. **OVHcloud 免 Key 可用，质量最好（Llama-3.3-70B / Mistral-Small-3.2 中文干净且不带思考混正文）**，但 2 RPM 是真的严：429 体是 `{"message":"API rate limit exceeded"}`，`retry-after: 2811076`（荒谬值，别解析），`x-ratelimit-remaining-year: 0` 在 200 响应里也照样出现（不可信）。
4. **Pollinations 的限额形态是 402 而不是 429**：免费档 **1 次 / 45 秒 / IP**，超额回 `402 FREE_LIMIT`，`message` 里才带「Retry after 39s」。`providers.js` 现在只对 429/5xx 冷却，**402 会漏网**。可用的 OpenAI 兼容根只有 `https://text.pollinations.ai/openai`。
5. **tools 不是短板**：Kilo 三个模型、OVH `gpt-oss-20b` 都真的回 `tool_calls`（含流式分片），**没有一个 400**。Pollinations 带 `tools` 定义也 200（但不带 Key 时不真的走工具，只回 content）。
6. **KeylessAI 本机不可达**（`curl: (28) Connection timed out after 25002 ms`，workers.dev 在本机网络不可达），需部署后从 Cloudflare Worker 侧验证。

---

## ② 各上游明细

### A. Kilo Code 匿名层

- **可用性**：✅ 可用。`base=https://api.kilo.ai/api/openrouter`，`Authorization: Bearer anonymous`（字面量，不发就 401/被拒）。
- **/models**：`GET /api/openrouter/models` → 200，464 条，其中 `pricing.prompt` 与 `pricing.completion` 同时为 0 的 free 模型 15 条。推荐候选（含 `supported_parameters`）：

| model | ctx | max_completion | 关键 supported_parameters |
|---|---|---|---|
| `kilo-auto/free` | 256k | 32768 | max_tokens, temperature, tools, reasoning, include_reasoning |
| `baidu/ernie-5.5-flash-preview:free` | 1024k | 921600 | + reasoning_effort, tool_choice, response_format |
| `nvidia/nemotron-3-ultra-550b-a55b:free` | 1000k | 65536 | + reasoning_effort, tool_choice, seed |
| `nvidia/nemotron-3.5-lightning:free` | 1000k | 65536 | tools, tool_choice, reasoning |
| `recursive/flint-v1.0:free` | 262k | 235929 | tools, response_format, seed（未实测） |

- **单模型中文测试**（问题：「用两句话说明《百年孤独》适合什么样的读者」，max_tokens=300, temperature=0.6）：

| tag | 请求 model | 实际 model（响应/头） | HTTP | 延迟 | finish | completion / reasoning tokens | 中文质量 |
|---|---|---|---|---|---|---|---|
| k1 | `kilo-auto/free` | `baidu/ernie-5.5-flash-preview:free` | 200 | 2.14s | stop | 216 / 164 | **好**，两句、准确、没跑题 |
| k2 | `baidu/ernie-5.5-flash-preview:free` | 同 | 200 | 3.10s | stop | 229 / 181 | **好**，两句、稍长 |
| k3 | `nvidia/nemotron-3.5-lightning:free` | 同 | 200 | 3.65s | **length** | 300 / **300** | **差**：正文 `''`，只有 reasoning |
| k4 | `nvidia/nemotron-3-ultra-550b-a55b:free` | 同 | 200 | 5.42s | stop | 226 / 101 | **好但偏浮夸**（「自我精神史重构」这类堆词） |

- **max_tokens 是否截断**：k1/k2/k4 未截断（finish=stop）。**k3 在 300 与 900 两档都被 reasoning 吃满**：

```json
// k15: model=nvidia/nemotron-3.5-lightning:free, max_tokens=900, t=14.7s
"finish_reason":"length","usage":{"completion_tokens":900,
 "completion_tokens_details":{"reasoning_tokens":900}}   // message.content = ""
```

- **流式 SSE 字段形状**（k6 `nemotron-3-ultra` / k16 `kilo-auto`）：

```
: KILO PROCESSING                      ← 首行是 SSE 注释，sseDecoder 已会跳过
data: {"id":"gen-...","object":"chat.completion.chunk","model":"nvidia/nemotron-3-ultra-550b-a55b:free","provider":"Nvidia","choices":[{"index":0,"delta":{"content":"","role":"assistant","reasoning":"用","reasoning_details":[{"type":"reasoning.text","text":"用","format":"unknown","index":0}]},"finish_reason":null,"native_finish_reason":null}]}
data: {... "delta":{"content":"**在无尽…","reasoning":…}}
data: [DONE]
```

  - `delta` 键全集：`role` / `content` / `reasoning` / `reasoning_details` / `tool_calls`
  - 顶层额外字段：`provider`、`service_tier`、`native_finish_reason`，最后一个 chunk 带 `usage`
  - 流式 tool_calls 分片（k16，`kilo-auto/free`，finish=tool_calls，4 个分片）：
    ```
    "tool_calls":[{"index":0,"id":"call_b8a4...","type":"function","function":{"name":"web_search","arguments":""}}]
    "tool_calls":[{"index":0,"function":{"arguments":"{\"q\": \"北京 今天 天气 实时\""}}]
    ```
  - ⚠️ `reasoning` 不是正文，但**同一请求里 `delta.content` 为空的纯 reasoning 流是可能的**（k3 那样），下游会看到空回答。

- **tools**（3 个模型各带一个 `web_search` function 定义，问北京天气）：**全部 200，全部真的回 tool_calls，无 400**。

| model | finish | tool_calls |
|---|---|---|
| `nvidia/nemotron-3.5-lightning:free` | tool_calls | `web_search {"q":"北京 现在 天气"}` |
| `kilo-auto/free` | tool_calls | `web_search {"q":"北京 今天 天气 实时"}` |
| `baidu/ernie-5.5-flash-preview:free` | tool_calls | 两个：中文 query + 英文 query（会一次发两个） |

- **思考强度参数**（`nvidia/nemotron-3-ultra-550b-a55b:free`，问题「用一句话说明《小王子》的主题」，max_tokens=300）：

| 请求参数 | HTTP | 延迟 | completion / reasoning tokens | 结论 |
|---|---|---|---|---|
| 不带（baseline） | 200 | 4.26s | 70 / 17 | 默认就几乎不思考 |
| `"reasoning":{"effort":"low"}` | 200 | 7.81s | 217 / 153 | **被接受，且真的多思考**（反直觉：low 比 baseline 想得多） |
| `"reasoning":{"effort":"high"}` | 200 | 7.34s | 261 / 212 | **被接受，思考最多** |
| `"reasoning_effort":"low"` | 200 | 3.37s | 70 / 17 | **被静默忽略**（与 baseline 完全一致） |

  即：**Kilo 走 OpenRouter 式 `reasoning:{effort}` 才有效；`reasoning_effort` 顶层字段是无声空转。没有一个 400。**
  对本项目（要短答）应**显式发 `reasoning:{"effort":"low"}` 或干脆不发**，并把 max_tokens 提到 ≥600 兜住思考开销。

- **匿名层限速**（`kilo-auto/free`，`max_tokens:16`，连发 5 次无间隔）：

```
rapid1 200 1.60s   rapid2 200 1.71s   rapid3 429 0.80s   rapid4 429 0.85s   rapid5 429 2.36s
```
```json
// 429 体（rapid3）
{"error":{"message":"Provider returned error","code":429,"metadata":{
  "raw":"baidu/ernie-5.5-flash-preview:free is temporarily rate-limited upstream. Please retry shortly, or add your own provider key to use your own limits: https://openrouter.ai/workspaces/default/byok",
  "provider_name":"Baidu","is_byok":false,"provider_error_code":"tpm_rate_limit_exceeded",
  "limit_source":"upstream_provider_shared_pool",
  "remedy_hint":"Retry shortly, add your own provider key…"}},"user_id":"org_2uwFc1szZKyZweUX7pX97kXQf2O"}
```
  - **没有 `Retry-After`，没有 `x-ratelimit-*`**；唯一有用的头是 `x-kilo-resolved-model: baidu/ernie-5.5-flash-preview:free`（自动路由到底是谁）。
  - 这是 `tpm_rate_limit_exceeded`（**token/分钟**，共享池），不是 IP 请求数限流。前面 4 条 300-token 的测试已经烧掉配额，所以第 5 条 200-token 的请求直接 429；反例是轻请求（max_tokens=16）能连过 2 条。
  - **约 5–7 分钟后同一条模型恢复 200**（k14，19:18 测：`HTTP 200 1.46s`），不需要换池，冷却 45s 明显偏短。

### B. OVHcloud AI Endpoints

- **可用性**：✅ 可用，**完全不需要 Key**（请求里根本没带 `Authorization` 头，照样 200）。
- **/models**：`GET https://oai.endpoints.kepler.ai.cloud.ovh.net/v1/models` → 200，34 条。对话可用（跳过 whisper/tts/sd/embedding/guard/Olala 工具模型）：

```
qwen3.6-35b-a3b · qwen3-vl-30b-a3b · gemma-4-26b-a4b · laguna-xs-2.1
Mistral-Small-3.2-24B-Instruct-2506 · gpt-oss-20b · Qwen3.5-9B · nemotron3-nano-30b
Meta-Llama-3_3-70B-Instruct · Qwen2.5-VL-72B-Instruct · nemotron3-omni-30b
DeepSeek-V4.1-Flash-1017 · Qwen3.5-397B-A17B · gpt-oss-120b · Qwen3.6-27B · Qwen3.8-27B
```

- **单模型测试**（每个之间 sleep 42s，共 5 次请求；问题同上，max_tokens=300, temperature=0.6）：

| tag | model | HTTP | 延迟 | finish | completion tokens | 中文质量 |
|---|---|---|---|---|---|---|
| ovh1 | `Qwen3.5-9B` | **429** | 0.72s | — | — | 配额已被打掉（与已知结论一致） |
| ovh2 | `Qwen3.6-27B` | 200 | 10.81s | **length** | 300（全 reasoning） | **差**：`content:''`，正文空 |
| ovh3 | `Meta-Llama-3_3-70B-Instruct` | 200 | 7.42s | stop | 140 | **好**：准确干净，略啰嗦、顺手推荐了仨作者 |
| ovh4 | `Mistral-Small-3.2-24B-Instruct-2506` | 200 | 3.47s | stop | 93 | **最好**：简短、稳、无废话 |
| ovh5 | `gpt-oss-20b` | 200 | 1.30s | tool_calls | — | 只测了流式+tools，未评正文 |

```json
// ovh3 正文（节选）
"content":"《百年孤独》适合那些喜欢魔幻现实主义、复杂家族史和哲学主题的读者…尤其是那些喜欢加夫列尔·加西亚·马尔克斯、伊萨贝尔·阿连德或萨尔曼·拉什迪等作者的读者…"
// ovh2：content 空，全部思考在独立字段
"choices":[{"message":{"role":"assistant","reasoning":"Here's a thinking process:\n\n1. **Analyze User Input:** …"},"finish_reason":"length"}]
```

- **reasoning 是否混进正文**：**不混**。Qwen3.6-27B / gpt-oss-20b 都把思考放在 `message.reasoning`（或流式 `delta.reasoning`），`content` 保持干净。风险只在「思考把 max_tokens 吃完 → content 空」。
- **429 响应体与响应头**：

```json
{"message":"API rate limit exceeded","request_id":"d2eb466cc0feee0168502c09df751d15"}
```
```
HTTP/2 429
x-ratelimit-remaining-year: 0
x-ratelimit-limit-year: 1
retry-after: 2811076          ← 约 32 天，明显是无意义的季度/年度配额口径，不可直接 sleep
```
  200 响应里也带 `x-ratelimit-remaining-year: 0 / limit-year: 1`（ovh2–ovh5 全都有），**所以这对头不能当可用配额判断**。真正生效的是隐形的每 IP 每模型 2 RPM。
- **stream**：✅ `content-type: text/event-stream`，纯正 OpenAI chunk：

```
data: {"id":"chatcmpl-req_01M8KG…","choices":[{"index":0,"delta":{"role":"assistant","content":""}}],"model":"gpt-oss-20b","object":"chat.completion.chunk"}
data: {... "delta":{"role":"assistant","reasoning":"User","name":"assistant"}}
data: {... "delta":{"content":"…"}}
data: {... "choices":[{"index":0,"delta":{"role":"assistant","name":"assistant"},"finish_reason":"tool_calls"}]}
data: [DONE]
```

  - `delta` 键：`role` / `content` / `reasoning` / `name`（多余但无害）/ `tool_calls`
- **tools**：✅（只花一次配额，测的 `gpt-oss-20b`）正确回 tool_calls，`finish_reason:tool_calls`，arguments 分片下发：
  ```
  "tool_calls":[{"index":0,"id":"chatcmpl-tool-a40a3d26…","type":"function","function":{"name":"web_search","arguments":""}}]
  "tool_calls":[{"index":0,"function":{"arguments":"{\"q\":\"北京天气\"}"}}]   // 逐字符分片
  ```
- **思考参数**：OVH 的 `/models` 没有列出 `reasoning` 参数能力，实测 Qwen3.6-27B / gpt-oss-20b 也不接受可控 effort（没测出可调档位）。**按 `reasoning:'none'` 处理，只靠 max_tokens 兜。**

### C. Pollinations

- **根地址**：用户给的 `https://pollinations.ai` **不是** OpenAI 兼容根。
  - `GET https://pollinations.ai/v1/models` → **404**（复验一致）
  - `GET https://text.pollinations.ai/models` → 200，**只列 1 个模型**：
    ```json
    [{"name":"openai-fast","description":"GPT-6 Luna, no reasoning (Azure)","reasoning":true,
      "tier":"anonymous","community":false,"tools":true,
      "aliases":["openai","gpt-oss","gpt-oss-20b","ovh-reasoning"],"vision":false,"audio":false}]
    ```
  - OpenAI 兼容根 = **`https://text.pollinations.ai/openai`**（`POST …/openai` 即 chat completions，不需要 `/v1`，也不需要 Key）。
- **模型可用性**（每个 1 次，模型名不同）：

| 请求 model | HTTP | 结果 |
|---|---|---|
| `openai-fast` | 200 | ✅ 6.62s，正文好，`model` 解析为 `gpt-6-luna-classic`，`x-model-used: gpt-6-luna-classic` |
| `openai` | **402** | FREE_LIMIT（45s 窗口被上一条吃掉，**不是**模型不存在） |
| `gemini` | **402** | 同上 |
| `mistral` | **402** | 同上 |
| `searchgpt` | **402** | 同上 |

  ⚠️ 因为限额 1 次/45s，**`openai`/`gemini`/`mistral`/`searchgpt` 到底存在与否本机无法区分**——只能确认 `openai-fast` 可用；`openai` 是它的官方 alias，最可能等价。
- **成功响应体**（openai-fast，非流式）：
  ```json
  {"id":"pllns_…","object":"chat.completion","model":"gpt-6-luna-classic",
   "choices":[{"message":{"role":"assistant","content":"《百年孤独》适合喜欢家族史、魔幻现实主义，以及在故事里追寻历史、命运与孤独等主题的读者。…"},"finish_reason":"stop"}],
   "usage":{"prompt_tokens":264,"completion_tokens":72,"completion_tokens_details":{"reasoning_tokens":0}},"user_tier":…}
  ```
  正文干净、无 reasoning 字段、中文质量好（一句半，贴合要求）。注意 `prompt_tokens=264` 对 20 字的 prompt —— 上游自己注入了系统提示，别拿它当 token 预算基准。
- **流式**：✅ `content-type: text/event-stream; charset=utf-8`：

```
data: {"id":"resp_01cae588…","object":"chat.completion.chunk","model":"gpt-6-luna-classic","choices":[{"index":0,"delta":{"role":"assistant","content":""},"finish_reason":null}],"usage":null}
data: {…"delta":{"content":"《"}…}
data: {…"delta":{"content":"活"}…}
data: {"id":"resp_…","choices":[],"usage":{…}}      ← 末尾一个 choices 为空的 usage-only chunk
data: [DONE]
```

  - `delta` 键只有 `role` / `content`（不带 tools 时）；id 是 Responses 风格 `resp_…` 但 shape 是 chat.completion.chunk。
- **tools**：带 `tools:[web_search]` 定义 → **200，不 400**。但不带 Key 时模型**不真的回 `tool_calls`**，直接给 content。→ 候选表里记 `tools:false`（能带参数、但工具不可用）。
- **reasoning_effort**：`"reasoning_effort":"high"` → **200 接受**，行为无变化（`openai-fast` 是 "no reasoning" 变体，`reasoning_tokens:0`）。不报错，纯空转。
- **max_tokens**：`max_tokens:60` → `completion_tokens:45`、`finish_reason:stop` → **被遵守，没有硬截断怪癖**。
- **referrer 参数**：**不需要**。全程没带 `referrer`/`Referer`，均 200。
- **429/限额**：**限额回的是 402，不是 429**：
  ```json
  {"status":402,"success":false,"error":{"code":"FREE_LIMIT",
   "message":"Free limit reached: 1 reply every 45 seconds per IP. Retry after 39s, or get unlimited replies with a Pollinations API key at https://enter.pollinations.ai/?ref=text",
   "timestamp":"2026-11-29T11:12:38.000Z","fixUrl":"https://enter.pollinations.ai/?ref=text"}}
  ```
  - **没有 `Retry-After` 头**，重试秒数只写在 `error.message` 文本里（`Retry after 39s`）。
  - 免费档硬限：**1 次 / 45 秒 / IP**，全域共享（换 model 名不绕过，实测 4 个模型名全部 402）。

### D. KeylessAI

- **本机不可达 → 本轮跳过**（按要求最多试 1 次）：
  ```
  curl: (28) Connection timed out after 25002 milliseconds   HTTP 000  t=25.0s
  ```
- 结论：**本机不可达，需部署后从 Cloudflare Worker 侧验证**（workers.dev 在本机网络不可达；Worker 出网不受此限）。
- 待验证清单（部署后一次跑完）：`/v1/models` 是否存在、`kilo-auto/free` 之外的免费模型名、`key:"not-needed"` 是否被接受、是否 429 与 `Retry-After`、是否支持 `stream` / `tools` / `reasoning`。

---

## ③ 给 providers.js 的候选模型清单建议

元素形状按约定 `{key,label,provider,model,tools,reasoning,maxTokens}`；`reasoning:'openrouter'` 表示**发 `reasoning:{effort:"low"}`**（只有 Kilo 认），`'none'` 表示不发任何思考参数。

```json
[
  { "key": "kilo-auto-free",     "label": "Kilo·auto-free",       "provider": "kilo",        "model": "kilo-auto/free",                                 "tools": true,  "reasoning": "openrouter", "maxTokens": 700 },
  { "key": "kilo-nem-ultra",     "label": "Kilo·nemotron-ultra",  "provider": "kilo",        "model": "nvidia/nemotron-3-ultra-550b-a55b:free",         "tools": true,  "reasoning": "openrouter", "maxTokens": 800 },
  { "key": "kilo-ernie-flash",   "label": "Kilo·ernie-flash",     "provider": "kilo",        "model": "baidu/ernie-5.5-flash-preview:free",             "tools": true,  "reasoning": "openrouter", "maxTokens": 700 },
  { "key": "ovh-llama-3_3-70b",  "label": "OVH·Llama-3.3-70B",    "provider": "ovh",         "model": "Meta-Llama-3_3-70B-Instruct",                    "tools": false, "reasoning": "none",       "maxTokens": 420 },
  { "key": "ovh-mistral-small",  "label": "OVH·Mistral-Small-3.2","provider": "ovh",         "model": "Mistral-Small-3.2-24B-Instruct-2506",            "tools": false, "reasoning": "none",       "maxTokens": 420 },
  { "key": "ovh-gpt-oss-20b",    "label": "OVH·gpt-oss-20b",      "provider": "ovh",         "model": "gpt-oss-20b",                                    "tools": true,  "reasoning": "none",       "maxTokens": 600 },
  { "key": "polli-openai-fast",  "label": "Polli·openai-fast",    "provider": "pollinations","model": "openai-fast",                                    "tools": false, "reasoning": "none",       "maxTokens": 500 }
]
```

对应上游 base（`providers.js` 里按 `provider` 映射）：

| provider | base | key | 备注 |
|---|---|---|---|
| `kilo` | `https://api.kilo.ai/api/openrouter` | 字面量 `anonymous` | 必填，缺了走不动 |
| `ovh` | `https://oai.endpoints.kepler.ai.cloud.ovh.net/v1` | **任意非空占位**（如 `none`） | 服务端不需要 Key，但 `providers.js` 现在 `if (!p.key) continue`，必须给占位 |
| `pollinations` | `https://text.pollinations.ai` | **任意非空占位**（如 `none`） | 请求路径是 `{base}/openai`，**不是** `{base}/v1/chat/completions`，映射时要特殊处理 |
| `keylessai`（待验证） | `https://keylessai.thryx.workers.dev/v1` | 字面量 `not-needed` | 本机不可达 |

**建议的 auto 链顺序**（`raceProviders` 的默认顺序，前面的更常命中）：

1. `kilo-auto-free` — 最快命中（2.1s）、中文好、带 tools；缺点是 ernie 共享池 TPM 容易被前几条请求打满，正好交给轮换兜底
2. `ovh-mistral-small` — 3.5s、中文最简洁稳定、不带思考噪声；**但 2 RPM，全局共享，只能当次选**
3. `kilo-nem-ultra` — 5.4s，与 ernie 不同池，ernie 429 时的第一顺位替补；发 `reasoning:{effort:"low"}`
4. `ovh-llama-3_3-70b` — 7.4s，质量最高但最慢，适合当前 3 条都不可用时
5. `polli-openai-fast` — 6.6s，**有 45s 硬间隔**，只当最后一张牌
6. `ovh-gpt-oss-20b` — 留作 tools 场景的备胎（本轮未评正文质量）
7. 末尾仍挂 Workers AI 绑定（`@cf/meta/llama-3.3-70b-instruct-fp8-fast` 等）保底

**排序理由一句话**：先要「快 + 中文好」，再要「不撞同一个池」，最后才用「有硬间隔/2RPM」的 OVH 与 Pollinations。

---

## ④ 坑与不确定项

**必须在 `providers.js` 里处理的坑**

1. **402 也是限速**：Pollinations 超额回 `402 FREE_LIMIT`，而现有逻辑只对 `429`/`>=500` 冷却 → 402 会被当成普通失败、每次重试都白打一次 45s 窗口。建议 `res.status === 402 || res.status === 429` 都进冷却，并试读 `error.message` 里的 `Retry after (\d+)s`。
2. **无 Key 上游的 key 占位**：`ovh` / `pollinations` 服务端不要 Key，但 `providerChain` 里 `if (!p.base || !p.key) continue` 会把它们整条丢掉。要么给占位值，要么放宽校验。
3. **Pollinations 的 base 不是 `/v1`**：拼 URL 要变成 `{base}/openai`，别统一拼 `{base}/chat/completions`。
4. **思考型模型把 max_tokens 吃光 → 正文全空**：`nemotron-3.5-lightning`（300 与 900 都是空）、`Qwen3.6-27B`（300 全空）。表现是「上游 200、SSE 正常、但一个字都没有」。建议：候选表里给推理型模型 `maxTokens ≥ 600`，并在 `delta` 流里加「只有 reasoning 没有 content」的兜底（低于 N 个字符就换下一条，别把空气当答案发出去）。
5. **`retry-after` 不可信**：OVH 回 `2811076`（≈32 天）。别直接拿来算冷却，封顶到自己配置的值（如 ≤45s）。
6. **Kilo 的首行是 SSE 注释 `: KILO PROCESSING`**：现有 `sseDecoder` 已跳过 `:` 开头行，✅ 无需改，但换写法时别丢。
7. **Pollinations 末尾有 `choices: []` 的 usage-only chunk**：现有解码器 `(obj.choices || [])[0] || {}` 能容错，✅。
8. **erine/auto 的 TPM 池是共享的**：`kilo-auto/free` 与 `baidu/ernie-…` 是同一个池，写两条不等于双倍额度；要真正互备必须混入 nemotron/OVH/Pollinations。
9. **`kilo-auto/free` 是路由层**：同一个 model 名会路由到不同真实模型（本轮全是 ernie）。想稳定复现必须固定具体模型名；排障看响应头 `x-kilo-resolved-model`。

**不确定项 / 本轮没测到**

- **KeylessAI 全部未验证**（本机网络不可达）：模型名、是否 429、是否支持 stream/tools/reasoning 全都空白，**不能写进上线候选**，等部署后从 Worker 侧跑一遍。
- **Pollinations 除 `openai-fast` 外的模型（openai/gemini/mistral/searchgpt）是否存在无法判定**——全部被 45s 窗口挡成 402；如需确认得每条间隔 ≥50s 单独跑。
- **OVH `Qwen3.5-9B` 本轮没拿到有效正文**（429，配额开测前就已打掉）；`Qwen3.6-27B` 只确认「思考占满、正文空」，没拿到它的真实中文质量。两者都**不建议**进候选。
- **OVH 的 2 RPM 是按「每 IP 每模型」**还是「每 IP 全局」未严格区分；本轮 5 次请求分布在 4 个不同模型、间隔 42s，全部通过（除已被打掉的 Qwen3.5-9B），倾向「每模型」，但 Cloudflare Worker 是共享出口 IP，**生产上必须假定比 2 RPM 更紧**。
- **Kilo 429 的精确配额**（每多少 token/分钟）没算出来，只观察到「约 4 条 300-token 请求 ≈ 打满」，以及轻请求能过 2 条。
- **`recursive/flint-v1.0:free`、`openrouter/free`、`reflection/beam-free` 等其余 free 模型未测**，可作为后续候选池扩容的备选。
- **延迟全是本机（受限网络）测的**，Cloudflare Worker 侧出网应更快，但 2 RPM / 45s 这类硬限不变。
