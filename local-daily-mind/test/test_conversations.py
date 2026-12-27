#!/usr/bin/env python3
"""离线测试：按“对话框”采集完整对话（用户 + 助手）的解析逻辑。

不需要手机、ADB 或网络；用构造的事件序列和 UI 结构树验证
DSH / DeepSeek / Grok 三个适配器的消息提取与角色识别。
"""

from __future__ import annotations

import sys
import unittest
import xml.etree.ElementTree as ET
from datetime import timezone
from pathlib import Path

BACKEND = Path(__file__).resolve().parents[1] / "backend"
sys.path.insert(0, str(BACKEND))

from adapters import deepseek, dsh, grok  # noqa: E402

TZ = timezone.utc


def xml_root(nodes: str) -> ET.Element:
    return ET.fromstring(f"<hierarchy rotation=\"0\">{nodes}</hierarchy>")


class DshConversationTest(unittest.TestCase):
    def test_extract_user_and_final_assistant_per_turn(self) -> None:
        events = [
            {"type": "session/title", "data": {"title": "示例会话"}},
            {"type": "turn/start", "data": {"turn": 1}},
            {
                "type": "user/message",
                "seq": 2,
                "time": 1000,
                "data": {"content": [{"type": "text", "text": "问题一"}], "source": {"kind": "user"}, "id": "m1"},
            },
            {
                "type": "user/message",
                "seq": 3,
                "time": 1001,
                "data": {"content": [{"type": "text", "text": "<system-reminder> 注入内容"}], "source": {"kind": "runtime-context"}, "id": "m2"},
            },
            {
                "type": "assistant/message",
                "seq": 4,
                "time": 2000,
                "data": {
                    "turn": 1,
                    "message": {
                        "role": "assistant",
                        "content": [
                            {"type": "reasoning", "text": "隐藏推理"},
                            {"type": "text", "text": "回答一"},
                        ],
                    },
                },
            },
            {"type": "turn/start", "data": {"turn": 2}},
            {
                "type": "user/message",
                "seq": 6,
                "time": 3000,
                "data": {"content": [{"type": "text", "text": "问题二"}], "source": {"kind": "user"}, "id": "m3"},
            },
            {
                "type": "assistant/message",
                "seq": 7,
                "time": 3100,
                "data": {"turn": 2, "message": {"content": [{"type": "text", "text": "中间进度"}]}},
            },
            {
                "type": "assistant/message",
                "seq": 8,
                "time": 3200,
                "data": {"turn": 2, "message": {"content": [{"type": "text", "text": "回答二"}]}},
            },
        ]
        title, messages = dsh._extract_conversation(events, TZ)
        self.assertEqual(title, "示例会话")
        self.assertEqual(
            [(m["role"], m["text"]) for m in messages],
            [("user", "问题一"), ("assistant", "回答一"), ("user", "问题二"), ("assistant", "回答二")],
        )
        block, truncated = dsh._conversation_block(messages)
        self.assertIn("【用户】问题一", block)
        self.assertIn("【助手】回答一", block)
        self.assertNotIn("中间进度", block)
        self.assertNotIn("注入内容", block)
        self.assertFalse(truncated)

    def test_conversation_block_truncates_in_middle(self) -> None:
        messages = [{"role": "user", "text": "开头" + "x" * 40}, {"role": "assistant", "text": "结尾" + "y" * 500}]
        block, truncated = dsh._conversation_block(messages, limit=300)
        self.assertLessEqual(len(block), 350)
        self.assertIn("已截断", block)
        self.assertIn("开头", block)
        self.assertIn("【助手】", block)
        self.assertTrue(truncated)


class DeepSeekChatTest(unittest.TestCase):
    def test_chat_pieces_role_and_noise(self) -> None:
        root = xml_root(
            '<node index="1" text="这是助手的回答" bounds="[42,300][1218,600]"/>'
            '<node index="2" text="这是我的问题" bounds="[800,700][1220,800]"/>'
            '<node index="3" text="已深度思考（用时 5 秒）" bounds="[42,900][900,980]"/>'
            '<node index="4" text="3 个网页" bounds="[42,1000][300,1060]"/>'
        )
        pieces = deepseek._chat_pieces(root, 1260)
        self.assertEqual(pieces, [("DeepSeek", "这是助手的回答"), ("用户", "这是我的问题")])

    def test_merge_pages_reverses_and_labels(self) -> None:
        chunks = [
            [("DeepSeek", "最新回答")],
            [("用户", "最后的问题"), ("DeepSeek", "最后回答")],
        ]
        body, truncated = deepseek._merge_pages(chunks, 4000)
        self.assertIn("【用户】最后的问题", body)
        self.assertIn("【DeepSeek】最后回答", body)
        self.assertIn("最新回答", body)
        self.assertFalse(truncated)


class GrokChatTest(unittest.TestCase):
    def test_chat_pieces_role_and_noise(self) -> None:
        root = xml_root(
            '<node index="1" text="助手的回答" bounds="[42,300][1218,600]"/>'
            '<node index="2" text="用户的问题" bounds="[590,700][1162,775]"/>'
            '<node index="3" text="12:10 上午" bounds="[1220,700][1260,765]"/>'
            '<node index="4" text="思考了6s秒" bounds="[133,800][400,875]"/>'
            '<node index="5" text="•" bounds="[70,900][92,970]"/>'
            '<node index="6" text="1." bounds="[70,1000][106,1070]"/>'
            '<node index="7" text="带编号的正文" bounds="[128,1000][1218,1100]"/>'
        )
        pieces = grok._chat_pieces(root, 1260)
        self.assertEqual(
            pieces,
            [("Grok", "助手的回答"), ("用户", "用户的问题"), ("Grok", "带编号的正文")],
        )

    def test_merge_pages_merges_same_role_and_truncates(self) -> None:
        chunks = [
            [("Grok", "最新回答")],
            [("用户", "最后的问题"), ("Grok", "最后回答")],
        ]
        body, truncated = grok._merge_pages(chunks, 4000)
        self.assertIn("【用户】最后的问题", body)
        self.assertIn("【Grok】最后回答", body)
        self.assertIn("最新回答", body)
        self.assertFalse(truncated)
        short, short_truncated = grok._merge_pages(chunks, 20)
        self.assertTrue(short_truncated)
        self.assertIn("已截断", short)


if __name__ == "__main__":
    unittest.main()
