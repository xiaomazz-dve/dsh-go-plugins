"""读取 DeepSeek App 历史侧边栏里「今天 / 昨天」的对话标题。

DeepSeek App 没有开放个人历史 API，这里用隐藏虚拟屏 + wxui 无障碍结构树读取
侧边栏列表，不截屏、不发送消息、不点开对话，只记录对话标题和日期。
"""

from __future__ import annotations

import hashlib
import os
import re
import subprocess
import time
import xml.etree.ElementTree as ET
from datetime import datetime, timedelta

NAME = "deepseek"
META = {
    "title": "DeepSeek",
    "description": "读取 DeepSeek App 在虚拟屏里的历史对话标题。",
    "defaultName": "DeepSeek",
    "defaultIntervalHours": 24,
    "fields": [
        {"key": "androidUser", "label": "Android 用户", "type": "number", "integer": True, "min": 0, "max": 999, "default": 0},
        {"key": "maxItems", "label": "最多采集条数", "type": "number", "integer": True, "min": 1, "max": 100, "default": 20},
    ],
}
V = "/data/local/tmp/vdisplay"
WX_DUMP = "CLASSPATH=/data/local/tmp/wxui.jar app_process /system/bin wxui.WxUiMain dump"
BASE_DIR = os.environ.get("DAILY_MIND_DIR", "/sdcard/Download/DSH-Go/DailyMind")
UI_FILE = f"{BASE_DIR}/deepseek_ui.xml"
LOCAL_UI_FILE = UI_FILE
PKG = "com.deepseek.chat"
ACTIVITY = "com.deepseek.chat/.MainActivity"
GROUP_LABELS = {"置顶", "今天", "昨天", "7 天内", "30 天内", "更早"}


def _sid(*parts: str) -> str:
    return hashlib.sha1("|".join(parts).encode("utf-8")).hexdigest()[:20]


def _shell(serial: str, command: str, timeout: int = 40) -> str:
    proc = subprocess.run(
        ["adb", "-s", serial, "shell", command], capture_output=True, text=True, timeout=timeout
    )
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
    lines = [l for l in out.splitlines() if "topResumedActivity" in l and pattern.search(l)]
    return lines[0] if lines else ""


def _dump(serial: str, display: str) -> ET.Element | None:
    _shell(serial, f"{WX_DUMP} {display} {UI_FILE}")
    try:
        return ET.parse(LOCAL_UI_FILE).getroot()
    except (OSError, ET.ParseError):
        return None


def _nodes(root: ET.Element | None) -> list[ET.Element]:
    return list(root.iter("node")) if root is not None else []


def _bounds(node: ET.Element) -> list[int]:
    return [int(x) for x in re.findall(r"-?\d+", node.get("bounds", ""))]


def _texts(root: ET.Element | None) -> list[str]:
    return [t for t in ((n.get("text") or "").strip() for n in _nodes(root)) if t]


def _ensure_app(serial: str, display: str, user: int) -> bool:
    top = _top_on_display(serial, display)
    if f"com.deepseek.chat/" in top:
        return True
    _shell(serial, f"am start --user {user} --display {display} -n {ACTIVITY}")
    time.sleep(3)
    for _ in range(4):
        top = _top_on_display(serial, display)
        if "com.deepseek.chat/" in top:
            return True
        time.sleep(1.5)
    return "com.deepseek.chat/" in _top_on_display(serial, display)


def _open_sidebar(serial: str, display: str) -> ET.Element | None:
    for _ in range(5):
        root = _dump(serial, display)
        texts = _texts(root)
        if "搜索对话内容..." in texts:
            return root
        node = None
        for n in _nodes(root):
            if (n.get("content-desc") or "").strip() == "打开侧边栏":
                node = n
                break
        if node is not None:
            box = _bounds(node)
            if len(box) == 4:
                x, y = (box[0] + box[2]) // 2, (box[1] + box[3]) // 2
                _vdisplay(serial, f"tap {x} {y} {PKG}")
                time.sleep(1.5)
                continue
        _vdisplay(serial, f"key 4 {PKG}")
        time.sleep(1.2)
    return None


def _titles_by_group(root: ET.Element) -> dict[str, list[str]]:
    rows = []
    for node in _nodes(root):
        text = (node.get("text") or "").strip()
        if not text:
            continue
        box = _bounds(node)
        if len(box) != 4:
            continue
        rows.append((box[1], text))
    rows.sort()
    groups: dict[str, list[str]] = {}
    current = ""
    for _y, text in rows:
        if text in GROUP_LABELS:
            current = text
            groups.setdefault(current, [])
            continue
        if not current:
            continue
        if text in ("搜索对话内容...",) or len(text) < 2:
            continue
        groups.setdefault(current, []).append(text)
    return groups


def collect(settings: dict, config: dict, since, until) -> list[dict]:
    serial = str(
        settings.get("adbSerial")
        or config.get("adbSerial")
        or "127.0.0.1:5555"
    )
    user = int(settings.get("androidUser") or 0)
    max_items = int(settings.get("maxItems") or 20)
    display = _display_id(serial)
    if not display:
        raise RuntimeError("隐藏虚拟屏没有启动")
    if not _ensure_app(serial, display, user):
        raise RuntimeError("DeepSeek 没有在虚拟屏前台")
    root = _open_sidebar(serial, display)
    if root is None:
        raise RuntimeError("没能打开 DeepSeek 历史侧边栏")
    groups = _titles_by_group(root)
    tz = since.tzinfo
    today = until.astimezone(tz).date()
    items: list[dict] = []
    mapping = [
        ("今天", today, until.astimezone(tz).replace(microsecond=0)),
        ("昨天", today - timedelta(days=1), datetime(
            today.year, today.month, today.day, 12, 5, tzinfo=tz
        ) - timedelta(days=1)),
    ]
    for label, day, created in mapping:
        for title in groups.get(label, []):
            if len(items) >= max_items:
                break
            title = title.strip()
            if not title or title in GROUP_LABELS:
                continue
            uid = _sid("deepseek", str(day), title)
            items.append(
                {
                    "id": uid,
                    "source": "deepseek",
                    "kind": "question",
                    "title": title[:150],
                    "text": f"DeepSeek 对话（{label}）：{title}",
                    "url": "",
                    "tags": ["DeepSeek"],
                    "createdAt": created.isoformat(timespec="seconds"),
                    "meta": {"group": label, "date": str(day)},
                }
            )
    return items
