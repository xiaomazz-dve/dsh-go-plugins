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
    def test_splash_uses_video_and_last_frame(self) -> None:
        html = SPLASH.read_text(encoding="utf-8")

        # 用户提供的开场动画视频 + 停留用的最后一帧
        self.assertIn('src="splash.mp4"', html)
        self.assertIn('src="splash-last.jpg"', html)
        self.assertTrue((SPLASH.parent / "splash.mp4").is_file())
        self.assertTrue((SPLASH.parent / "splash-last.jpg").is_file())
        self.assertGreater((SPLASH.parent / "splash.mp4").stat().st_size, 1000)

        # 视频占满全屏，静音自动播放，播放完停在最后一帧
        self.assertIn("autoplay", html)
        self.assertIn("muted", html)
        self.assertIn("playsinline", html)
        self.assertIn("object-fit: cover", html)
        self.assertIn("addEventListener('ended', finish", html)
        self.assertIn("video.pause()", html)
        self.assertIn("classList.add('done')", html)
        # 点一下跳过 + 通知原生
        self.assertIn("addEventListener('click', finish", html)
        self.assertIn("splashDone", html)
        # 视频异常时兜底，不会卡死启动页
        self.assertIn("setTimeout(finish, 3200)", html)
        self.assertIn("addEventListener('error', finish", html)
        # 减弱动效直接停在最后一帧
        self.assertIn("prefers-reduced-motion", html)

    def test_native_waits_for_splash_then_loads_app(self) -> None:
        java = MAIN_ACTIVITY.read_text(encoding="utf-8")

        self.assertIn('webView.loadUrl("file:///android_asset/splash.html")', java)
        self.assertIn("public void splashDone()", java)
        self.assertIn("navigateAfterSplash()", java)
        # 后台已就绪但动画没结束时不能跳过最后一帧
        self.assertIn("if (!splashDone) return;", java)
        # 应用真正加载完成后才允许 onNewIntent 直接刷新
        self.assertIn("if (appLoaded && backendReady", java)
        # 允许无声本地视频自动播放
        self.assertIn("setMediaPlaybackRequiresUserGesture(false)", java)


if __name__ == "__main__":
    unittest.main()
