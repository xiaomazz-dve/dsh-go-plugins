"""读取 Grok App 最近对话的完整正文（用户提问 + 助手回答）。

Grok 侧边栏不显示日期，首次运行只建立“已见过”的基线，之后把新出现或正文
发生变化的对话作为当天记录。状态保存在数据目录的 grok_titles.json 和
grok_conversations.json（正文快照哈希，用于发现同一对话框的新回复）。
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
from datetime import datetime
from pathlib import Path

from .categories import display_meta

NAME = "grok"
META = {
    "title": "Grok",
    "description": "通过隐藏虚拟屏读屏采集 Grok（海外 AI 聊天软件）对话，需自备 VPN。",
    "defaultName": "Grok",
    "defaultIntervalHours": 24,
    "needsVpn": True,
    "method": [
        "需要时自动开关 VPN（可在来源设置里关掉自动开关）",
        "打开 Grok 的「历史对话」侧边栏，侧边栏不显示日期，只按最近对话顺序读",
        "点开对话后先点「滚动至底部」回到最新消息，再向上滑到开头读完整正文",
        "按左右位置区分用户和助手；正文默认最多 6000 字，超出截中间并标注",
        "读不到正文的新对话保留标题并写明原因；不发送消息、不截屏",
    ],
    "fields": [
        {"key": "androidUser", "label": "Android 用户", "type": "number", "integer": True, "min": 0, "max": 999, "default": 0},
        {"key": "autoVpn", "label": "自动开关 VPN", "type": "toggle", "default": True},
        {"key": "maxItems", "label": "最多读取最近对话数", "type": "number", "integer": True, "min": 1, "max": 20, "default": 8},
        {"key": "fetchContent", "label": "自动补漏（补全对话正文）", "type": "toggle", "default": True},
        {"key": "maxContentChars", "label": "每条对话正文上限字数", "type": "number", "integer": True, "min": 500, "max": 12000, "default": 6000},
    ],
    "standalone": {
        "builtin": False,
        "softwareCategory": "ai_chat",
        "softwareTypeCustom": "AI 聊天软件（海外）",
        "configType": "virtual_screen_vpn",
        "dependencySummary": "vdisplay、wxui.jar、无障碍权限、可用 VPN",
        "requires": ["vdisplay", "wxui", "vpn"],
        "tutorial": "tutorials/grok.md",
        "healthcheck": "check_environment",
    },
}
V = "/data/local/tmp/vdisplay"
WX_DUMP = "CLASSPATH=/data/local/tmp/wxui.jar app_process /system/bin wxui.WxUiMain dump"
UI_FILE = "/sdcard/Download/DSH-Go/DailyMind/grok_ui.xml"
LOCAL_UI_FILE = "/sdcard/Download/DSH-Go/DailyMind/grok_ui.xml"
PKG = "ai.x.grok"
ACTIVITY = "ai.x.grok/.main.GrokActivity"
VPN_PKG = "com.flashcat.vpn"
VPN_ACTIVITY = "com.flashcat.vpn/com.sesame.open.ui.SplashActivity"
VPN_BUTTON = (631, 597)
VPN_LOG = "vpn.log"
MAX_SCROLLS = 24
SWIPE_MS = 300
CONTENT_BUDGET_SECONDS = 240
CHAT_MIN_Y = 170
CHAT_MAX_Y = 2400
NOISE_TEXTS = {
    "显示导航栏", "开始新的聊天", "更多选项", "创建", "私密聊天", "滚动至底部",
    "询问 Grok Bot", "开始说话", "专家", "发送消息", "启动图库选择器", "开始听写",
    "启动 Grok 语音功能", "随便问点什么", "搜索", "账户", "新建对话", "新 Bot", "聊天",
    "自动化任务", "照片库", "项目", "Grok Bot", "关闭历史",
}
NOISE_PATTERNS = (
    re.compile(r"^(已)?思考了.*$"),
    re.compile(r"^(今天|昨天|前天)?\s*\d{1,2}[:：]\d{2}$"),
    re.compile(r"^(上午|下午)\s*\d{1,2}[:：]\d{2}$"),
    re.compile(r"^\d{1,2}:\d{2}\s*(上午|下午)$"),
    re.compile(r"^\d{1,2}月\d{1,2}日.*$"),
    re.compile(r"^[•·\-*]$"),
    re.compile(r"^\d+[.、)]$"),
)
WXUI_JAR = "/data/local/tmp/wxui.jar"
VPN_REQUIREMENT = "VPN（需手动开启）"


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
    """检查 Grok 所需的读屏工具与 VPN 条件（VPN 只能提示，无法自动检测）。"""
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
        # VPN 状态无法在 Python 侧可靠探测：始终在 missing/消息里提示，但不阻止卡片可用。
        missing.append(VPN_REQUIREMENT)
        if not (vdisplay and wxui):
            return {
                **info,
                "ok": False,
                "missing": missing,
                "version_ok": True,
                "message": (
                    f"{prefix} 环境未就绪：缺少 vdisplay / wxui.jar；"
                    "无障碍权限与 VPN 无法自动检测，请确认已开启"
                ),
            }
        return {
            **info,
            "ok": True,
            "missing": missing,
            "version_ok": True,
            "message": (
                f"{prefix} 环境已就绪：vdisplay、wxui.jar 已找到；"
                "无障碍权限与 VPN 无法自动检测，请确认已开启"
            ),
        }
    except Exception as exc:  # noqa: BLE001
        return {
            **info,
            "ok": False,
            "missing": ["vdisplay（虚拟屏工具）", "wxui.jar（无障碍读屏组件）", VPN_REQUIREMENT],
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


def _vpn_log(message: str) -> None:
    base = Path(os.environ.get("DAILY_MIND_DIR", "/sdcard/Download/DSH-Go/DailyMind"))
    try:
        with (base / VPN_LOG).open("a", encoding="utf-8") as fp:
            fp.write(f"[{datetime.now().astimezone().isoformat(timespec='seconds')}] {message}\n")
    except OSError:
        pass


def _vpn_state(serial: str) -> str:
    """Return flashcat / other / none from the system VPN network state."""
    info = _shell(serial, "dumpsys connectivity 2>/dev/null | grep -m1 'ni{VPN CONNECTED'")
    if info:
        return "flashcat" if "VPN:com.flashcat.vpn" in info else "other"
    # A tun interface without the flashcat agent means some other VPN is active.
    tun = _shell(serial, "grep -E 'tun[0-9]+:' /proc/net/dev 2>/dev/null")
    return "other" if tun.strip() else "none"


def _vpn_show(serial: str, display: str, user: int = 0) -> bool:
    _shell(serial, f"am start --user {user} --display {display} -n {VPN_ACTIVITY}")
    time.sleep(6)
    for _ in range(4):
        if f"{VPN_PKG}/" in _top_on_display(serial, display):
            return True
        time.sleep(1.5)
    return f"{VPN_PKG}/" in _top_on_display(serial, display)


def _vpn_tap(serial: str) -> None:
    # The button is inside a WebView, so its accessibility tree has no text.
    # The button position is stable on the 1260x2800 hidden display.
    # 不传包名：只操作隐藏虚拟屏，避免主屏上的同款 App 被点到。
    _vdisplay(serial, f"tap {VPN_BUTTON[0]} {VPN_BUTTON[1]}")


def _vpn_force_off(serial: str) -> None:
    """Last-resort close: stopping the VPN app tears down its VpnService."""
    _shell(serial, f"am force-stop {VPN_PKG}")
    deadline = time.monotonic() + 10
    while time.monotonic() < deadline:
        time.sleep(1)
        if _vpn_state(serial) != "flashcat":
            return
    raise RuntimeError("VPN 强制停止后仍保持连接")


def _vpn_notify(serial: str, text: str) -> None:
    _shell(serial, f'cmd notification post -S bigtext -t "今日大脑" dailymind-vpn "{text}"')


def _vpn_on(serial: str, display: str, user: int = 0) -> bool:
    """Connect flashcat; returns True only when this call turned it on."""
    state = _vpn_state(serial)
    if state == "flashcat":
        _vpn_log("already on; leaving it")
        return False
    if state == "other":
        raise RuntimeError("另一个 VPN 正在连接，未切换 VPN")
    if not _vpn_show(serial, display, user):
        raise RuntimeError("VPN 没有在虚拟屏前台")
    time.sleep(2)
    state = _vpn_state(serial)
    if state == "flashcat":
        _vpn_log("on by itself; leaving it")
        return False
    if state == "other":
        raise RuntimeError("另一个 VPN 正在连接，未切换 VPN")
    _vpn_tap(serial)
    _vpn_log("tapped 点击开启")
    deadline = time.monotonic() + 30
    while time.monotonic() < deadline:
        time.sleep(2)
        if _vpn_state(serial) == "flashcat":
            _vpn_log("connected")
            return True
    _vpn_log("connect timeout; force-stopping flashcat")
    try:
        _vpn_force_off(serial)
    except Exception as exc:  # noqa: BLE001
        _vpn_log(f"connect timeout cleanup failed: {type(exc).__name__}: {exc}")
    raise RuntimeError("VPN 30 秒内没有连接成功")


def _vpn_off(serial: str, display: str, user: int = 0) -> None:
    state = _vpn_state(serial)
    if state != "flashcat":
        _vpn_log(f"no flashcat VPN to close (state={state})")
        return
    if not _vpn_show(serial, display, user):
        raise RuntimeError("VPN 没有在虚拟屏前台")
    time.sleep(2)
    if _vpn_state(serial) != "flashcat":
        _vpn_log("already off")
        return
    _vpn_tap(serial)
    _vpn_log("tapped 已连接")
    deadline = time.monotonic() + 30
    while time.monotonic() < deadline:
        time.sleep(2)
        if _vpn_state(serial) != "flashcat":
            _vpn_log("off")
            return
    raise RuntimeError("VPN 30 秒内没有关闭")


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


def _as_bool(value, default: bool = True) -> bool:
    if value is None or value == "":
        return default
    if isinstance(value, str):
        return value.strip().lower() in ("1", "true", "yes", "on")
    return bool(value)


def _is_sidebar(root: ET.Element | None) -> bool:
    if root is None:
        return False
    return any((n.get("content-desc") or "").strip() == "关闭历史" for n in _nodes(root))


def _is_chat_page(root: ET.Element | None) -> bool:
    if root is None or _is_sidebar(root):
        return False
    return any(
        (n.get("content-desc") or "").strip() in ("显示导航栏", "开始新的聊天")
        for n in _nodes(root)
    )


def _open_sidebar_grok(serial: str, display: str) -> ET.Element | None:
    for _ in range(7):
        root = _dump(serial, display)
        if _is_sidebar(root):
            return root
        node = None
        for n in _nodes(root):
            if (n.get("content-desc") or "").strip() == "显示导航栏":
                node = n
                break
        if node is not None:
            box = _bounds(node)
            if len(box) == 4:
                _vdisplay(serial, f"tap {(box[0]+box[2])//2} {(box[1]+box[3])//2}")
                time.sleep(1.6)
                continue
        break
    root = _dump(serial, display)
    return root if _is_sidebar(root) else None


def _sidebar_title_node(root: ET.Element | None, title: str) -> ET.Element | None:
    if root is None:
        return None
    for node in _nodes(root):
        if (node.get("text") or "").strip() != title:
            continue
        box = _bounds(node)
        if len(box) == 4 and box[1] > 200:
            return node
    return None


def _screen_width(root: ET.Element) -> int:
    width = 1260
    for node in _nodes(root):
        box = _bounds(node)
        if len(box) == 4 and box[0] <= 0 and box[1] <= 0:
            width = max(width, box[2])
    return width


def _is_noise(text: str) -> bool:
    if text in NOISE_TEXTS:
        return True
    return any(pattern.match(text) for pattern in NOISE_PATTERNS)


def _chat_pieces(root: ET.Element, width: int) -> list[tuple[str, str]]:
    """把当前屏幕上的消息片段按从上到下排序，并区分用户（靠右）和 Grok（靠左）。"""
    rows: list[tuple[int, int, str, str]] = []
    for node in _nodes(root):
        text = (node.get("text") or "").strip()
        if not text or _is_noise(text):
            continue
        box = _bounds(node)
        if len(box) != 4:
            continue
        left, top, right, bottom = box
        if top >= CHAT_MAX_Y or bottom <= CHAT_MIN_Y:
            continue
        if right <= 0 or left >= width:
            continue
        role = "用户" if left >= int(width * 0.2) and right >= int(width * 0.7) else "Grok"
        rows.append((top, left, role, text))
    rows.sort(key=lambda row: (row[0], row[1]))
    return [(role, text) for _top, _left, role, text in rows]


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
    for _ in range(8):
        root = _dump(serial, display)
        if _is_chat_page(root):
            break
        time.sleep(1.0)
    else:
        root = None
    if root is None:
        return "", "没能打开对话页"
    width = _screen_width(root)
    # 应用可能记住上次滚动位置：先点「滚动至底部」回到最新消息，再向上读完整对话。
    for _ in range(4):
        jump = None
        for n in _nodes(root):
            if (n.get("content-desc") or "").strip() == "滚动至底部":
                jump = n
                break
        if jump is None:
            break
        box = _bounds(jump)
        if len(box) != 4:
            break
        _vdisplay(serial, f"tap {(box[0]+box[2])//2} {(box[1]+box[3])//2}")
        time.sleep(1.2)
        root = _dump(serial, display)
        if not _is_chat_page(root):
            break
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


def _open_chat(serial: str, display: str, title: str) -> bool:
    root = _open_sidebar_grok(serial, display)
    node = _sidebar_title_node(root, title)
    if node is None:
        return False
    box = _bounds(node)
    if len(box) != 4:
        return False
    _vdisplay(serial, f"tap {(box[0]+box[2])//2} {(box[1]+box[3])//2}")
    time.sleep(0.8)
    for _ in range(12):
        root = _dump(serial, display)
        if _is_chat_page(root):
            return True
        time.sleep(1.0)
    return _is_chat_page(_dump(serial, display))


def _read_one(
    serial: str,
    display: str,
    title: str,
    max_chars: int,
    deadline: float | None = None,
    user: int = 0,
) -> tuple[str, bool, str]:
    """点开一条对话读完整正文，读完返回侧边栏。返回（正文, 是否还在侧边栏, 原因）。"""
    if not _open_chat(serial, display, title):
        return "", True, "在历史列表里没找到这条对话，或没点开对话页"
    body, reason = _read_open_chat(serial, display, max_chars, deadline)
    root = _open_sidebar_grok(serial, display)
    if root is None and _ensure_app(serial, display, user):
        root = _open_sidebar_grok(serial, display)
    return body, root is not None, reason


def _collect_grok(settings: dict, config: dict, since, until) -> list[dict]:
    serial = str(settings.get("adbSerial") or config.get("adbSerial") or "127.0.0.1:5555")
    user = int(settings.get("androidUser") or 0)
    display = _display_id(serial)
    if not display:
        raise RuntimeError("隐藏虚拟屏没有启动")
    if not _ensure_app(serial, display, user):
        raise RuntimeError("Grok 没有在虚拟屏前台")
    root = _open_sidebar_grok(serial, display)
    if root is None:
        raise RuntimeError("没能打开 Grok 历史侧边栏")
    titles = _history_titles(root)
    if not titles:
        raise RuntimeError("没读到 Grok 历史对话标题")
    try:
        max_items = max(1, min(20, int(settings.get("maxItems") or 8)))
    except (TypeError, ValueError):
        max_items = 8
    fetch_content = _as_bool(settings.get("fetchContent"), True)
    try:
        max_chars = int(settings.get("maxContentChars") or 6000)
    except (TypeError, ValueError):
        max_chars = 6000
    max_chars = max(300, min(12000, max_chars))
    top_titles = titles[:max_items]

    base = Path(os.environ.get("DAILY_MIND_DIR", "/sdcard/Download/DSH-Go/DailyMind"))
    state_path = base / "grok_titles.json"
    try:
        state = json.loads(state_path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        state = None
    if not isinstance(state, dict) or not isinstance(state.get("seen"), list):
        # 第一次只建立标题基线，避免把很久以前的历史算进今天
        state_path.write_text(
            json.dumps(
                {"seen": titles, "updatedAt": datetime.now().astimezone().isoformat(timespec="seconds")},
                ensure_ascii=False,
                indent=2,
            )
            + "\n",
            encoding="utf-8",
        )
        return []
    previous = set(str(t) for t in state.get("seen") or [])
    snap_path = base / "grok_conversations.json"
    try:
        snap_data = json.loads(snap_path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        snap_data = {}
    if not isinstance(snap_data, dict):
        snap_data = {}
    snapshots = snap_data.get("snapshots")
    if not isinstance(snapshots, dict):
        snapshots = {}
    skip_titles = {str(x) for x in (snap_data.get("skip") or [])}
    deadline = time.monotonic() + CONTENT_BUDGET_SECONDS
    now_iso = datetime.now().astimezone().isoformat(timespec="seconds")
    tz = since.tzinfo
    created = until.astimezone(tz).replace(microsecond=0)
    items: list[dict] = []
    processed: set[str] = set()
    snapshots_changed = False
    for title in top_titles:
        title = str(title or "").strip()
        if not title:
            continue
        if title in skip_titles:
            processed.add(title)
            continue
        if time.monotonic() >= deadline:
            break
        is_fresh = title not in previous
        body = ""
        read_reason = ""
        fetch_attempted = False
        if fetch_content:
            fetch_attempted = True
            body, _can_continue, read_reason = _read_one(serial, display, title, max_chars, deadline, user)
            if body:
                digest = hashlib.sha1(body.encode("utf-8")).hexdigest()
                prev = snapshots.get(title)
                prev = prev if isinstance(prev, dict) else {}
                prev_hash = str(prev.get("hash") or "")
                changed = bool(prev_hash and digest != prev_hash)
                known = bool(prev_hash)
                snapshots[title] = {
                    "hash": digest,
                    "chars": len(body),
                    "messageCount": body.count("【用户】") + body.count("【Grok】"),
                    "readAt": now_iso,
                }
                snapshots_changed = True
                emit = is_fresh or changed
                if not emit:
                    # 已有正文基线且没有变化：不是今天的对话
                    processed.add(title)
                    continue
                items.append(
                    {
                        "id": _sid("grok", title),
                        "source": "grok",
                        "kind": "conversation",
                        "title": title[:150],
                        "text": f"Grok 对话：{title}\n\n{body}",
                        "url": "",
                        "tags": ["Grok", "对话"],
                        "createdAt": created.isoformat(timespec="seconds"),
                        "meta": {
                            "conversationId": title,
                            "contentFetched": True,
                            "messageCount": body.count("【用户】") + body.count("【Grok】"),
                            "lastAt": created.isoformat(timespec="seconds"),
                            "group": "recent",
                            **({"truncated": True} if read_reason == "中间内容已截断" else {}),
                        },
                    }
                )
                processed.add(title)
                continue
            # 没读到正文：新对话至少保留标题
            if is_fresh:
                items.append(
                    {
                        "id": _sid("grok", title),
                        "source": "grok",
                        "kind": "question",
                        "title": title[:150],
                        "text": f"Grok 新对话：{title}",
                        "url": "",
                        "tags": ["Grok"],
                        "createdAt": created.isoformat(timespec="seconds"),
                        "meta": {
                            "contentFetched": False,
                            "contentError": read_reason or "没读到对话正文",
                        },
                    }
                )
                processed.add(title)
            continue
        if is_fresh:
            items.append(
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
            )
            processed.add(title)
    new_seen = previous | processed
    if new_seen != previous:
        state["seen"] = sorted(new_seen)
        state["updatedAt"] = now_iso
        state_path.write_text(json.dumps(state, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    if snapshots_changed:
        snap_data["snapshots"] = snapshots
        snap_data["updatedAt"] = now_iso
        snap_path.write_text(json.dumps(snap_data, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    return items


def collect(settings: dict, config: dict, since, until) -> list[dict]:
    """Grok needs the VPN; open it only for this collection and close what we opened."""
    serial = str(settings.get("adbSerial") or config.get("adbSerial") or "127.0.0.1:5555")
    display = _display_id(serial)
    if not display:
        raise RuntimeError("隐藏虚拟屏没有启动")
    opened_by_us = _vpn_on(serial, display) if bool(settings.get("autoVpn", True)) else False
    try:
        return _collect_grok(settings, config, since, until)
    finally:
        if opened_by_us:
            try:
                current = _display_id(serial)
                if not current:
                    raise RuntimeError("隐藏虚拟屏没有启动")
                _vpn_off(serial, current)
            except Exception as exc:  # noqa: BLE001
                _vpn_log(f"关闭失败: {type(exc).__name__}: {exc}")
                try:
                    _vpn_force_off(serial)
                    _vpn_log("closed by force-stop fallback")
                except Exception as cleanup_exc:  # noqa: BLE001
                    _vpn_log(f"强制关闭也失败: {type(cleanup_exc).__name__}: {cleanup_exc}")
                    _vpn_notify(serial, "VPN 没有自动关闭，请手动关闭")
