#!/usr/bin/env python3
"""原生 Python 启动竞态的静态检查：主界面与定时任务必须共用同一把启动锁。"""

from __future__ import annotations

import unittest
from pathlib import Path

REPO = Path(__file__).resolve().parents[2]
JAVA_DIR = REPO / "daily-mind-app" / "app" / "src" / "main" / "java" / "com" / "xiaomazz" / "dailymind"


class PythonRuntimeTest(unittest.TestCase):
    def test_shared_synchronized_python_starter(self) -> None:
        runtime = JAVA_DIR / "PythonRuntime.java"
        self.assertTrue(runtime.is_file())
        text = runtime.read_text(encoding="utf-8")
        self.assertIn("synchronized (LOCK)", text)
        self.assertIn("Python.isStarted()", text)
        self.assertIn("Python.start(", text)
        self.assertIn('synchronized', text)
        self.assertIn("static void ensureStarted", text)

    def test_main_activity_and_tick_worker_use_shared_starter(self) -> None:
        main = (JAVA_DIR / "MainActivity.java").read_text(encoding="utf-8")
        worker = (JAVA_DIR / "TickWorker.java").read_text(encoding="utf-8")
        self.assertIn("PythonRuntime.ensureStarted(", main)
        self.assertIn("PythonRuntime.ensureStarted(", worker)
        # 不能再各自调用 Python.start（会抛 Python already started）
        self.assertNotIn("Python.start(", main)
        self.assertNotIn("Python.start(", worker)
        self.assertNotIn("AndroidPlatform", worker)


if __name__ == "__main__":
    unittest.main(verbosity=2)
