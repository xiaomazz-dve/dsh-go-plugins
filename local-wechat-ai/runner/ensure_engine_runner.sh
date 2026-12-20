#!/bin/bash
# Start the WeChat runner from the DSH Go engine host when no runner is
# already answering on 127.0.0.1:8765.
set -u

DIR=/sdcard/Download/DSH-Go/WeChatAgent
cd /root/DSH/wechat-ai || exit 1

export WECHAT_AGENT_DIR="$DIR"
export WECHAT_AGENT_SHELL=adb
export PATH="/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin:${PATH:-}"
export TMPDIR="${TMPDIR:-/tmp}"

# Best effort: reconnect the engine's ADB client to the last known wireless
# debugging endpoint.  The port file is updated when the port changes.
OLD_SERIAL="$(cat "$DIR/adb_serial" 2>/dev/null | tr -d '\r\n')"
/usr/local/bin/python3 /root/DSH/wechat-ai/discover_adb.py >/dev/null 2>&1 || true
SERIAL="$(cat "$DIR/adb_serial" 2>/dev/null | tr -d '\r\n')"
SERIAL_CHANGED=0
if [ "$OLD_SERIAL" != "$SERIAL" ]; then
  SERIAL_CHANGED=1
fi
if [ -n "$SERIAL" ]; then
  /usr/bin/adb connect "$SERIAL" >/dev/null 2>&1 || true
fi

# If the configured model is the local Qwen service, bring it up as well.
/usr/local/bin/python3 - <<'PY' >/dev/null 2>&1
import json
import urllib.request

config = json.load(open("/sdcard/Download/DSH-Go/WeChatAgent/config.json", encoding="utf-8"))
base_url = str(config.get("model", {}).get("baseUrl", ""))
local_qwen = "127.0.0.1:8080" in base_url or "localhost:8080" in base_url
if not local_qwen:
    raise SystemExit(0)
try:
    response = urllib.request.urlopen("http://127.0.0.1:8080/health", timeout=2)
    raise SystemExit(0 if response.status == 200 else 2)
except Exception:
    raise SystemExit(2)
PY
QWEN_CHECK_RC=$?
if [ "$QWEN_CHECK_RC" -eq 2 ] && ! /usr/bin/pgrep -f '/root/llm/start_qwen_loop.sh' >/dev/null 2>&1; then
  /usr/bin/nohup /usr/bin/setsid /bin/bash /root/llm/start_qwen_loop.sh \
    >> /root/llm/supervisor.out 2>&1 < /dev/null &
fi

# If the engine-hosted runner is already healthy, keep it.  If ADB was
# reconnected on a different random port, restart it so the shell backend
# picks up the new serial.  Never touch a separate Termux runner.
/usr/local/bin/python3 - <<'PY' >/dev/null 2>&1
import json
import urllib.request

try:
    status = json.loads(
        urllib.request.urlopen("http://127.0.0.1:8765/status", timeout=2).read()
    )
except Exception:
    raise SystemExit(1)
if status.get("running") is not True:
    raise SystemExit(1)
raise SystemExit(0 if status.get("shizuku") else 2)
PY
RUN_STATE_RC=$?

if [ "$RUN_STATE_RC" -eq 0 ] && [ "$SERIAL_CHANGED" -eq 0 ]; then
  exit 0
fi

if [ "$RUN_STATE_RC" -eq 1 ]; then
  : # no runner is serving; start a new one below
else
  if /usr/bin/pgrep -f '^/usr/local/bin/python3 runner\.py$' >/dev/null 2>&1; then
    /usr/bin/pkill -TERM -f '^/usr/local/bin/python3 runner\.py$' >/dev/null 2>&1 || true
    sleep 1
  else
    exit 0
  fi
fi

/usr/bin/nohup /usr/bin/setsid /usr/local/bin/python3 runner.py \
  >> "$DIR/runner.log" 2>&1 < /dev/null &
