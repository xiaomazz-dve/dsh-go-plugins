"""读取 DeepSeek App 历史侧边栏里的对话标题，并可点开新对话读取正文。

DeepSeek App 没有开放个人历史 API，这里用隐藏虚拟屏 + wxui 无障碍结构树读取
侧边栏列表，不截屏、不发送消息。只记录标题和日期；开启「读取对话正文」后，
会点开每条还没读过的对话，向上滑动读取用户提问和回答（用户消息靠右、助手消息靠左），
读完用页面左上角的「打开侧边栏」按钮返回列表，不用返回键以免退出应用。
"""

from __future__ import annotations

import hashlib
import json
import os
import re
import shutil
import subprocess
import time
import xml.etree.ElementTree as ET
from datetime import datetime, timedelta

from .categories import display_meta

NAME = "deepseek"
META = {
    "title": "DeepSeek",
    "description": "通过隐藏虚拟屏读屏，采集 DeepSeek（AI 聊天软件）历史对话全文。",
    "defaultName": "DeepSeek",
    "defaultIntervalHours": 24,
    "method": [
        "打开 DeepSeek App 的「历史对话」侧边栏（左上角按钮）",
        "只读侧边栏「今天 / 昨天」两个分组里的对话标题",
        "点开每条对话，从最新消息向上滑到开头，按左右位置区分用户和助手",
        "正文默认最多 6000 字，超出时截掉中间并标注；读不到正文时保留标题并写明原因",
        "不发送消息、不截屏，只在隐藏虚拟屏操作",
    ],
    "fields": [
        {"key": "androidUser", "label": "Android 用户", "type": "number", "integer": True, "min": 0, "max": 999, "default": 0},
        {"key": "maxItems", "label": "最多导入条数", "type": "number", "integer": True, "min": 1, "max": 100, "default": 20},
        {"key": "fetchContent", "label": "自动补漏（补全对话正文）", "type": "toggle", "default": True},
        {"key": "maxContentChars", "label": "每条对话正文上限字数", "type": "number", "integer": True, "min": 500, "max": 12000, "default": 6000},
    ],
    "standalone": {
        "builtin": False,
        "softwareCategory": "ai_chat",
        "configType": "virtual_screen_a11y",
        "dependencySummary": "vdisplay、wxui.jar、无障碍权限",
        "requires": ["vdisplay", "wxui"],
        "tutorial": "tutorials/deepseek.md",
        "healthcheck": "check_environment",
    },
}
V = "/data/local/tmp/vdisplay"
WX_DUMP = "CLASSPATH=/data/local/tmp/wxui.jar app_process /system/bin wxui.WxUiMain dump"
BASE_DIR = os.environ.get("DAILY_MIND_DIR", "/sdcard/Download/DSH-Go/DailyMind")
UI_FILE = f"{BASE_DIR}/deepseek_ui.xml"
LOCAL_UI_FILE = UI_FILE
STATE_FILE = f"{BASE_DIR}/deepseek_state.json"
PKG = "com.deepseek.chat"
ACTIVITY = "com.deepseek.chat/.MainActivity"
GROUP_LABELS = {"置顶", "今天", "昨天", "7 天内", "30 天内", "更早"}
NOISE_TEXTS = {
    "复制", "喜欢", "不喜欢", "朗读", "分享", "重新生成", "•",
    "回答由 AI 生成，仅供参考", "发消息或按住说话", "深度思考", "智能搜索",
    "上传文件", "切换至语音", "开启新对话", "自动朗读", "打电话",
}
THINK_RE = re.compile(r"^已(?:深度)?思考（用时.*）$")
CITE_RE = re.compile(r"^\d+\s*个网页$")
CHAT_MIN_Y = 170
CHAT_INPUT_TOP = 2390
MAX_SCROLLS = 30
SWIPE_MS = 300
CONTENT_BUDGET_SECONDS = 240
CONTENT_REFRESH_SECONDS = 6 * 3600
PAGE_TEXT = "搜索对话内容..."
SIDEBAR_DESC = "打开侧边栏"
WXUI_JAR = "/data/local/tmp/wxui.jar"


def _configured_tool(config, key: str) -> str:
    if isinstance(config, dict):
        value = config.get(key)
        if isinstance(value, str) and value.strip():
            return value.strip()
    return ""


def _find_file_on_path(name: str) -> str:
    for directory in os.environ.get("PATH", "").split(os.pathsep):
        if not directory:
            continue
        candidate = os.path.join(directory, name)
        try:
            if os.path.isfile(candidate):
                return candidate
        except OSError:
            continue
    return ""


def _find_vdisplay(config) -> str:
    """找 vdisplay：配置/环境变量优先，其次 /data/local/tmp/vdisplay 或 PATH。"""
    configured = _configured_tool(config, "vdisplayPath") or os.environ.get(
        "DAILY_MIND_VDISPLAY", ""
    ).strip()
    if configured:
        candidates = [configured]
        if os.sep not in configured:
            candidates.append(shutil.which(configured) or "")
    else:
        candidates = [V, shutil.which("vdisplay") or ""]
    for candidate in candidates:
        if not candidate:
            continue
        try:
            if os.path.isfile(candidate) and os.access(candidate, os.X_OK):
                return candidate
        except OSError:
            continue
    return ""


def _find_wxui_jar(config) -> str:
    """找 wxui.jar：配置/环境变量优先，其次 /data/local/tmp/wxui.jar 或 PATH。"""
    configured = _configured_tool(config, "wxuiJar") or os.environ.get(
        "DAILY_MIND_WXUI_JAR", ""
    ).strip()
    if configured:
        candidates = [configured]
        if os.sep not in configured:
            candidates.append(_find_file_on_path(configured))
    else:
        candidates = [WXUI_JAR, _find_file_on_path("wxui.jar")]
    for candidate in candidates:
        if not candidate:
            continue
        try:
            if os.path.isfile(candidate):
                return candidate
        except OSError:
            continue
    return ""


def check_environment(settings=None, config=None) -> dict:
    """检查 vdisplay 与 wxui.jar 是否就位（无障碍/读屏权限无法自动检测）。"""
    info = display_meta(META.get("standalone"))
    prefix = f"{META['title']}（{info['softwareTypeLabel']}）· {info['configTypeLabel']}"
    try:
        vdisplay = _find_vdisplay(config)
        wxui = _find_wxui_jar(config)
        missing: list[str] = []
        if not vdisplay:
            missing.append("vdisplay（虚拟屏工具）")
        if not wxui:
            missing.append("wxui.jar（无障碍读屏组件）")
        if missing:
            return {
                **info,
                "ok": False,
                "missing": missing,
                "version_ok": True,
                "message": (
                    f"{prefix} 环境未就绪：缺少 "
                    + "、".join(missing)
                    + "；无障碍权限无法自动检测，请确认已在系统设置中开启"
                ),
            }
        return {
            **info,
            "ok": True,
            "missing": [],
            "version_ok": True,
            "message": (
                f"{prefix} 环境已就绪：vdisplay、wxui.jar 已找到；"
                "无障碍权限无法自动检测，请确认已在系统设置中开启"
            ),
        }
    except Exception as exc:  # noqa: BLE001
        return {
            **info,
            "ok": False,
            "missing": ["vdisplay（虚拟屏工具）", "wxui.jar（无障碍读屏组件）"],
            "version_ok": True,
            "message": f"{prefix} 环境检查失败：{type(exc).__name__}: {exc}",
        }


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
                # 不传包名：主屏也开着 DeepSeek 时按包名会定位到主屏，误操作。
                _vdisplay(serial, f"tap {x} {y}")
                time.sleep(1.5)
                continue
        _vdisplay(serial, "key 4")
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


def _as_bool(value, default: bool = True) -> bool:
    if value is None or value == "":
        return default
    if isinstance(value, str):
        return value.strip().lower() in ("1", "true", "yes", "on")
    return bool(value)


def _load_state() -> dict:
    try:
        with open(STATE_FILE, encoding="utf-8") as fh:
            data = json.load(fh)
    except (OSError, ValueError):
        data = {}
    if not isinstance(data, dict):
        data = {}
    if not isinstance(data.get("fetched"), dict):
        data["fetched"] = {}
    if not isinstance(data.get("failed"), dict):
        data["failed"] = {}
    return data


def _save_state(state: dict) -> None:
    try:
        with open(STATE_FILE, "w", encoding="utf-8") as fh:
            json.dump(state, fh, ensure_ascii=False, indent=2)
            fh.write("\n")
    except OSError:
        pass


def _screen_width(root: ET.Element) -> int:
    width = 1260
    for node in _nodes(root):
        box = _bounds(node)
        if len(box) == 4 and box[0] <= 0 and box[1] <= 0:
            width = max(width, box[2])
    return width


def _is_chat_page(root: ET.Element | None) -> bool:
    if root is None:
        return False
    if PAGE_TEXT in _texts(root):
        return False
    return any((n.get("content-desc") or "").strip() == SIDEBAR_DESC for n in _nodes(root))


def _chat_pieces(root: ET.Element, width: int) -> list[tuple[str, str]]:
    """把当前屏幕上的消息片段按从上到下排序，并区分用户（靠右）和助手（靠左）。"""
    rows: list[tuple[int, str, str]] = []
    for node in _nodes(root):
        text = (node.get("text") or "").strip()
        if not text or text in NOISE_TEXTS or THINK_RE.match(text) or CITE_RE.match(text):
            continue
        if re.fullmatch(r"[\ufffd\d\s]+", text):
            continue  # 引用角标、列表序号等纯数字/乱码碎片
        box = _bounds(node)
        if len(box) != 4:
            continue
        left, top, right, bottom = box
        if top >= CHAT_INPUT_TOP or bottom <= CHAT_MIN_Y:
            continue
        role = "用户" if right >= width - 130 and left > width * 0.2 else "DeepSeek"
        rows.append((top, role, text))
    rows.sort(key=lambda row: row[0])
    return [(role, text) for _top, role, text in rows]


def _merge_pages(chunks: list[list[tuple[str, str]]], max_chars: int) -> tuple[str, bool]:
    """chunks 按「最新页→最早页」排列；从最早页倒序拼回并按角色合并成消息。"""
    seen: set[tuple[str, str]] = set()
    messages: list[list[str]] = []
    for pieces in reversed(chunks):
        for role, text in pieces:
            key = (role, text)
            if key in seen:
                continue
            seen.add(key)
            if messages and messages[-1][0] == role:
                messages[-1][1] = messages[-1][1] + "\n" + text
            else:
                messages.append([role, text])
    if not messages:
        return "", False
    body = "\n".join(f"【{role}】{text}" for role, text in messages)
    truncated = False
    if len(body) > max_chars:
        head = int(max_chars * 0.4)
        tail = max_chars - head
        body = body[:head] + "\n……（中间内容已截断）……\n" + body[-tail:]
        truncated = True
    return body, truncated


def _read_open_chat(
    serial: str, display: str, max_chars: int, deadline: float | None = None
) -> tuple[str, str]:
    """对话页已打开时读取完整正文：从最新消息一直向上滑，到顶或不再变化就停。"""
    root = None
    for _ in range(6):
        root = _dump(serial, display)
        if _is_chat_page(root):
            break
        time.sleep(1.0)
    else:
        root = None
    if root is None:
        return "", "没能打开对话页"
    width = _screen_width(root)
    chunks: list[list[tuple[str, str]]] = []
    previous = None
    for index in range(MAX_SCROLLS):
        if deadline is not None and time.monotonic() >= deadline:
            break
        if index:
            x = width // 2
            _vdisplay(serial, f"swipe {x} 800 {x} 1600 {SWIPE_MS}")
            time.sleep(1.2)
            root = _dump(serial, display)
            if not _is_chat_page(root):
                break
        pieces = _chat_pieces(root, width)
        if not pieces:
            break
        signature = "\u0001".join(f"{role}:{text}" for role, text in pieces)
        if signature == previous:
            break
        previous = signature
        chunks.append(pieces)
    if not chunks:
        return "", "页面结构变了，没读到对话正文"
    body, truncated = _merge_pages(chunks, max_chars)
    return body, ("中间内容已截断" if truncated else "")


def _sidebar_title_node(root: ET.Element | None, title: str) -> ET.Element | None:
    for node in _nodes(root):
        if (node.get("text") or "").strip() != title:
            continue
        box = _bounds(node)
        if len(box) == 4 and box[1] > 200:
            return node
    return None


def _read_one(
    serial: str,
    display: str,
    title: str,
    max_chars: int,
    deadline: float | None = None,
) -> tuple[str, bool, str]:
    """从侧边栏点开一条对话读正文，读完返回侧边栏。返回（正文, 是否还能继续, 原因）。"""
    root = _dump(serial, display)
    node = _sidebar_title_node(root, title)
    if node is None:
        root = _open_sidebar(serial, display)
        node = _sidebar_title_node(root, title)
        if node is None:
            return "", True, "在历史列表里没找到这条对话"
    box = _bounds(node)
    x, y = (box[0] + box[2]) // 2, (box[1] + box[3]) // 2
    _vdisplay(serial, f"tap {x} {y}")
    time.sleep(0.5)
    body, reason = _read_open_chat(serial, display, max_chars, deadline)
    # 用页面左上角的「打开侧边栏」返回；返回键会退出应用。
    root = _open_sidebar(serial, display)
    return body, root is not None, reason


def collect(settings: dict, config: dict, since, until) -> list[dict]:
    serial = str(
        settings.get("adbSerial")
        or config.get("adbSerial")
        or "127.0.0.1:5555"
    )
    user = int(settings.get("androidUser") or 0)
    max_items = int(settings.get("maxItems") or 20)
    fetch_content = _as_bool(settings.get("fetchContent"), True)
    try:
        max_chars = int(settings.get("maxContentChars") or 6000)
    except (TypeError, ValueError):
        max_chars = 3000
    max_chars = max(300, min(12000, max_chars))
    state = _load_state()
    fetched = state["fetched"]
    failed = state["failed"]
    deadline = time.monotonic() + CONTENT_BUDGET_SECONDS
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
    reasons: dict[str, str] = {}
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
            # 同一对话跨「今天/昨天」分组也保持同一个 id，有新回复时更新原记录而不是新增
            uid = _sid("deepseek", title)
            text = f"DeepSeek 对话（{label}）：{title}"
            meta = {"group": label, "date": str(day)}
            stored = fetched.get(uid)
            body = stored.get("body") if isinstance(stored, dict) else ""
            stored_truncated = bool(stored.get("truncated")) if isinstance(stored, dict) else False
            fetch_attempted = False
            need_refresh = True
            if isinstance(stored, dict) and stored.get("at"):
                try:
                    at_dt = datetime.fromisoformat(str(stored["at"]).replace("Z", "+00:00"))
                    if at_dt.tzinfo is None:
                        at_dt = at_dt.replace(tzinfo=tz)
                    age = (
                        datetime.now().astimezone() - at_dt.astimezone()
                    ).total_seconds()
                    need_refresh = age >= CONTENT_REFRESH_SECONDS
                except (ValueError, TypeError):
                    need_refresh = True
            if fetch_content and (not body or need_refresh) and int(failed.get(uid) or 0) < 2:
                if time.monotonic() < deadline:
                    fetch_attempted = True
                    new_body, can_continue, reason = _read_one(serial, display, title, max_chars, deadline)
                    if new_body:
                        body = new_body
                        fetched[uid] = {
                            "at": datetime.now().astimezone().isoformat(timespec="seconds"),
                            "chars": len(body),
                            "body": body,
                            "truncated": reason == "中间内容已截断",
                        }
                        failed.pop(uid, None)
                        stored_truncated = reason == "中间内容已截断"
                        if reason and reason != "中间内容已截断":
                            reasons[uid] = reason
                    else:
                        failed[uid] = int(failed.get(uid) or 0) + 1
                        if reason:
                            reasons[uid] = reason
                    _save_state(state)
                    if not can_continue:
                        time.sleep(0.5)
                        if _ensure_app(serial, display, user):
                            _open_sidebar(serial, display)
                else:
                    reasons[uid] = "导入时间用尽，没来得及读这条对话的正文"
                    fetch_content = False
            if body:
                text = f"{text}\n\n{body}"
                meta["contentFetched"] = True
                meta["messageCount"] = body.count("【用户】") + body.count("【DeepSeek】")
                meta["lastAt"] = datetime.now().astimezone().isoformat(timespec="seconds")
                if stored_truncated:
                    meta["truncated"] = True
            elif fetch_attempted:
                # 读失败：保留标题，写明失败原因，不静默当成采集成功
                meta["contentFetched"] = False
                meta["contentError"] = reasons.get(uid) or "没读到对话正文"
            items.append(
                {
                    "id": uid,
                    "source": "deepseek",
                    "kind": "conversation" if body else "question",
                    "title": title[:150],
                    "text": text,
                    "url": "",
                    "tags": ["DeepSeek", "对话"] if body else ["DeepSeek"],
                    "createdAt": created.isoformat(timespec="seconds"),
                    "meta": meta,
                }
            )
    return items
