#!/usr/bin/env python3
"""阶段 5 个人化 / 隐私 / 离线可用性离线测试：不联网、不调用模型。"""

from __future__ import annotations

import importlib
import os
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

BACKEND = Path(__file__).resolve().parents[1] / "backend"


class PersonalizationTest(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory()
        root = Path(self.tmp.name)
        self.env = mock.patch.dict(
            os.environ,
            {
                "DAILY_MIND_DIR": self.tmp.name,
                "DAILY_MIND_SECRET_PATH": str(root / "model-secret.json"),
                "DAILY_MIND_STANDALONE": "1",
                "DSH_HOME": str(root / "dsh-home"),
                "DSH_CREDENTIALS_PATH": str(root / "none.yml"),
                "DSH_LEARN_SPACE_ROOT": str(root / "learn-space"),
            },
        )
        self.env.start()
        if str(BACKEND) not in sys.path:
            sys.path.insert(0, str(BACKEND))
        import daily_mind
        import personalize
        import agent_tools
        import agent

        self.dm = importlib.reload(daily_mind)
        self.personalize = importlib.reload(personalize)
        self.tools = importlib.reload(agent_tools)
        self.agent = importlib.reload(agent)
        self.dm.init_config(force=True)
        self.cfg = self.dm.load_config()

    def tearDown(self) -> None:
        self.env.stop()
        self.tmp.cleanup()

    # ------------------------------------------------------------ personalization
    def test_personalization_defaults_validation_and_reset(self) -> None:
        payload = self.personalize.personalization_payload(self.cfg)
        self.assertEqual(payload["personalization"]["aiName"], "AI 助手")
        self.assertEqual(payload["personalization"]["personality"], "warm")
        self.assertEqual(payload["personalization"]["theme"], "system")
        self.assertEqual(
            payload["personalization"]["homeCards"], ["progress", "summary", "ask", "review"]
        )

        res = self.personalize.save_personalization(
            {
                "aiName": "小助手",
                "personality": "concise",
                "extraInstructions": "多列行动项",
                "theme": "dark",
                "homeCards": ["summary", "progress", "ask", "review"],
                "homeHidden": ["review", "progress"],
            }
        )
        p = res["personalization"]
        self.assertEqual(p["aiName"], "小助手")
        self.assertEqual(p["personality"], "concise")
        self.assertEqual(p["theme"], "dark")
        self.assertEqual(p["homeCards"][0], "summary")
        self.assertIn("review", p["homeHidden"])
        self.assertNotIn("progress", p["homeHidden"])

        with self.assertRaises(ValueError):
            self.personalize.save_personalization({"personality": "angry"})
        with self.assertRaises(ValueError):
            self.personalize.save_personalization({"theme": "neon"})

        long_name = "一二三四五六七八九十十一十二十三"
        res2 = self.personalize.save_personalization({"aiName": long_name})
        self.assertEqual(len(res2["personalization"]["aiName"]), 12)

        res3 = self.personalize.save_personalization(
            {"extraInstructions": "多列行动项", "systemPrompt": "你是自定义助手"}
        )
        self.assertEqual(res3["personalization"]["extraInstructions"], "多列行动项")
        self.assertEqual(res3["personalization"]["systemPrompt"], "你是自定义助手")
        res4 = self.personalize.save_personalization({"resetPrompt": True})
        self.assertEqual(res4["personalization"]["extraInstructions"], "")
        self.assertEqual(res4["personalization"]["systemPrompt"], "")
        self.assertEqual(res4["personalization"]["personality"], "warm")

    def test_assistant_identity_uses_name_personality_and_prompt(self) -> None:
        self.personalize.save_personalization(
            {"aiName": "小满", "personality": "humorous", "extraInstructions": "回复短一点"}
        )
        cfg = self.dm.load_config()
        identity = self.personalize.assistant_identity(cfg, "2026-12-28 10:00")
        self.assertIn("小满", identity)
        self.assertIn("幽默", identity)
        self.assertIn("回复短一点", identity)
        self.personalize.save_personalization({"systemPrompt": "你是 {name}，今天是 {today}。"})
        cfg = self.dm.load_config()
        identity2 = self.personalize.assistant_identity(cfg, "2026-12-28 10:00")
        self.assertIn("小满", identity2)
        self.assertIn("2026-12-28 10:00", identity2)

    def test_categories_validation(self) -> None:
        cats = self.personalize.categories_payload(self.cfg)
        self.assertEqual(len(cats["categories"]), 5)
        self.assertTrue(cats["defaults"])
        saved = self.personalize.save_categories(
            [
                {"key": "work", "title": "工作", "hint": "工作相关"},
                {"key": "study", "title": "学习", "hint": ""},
            ]
        )
        self.assertEqual([c["key"] for c in saved["categories"]], ["work", "study"])
        with self.assertRaises(ValueError):
            self.personalize.save_categories([{"key": "Bad Key", "title": "x"}])
        with self.assertRaises(ValueError):
            self.personalize.save_categories([])
        with self.assertRaises(ValueError):
            self.personalize.save_categories(
                [{"key": "k%d" % i, "title": "t"} for i in range(7)]
            )
        with self.assertRaises(ValueError):
            self.personalize.save_categories(
                [{"key": "dup", "title": "a"}, {"key": "dup", "title": "b"}]
            )
        # 分类 key 一旦写入，只能改名称/说明；历史 key 不会被自动改动
        same_key = self.personalize.save_categories(
            [{"key": "work", "title": "新名称", "hint": "新说明"}]
        )
        self.assertEqual(same_key["categories"][0]["key"], "work")
        self.assertEqual(same_key["categories"][0]["title"], "新名称")

    # ------------------------------------------------------------ privacy
    def test_privacy_defaults_gate_and_consent(self) -> None:
        payload = self.personalize.privacy_payload(self.cfg)
        self.assertFalse(payload["privacy"]["aiConsent"])  # 独立版默认未确认
        self.assertTrue(payload["privacy"]["aiAccess"]["inbox"])
        self.assertFalse(payload["privacy"]["aiAccess"]["sources"])
        self.assertEqual(
            [row["key"] for row in payload["scopes"]], ["inbox", "reports", "actions", "sources"]
        )
        self.assertTrue(payload["notice"]["sent"])
        self.assertTrue(payload["notice"]["neverSent"])

        gate = self.personalize.ai_gate(self.cfg)
        self.assertEqual(gate["errorKind"], "consent-required")

        res = self.personalize.save_privacy(
            {"aiConsent": True, "aiAccess": {"sources": True, "inbox": False}}
        )
        self.assertTrue(res["privacy"]["aiConsent"])
        self.assertTrue(res["privacy"]["aiConsentAt"])
        self.assertTrue(res["privacy"]["aiAccess"]["sources"])
        self.assertFalse(res["privacy"]["aiAccess"]["inbox"])
        cfg = self.dm.load_config()
        self.assertIsNone(self.personalize.ai_gate(cfg))
        self.assertTrue(self.personalize.scope_enabled(cfg, "sources"))
        self.assertFalse(self.personalize.scope_enabled(cfg, "inbox"))

        self.personalize.save_privacy({"aiEnabled": False})
        cfg = self.dm.load_config()
        self.assertEqual(self.personalize.ai_gate(cfg)["errorKind"], "ai-disabled")
        res3 = self.personalize.save_privacy({"aiConsent": False})
        self.assertEqual(res3["privacy"]["aiConsentAt"], "")
        self.assertFalse(res3["privacy"]["aiConsent"])

    # ------------------------------------------------------------ prompt wiring
    def test_prompt_wiring_adds_preferences_but_keeps_format(self) -> None:
        cfg = self.dm.load_config()
        item = self.dm.normalize_item(
            {"source": "manual", "kind": "note", "title": "T", "text": "正文"}, cfg
        )
        prompt = self.dm.build_prompt(cfg, [item], "2026-12-28")
        self.assertNotIn("表达偏好", prompt[0]["content"])
        self.personalize.save_personalization(
            {"extraInstructions": "多列行动项", "personality": "direct"}
        )
        cfg = self.dm.load_config()
        prompt2 = self.dm.build_prompt(cfg, [item], "2026-12-28")
        self.assertIn("表达偏好", prompt2[0]["content"])
        self.assertIn("多列行动项", prompt2[0]["content"])
        self.assertIn("只输出一个 JSON 对象", prompt2[0]["content"])
        self.assertIn("记录：", prompt2[1]["content"])

        weekly = self.dm.build_weekly_prompt(
            cfg,
            [item],
            self.dm.now_local(cfg),
            self.dm.now_local(cfg),
            7,
        )
        self.assertIn("表达偏好", weekly[0]["content"])
        self.assertIn("只输出一个 JSON 对象", weekly[0]["content"])

    # ------------------------------------------------------------ agent scopes / consent
    def test_agent_access_scopes_and_consent_gate(self) -> None:
        names = self.tools.names_for_mode("qa", self.cfg)
        self.assertIn("search_inbox", names)
        self.assertIn("get_report", names)
        self.assertIn("get_todos", names)
        self.assertNotIn("get_sources", names)  # 来源状态默认关闭
        self.assertNotIn("add_note", names)

        self.personalize.save_privacy({"aiAccess": {"inbox": False}})
        cfg = self.dm.load_config()
        names2 = self.tools.names_for_mode("operate", cfg)
        self.assertNotIn("search_inbox", names2)
        self.assertNotIn("add_note", names2)
        self.assertNotIn("think_about_item", names2)
        self.assertIn("get_report", names2)
        self.assertIn("get_todos", names2)

        # 未确认数据使用前，助手不会调用模型
        calls = []
        self.agent._chat_completion = lambda *a, **k: calls.append(1) or {
            "content": "x",
            "tool_calls": [],
            "usage": {},
        }
        res = self.agent.chat(self.cfg, "你好", mode="qa")
        self.assertFalse(res["ok"])
        self.assertEqual(res["errorKind"], "consent-required")
        self.assertEqual(calls, [])

        self.personalize.save_privacy({"aiConsent": True})
        self.personalize.save_privacy({"aiEnabled": False})
        cfg = self.dm.load_config()
        res2 = self.agent.chat(cfg, "你好", mode="qa")
        self.assertFalse(res2["ok"])
        self.assertEqual(res2["errorKind"], "ai-disabled")

        self.personalize.save_privacy(
            {
                "aiEnabled": True,
                "aiAccess": {"inbox": False, "reports": False, "actions": True, "sources": False},
            }
        )
        cfg = self.dm.load_config()
        ctx = self.agent._light_context(cfg)
        self.assertIn("关闭了 AI 读取内容", ctx)
        self.assertNotIn("最近的记录", ctx)

    def test_confirm_is_gated_when_consent_withdrawn(self) -> None:
        self.personalize.save_privacy({"aiConsent": True})
        cfg = self.dm.load_config()
        self.personalize.save_privacy({"aiConsent": False})
        cfg2 = self.dm.load_config()
        res = self.agent.confirm(cfg2, "p-nonexistent", True)
        self.assertFalse(res["ok"])
        self.assertEqual(res["errorKind"], "consent-required")


if __name__ == "__main__":
    unittest.main(verbosity=2)
