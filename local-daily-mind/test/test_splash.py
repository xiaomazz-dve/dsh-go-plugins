#!/usr/bin/env python3
"""开场动画资源与原生启动流程检查：不启动 Android，只核对关键行为。"""

from __future__ import annotations

import unittest
from pathlib import Path

REPO = Path(__file__).resolve().parents[2]
MAIN = REPO / "daily-mind-app" / "app" / "src" / "main"
MAIN_ACTIVITY = MAIN / "java" / "com" / "xiaomazz" / "dailymind" / "MainActivity.java"


class SplashTest(unittest.TestCase):
    def test_splash_video_and_last_frame_resources(self) -> None:
        video = MAIN / "res" / "raw" / "splash.mp4"
        last = MAIN / "res" / "drawable-nodpi" / "splash_last.jpg"
        self.assertTrue(video.is_file())
        self.assertTrue(last.is_file())
        self.assertGreater(video.stat().st_size, 1000)
        self.assertGreater(last.stat().st_size, 1000)
        # 不再用 WebView 里的 HTML 视频/旧 SVG 动画
        self.assertFalse((MAIN / "assets" / "splash.html").exists())
        self.assertFalse((MAIN / "assets" / "splash.mp4").exists())

    def test_native_splash_behavior(self) -> None:
        java = MAIN_ACTIVITY.read_text(encoding="utf-8")

        # 原生 TextureView + MediaPlayer 播放（不用 SurfaceView 的 VideoView，避免被 WebView 盖住）
        self.assertIn("new TextureView(this)", java)
        self.assertIn('R.raw.splash', java)
        self.assertIn("MediaPlayer.create(this, R.raw.splash)", java)
        self.assertIn("setOnCompletionListener", java)
        self.assertIn("setOnErrorListener", java)
        self.assertNotIn("new VideoView(this)", java)
        # 播完/点掉/出错都停在最后一帧
        self.assertIn("R.drawable.splash_last", java)
        self.assertIn("finishSplash()", java)
        self.assertIn("showSplashLastFrame()", java)
        # 点一下跳过
        self.assertIn("setOnClickListener", java)
        # 后台没加载完就停在最后一帧，等动画结束后再进入应用
        self.assertIn("navigateAfterSplash()", java)
        self.assertIn("if (!splashDone) return;", java)
        # 应用页面画完才揭开最后一帧
        self.assertIn("onPageFinished", java)
        self.assertIn("hideSplashLayer()", java)
        # 减弱动效时直接停在最后一帧
        self.assertIn("ANIMATOR_DURATION_SCALE", java)
        # WebView 不再自带开场 HTML
        self.assertNotIn("splash.html", java)


if __name__ == "__main__":
    unittest.main()
