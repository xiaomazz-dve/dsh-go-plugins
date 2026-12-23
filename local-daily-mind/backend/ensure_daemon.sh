#!/bin/bash
# 保证每日大脑后台服务在运行；由插件状态条定时调用，也可以手动执行。
set -u
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
cd "$SCRIPT_DIR" || exit 1
export DAILY_MIND_DIR="${DAILY_MIND_DIR:-/sdcard/Download/DSH-Go/DailyMind}"
if pgrep -f "daily_mind.py daemon" >/dev/null 2>&1; then
  exit 0
fi
mkdir -p "$DAILY_MIND_DIR"
nohup python3 "$SCRIPT_DIR/daily_mind.py" daemon --port 8790 \
  >> "$DAILY_MIND_DIR/daemon.log" 2>&1 &
