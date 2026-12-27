#!/bin/sh
# 一键运行仓库内的离线测试；不需要手机、ADB 或网络。
set -eu

ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
cd "$ROOT"

fail=0

run() {
  label=$1
  shift
  printf '\n==> %s\n' "$label"
  if "$@"; then
    printf 'PASS  %s\n' "$label"
  else
    printf 'FAIL  %s\n' "$label"
    fail=1
  fi
}

run "plugin manifests" node scripts/check-manifests.mjs
run "local-prompt-coach (node)" node --test local-prompt-coach/test/*.test.js
run "local-learn-space (node)" node --test local-learn-space/test/*.test.js
run "local-daily-mind plugin (node)" node local-daily-mind/test/plugin.test.mjs
run "local-daily-mind app logic (node)" node --test local-daily-mind/test/app_logic.test.mjs
run "local-daily-mind backend + UI fixtures (python)" \
  python3 -m unittest discover -s local-daily-mind/test -p 'test_*.py' -v

if [ "$fail" -ne 0 ]; then
  printf '\nSome tests failed.\n' >&2
  exit 1
fi

printf '\nAll offline tests passed.\n'
