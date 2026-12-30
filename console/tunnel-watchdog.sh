#!/usr/bin/env bash
# 监控公网控制台入口；Ninja VPN 重启后 fake-IP 映射会变化，
# cloudflared 缓存的旧 fake IP 会导致 Cloudflare 1033，连续失败后自动重启隧道。
set -u

URL="${MYBLOG_TUNNEL_URL:-https://console.lssx.de5.net/}"
STATE_DIR="${XDG_RUNTIME_DIR:-/tmp}/myblog-tunnel-watchdog"
FAIL_FILE="$STATE_DIR/fail"
STAMP_FILE="$STATE_DIR/last-restart"
mkdir -p "$STATE_DIR"

code="$(curl -s -o /dev/null -w '%{http_code}' --max-time 8 "$URL" 2>/dev/null || true)"
case "$code" in
    200|401)
        rm -f "$FAIL_FILE"
        exit 0
        ;;
esac

fails="$(cat "$FAIL_FILE" 2>/dev/null || echo 0)"
fails=$((fails + 1))
echo "$fails" > "$FAIL_FILE"
[ "$fails" -lt 2 ] && exit 0

now="$(date +%s)"
last="$(cat "$STAMP_FILE" 2>/dev/null || echo 0)"
# 重启后最多每 5 分钟再试一次，避免离线时频繁重启
[ $((now - last)) -lt 300 ] && exit 0

echo "$now" > "$STAMP_FILE"
rm -f "$FAIL_FILE"
systemctl --user restart myblog-tunnel.service
