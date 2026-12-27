#!/usr/bin/env python3
"""每日大脑后台的离线冒烟测试：不联网、不启动守护进程。"""

from __future__ import annotations

import json
import os
import subprocess
import sys
import tempfile
import unittest
from datetime import timedelta
from pathlib import Path
from unittest import mock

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


class LearningSpaceTest(unittest.TestCase):
    def load_module(self):
        if str(BACKEND) not in sys.path:
            sys.path.insert(0, str(BACKEND))
        import daily_mind

        return daily_mind

    def test_reads_next_node_and_goal_from_plan(self) -> None:
        dm = self.load_module()
        with tempfile.TemporaryDirectory() as tmp:
            topic = Path(tmp) / "curriculum" / "示例课"
            topic.mkdir(parents=True)
            (topic / "plan.md").write_text(
                "---\ntopic: 示例课\ngoal: 学会示例\n---\n\n## 学习顺序\n\n- [x] 基础\n- [~] 进阶\n- [ ] 应用\n",
                encoding="utf-8",
            )
            with mock.patch.dict(os.environ, {"DSH_LEARN_SPACE_ROOT": ""}):
                rows = dm.learning_next({"learningSpaceRoot": tmp})
        self.assertEqual(len(rows), 1)
        self.assertEqual(rows[0]["topic"], "示例课")
        self.assertEqual(rows[0]["goal"], "学会示例")
        self.assertEqual((rows[0]["done"], rows[0]["total"]), (1, 3))
        self.assertEqual(rows[0]["next"], "进阶")
        self.assertEqual(rows[0]["nextState"], "doing")

    def test_candidates_are_limited_and_deduped(self) -> None:
        dm = self.load_module()
        data = {
            "learning": [
                {"title": " A ", "goal": "G", "why": "W", "origin": [1]},
                {"title": "A"},
                {"title": ""},
                {"title": "B"},
                {"title": "C"},
                {"title": "D"},
            ]
        }
        rows = dm.normalize_learning_candidates(data)
        self.assertEqual([row["title"] for row in rows], ["A", "B", "C"])
        self.assertEqual(rows[0]["goal"], "G")
        self.assertEqual(rows[0]["origin"], [1])
        self.assertEqual(dm.normalize_learning_candidates({"learning": "bad"}), [])

    def test_prompt_mentions_learning_space_and_video_first(self) -> None:
        dm = self.load_module()
        cfg = {"categories": [{"key": "questions", "title": "提问待查", "hint": "问过的问题"}]}
        item = {"source": "dsh", "kind": "question", "createdAt": "2026-12-27T10:00:00+08:00", "title": "测试", "text": "内容", "url": ""}
        prompt = dm.build_prompt(cfg, [item], "2026-12-27", [{"topic": "示例课", "done": 1, "total": 3, "next": "进阶", "nextState": "doing"}])
        user = prompt[1]["content"]
        self.assertIn("示例课", user)
        self.assertIn("进阶", user)
        self.assertIn("视频", user)
        self.assertIn('"learning"', user)


class WeeklyAskTest(unittest.TestCase):
    def load_module(self):
        if str(BACKEND) not in sys.path:
            sys.path.insert(0, str(BACKEND))
        import daily_mind

        return daily_mind

    def test_weekly_review_parses_model_output_and_saves(self) -> None:
        dm = self.load_module()
        cfg = {"timezone": "Asia/Shanghai", "maxCharsPerItem": 1500}
        now = dm.now_local(cfg)
        item = {
            "id": "w1",
            "source": "dsh",
            "kind": "question",
            "title": "问题A",
            "text": "关于 RAG 的问题",
            "url": "",
            "tags": [],
            "createdAt": dm.iso(now - timedelta(minutes=5)),
        }
        reply = json.dumps(
            {
                "summary": "这段时间主要在了解 RAG。",
                "themes": [{"theme": "RAG", "summary": "检索增强", "origin": [1]}],
                "patterns": ["反复问 RAG"],
                "progress": ["看了两篇文章"],
                "next": ["做一个最小 RAG"],
            },
            ensure_ascii=False,
        )
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root / "weekly").mkdir()
            with (
                mock.patch.object(dm, "WEEKLY_DIR", root / "weekly"),
                mock.patch.object(dm, "load_inbox", return_value=[item]),
                mock.patch.object(dm, "llm_chat", return_value=reply),
                mock.patch.object(dm, "log"),
            ):
                report = dm.weekly_review(cfg, 7)
            self.assertEqual(report["themes"][0]["theme"], "RAG")
            self.assertEqual(report["itemCount"], 1)
            self.assertEqual(report["next"], ["做一个最小 RAG"])
            self.assertEqual(report["error"], "")
            files = list((root / "weekly").glob("*-7d.json"))
            self.assertEqual(len(files), 1)
            markdown = files[0].with_suffix(".md").read_text(encoding="utf-8")
            self.assertIn("RAG", markdown)
            self.assertIn("做一个最小 RAG", markdown)

    def test_weekly_review_falls_back_when_model_fails(self) -> None:
        dm = self.load_module()
        cfg = {"timezone": "Asia/Shanghai"}
        now = dm.now_local(cfg)
        item = {
            "id": "w2",
            "source": "dsh",
            "kind": "question",
            "title": "问题B",
            "text": "内容B",
            "createdAt": dm.iso(now - timedelta(minutes=3)),
        }
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root / "weekly").mkdir()
            with (
                mock.patch.object(dm, "WEEKLY_DIR", root / "weekly"),
                mock.patch.object(dm, "load_inbox", return_value=[item]),
                mock.patch.object(dm, "llm_chat", side_effect=RuntimeError("boom")),
                mock.patch.object(dm, "log"),
            ):
                report = dm.weekly_review(cfg, 7)
        self.assertIn("boom", report["error"])
        self.assertEqual(report["patterns"], ["dsh：1 条"])
        self.assertIn("1 条记录", report["summary"])

    def test_ask_today_uses_daily_context_and_saves_reply(self) -> None:
        dm = self.load_module()
        cfg = {"timezone": "Asia/Shanghai"}
        now = dm.now_local(cfg)
        day = now.strftime("%Y-%m-%d")
        daily = {
            "date": day,
            "summary": "今天问了 RAG",
            "highlights": [],
            "todos": [],
            "sections": [],
            "items": [
                {"id": "i1", "source": "dsh", "title": "问题A", "url": "", "createdAt": dm.iso(now)}
            ],
        }
        inbox_item = {
            "id": "i1",
            "source": "dsh",
            "title": "问题A",
            "text": "原始问题正文",
            "createdAt": dm.iso(now),
        }
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root / "daily").mkdir()
            (root / "daily" / f"{day}.json").write_text(
                json.dumps(daily, ensure_ascii=False), encoding="utf-8"
            )
            with (
                mock.patch.object(dm, "DAILY_DIR", root / "daily"),
                mock.patch.object(dm, "REPLIES_DIR", root / "replies"),
                mock.patch.object(dm, "load_inbox", return_value=[inbox_item]),
                mock.patch.object(dm, "llm_chat", return_value="你问了 RAG 相关的问题。") as fake,
                mock.patch.object(dm, "log"),
            ):
                result = dm.ask_today(cfg, "我今天问了什么？", day)
            self.assertTrue(result["ok"])
            self.assertEqual(result["answer"], "你问了 RAG 相关的问题。")
            saved = json.loads((root / "replies" / f"{day}.json").read_text(encoding="utf-8"))
            self.assertEqual(saved[-1]["question"], "我今天问了什么？")
            sent = fake.call_args[0][1]
            self.assertIn("原始问题正文", sent[1]["content"])
            self.assertIn("我今天问了什么？", sent[1]["content"])

    def test_ask_today_rejects_empty_question(self) -> None:
        dm = self.load_module()
        with self.assertRaises(ValueError):
            dm.ask_today({"timezone": "Asia/Shanghai"}, "   ", "2026-12-27")


if __name__ == "__main__":
    unittest.main(verbosity=2)
