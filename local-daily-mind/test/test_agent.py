#!/usr/bin/env python3
"""阶段 3 AI Agent 的离线测试：不联网、不调用真实模型。

用假的 _chat_completion 模拟模型的工具调用与文本回复，验证：
工具注册、参数校验、三级权限（2 级必须确认）、拒绝/过期无副作用、
模式限制、不支持工具调用时的降级、操作日志不含 Key、会话存储等。
"""

from __future__ import annotations

import importlib
import json
import os
import sys
import tempfile
import time
import unittest
from pathlib import Path
from unittest import mock

BACKEND = Path(__file__).resolve().parents[1] / "backend"
API_KEY = "sk-test-secret-12345678"


class AgentTest(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory()
        root = Path(self.tmp.name)
        self.env = mock.patch.dict(
            os.environ,
            {
                "DAILY_MIND_DIR": self.tmp.name,
                "DAILY_MIND_SECRET_PATH": str(root / "model-secret.json"),
                "DAILY_MIND_STANDALONE": "0",
                "DSH_HOME": str(root / "dsh-home"),
                "DSH_CREDENTIALS_PATH": str(root / "none.yml"),
                "DSH_LEARN_SPACE_ROOT": str(root / "learn-space"),
            },
        )
        self.env.start()
        if str(BACKEND) not in sys.path:
            sys.path.insert(0, str(BACKEND))
        import daily_mind
        import agent_tools
        import agent

        self.dm = importlib.reload(daily_mind)
        self.tools = importlib.reload(agent_tools)
        self.agent = importlib.reload(agent)
        self.agent._PENDING.clear()
        self.agent._CANCEL.clear()
        self.dm.save_model_config(
            {
                "baseUrl": "https://api.example.test/v1",
                "name": "test-model",
                "auth": "bearer",
                "apiKey": API_KEY,
            }
        )
        self.cfg = self.dm.load_config()

    def tearDown(self) -> None:
        self.agent._PENDING.clear()
        self.agent._CANCEL.clear()
        self.env.stop()
        self.tmp.cleanup()

    # ------------------------------------------------------------ helpers
    def _text(self, content: str) -> dict:
        return {"content": content, "tool_calls": [], "usage": {}}

    def _call(self, name: str, args: dict, call_id: str = "call_1", content: str = "") -> dict:
        return {
            "content": content,
            "tool_calls": [{"id": call_id, "name": name, "arguments": args}],
            "usage": {},
        }

    def _fake(self, responses):
        queue = list(responses)
        self.calls = []

        def fake(cfg, messages, tools=None):
            self.calls.append({"messages": messages, "tools": tools})
            if not queue:
                raise AssertionError("模拟模型被多调用了一次")
            item = queue.pop(0)
            if isinstance(item, Exception):
                raise item
            return item

        self.agent._chat_completion = fake
        return queue

    def _add_daily(self, day: str, todos: list[str]) -> None:
        self.dm.DAILY_DIR.mkdir(parents=True, exist_ok=True)
        (self.dm.DAILY_DIR / f"{day}.json").write_text(
            json.dumps(
                {"date": day, "todos": todos, "sections": [], "learning": {"candidates": []}},
                ensure_ascii=False,
            ),
            encoding="utf-8",
        )

    # ------------------------------------------------------------ registry
    def test_registry_has_no_high_risk_tools_and_modes_are_limited(self) -> None:
        names = [t["name"] for t in self.tools.TOOLS]
        self.assertEqual(len(names), len(set(names)))
        self.assertGreaterEqual(len(names), 28)
        levels = {}
        for tool in self.tools.TOOLS:
            self.assertIn(tool["level"], (1, 2))
            levels[tool["name"]] = tool["level"]
            self.assertEqual(tool["parameters"]["type"], "object")
            self.assertTrue(tool["description"])
            if tool["level"] == 2:
                self.assertTrue(callable(tool.get("preview")), tool["name"])
        for bad in (
            "delete_item",
            "clear_inbox",
            "delete_source",
            "delete_plan",
            "delete_topic",
            "set_model_config",
            "clear_api_key",
            "restore_backup",
            "run_shell",
            "write_file",
        ):
            self.assertNotIn(bad, names)
            self.assertIsNone(self.tools.get_tool(bad))
        qa = self.tools.names_for_mode("qa")
        teach = self.tools.names_for_mode("teach")
        operate = self.tools.names_for_mode("operate")
        self.assertIn("search_inbox", qa)
        self.assertIn("get_today_summary", qa)
        self.assertIn("open_page", qa)
        self.assertNotIn("add_note", qa)
        self.assertNotIn("add_note", teach)
        self.assertIn("add_note", operate)
        self.assertTrue(qa <= operate)
        self.assertTrue(all(levels[n] == 1 for n in qa))
        self.assertTrue(all(levels[n] == 1 for n in teach))
        # 只读模式的工具 schema 里没有 2 级工具
        qa_schema_names = {t["function"]["name"] for t in self.tools.schemas_for_mode("qa")}
        self.assertEqual(qa_schema_names, qa)

    # ------------------------------------------------------------ validation
    def test_validate_args_rejects_missing_extra_and_bad_values(self) -> None:
        add = self.tools.get_tool("add_note")
        with self.assertRaises(ValueError):
            self.tools.validate_args(add, {})
        with self.assertRaises(ValueError):
            self.tools.validate_args(add, {"title": "", "text": "x"})
        with self.assertRaises(ValueError):
            self.tools.validate_args(add, {"title": "x"})
        with self.assertRaises(ValueError):
            self.tools.validate_args(add, {"title": "x", "text": "y", "extra": 1})
        self.tools.validate_args(add, {"title": "x", "text": "y"})

        todo = self.tools.get_tool("update_todo")
        with self.assertRaises(ValueError):
            self.tools.validate_args(todo, {"key": "k", "action": "explode"})
        with self.assertRaises(ValueError):
            self.tools.validate_args(todo, {"key": "k", "action": "snooze", "days": 0})
        self.tools.validate_args(todo, {"key": "k", "action": "snooze", "days": 3})

        search = self.tools.get_tool("search_inbox")
        with self.assertRaises(ValueError):
            self.tools.validate_args(search, {"q": "x", "limit": 99})
        with self.assertRaises(ValueError):
            self.tools.validate_args(search, {"q": ""})

    def test_chat_requires_message_and_valid_mode(self) -> None:
        for bad in ("", "   ", "x" * 4001):
            with self.assertRaises(ValueError):
                self.agent.chat(self.cfg, bad, mode="qa")
        with self.assertRaises(ValueError):
            self.agent.chat(self.cfg, "你好", mode="hack")

    # ------------------------------------------------------------ read tools
    def test_read_tool_runs_without_confirmation(self) -> None:
        self._fake(
            [
                self._call("get_today_stats", {}),
                self._text("今天还没有记录。"),
            ]
        )
        res = self.agent.chat(self.cfg, "今天收了多少？", mode="qa")
        self.assertTrue(res["ok"], res)
        self.assertEqual(res["reply"], "今天还没有记录。")
        self.assertIsNone(res["pending"])
        self.assertEqual(len(res["toolRuns"]), 1)
        self.assertEqual(res["toolRuns"][0]["tool"], "get_today_stats")
        self.assertEqual(res["toolRuns"][0]["status"], "ok")
        self.assertTrue(res["conversationId"].startswith("c-"))
        conv = self.agent.get_conversation(self.cfg, res["conversationId"])
        self.assertEqual([m["role"] for m in conv["messages"]], ["user", "assistant"])

    def test_search_inbox_tool_returns_records(self) -> None:
        item = self.dm.normalize_item(
            {
                "source": "manual",
                "kind": "note",
                "title": "关于 Python 的笔记",
                "text": "今天研究了一下 Python 的自动化脚本",
            },
            self.cfg,
        )
        self.dm.append_items([item], self.cfg)
        self._fake(
            [
                self._call("search_inbox", {"q": "Python"}),
                self._text("找到 1 条关于 Python 的记录。"),
            ]
        )
        res = self.agent.chat(self.cfg, "我以前记过关于 Python 的吗？", mode="qa")
        self.assertTrue(res["ok"], res)
        self.assertEqual(res["toolRuns"][0]["status"], "ok")
        self.assertEqual(res["reply"], "找到 1 条关于 Python 的记录。")

    # ------------------------------------------------------------ write tools
    def test_write_tool_requires_confirm_and_approve_executes(self) -> None:
        self._fake(
            [
                self._call("add_note", {"title": "测试标题", "text": "测试正文"}),
                self._text("已经帮你记好了。"),
            ]
        )
        res = self.agent.chat(self.cfg, "帮我记一条测试标题", mode="operate")
        self.assertTrue(res["ok"], res)
        self.assertIsNotNone(res["pending"])
        self.assertIn("测试标题", res["pending"]["title"])
        self.assertEqual(res["pending"]["tool"], "add_note")
        self.assertEqual(self.dm.load_inbox(), [])
        pid = res["pending"]["id"]

        # 有待确认时，同一个会话里再发新消息会被拦下，不会绕过确认
        blocked = self.agent.chat(
            self.cfg, "再来一条", conversation_id=res["conversationId"], mode="operate"
        )
        self.assertFalse(blocked["ok"])
        self.assertEqual(blocked["errorKind"], "pending")
        self.assertEqual(self.dm.load_inbox(), [])

        done = self.agent.confirm(self.cfg, pid, True)
        self.assertTrue(done["ok"], done)
        self.assertEqual(done["reply"], "已经帮你记好了。")
        self.assertIsNone(done["pending"])
        items = self.dm.load_inbox()
        self.assertEqual(len(items), 1)
        self.assertEqual(items[0]["title"], "测试标题")
        self.assertEqual(items[0]["source"], "manual")

        # 同一 pending 不能二次执行
        again = self.agent.confirm(self.cfg, pid, True)
        self.assertFalse(again["ok"])
        self.assertEqual(again["errorKind"], "pending-missing")
        self.assertEqual(len(self.dm.load_inbox()), 1)

        logs = self.agent.list_logs(self.cfg, 20)
        self.assertTrue(
            any(log["tool"] == "add_note" and log["decision"] == "approved" for log in logs)
        )

    def test_write_tool_denied_has_no_side_effect(self) -> None:
        self._fake(
            [
                self._call("add_note", {"title": "不要保存", "text": "不要保存的正文"}),
                self._text("好的，已取消，没有做任何改动。"),
            ]
        )
        res = self.agent.chat(self.cfg, "帮我记一条不要保存", mode="operate")
        self.assertIsNotNone(res["pending"])
        done = self.agent.confirm(self.cfg, res["pending"]["id"], False)
        self.assertTrue(done["ok"], done)
        self.assertEqual(done["reply"], "好的，已取消，没有做任何改动。")
        self.assertIsNone(done["pending"])
        self.assertEqual(self.dm.load_inbox(), [])
        self.assertEqual(done["toolRuns"][-1]["status"], "cancelled")
        logs = self.agent.list_logs(self.cfg, 20)
        self.assertTrue(
            any(log["tool"] == "add_note" and log["decision"] == "denied" for log in logs)
        )

    def test_expired_pending_is_not_executed(self) -> None:
        self._fake([self._call("add_note", {"title": "过期", "text": "过期正文"})])
        res = self.agent.chat(self.cfg, "帮我记一条过期", mode="operate")
        pid = res["pending"]["id"]
        self.agent._PENDING[pid]["expiresAt"] = time.time() - 5
        done = self.agent.confirm(self.cfg, pid, True)
        self.assertFalse(done["ok"])
        self.assertEqual(done["errorKind"], "pending-missing")
        self.assertEqual(self.dm.load_inbox(), [])
        logs = self.agent.list_logs(self.cfg, 20)
        self.assertTrue(
            any(log["tool"] == "add_note" and log["decision"] == "expired" for log in logs)
        )

    def test_pending_can_be_cancelled_without_side_effect(self) -> None:
        self._fake([self._call("add_note", {"title": "临时", "text": "临时正文"})])
        res = self.agent.chat(self.cfg, "帮我记一条临时", mode="operate")
        pid = res["pending"]["id"]
        cancelled = self.agent.cancel(self.cfg, conversation_id=res["conversationId"])
        self.assertTrue(cancelled["cancelled"])
        self.assertEqual(self.dm.load_inbox(), [])
        done = self.agent.confirm(self.cfg, pid, True)
        self.assertFalse(done["ok"])
        self.assertEqual(done["errorKind"], "pending-missing")
        self.assertEqual(self.dm.load_inbox(), [])

    def test_invalid_tool_arguments_never_execute_writes(self) -> None:
        self._fake(
            [
                self._call("add_note", {"title": "", "text": "x"}),
                self._text("参数不对，我重新整理一下。"),
            ]
        )
        res = self.agent.chat(self.cfg, "帮我记一条", mode="operate")
        self.assertTrue(res["ok"], res)
        self.assertIsNone(res["pending"])
        self.assertEqual(self.dm.load_inbox(), [])
        self.assertEqual(res["toolRuns"][0]["status"], "error")

    def test_write_tool_is_blocked_in_qa_mode(self) -> None:
        self._fake(
            [
                self._call("add_note", {"title": "偷跑", "text": "偷跑正文"}),
                self._text("问答模式下不能修改数据。"),
            ]
        )
        res = self.agent.chat(self.cfg, "帮我记一条", mode="qa")
        self.assertTrue(res["ok"], res)
        self.assertIsNone(res["pending"])
        self.assertEqual(self.dm.load_inbox(), [])
        self.assertEqual(res["toolRuns"][0]["status"], "error")

    def test_unknown_or_high_risk_tool_is_blocked_and_logged(self) -> None:
        self._fake(
            [
                self._call("delete_item", {"id": "item-1"}),
                self._text("这个我不能做。"),
            ]
        )
        res = self.agent.chat(self.cfg, "把第一条记录删了", mode="operate")
        self.assertTrue(res["ok"], res)
        self.assertIsNone(res["pending"])
        self.assertEqual(res["toolRuns"][0]["status"], "error")
        logs = self.agent.list_logs(self.cfg, 10)
        self.assertTrue(
            any(log["tool"] == "delete_item" and log["decision"] == "blocked" for log in logs)
        )

    # ------------------------------------------------------------ capability
    def test_unsupported_model_disables_operate_and_falls_back_qa(self) -> None:
        calls = []

        def fake(cfg, messages, tools=None):
            calls.append(tools)
            if tools:
                raise self.dm.ModelError("unsupported-tools", "当前模型不支持工具调用")
            return {"content": "根据摘要回答。", "tool_calls": [], "usage": {}}

        self.agent._chat_completion = fake
        cap = self.agent.capability_check(self.cfg)
        self.assertTrue(cap["ok"], cap)
        self.assertFalse(cap["supported"])
        self.assertIs(self.agent.get_capability(self.cfg)["supported"], False)

        res = self.agent.chat(self.cfg, "帮我记一条", mode="operate")
        self.assertFalse(res["ok"])
        self.assertEqual(res["errorKind"], "unsupported-tools")
        self.assertEqual(self.dm.load_inbox(), [])

        calls.clear()
        res2 = self.agent.chat(self.cfg, "今天收了什么？", mode="qa")
        self.assertTrue(res2["ok"], res2)
        self.assertEqual(res2["reply"], "根据摘要回答。")
        self.assertTrue(calls)
        self.assertTrue(all(item is None for item in calls))

    def test_model_missing_is_reported_without_calling_model(self) -> None:
        self.dm.save_model_config({"clearApiKey": True})
        cfg = self.dm.load_config()
        self.agent._chat_completion = lambda cfg, messages, tools=None: (_ for _ in ()).throw(
            AssertionError("没有 Key 时不应调用模型")
        )
        res = self.agent.chat(cfg, "你好", mode="qa")
        self.assertFalse(res["ok"])
        self.assertEqual(res["errorKind"], "model-missing")

    # ------------------------------------------------------------ todos
    def test_create_todo_and_update_todo_roundtrip(self) -> None:
        create_tool = self.tools.get_tool("create_todo")
        created = self.tools.call_handler(self.cfg, create_tool, {"title": "手动待办一条", "note": "备注"})
        self.assertTrue(created["ok"])
        self.assertTrue(created["created"])
        key = created["key"]
        rows = self.dm.todos_payload(self.cfg)
        self.assertIn(key, [row["key"] for row in rows])
        row = next(r for r in rows if r["key"] == key)
        self.assertEqual(row["title"], "手动待办一条")
        self.assertEqual(row["state"]["status"], "open")

        again = self.tools.call_handler(self.cfg, create_tool, {"title": "手动待办一条"})
        self.assertFalse(again["created"])

        updated = self.tools.call_handler(
            self.cfg, self.tools.get_tool("update_todo"), {"key": key, "action": "done"}
        )
        self.assertTrue(updated["ok"])
        self.assertEqual(updated["status"], "done")
        row2 = next(r for r in self.dm.todos_payload(self.cfg) if r["key"] == key)
        self.assertEqual(row2["state"]["status"], "done")

    def test_update_todo_rejects_unknown_key(self) -> None:
        with self.assertRaises(ValueError):
            self.tools.call_handler(
                self.cfg, self.tools.get_tool("update_todo"), {"key": "todo:nope", "action": "done"}
            )

    def test_existing_daily_todo_still_listed(self) -> None:
        today = self.dm.now_local(self.cfg).strftime("%Y-%m-%d")
        self._add_daily(today, ["日报里的待办"])
        rows = self.dm.todos_payload(self.cfg)
        self.assertEqual(len(rows), 1)
        self.assertEqual(rows[0]["title"], "日报里的待办")

    # ------------------------------------------------------------ logs / categories
    def test_source_logs_redact_secret_and_access_lines(self) -> None:
        self.dm.LOG_PATH.parent.mkdir(parents=True, exist_ok=True)
        self.dm.LOG_PATH.write_text(
            "[2026-12-28T10:00:00] collect deepseek failed: 401 token=sk-deadbeef1234567890\n"
            "[2026-12-28T10:00:01] http GET /status 200\n"
            "[2026-12-28T10:00:02] collect deepseek: ok=True added=0\n",
            encoding="utf-8",
        )
        res = self.tools.call_handler(
            self.cfg, self.tools.get_tool("get_source_logs"), {"sourceId": "deepseek", "limit": 10}
        )
        self.assertTrue(res["ok"], res)
        text = "\n".join(res["lines"])
        self.assertNotIn("sk-deadbeef1234567890", text)
        self.assertIn("[已脱敏]", text)
        self.assertNotIn("http GET", text)
        self.assertTrue(any("collect deepseek" in line for line in res["lines"]))

    def test_logs_never_contain_api_key(self) -> None:
        self._fake(
            [
                self._call("add_note", {"title": "日志测试", "text": "日志正文"}),
                self._text("好了。"),
            ]
        )
        res = self.agent.chat(self.cfg, "帮我记一条日志测试", mode="operate")
        self.agent.confirm(self.cfg, res["pending"]["id"], True)
        logs = self.agent.list_logs(self.cfg, 50)
        self.assertTrue(logs)
        dumped = json.dumps(logs, ensure_ascii=False)
        self.assertNotIn(API_KEY, dumped)
        self.assertTrue((self.dm.BASE_DIR / "agent_ops.db").exists())

    def test_get_report_reads_weekly(self) -> None:
        today = self.dm.now_local(self.cfg).strftime("%Y-%m-%d")
        self.dm.WEEKLY_DIR.mkdir(parents=True, exist_ok=True)
        (self.dm.WEEKLY_DIR / f"{today}-7d.json").write_text(
            json.dumps(
                {
                    "days": 7,
                    "summary": "周报总结",
                    "themes": [{"theme": "主题一", "summary": "要点"}],
                    "patterns": ["反复出现"],
                    "progress": ["有进展"],
                    "next": ["下一步"],
                    "itemCount": 3,
                    "error": "",
                },
                ensure_ascii=False,
            ),
            encoding="utf-8",
        )
        res = self.tools.call_handler(
            self.cfg, self.tools.get_tool("get_report"), {"type": "weekly", "days": 7}
        )
        self.assertTrue(res["ok"], res)
        self.assertTrue(res["exists"])
        self.assertEqual(res["summary"], "周报总结")
        self.assertEqual(res["themes"][0]["theme"], "主题一")
        missing = self.tools.call_handler(
            self.cfg, self.tools.get_tool("get_report"), {"type": "monthly", "days": 30}
        )
        self.assertFalse(missing["exists"])

    def test_categories_update_and_validation(self) -> None:
        cat_tool = self.tools.get_tool("update_categories")
        res = self.tools.call_handler(
            self.cfg,
            cat_tool,
            {
                "categories": [
                    {"key": "ideas", "title": "新想法", "hint": "随便想想"},
                    {"key": "actions", "title": "要做", "hint": "行动"},
                ]
            },
        )
        self.assertTrue(res["ok"], res)
        cfg = self.dm.load_config()
        self.assertEqual([c["title"] for c in cfg["categories"]], ["新想法", "要做"])
        with self.assertRaises(ValueError):
            self.tools.call_handler(
                self.cfg, cat_tool, {"categories": [{"key": "Bad Key", "title": "x"}]}
            )
        with self.assertRaises(ValueError):
            self.tools.call_handler(self.cfg, cat_tool, {"categories": []})

    # ------------------------------------------------------------ open page / summary
    def test_open_page_returns_ui_action(self) -> None:
        self._fake(
            [
                self._call("open_page", {"page": "settings"}, content="我准备打开模型设置页面。"),
                self._text("已打开设置页。"),
            ]
        )
        res = self.agent.chat(self.cfg, "帮我打开模型设置", mode="teach")
        self.assertTrue(res["ok"], res)
        # 「先说再做」：打开页面这类操作也要先确认，确认前不能执行
        self.assertIsNotNone(res["pending"], "打开页面前应该先让用户确认")
        self.assertFalse(any(r.get("uiAction") for r in res["toolRuns"]))
        done = self.agent.confirm(self.cfg, res["pending"]["id"], True)
        self.assertTrue(done["ok"], done)
        opened = [r for r in done["toolRuns"] if r.get("uiAction")]
        self.assertTrue(opened, done["toolRuns"])
        self.assertEqual(opened[0]["uiAction"]["type"], "open_page")
        self.assertEqual(opened[0]["uiAction"]["page"], "settings")

    def test_readonly_tools_still_run_without_confirm(self) -> None:
        self._fake(
            [
                self._call("get_categories", {}),
                self._call("open_page", {"page": "inbox"}, call_id="call_2"),
                self._text("好的。"),
            ]
        )
        res = self.agent.chat(self.cfg, "帮我看看分类，然后打开收件箱", mode="operate")
        self.assertTrue(res["ok"], res)
        self.assertEqual(res["toolRuns"][0]["tool"], "get_categories")
        self.assertEqual(res["toolRuns"][0]["status"], "ok")
        self.assertIsNotNone(res["pending"])
        self.assertEqual(res["pending"]["tool"], "open_page")

    def test_generate_summary_waits_for_confirmation_and_mentions_overwrite(self) -> None:
        today = self.dm.now_local(self.cfg).strftime("%Y-%m-%d")
        daily_file = self.dm.DAILY_DIR / f"{today}.json"
        self._fake(
            [
                self._call("generate_summary", {}),
                self._text("今天的总结已重新生成。"),
            ]
        )
        res = self.agent.chat(self.cfg, "重新生成今天的总结", mode="operate")
        self.assertTrue(res["ok"], res)
        pending = res["pending"]
        self.assertIsNotNone(pending)
        self.assertIn(today, pending["title"])
        self.assertFalse(daily_file.exists())
        joined = pending["detail"] + " ".join(pending["consequences"])
        self.assertIn("覆盖", joined)
        done = self.agent.confirm(self.cfg, pending["id"], True)
        self.assertTrue(done["ok"], done)
        self.assertTrue(daily_file.exists())
        self.assertEqual(done["reply"], "今天的总结已重新生成。")

    # ------------------------------------------------------------ conversations
    def test_conversation_list_open_delete(self) -> None:
        self._fake([self._text("这是回答。")])
        res = self.agent.chat(self.cfg, "记一下这个话题", mode="qa")
        cid = res["conversationId"]
        convs = self.agent.list_conversations(self.cfg)
        self.assertEqual(len(convs), 1)
        self.assertEqual(convs[0]["id"], cid)
        self.assertEqual(convs[0]["title"], "记一下这个话题")
        conv = self.agent.get_conversation(self.cfg, cid)
        self.assertEqual([m["role"] for m in conv["messages"]], ["user", "assistant"])
        self.assertEqual(conv["messages"][0]["content"], "记一下这个话题")
        self.assertEqual(conv["messages"][1]["content"], "这是回答。")
        deleted = self.agent.delete_conversation(self.cfg, cid)
        self.assertTrue(deleted["deleted"])
        self.assertEqual(self.agent.list_conversations(self.cfg), [])
        with self.assertRaises(ValueError):
            self.agent.get_conversation(self.cfg, cid)

    def test_delete_all_conversations(self) -> None:
        self._fake([self._text("第一次回答。"), self._text("第二次回答。")])
        self.agent.chat(self.cfg, "第一个问题", mode="qa")
        self.agent.chat(self.cfg, "第二个问题", mode="qa")
        self.assertEqual(len(self.agent.list_conversations(self.cfg)), 2)
        res = self.agent.delete_conversation(self.cfg, clear_all=True)
        self.assertTrue(res["ok"])
        self.assertEqual(self.agent.list_conversations(self.cfg), [])


if __name__ == "__main__":
    unittest.main()
