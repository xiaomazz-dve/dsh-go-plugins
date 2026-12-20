#!/data/data/com.termux/files/usr/bin/bash
# Stop the Termux runner and its supervisor.
set -u
export PREFIX=/data/data/com.termux/files/usr
export HOME=/data/data/com.termux/files/home
PIDFILE="$HOME/.wechat_runner.pid"
if [ -f "$PIDFILE" ]; then
  OLD=$(cat "$PIDFILE" 2>/dev/null)
  if [ -n "$OLD" ]; then
    kill "$OLD" 2>/dev/null || true
  fi
  rm -f "$PIDFILE"
fi
# Kill any runner process that was reparented by the supervisor.
pkill -f 'python3 runner.py' 2>/dev/null || true
echo "runner stopped"
