#!/usr/bin/env bash
# 重启工作室服务：按端口找进程，避免误杀（pkill -f 会匹配到调用它的 shell 自己）
set -u
PORT="${1:-7801}"
PID=$(ss -lptn "sport = :$PORT" 2>/dev/null | grep -oP 'pid=\K[0-9]+' | head -1)
if [ -n "${PID:-}" ]; then kill "$PID" 2>/dev/null; sleep 1; fi
cd "$(dirname "$0")/.."
DSH_STUDIO_PORT="$PORT" nohup node server/index.mjs > /tmp/dsh-studio.log 2>&1 &
echo $! > /tmp/dsh-studio.pid
sleep 4
cat /tmp/dsh-studio.log
