#!/usr/bin/env python3
"""开场动画资源检查：不启动 WebView，只核对关键步骤、跳过入口和文字。"""

from __future__ import annotations

import unittest
from pathlib import Path

REPO = Path(__file__).resolve().parents[2]
SPLASH = REPO / "daily-mind-app" / "app" / "src" / "main" / "assets" / "splash.html"
MAIN_ACTIVITY = (
    REPO / "daily-mind-app" / "app" / "src" / "main" / "java" / "com" / "xiaomazz" / "dailymind" / "MainActivity.java"
)


class SplashAssetTest(unittest.TestCase):
    def test_splash_has_four_steps_and_text(self) -> None:
        html = SPLASH.read_text(encoding="utf-8")

        self.assertIn("今日大脑", html)
        self.assertIn("把今天看到的，收成一页", html)
        # 圆环 → 书页 → 中线 → 大脑轮廓 → 纹路 → 底部文字
        for name in ("ringDraw", "bookDraw", "spineDraw", "brainDraw", "gyrusDraw", "titleIn", "taglineIn"):
            self.assertIn(name, html)
        # 只用描线：每个描线元素用 pathLength=1 归一化 dashed 动画
        self.assertGreaterEqual(html.count('pathLength="1"'), 10)
        # 总时长约 2 秒
        self.assertIn("2000ms", html)
        self.assertIn("setTimeout(finish, 2000)", html)
        # 点一下跳过 + 通知原生
        self.assertIn("document.addEventListener('click', finish", html)
        self.assertIn("splashDone", html)
        # 减弱动效直接停在最后一帧
        self.assertIn("prefers-reduced-motion", html)
        # 不加弹跳 / 闪光
        self.assertNotIn("radial-gradient", html)
        self.assertNotIn("box-shadow", html)

    def test_native_waits_for_splash_then_loads_app(self) -> None:
        java = MAIN_ACTIVITY.read_text(encoding="utf-8")

        self.assertIn('webView.loadUrl("file:///android_asset/splash.html")', java)
        self.assertIn("public void splashDone()", java)
        self.assertIn("navigateAfterSplash()", java)
        # 后台已就绪但动画没结束时不能跳过最后一帧
        self.assertIn("if (!splashDone) return;", java)
        # 应用真正加载完成后才允许 onNewIntent 直接刷新
        self.assertIn("if (appLoaded && backendReady", java)


if __name__ == "__main__":
    unittest.main()
