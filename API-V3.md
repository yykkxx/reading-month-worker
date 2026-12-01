# /api/chat 契约 v3（2026-11-30 起）

> **状态（2026-11-30 晚）**：v3 仍兼容——后端已升级到 v4（新增 `think` / `decide` / `search` 思考链事件、agent 检索循环、上游四档）。
> 新字段与上游/429 处理请看 [`API-V4.md`](./API-V4.md)；本文件保留为 v3 基线，其中带 `status` 的部分在 v4 里已不发（其余事件字段不变）。

> 本文件是前后端共同遵守的接口说明。前端只认这一份，后端按这一份实现。
> v3 在 v2 基础上**只增不改**：v2 的字段（`meta.model/effort/queued/search/usage`、`status`、`delta`、`done.cut/usage/tools`、HTTP 错误体）全部保留，前端可以按 capability 逐项启用新功能。
> 与 v2 的差别：`site_search` 站内工具、智能预检索（不再每题联网）、`done.refs/suggest/search`、`meta.modelKey`、`GET` 的 `capabilities` / `site`。

## 1. 探活 / 配置（GET /api/chat）

```json
{
  "ok": true,
  "live": true,
  "limits": { "question": 300, "history": 8 },
  "effort": {
    "default": "medium",
    "options": [
      { "value": "low", "label": "低", "hint": "答得快，不额外检索" },
      { "value": "medium", "label": "中", "hint": "默认，平衡速度与准确" },
      { "value": "high", "label": "高", "hint": "多轮检索，答得慢一些" }
    ]
  },
  "models": [
    { "key": "auto", "label": "自动（推荐）", "provider": "auto", "note": "按可用性自动挑" },
    { "key": "kilo:auto", "label": "Kilo · 自动路由", "provider": "kilo", "note": "" }
  ],
  "search": { "enabled": true },
  "capabilities": {
    "siteBooks": 60,
    "tools": ["site_search", "web_search"],
    "refs": true,
    "suggest": true
  },
  "site": {
    "total": 60,
    "categories": [
      { "name": "小说", "count": 12 },
      { "name": "科幻", "count": 8 },
      { "name": "历史", "count": 8 },
      { "name": "成长", "count": 7 },
      { "name": "人文", "count": 7 },
      { "name": "社科", "count": 6 },
      { "name": "生化", "count": 6 },
      { "name": "诗歌", "count": 6 }
    ],
    "top": [
      { "name": "沙丘", "author": "弗兰克·赫伯特", "category": "科幻", "n": 1, "likes": 341, "comments": 3, "views": 1936, "postId": 1046 }
    ]
  },
  "usage": {
    "dayBudget": 800, "dayUsed": 12, "dayLeft": 788,
    "minuteLimit": 4, "minuteLeft": 3,
    "hourLimit": 25, "hourLeft": 24,
    "resetInSeconds": 41
  }
}
```

- `capabilities` 用来判断能不能启用 v3 交互：`siteBooks`（站内书数）、`tools`（可用工具名）、`refs`（done 里是否会带 refs）、`suggest`（done 里是否会带 suggest）。老前端不看它也不会坏。
- `site.categories` 已按数量降序；`site.top` 是点赞前 3 名（含完整字段，方便直接渲染榜单）。
- `usage` 可能缺失（拿不到闸门时）→ 隐藏用量行，不报错；演示模式（探活失败）不发任何请求。
- 额度单独刷新（`GET /api/chat?usage=1`）保持 v2：`{ "ok": true, "usage": { … } }`。

## 2. 提问（POST /api/chat）

请求体与 v2 完全一致，没有新增必填项：

```json
{ "messages": [{ "role": "user", "content": "…" }], "model": "auto", "effort": "medium" }
```

- `messages`：最近 8 条，最后一条必须是 `user`；单条 ≤300 字。
- `model`：`GET.models[].key` 之一，省略 = `auto`；不认识的 key 按 `auto` 处理。
- `effort`：`low` / `medium` / `high`，省略 = `medium`。映射：max_tokens 320/470/780、工具轮数 0/1/2、high 时 Kilo 额外发 `reasoning:{effort:"high"}`。

## 3. 响应（text/event-stream）

每行 `data: <json>`，事件按顺序：

| type | 时机 | 字段 |
| --- | --- | --- |
| `meta` | 第一条，一定先发 | `model`（展示名）, `effort`, `queued`(排队毫秒), `search`（`{ok,hits,backend}` 或 `null`）, `usage` |
| `meta`（第二次） | 上游连上后（可能没有：上游全挂时只有第一条） | 同上，**新增 `modelKey`**（实际服务的候选，如 `kilo:auto` / `ovh:mistral`；用户选 auto 时也能知道真用了哪个） |
| `status` | 可选 | `text`：「正在查资料…」（联网预检索/网页工具）或「正在翻站内书目…」（site_search 工具轮） |
| `delta` | 正文增量，可多条 | `text` |
| `done` | 正常结束 / 输出审核截断 | `cut`(true=截断), `usage`, `tools`(本轮用掉的工具轮数), **`refs`**, **`suggest`**, **`search`** |
| `error` | 上游全挂 / 超时 | `message`（人话）, `detail`（内部用，前端别展示） |

`done` 新增字段：

```json
{
  "type": "done",
  "cut": false,
  "usage": { "dayBudget": 800, "dayUsed": 12, "dayLeft": 788, "minuteLimit": 4, "minuteLeft": 3, "hourLimit": 25, "hourLeft": 24, "resetInSeconds": 41 },
  "tools": 1,
  "refs": [
    { "name": "沙丘", "author": "弗兰克·赫伯特", "category": "科幻", "n": 1, "likes": 341, "postId": 1046 }
  ],
  "suggest": [
    "《沙丘》适合谁读？",
    "站里关于《沙丘》的书评都在说什么？",
    "再推荐一本和《沙丘》气质相近的"
  ],
  "search": { "ok": true, "hits": 1, "backend": "gbooks" }
}
```

- `refs`：从**回答正文**里提取的站内书（先认《…》，再认直接出现的书名），最多 3 本，按出现顺序；没有就是 `[]`。两字书名（活着/围城/三体…）要求正文里同时出现作者才算，避免「好好活着」误判。`postId` 可直接拼 `post.html?id=<postId>`。
- `suggest`：2–3 条中文追问，基于问题意图与 `refs`；只在 `done` 里给，前端渲染成可点的建议，不要当正文。
- `search`：本次是否真的联网预检索。`null` = 没检索（站内/写作/寒暄/短句，或 `SEARCH_ENABLED=0`）；有检索时 `{ok, hits, backend}`，`hits` 是条数。**不会把网址/提示词下发给前端**。

## 4. 工具与检索决策（v3 核心）

### 4.1 两个工具（`providers.js` 的 `TOOL_DEFS`）

| 名称 | 用途 | 参数 |
| --- | --- | --- |
| `site_search` | 查站内 60 本书：书名/作者/分类/高赞/最热 | `query`（必填，关键词）、`category`（可选分类）、`sort`（可选 `likes`\|`comments`\|`views`，默认 `likes`） |
| `web_search` | 核对站外事实（作者、出版年、奖项、书评观点…） | `query` |

- 只有支持 tools 的上游（Kilo 系）会真的回 `tool_calls`；其他上游自动降级为无工具模式，靠系统消息里的【站内匹配】【联网检索参考】作答。
- **每轮最多 2 个工具调用**（`calls.slice(0, 2)`），轮数由 `effort` 决定（low 0 / medium 1 / high 2）。
- `site_search` 结果由 `catalog.js` 本地计算，不走网络，内容以「【站内数据，可靠】」开头，含书名/作者/分类/赞/评论/浏览/帖子 id；`web_search` 结果以「网页资料，只作参考」开头。两类数据在提示词层面分开，站内优先。

### 4.2 智能预检索 `shouldWebSearch(question, history)`

不再每题都联网。判定在 `search.js` 的 `questionIntent()` 里，按优先级：

| 顺序 | 意图 | 命中示例 | 是否联网 |
| --- | --- | --- | --- |
| 1 | 寒暄 `greeting` | 你好 / 谢谢 / 在吗 / 晚安 | ❌ |
| 2 | 站内 `site` | 站里、站内、星图、读书月、活动、投稿、书单、推荐、哪本、哪些书、最热、高赞、点赞、排行榜、分类、讨论 | ❌（用【站内书目】【站内匹配】） |
| 3 | 写作 `writing` | 怎么写、如何写、写作、读后感、书评怎么写、开头、提纲、结构、素材、练笔、阅读方法 | ❌ |
| 4 | 事实 `fact` | 作者、谁写的、出版、哪年、年份、获奖、奖项、人物、主角、结局、讲什么、内容、评价、好看、背景、介绍、简介、梗概、主题、意义、影响、翻译、版本、ISBN、销量、争议、适合谁 | ✅ |
| 5 | 含《》 | `《三体》的作者是谁` 这类（非站内统计） | ✅ |
| 6 | 追问 `fact` | 「那第二部呢」且上一句是事实型/含《》 | ✅ |
| 7 | 其他 `ambiguous` | 「三体」这种模糊短句 | ❌ |

- 返回 `true` 才做预检索（仍受 `SEARCH_ENABLED` 开关约束）。
- **无论是否联网**，都会用 `findBooks(question)` + `catalogOverview()` 生成【站内匹配（站内数据，可靠；优先于联网结果）】块注入系统消息（没有匹配就不注入）；站内事实优先于联网结果。
- 需要临时关联网：`SEARCH_ENABLED=0`（站内匹配仍然工作，`done.search` 为 `null`）。

## 5. 前端要求（`ask.html` / `js/ask.js` / `css/page-ask.css`）

> 前置：只在 `capabilities` 存在时启用 v3 交互；老版本后端（无 capabilities）继续按 v2 渲染，不报错。

1. **refs（回答下方书目条）**：`done.refs` 非空时，在气泡下方渲染一行「站内书评」小卡片（最多 3 个），点 `postId` 跳 `post.html?id=<postId>`；纯文本 + 链接，不拼 innerHTML。
2. **suggest（追问建议）**：`done.suggest` 非空时渲染 2–3 个可点按钮；点击等价于把文字填进输入框并发送（或只填入，由 Lead 定），发送后清空。
3. **search 指示**：`done.search` 为 `null` 时不要显示「已联网」；非空可显示「已核对 N 条站外资料」这种轻提示（可省略）。
4. **modelKey**：第二次 `meta` 可能带 `modelKey`，可用于「实际使用：Kilo · 自动路由」这类小字；两次 meta 都只更新、不新增消息。
5. **status**：新增文案「正在翻站内书目…」与「正在查资料…」，都是临时状态，`delta` 到来后收掉。
6. **无障碍 / 移动端**：refs 卡片与 suggest 按钮触控高度 ≥40px、字号 ≥16px；360px 宽不横向溢出；`prefers-reduced-motion` 下不加入场动画。
7. 不引入外部依赖、不写内联事件、不改 `js/api.js` 与数据层；演示模式（GitHub Pages / 本地）继续用 `mock/api/feed.json` 本地匹配，不请求 Worker。

## 6. 兼容性

- v2 前端无需改动即可工作：新事件字段都是额外字段，`done` 原有字段不变。
- v2 的 `meta.search` 含义不变（联网检索摘要），v3 只是更容易是 `null`。
- 输入审核、输出审核（网址/邮箱/手机号/代码块/HTML）、限流（429 `retryAfter`/`usage`）、演示模式规则全部沿用 v2，见 `API-V2.md`。

## 7. 附录：catalog.js 重新生成

`src/catalog.js` 是 `main/mock/api/feed.json` 的快照（60 本，含 `name/author/category/n/likes/comments/views/postId`）。
feed 改了以后在仓库根目录跑：

```bash
node - <<'JS'
const fs = require('fs');
const feed = JSON.parse(fs.readFileSync('main/mock/api/feed.json', 'utf8'));
const posts = feed.posts.filter((p) => p.book && p.book[0] && p.book[0].name);
const rows = posts.map((p) => {
  const b = p.book[0];
  return `  { name: ${JSON.stringify(b.name)}, author: ${JSON.stringify(b.author || '')}, category: ${JSON.stringify((p.category && p.category[0]) || '未分类')}, n: 1, likes: ${p.likeCount | 0}, comments: ${p.commentCount | 0}, views: ${p.viewCount | 0}, postId: ${p.id} },`;
});
console.log(rows.join('\n')); // 替换 catalog.js 里 BOOKS 数组的内容，头部注释/函数不动
JS
```

## 8. 本地验证（不部署）

```bash
cd worker-ai
for f in src/index.js src/prompt.js src/catalog.js src/search.js src/providers.js src/gate.js; do node --check "$f"; done
node --input-type=module -e "
import { findBooks, booksInText, catalogOverview, bookByPostId } from './src/catalog.js';
import { shouldWebSearch } from './src/search.js';
console.log(catalogOverview().total, findBooks('科幻', {limit:3}).map(b=>b.name));
console.log(booksInText('我在读《三体》。').map(b=>b.name), shouldWebSearch('《三体》的作者是谁'), shouldWebSearch('站里有什么推荐'));
"
```

部署仍由 Lead 执行 `worker-ai/deploy.sh`（本任务不部署、不碰 git）。

## 9. v3 变更清单

| 文件 | 变更 |
| --- | --- |
| `src/catalog.js` | 由 feed.json 重生成 60 本（含 likes/comments/views/postId）；新增 `findBooks` / `booksInText` / `catalogOverview` / `bookByPostId` |
| `src/providers.js` | `TOOL_DEFS` 增加 `site_search`（query/category/sort），`web_search` 描述改为「站外事实」 |
| `src/search.js` | 新增 `questionIntent` / `shouldWebSearch`（智能预检索判定） |
| `src/prompt.js` | 提示词新增「工作方法 / 站内事实 / 作答收尾」；`catalogDigest` 带点赞数与活动时间；新增 `stationBlock` |
| `src/index.js` | 站内匹配块、工具 dispatch（site_search/web_search，每轮 ≤2）、`done.refs/suggest/search`、`meta.modelKey`、`GET.capabilities/site`、`/health` version 3 |
| `API-V3.md` | 本文件 |
| `README.md` | 结构树与接口段指向本文件 |
