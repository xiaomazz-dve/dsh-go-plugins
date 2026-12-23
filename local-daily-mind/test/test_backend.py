#!/usr/bin/env python3
"""每日大脑后台的离线冒烟测试：不联网、不启动守护进程。"""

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


class DailyMindSmokeTest(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory()
        self.env = {**os.environ, "DAILY_MIND_DIR": self.tmp.name}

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

    def test_init_ingest_dedupe_and_status(self) -> None:
        self.assertEqual(self.run_cli("init").stdout.strip(), "created")

        first = self.run_cli("ingest", "--source", "manual", "--kind", "thought", stdin="离线测试的想法\n")
        self.assertEqual(json.loads(first.stdout)["added"], 1)

        second = self.run_cli("ingest", "--source", "manual", "--kind", "thought", stdin="离线测试的想法\n")
        self.assertEqual(json.loads(second.stdout)["added"], 0)

        status = json.loads(self.run_cli("status").stdout)
        self.assertEqual(status["inboxCount"], 1)

    def test_source_schedule_save_and_delete(self) -> None:
        self.run_cli("init")
        sources = json.loads(self.run_cli("sources").stdout)
        self.assertIn("dsh", [item["type"] for item in sources["catalog"]])

        saved = json.loads(
            self.run_cli(
                "source-save",
                stdin=json.dumps(
                    {
                        "type": "dsh",
                        "name": "第二个 DSH 对话",
                        "enabled": False,
                        "scheduleMode": "days",
                        "intervalHours": 48,
                        "scheduleTime": "09:30",
                        "scheduleDays": 2,
                    },
                    ensure_ascii=False,
                ),
            ).stdout
        )
        self.assertTrue(saved["ok"])
        source_id = saved["id"]
        sources = json.loads(self.run_cli("sources").stdout)
        created = next(item for item in sources["sources"] if item["id"] == source_id)
        self.assertEqual(created["scheduleMode"], "days")
        self.assertEqual(created["scheduleDays"], 2)
        self.assertEqual(created["scheduleTime"], "09:30")
        self.assertFalse(created["enabled"])

        deleted = json.loads(
            self.run_cli("source-delete", stdin=json.dumps({"id": source_id})).stdout
        )
        self.assertTrue(deleted["ok"])
        sources = json.loads(self.run_cli("sources").stdout)
        self.assertNotIn(source_id, [item["id"] for item in sources["sources"]])


if __name__ == "__main__":
    unittest.main(verbosity=2)
