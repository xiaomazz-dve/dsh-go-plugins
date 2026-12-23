#!/bin/bash
if pgrep -f "daily_mind.py daemon" >/dev/null 2>&1; then
  pkill -f "daily_mind.py daemon" || true
  echo "已停止每日大脑服务"
else
  echo "每日大脑服务未在运行"
fi
