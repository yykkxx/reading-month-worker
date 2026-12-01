# /api/chat 契约 v2（2026-11-29 起）

> 本文件是前后端共同遵守的接口说明。前端只认这一份，后端按这一份实现。
> 与 v1 的差别：多了 `model` / `effort` 两个可选入参、`GET` 返回模型与额度、`meta`/`done` 里带 `usage`、新增 `status` 事件。

## 1. 探活 / 配置（GET /api/chat）

```json
{
  "ok": true,
  "live": true,
  "limits": { "question": 300, "history": 8 },
  "effort": {
    "default": "medium",
    "options": [
      { "value": "low", "label": "低", "hint": "答得快，少检索" },
      { "value": "medium", "label": "中", "hint": "默认，平衡速度与准确" },
      { "value": "high", "label": "高", "hint": "多轮检索，答得慢一些" }
    ]
  },
  "models": [
    { "key": "auto", "label": "自动（推荐）", "provider": "auto", "note": "按可用性自动选" },
    { "key": "kilo:auto", "label": "Kilo · 自动", "provider": "kilo" }
  ],
  "search": { "enabled": true },
  "usage": {
    "dayBudget": 800, "dayUsed": 12, "dayLeft": 788,
    "minuteLimit": 4, "minuteLeft": 3,
    "hourLimit": 25, "hourLeft": 24,
    "resetInSeconds": 41
  }
}
```

- `models` 由后端给，前端不写死；`key` 是字符串，`label` 直接显示。
- `usage` 可能缺失（后端拿不到闸门时）→ 前端隐藏用量行，不报错。
- 演示模式（探活失败）时前端不发任何请求。

### 额度单独刷新（GET /api/chat?usage=1）

```json
{ "ok": true, "usage": { "...同上的 usage..." } }
```

## 2. 提问（POST /api/chat）

请求体：

```json
{ "messages": [{ "role": "user", "content": "…" }], "model": "auto", "effort": "medium" }
```

- `messages`：最近 8 条，最后一条必须是 `user`。
- `model`：上面 `models[].key` 之一，省略 = `auto`。不认识的 key 按 `auto` 处理（不报错）。
- `effort`：`low` / `medium` / `high`，省略 = `medium`。后端映射：max_tokens 320/470/780、检索工具轮数 0/1/2、high 时 Kilo 额外发 `reasoning:{effort:"high"}`。

响应：`text/event-stream`，每行 `data: <json>`，事件按顺序：

| type | 说明 | 字段 |
| --- | --- | --- |
| `meta` | 第一条，一定先发；**一次回答里可能发两次**（检索前一次 `search:null`，拿到上游后一次带实际 `search`/`usage`），前端按「最后一次为准」处理，不要新增消息 | `model`（展示名）, `effort`, `queued`(排队毫秒), `search`（`{ok,hits,backend}` 或 `null`）, `usage`（同 GET 的 usage） |
| `status` | 可选，模型要再查资料时发 | `text`（如「正在查资料…」） |
| `delta` | 正文增量，可多条 | `text` |
| `done` | 结束 | `cut`(true=输出审核截断), `usage`, `tools`(本轮用掉的检索轮数) |
| `error` | 中途失败 | `message` |

HTTP 错误（JSON，非 SSE）：

| 状态 | body | 前端行为 |
| --- | --- | --- |
| 400 | `{error, message}` | 撤回提问 + 系统气泡提示 |
| 429 | `{error:'rate', code:'minute'\|'hour'\|'quota'\|'busy', message, retryAfter(秒), usage}` | 气泡显示 message，`retryAfter` 倒计时禁发 |
| 503 | `{error, message}` | 显示 message + 「再问一次」 |

## 3. 前端要求（ask.html / js/ask.js / css/page-ask.css）

> 已实现（2026-11-29）：工具条 `#askTools` 在对话卡上方，额度行 `#askUsage` 在对话卡下方；演示模式两者都隐藏。

1. 对话卡下方显示**今日剩余额度**：`#askUsage`，文案形如
   `今日导读额度剩余 788 次 · 本分钟还可问 3 次`（数字来自 `usage`）。
   - `usage` 缺失 / 演示模式 → 隐藏这一行（`hidden`），演示模式文案 `演示模式 · 不消耗每日额度` 可显示。
   - 每次回答结束（done / 错误）后调 `GET /api/chat?usage=1` 刷新；429 时用返回的 usage 立即刷新。
2. 对话卡上方（或输入框上方）放两个原生 `select`：`#askModel`（模型）、`#askEffort`（思考强度），默认选中 `auto` / `medium`；选择存 `localStorage['rm-ask-prefs']`。
   - 选项从 GET 的 `models` / `effort.options` 生成；GET 失败或演示模式 → 整个工具条隐藏。
   - 请求体带上 `model` / `effort`。
3. `status` 事件：在该条回答上显示一行小字（如「正在查资料…」），可复用 `.ask-note`；`delta` 到来后保留或清除都可以，但不得影响正文。
4. 无障碍与移动端：`select` 字号 ≥16px、触控高度 ≥40px；360px 宽下工具条不换行溢出、不横向滚动；装饰不压字。
5. 不引入任何外部依赖、不写内联事件、不改 `js/api.js` 与数据层。
