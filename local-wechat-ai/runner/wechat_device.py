#!/usr/bin/env python3
"""Shizuku/ADB device driver for the WeChat auto-reply runner.

The driver operates WeChat on the hidden virtual display created by the
``vdisplay`` helper in /data/local/tmp.  It reads that display through a
small shell-UID UiAutomation helper (``wxui.WxUiMain``) instead of the stock
``uiautomator`` command: the stock command only sees the display with input
focus on this phone and cannot read the virtual display while the physical
screen is being used or locked.  Chinese text is inserted with the
accessibility ``ACTION_SET_TEXT`` action, so no IME/keyboard is required.

This module is intentionally a separate file: the runner can still boot and
report a useful error when the phone-side driver is not installed.
"""

from __future__ import annotations

import base64
import os
import random
import re
import shutil
import subprocess
import sys
import threading
import time
import unicodedata
import xml.etree.ElementTree as ET
from pathlib import Path


VDISPLAY = "/data/local/tmp/vdisplay"
VDISPLAY_STATE = "/data/local/tmp/vdisplay.state"
UI_PATH = "/data/local/tmp/wechat_ui.xml"
WXUI_JAR = "/data/local/tmp/wxui.jar"
WXUI_CLASS = "wxui.WxUiMain"
WECHAT = "com.tencent.mm"
ADB_KEYBOARD = "com.android.adbkeyboard"
ADB_IME = "com.android.adbkeyboard/.AdbIME"


class DeviceError(RuntimeError):
    pass


class ShellResult:
    __slots__ = ("returncode", "stdout", "stderr")

    def __init__(self, returncode: int, stdout: str, stderr: str) -> None:
        self.returncode = returncode
        self.stdout = stdout
        self.stderr = stderr


class ShellBackend:
    """Run commands with the same UID as ADB shell."""

    def __init__(self) -> None:
        wanted = os.environ.get("WECHAT_AGENT_SHELL", "auto").strip().lower()
        rish = os.environ.get("WECHAT_AGENT_RISH") or shutil.which("rish")
        adb = shutil.which("adb")
        in_termux = bool(os.environ.get("PREFIX")) or Path("/data/data/com.termux/files/usr").exists()
        if wanted == "auto":
            if rish:
                wanted = "rish"
            elif adb:
                wanted = "adb"
            else:
                raise DeviceError("找不到 rish 或 adb；请先设置 WECHAT_AGENT_SHELL")
        self.mode = wanted
        self.adb: str | None = None
        self.serial = ""
        self.serial_file = (
            Path(
                os.environ.get(
                    "WECHAT_AGENT_DIR", "/sdcard/Download/DSH-Go/WeChatAgent"
                )
            )
            / "adb_serial"
        )
        self._last_discovery = 0.0
        if wanted == "rish":
            if not rish:
                raise DeviceError("找不到 rish；请先在 Shizuku 里完成终端配对")
            self.name = "shizuku"
            self.prefix = [rish, "-c"]
        elif wanted == "adb":
            if not adb:
                raise DeviceError("找不到 adb")
            serial = os.environ.get("WECHAT_AGENT_ADB_SERIAL", "").strip()
            if not serial:
                serial = self._find_adb_serial(adb)
            self.name = "adb"
            self.adb = adb
            self.serial = serial
            if not self.serial:
                self._refresh_serial()
            if not self.serial:
                self._discover_serial()
            if not self.serial:
                raise DeviceError("adb 没有可用设备")
            self.prefix = [adb, "-s", self.serial, "shell"]
        else:
            raise DeviceError(f"未知的 shell 后端：{wanted}")

    @staticmethod
    def _find_adb_serial(adb: str) -> str:
        try:
            proc = subprocess.run(
                [adb, "devices"],
                capture_output=True,
                text=True,
                timeout=10,
            )
        except Exception:
            return ""
        for line in proc.stdout.splitlines()[1:]:
            parts = line.split()
            if len(parts) >= 2 and parts[1] == "device":
                return parts[0]
        return ""

    def _read_serial_file(self) -> str:
        try:
            return self.serial_file.read_text(encoding="utf-8").strip()
        except OSError:
            return ""

    def _refresh_serial(self) -> bool:
        serial = self._read_serial_file()
        if not serial or serial == self.serial:
            return False
        self.serial = serial
        if self.adb:
            self.prefix = [self.adb, "-s", serial, "shell"]
        print(f"[ADB] 端口已更新为 {serial}", flush=True)
        return True

    def _discover_serial(self) -> bool:
        """Rediscover the wireless-debugging port after a WLAN change."""
        now = time.monotonic()
        if now - self._last_discovery < 15:
            return False
        self._last_discovery = now
        script = Path(
            os.environ.get(
                "WECHAT_AGENT_DISCOVER_SCRIPT",
                str(self.serial_file.with_name("discover_adb.py")),
            )
        )
        if not script.exists():
            return False
        env = os.environ.copy()
        env.setdefault("WECHAT_AGENT_DIR", str(self.serial_file.parent))
        try:
            subprocess.run(
                [sys.executable, str(script)],
                capture_output=True,
                text=True,
                timeout=120,
                env=env,
            )
        except Exception:
            return False
        return self._refresh_serial()

    def run(self, command: str, timeout: float = 30) -> ShellResult:
        if self.mode == "adb":
            self._refresh_serial()
        for attempt in range(2):
            try:
                proc = subprocess.run(
                    self.prefix + [command],
                    capture_output=True,
                    text=True,
                    encoding="utf-8",
                    errors="replace",
                    timeout=timeout,
                )
                result = ShellResult(proc.returncode, proc.stdout or "", proc.stderr or "")
            except subprocess.TimeoutExpired as exc:
                result = ShellResult(124, exc.stdout or "", f"timeout after {timeout}s: {exc.stderr or ''}")
            except FileNotFoundError as exc:
                raise DeviceError(f"shell 后端不可用：{exc}") from exc
            if attempt == 0 and self.mode == "adb" and self.serial and result.returncode != 0:
                blob = f"{result.stdout}\n{result.stderr}".lower()
                connection_error = any(
                    marker in blob
                    for marker in (
                        "device offline",
                        "device not found",
                        "no devices/emulators found",
                        "cannot connect to daemon",
                        "failed to connect to daemon",
                        "error: closed",
                        "connection refused",
                    )
                ) or ("device" in blob and "not found" in blob)
                if connection_error:
                    if self._reconnect() or self._discover_serial():
                        continue
            return result
        return result

    def _reconnect(self) -> bool:
        if self.mode != "adb" or not self.adb or not self.serial:
            return False
        try:
            proc = subprocess.run(
                [self.adb, "connect", self.serial],
                capture_output=True,
                text=True,
                timeout=10,
            )
            output = (proc.stdout or "") + (proc.stderr or "")
            return proc.returncode == 0 and "connected" in output.lower()
        except Exception:
            return False

    def run_ok(self, command: str, timeout: float = 30) -> str:
        result = self.run(command, timeout)
        if result.returncode != 0:
            raise DeviceError(f"命令失败（{result.returncode}）：{command}\n{result.stdout[-500:]}\n{result.stderr[-500:]}")
        return result.stdout


def norm(value: object) -> str:
    text = unicodedata.normalize("NFKC", str(value or "")).lower()
    return "".join(ch for ch in text if unicodedata.category(ch)[0] in {"L", "N"})


def parse_bounds(raw: str) -> tuple[int, int, int, int] | None:
    match = re.fullmatch(r"\[(-?\d+),(-?\d+)\]\[(-?\d+),(-?\d+)\]", raw or "")
    if not match:
        return None
    return tuple(int(x) for x in match.groups())  # type: ignore[return-value]


class UiNode:
    __slots__ = (
        "text",
        "desc",
        "resource_id",
        "class_name",
        "package",
        "clickable",
        "enabled",
        "bounds",
        "parent",
    )

    def __init__(self, element: ET.Element, parent: "UiNode | None") -> None:
        self.text = element.get("text", "") or ""
        self.desc = element.get("content-desc", "") or ""
        self.resource_id = element.get("resource-id", "") or ""
        self.class_name = element.get("class", "") or ""
        self.package = element.get("package", "") or ""
        self.clickable = element.get("clickable") == "true"
        self.enabled = element.get("enabled", "true") != "false"
        self.bounds = parse_bounds(element.get("bounds", ""))
        self.parent = parent

    @property
    def center(self) -> tuple[int, int] | None:
        if not self.bounds:
            return None
        x1, y1, x2, y2 = self.bounds
        if x2 <= x1 or y2 <= y1:
            return None
        return ((x1 + x2) // 2, (y1 + y2) // 2)

    @property
    def area(self) -> int:
        if not self.bounds:
            return 0
        x1, y1, x2, y2 = self.bounds
        return max(0, x2 - x1) * max(0, y2 - y1)

    def label_values(self) -> list[str]:
        values = []
        if self.text:
            values.append(self.text)
        if self.desc:
            values.append(self.desc)
        return values

    def clickable_self_or_parent(self) -> "UiNode":
        node = self
        while node is not None and not node.clickable:
            node = node.parent  # type: ignore[assignment]
        return node if node is not None else self


class UiTree:
    def __init__(self, nodes: list[UiNode]) -> None:
        self.nodes = nodes

    @classmethod
    def parse(cls, xml_text: str) -> "UiTree":
        try:
            root = ET.fromstring(xml_text)
        except ET.ParseError:
            cleaned = "".join(ch for ch in xml_text if ch in "\n\r\t" or ord(ch) >= 32)
            root = ET.fromstring(cleaned)
        nodes: list[UiNode] = []

        def walk(element: ET.Element, parent: UiNode | None) -> None:
            node = UiNode(element, parent)
            nodes.append(node)
            for child in list(element):
                walk(child, node)

        walk(root, None)
        return cls(nodes)

    def find(
        self,
        target: str,
        *,
        exact: bool = True,
        min_y: int | None = None,
        max_y: int | None = None,
        package: str | None = None,
        include_desc: bool = True,
        skip_edit_text: bool = False,
    ) -> list[UiNode]:
        wanted = norm(target)
        if not wanted:
            return []
        out: list[UiNode] = []
        for node in self.nodes:
            if node.bounds is None:
                continue
            center = node.center
            if center is None:
                continue
            if min_y is not None and center[1] < min_y:
                continue
            if max_y is not None and center[1] > max_y:
                continue
            if package and node.package and node.package != package:
                continue
            if skip_edit_text and "EditText" in node.class_name:
                continue
            values = [node.text] if not include_desc or node.text else []
            if include_desc and node.desc:
                values.append(node.desc)
            if not values and node.text and include_desc:
                values = [node.text]
            for value in values:
                if not value:
                    continue
                if exact and norm(value) == wanted:
                    out.append(node)
                    break
                if not exact and wanted in norm(value):
                    out.append(node)
                    break
        return out

    def by_class(self, fragment: str, *, min_y: int | None = None, max_y: int | None = None) -> list[UiNode]:
        out = []
        for node in self.nodes:
            if node.bounds is None:
                continue
            center = node.center
            if center is None:
                continue
            if fragment.lower() not in node.class_name.lower() and fragment.lower() not in node.resource_id.lower():
                continue
            if min_y is not None and center[1] < min_y:
                continue
            if max_y is not None and center[1] > max_y:
                continue
            out.append(node)
        return out


class WeChatDevice:
    def __init__(self, base_dir: Path) -> None:
        self.base_dir = Path(base_dir)
        self.shell = ShellBackend()
        self.name = self.shell.name
        self._send_lock = threading.Lock()
        self._size: tuple[int, int] | None = None

    # --------------------------------------------------------------- health
    def health(self) -> bool:
        try:
            out = self.shell.run("id", timeout=8).stdout
            if "uid=2000" not in out and "uid=0" not in out:
                return False
            helper = self.shell.run(f"test -f {WXUI_JAR} && echo ok", timeout=8).stdout
            return "ok" in helper
        except Exception:
            return False

    def keepalive(self) -> bool:
        try:
            out = self.shell.run(f"{VDISPLAY} status", timeout=10).stdout
            if "RUNNING" in out or "ALREADY" in out:
                return True
            # Starting a virtual display while the physical screen is locked
            # can wake/unlock the phone.  The heartbeat runs while the user is
            # using the phone (when enabling the service), so start it then
            # and keep it alive continuously instead of waking a locked phone.
            if self.screen_active():
                self._display_id()
                return True
            return False
        except Exception:
            return False

    def screen_active(self) -> bool:
        try:
            display = self.shell.run(
                "dumpsys display | grep '\"内置屏幕\"' | head -1", timeout=10
            ).stdout
            state = re.search(r"\bstate (ON|OFF|DOZE|DOZING)\b", display)
            window = self.shell.run(
                "dumpsys window | grep -m1 -E 'mShowingLockscreen=|mDreamingLockscreen='", timeout=10
            ).stdout
            locked = "mShowingLockscreen=true" in window or "mDreamingLockscreen=true" in window
            return bool(state and state.group(1) == "ON" and not locked)
        except Exception:
            return False

    def main_display_off(self) -> bool:
        """True only when the physical display is off/dozing, not merely locked."""
        try:
            display = self.shell.run(
                "dumpsys display | grep '\"内置屏幕\"' | head -1", timeout=10
            ).stdout
            state = re.search(r"\bstate (ON|OFF|DOZE|DOZING)\b", display)
            return bool(state and state.group(1) in {"OFF", "DOZE", "DOZING"})
        except Exception:
            return False

    def screen_size(self) -> tuple[int, int]:
        if self._size is not None:
            return self._size
        try:
            out = self.shell.run("wm size", timeout=10).stdout
            match = re.search(r"Physical size:\s*(\d+)x(\d+)", out)
            if match:
                self._size = (int(match.group(1)), int(match.group(2)))
                return self._size
        except Exception:
            pass
        self._size = (1260, 2800)
        return self._size

    # -------------------------------------------------------------- display
    def _display_id(self) -> int:
        out = self.shell.run(f"{VDISPLAY} status", timeout=12).stdout
        if "RUNNING" not in out:
            out = self.shell.run(f"{VDISPLAY} start", timeout=80).stdout
            if "STARTED" not in out and "ALREADY" not in out:
                raise DeviceError(f"虚拟屏启动失败：{out[-500:]}")
            out = self.shell.run(f"{VDISPLAY} status", timeout=12).stdout
        match = re.search(r"display=(\d+)", out)
        if not match:
            state = self.shell.run(f"cat {VDISPLAY_STATE}", timeout=8).stdout
            match = re.search(r"display=(\d+)", state)
        if not match:
            raise DeviceError("找不到虚拟屏 display id")
        return int(match.group(1))

    def _launch_wechat(self, display: int) -> None:
        out = self.shell.run(f"{VDISPLAY} launch {WECHAT}", timeout=70).stdout
        if "FAIL" in out or "NO_ACTIVITY" in out:
            raise DeviceError(f"微信启动失败：{out[-500:]}")
        time.sleep(1.0)
        self._handle_chooser(display)
        self._ensure_main_wechat(display, "启动微信", retry=True)

    def _dump_ui(self, display: int) -> UiTree:
        last_error = ""
        for attempt in range(4):
            self.shell.run(f"rm -f {UI_PATH}", timeout=8)
            result = self.shell.run(
                f"CLASSPATH={WXUI_JAR} app_process /system/bin {WXUI_CLASS} "
                f"dump {display} {UI_PATH}",
                timeout=40,
            )
            data = self.shell.run(f"cat {UI_PATH}", timeout=15)
            if (
                result.returncode == 0
                and data.returncode == 0
                and "<hierarchy" in data.stdout
                and "<node" in data.stdout
            ):
                try:
                    return UiTree.parse(data.stdout)
                except Exception as exc:
                    last_error = str(exc)
            else:
                last_error = (result.stdout + "\n" + result.stderr + "\n" + data.stderr)[-800:]
            time.sleep(0.6)
        raise DeviceError(f"UI dump 失败：{last_error}")

    def _set_text(self, display: int, text: str, min_y: int, max_y: int) -> None:
        encoded = base64.b64encode(text.encode("utf-8")).decode("ascii")
        result = self.shell.run(
            f"CLASSPATH={WXUI_JAR} app_process /system/bin {WXUI_CLASS} "
            f"settext {display} {encoded} {int(min_y)} {int(max_y)}",
            timeout=30,
        )
        output = (result.stdout or "") + "\n" + (result.stderr or "")
        if result.returncode != 0 or "WXUI_SETTEXT ok=true" not in output:
            raise DeviceError(f"设置输入框文本失败：{output[-600:]}")

    def _tap_point(self, display: int, x: int, y: int) -> None:
        self.shell.run_ok(f"input -d {display} tap {int(x)} {int(y)}", timeout=10)

    def _tap_node(self, display: int, node: UiNode) -> None:
        target = node.clickable_self_or_parent()
        center = target.center or node.center
        if center is None:
            raise DeviceError("节点没有可点击坐标")
        self._tap_point(display, center[0], center[1])

    def _keyevent(self, display: int, code: int) -> None:
        self.shell.run(f"input -d {display} keyevent {code}", timeout=10)

    def _handle_chooser(self, display: int) -> bool:
        top = self._top_activity(display)
        if "doubleinstance" in top or "DoubleAppResolverActivity" in top:
            # 应用分身选择器。它出现时虚拟屏通常还没有输入焦点，
            # 此时 uiautomator 只能抓到主屏，不能依赖 UI 树找按钮。
            # 已在本机截图上量取主微信（左侧）图标中心坐标。
            self._tap_point(display, 363, 2360)
            time.sleep(1.2)
            return True
        tree = self._dump_ui(display)
        texts = [norm(n.text) + norm(n.desc) for n in tree.nodes]
        looks_like_chooser = any("选择要使用的应用" in t for t in texts)
        if not looks_like_chooser:
            labels = [norm(n.text) for n in tree.nodes if n.text]
            looks_like_chooser = "微信" in labels and any(x in {"ii微信", "ⅱ微信"} for x in labels)
        if not looks_like_chooser:
            return False
        height = self.screen_size()[1]
        candidates = tree.find("微信", exact=True, min_y=int(height * 0.35))
        if not candidates:
            candidates = tree.find("微信", exact=True, include_desc=True)
        if not candidates:
            raise DeviceError("应用选择器里没有找到主微信")
        # The main WeChat is normally the left-hand choice; do not pick II·微信.
        candidate = sorted(candidates, key=lambda n: (n.center or (99999, 99999))[0])[0]
        self._tap_node(display, candidate)
        time.sleep(1.0)
        return True

    def _find_wechat_tab(self, tree: UiTree) -> UiNode | None:
        height = self.screen_size()[1]
        nodes = tree.find("微信", exact=True, min_y=int(height * 0.78))
        return max(nodes, key=lambda n: (n.center or (0, 0))[1]) if nodes else None

    def _find_search_icon(self, tree: UiTree) -> UiNode | None:
        height = self.screen_size()[1]
        nodes = tree.find("搜索", exact=False, max_y=int(height * 0.3))
        if not nodes:
            nodes = tree.by_class("search", max_y=int(height * 0.25))
        if not nodes:
            return None
        return min(nodes, key=lambda n: (n.center or (0, 0))[1])

    def _is_chat_list(self, tree: UiTree) -> bool:
        has_tabs = all(tree.find(label, exact=True, min_y=int(self.screen_size()[1] * 0.75)) for label in ("通讯录", "发现", "我"))
        return bool(has_tabs and self._find_search_icon(tree))

    def _top_activity(self, display: int) -> str:
        try:
            out = self.shell.run("dumpsys activity activities", timeout=15).stdout
        except Exception:
            return ""
        marker = f"Display #{display} "
        start = out.find(marker)
        if start < 0:
            return ""
        end = out.find("\nDisplay #", start + len(marker))
        section = out[start:] if end < 0 else out[start:end]
        for line in section.splitlines():
            if (
                "topResumedActivity=" in line or "ResumedActivity:" in line
            ) and "ActivityRecord{" in line:
                match = re.search(r"ActivityRecord\{\S+\s+\S+\s+(\S+)", line)
                if match:
                    return match.group(1)
        return ""

    def _top_user(self, display: int) -> str:
        try:
            out = self.shell.run("dumpsys activity activities", timeout=15).stdout
        except Exception:
            return ""
        marker = f"Display #{display} "
        start = out.find(marker)
        if start < 0:
            return ""
        end = out.find("\nDisplay #", start + len(marker))
        section = out[start:] if end < 0 else out[start:end]
        for line in section.splitlines():
            if (
                "topResumedActivity=" in line or "ResumedActivity:" in line
            ) and "ActivityRecord{" in line:
                match = re.search(r"ActivityRecord\{\S+\s+(u\d+)\s+", line)
                if match:
                    return match.group(1)
        return ""

    def _ensure_main_wechat(self, display: int, stage: str, retry: bool = False) -> None:
        top = ""
        user = ""
        for attempt in range(2 if retry else 1):
            top = self._top_activity(display)
            user = self._top_user(display)
            if top.startswith(WECHAT + "/") and user == "u0":
                return
            if attempt == 0 and retry:
                self.shell.run(
                    f"am start --user 0 --display {display} -n "
                    f"{WECHAT}/.ui.LauncherUI",
                    timeout=30,
                )
                time.sleep(1.0)
                self._handle_chooser(display)
        raise DeviceError(
            f"没有切到主微信账号（当前 {user or '未知'} {top or '未知'}，阶段：{stage}），"
            "已中止以免发错账号"
        )

    def _goto_chat_list(self, display: int) -> UiTree:
        for attempt in range(12):
            try:
                tree = self._dump_ui(display)
            except DeviceError:
                # 微信搜索页/朋友圈等自定义页面可能没有可读的无障碍节点；
                # 按返回回到有节点的页面，避免一次失败后一直卡住。
                top = self._top_activity(display)
                if top and not top.startswith("com.tencent.mm"):
                    self._launch_wechat(display)
                else:
                    self._keyevent(display, 4)
                time.sleep(0.6)
                continue
            if self._handle_chooser(display):
                continue
            if self._is_chat_list(tree):
                return tree
            tab = self._find_wechat_tab(tree)
            if tab is not None:
                self._tap_node(display, tab)
                time.sleep(0.6)
                continue
            top = self._top_activity(display)
            if top and not top.startswith("com.tencent.mm"):
                self._launch_wechat(display)
                continue
            if top.endswith("LauncherUI"):
                width, height = self.screen_size()
                self._tap_point(display, int(width * 0.075), int(height * 0.965))
                time.sleep(0.6)
                continue
            self._keyevent(display, 4)
            time.sleep(0.6)
        raise DeviceError("无法进入微信聊天列表")

    # ------------------------------------------------------------------ IME
    def _current_ime(self) -> str:
        return self.shell.run("settings get secure default_input_method", timeout=8).stdout.strip()

    def _ensure_adb_keyboard(self) -> None:
        path = self.shell.run(f"pm path {ADB_KEYBOARD}", timeout=10).stdout
        if ADB_KEYBOARD not in path:
            raise DeviceError("ADBKeyboard 尚未安装")
        self.shell.run_ok(f"ime enable {ADB_IME}", timeout=10)

    def _set_ime(self, component: str) -> None:
        result = self.shell.run(f"ime set {component}", timeout=10)
        if result.returncode != 0:
            raise DeviceError(f"切换输入法失败：{(result.stdout + result.stderr)[-300:]}")
        time.sleep(0.4)

    def _adb_input_b64(self, text: str) -> None:
        encoded = base64.b64encode(text.encode("utf-8")).decode("ascii")
        self.shell.run(f"am broadcast -a ADB_INPUT_B64 --es msg {encoded}", timeout=15)

    def _adb_clear(self) -> None:
        self.shell.run("am broadcast -a ADB_CLEAR_TEXT", timeout=10)

    # ---------------------------------------------------------------- actions
    def _open_contact(self, display: int, contact: str, tree: UiTree) -> None:
        search = self._find_search_icon(tree)
        if search is None:
            width, height = self.screen_size()
            # X200 fallback if the dump didn't expose the search icon.
            self._tap_point(display, int(width * 0.85), int(height * 0.032))
        else:
            self._tap_node(display, search)
        time.sleep(0.8)
        height = self.screen_size()[1]
        last_input_error: DeviceError | None = None
        for attempt in range(3):
            tree = self._dump_ui(display)
            fields = tree.by_class("EditText", max_y=int(height * 0.35))
            if not fields:
                last_input_error = DeviceError("搜索框中找不到输入框")
                time.sleep(0.8)
                continue
            self._tap_node(display, max(fields, key=lambda n: n.area))
            time.sleep(0.3)
            try:
                self._set_text(display, contact, 0, int(height * 0.35))
                last_input_error = None
                break
            except DeviceError as exc:
                last_input_error = exc
                time.sleep(0.8)
        if last_input_error is not None:
            raise last_input_error
        time.sleep(1.2)
        selected = None
        for attempt in range(4):
            tree = self._dump_ui(display)
            exact = tree.find(contact, exact=True, package=WECHAT, skip_edit_text=True)
            if not exact:
                exact = tree.find(contact, exact=True, skip_edit_text=True)
            if exact:
                selected = min(exact, key=lambda n: (n.center or (0, 99999))[1])
                break
            time.sleep(0.7)
        if selected is None:
            raise DeviceError(f"搜索不到联系人：{contact}")
        self._tap_node(display, selected)
        time.sleep(1.0)
        verified = False
        height = self.screen_size()[1]
        for attempt in range(3):
            tree = self._dump_ui(display)
            titles = []
            for node in tree.nodes:
                if node.bounds is None or node.center is None:
                    continue
                if node.center[1] > int(height * 0.18):
                    continue
                for value in node.label_values():
                    if value and norm(value) == norm(contact):
                        titles.append(node)
            top = self._top_activity(display)
            has_input = self._find_input(tree) is not None
            if titles:
                verified = True
                break
            if has_input and "ChattingUI" in top:
                # 新版微信把聊天标题画在不可无障碍读取的自定义标题栏里，
                # 但会话页和输入框仍可从无障碍树确认；搜索结果是精确匹配。
                verified = True
                break
            time.sleep(0.6)
        if not verified:
            raise DeviceError(f"打开的不是目标聊天：{contact}")

    def _find_input(self, tree: UiTree) -> UiNode | None:
        fields = tree.by_class("EditText", min_y=int(self.screen_size()[1] * 0.45))
        if fields:
            return max(fields, key=lambda n: n.area)
        return None

    def _find_send_button(self, tree: UiTree) -> UiNode | None:
        nodes = tree.find("发送", exact=True, min_y=int(self.screen_size()[1] * 0.35))
        return max(nodes, key=lambda n: (n.center or (0, 0))[1]) if nodes else None

    def _type_text(
        self, display: int, text: str, humanize: dict, min_y: int, max_y: int
    ) -> None:
        type_min = max(0.0, float(humanize.get("typeMinMs", 120)) / 1000)
        type_max = max(type_min, float(humanize.get("typeMaxMs", 320)) / 1000)
        pause_chance = max(0.0, min(1.0, float(humanize.get("pauseChance", 0.25))))
        pause_min = max(0.0, float(humanize.get("pauseMinMs", 500)) / 1000)
        pause_max = max(pause_min, float(humanize.get("pauseMaxMs", 1500)) / 1000)
        built = ""
        pos = 0
        while pos < len(text):
            size = random.randint(1, 3)
            chunk = text[pos : pos + size]
            pos += size
            built += chunk
            # ACTION_SET_TEXT replaces the whole field, so insert the cumulative
            # text in chunks.  This keeps the visible "typing in groups" effect
            # without going through a keyboard/IME.
            self._set_text(display, built, min_y, max_y)
            time.sleep(random.uniform(type_min, type_max) * len(chunk))
            if random.random() < pause_chance:
                time.sleep(random.uniform(pause_min, pause_max))
        delay_min = max(0.0, float(humanize.get("sendDelayMinMs", 500)) / 1000)
        delay_max = max(delay_min, float(humanize.get("sendDelayMaxMs", 2000)) / 1000)
        time.sleep(random.uniform(delay_min, delay_max))

    # ------------------------------------------------------------- main API
    def send_message(self, contact: str, text: str, humanize: dict) -> bool:
        with self._send_lock:
            display = self._display_id()
            self._launch_wechat(display)
            tree = self._goto_chat_list(display)
            self._open_contact(display, contact, tree)
            self._ensure_main_wechat(display, "发送前")
            time.sleep(0.4)
            height = self.screen_size()[1]
            min_y = int(height * 0.4)
            self._type_text(display, text, humanize, min_y, height)
            tree = self._dump_ui(display)
            send_button = self._find_send_button(tree)
            if send_button is None:
                # Some WeChat versions only switch the plus button to "发送"
                # after the input field has received focus.  Focus it and set
                # the text again through accessibility, still without IME.
                field = self._find_input(tree)
                if field is not None:
                    self._tap_node(display, field)
                    time.sleep(0.4)
                    self._type_text(display, text, humanize, min_y, height)
                    tree = self._dump_ui(display)
                    send_button = self._find_send_button(tree)
            if send_button is None:
                raise DeviceError(f"输入后没有出现发送按钮：{contact}")
            self._ensure_main_wechat(display, "点击发送前")
            self._tap_node(display, send_button)
            time.sleep(1.0)
            sent = False
            for attempt in range(3):
                tree = self._dump_ui(display)
                wanted = norm(text)
                for node in tree.nodes:
                    if node.class_name and "EditText" in node.class_name:
                        continue
                    for value in node.label_values():
                        if value and wanted and wanted in norm(value):
                            sent = True
                            break
                    if sent:
                        break
                if sent:
                    break
                time.sleep(0.6)
            if not sent:
                raise DeviceError(f"发送后没有在聊天中确认到回复：{contact}")
            # Leave WeChat in the background on the virtual display after the
            # reply.  While WeChat is the foreground app it may suppress its own
            # status-bar notifications, which would stop MacroDroid from
            # triggering the next auto-reply.  KEYCODE_HOME on a non-focused
            # virtual display did not reliably move away, so bring Termux to
            # the front there instead.
            try:
                result = self.shell.run(
                    f"am start --display {display} -n com.termux/.app.TermuxActivity",
                    timeout=15,
                )
                if result.returncode != 0:
                    self._keyevent(display, 3)  # KEYCODE_HOME fallback
            except Exception:
                pass
            return True


def main() -> int:
    import argparse

    parser = argparse.ArgumentParser(description="WeChat hidden-display device driver")
    parser.add_argument("contact")
    parser.add_argument("text")
    parser.add_argument("--base-dir", default=os.environ.get("WECHAT_AGENT_DIR", "/sdcard/Download/DSH-Go/WeChatAgent"))
    args = parser.parse_args()
    device = WeChatDevice(Path(args.base_dir))
    ok = device.send_message(
        args.contact,
        args.text,
        {
            "typeMinMs": 120,
            "typeMaxMs": 320,
            "pauseChance": 0.25,
            "pauseMinMs": 500,
            "pauseMaxMs": 1500,
            "sendDelayMinMs": 500,
            "sendDelayMaxMs": 2000,
        },
    )
    print("OK" if ok else "FAILED")
    return 0 if ok else 1


if __name__ == "__main__":
    raise SystemExit(main())
