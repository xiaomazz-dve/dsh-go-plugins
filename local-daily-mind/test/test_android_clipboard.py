#!/usr/bin/env python3
"""剪贴板监听 / 粘贴的原生实现检查：不启动 Android，只核对 MainActivity 的关键行为。"""

from __future__ import annotations

import re
import unittest
from pathlib import Path

REPO = Path(__file__).resolve().parents[2]
MAIN = REPO / "daily-mind-app" / "app" / "src" / "main"
MAIN_ACTIVITY = MAIN / "java" / "com" / "xiaomazz" / "dailymind" / "MainActivity.java"
MANIFEST = MAIN / "AndroidManifest.xml"


def method_body(source: str, name: str) -> str:
    """按花括号配对截取方法体；名字后面必须紧跟参数表和 `{`。"""
    match = re.search(r"\b" + re.escape(name) + r"\s*\([^)]*\)\s*\{", source)
    if match is None:
        return ""
    start = match.end() - 1
    depth = 0
    for index in range(start, len(source)):
        char = source[index]
        if char == "{":
            depth += 1
        elif char == "}":
            depth -= 1
            if depth == 0:
                return source[start : index + 1]
    return ""


class AndroidClipboardTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls.java = MAIN_ACTIVITY.read_text(encoding="utf-8")
        bridge_start = cls.java.index("private class Bridge")
        cls.bridge = cls.java[bridge_start:]

    def test_bridge_exposes_clipboard_methods(self) -> None:
        # JS 走 DailyMindAndroid 这个 JavascriptInterface，三个方法必须是 public 且带注解
        expected = {
            "getClipboardWatch": r"boolean",
            "setClipboardWatch": r"void",
            "getClipboardText": r"String",
        }
        for name, return_type in expected.items():
            pattern = (
                r"@JavascriptInterface\s+public\s+"
                + return_type
                + r"\s+"
                + name
                + r"\s*\([^)]*\)\s*\{"
            )
            self.assertRegex(self.bridge, pattern, f"Bridge 缺少 {name}")
        # 原有 Bridge 方法不能被动掉
        for name in (
            "consumeShares",
            "commitShares",
            "toast",
            "version",
            "pinShortcut",
            "retry",
            "saveFile",
        ):
            self.assertIn(name, self.bridge, f"Bridge 缺少原有方法 {name}")

    def test_watch_flag_persisted_with_default_false(self) -> None:
        self.assertRegex(self.java, r'PREF_CLIPBOARD_WATCH\s*=\s*"clipboard_watch"')
        # 读取：同一个 app 的 SharedPreferences，默认 false
        getter = method_body(self.java, "isClipboardWatchEnabled")
        self.assertIn("getSharedPreferences(PREFS, MODE_PRIVATE)", getter)
        self.assertRegex(getter, r"getBoolean\(PREF_CLIPBOARD_WATCH,\s*false\)")
        # getClipboardWatch 走持久化读取，而不是内存临时值
        watch_getter = method_body(self.java, "getClipboardWatch")
        self.assertIn("isClipboardWatchEnabled()", watch_getter)
        # 写入：false / true 都持久化
        setter = method_body(self.java, "setClipboardWatch")
        self.assertIn("getSharedPreferences(PREFS, MODE_PRIVATE)", setter)
        self.assertRegex(setter, r"putBoolean\(PREF_CLIPBOARD_WATCH,\s*false\)")
        self.assertRegex(setter, r"putBoolean\(PREF_CLIPBOARD_WATCH,\s*true\)")
        self.assertIn(".apply()", setter)

    def test_disabling_clears_state_without_touching_clipboard(self) -> None:
        setter = method_body(self.java, "setClipboardWatch")
        disabled = re.search(r"if \(!enabled\)\s*\{([\s\S]*?)\n\s*\}", setter)
        self.assertIsNotNone(disabled, "setClipboardWatch 缺少 !enabled 分支")
        branch = disabled.group(1)
        # 关闭时清掉“上次已推送”的内存态和持久化记录
        self.assertIn("remove(PREF_CLIPBOARD_LAST)", branch)
        self.assertIn("clearClipboardRuntimeState()", branch)
        self.assertIn("return;", branch)
        # 关闭分支里绝不读剪贴板、也不安排监听
        self.assertNotIn("readClipboardTextSafe", branch)
        self.assertNotIn("readClipboardTextOnMainThread", branch)
        self.assertNotIn("scheduleClipboardCheck", branch)
        self.assertNotIn("getPrimaryClip", branch)
        # 开启后才安排一次前台检查
        self.assertLess(
            setter.index("putBoolean(PREF_CLIPBOARD_WATCH, true)"),
            setter.index("scheduleClipboardCheck(CLIPBOARD_CHECK_DELAY_MS)"),
        )

    def test_url_regex_and_plain_text_guard(self) -> None:
        self.assertIn(r'Pattern.compile("https?://[^\\s]+")', self.java)
        extractor = method_body(self.java, "extractClipboardUrl")
        self.assertIn("CLIPBOARD_URL_PATTERN.matcher(text)", extractor)
        self.assertIn("matcher.find()", extractor)
        # 没有匹配（纯文本）返回空串，上层不会推给页面
        self.assertRegex(extractor, r'if \(!matcher\.find\(\)\) return "";')
        self.assertIn('url.indexOf("://")', extractor)
        self.assertRegex(extractor, r'return "";')
        # 只在有链接 + 有 http/https 时才返回
        self.assertIn("matcher.group()", extractor)
        check = method_body(self.java, "runClipboardCheck")
        self.assertIn("extractClipboardUrl(text)", check)
        self.assertIn("if (url.isEmpty()) return;", check)

    def test_clipboard_read_for_watch_is_gated_by_flag(self) -> None:
        # 未开启时 scheduleClipboardCheck 立刻返回，绝不排任务
        scheduler = method_body(self.java, "scheduleClipboardCheck")
        first_guard = scheduler.index("if (!isClipboardWatchEnabled()) return;")
        self.assertLess(first_guard, scheduler.index("Looper.myLooper()"))
        # 实际检查入口在读剪贴板之前先查开关
        check = method_body(self.java, "runClipboardCheck")
        self.assertLess(
            check.index("if (!isClipboardWatchEnabled()) return;"),
            check.index("readClipboardTextSafe()"),
        )
        # 未开启或不在前台/页面未加载/无焦点时，不读剪贴板
        self.assertIn("if (!appForeground) return;", check)
        self.assertIn("if (!appLoaded || !splashHidden || webView == null) return;", check)
        self.assertIn("if (!hasWindowFocus()) return;", check)
        # 推之前再查一次开关
        push = method_body(self.java, "pushClipboardUrl")
        self.assertIn("if (!isClipboardWatchEnabled()) return;", push)

    def test_lifecycle_triggers(self) -> None:
        resume = method_body(self.java, "onResume")
        self.assertIn("appForeground = true;", resume)
        self.assertIn("scheduleClipboardCheck(CLIPBOARD_CHECK_DELAY_MS)", resume)

        pause = method_body(self.java, "onPause")
        self.assertIn("appForeground = false;", pause)
        self.assertIn("removeCallbacks(clipboardCheckRunnable)", pause)

        focus = method_body(self.java, "onWindowFocusChanged")
        self.assertIn("super.onWindowFocusChanged(hasFocus);", focus)
        self.assertRegex(focus, r"if \(hasFocus\)\s*\{")
        self.assertIn("scheduleClipboardCheck(CLIPBOARD_CHECK_DELAY_MS)", focus)

        # 页面加载完成后也补一次（等动画揭开、页面真正就绪）
        page_finished = method_body(self.java, "onPageFinished")
        self.assertIn("scheduleClipboardCheck(CLIPBOARD_CHECK_DELAY_MS)", page_finished)
        self.assertIn("hideSplashLayer()", page_finished)

        # 检查通过 decor.postDelayed 延迟到窗口焦点稳定后再读，避免 onResume 过早
        scheduler = method_body(self.java, "scheduleClipboardCheck")
        self.assertIn("getWindow().getDecorView()", scheduler)
        self.assertIn("decor.postDelayed(clipboardCheckRunnable, delayMs)", scheduler)
        self.assertIn("decor.removeCallbacks(clipboardCheckRunnable)", scheduler)

    def test_push_contract_via_evaluate_javascript(self) -> None:
        push = method_body(self.java, "pushClipboardUrl")
        self.assertIn(
            '"window.__dmClipboard && window.__dmClipboard("', push
        )
        self.assertIn("JSONObject.quote(url)", push)
        self.assertIn("webView.evaluateJavascript(js, null)", push)
        # 只在加载好的本机页面上推
        self.assertIn("if (!appLoaded || !splashHidden || webView == null) return;", push)
        self.assertIn('current.startsWith("http://127.0.0.1:")', push)
        # 必须在主线程调用 evaluateJavascript
        self.assertIn("Looper.getMainLooper()", push)
        self.assertIn("runOnUiThread", push)

    def test_paste_reads_clipboard_on_main_thread_safely(self) -> None:
        getter = method_body(self.java, "getClipboardText")
        self.assertIn("readClipboardTextSafe()", getter)
        self.assertRegex(getter, r"catch \(Throwable")
        self.assertRegex(getter, r'return "";')

        safe = method_body(self.java, "readClipboardTextSafe")
        self.assertIn("Looper.myLooper() == Looper.getMainLooper()", safe)
        self.assertIn("runOnUiThread", safe)
        self.assertIn("CountDownLatch", safe)
        self.assertIn("latch.await(CLIPBOARD_PASTE_WAIT_MS, TimeUnit.MILLISECONDS)", safe)
        self.assertIn("InterruptedException", safe)
        self.assertIn("AtomicReference<String>", safe)

        reader = method_body(self.java, "readClipboardTextOnMainThread")
        self.assertIn("ClipboardManager", reader)
        self.assertIn("Context.CLIPBOARD_SERVICE", reader)
        self.assertIn("getPrimaryClip()", reader)
        self.assertRegex(reader, r"catch \(Throwable")
        self.assertRegex(reader, r'return "";')

        # 相关 import 齐全
        for needed in (
            "import android.content.ClipData;",
            "import android.content.ClipboardManager;",
            "import android.content.Context;",
            "import android.os.Looper;",
            "import java.util.concurrent.CountDownLatch;",
            "import java.util.concurrent.atomic.AtomicReference;",
            "import java.util.regex.Pattern;",
            "import java.util.regex.Matcher;",
        ):
            self.assertIn(needed, self.java)

    def test_no_service_or_notification_added(self) -> None:
        # 前台监听只用生命周期回调，不引入 Service / 通知 / 常驻进程
        for forbidden in (
            "startService",
            "startForegroundService",
            "NotificationManager",
            "NotificationCompat",
            "FOREGROUND_SERVICE",
        ):
            self.assertNotIn(forbidden, self.java, f"不应引入 {forbidden}")

        manifest = MANIFEST.read_text(encoding="utf-8")
        self.assertNotIn("FOREGROUND_SERVICE", manifest)
        self.assertNotIn("CLIPBOARD", manifest.upper())
        self.assertNotIn("<service", manifest)

        # 剪贴板相关方法里不碰 WorkManager / TickWorker
        for name in (
            "scheduleClipboardCheck",
            "runClipboardCheck",
            "pushClipboardUrl",
            "readClipboardTextSafe",
            "readClipboardTextOnMainThread",
        ):
            body = method_body(self.java, name)
            self.assertNotIn("WorkManager", body)
            self.assertNotIn("TickWorker", body)


if __name__ == "__main__":
    unittest.main()
