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

    def test_model_list_success_and_errors(self) -> None:
        class _Resp:
            def __init__(self, payload: str) -> None:
                self._payload = payload

            def read(self) -> bytes:
                return self._payload.encode("utf-8")

            def __enter__(self):
                return self

            def __exit__(self, *args):
                return False

        calls = []

        def fake_urlopen(req, timeout=0):
            calls.append(req)
            return _Resp(json.dumps({"object": "list", "data": [{"id": "gpt-6"}, {"id": "gpt-5"}, {"id": "gpt-5"}]}))

        with mock.patch.object(self.dm.urllib.request, "urlopen", side_effect=fake_urlopen):
            res = self.dm.list_model_options(self.cfg, {"baseUrl": "https://api.example.com/v1", "apiKey": "sk-test-key"})
        self.assertTrue(res["ok"])
        self.assertEqual(res["models"], ["gpt-5", "gpt-6"])
        self.assertEqual(calls[0].full_url, "https://api.example.com/v1/models")
        self.assertEqual(calls[0].get_header("Authorization"), "Bearer sk-test-key")

        # 没有接口地址时不联网，直接给明确错误
        res = self.dm.list_model_options({"model": {}}, {})
        self.assertFalse(res["ok"])
        self.assertEqual(res["errorKind"], "model-missing")

        with mock.patch.object(
            self.dm.urllib.request,
            "urlopen",
            side_effect=self.dm.urllib.error.HTTPError("https://x/models", 401, "no", {}, None),
        ):
            res = self.dm.list_model_options(self.cfg, {"baseUrl": "https://x/v1", "apiKey": "sk-test-key"})
        self.assertFalse(res["ok"])
        self.assertEqual(res["errorKind"], "model-missing")
        self.assertNotIn("sk-test-key", json.dumps(res))

        with mock.patch.object(self.dm.urllib.request, "urlopen", side_effect=self.dm.urllib.error.URLError("no net")):
            res = self.dm.list_model_options(self.cfg, {"baseUrl": "https://x/v1", "apiKey": "sk-test-key"})
        self.assertFalse(res["ok"])
        self.assertEqual(res["errorKind"], "network")

        with mock.patch.object(self.dm.urllib.request, "urlopen", side_effect=lambda *a, **k: _Resp('{"data": []}')):
            res = self.dm.list_model_options(self.cfg, {"baseUrl": "https://x/v1", "apiKey": "sk-test-key"})
        self.assertFalse(res["ok"])
        self.assertIn("空的", res["error"])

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

    def test_temperature_zero_is_saved_not_replaced(self) -> None:
        saved = self.dm.save_model_config({"temperature": 0})
        self.assertEqual(saved["temperature"], 0)
        public = self.dm.model_public_config(self.dm.load_config())
        self.assertEqual(public["temperature"], 0)
        # 写入 config.json 后仍保持 0
        raw = json.loads(self.dm.CONFIG_PATH.read_text(encoding="utf-8"))
        self.assertEqual(raw["model"]["temperature"], 0)

    def test_inbox_sorted_by_record_time_descending(self) -> None:
        self._add_item(id="old-1", createdAt="2026-12-27T08:00:00+08:00")
        self._add_item(id="new-1", createdAt="2026-12-28T10:00:00+08:00")
        self._add_item(id="mid-1", createdAt="2026-12-28T09:00:00+08:00")
        payload = self.dm.inbox_payload(self.cfg)
        self.assertEqual([it["id"] for it in payload["items"]], ["new-1", "mid-1", "old-1"])

    def test_item_update_delete_and_want(self) -> None:
        item = self._add_item(id="crud-1", title="原标题", text="原文")
        updated = self.dm.update_item_inbox(self.cfg, item["id"], {"title": "新标题", "text": "新正文"})
        self.assertEqual(updated["item"]["title"], "新标题")
        self.assertEqual(updated["item"]["text"], "新正文")
        self.assertIn("editedAt", updated["item"]["meta"])

        wanted = self.dm.set_item_want(self.cfg, item["id"], True)
        self.assertTrue(wanted["wanted"])
        payload = self.dm.inbox_payload(self.cfg)
        self.assertTrue(next(it for it in payload["items"] if it["id"] == item["id"])["wanted"])
        self.assertEqual(self.dm.inbox_payload(self.cfg, want=True)["total"], 1)
        self.dm.set_item_want(self.cfg, item["id"], False)
        self.assertEqual(self.dm.inbox_payload(self.cfg, want=True)["total"], 0)

        self.dm.delete_item_inbox(self.cfg, item["id"])
        self.assertNotIn(item["id"], [it["id"] for it in self.dm.load_inbox()])
        with self.assertRaises(ValueError):
            self.dm.delete_item_inbox(self.cfg, item["id"])

    def test_plan_step_toggle_and_progress(self) -> None:
        draft = self.dm.normalize_plan(
            {"title": "p", "nodes": [{"title": "节点一"}, {"title": "节点二"}]}, "主题", "目标", ""
        )
        saved = self.dm.save_plan(self.cfg, {"plan": draft})
        self.assertFalse(saved["nodes"][0]["done"])
        stepped = self.dm.update_plan(self.cfg, {"id": saved["id"], "action": "step", "index": 0, "done": True})
        self.assertTrue(stepped["nodes"][0]["done"])
        self.assertEqual(stepped["stepDone"], 1)
        self.assertEqual(stepped["stepTotal"], 2)
        undone = self.dm.update_plan(self.cfg, {"id": saved["id"], "action": "step", "index": 0, "done": False})
        self.assertEqual(undone["stepDone"], 0)
        with self.assertRaises(ValueError):
            self.dm.update_plan(self.cfg, {"id": saved["id"], "action": "step", "index": 9, "done": True})
        self.dm.delete_plan(self.cfg, {"id": saved["id"]})

    def test_friendly_model_errors_hide_raw_response(self) -> None:
        with self.assertRaises(self.dm.ModelError) as ctx:
            self.dm.llm_chat({"model": {}}, [{"role": "user", "content": "hi"}])
        self.assertEqual(ctx.exception.kind, "model-missing")
        self.assertIn("去设置里填写 API Key", ctx.exception.message)
        friendly = self.dm.friendly_model_error(ctx.exception)
        self.assertEqual(friendly["errorKind"], "model-missing")
        self.assertNotIn('{"error"', friendly["error"])

    def test_summarize_item_attaches_meta_and_caches(self) -> None:
        item = self._add_item(
            id="sum-1",
            kind="conversation",
            text="【用户】" + "问题" * 30 + "\n【助手】" + "回答" * 30,
        )
        with mock.patch.object(self.dm, "llm_chat", return_value="这是对话的总结"):
            result = self.dm.summarize_item(self.cfg, item["id"])
        self.assertTrue(result["ok"])
        self.assertEqual(result["summary"], "这是对话的总结")
        stored = self.dm.find_item(item["id"])
        self.assertEqual(stored["meta"]["aiSummary"]["text"], "这是对话的总结")
        # 原文保留，没有被总结覆盖
        self.assertEqual(stored["text"], item["text"])
        # 第二次调用命中缓存，不再调模型
        with mock.patch.object(self.dm, "llm_chat", side_effect=AssertionError("不应再调用")):
            cached = self.dm.summarize_item(self.cfg, item["id"])
        self.assertTrue(cached.get("cached"))

    def test_auto_summarize_skips_without_model(self) -> None:
        with mock.patch.object(self.dm, "read_dsh_token", return_value=""):
            result = self.dm.summarize_new_conversations({"model": {}}, cap=3)
        self.assertEqual(result["skipped"], "model-missing")


    def test_fetch_link_html_text_and_errors(self) -> None:
        class _Resp:
            def __init__(self, body, content_type="text/html; charset=utf-8", url=""):
                self._body = body if isinstance(body, bytes) else body.encode("utf-8")
                self.headers = {"Content-Type": content_type}
                self._url = url

            def read(self, size=-1):
                if size is None or size < 0:
                    return self._body
                return self._body[:size]

            def geturl(self):
                return self._url

            def __enter__(self):
                return self

            def __exit__(self, *args):
                return False

        html = (
            "<!doctype html><html><head><meta charset='utf-8'><title>示例文章标题</title>"
            "<meta name='description' content='页面描述文字'>"
            "<meta property='og:description' content='og 描述文字'>"
            "<script>var scriptSecret = 1;</script><style>.x { color: red; }</style></head>"
            "<body><h1>大标题</h1><p>这是网页的正文第一段，包含足够的文字。</p>"
            "<p>这是第二段，用来测试正文提取和空白压缩效果。</p>"
            "<noscript>无脚本提示</noscript><svg><text>svg 里的字</text></svg></body></html>"
        )
        calls = []

        def fake_urlopen(req, timeout=0):
            calls.append((req, timeout))
            return _Resp(html, url="https://example.com/article")

        with mock.patch.object(self.dm.urllib.request, "urlopen", side_effect=fake_urlopen):
            res = self.dm.fetch_link(" https://example.com/article ")
        self.assertTrue(res["ok"])
        self.assertEqual(res["title"], "示例文章标题")
        self.assertEqual(res["url"], "https://example.com/article")
        self.assertEqual(res["site"], "example.com")
        self.assertIn("这是网页的正文第一段", res["text"])
        self.assertIn("这是第二段", res["text"])
        self.assertIn("og 描述文字", res["text"])
        self.assertNotIn("scriptSecret", res["text"])
        self.assertNotIn("color: red", res["text"])
        self.assertNotIn("无脚本提示", res["text"])
        self.assertNotIn("svg 里的字", res["text"])
        req, timeout = calls[0]
        self.assertEqual(timeout, 20)
        self.assertIn("Mozilla", req.get_header("User-agent") or "")

        # 非 HTML（text/plain）直接用文本
        plain = "这是一段纯文本的网页正文内容，用来测试纯文本抓取。\n第二行内容。"
        with mock.patch.object(
            self.dm.urllib.request,
            "urlopen",
            side_effect=lambda *a, **k: _Resp(plain, content_type="text/plain; charset=utf-8"),
        ):
            text_res = self.dm.fetch_link("https://example.com/plain.txt")
        self.assertTrue(text_res["ok"])
        self.assertIn("纯文本的网页正文内容", text_res["text"])
        self.assertIn("第二行内容", text_res["text"])
        self.assertEqual(text_res["title"], "这是一段纯文本的网页正文内容，用来测试纯文本抓取。")

        # 非 http/https：不联网，直接拒绝；空地址也直接提示
        with mock.patch.object(self.dm.urllib.request, "urlopen", side_effect=AssertionError("不应联网")):
            bad = self.dm.fetch_link("ftp://example.com/file")
            empty = self.dm.fetch_link("")
        self.assertFalse(bad["ok"])
        self.assertIn("只支持", bad["error"])
        self.assertFalse(empty["ok"])
        self.assertIn("粘贴", empty["error"])

        # 抓不到正文（只有标题和脚本）
        empty_html = "<html><head><title>只有标题</title></head><body><script>var a=1;</script></body></html>"
        with mock.patch.object(self.dm.urllib.request, "urlopen", return_value=_Resp(empty_html)):
            no_body = self.dm.fetch_link("https://example.com/empty")
        self.assertFalse(no_body["ok"])
        self.assertEqual(no_body["error"], "这个链接抓不到正文（可能是视频或需要登录），可以直接把文字贴进来")

    def test_fetch_link_deepseek_share_and_douyin(self) -> None:
        class _Resp:
            def __init__(self, body, content_type="text/html; charset=utf-8"):
                self._body = body if isinstance(body, bytes) else body.encode("utf-8")
                self.headers = {"Content-Type": content_type}

            def read(self, size=-1):
                if size is None or size < 0:
                    return self._body
                return self._body[:size]

            def geturl(self):
                return "https://example.com/final"

            def __enter__(self):
                return self

            def __exit__(self, *args):
                return False

        # 粘贴分享口令：取出其中的链接
        self.assertEqual(
            self.dm._extract_link_url("5.20 复制打开抖音，看看【某某的作品】 https://v.douyin.com/abc/ 复制此链接"),
            "https://v.douyin.com/abc/",
        )
        self.assertEqual(self.dm._extract_link_url("https://example.com/a"), "https://example.com/a")

        # DeepSeek 分享页：正文走公开接口，只取用户提问和最终回答
        share_json = {
            "code": 0,
            "data": {
                "biz_code": 0,
                "biz_data": {
                    "title": "Shared Conversation",
                    "messages": [
                        {"role": "USER", "fragments": [{"type": "REQUEST", "content": "帮我做一个系统的学习计划，每周都有任务。"}]},
                        {"role": "ASSISTANT", "fragments": [
                            {"type": "THINK", "content": "这段思考内容不应出现"},
                            {"type": "TOOL_SEARCH", "content": "Found 3 web pages"},
                            {"type": "RESPONSE", "content": "这是 DeepSeek 的最终回答正文，包含足够的内容。"},
                        ]},
                    ],
                },
            },
        }
        seen = []

        def fake_deepseek(req, timeout=0):
            seen.append(req.full_url)
            return _Resp(json.dumps(share_json, ensure_ascii=False), content_type="application/json")

        with mock.patch.object(self.dm.urllib.request, "urlopen", side_effect=fake_deepseek):
            res = self.dm.fetch_link("https://chat.deepseek.com/share/abc123")
        self.assertTrue(res["ok"])
        self.assertEqual(res["title"], "帮我做一个系统的学习计划，每周都有任务。")
        self.assertIn("用户：", res["text"])
        self.assertIn("这是 DeepSeek 的最终回答正文", res["text"])
        self.assertNotIn("这段思考内容不应出现", res["text"])
        self.assertNotIn("Found 3 web pages", res["text"])
        self.assertIn("/api/v0/share/content?share_id=abc123", seen[0])

        # 抖音：www 视频页改成分享页地址，并从 _ROUTER_DATA 取出简介和作者
        dy_html = (
            "<html><head><title>x - 抖音</title></head><body>"
            "<script>window._ROUTER_DATA = "
            '{"loaderData":{"video_(id)/page":{"videoInfoRes":{"item_list":[{"aweme_id":"123","desc":"这是一条抖音视频的简介文字，包含 #标签 内容","author":{"nickname":"测试作者"}}]}}}}'
            ";</script></body></html>"
        )
        dy_urls = []

        def fake_douyin(req, timeout=0):
            dy_urls.append(req.full_url)
            return _Resp(dy_html)

        with mock.patch.object(self.dm.urllib.request, "urlopen", side_effect=fake_douyin):
            dy = self.dm.fetch_link("https://www.douyin.com/video/123")
        self.assertTrue(dy["ok"])
        self.assertIn("iesdouyin.com/share/video/123/", dy_urls[0])
        self.assertEqual(dy["title"], "这是一条抖音视频的简介文字，包含 #标签 内容")
        self.assertIn("作者：测试作者", dy["text"])
        self.assertIn("这是一条抖音视频的简介文字", dy["text"])

    def test_link_import_saves_item_and_attaches_summary(self) -> None:
        text = "这是一篇网页的正文内容，包含足够多的文字，方便后续用模型做总结。" * 2
        fetched = {
            "ok": True,
            "url": "https://example.com/a",
            "title": "示例文章",
            "text": text,
            "site": "example.com",
            "error": "",
        }
        with mock.patch.object(self.dm, "fetch_link", return_value=dict(fetched)):
            with mock.patch.object(self.dm, "llm_chat", return_value="**重点**：这是一段总结"):
                res = self.dm.import_link(self.cfg, "https://example.com/a", summarize=True)
        self.assertTrue(res["ok"])
        self.assertEqual(res["summary"], "**重点**：这是一段总结")
        item = res["item"]
        self.assertEqual(item["source"], "link")
        self.assertEqual(item["kind"], "link")
        self.assertEqual(item["title"], "示例文章")
        self.assertEqual(item["url"], "https://example.com/a")
        self.assertEqual(item["meta"]["site"], "example.com")
        stored = self.dm.find_item(item["id"])
        self.assertIsNotNone(stored)
        self.assertEqual(stored["meta"]["aiSummary"]["text"], "**重点**：这是一段总结")
        self.assertIn("网页的正文内容", stored["text"])
        self.assertEqual(self.dm.source_name("link"), "链接导入")

        # summarize=False 时不再调用模型（同一链接已存在，不会丢失已保存记录）
        with mock.patch.object(self.dm, "fetch_link", return_value=dict(fetched)):
            with mock.patch.object(self.dm, "llm_chat", side_effect=AssertionError("不应调用模型")):
                saved_only = self.dm.import_link(self.cfg, "https://example.com/a", summarize=False)
        self.assertTrue(saved_only["ok"])
        self.assertEqual(saved_only["summary"], "")
        self.assertEqual(saved_only["item"]["source"], "link")

        # 抓取失败：给中文错误，不写数据
        before = len(self.dm.load_inbox())
        with mock.patch.object(
            self.dm,
            "fetch_link",
            return_value={
                "ok": False,
                "url": "https://bad.example.com/x",
                "title": "",
                "text": "",
                "site": "bad.example.com",
                "error": "这个链接抓不到正文（可能是视频或需要登录），可以直接把文字贴进来",
            },
        ):
            failed = self.dm.import_link(self.cfg, "https://bad.example.com/x", summarize=True)
        self.assertFalse(failed["ok"])
        self.assertIn("抓不到正文", failed["error"])
        self.assertEqual(len(self.dm.load_inbox()), before)

        # AI 关闭时：记录仍保存，但不调用模型，返回原因
        cfg_off = json.loads(json.dumps(self.cfg))
        cfg_off["privacy"] = {"aiEnabled": False, "aiConsent": True, "aiAccess": {}}
        with mock.patch.object(self.dm, "fetch_link", return_value=dict(fetched, url="https://example.com/off")):
            with mock.patch.object(self.dm, "llm_chat", side_effect=AssertionError("AI 关闭不应调用模型")):
                gated = self.dm.import_link(cfg_off, "https://example.com/off", summarize=True)
        self.assertTrue(gated["ok"])
        self.assertIn("AI", gated["error"])
        self.assertNotIn("aiSummary", self.dm.find_item(gated["item"]["id"])["meta"])


if __name__ == "__main__":
    unittest.main()
