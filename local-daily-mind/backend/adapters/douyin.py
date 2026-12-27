"""读取抖音收藏夹里的视频描述。

自动流程：启动抖音到隐藏虚拟屏 -> 进入「我 -> 收藏 -> 视频」 -> 逐个打开视频读取
作者、文案、发布时间 -> 返回列表。只做只读操作，不点赞、不关注、不修改收藏。

默认读取当前用户；如果要读取应用分身或小号，设置 sources.douyin.androidUser
与 account（两者都只在本地配置里，不需要写进代码）。

不依赖截屏识别；界面文字来自 wxui 无障碍结构树。视频分享面板在当前版本只提供
「复制口令」而没有直接链接，因此这里只保存作者/文案，用户发到得到大脑的链接笔记
由 dedao 适配器另外读取。
"""

from __future__ import annotations

import hashlib
import json
import os
import re
import subprocess
import time
import xml.etree.ElementTree as ET
from datetime import datetime
from pathlib import Path

NAME = "douyin"
META = {
    "title": "抖音",
    "description": "读取抖音收藏夹视频的作者和文案；支持应用分身，账号可在设置里填写。",
    "defaultName": "抖音",
    "defaultIntervalHours": 24,
    "fields": [
        {"key": "androidUser", "label": "Android 用户", "type": "number", "integer": True, "min": 0, "max": 999, "default": 0},
        {"key": "account", "label": "账号名称（本地备注）", "type": "text", "default": "", "maxLength": 40},
        {"key": "maxItems", "label": "每次最多采集条数", "type": "number", "integer": True, "min": 1, "max": 50, "default": 15},
        {"key": "stopAfterSeen", "label": "连续遇到已收录就停", "type": "number", "integer": True, "min": 1, "max": 20, "default": 3},
    ],
}
V = "/data/local/tmp/vdisplay"
WX_DUMP = "CLASSPATH=/data/local/tmp/wxui.jar app_process /system/bin wxui.WxUiMain dump"
ACTIVITY = "com.ss.android.ugc.aweme/.splash.SplashActivity"
BASE_DIR = os.environ.get("DAILY_MIND_DIR", "/sdcard/Download/DSH-Go/DailyMind")
UI_FILE = f"{BASE_DIR}/douyin_ui.xml"
LOCAL_UI_FILE = UI_FILE

UI_LABELS = {
    "首页", "朋友", "消息", "我", "推荐", "关注", "商城", "直播", "精选", "热点",
    "经验", "团购", "收藏", "喜欢", "视频", "音乐", "合集", "日常", "作品", "评价",
    "足迹", "我的收藏夹", "分享", "评论", "转发到日常", "搜索", "取消", "更多",
    "全屏观看", "听抖音", "章节要点", "下一章", "下一集", "拍同款", "图文", "动图",
}


def _sid(*parts: str) -> str:
    raw = "|".join(parts)
    return hashlib.sha1(raw.encode("utf-8")).hexdigest()[:20]


def _adb(serial: str, args: list[str], timeout: int = 40) -> subprocess.CompletedProcess:
    return subprocess.run(
        ["adb", "-s", serial, *args], capture_output=True, text=True, timeout=timeout
    )


def _shell(serial: str, command: str, timeout: int = 40) -> str:
    proc = _adb(serial, ["shell", command], timeout=timeout)
    return (proc.stdout or "") + (proc.stderr or "")


def _vdisplay(serial: str, command: str, timeout: int = 40) -> str:
    return _shell(serial, f"{V} {command}", timeout=timeout)


def _display_id(serial: str) -> str:
    """Return a live hidden-display id, starting vdisplay when needed.

    vdisplay closes itself after three minutes without input, and a stale
    vdisplay.state can survive a crashed helper, so check the service status
    instead of trusting the state file alone.
    """
    out = _vdisplay(serial, "status")
    if "RUNNING" not in out:
        out = _vdisplay(serial, "start", timeout=60)
    m = re.search(r"display=(\d+)", out)
    return m.group(1) if m else ""


def _top_on_display(serial: str, display: str) -> str:
    out = _shell(serial, "dumpsys activity activities")
    pattern = re.compile(rf"\bd{re.escape(display)}\b")
    lines = [
        l for l in out.splitlines() if "topResumedActivity" in l and pattern.search(l)
    ]
    return lines[0] if lines else ""


def _dump(serial: str, display: str) -> ET.Element | None:
    _shell(serial, f"{WX_DUMP} {display} {UI_FILE}")
    try:
        return ET.parse(LOCAL_UI_FILE).getroot()
    except (OSError, ET.ParseError):
        return None


def _nodes(root: ET.Element | None) -> list[ET.Element]:
    return list(root.iter("node")) if root is not None else []


def _bounds(node: ET.Element) -> tuple[int, int, int, int] | None:
    values = [int(x) for x in re.findall(r"-?\d+", node.get("bounds", ""))]
    if len(values) != 4:
        return None
    return values[0], values[1], values[2], values[3]


def _center(node: ET.Element) -> tuple[int, int] | None:
    box = _bounds(node)
    if not box:
        return None
    return (box[0] + box[2]) // 2, (box[1] + box[3]) // 2


def _texts(root: ET.Element | None) -> list[str]:
    out = []
    for node in _nodes(root):
        text = (node.get("text") or "").strip()
        if text:
            out.append(text)
    return out


def _visible(node: ET.Element) -> bool:
    box = _bounds(node)
    if not box:
        return False
    x1, y1, x2, y2 = box
    return 0 <= x1 < x2 <= 1260 and 0 <= y1 < y2 <= 2800


def _find_text_node(root: ET.Element | None, text: str) -> ET.Element | None:
    for node in _nodes(root):
        if (node.get("text") or "").strip() == text:
            return node
    return None


def _tap_node(serial: str, node: ET.Element, pkg: str = "") -> bool:
    pos = _center(node)
    if not pos:
        return False
    x, y = pos
    # 不传包名：vdisplay 按包名定位时，主屏也开着抖音会命中主屏，误操作大号。
    _vdisplay(serial, f"tap {x} {y}".strip())
    return True


def _is_resolver(root: ET.Element | None) -> bool:
    texts = _texts(root)
    return "选择要使用的应用" in texts and any("抖音" in t for t in texts)


def _clone_task(serial: str, user: int) -> tuple[str, str]:
    """找出分身 user 的任务 id 和所在屏幕（虚拟屏重启后任务可能被放到主屏后台）。"""
    out = _shell(serial, "dumpsys activity activities")
    for line in out.splitlines():
        if "Task{" not in line or f"U={user} " not in line or "com.ss.android.ugc.aweme" not in line:
            continue
        task = re.search(r"#(\d+)", line)
        where = re.search(r"displayId=(-?\d+)", line)
        if task and where:
            return task.group(1), where.group(1)
    return "", ""


def _launch_clone(serial: str, display: str, user: int) -> bool:
    """把抖音（可指定分身 user）启动到虚拟屏；遇到系统分身选择框就选右边那个。"""
    top = _top_on_display(serial, display)
    if f"u{user} com.ss.android.ugc.aweme/" in top:
        return True
    task_id, task_display = _clone_task(serial, user)
    if task_id and task_display and task_display != str(display):
        _shell(serial, f"cmd activity display move-stack {task_id} {display}")
        time.sleep(1.5)
        top = _top_on_display(serial, display)
        if f"u{user} com.ss.android.ugc.aweme/" in top:
            return True
    _shell(serial, f"am start --user {user} --display {display} -n {ACTIVITY}")
    time.sleep(4)
    for _ in range(3):
        top = _top_on_display(serial, display)
        if f"u{user} com.ss.android.ugc.aweme/" in top:
            return True
        root = _dump(serial, display)
        if _is_resolver(root):
            node = _find_text_node(root, "Ⅱ·抖音")
            if node is None:
                candidates = [n for n in _nodes(root) if "抖音" in (n.get("text") or "")]
                node = candidates[-1] if candidates else None
            if node is not None:
                _tap_node(serial, node)
        time.sleep(3)
    return f"u{user} com.ss.android.ugc.aweme/" in _top_on_display(serial, display)


def _goto_favorites(serial: str, display: str, pkg: str) -> bool:
    for _ in range(8):
        root = _dump(serial, display)
        texts = _texts(root)
        joined = "\n".join(texts)
        if "我的收藏夹" in joined or (
            "抖音号：" in joined and "收藏" in texts and "视频" in texts and "作品" not in texts
        ):
            return True
        if _is_resolver(root):
            node = _find_text_node(root, "Ⅱ·抖音")
            if node is not None:
                _tap_node(serial, node)
            time.sleep(3)
            continue
        # 个人主页：点“收藏”页签（排除右侧视频互动栏里的收藏）
        if "抖音号：" in joined or "编辑主页" in joined:
            tab = None
            for node in _nodes(root):
                if (node.get("text") or "").strip() != "收藏":
                    continue
                pos = _center(node)
                if pos and 1500 <= pos[1] <= 1900 and pos[0] < 1000:
                    tab = node
                    break
            if tab is not None:
                _tap_node(serial, tab, pkg)
                time.sleep(2)
                continue
        # 首页等底部导航：点“我”
        if "首页" in texts and "我" in texts:
            node = _find_text_node(root, "我")
            if node is not None:
                _tap_node(serial, node, pkg)
                time.sleep(2)
                continue
        _vdisplay(serial, "key 4")
        time.sleep(1.5)
    return False


def _favorite_items(root: ET.Element | None) -> list[tuple[int, int]]:
    items = []
    for node in _nodes(root):
        rid = node.get("resource-id") or ""
        if not rid.endswith(":id/qa_"):
            continue
        box = _bounds(node)
        if not box:
            continue
        x1, y1, x2, y2 = box
        if x1 < 0 or y1 < 0 or x2 > 1260 or y2 > 2820:
            continue
        w, h = x2 - x1, y2 - y1
        if not (250 <= w <= 470 and 260 <= h <= 660):
            continue
        cy = (y1 + y2) // 2
        if cy >= 2660:
            continue
        items.append(((x1 + x2) // 2, cy))
    return sorted(set(items), key=lambda p: (p[1], p[0]))


def _extract_video(root: ET.Element | None) -> dict:
    texts = _texts(root)
    author = ""
    caption = ""
    candidates = []
    for node in _nodes(root):
        if not _visible(node):
            continue
        text = (node.get("text") or "").strip()
        if not text:
            continue
        pos = _center(node)
        if text.startswith("@"):
            author = text[1:].strip()
            continue
        if text in UI_LABELS or len(text) < 6:
            continue
        if re.fullmatch(r"[\d.万]+", text):
            continue
        if pos and pos[1] > 2650:
            continue
        if any(k in text for k in ("相关搜索", "章节要点", "全屏观看")):
            continue
        cleaned = re.sub(r"(?:\s*展开[>》]?)+$", "", text).strip()
        if cleaned:
            candidates.append(cleaned)
    if candidates:
        caption = max(candidates, key=len)
    # 文案被“展开”截断时，取页面里最长的候选
    if not caption:
        caption = author
    published = ""
    for node in _nodes(root):
        if not _visible(node):
            continue
        desc = node.get("content-desc") or ""
        if desc.startswith("发布时间："):
            published = desc.split("：", 1)[1]
            break
    return {"author": author, "caption": caption, "published": published}


def _caption_key(caption: str) -> str:
    """文案的稳定前缀：同一视频的文案常因折叠/展开而截断在不同位置。"""
    text = re.sub(r"\s+", "", str(caption or ""))
    text = re.sub(r"(?:展开[>》]?|\.{2,}|…)+$", "", text)
    return text[:30]


def _existing_ids() -> tuple[set[str], set[tuple[str, str]]]:
    base = Path(os.environ.get("DAILY_MIND_DIR", "/sdcard/Download/DSH-Go/DailyMind"))
    ids = set()
    keys: set[tuple[str, str]] = set()
    try:
        for line in (base / "inbox.jsonl").read_text(encoding="utf-8").splitlines():
            if not line.strip():
                continue
            try:
                item = json.loads(line)
            except ValueError:
                continue
            if isinstance(item, dict) and item.get("id"):
                ids.add(str(item["id"]))
            if isinstance(item, dict) and item.get("source") == "douyin":
                author = str((item.get("meta") or {}).get("author") or "")
                caption = ""
                for row in str(item.get("text") or "").splitlines():
                    if row.startswith("文案："):
                        caption = row[3:]
                        break
                if caption:
                    keys.add((author, _caption_key(caption)))
    except OSError:
        pass
    return ids, keys


def collect(settings: dict, config: dict, since, until) -> list[dict]:
    serial = str(
        settings.get("adbSerial")
        or os.environ.get("DAILY_MIND_ADB_SERIAL")
        or "127.0.0.1:5555"
    )
    user = int(settings.get("androidUser") or 0)
    account = str(settings.get("account") or "")
    max_items = int(settings.get("maxItems") or 15)
    stop_after_seen = int(settings.get("stopAfterSeen") or 3)
    pkg = "com.ss.android.ugc.aweme"
    display = _display_id(serial)
    if not display:
        raise RuntimeError("隐藏虚拟屏没有启动")
    if not _launch_clone(serial, display, user):
        raise RuntimeError("抖音没有在虚拟屏启动（可能账号或分身已变更）")
    if not _goto_favorites(serial, display, pkg):
        raise RuntimeError("没能进入抖音的收藏页")
    # 回到列表顶部，确保先读到最新收藏
    for _ in range(4):
        _vdisplay(serial, "swipe 630 1150 630 2500 350")
        time.sleep(0.8)

    existing, existing_keys = _existing_ids()
    results: list[dict] = []
    seen_consecutive = 0
    pages = 0
    visited: set[tuple[int, int]] = set()
    seen_keys: set[tuple[str, str]] = set()
    while len(results) < max_items and pages < 6:
        root = _dump(serial, display)
        if root is None:
            break
        points = [p for p in _favorite_items(root) if p not in visited]
        if not points:
            _vdisplay(serial, "swipe 630 2500 630 1200 350")
            time.sleep(2)
            pages += 1
            root = _dump(serial, display)
            points = [p for p in _favorite_items(root) if p not in visited]
            if not points:
                break
        for x, y in points:
            if len(results) >= max_items:
                break
            visited.add((x, y))
            _vdisplay(serial, f"tap {x} {y}")
            time.sleep(1.2)
            info = {"author": "", "caption": "", "published": ""}
            for _wait in range(5):
                detail = _dump(serial, display)
                info = _extract_video(detail)
                if info["author"] or info["caption"]:
                    break
                time.sleep(1.0)
            if not info["caption"] and not info["author"]:
                # 没打开视频（可能点到了空白），退回列表
                still_list = "我的收藏夹" in "\n".join(_texts(_dump(serial, display)))
                if not still_list:
                    _vdisplay(serial, "key 4")
                    time.sleep(1)
                continue
            author = info["author"]
            caption = info["caption"]
            caption_key = (author, _caption_key(caption))
            uid = _sid("douyin", account, author, caption)
            if uid in existing or caption_key in existing_keys or caption_key in seen_keys:
                seen_consecutive += 1
            else:
                seen_consecutive = 0
                seen_keys.add(caption_key)
                existing.add(uid)
                title = f"{author}：{caption[:60]}" if author else caption[:80]
                source_label = f"抖音（{account}）" if account else "抖音"
                results.append(
                    {
                        "id": uid,
                        "source": "douyin",
                        "kind": "video",
                        "title": title,
                        "text": f"作者：{author}\n文案：{caption}\n发布时间：{info['published']}\n来源：{source_label} 收藏",
                        "url": "",
                        "tags": ["抖音", "收藏"] + ([account] if account else []),
                        "createdAt": datetime.now(since.tzinfo).isoformat(timespec="seconds"),
                        "meta": {
                            "account": account,
                            "androidUser": user,
                            "author": author,
                            "published": info["published"],
                        },
                    }
                )
            _vdisplay(serial, "key 4")
            time.sleep(1.5)
            if "我的收藏夹" not in "\n".join(_texts(_dump(serial, display))):
                _vdisplay(serial, "key 4")
                time.sleep(1)
            if seen_consecutive >= stop_after_seen:
                break
        if seen_consecutive >= stop_after_seen:
            break
        _vdisplay(serial, "swipe 630 2500 630 1200 350")
        time.sleep(2)
        pages += 1
    return results
