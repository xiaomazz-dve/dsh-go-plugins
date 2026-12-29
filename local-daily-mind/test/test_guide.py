#!/usr/bin/env python3
"""内置 Agent 使用说明文件夹的离线测试：不联网、不调用真实模型。"""

from __future__ import annotations

import importlib
import os
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

BACKEND = Path(__file__).resolve().parents[1] / "backend"
API_KEY = "sk-test-secret-12345678"


class AgentGuideTest(unittest.TestCase):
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
        import agent_guide
        import agent_tools
        import agent

        self.dm = importlib.reload(daily_mind)
        self.guide = importlib.reload(agent_guide)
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

    # ------------------------------------------------------------ folder
    def test_guide_folder_lists_all_sections_and_tutorials(self) -> None:
        ids = [s["id"] for s in self.guide.list_sections()]
        for expected in (
            "map",
            "overview",
            "today",
            "collection",
            "inbox",
            "reports",
            "action",
            "assistant",
            "models",
            "data",
            "troubleshooting",
            "tutorial:dsh",
            "tutorial:dedao",
            "tutorial:deepseek",
            "tutorial:grok",
        ):
            self.assertIn(expected, ids)
        self.assertEqual(len(ids), 15)
        titles = {s["id"]: s["title"] for s in self.guide.list_sections()}
        self.assertEqual(titles["map"], "今日大脑功能地图")
        self.assertIn("Grok", titles["tutorial:grok"])

    def test_feature_map_covers_all_major_features_and_flows(self) -> None:
        text = self.guide.feature_map()
        for word in (
            "今日", "收件箱", "报告", "行动", "采集", "内置采集", "自建采集",
            "AI 助手", "模型配置", "数据管理", "隐私", "软件类型", "配置类型",
            "VPN", "剪贴板监听", "每日总结时间", "待办", "学习计划",
            "问答", "帮我操作", "教我使用", "导出文件导入", "链接导入", "系统分享",
        ):
            self.assertIn(word, text, word)
        self.assertNotIn("管理来源", text)
        self.assertNotIn("闪电猫", text)

    def test_read_section_aliases_and_unknown_paths(self) -> None:
        collection = self.guide.read_section("collection")
        self.assertTrue(collection["ok"])
        body = collection["content"]
        for word in (
            "内置采集", "自建采集", "导出文件导入", "链接导入", "系统分享", "手动记录",
            "剪贴板监听", "软件类型", "配置类型", "需自建", "已就绪", "看教程",
            "检测环境", "立即导入", "每日总结时间", "得到大脑官方接口", "VPN",
            "收件箱",
        ):
            self.assertIn(word, body, word)
        # 中文别名也能找到同一章
        self.assertEqual(self.guide.read_section("采集")["section"], "collection")
        self.assertEqual(self.guide.read_section("模型")["section"], "models")
        self.assertEqual(self.guide.read_section("00-map")["section"], "map")
        models = self.guide.read_section("models")["content"]
        for word in (
            "DeepSeek", "通义千问", "Kimi", "智谱 GLM", "硅基流动", "OpenAI",
            "自定义", "保存并测试", "刷新模型列表", "Android Keystore", "API Key",
        ):
            self.assertIn(word, models, word)
        assistant = self.guide.read_section("assistant")["content"]
        for word in ("问答", "帮我操作", "教我使用", "同意", "取消", "AI 能访问的内容"):
            self.assertIn(word, assistant, word)
        tutorial = self.guide.read_section("tutorial:grok")
        self.assertTrue(tutorial["ok"])
        self.assertIn("VPN", tutorial["content"])
        self.assertNotIn("闪电猫", tutorial["content"])
        directory = self.guide.read_section()
        self.assertTrue(directory["ok"])
        self.assertIn("collection", directory["index"])
        self.assertIn("tutorial:grok", directory["index"])
        unknown = self.guide.read_section("nope")
        self.assertFalse(unknown["ok"])
        self.assertEqual(unknown["error"].count("没有找到"), 1)
        traversal = self.guide.read_section("../../config")
        self.assertFalse(traversal["ok"])

    def test_guide_and_tutorials_have_no_branded_vpn(self) -> None:
        for path in sorted((BACKEND / "app" / "guide").glob("*.md")):
            text = path.read_text(encoding="utf-8")
            self.assertNotIn("闪电猫", text, path.name)
            self.assertNotIn("管理来源", text, path.name)
        for path in sorted((BACKEND / "app" / "tutorials").glob("*.md")):
            self.assertNotIn("闪电猫", path.read_text(encoding="utf-8"), path.name)

    # ------------------------------------------------------------ tool / prompt
    def test_get_guide_tool_is_read_only_and_in_all_modes(self) -> None:
        tool = self.tools.get_tool("get_guide")
        self.assertIsNotNone(tool)
        self.assertEqual(tool["level"], 1)
        for mode in ("qa", "operate", "teach"):
            self.assertIn("get_guide", self.tools.names_for_mode(mode))
        res = self.tools.call_handler(self.cfg, tool, {"section": "collection"})
        self.assertTrue(res["ok"])
        self.assertIn("内置采集", res["content"])
        index = self.tools.call_handler(self.cfg, tool, {})
        self.assertTrue(index["ok"])
        self.assertIn("章节", index["index"])

    def test_system_prompt_injects_feature_map_in_every_mode(self) -> None:
        for mode in ("qa", "operate", "teach"):
            prompt = self.agent._system_prompt(self.cfg, mode, "today", "")
            self.assertIn("今日大脑功能地图", prompt)
            self.assertIn("采集", prompt)
            self.assertIn("get_guide", prompt)
            self.assertNotIn("管理来源", prompt)
        plain = self.agent._system_prompt(self.cfg, "qa", "today", "", with_tools=False)
        self.assertIn("今日大脑功能地图", plain)
        self.assertNotIn("get_guide", plain)
        self.assertIn("不能调用工具", plain)

    def test_model_can_read_guide_through_tool_call(self) -> None:
        responses = [
            {
                "content": "",
                "tool_calls": [
                    {"id": "call_1", "name": "get_guide", "arguments": {"section": "collection"}}
                ],
                "usage": {},
            },
            {"content": "在今日页点「导入聊天记录」选链接即可。", "tool_calls": [], "usage": {}},
        ]
        calls = []

        def fake(cfg, messages, tools=None):
            calls.append({"messages": messages, "tools": tools})
            return responses.pop(0)

        self.agent._chat_completion = fake
        res = self.agent.chat(self.cfg, "怎么导入链接？", mode="qa")
        self.assertTrue(res["ok"], res)
        self.assertTrue(res["toolRuns"])
        run = res["toolRuns"][0]
        self.assertEqual(run["tool"], "get_guide")
        self.assertEqual(run["status"], "ok")
        self.assertIn("今日大脑功能地图", calls[0]["messages"][0]["content"])
        schema_names = {t["function"]["name"] for t in calls[0]["tools"]}
        self.assertIn("get_guide", schema_names)
        # 第二轮请求里带回了说明内容
        joined = "\n".join(
            str(m.get("content") or "") for m in calls[1]["messages"]
        )
        self.assertIn("内置采集", joined)
        self.assertIn("链接导入", joined)


if __name__ == "__main__":
    unittest.main(verbosity=2)
