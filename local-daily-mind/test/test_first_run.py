#!/usr/bin/env python3
"""首次启动选择「导入旧版数据 / 空白开始」的静态行为检查。"""

from __future__ import annotations

import unittest
from pathlib import Path

REPO = Path(__file__).resolve().parents[2]
MAIN = REPO / "daily-mind-app" / "app" / "src" / "main"
JAVA_DIR = MAIN / "java" / "com" / "xiaomazz" / "dailymind"
GUIDE = REPO / "local-daily-mind" / "backend" / "app" / "guide"


def method_body(source: str, name: str) -> str:
    start = source.find(name + "(")
    if start < 0:
        return ""
    brace = source.find("{", start)
    if brace < 0:
        return ""
    depth = 0
    for i in range(brace, len(source)):
        if source[i] == "{":
            depth += 1
        elif source[i] == "}":
            depth -= 1
            if depth == 0:
                return source[brace + 1:i]
    return ""


class FirstRunTest(unittest.TestCase):
    def setUp(self) -> None:
        self.main = (JAVA_DIR / "MainActivity.java").read_text(encoding="utf-8")
        self.migrator = (JAVA_DIR / "DataMigrator.java").read_text(encoding="utf-8")

    def test_first_run_asks_before_import(self) -> None:
        self.assertIn("showFirstRunChoice(dataDir)", self.main)
        startup = method_body(self.main, "void beginStartup")
        self.assertIn("showFirstRunChoice", startup)
        self.assertNotIn("DataMigrator.migrate(", startup)
        self.assertNotIn("launchSafPicker()", startup)
        # 应用内先让用户选，启动时不向系统要「所有文件访问」权限
        self.assertNotIn("requestAllFilesAccess", self.main)
        self.assertNotIn("ACTION_MANAGE_APP_ALL_FILES_ACCESS_PERMISSION", self.main)

    def test_blank_start_and_explicit_import(self) -> None:
        self.assertIn("空白开始", self.main)
        self.assertIn("导入旧版数据", self.main)
        self.assertIn("DataMigrator.markFreshStart(dataDir)", self.main)
        self.assertIn("markFreshStart(File dataDir)", self.migrator)
        self.assertIn('meta.put("source", "fresh")', self.migrator)

    def test_on_resume_does_not_start_migration(self) -> None:
        resume = method_body(self.main, "onResume")
        self.assertIn("scheduleClipboardCheck", resume)
        self.assertNotIn("beginStartup", resume)
        self.assertNotIn("launchSafPicker", resume)
        self.assertNotIn("detectLegacyDir", resume)

    def test_guide_describes_new_choice(self) -> None:
        for name in ("01-overview.md", "09-data.md"):
            text = (GUIDE / name).read_text(encoding="utf-8")
            self.assertIn("空白开始", text)
            self.assertIn("导入旧版数据", text)


if __name__ == "__main__":
    unittest.main(verbosity=2)
