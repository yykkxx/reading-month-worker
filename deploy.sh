#!/usr/bin/env bash
# 部署 reading-month-ai 到 Cloudflare Workers（纯 API，无需 wrangler）
# 用法：./deploy.sh            —— 正常部署（含 workers.dev 关闭）
#       ./deploy.sh --dev      —— 临时打开 workers.dev 便于本机 curl 调试
#
# 必须：CF_ACC=<Cloudflare 账号 ID>  CLOUDFLARE_API_TOKEN=<带 Workers 写权限的 API 令牌>
# 可选环境变量（不设置就整组跳过，绝不写死密钥；deploy 时只从当前 shell 环境读取）：
#   本地反代（第一优先，指向可达的 OpenAI 兼容反代；浏览器直连那段在 main/js/ai-local.js）
#     OPENCODE_ZEN_BASE=https://<host>/v1   OPENCODE_ZEN_KEY=…   OPENCODE_ZEN_MODELS=opencode-zen/deepseek-v4.1-flash-free
#     KIRO_BASE=https://<host>/v1            KIRO_KEY=…            KIRO_MODEL=kiro-free 或 KIRO_MODELS=a,b
#   Workers AI（第二优先，AI binding 总是绑定；模型链可用 CF_MODELS 覆盖）
#     CF_MODELS=@cf/meta/llama-3.3-70b-instruct-fp8-fast,@cf/qwen/qwen3.8-27b
# 公共兜底（Kilo / Pollinations / OVH / KeylessAI）不需要任何变量。
set -euo pipefail
cd "$(dirname "$0")"

: "${CF_ACC:?请先 export CF_ACC=<Cloudflare 账号 ID>}"
: "${CLOUDFLARE_API_TOKEN:?请先 export CLOUDFLARE_API_TOKEN=<API 令牌>}"
ACC="$CF_ACC"
NAME="reading-month-ai"
TOK="$CLOUDFLARE_API_TOKEN"
KEYFILE="${INTERNAL_KEY_FILE:-$HOME/.rm-internal-key}"
[ -f "$KEYFILE" ] || { python3 -c "import secrets;print(secrets.token_hex(24))" > "$KEYFILE"; chmod 600 "$KEYFILE"; }
INTERNAL_KEY="$(cat "$KEYFILE")"

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

python3 - "$INTERNAL_KEY" > "$TMP/meta.json" <<'PY'
import json, os, sys
key = sys.argv[1]

# 可选上游：只加当前 shell 里真的设置了的（名字 → 绑定类型）；值不落盘、不打印
OPTIONAL = [
    ("OPENCODE_ZEN_BASE", "plain_text"),
    ("OPENCODE_ZEN_KEY", "secret_text"),
    ("OPENCODE_ZEN_MODELS", "plain_text"),
    ("KIRO_BASE", "plain_text"),
    ("KIRO_KEY", "secret_text"),
    ("KIRO_MODEL", "plain_text"),
    ("KIRO_MODELS", "plain_text"),
    ("CF_MODELS", "plain_text"),
]

meta = {
    "main_module": "src/index.js",
    "compatibility_date": "2026-10-17",
    "compatibility_flags": [],
    "observability": {"enabled": True},
    "migrations": {"new_tag": "v1", "new_sqlite_classes": ["Gate"]},
    "bindings": [
        {"type": "durable_object_namespace", "name": "GATE", "class_name": "Gate"},
        {"type": "ai", "name": "AI"},   # 等价 wrangler.json 的 "ai": {"binding": "AI"}
        {"type": "secret_text", "name": "INTERNAL_KEY", "text": key},
        {"type": "plain_text", "name": "PER_MINUTE", "text": "4"},
        {"type": "plain_text", "name": "PER_HOUR", "text": "25"},
        {"type": "plain_text", "name": "DAILY_BUDGET", "text": "800"},
        {"type": "plain_text", "name": "MAX_CONCURRENCY", "text": "3"},
        {"type": "plain_text", "name": "WAIT_MS", "text": "3500"},
        {"type": "plain_text", "name": "BUDGET_MS", "text": "22000"},
        {"type": "plain_text", "name": "SEARCH_ENABLED", "text": "1"},
        {"type": "plain_text", "name": "SEARCH_MS", "text": "2600"},
    ],
}

for name, kind in OPTIONAL:
    val = (os.environ.get(name) or "").strip()
    if not val:
        continue
    meta["bindings"].append({"type": kind, "name": name, "text": val})
    print("  可选绑定 %-22s %s" % (name, "已设置" if kind == "secret_text" else val), file=sys.stderr)

print(json.dumps(meta, ensure_ascii=False))
PY

echo "== 上传脚本 $NAME =="
upload() {
  curl -sS -X PUT "https://api.cloudflare.com/client/v4/accounts/$ACC/workers/scripts/$NAME" \
    -H "Authorization: Bearer $TOK" \
    -F "metadata=@$1;type=application/json" \
    -F "src/index.js=@src/index.js;filename=src/index.js;type=application/javascript+module" \
    -F "src/prompt.js=@src/prompt.js;filename=src/prompt.js;type=application/javascript+module" \
    -F "src/providers.js=@src/providers.js;filename=src/providers.js;type=application/javascript+module" \
    -F "src/agent.js=@src/agent.js;filename=src/agent.js;type=application/javascript+module" \
    -F "src/search.js=@src/search.js;filename=src/search.js;type=application/javascript+module" \
    -F "src/gate.js=@src/gate.js;filename=src/gate.js;type=application/javascript+module" \
    -F "src/catalog.js=@src/catalog.js;filename=src/catalog.js;type=application/javascript+module" \
    -o "$2" -w "%{http_code}"
}
CODE=$(upload "$TMP/meta.json" "$TMP/out.json")
if [ "$CODE" != "200" ]; then
  # 已经迁移过：改成 old_tag 只做增量
  python3 - "$TMP/meta.json" <<'PY2'
import json, sys
p = sys.argv[1]
m = json.load(open(p))
m.pop("migrations", None)
json.dump(m, open(p, "w"), ensure_ascii=False)
PY2
  CODE=$(upload "$TMP/meta.json" "$TMP/out.json")
fi
echo "HTTP $CODE"
python3 -c "
import json
d=json.load(open('$TMP/out.json'))
print('success:', d.get('success'))
if not d.get('success'): print(json.dumps(d.get('errors'), ensure_ascii=False)[:600])
"

if [ "${1:-}" = "--dev" ]; then
  ON=true; else ON=false; fi
echo "== workers.dev 子域开关：$ON =="
curl -sS -X POST "https://api.cloudflare.com/client/v4/accounts/$ACC/workers/scripts/$NAME/subdomain" \
  -H "Authorization: Bearer $TOK" -H "Content-Type: application/json" \
  -d "{\"enabled\": $ON}" -o /dev/null -w "HTTP %{http_code}\n"

echo "== 当前脚本与绑定 =="
curl -sS "https://api.cloudflare.com/client/v4/accounts/$ACC/workers/scripts/$NAME/settings" \
  -H "Authorization: Bearer $TOK" | python3 -c "
import json,sys
d=json.load(sys.stdin)
r=d.get('result') or {}
b=[(x.get('type'),x.get('name'),x.get('class_name') or x.get('text')=='***' and 'secret' or '') for x in (r.get('bindings') or [])]
print('compat:', r.get('compatibility_date'))
for x in b: print(' ', x)
"
