#!/bin/bash
set -e
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
export DAILY_MIND_DIR="${DAILY_MIND_DIR:-/sdcard/Download/DSH-Go/DailyMind}"
cd "$SCRIPT_DIR"
python3 daily_mind.py init
bash ensure_daemon.sh
echo "每日大脑服务已启动"
