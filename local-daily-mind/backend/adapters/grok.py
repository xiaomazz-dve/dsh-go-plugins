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
META = {
    "title": "Grok",
    "description": "读取 Grok 历史侧边栏的新对话标题；外部 App，需要闪电猫 VPN。",
    "defaultName": "Grok",
    "defaultIntervalHours": 72,
    "needsVpn": True,
    "fields": [
        {"key": "androidUser", "label": "Android 用户", "type": "number", "integer": True, "min": 0, "max": 999, "default": 0},
        {"key": "autoVpn", "label": "自动开关闪电猫", "type": "toggle", "default": True},
    ],
}
V = "/data/local/tmp/vdisplay"
WX_DUMP = "CLASSPATH=/data/local/tmp/wxui.jar app_process /system/bin wxui.WxUiMain dump"
BASE_DIR = os.environ.get("DAILY_MIND_DIR", "/sdcard/Download/DSH-Go/DailyMind")
UI_FILE = f"{BASE_DIR}/grok_ui.xml"
LOCAL_UI_FILE = UI_FILE
PKG = "ai.x.grok"
ACTIVITY = "ai.x.grok/.main.GrokActivity"
VPN_PKG = "com.flashcat.vpn"
VPN_ACTIVITY = "com.flashcat.vpn/com.sesame.open.ui.SplashActivity"
VPN_BUTTON = (631, 597)
VPN_LOG = "vpn.log"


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
    raise RuntimeError("闪电猫强制停止后仍保持连接")


def _vpn_notify(serial: str, text: str) -> None:
    _shell(serial, f'cmd notification post -S bigtext -t "每日大脑" dailymind-vpn "{text}"')


def _vpn_on(serial: str, display: str, user: int = 0) -> bool:
    """Connect flashcat; returns True only when this call turned it on."""
    state = _vpn_state(serial)
    if state == "flashcat":
        _vpn_log("already on; leaving it")
        return False
    if state == "other":
        raise RuntimeError("另一个 VPN 正在连接，未动闪电猫")
    if not _vpn_show(serial, display, user):
        raise RuntimeError("闪电猫没有在虚拟屏前台")
    time.sleep(2)
    state = _vpn_state(serial)
    if state == "flashcat":
        _vpn_log("on by itself; leaving it")
        return False
    if state == "other":
        raise RuntimeError("另一个 VPN 正在连接，未动闪电猫")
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
    raise RuntimeError("闪电猫 30 秒内没有连接成功")


def _vpn_off(serial: str, display: str, user: int = 0) -> None:
    state = _vpn_state(serial)
    if state != "flashcat":
        _vpn_log(f"no flashcat VPN to close (state={state})")
        return
    if not _vpn_show(serial, display, user):
        raise RuntimeError("闪电猫没有在虚拟屏前台")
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
    raise RuntimeError("闪电猫 30 秒内没有关闭")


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


def _collect_grok(settings: dict, config: dict, since, until) -> list[dict]:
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
                _vdisplay(serial, f"tap {(box[0]+box[2])//2} {(box[1]+box[3])//2}")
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
                    _vpn_notify(serial, "闪电猫没有自动关闭，请手动关闭")
