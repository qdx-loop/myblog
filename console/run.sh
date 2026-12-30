#!/usr/bin/env bash
# myblog-console 启动器
# 优先使用系统 python3（本机已装 flask + pyyaml）；缺依赖时自建 .venv 兜底。
set -euo pipefail
cd "$(dirname "$0")"

PORT="${PORT:-8787}"

# 已有控制台在运行时直接提示，避免 "Address already in use"
if [ -n "$(ss -ltnH "sport = :$PORT" 2>/dev/null || true)" ]; then
    if curl -fsS --max-time 2 "http://127.0.0.1:$PORT/api/status" >/dev/null 2>&1; then
        echo "控制台已在运行（端口 $PORT），无需重复启动。"
        echo "  本机:   http://127.0.0.1:$PORT"
        LAN_IP="$(hostname -I 2>/dev/null | awk '{print $1}')"
        [ -n "$LAN_IP" ] && echo "  局域网: http://$LAN_IP:$PORT"
        echo "  公网:   https://console.lssx.de5.net/"
        exit 0
    fi
    echo "端口 $PORT 已被其他程序占用，可换端口启动：PORT=8788 ./run.sh" >&2
    exit 1
fi


if python3 -c "import flask, yaml" 2>/dev/null; then
    PY=python3
else
    [ -d .venv ] || python3 -m venv .venv
    .venv/bin/pip install -q --upgrade pip >/dev/null 2>&1 || true
    .venv/bin/pip install -q flask pyyaml
    PY=.venv/bin/python
fi

exec "$PY" app.py --port "$PORT" "$@"
