#!/usr/bin/env python3
"""采集功能升级的离线测试：适配器环境检查、教程路由、链接设置与导出文件来源识别。"""

from __future__ import annotations

import base64
import importlib
import io
import json
import os
import subprocess
import sys
import tempfile
import unittest
import urllib.error
import urllib.request
import zipfile
from pathlib import Path
from unittest import mock

BACKEND = Path(__file__).resolve().parents[1] / "backend"
if str(BACKEND) not in sys.path:
    sys.path.insert(0, str(BACKEND))

from adapters import dedao, deepseek, dsh, grok  # noqa: E402


class AdapterEnvironmentTest(unittest.TestCase):
    def setUp(self) -> None:
        # 这一组测试覆盖旧 getnote CLI 回退路径：强制「没有 API Key、非独立版」。
        self._patch_resolve = mock.patch.object(
            dedao.getnote_api, "resolve_api_key", return_value=""
        )
        self._patch_standalone = mock.patch.object(
            dedao.getnote_api, "is_standalone_mode", return_value=False
        )
        self._patch_resolve.start()
        self._patch_standalone.start()

    def tearDown(self) -> None:
        self._patch_resolve.stop()
        self._patch_standalone.stop()

    def test_meta_declares_standalone_healthcheck(self) -> None:
        modules = {"dsh": dsh, "dedao": dedao, "deepseek": deepseek, "grok": grok}
        expected = {
            "dsh": ["dsh_sessions_dir"],
            "dedao": ["dedao_api_key"],
            "deepseek": ["vdisplay", "wxui"],
            "grok": ["vdisplay", "wxui", "vpn"],
        }
        expected_types = {
            "dsh": ("work_agent", "", "local_directory"),
            "dedao": ("knowledge_base", "", "official_api"),
            "deepseek": ("ai_chat", "", "virtual_screen_a11y"),
            "grok": ("ai_chat", "AI 聊天软件（海外）", "virtual_screen_vpn"),
        }
        for name, requires in expected.items():
            module = modules[name]
            standalone = module.META.get("standalone")
            self.assertIsInstance(standalone, dict, name)
            self.assertFalse(standalone["builtin"], name)
            self.assertEqual(standalone["requires"], requires, name)
            self.assertEqual(standalone["tutorial"], f"tutorials/{name}.md", name)
            self.assertEqual(standalone["healthcheck"], "check_environment", name)
            self.assertTrue(callable(module.check_environment), name)
            category, custom, config_type = expected_types[name]
            self.assertEqual(standalone["softwareCategory"], category, name)
            self.assertEqual(standalone.get("softwareTypeCustom", ""), custom, name)
            self.assertEqual(standalone["configType"], config_type, name)
            self.assertTrue(standalone["dependencySummary"], name)
            # 用户可见文案不出现特定 VPN 品牌名
            self.assertNotIn("闪电猫", str(module.META), name)

    def test_dsh_check_environment_missing_and_ok(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            missing_root = Path(tmp) / "no-sessions"
            with mock.patch.object(dsh, "SESSIONS_ROOT", missing_root):
                res = dsh.check_environment()
            self.assertFalse(res["ok"])
            self.assertEqual(res["missing"], [f"未找到本机目录 {missing_root}"])
            self.assertEqual(res["softwareCategory"], "work_agent")
            self.assertEqual(res["softwareTypeLabel"], "工作类 Agent")
            self.assertEqual(res["configType"], "local_directory")
            self.assertEqual(res["configTypeLabel"], "本机目录直读")
            self.assertIn("DSH Go 对话（工作类 Agent）", res["message"])
            self.assertIn("本机目录直读", res["message"])
            self.assertTrue(res["message"])

            sessions = Path(tmp) / "sessions"
            sessions.mkdir()
            with mock.patch.object(dsh, "SESSIONS_ROOT", sessions):
                res = dsh.check_environment()
            self.assertTrue(res["ok"])
            self.assertEqual(res["missing"], [])
            self.assertTrue(res["version_ok"])

    def test_dedao_check_environment_with_mocked_cli(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            exe = Path(tmp) / "getnote"
            exe.write_text("#!/bin/sh\n", encoding="utf-8")
            exe.chmod(0o755)
            ok_proc = subprocess.CompletedProcess(
                [str(exe), "--version"], 0, "getnote 1.2.3\n", ""
            )
            with mock.patch.object(dedao.shutil, "which", return_value=str(exe)):
                with mock.patch.object(
                    dedao.subprocess, "run", return_value=ok_proc
                ) as fake_run:
                    res = dedao.check_environment({}, {"linkImport": {"getnotePath": ""}})
            self.assertTrue(res["ok"])
            self.assertTrue(res["version_ok"])
            self.assertIn("1.2.3", res["message"])
            self.assertEqual(res["softwareTypeLabel"], "知识笔记库")
            self.assertEqual(res["configTypeLabel"], "官方 API / Token")
            self.assertIn("得到大脑（知识笔记库）", res["message"])
            self.assertIn("官方 API / Token", res["message"])
            self.assertEqual(fake_run.call_args[0][0], [str(exe), "--version"])
            self.assertEqual(fake_run.call_args[1].get("timeout"), 5)

            # 配置的路径优先，即使 PATH 里没有 getnote
            with mock.patch.object(dedao.shutil, "which", return_value=""):
                with mock.patch.object(dedao.subprocess, "run", return_value=ok_proc):
                    res_configured = dedao.check_environment(
                        {}, {"linkImport": {"getnotePath": str(exe)}}
                    )
            self.assertTrue(res_configured["ok"])

            # 找不到 CLI
            with mock.patch.object(dedao.shutil, "which", return_value=""):
                with mock.patch.object(dedao.os.path, "isfile", return_value=False):
                    res_missing = dedao.check_environment({}, {})
            self.assertFalse(res_missing["ok"])
            self.assertEqual(res_missing["missing"], ["未找到可用的 getnote 命令行"])
            self.assertTrue(res_missing["version_ok"])
            self.assertIn("得到大脑（知识笔记库）", res_missing["message"])

            # CLI 在但 --version 失败
            bad_proc = subprocess.CompletedProcess([], 2, "", "boom")
            with mock.patch.object(dedao.shutil, "which", return_value=str(exe)):
                with mock.patch.object(dedao.subprocess, "run", return_value=bad_proc):
                    res_version = dedao.check_environment({}, {})
            self.assertFalse(res_version["ok"])
            self.assertFalse(res_version["version_ok"])
            self.assertEqual(res_version["missing"], [])
            self.assertIn("得到大脑（知识笔记库）", res_version["message"])
            self.assertIn("官方 API / Token", res_version["message"])

    def test_deepseek_and_grok_check_environment(self) -> None:
        def which_none(name):
            return None

        with mock.patch.dict(
            os.environ, {"DAILY_MIND_VDISPLAY": "", "DAILY_MIND_WXUI_JAR": ""}
        ):
            with mock.patch.object(deepseek.shutil, "which", side_effect=which_none):
                with mock.patch.object(deepseek.os.path, "isfile", return_value=False):
                    missing = deepseek.check_environment({}, {})
            self.assertFalse(missing["ok"])
            self.assertIn("vdisplay（虚拟屏工具）", missing["missing"])
            self.assertIn("wxui.jar（无障碍读屏组件）", missing["missing"])
            self.assertIn("无障碍", missing["message"])
            self.assertEqual(missing["softwareTypeLabel"], "AI 聊天软件")
            self.assertEqual(missing["configTypeLabel"], "虚拟屏 + 无障碍读屏")
            self.assertIn("DeepSeek（AI 聊天软件）", missing["message"])
            self.assertIn("虚拟屏 + 无障碍读屏", missing["message"])

            present = lambda path: path in (  # noqa: E731
                "/data/local/tmp/vdisplay",
                "/data/local/tmp/wxui.jar",
            )
            with mock.patch.object(deepseek.shutil, "which", side_effect=which_none):
                with mock.patch.object(
                    deepseek.os.path, "isfile", side_effect=present
                ):
                    with mock.patch.object(deepseek.os, "access", return_value=True):
                        ok_res = deepseek.check_environment({}, {})
            self.assertTrue(ok_res["ok"])
            self.assertEqual(ok_res["missing"], [])
            self.assertIn("无障碍", ok_res["message"])

            # Grok：工具在就算可用，但 VPN 仍需手动开启并在 missing/message 中提示
            with mock.patch.object(grok.shutil, "which", side_effect=which_none):
                with mock.patch.object(grok.os.path, "isfile", side_effect=present):
                    with mock.patch.object(grok.os, "access", return_value=True):
                        grok_ok = grok.check_environment({}, {})
            self.assertTrue(grok_ok["ok"])
            self.assertIn("VPN（需手动开启）", grok_ok["missing"])
            self.assertNotIn("闪电猫", grok_ok["message"])
            self.assertIn("VPN", grok_ok["message"])
            self.assertEqual(grok_ok["softwareTypeLabel"], "AI 聊天软件（海外）")
            self.assertEqual(grok_ok["configTypeLabel"], "虚拟屏读屏 + VPN")
            self.assertIn("Grok（AI 聊天软件（海外））", grok_ok["message"])
            self.assertIn("虚拟屏读屏 + VPN", grok_ok["message"])

            with mock.patch.object(grok.shutil, "which", side_effect=which_none):
                with mock.patch.object(grok.os.path, "isfile", return_value=False):
                    grok_missing = grok.check_environment({}, {})
            self.assertFalse(grok_missing["ok"])
            self.assertIn("vdisplay（虚拟屏工具）", grok_missing["missing"])
            self.assertIn("VPN（需手动开启）", grok_missing["missing"])

            # 坏数据/异常也不能抛
            with mock.patch.object(
                grok.os.path, "isfile", side_effect=RuntimeError("boom")
            ):
                broke = grok.check_environment({}, {"vdisplayPath": "/x"})
            self.assertFalse(broke["ok"])
            self.assertTrue(broke["message"])

    def test_dedao_fetch_by_url_uses_getnote_without_shell(self) -> None:
        self.assertTrue(dedao.is_dedao_url("https://www.dedao.cn/note/abc123"))
        self.assertFalse(dedao.is_dedao_url("https://example.com/note/abc123"))
        self.assertEqual(dedao.extract_note_id("https://www.dedao.cn/note/abc123"), "abc123")
        self.assertEqual(dedao.extract_note_id("https://www.dedao.cn/n?note_id=xyz789"), "xyz789")
        payload = {
            "success": True,
            "data": {
                "note": {
                    "note_id": "abc123",
                    "display_title": "笔记标题",
                    "content": "这是一段得到大脑笔记正文，长度足够用于测试。",
                    "web_page": {"url": "https://www.dedao.cn/note/abc123"},
                }
            },
        }
        proc = subprocess.CompletedProcess(
            [], 0, json.dumps(payload, ensure_ascii=False), ""
        )
        with mock.patch.object(dedao, "_getnote_exe", return_value="/usr/bin/getnote"):
            with mock.patch.object(
                dedao.subprocess, "run", return_value=proc
            ) as fake_run:
                res = dedao.fetch_by_url("https://www.dedao.cn/note/abc123", {})
        self.assertTrue(res["ok"])
        self.assertEqual(res["title"], "笔记标题")
        self.assertIn("正文", res["text"])
        self.assertEqual(res["noteId"], "abc123")
        self.assertEqual(
            fake_run.call_args[0][0],
            ["/usr/bin/getnote", "note", "abc123", "-o", "json"],
        )
        self.assertNotIn("shell", fake_run.call_args[1])

        with mock.patch.object(dedao, "_getnote_exe", return_value="/usr/bin/getnote"):
            with mock.patch.object(
                dedao.subprocess, "run", side_effect=TimeoutError("timeout")
            ):
                bad = dedao.fetch_by_url("https://www.dedao.cn/note/abc123", {})
        self.assertFalse(bad["ok"])
        self.assertTrue(bad["error"])
        no_id = dedao.fetch_by_url("https://www.dedao.cn/share/abcdef", {})
        self.assertFalse(no_id["ok"])
        self.assertTrue(no_id["error"])


class CollectionUpgradeTest(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory()
        root = Path(self.tmp.name)
        self.env = mock.patch.dict(
            os.environ,
            {
                "DAILY_MIND_DIR": self.tmp.name,
                "DAILY_MIND_SECRET_PATH": str(root / "model-secret.json"),
                "DAILY_MIND_STANDALONE": "0",
            },
        )
        self.env.start()
        if str(BACKEND) not in sys.path:
            sys.path.insert(0, str(BACKEND))
        import daily_mind

        self.dm = importlib.reload(daily_mind)
        self.cfg = self.dm.load_config()
        self.dm._ADAPTER_HEALTH_CACHE.clear()

    def tearDown(self) -> None:
        self.env.stop()
        self.tmp.cleanup()

    def _request(self, server, path, method="GET", body=None):
        url = f"http://127.0.0.1:{server.server_address[1]}{path}"
        data = None
        headers = {}
        if body is not None:
            data = json.dumps(body, ensure_ascii=False).encode("utf-8")
            headers["Content-Type"] = "application/json"
        req = urllib.request.Request(url, data=data, headers=headers, method=method)
        try:
            with urllib.request.urlopen(req, timeout=10) as resp:
                return resp.status, json.loads(resp.read().decode("utf-8"))
        except urllib.error.HTTPError as exc:
            try:
                payload = json.loads(exc.read().decode("utf-8"))
            except Exception:  # noqa: BLE001
                payload = {}
            return exc.code, payload

    def test_standalone_availability_uses_healthcheck_and_catalog_exposes_standalone(self) -> None:
        dm = self.dm
        dm.save_source_payload({"type": "dsh", "name": "DSH Go 对话"})
        health_calls = []

        def fake_health(name, cfg=None, force=False):
            health_calls.append(name)
            if name == "dsh":
                return {
                    "ok": True,
                    "missing": [],
                    "version_ok": True,
                    "message": "已找到 DSH Go 会话目录（/root/.dsh/sessions）",
                }
            if name == "dedao":
                return {
                    "ok": False,
                    "missing": ["getnote 命令行"],
                    "version_ok": False,
                    "message": "没有找到 getnote",
                }
            return {"ok": True, "missing": [], "version_ok": True, "message": "ok"}

        with mock.patch.object(dm, "STANDALONE", True), mock.patch.object(
            dm, "_adapter_health", side_effect=fake_health
        ):
            catalog = dm.adapter_catalog()
            payload = dm.build_sources_payload()

        by_type = {item["type"]: item for item in catalog}
        self.assertFalse(by_type["dsh"]["standalone"]["builtin"])
        self.assertEqual(by_type["dsh"]["standalone"]["requires"], ["dsh_sessions_dir"])
        self.assertEqual(
            by_type["grok"]["standalone"]["requires"], ["vdisplay", "wxui", "vpn"]
        )
        self.assertTrue(by_type["dsh"]["available"])
        self.assertEqual(by_type["dsh"]["unavailableReason"], "")
        self.assertFalse(by_type["dedao"]["available"])
        self.assertTrue(by_type["dedao"]["unavailableReason"].startswith("需自建："))
        self.assertIn("没有找到 getnote", by_type["dedao"]["unavailableReason"])
        self.assertEqual(
            by_type["dsh"]["standalone"]["softwareTypeLabel"], "工作类 Agent"
        )
        self.assertEqual(
            by_type["dsh"]["standalone"]["configTypeLabel"], "本机目录直读"
        )
        self.assertEqual(
            by_type["dedao"]["standalone"]["softwareTypeLabel"], "知识笔记库"
        )
        self.assertEqual(
            by_type["dedao"]["standalone"]["configTypeLabel"], "官方 API / Token"
        )
        self.assertEqual(
            by_type["deepseek"]["standalone"]["softwareTypeLabel"], "AI 聊天软件"
        )
        self.assertEqual(
            by_type["deepseek"]["standalone"]["configTypeLabel"],
            "虚拟屏 + 无障碍读屏",
        )
        self.assertEqual(
            by_type["grok"]["standalone"]["softwareTypeLabel"],
            "AI 聊天软件（海外）",
        )
        self.assertEqual(
            by_type["grok"]["standalone"]["configTypeLabel"],
            "虚拟屏读屏 + VPN",
        )
        for name in ("dsh", "dedao", "deepseek", "grok"):
            self.assertTrue(by_type[name]["standalone"]["dependencySummary"], name)
        self.assertTrue(payload["standalone"])
        self.assertEqual(payload["sources"][0]["type"], "dsh")
        self.assertEqual(
            payload["sources"][0]["meta"]["standalone"]["requires"],
            ["dsh_sessions_dir"],
        )
        self.assertGreaterEqual(len(health_calls), 4)

        # 非独立模式保持原行为：不检查环境
        with mock.patch.object(dm, "STANDALONE", False), mock.patch.object(
            dm, "_adapter_health", side_effect=AssertionError("不应检查环境")
        ):
            self.assertEqual(dm._adapter_available("dedao", self.cfg), (True, ""))

    def test_source_check_uses_camel_case_and_bypasses_cache(self) -> None:
        dm = self.dm
        calls = []

        def fake_health(name, cfg=None, force=False):
            calls.append((name, force))
            return {
                "ok": True,
                "missing": [],
                "version_ok": True,
                "message": "已找到",
            }

        with mock.patch.object(dm, "_adapter_health", side_effect=fake_health):
            res = dm.check_source_environment({"type": "deepseek"}, self.cfg)
            res_dedao = dm.check_source_environment({"type": "dedao"}, self.cfg)

        self.assertEqual(
            set(res.keys()),
            {
                "ok", "type", "available", "missing", "versionOk", "message",
                "softwareCategory", "softwareTypeCustom", "softwareTypeLabel",
                "configType", "configTypeLabel", "dependencySummary",
            },
        )
        self.assertTrue(res["ok"])
        self.assertEqual(res["type"], "deepseek")
        self.assertTrue(res["available"])
        self.assertIs(res["versionOk"], True)
        self.assertEqual(res["missing"], [])
        self.assertEqual(res["softwareTypeLabel"], "AI 聊天软件")
        self.assertEqual(res["configTypeLabel"], "虚拟屏 + 无障碍读屏")
        self.assertEqual(res_dedao["type"], "dedao")
        self.assertEqual(res_dedao["softwareTypeLabel"], "知识笔记库")
        self.assertEqual(res_dedao["configTypeLabel"], "官方 API / Token")
        # 每次都强制刷新，不受缓存影响
        self.assertEqual([item[1] for item in calls], [True, True])

        unknown = dm.check_source_environment({"type": "weibo"}, self.cfg)
        self.assertFalse(unknown["ok"])
        self.assertEqual(unknown["type"], "weibo")
        self.assertFalse(unknown["available"])
        self.assertEqual(unknown["missing"], ["未知来源"])
        self.assertTrue(unknown["message"])

        # 已知来源但环境不满足：ok/available 都是 false，missing/message 说明缺什么
        with mock.patch.object(
            dm,
            "_adapter_health",
            return_value={
                "ok": False,
                "missing": ["vdisplay（虚拟屏工具）"],
                "version_ok": False,
                "message": "缺少 vdisplay（虚拟屏工具）",
            },
        ):
            unavailable = dm.check_source_environment({"type": "deepseek"}, self.cfg)
        self.assertFalse(unavailable["ok"])
        self.assertFalse(unavailable["available"])
        self.assertFalse(unavailable["versionOk"])
        self.assertEqual(unavailable["missing"], ["vdisplay（虚拟屏工具）"])
        self.assertIn("vdisplay", unavailable["message"])

    def test_software_type_custom_override_and_save(self) -> None:
        dm = self.dm
        dm.save_source_payload({"type": "dsh", "name": "DSH Go 对话"})
        health = {"ok": True, "missing": [], "version_ok": True, "message": "已就绪"}
        with mock.patch.object(dm, "STANDALONE", True), mock.patch.object(
            dm, "_adapter_health", return_value=health
        ):
            dm.save_source_payload({"id": "dsh", "softwareTypeCustom": " 我的工作助手 "})
            payload = dm.build_sources_payload()
            chk = dm.check_source_environment({"type": "dsh"}, dm.load_config())
        entry = payload["sources"][0]
        self.assertEqual(
            entry["meta"]["standalone"]["softwareTypeCustom"], "我的工作助手"
        )
        self.assertEqual(
            entry["meta"]["standalone"]["softwareTypeLabel"], "我的工作助手"
        )
        self.assertEqual(
            entry["meta"]["standalone"]["configTypeLabel"], "本机目录直读"
        )
        self.assertEqual(chk["softwareTypeLabel"], "我的工作助手")

        # 清空自定义 → 回到固定统称
        dm.save_source_payload({"id": "dsh", "softwareTypeCustom": ""})
        with mock.patch.object(dm, "STANDALONE", True), mock.patch.object(
            dm, "_adapter_health", return_value=health
        ):
            payload_reset = dm.build_sources_payload()
        self.assertEqual(
            payload_reset["sources"][0]["meta"]["standalone"]["softwareTypeLabel"],
            "工作类 Agent",
        )
        with self.assertRaises(ValueError):
            dm.save_source_payload({"id": "dsh", "softwareTypeCustom": "x" * 25})

    def test_user_visible_copy_has_no_branded_vpn(self) -> None:
        root = BACKEND.parent
        texts = []
        for path in sorted((BACKEND / "app" / "tutorials").glob("*.md")):
            texts.append((path.name, path.read_text(encoding="utf-8")))
        for rel in ("README.md", "lib/index.js"):
            path = root / rel
            if path.is_file():
                texts.append((rel, path.read_text(encoding="utf-8")))
        for name, text in texts:
            self.assertNotIn("闪电猫", text, name)

    def test_import_preview_detects_source_and_reports_stats(self) -> None:
        dm = self.dm
        cfg = self.cfg
        res = dm.import_preview("DeepSeek 导出的对话：帮我写一个计划", "grok", cfg)
        self.assertTrue(res["ok"])
        self.assertEqual(res["detectedSource"], "deepseek")
        self.assertEqual(res["requestedSource"], "grok")
        self.assertEqual(res["source"], "deepseek")
        self.assertEqual(res["label"], "DeepSeek")
        self.assertEqual(
            res["stats"], {"new": 1, "dup": 0, "failed": 0, "total": 1}
        )
        self.assertEqual(res["items"][0]["source"], "deepseek")
        self.assertIn("DeepSeek", res["items"][0]["tags"])

        res_grok = dm.import_preview(
            "prod-grok-backend 导出的记录：hello", "deepseek", cfg
        )
        self.assertEqual(res_grok["detectedSource"], "grok")
        self.assertEqual(res_grok["source"], "grok")
        self.assertEqual(res_grok["label"], "Grok")

        # 两边品牌都出现时不敢猜，沿用用户选择的来源
        ambiguous = dm.import_preview("对比 DeepSeek 和 Grok 的回答", "manual", cfg)
        self.assertEqual(ambiguous["detectedSource"], "")
        self.assertEqual(ambiguous["source"], "manual")
        self.assertEqual(ambiguous["requestedSource"], "manual")
        self.assertEqual(ambiguous["stats"]["total"], 1)

        # zip：从条目名/内容识别
        buf = io.BytesIO()
        payload = [
            {
                "title": "对话",
                "messages": [
                    {"role": "user", "content": "hello"},
                    {"role": "assistant", "content": "world"},
                ],
            }
        ]
        with zipfile.ZipFile(buf, "w") as zf:
            zf.writestr(
                "prod-grok-backend.json", json.dumps(payload, ensure_ascii=False)
            )
        zip_b64 = base64.b64encode(buf.getvalue()).decode("ascii")
        self.assertEqual(dm.detect_import_source("", zip_b64), "grok")
        res_zip = dm.import_preview("", "manual", cfg, zip_b64=zip_b64)
        self.assertEqual(res_zip["detectedSource"], "grok")
        self.assertEqual(res_zip["source"], "grok")
        self.assertEqual(res_zip["stats"]["total"], 1)

        # 重复条目的统计
        dm.import_commit(res["items"], cfg)
        again = dm.import_preview("DeepSeek 导出的对话：帮我写一个计划", "grok", cfg)
        self.assertEqual(
            again["stats"], {"new": 0, "dup": 1, "failed": 0, "total": 1}
        )
        self.assertEqual(again["items"][0]["status"], "dup")

    def test_link_settings_defaults_save_and_validation(self) -> None:
        dm = self.dm
        cfg = dm.load_config()
        self.assertEqual(cfg["linkImport"], {"dedaoOfficial": False, "getnotePath": ""})
        with mock.patch.object(
            dm,
            "_adapter_health",
            return_value={
                "ok": False,
                "missing": [],
                "version_ok": False,
                "message": "",
            },
        ):
            defaults = dm.link_settings_payload()
        self.assertEqual(
            defaults,
            {
                "ok": True,
                "dedaoOfficial": False,
                "getnotePath": "",
                "getnoteAvailable": False,
            },
        )

        raw = dm.read_raw_config()
        raw["summaryTime"] = "08:00"
        raw["customKey"] = "keep-me"
        raw["linkImport"] = {
            "extra": 1,
            "dedaoOfficial": False,
            "getnotePath": "",
        }
        dm.write_config_file(raw)
        with mock.patch.object(
            dm,
            "_adapter_health",
            return_value={
                "ok": True,
                "missing": [],
                "version_ok": True,
                "message": "getnote ok",
            },
        ):
            saved = dm.save_link_settings(
                {"dedaoOfficial": True, "getnotePath": "  /opt/getnote  "}
            )
        self.assertTrue(saved["ok"])
        self.assertTrue(saved["dedaoOfficial"])
        self.assertEqual(saved["getnotePath"], "/opt/getnote")
        self.assertTrue(saved["getnoteAvailable"])

        raw_after = json.loads(dm.CONFIG_PATH.read_text(encoding="utf-8"))
        self.assertEqual(raw_after["summaryTime"], "08:00")
        self.assertEqual(raw_after["customKey"], "keep-me")
        self.assertEqual(raw_after["linkImport"]["extra"], 1)
        self.assertEqual(raw_after["linkImport"]["getnotePath"], "/opt/getnote")
        self.assertTrue(raw_after["linkImport"]["dedaoOfficial"])
        self.assertTrue(dm.CONFIG_PATH.with_suffix(".json.bak").exists())
        sanitized = dm.backup_mod.sanitize_settings(
            {
                "linkImport": {"dedaoOfficial": True, "getnotePath": "/opt/getnote"},
                "other": 1,
            }
        )
        self.assertEqual(
            sanitized["linkImport"],
            {"dedaoOfficial": True, "getnotePath": "/opt/getnote"},
        )
        self.assertNotIn("other", sanitized)

        for bad in (123, ["x"], "bad\npath", "x" * 501):
            with self.assertRaises(ValueError):
                dm.save_link_settings({"getnotePath": bad})

    def test_http_routes_for_tutorial_link_settings_and_source_check(self) -> None:
        dm = self.dm
        server = dm.start_server(0)
        health = {
            "ok": True,
            "missing": [],
            "version_ok": True,
            "message": "ok",
        }
        try:
            status, data = self._request(server, "/tutorial?source=deepseek")
            self.assertEqual(status, 200)
            self.assertTrue(data["ok"])
            self.assertEqual(data["source"], "deepseek")
            self.assertEqual(data["title"], "DeepSeek")
            self.assertIn("vdisplay", data["markdown"])

            status, data = self._request(server, "/tutorial?source=weibo")
            self.assertEqual(status, 404)
            self.assertFalse(data["ok"])
            self.assertTrue(data["error"])
            status, data = self._request(server, "/tutorial?source=../config")
            self.assertEqual(status, 404)
            self.assertFalse(data["ok"])

            with mock.patch.object(dm, "_adapter_health", return_value=health):
                status, data = self._request(server, "/link/settings")
                self.assertEqual(status, 200)
                self.assertTrue(data["ok"])
                self.assertIn("dedaoOfficial", data)
                self.assertIn("getnotePath", data)
                self.assertIn("getnoteAvailable", data)
                status, data = self._request(
                    server,
                    "/link/settings",
                    method="POST",
                    body={
                        "dedaoOfficial": True,
                        "getnotePath": " /usr/local/bin/getnote ",
                    },
                )
                self.assertEqual(status, 200)
                self.assertTrue(data["dedaoOfficial"])
                self.assertEqual(data["getnotePath"], "/usr/local/bin/getnote")
                status, data = self._request(
                    server,
                    "/source/check",
                    method="POST",
                    body={"type": "grok"},
                )
                self.assertEqual(status, 200)
                self.assertTrue(data["ok"])
                self.assertTrue(data["available"])
                self.assertTrue(data["versionOk"])
                self.assertEqual(data["type"], "grok")
            status, data = self._request(
                server, "/source/check", method="POST", body={"type": "unknown-type"}
            )
            self.assertEqual(status, 200)
            self.assertFalse(data["ok"])
            self.assertEqual(data["missing"], ["未知来源"])
            self.assertTrue(data["message"])
        finally:
            server.shutdown()
            server.server_close()

    def test_dedao_official_link_routing_and_fallback(self) -> None:
        dm = self.dm
        cfg = dm.load_config()
        cfg["linkImport"] = {"dedaoOfficial": True, "getnotePath": ""}
        official_payload = {
            "ok": True,
            "title": "得到大脑笔记",
            "text": "这是一段得到大脑笔记的正文内容，长度足够用于测试抓取。",
            "url": "https://www.dedao.cn/note/abc123",
            "noteId": "abc123",
        }
        fake_module = mock.Mock()
        fake_module.fetch_by_url = mock.Mock(return_value=official_payload)
        with mock.patch.object(
            dm, "_adapter_health", return_value={"ok": True, "missing": [], "version_ok": True, "message": "ok"}
        ), mock.patch.object(dm, "load_adapter", return_value=fake_module), mock.patch.object(
            dm.urllib.request, "urlopen", side_effect=AssertionError("官方路由不应联网")
        ):
            res = dm.fetch_link("https://www.dedao.cn/note/abc123", cfg)
        self.assertTrue(res["ok"])
        self.assertEqual(res["route"], "dedao-official")
        self.assertEqual(res["title"], "得到大脑笔记")
        self.assertEqual(res["noteId"], "abc123")
        self.assertEqual(res["site"], "www.dedao.cn")
        fake_module.fetch_by_url.assert_called_once()
        self.assertEqual(
            fake_module.fetch_by_url.call_args[0][0],
            "https://www.dedao.cn/note/abc123",
        )

        with mock.patch.object(dm, "fetch_link", return_value=dict(res)) as fake_fetch:
            imported = dm.import_link(
                cfg, "https://www.dedao.cn/note/abc123", summarize=False
            )
        fake_fetch.assert_called_once()
        self.assertIs(fake_fetch.call_args[0][1], cfg)
        self.assertEqual(imported["item"]["source"], "link")
        self.assertEqual(imported["item"]["meta"]["route"], "dedao-official")
        self.assertEqual(imported["item"]["meta"]["noteId"], "abc123")

        class _Resp:
            def __init__(self, body):
                self._body = body.encode("utf-8")
                self.headers = {"Content-Type": "text/html; charset=utf-8"}

            def read(self, size=-1):
                if size is None or size < 0:
                    return self._body
                return self._body[:size]

            def geturl(self):
                return "https://www.dedao.cn/note/abc123"

            def __enter__(self):
                return self

            def __exit__(self, *args):
                return False

        html = (
            "<html><head><title>普通网页标题</title></head><body>"
            "<p>这是普通网页的正文内容，包含足够多的文字，可以正常抓取。</p>"
            "</body></html>"
        )
        fail_module = mock.Mock()
        fail_module.fetch_by_url = mock.Mock(
            return_value={"ok": False, "error": "getnote 调用失败"}
        )
        with mock.patch.object(
            dm, "_adapter_health", return_value={"ok": True, "missing": [], "version_ok": True, "message": "ok"}
        ), mock.patch.object(dm, "load_adapter", return_value=fail_module), mock.patch.object(
            dm.urllib.request, "urlopen", return_value=_Resp(html)
        ):
            fallback = dm.fetch_link("https://www.dedao.cn/note/abc123", cfg)
        self.assertTrue(fallback["ok"])
        self.assertEqual(fallback["route"], "generic")
        self.assertEqual(fallback["title"], "普通网页标题")
        self.assertIn("得到大脑官方接口没读到", fallback["note"])
        self.assertIn("已改为抓取网页", fallback["note"])

        # 开关关闭：不调用 getnote，直接走通用网页抓取
        disabled = {"linkImport": {"dedaoOfficial": False, "getnotePath": ""}}
        with mock.patch.object(
            dm, "load_adapter", side_effect=AssertionError("开关关闭不应调用 getnote")
        ), mock.patch.object(dm.urllib.request, "urlopen", return_value=_Resp(html)):
            generic = dm.fetch_link("https://www.dedao.cn/note/abc123", disabled)
        self.assertTrue(generic["ok"])
        self.assertEqual(generic["route"], "generic")
        self.assertEqual(generic["note"], "")

    def test_tutorial_payload_and_files(self) -> None:
        dm = self.dm
        titles = {
            "dsh": "DSH Go 对话",
            "dedao": "得到大脑",
            "deepseek": "DeepSeek",
            "grok": "Grok",
        }
        for name in titles:
            path = BACKEND / "app" / "tutorials" / f"{name}.md"
            self.assertTrue(path.is_file(), f"缺少教程文件 {path}")
            text = path.read_text(encoding="utf-8")
            self.assertGreater(len(text), 100)
            self.assertIn("## 已知限制", text)
            payload = dm.tutorial_payload(name)
            self.assertTrue(payload["ok"])
            self.assertEqual(payload["source"], name)
            self.assertEqual(payload["title"], titles[name])
            self.assertEqual(payload["markdown"], text)
        self.assertFalse(dm.tutorial_payload("../config")["ok"])
        self.assertFalse(dm.tutorial_payload("config")["ok"])
        self.assertEqual(dm.tutorial_payload("bad")["error"], "没有这个来源的教程")
        # 教程路径跟随 APP_DIR（独立版启动时 embedded.start 会改 APP_DIR）
        with mock.patch.object(dm, "APP_DIR", BACKEND / "app"):
            self.assertTrue(dm.tutorial_payload("dsh")["ok"])
        with mock.patch.object(dm, "APP_DIR", BACKEND / "missing-webapp"):
            missing_app = dm.tutorial_payload("dsh")
        self.assertFalse(missing_app["ok"])
        self.assertTrue(missing_app["error"])


if __name__ == "__main__":
    unittest.main(verbosity=2)
