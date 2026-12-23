"""读取 Grok App 历史侧边栏中的新对话标题（配置为每 72 小时读一次）。

Grok 侧边栏不显示日期，首次运行只建立“已见过”的基线，之后只把新出现的标题
作为当天记录。状态保存在数据目录的 grok_titles.json。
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

NAME = "grok"
V = "/data/local/tmp/vdisplay"
WX_DUMP = "CLASSPATH=/data/local/tmp/wxui.jar app_process /system/bin wxui.WxUiMain dump"
BASE_DIR = os.environ.get("DAILY_MIND_DIR", "/sdcard/Download/DSH-Go/DailyMind")
UI_FILE = f"{BASE_DIR}/grok_ui.xml"
LOCAL_UI_FILE = UI_FILE
PKG = "ai.x.grok"
ACTIVITY = "ai.x.grok/.main.GrokActivity"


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
    out = _shell(serial, "cat /data/local/tmp/vdisplay.state")
    m = re.search(r"^display=(\d+)", out, re.M)
    if not m:
        out = _vdisplay(serial, "start")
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


def _ensure_app(serial: str, display: str, user: int) -> bool:
    top = _top_on_display(serial, display)
    if "ai.x.grok/" in top:
        return True
    _shell(serial, f"am start --user {user} --display {display} -n {ACTIVITY}")
    time.sleep(3)
    for _ in range(4):
        if "ai.x.grok/" in _top_on_display(serial, display):
            return True
        time.sleep(1.5)
    return "ai.x.grok/" in _top_on_display(serial, display)


def _history_titles(root: ET.Element | None) -> list[str]:
    titles = []
    for node in _nodes(root):
        box = _bounds(node)
        if len(box) != 4:
            continue
        x1, y1, x2, y2 = box
        if not (60 <= x1 <= 110 and 900 <= y1 <= 2550):
            continue
        text = (node.get("text") or "").strip()
        if not text or text in ("聊天", "账户"):
            continue
        titles.append(text)
    # 去重并保持出现顺序
    seen = set()
    out = []
    for t in titles:
        if t not in seen:
            seen.add(t)
            out.append(t)
    return out


def collect(settings: dict, config: dict, since, until) -> list[dict]:
    serial = str(settings.get("adbSerial") or config.get("adbSerial") or "127.0.0.1:5555")
    user = int(settings.get("androidUser") or 0)
    display = _display_id(serial)
    if not display:
        raise RuntimeError("隐藏虚拟屏没有启动")
    if not _ensure_app(serial, display, user):
        raise RuntimeError("Grok 没有在虚拟屏前台")
    # 打开历史侧边栏
    root = None
    for _ in range(4):
        root = _dump(serial, display)
        descs = [(n.get("content-desc") or "").strip() for n in _nodes(root)]
        if "关闭历史" in descs:
            break
        node = None
        for n in _nodes(root):
            if (n.get("content-desc") or "").strip() == "显示导航栏":
                node = n
                break
        if node is not None:
            box = _bounds(node)
            if len(box) == 4:
                _vdisplay(serial, f"tap {(box[0]+box[2])//2} {(box[1]+box[3])//2} {PKG}")
                time.sleep(1.5)
                continue
        break
    root = _dump(serial, display)
    titles = _history_titles(root)
    if not titles:
        raise RuntimeError("没读到 Grok 历史对话标题")

    base = Path(os.environ.get("DAILY_MIND_DIR", "/sdcard/Download/DSH-Go/DailyMind"))
    state_path = base / "grok_titles.json"
    try:
        state = json.loads(state_path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        state = None
    if not isinstance(state, dict) or not isinstance(state.get("seen"), list):
        # 第一次只建立基线，避免把很久以前的历史算进今天
        state_path.write_text(
            json.dumps({"seen": titles, "updatedAt": datetime.now().astimezone().isoformat(timespec="seconds")},
                       ensure_ascii=False, indent=2) + "\n",
            encoding="utf-8",
        )
        return []
    previous = set(str(t) for t in state.get("seen") or [])
    fresh = [t for t in titles if t not in previous]
    if fresh:
        state["seen"] = list(previous | set(fresh))
        state["updatedAt"] = datetime.now().astimezone().isoformat(timespec="seconds")
        state_path.write_text(json.dumps(state, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    tz = since.tzinfo
    created = until.astimezone(tz).replace(microsecond=0)
    return [
        {
            "id": _sid("grok", title),
            "source": "grok",
            "kind": "question",
            "title": title[:150],
            "text": f"Grok 新对话：{title}",
            "url": "",
            "tags": ["Grok"],
            "createdAt": created.isoformat(timespec="seconds"),
            "meta": {},
        }
        for title in fresh
    ]
