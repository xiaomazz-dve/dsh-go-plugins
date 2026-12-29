#!/usr/bin/env python3
"""随 App 预置《作者的话》《使用说明》到收件箱的离线测试。"""

from __future__ import annotations

import importlib
import json
import os
import shutil
import sys
import tempfile
import unittest
from datetime import datetime, timedelta
from pathlib import Path
from unittest import mock

BACKEND = Path(__file__).resolve().parents[1] / "backend"
if str(BACKEND) not in sys.path:
    sys.path.insert(0, str(BACKEND))

import daily_mind  # noqa: E402


class WelcomeDocsSeedingTest(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory()
        self.env = mock.patch.dict(
            os.environ,
            {"DAILY_MIND_DIR": self.tmp.name, "DAILY_MIND_STANDALONE": "1"},
        )
        self.env.start()
        self.dm = importlib.reload(daily_mind)
        self.dm.APP_DIR = BACKEND / "app"
        self.dm.init_config()
        self.cfg = self.dm.load_config()

    def tearDown(self) -> None:
        self.env.stop()
        self.tmp.cleanup()

    def test_bundled_docs_exist_in_app_assets(self) -> None:
        docs = BACKEND / "app" / "docs"
        self.assertIn("使用今日大脑", (docs / "author-note.md").read_text(encoding="utf-8"))
        self.assertIn("今日大脑怎么用", (docs / "usage-guide.md").read_text(encoding="utf-8"))

    def test_seed_creates_two_separate_markdown_inbox_items_once(self) -> None:
        added = self.dm.seed_welcome_docs(self.cfg)
        self.assertEqual(added, 2)
        self.dm.seed_welcome_docs(self.cfg)
        items = self.dm.load_inbox()
        self.assertEqual(len(items), 2)
        by_title = {item["title"]: item for item in items}
        self.assertEqual(set(by_title), {"作者的话", "使用说明"})
        for title, item in by_title.items():
            self.assertEqual(item["id"], {
                "作者的话": "system-doc-author",
                "使用说明": "system-doc-guide",
            }[title])
            self.assertEqual(item["source"], "manual")
            self.assertTrue(item["meta"]["markdown"])
            self.assertEqual(item["meta"]["format"], "markdown")
            self.assertTrue(item["meta"]["systemDoc"])
            self.assertIn("说明", item["tags"])
        self.assertIn("使用今日大脑", by_title["作者的话"]["text"])
        self.assertIn("为什么找不到粘贴链接", by_title["使用说明"]["text"])

    def test_docs_do_not_enter_daily_summary_or_today_count(self) -> None:
        self.dm.seed_welcome_docs(self.cfg)
        now = self.dm.now_local(self.cfg)
        start, end = now - timedelta(hours=1), now + timedelta(hours=1)
        self.assertEqual(self.dm.select_items(self.cfg, start, end), [])
        self.assertEqual(self.dm.select_items_between(self.cfg, start, end, 50), [])
        self.assertEqual(self.dm.today_payload(self.cfg)["counts"]["today"], 0)
        self.assertEqual(self.dm.today_payload(self.cfg)["counts"]["inbox"], 2)

        manual = self.dm.normalize_item(
            {
                "id": "manual-today-1",
                "source": "manual",
                "kind": "note",
                "title": "今天的一条",
                "text": "foo",
                "createdAt": self.dm.iso(now),
            },
            self.cfg,
        )
        self.assertEqual(self.dm.append_items([manual], self.cfg), 1)
        selected = self.dm.select_items(self.cfg, start, end)
        self.assertEqual([item["id"] for item in selected], ["manual-today-1"])
        self.assertEqual(self.dm.today_payload(self.cfg)["counts"]["today"], 1)

    def test_docs_are_visible_in_inbox_payload(self) -> None:
        self.dm.seed_welcome_docs(self.cfg)
        payload = self.dm.inbox_payload(self.cfg, limit=10)
        titles = {item["title"] for item in payload["items"]}
        self.assertEqual(titles, {"作者的话", "使用说明"})
        self.assertEqual(payload["total"], 2)

    def test_non_standalone_does_not_seed_plugin_inbox(self) -> None:
        with mock.patch.object(self.dm, "STANDALONE", False):
            self.assertEqual(self.dm.seed_welcome_docs(self.cfg), 0)
        self.assertEqual(self.dm.load_inbox(), [])

    def test_missing_docs_are_skipped(self) -> None:
        self.dm.APP_DIR = Path(self.tmp.name) / "empty-app"
        self.assertEqual(self.dm.seed_welcome_docs(self.cfg), 0)
        self.assertEqual(self.dm.load_inbox(), [])

    def test_existing_doc_text_refreshes_in_place_on_update(self) -> None:
        app = Path(self.tmp.name) / "app"
        shutil.copytree(BACKEND / "app" / "docs", app / "docs")
        self.dm.APP_DIR = app
        self.assertEqual(self.dm.seed_welcome_docs(self.cfg), 2)
        first = self.dm.load_inbox()
        author = next(it for it in first if it["id"] == "system-doc-author")
        created = author["createdAt"]
        guide_path = app / "docs" / "usage-guide.md"
        guide_path.write_text(guide_path.read_text(encoding="utf-8") + "\n\n补充一行。\n", encoding="utf-8")
        self.assertEqual(self.dm.seed_welcome_docs(self.cfg), 0)
        second = self.dm.load_inbox()
        self.assertEqual(len(second), 2)
        guide = next(it for it in second if it["id"] == "system-doc-guide")
        self.assertTrue(guide["text"].endswith("补充一行。"))
        author2 = next(it for it in second if it["id"] == "system-doc-author")
        self.assertEqual(author2["createdAt"], created)


if __name__ == "__main__":
    unittest.main()
