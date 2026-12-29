#!/usr/bin/env python3
"""独立模式（embedded 场景）离线冒烟测试：不联网、不启动服务。"""

from __future__ import annotations

import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

BACKEND = Path(__file__).resolve().parents[1] / "backend"
SCRIPT = BACKEND / "daily_mind.py"


class StandaloneTest(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory()
        self.env = {
            **os.environ,
            "DAILY_MIND_DIR": self.tmp.name,
            "DAILY_MIND_STANDALONE": "1",
        }

    def tearDown(self) -> None:
        self.tmp.cleanup()

    def run_cli(self, *args: str, stdin: str | None = None) -> subprocess.CompletedProcess:
        return subprocess.run(
            [sys.executable, str(SCRIPT), *args],
            input=stdin,
            env=self.env,
            capture_output=True,
            text=True,
            check=True,
        )

    def test_standalone_sources_are_empty_and_adapters_report_environment(self) -> None:
        self.assertEqual(self.run_cli("init").stdout.strip(), "created")
        payload = json.loads(self.run_cli("sources").stdout)
        self.assertTrue(payload["standalone"])
        # 独立版默认不预置任何自动采集来源
        self.assertEqual(payload["sources"], [])
        catalog = {item["type"]: item for item in payload["catalog"]}
        for name in ("dsh", "dedao", "deepseek", "grok"):
            self.assertIn(name, catalog)
            item = catalog[name]
            # 自建适配器暴露独立版声明，并由 check_environment 决定是否可用
            standalone = item.get("standalone")
            self.assertIsInstance(standalone, dict)
            self.assertFalse(standalone.get("builtin"))
            self.assertTrue(standalone.get("requires"))
            self.assertEqual(standalone.get("healthcheck"), "check_environment")
            self.assertTrue(
                str(standalone.get("tutorial") or "").endswith(f"tutorials/{name}.md")
            )
            if item["available"]:
                self.assertEqual(item["unavailableReason"], "")
            else:
                self.assertTrue(str(item["unavailableReason"]).startswith("需自建："))

    def test_standalone_lock_lives_in_data_dir(self) -> None:
        self.run_cli("init")
        self.run_cli(
            "ingest", "--source", "manual", "--kind", "note", stdin="独立模式离线记录\n"
        )
        locks = list(Path(self.tmp.name).glob("*.lock"))
        self.assertTrue(locks, "锁文件应该放在数据目录内而不是 /tmp")
        for lock in locks:
            self.assertEqual(lock.parent, Path(self.tmp.name))

    def test_standalone_model_auth_is_bearer_only(self) -> None:
        code = (
            "import os, sys\n"
            f"sys.path.insert(0, {str(BACKEND)!r})\n"
            f"os.environ['DAILY_MIND_DIR'] = {self.tmp.name!r}\n"
            "os.environ['DAILY_MIND_STANDALONE'] = '1'\n"
            "import daily_mind as dm\n"
            "base = 'https://api.deepseek.com/v1'\n"
            "print(dm._resolve_model_auth({'model': {}}, {}, base, ''))\n"
            "print(dm._resolve_model_auth({'model': {}}, {}, base, 'sk-test'))\n"
            "print(repr(dm.read_dsh_token()))\n"
        )
        run = subprocess.run(
            [sys.executable, "-c", code], env={**os.environ}, capture_output=True, text=True
        )
        self.assertEqual(run.returncode, 0, run.stderr)
        self.assertEqual(run.stdout.strip().splitlines(), ["none", "bearer", "''"])


if __name__ == "__main__":
    unittest.main(verbosity=2)
