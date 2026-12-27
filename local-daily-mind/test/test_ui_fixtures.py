#!/usr/bin/env python3
"""用脱敏后的录制 UI 结构树做离线回归测试：不需要手机、ADB 或网络。

App 更新后如果改了页面结构，这里会先失败，比等到真实采集时才报错更早发现问题。
夹具在 test/fixtures/ 下，只保留节点结构、坐标和 UI 标签，个人文字已替换。
"""

from __future__ import annotations

import sys
import unittest
import xml.etree.ElementTree as ET
from datetime import datetime, timedelta, timezone
from pathlib import Path
from unittest import mock

BACKEND = Path(__file__).resolve().parents[1] / "backend"
FIXTURES = Path(__file__).resolve().parent / "fixtures"
sys.path.insert(0, str(BACKEND))

from adapters import deepseek, douyin, grok  # noqa: E402


def load_fixture(name: str) -> ET.Element:
    return ET.parse(FIXTURES / name).getroot()


class DeepSeekSidebarTest(unittest.TestCase):
    def test_groups_and_titles(self) -> None:
        groups = deepseek._titles_by_group(load_fixture("deepseek_sidebar.xml"))
        self.assertEqual(len(groups["今天"]), 2)
        self.assertEqual(len(groups["昨天"]), 2)
        self.assertEqual(len(groups["7 天内"]), 7)
        titles = [title for values in groups.values() for title in values]
        self.assertNotIn("搜索对话内容...", titles)
        for title in titles:
            self.assertRegex(title, r"^标题 \d{2}$")

    def test_collect_maps_today_and_yesterday(self) -> None:
        root = load_fixture("deepseek_sidebar.xml")
        groups = deepseek._titles_by_group(root)
        tz = timezone(timedelta(hours=8))
        since = datetime(2026, 12, 23, 0, 0, tzinfo=tz)
        until = since + timedelta(hours=12)
        with (
            mock.patch.object(deepseek, "_display_id", return_value="7"),
            mock.patch.object(deepseek, "_ensure_app", return_value=True),
            mock.patch.object(deepseek, "_open_sidebar", return_value=root),
        ):
            items = deepseek.collect({"fetchContent": False}, {}, since, until)

        self.assertEqual(len(items), len(groups["今天"]) + len(groups["昨天"]))
        today = [item for item in items if item["meta"]["group"] == "今天"]
        yesterday = [item for item in items if item["meta"]["group"] == "昨天"]
        self.assertEqual(len(today), 2)
        self.assertEqual(len(yesterday), 2)
        self.assertEqual({item["meta"]["date"] for item in today}, {"2026-12-23"})
        self.assertEqual({item["meta"]["date"] for item in yesterday}, {"2026-12-22"})
        for item in items:
            self.assertEqual(item["source"], "deepseek")
            self.assertEqual(item["kind"], "question")
            self.assertTrue(item["id"])
            self.assertTrue(item["createdAt"])

    def test_chat_pieces_split_user_and_assistant(self) -> None:
        root = load_fixture("deepseek_chat.xml")
        pieces = deepseek._chat_pieces(root, deepseek._screen_width(root))
        self.assertEqual(
            pieces,
            [
                ("用户", "这是用户的提问？"),
                ("DeepSeek", "这是助手的回答第一段"),
                ("DeepSeek", "第二段"),
            ],
        )
        self.assertTrue(deepseek._is_chat_page(root))
        self.assertFalse(deepseek._is_chat_page(load_fixture("deepseek_sidebar.xml")))

    def test_merge_pages_dedupes_overlap_and_orders_messages(self) -> None:
        newest = [("DeepSeek", "回答一"), ("用户", "第二个问题"), ("DeepSeek", "回答二")]
        oldest = [("用户", "第一个问题"), ("DeepSeek", "回答一")]
        body = deepseek._merge_pages([newest, oldest], 3000)
        self.assertEqual(
            body,
            "【用户】第一个问题\n【DeepSeek】回答一\n【用户】第二个问题\n【DeepSeek】回答二",
        )
        truncated = deepseek._merge_pages([oldest], 10)
        self.assertIn("已截断", truncated)


class GrokSidebarTest(unittest.TestCase):
    def test_history_titles(self) -> None:
        titles = grok._history_titles(load_fixture("grok_sidebar.xml"))
        self.assertEqual(len(titles), 8)
        self.assertEqual(len(titles), len(set(titles)))
        self.assertNotIn("聊天", titles)
        self.assertNotIn("账户", titles)
        for title in titles:
            self.assertRegex(title, r"^Grok 对话 \d{2}$")

    def test_history_titles_dedupes_and_skips_labels(self) -> None:
        root = ET.fromstring(
            "<hierarchy>"
            '<node text="聊天" bounds="[70,971][843,1046]"/>'
            '<node text="话题 A" bounds="[70,1100][400,1175]"/>'
            '<node text="话题 A" bounds="[70,1200][400,1275]"/>'
            '<node text="话题 B" bounds="[200,1300][400,1375]"/>'
            "</hierarchy>"
        )
        self.assertEqual(grok._history_titles(root), ["话题 A"])


class DouyinFavoritesTest(unittest.TestCase):
    def test_favorite_items(self) -> None:
        items = douyin._favorite_items(load_fixture("douyin_favorites.xml"))
        self.assertEqual(len(items), 5)
        self.assertEqual(len(items), len(set(items)))
        self.assertEqual(items, sorted(items, key=lambda p: (p[1], p[0])))

    def test_video_detail_fields(self) -> None:
        info = douyin._extract_video(load_fixture("douyin_video.xml"))
        self.assertEqual(info["author"], "测试作者")
        self.assertEqual(info["published"], "2024-01-01")
        self.assertIn("离线回归测试", info["caption"])

    def test_clone_resolver(self) -> None:
        root = load_fixture("douyin_resolver.xml")
        self.assertTrue(douyin._is_resolver(root))
        self.assertIsNotNone(douyin._find_text_node(root, "Ⅱ·抖音"))


class VirtualDisplayTargetTest(unittest.TestCase):
    """点击/滑动/返回键不能按包名定位，主屏同款 App 在前台时会误操作主屏。"""

    def test_tap_node_does_not_pass_package(self) -> None:
        node = ET.fromstring('<node bounds="[0,0][100,100]" />')
        calls = []
        with mock.patch.object(douyin, "_vdisplay", side_effect=lambda s, c: calls.append(c) or "ok"):
            douyin._tap_node("127.0.0.1:5555", node, "com.ss.android.ugc.aweme")
        self.assertEqual(calls, ["tap 50 50"])

    def test_adapters_do_not_resolve_actions_by_package(self) -> None:
        for name in ("deepseek.py", "grok.py", "douyin.py"):
            source = (BACKEND / "adapters" / name).read_text(encoding="utf-8")
            for line in source.splitlines():
                if "_vdisplay(" not in line:
                    continue
                if not any(verb in line for verb in ('"tap ', '"swipe ', '"key ')):
                    continue
                self.assertNotIn("pkg", line.lower(), f"{name}: {line.strip()}")


if __name__ == "__main__":
    unittest.main(verbosity=2)
