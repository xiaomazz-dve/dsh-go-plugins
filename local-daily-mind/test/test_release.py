#!/usr/bin/env python3
"""阶段 7 发布前配置检查：离线运行，不联网、不调用模型、不安装 APK。"""

from __future__ import annotations

import os
import sys
import unittest
import xml.etree.ElementTree as ET
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
APP_ROOT = ROOT / "daily-mind-app"
APP = APP_ROOT / "app"
ANDROID = "http://schemas.android.com/apk/res/android"
BACKEND = ROOT / "local-daily-mind" / "backend"


def _text(path: Path) -> str:
    return path.read_text(encoding="utf-8")


class ReleaseConfigurationTest(unittest.TestCase):
    def setUp(self) -> None:
        if str(BACKEND) not in sys.path:
            sys.path.insert(0, str(BACKEND))

    def test_manifest_cleartext_is_loopback_only(self) -> None:
        tree = ET.parse(APP / "src/main/AndroidManifest.xml")
        app = tree.getroot().find("application")
        self.assertIsNotNone(app)
        self.assertEqual(app.get(f"{{{ANDROID}}}usesCleartextTraffic"), "false")
        self.assertEqual(app.get(f"{{{ANDROID}}}networkSecurityConfig"), "@xml/network_security_config")
        self.assertEqual(app.get(f"{{{ANDROID}}}allowBackup"), "false")

        net_tree = ET.parse(APP / "src/main/res/xml/network_security_config.xml")
        base = net_tree.getroot().find("base-config")
        self.assertIsNotNone(base)
        self.assertEqual(base.get("cleartextTrafficPermitted"), "false")
        domains = [
            (domain.text or "").strip()
            for config in net_tree.getroot().findall("domain-config")
            if config.get("cleartextTrafficPermitted") == "true"
            for domain in config.findall("domain")
        ]
        self.assertEqual(sorted(domains), ["127.0.0.1", "localhost"])

    def test_manifest_permissions_do_not_include_removed_features(self) -> None:
        root = ET.parse(APP / "src/main/AndroidManifest.xml").getroot()
        permissions = {
            item.get(f"{{{ANDROID}}}name")
            for item in root.findall("uses-permission")
        }
        self.assertIn("android.permission.INTERNET", permissions)
        self.assertIn("android.permission.MANAGE_EXTERNAL_STORAGE", permissions)
        self.assertIn("android.permission.READ_EXTERNAL_STORAGE", permissions)
        for forbidden in (
            "android.permission.RECORD_AUDIO",
            "android.permission.CAMERA",
            "android.permission.ACCESS_FINE_LOCATION",
            "android.permission.ACCESS_COARSE_LOCATION",
            "android.permission.POST_NOTIFICATIONS",
            "android.permission.READ_CONTACTS",
            "android.permission.READ_SMS",
            "android.permission.READ_PHONE_STATE",
        ):
            self.assertNotIn(forbidden, permissions)

    def test_app_name_and_version_are_current(self) -> None:
        strings = _text(APP / "src/main/res/values/strings.xml")
        self.assertIn("今日大脑", strings)
        gradle = _text(APP / "build.gradle.kts")
        self.assertIn('versionName = "2.0.2"', gradle)
        self.assertIn("versionCode = 7", gradle)
        self.assertIn("DAILYMIND_RELEASE_KEYSTORE", gradle)
        self.assertIn("signingConfigs", gradle)
        self.assertNotIn("storePassword = \"", gradle)

    def test_bridge_version_reads_installed_package(self) -> None:
        source = _text(APP / "src/main/java/com/xiaomazz/dailymind/MainActivity.java")
        self.assertIn("getPackageInfo", source)
        self.assertNotIn('return "2.0";', source)

    def test_release_workflow_builds_and_verifies_signed_apk(self) -> None:
        workflow = _text(ROOT / ".github/workflows/release-apk.yml")
        self.assertIn("assembleRelease", workflow)
        self.assertIn("scripts/verify_apk.py", workflow)
        self.assertIn("make test", workflow)
        for secret in (
            "DAILYMIND_KEYSTORE_BASE64",
            "DAILYMIND_KEYSTORE_PASSWORD",
            "DAILYMIND_KEY_ALIAS",
            "DAILYMIND_KEY_PASSWORD",
        ):
            self.assertIn(f"secrets.{secret}", workflow)
        self.assertNotIn("assembleDebug", workflow)

    def test_release_docs_cover_required_topics(self) -> None:
        privacy = _text(APP_ROOT / "docs/privacy-policy.md")
        for needle in ("得到大脑", "Android Keystore", "所有文件访问", "AI", "卸载"):
            self.assertIn(needle, privacy)
        notices = _text(APP_ROOT / "docs/third-party-notices.md")
        for needle in ("Chaquopy", "CPython", "AndroidX", "WorkManager"):
            self.assertIn(needle, notices)
        notes = _text(APP_ROOT / "docs/release-notes.md")
        for needle in ("2.0.2", "versionCode 7", "卸载", "调试", "arm64-v8a"):
            self.assertIn(needle, notes)
        readme = _text(APP_ROOT / "README.md")
        for needle in ("今日大脑", "Chaquopy", "2.0.2", "release-apk.yml", "不需要 DSH Go"):
            self.assertIn(needle, readme)
        guide = _text(ROOT / "local-daily-mind/backend/app/docs/usage-guide.md")
        self.assertIn("隐私政策", guide)

    def test_privacy_notice_matches_current_permissions_and_flows(self) -> None:
        import personalize

        notice = personalize.privacy_notice({})
        text = " ".join(
            [notice["summary"], notice["local"]]
            + [item["feature"] + " " + item["data"] for item in notice["sent"]]
            + notice["neverSent"]
            + [item["name"] + " " + item["purpose"] for item in notice["permissions"]]
        )
        self.assertNotIn("麦克风", text)
        self.assertNotIn("通知", text)
        self.assertIn("得到大脑采集", text)
        self.assertIn("得到大脑 API Key", text)
        names = [item["name"] for item in notice["permissions"]]
        self.assertIn("网络", names)
        self.assertIn("所有文件访问", names)
        self.assertIn("后台任务", names)

    def test_no_signing_keystore_in_repository(self) -> None:
        forbidden_suffixes = (".jks", ".keystore", ".p12")
        forbidden_names = {"keystore.properties", "release-signing.properties", ".keystore.pass"}
        found: list[str] = []
        for base, dirs, files in os.walk(ROOT):
            dirs[:] = [d for d in dirs if d not in {".git", "build", ".gradle", "node_modules"}]
            for name in files:
                if name.endswith(forbidden_suffixes) or name in forbidden_names or name.endswith(".keystore.pass"):
                    found.append(str(Path(base, name).relative_to(ROOT)))
        self.assertEqual(found, [], f"keystore files must not be committed: {found}")


if __name__ == "__main__":
    unittest.main()
