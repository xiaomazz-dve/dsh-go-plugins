#!/usr/bin/env python3
"""独立应用新增后台能力的离线测试：不联网、不调用模型。"""

from __future__ import annotations

import importlib
import json
import os
import sys
import tempfile
import unittest
from datetime import datetime
from pathlib import Path
from unittest import mock

BACKEND = Path(__file__).resolve().parents[1] / "backend"


class AppBackendTest(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory()
        root = Path(self.tmp.name)
        self.env = mock.patch.dict(
            os.environ,
            {
                "DAILY_MIND_DIR": self.tmp.name,
                "DAILY_MIND_SECRET_PATH": str(root / "model-secret.json"),
            },
        )
        self.env.start()
        if str(BACKEND) not in sys.path:
            sys.path.insert(0, str(BACKEND))
        import daily_mind

        self.dm = importlib.reload(daily_mind)
        self.cfg = self.dm.load_config()

    def tearDown(self) -> None:
        self.env.stop()
        self.tmp.cleanup()

    def _add_item(self, **overrides):
        data = {
            "id": "item-1",
            "source": "dsh",
            "kind": "question",
            "title": "一条真实记录",
            "text": "关于每日大脑独立应用的记录正文",
            "url": "",
            "createdAt": "2026-12-28T09:00:00+08:00",
        }
        data.update(overrides)
        item = self.dm.normalize_item(data, self.cfg)
        self.dm.append_items([item], self.cfg)
        return item

    def test_fallback_keeps_original_items_grouped_by_source(self) -> None:
        items = [
            {"source": "dsh", "title": "A", "text": "a"},
            {"source": "dsh", "title": "B", "text": "b"},
            {"source": "dedao", "title": "C", "text": "c"},
        ]
        data = self.dm.fallback_digest(self.cfg, items)
        self.assertTrue(data["fallback"])
        self.assertIn("source:dsh", data["sections"])
        self.assertIn("source:dedao", data["sections"])
        self.assertEqual(data["sectionTitles"]["source:dsh"], "DSH Go")
        self.assertEqual(data["sections"]["source:dsh"][0]["title"], "A")
        self.assertEqual(data["sections"]["source:dsh"][1]["summary"], "b")

    def test_inbox_search_and_source_filter(self) -> None:
        self._add_item(id="a", title="每日大脑", text="独立应用")
        self._add_item(id="b", source="dedao", title="笔记", text="每日大脑的采集")
        all_rows = self.dm.inbox_payload(self.cfg)
        self.assertEqual(all_rows["total"], 2)
        self.assertEqual({row["id"] for row in all_rows["sources"]}, {"dsh", "dedao"})
        filtered = self.dm.inbox_payload(self.cfg, q="独立", source="dsh")
        self.assertEqual(filtered["total"], 1)
        self.assertEqual(filtered["items"][0]["id"], "a")
        self.assertEqual(self.dm.inbox_payload(self.cfg, source="dedao")["total"], 1)

    def test_actions_support_done_snooze_pin_dismiss_and_undo(self) -> None:
        today = self.dm.now_local(self.cfg).strftime("%Y-%m-%d")
        daily = {
            "date": today,
            "todos": ["离线测试待办"],
            "sections": [],
            "learning": {"candidates": []},
        }
        self.dm.DAILY_DIR.mkdir(parents=True, exist_ok=True)
        (self.dm.DAILY_DIR / f"{today}.json").write_text(
            json.dumps(daily, ensure_ascii=False), encoding="utf-8"
        )
        key = f"todo:{self.dm.sha1short('离线测试待办')}"
        self.assertEqual(len(self.dm.todos_payload(self.cfg)), 1)
        self.assertEqual(len(self.dm.review_queue(self.cfg)), 1)

        pinned = self.dm.apply_action(self.cfg, key, "pin")
        self.assertTrue(pinned["state"]["pinned"])
        self.dm.apply_action(self.cfg, key, "undo")
        self.assertFalse(self.dm.read_actions()["items"][key]["pinned"])

        snoozed = self.dm.apply_action(self.cfg, key, "snooze", 3)
        self.assertEqual(snoozed["state"]["status"], "snoozed")
        self.assertIn("snoozeUntil", snoozed["state"])
        # 未到期的推迟条目不再出现在回顾队列
        self.assertEqual(len(self.dm.review_queue(self.cfg)), 0)
        undone = self.dm.apply_action(self.cfg, key, "undo")
        self.assertEqual(undone["state"]["status"], "open")
        self.assertNotIn("snoozeUntil", undone["state"])

        done = self.dm.apply_action(self.cfg, key, "done")
        self.assertEqual(done["state"]["status"], "done")
        self.dm.apply_action(self.cfg, key, "undo")
        dismissed = self.dm.apply_action(self.cfg, key, "dismiss")
        self.assertEqual(dismissed["state"]["status"], "dismissed")
        saved = json.loads(self.dm.ACTIONS_PATH.read_text(encoding="utf-8"))
        self.assertEqual(saved["version"], 1)
        self.assertIn(key, saved["items"])

    def test_deep_thinking_generates_and_saves_turns(self) -> None:
        item = self._add_item(id="think-1")
        with mock.patch.object(self.dm, "llm_chat", return_value="这是追问的回答"):
            result = self.dm.think_item(self.cfg, item["id"], "followup", "为什么先备份？")
        self.assertTrue(result["ok"])
        self.assertEqual(result["turn"]["answer"], "这是追问的回答")
        with mock.patch.object(
            self.dm,
            "llm_chat",
            return_value=json.dumps(
                {"question": "如何迁移才不丢数据？", "why": "数据不可再生", "angles": ["先备份", "核对", "回滚"], "nextStep": "写一份迁移前检查清单"},
                ensure_ascii=False,
            ),
        ):
            organized = self.dm.think_item(self.cfg, item["id"], "organize", "")
        self.assertTrue(organized["ok"])
        self.assertEqual(organized["turn"]["question"], "如何迁移才不丢数据？")
        session = self.dm.load_thinking(item["id"])
        self.assertEqual([turn["mode"] for turn in session["turns"]], ["followup", "organize"])
        saved = json.loads(self.dm.thinking_path(item["id"]).read_text(encoding="utf-8"))
        self.assertEqual(len(saved["turns"]), 2)

    def test_model_error_is_recorded_for_deep_thinking(self) -> None:
        item = self._add_item(id="think-2")
        with mock.patch.object(self.dm, "llm_chat", side_effect=RuntimeError("模型不可用")):
            result = self.dm.think_item(self.cfg, item["id"], "followup", "追问")
        self.assertFalse(result["ok"])
        self.assertIn("模型不可用", result["turn"]["error"])
        self.assertEqual(len(self.dm.load_thinking(item["id"])["turns"]), 1)

    def test_topic_and_plan_generate_then_confirm_save(self) -> None:
        topic = self.dm.update_topics(
            self.cfg,
            {"action": "add", "title": "安卓独立应用开发", "goal": "做一个可安装的 App"},
        )
        topic_id = topic["item"]["id"]
        plan_json = {
            "title": "七天计划",
            "goal": "做出可安装的独立应用",
            "summary": "从 WebView 壳开始",
            "nodes": [
                {"title": "最小可运行应用", "goal": "装好环境", "tasks": ["创建项目"], "check": "能运行", "videos": "WebView 入门"},
                {"title": "接本机后台", "goal": "跑通接口", "tasks": ["调用接口"], "check": "能读取数据"},
            ],
            "schedule": [{"week": "第 1 周", "focus": "最小可运行应用"}],
        }
        with mock.patch.object(self.dm, "llm_chat", return_value=json.dumps(plan_json, ensure_ascii=False)):
            generated = self.dm.generate_plan(self.cfg, {"topicId": topic_id})
        self.assertTrue(generated["ok"])
        draft = generated["draft"]
        self.assertEqual(draft["status"], "draft")
        self.assertEqual(len(draft["nodes"]), 2)
        self.assertEqual(self.dm.list_plans(), [])

        saved = self.dm.save_plan(self.cfg, {"plan": draft, "topicId": topic_id})
        self.assertEqual(saved["status"], "saved")
        self.assertEqual(len(self.dm.list_plans()), 1)
        topics = self.dm.update_topics(self.cfg, {"action": "update", "id": topic_id, "status": "learning"})
        self.assertEqual(topics["item"]["status"], "learning")
        updated = self.dm.update_plan(self.cfg, {"id": saved["id"], "status": "done"})
        self.assertEqual(updated["status"], "done")
        self.dm.delete_plan(self.cfg, {"id": saved["id"]})
        self.assertEqual(self.dm.list_plans(), [])

    def test_plan_generation_failure_keeps_related_records(self) -> None:
        self._add_item(id="plan-1", title="WebView 学习", text="WebView 和本机后台")
        with mock.patch.object(self.dm, "llm_chat", side_effect=RuntimeError("模型不可用")):
            result = self.dm.generate_plan(self.cfg, {"topic": "WebView"})
        self.assertFalse(result["ok"])
        self.assertIsNone(result["draft"])
        self.assertIn("模型不可用", result["error"])
        self.assertEqual(result["related"][0]["id"], "plan-1")

    def test_model_key_is_local_and_never_returned(self) -> None:
        saved = self.dm.save_model_config(
            {"baseUrl": "https://api.deepseek.com/v1", "name": "deepseek-chat", "auth": "auto", "apiKey": "sk-local-test"}
        )
        self.assertTrue(saved["hasApiKey"])
        self.assertNotEqual(saved["apiKeyHint"], "sk-local-test")
        self.assertNotIn("sk-local-test", json.dumps(saved))
        self.assertNotIn("sk-local-test", self.dm.CONFIG_PATH.read_text(encoding="utf-8"))
        self.assertIn("sk-local-test", self.dm.SECRET_PATH.read_text(encoding="utf-8"))
        cleared = self.dm.save_model_config({"clearApiKey": True})
        self.assertFalse(cleared["hasApiKey"])
        self.assertNotIn("sk-local-test", self.dm.SECRET_PATH.read_text(encoding="utf-8"))

    def test_report_listing_and_date_reading(self) -> None:
        today = self.dm.now_local(self.cfg).strftime("%Y-%m-%d")
        self.dm.DAILY_DIR.mkdir(parents=True, exist_ok=True)
        (self.dm.DAILY_DIR / f"{today}.json").write_text(
            json.dumps({"date": today, "summary": "今天的总结", "itemCount": 2, "error": ""}, ensure_ascii=False),
            encoding="utf-8",
        )
        self.dm.WEEKLY_DIR.mkdir(parents=True, exist_ok=True)
        (self.dm.WEEKLY_DIR / f"{today}-7d.json").write_text(
            json.dumps({"days": 7, "summary": "周报总结", "itemCount": 3, "error": ""}, ensure_ascii=False),
            encoding="utf-8",
        )
        (self.dm.WEEKLY_DIR / f"{today}-30d.json").write_text(
            json.dumps({"days": 30, "summary": "月报总结", "itemCount": 4, "error": ""}, ensure_ascii=False),
            encoding="utf-8",
        )
        listing = self.dm.list_reports()
        self.assertEqual(listing["daily"][0]["date"], today)
        self.assertEqual(listing["weekly"][0]["days"], 7)
        self.assertEqual(listing["monthly"][0]["days"], 30)
        self.assertEqual(self.dm.read_report("daily", today)["summary"], "今天的总结")
        self.assertEqual(self.dm.read_report("weekly", today)["summary"], "周报总结")
        self.assertEqual(self.dm.read_report("monthly", today)["summary"], "月报总结")
        self.assertIsNone(self.dm.read_report("daily", "1999-01-01"))

    def test_weekly_failure_includes_items_grouped_by_source(self) -> None:
        cfg = {"timezone": "Asia/Shanghai", "maxCharsPerItem": 1500}
        now = self.dm.now_local(cfg)
        self._add_item(
            id="weekly-1",
            createdAt=self.dm.iso(now - self.dm.timedelta(minutes=5)),
        )
        with mock.patch.object(self.dm, "llm_chat", side_effect=RuntimeError("模型不可用")):
            report = self.dm.weekly_review(cfg, 7)
        self.assertIn("模型不可用", report["error"])
        self.assertEqual(report["fallbackBySource"][0]["source"], "dsh")
        self.assertEqual(report["fallbackBySource"][0]["items"][0]["title"], "一条真实记录")

    def test_legacy_dsh_items_are_superseded_and_excluded_from_summary(self) -> None:
        cfg = self.cfg
        old = self.dm.normalize_item(
            {
                "id": "old-dsh-1",
                "source": "dsh",
                "kind": "question",
                "title": "旧提问",
                "text": "只有用户提问的内容",
                "createdAt": "2026-12-28T09:00:00+08:00",
                "meta": {"sessionId": "sess-1", "sessionTitle": "旧提问", "messageId": "m1"},
            },
            cfg,
        )
        self.dm.append_items([old], cfg)
        conv = self.dm.normalize_item(
            {
                "id": "conv-dsh-1",
                "source": "dsh",
                "kind": "conversation",
                "title": "完整对话",
                "text": "【用户】问题\n【助手】回答",
                "createdAt": "2026-12-28T09:05:00+08:00",
                "meta": {
                    "conversationId": "sess-1",
                    "sessionId": "sess-1",
                    "lastAt": "2026-12-28T09:05:00+08:00",
                },
            },
            cfg,
        )
        self.dm.append_items([conv], cfg)
        items = {it["id"]: it for it in self.dm.load_inbox()}
        self.assertEqual(items["old-dsh-1"]["meta"]["supersededBy"], "conv-dsh-1")
        tz = self.dm.ZoneInfo("Asia/Shanghai")
        start = datetime(2026, 12, 28, 0, 0, 0, tzinfo=tz)
        end = datetime(2026, 12, 28, 23, 59, 59, tzinfo=tz)
        selected = self.dm.select_items(cfg, start, end)
        ids = [it["id"] for it in selected]
        self.assertIn("conv-dsh-1", ids)
        self.assertNotIn("old-dsh-1", ids)
        payload = self.dm.inbox_payload(cfg)
        self.assertEqual(payload["legacyTotal"], 1)
        self.assertNotIn("old-dsh-1", [it["id"] for it in payload["items"]])
        with_legacy = self.dm.inbox_payload(cfg, include_legacy=True)
        self.assertIn("old-dsh-1", [it["id"] for it in with_legacy["items"]])

    def test_prompt_labels_conversation_and_uses_larger_limit(self) -> None:
        cfg = dict(self.cfg)
        cfg["maxCharsPerConversation"] = 200
        item = {
            "source": "dsh",
            "kind": "conversation",
            "title": "对话",
            "text": "【用户】" + "甲" * 300 + "\n【助手】" + "乙" * 300,
            "createdAt": "2026-12-28T09:00:00+08:00",
        }
        prompt = self.dm.build_prompt(cfg, [item], "2026-12-28")
        self.assertIn("完整对话（用户+助手）", prompt[1]["content"])
        self.assertIn("同时包含用户提问和助手回答", prompt[0]["content"])
        self.assertIn("已截断", prompt[1]["content"])


if __name__ == "__main__":
    unittest.main()
