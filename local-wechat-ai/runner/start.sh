#!/data/data/com.termux/files/usr/bin/bash
# Start the WeChat auto-reply runner inside Termux, using the phone's existing
# wireless-ADB connection for shell commands.  (Shizuku's rish path requires
# the Shizuku app to answer a consent request for every new caller process and
# timed out on this vivo firmware, so the runner uses this always-on ADB
# channel instead.)  The background supervisor restarts Python if it exits.
set -u

export PREFIX=/data/data/com.termux/files/usr
export HOME=/data/data/com.termux/files/home
export PATH="$PREFIX/bin:/system/bin:/system/xbin"
export LD_LIBRARY_PATH="$PREFIX/lib"
export TERM="${TERM:-xterm-256color}"
export SHELL="$PREFIX/bin/bash"
export TMPDIR="$PREFIX/tmp"
mkdir -p "$TMPDIR"

BASE_DIR=/sdcard/Download/DSH-Go/WeChatAgent
export WECHAT_AGENT_DIR="$BASE_DIR"
export WECHAT_AGENT_SHELL=adb
export WECHAT_AGENT_ADB_SERIAL="${WECHAT_AGENT_ADB_SERIAL:-$(cat "$BASE_DIR/adb_serial" 2>/dev/null || printf '127.0.0.1:5555')}"
export ANDROID_ADB_SERVER_PORT="${ANDROID_ADB_SERVER_PORT:-5038}"
export WECHAT_AGENT_HOST=127.0.0.1
export WECHAT_AGENT_PORT=8765

PIDFILE="$HOME/.wechat_runner.pid"
if [ -f "$PIDFILE" ]; then
  OLD=$(cat "$PIDFILE" 2>/dev/null)
  if [ -n "$OLD" ] && kill -0 "$OLD" 2>/dev/null; then
    echo "already running pid=$OLD"
    exit 0
  fi
fi

# Best-effort wake lock (requires the Termux:API companion app).
termux-wake-lock >/dev/null 2>&1 || true

# Start Termux's own ADB server and connect to the phone's wireless-debugging
# daemon over loopback.  The same authorized key is used by the ADB server.
adb start-server >/dev/null 2>&1 || true
adb connect "$WECHAT_AGENT_ADB_SERIAL" >/dev/null 2>&1 || true

# The helper lives in /data/local/tmp and can be cleared after a reboot.
if ! adb -s "$WECHAT_AGENT_ADB_SERIAL" shell 'test -f /data/local/tmp/wxui.jar' >/dev/null 2>&1; then
  adb -s "$WECHAT_AGENT_ADB_SERIAL" push "$BASE_DIR/wxui.jar" /data/local/tmp/wxui.jar >/dev/null 2>&1 || true
  adb -s "$WECHAT_AGENT_ADB_SERIAL" shell 'chmod 600 /data/local/tmp/wxui.jar' >/dev/null 2>&1 || true
fi
if ! adb -s "$WECHAT_AGENT_ADB_SERIAL" shell 'test -x /data/local/tmp/vdisplay' >/dev/null 2>&1; then
  adb -s "$WECHAT_AGENT_ADB_SERIAL" push "$BASE_DIR/vdisplay" /data/local/tmp/vdisplay >/dev/null 2>&1 || true
  adb -s "$WECHAT_AGENT_ADB_SERIAL" shell 'chmod 755 /data/local/tmp/vdisplay' >/dev/null 2>&1 || true
fi
if ! adb -s "$WECHAT_AGENT_ADB_SERIAL" shell 'test -f /data/local/tmp/vd.jar' >/dev/null 2>&1; then
  adb -s "$WECHAT_AGENT_ADB_SERIAL" push "$BASE_DIR/vd.jar" /data/local/tmp/vd.jar >/dev/null 2>&1 || true
  adb -s "$WECHAT_AGENT_ADB_SERIAL" shell 'chmod 600 /data/local/tmp/vd.jar' >/dev/null 2>&1 || true
fi

cd "$BASE_DIR" || exit 1
nohup bash -c 'cd "$WECHAT_AGENT_DIR" || exit 1; while true; do python3 runner.py >> runner.log 2>&1; sleep 3; done' >/dev/null 2>&1 &
echo $! > "$PIDFILE"
sleep 1
echo "runner supervisor pid=$(cat "$PIDFILE")"
