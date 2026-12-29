#!/usr/bin/env python3
"""得到大脑官方 OpenAPI 的离线测试：密钥存储、设置接口、映射、分页与错误脱敏。"""

from __future__ import annotations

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
from datetime import datetime, timedelta, timezone
from pathlib import Path
from unittest import mock

BACKEND = Path(__file__).resolve().parents[1] / "backend"
if str(BACKEND) not in sys.path:
    sys.path.insert(0, str(BACKEND))

from adapters import dedao, getnote_api  # noqa: E402

KEY = "fake-dedao-key-987654321"
TZ = timezone(timedelta(hours=8))
SINCE = datetime(2026, 12, 29, 0, 0, 0, tzinfo=TZ)
UNTIL = datetime(2026, 12, 30, 0, 0, 0, tzinfo=TZ)


class NamedSecretProvider:
    """模拟 Android SecretStore 的 get_secret(String)/set_secret(String,String)。"""

    def __init__(self) -> None:
        self.values: dict[str, str] = {}

    def get_secret(self, name):
        return self.values.get(str(name), "")

    def set_secret(self, name, value):
        key = str(name)
        if value is None or value == "":
            self.values.pop(key, None)
        else:
            self.values[key] = str(value)


class LegacySecretProvider:
    """只有旧 get_api_key()/set_api_key(String) 的 provider。"""

    def __init__(self) -> None:
        self.key = ""

    def get_api_key(self):
        return self.key

    def set_api_key(self, key):
        self.key = str(key or "")


class _Resp:
    def __init__(self, body, status=200, headers=None):
        self._body = body if isinstance(body, bytes) else str(body).encode("utf-8")
        self.status = status
        self.headers = headers or {"Content-Type": "application/json"}

    def read(self, size=-1):
        if size is None or size < 0:
            return self._body
        return self._body[:size]

    def __enter__(self):
        return self

    def __exit__(self, *args):
        return False


def _http_error(status: int, body: bytes, retry_after: str = ""):
    headers = {"Content-Type": "application/json"}
    if retry_after:
        headers["Retry-After"] = retry_after
    return urllib.error.HTTPError(
        "https://openapi.biji.com/test", status, "error", headers, io.BytesIO(body)
    )


class GetnoteApiClientTest(unittest.TestCase):
    def setUp(self) -> None:
        self.env = mock.patch.dict(
            os.environ, {"GETNOTE_CLIENT_ID": "", "GETNOTE_API_KEY": ""}
        )
        self.env.start()
        getnote_api.configure_runtime(None, None)

    def tearDown(self) -> None:
        getnote_api.configure_runtime(None, None)
        self.env.stop()

    def test_note_list_headers_params_and_limit_clamp(self) -> None:
        calls = []

        def fake_urlopen(req, timeout=0):
            calls.append((req, timeout))
            return _Resp(
                json.dumps(
                    {
                        "success": True,
                        "data": {
                            "notes": [{"note_id": "n1", "title": "笔记"}],
                            "has_more": True,
                            "next_cursor": "c2",
                            "cursor": "c2",
                        },
                    },
                    ensure_ascii=False,
                )
            )

        with mock.patch.object(getnote_api.urllib.request, "urlopen", side_effect=fake_urlopen):
            data = getnote_api.note_list(
                KEY,
                limit=500,
                cursor="abc",
                config={"dedaoClientId": "custom-id"},
                timeout=7,
            )
        self.assertEqual(data["notes"][0]["note_id"], "n1")
        self.assertTrue(data["has_more"])
        req, timeout = calls[0]
        self.assertEqual(timeout, 7)
        self.assertIn("https://openapi.biji.com/open/api/v1/resource/note/list?", req.full_url)
        self.assertIn("limit=100", req.full_url)
        self.assertIn("cursor=abc", req.full_url)
        self.assertEqual(req.get_header("Authorization"), KEY)
        self.assertEqual(req.get_header("X-client-id"), "custom-id")
        self.assertTrue(req.get_header("User-agent"))

        with mock.patch.object(
            getnote_api.urllib.request,
            "urlopen",
            side_effect=fake_urlopen,
        ):
            getnote_api.note_list(KEY, limit=1)
        req2, _timeout = calls[-1]
        self.assertEqual(req2.get_header("X-client-id"), getnote_api.DEFAULT_CLIENT_ID)
        self.assertTrue(req2.get_header("X-client-id").startswith("cli_"))
        self.assertEqual(req2.get_header("Authorization"), KEY)
        self.assertEqual(
            getnote_api.DEFAULT_CLIENT_ID,
            "cli_a1b2c3d4e5f6789012345678abcdef90",
        )
        self.assertEqual(
            getnote_api.resolve_client_id({"dedaoClientId": "saved-client-01"}),
            "saved-client-01",
        )
        self.assertEqual(
            getnote_api.resolve_client_id({"dedaoClientId": ""}),
            getnote_api.DEFAULT_CLIENT_ID,
        )
        self.assertIn("limit=1", req2.full_url)
        self.assertNotIn("cursor=", req2.full_url)

    def test_note_detail_request_and_error_messages_do_not_leak_key(self) -> None:
        seen = []

        def ok_urlopen(req, timeout=0):
            seen.append(req.full_url)
            return _Resp(
                json.dumps(
                    {
                        "success": True,
                        "data": {"note": {"note_id": "n9", "content": "总结正文"}},
                    },
                    ensure_ascii=False,
                )
            )

        with mock.patch.object(getnote_api.urllib.request, "urlopen", side_effect=ok_urlopen):
            note = getnote_api.note_detail(KEY, "n9")
        self.assertEqual(note["content"], "总结正文")
        self.assertIn("/open/api/v1/resource/note/detail?", seen[0])
        self.assertIn("id=n9", seen[0])

        # HTTP 200 + success=false：报错里不能回显 key 或完整上游原文
        err_body = json.dumps(
            {
                "success": False,
                "error": {
                    "code": 40001,
                    "reason": "invalid_api_key",
                    "message": "bad key " + KEY,
                },
            },
            ensure_ascii=False,
        )
        with mock.patch.object(
            getnote_api.urllib.request, "urlopen", return_value=_Resp(err_body)
        ):
            with self.assertRaises(getnote_api.GetnoteError) as ctx:
                getnote_api.note_list(KEY, limit=1)
        message = str(ctx.exception)
        self.assertNotIn(KEY, message)
        self.assertIn("API Key", message)
        self.assertIn("Client ID", message)
        self.assertEqual(ctx.exception.kind, "auth")
        self.assertNotIn("bad key", message)

    def test_rate_limit_and_http_status_errors(self) -> None:
        body = json.dumps(
            {
                "success": False,
                "error": {
                    "code": 429,
                    "reason": "rate_limit_exceeded",
                    "message": "too many",
                    "retryable": True,
                    "retry_after_seconds": 12,
                },
            }
        ).encode("utf-8")
        calls = []

        def fake_urlopen(req, timeout=0):
            calls.append(req)
            raise _http_error(429, body, retry_after="12")

        with mock.patch.object(getnote_api.urllib.request, "urlopen", side_effect=fake_urlopen):
            with self.assertRaises(getnote_api.GetnoteError) as ctx:
                getnote_api.note_list(KEY, limit=1)
        err = ctx.exception
        self.assertEqual(err.kind, "rate_limit")
        self.assertEqual(err.retry_after, 12)
        self.assertIn("频繁", err.message)
        self.assertIn("12 秒", err.message)
        self.assertNotIn(KEY, err.message)
        # 不做自动重试
        self.assertEqual(len(calls), 1)

        with mock.patch.object(
            getnote_api.urllib.request,
            "urlopen",
            side_effect=lambda *a, **k: (_ for _ in ()).throw(_http_error(401, b"")),
        ):
            with self.assertRaises(getnote_api.GetnoteError) as ctx401:
                getnote_api.note_list(KEY, limit=1)
        self.assertEqual(ctx401.exception.kind, "auth")
        self.assertIn("API Key", ctx401.exception.message)
        self.assertIn("Client ID", ctx401.exception.message)
        self.assertIn("重新获取并填写", ctx401.exception.message)
        self.assertNotIn(KEY, ctx401.exception.message)

        with mock.patch.object(
            getnote_api.urllib.request,
            "urlopen",
            side_effect=lambda *a, **k: (_ for _ in ()).throw(_http_error(403, b"")),
        ):
            with self.assertRaises(getnote_api.GetnoteError) as ctx403:
                getnote_api.note_list(KEY, limit=1)
        self.assertEqual(ctx403.exception.kind, "forbidden")
        self.assertIn("Client ID", ctx403.exception.message)
        self.assertIn("重新获取并填写", ctx403.exception.message)
        self.assertNotIn(KEY, ctx403.exception.message)

        with mock.patch.object(
            getnote_api.urllib.request,
            "urlopen",
            side_effect=urllib.error.URLError("no net"),
        ):
            with self.assertRaises(getnote_api.GetnoteError) as ctx_net:
                getnote_api.note_list(KEY, limit=1)
        self.assertEqual(ctx_net.exception.kind, "network")
        self.assertIn("没网", ctx_net.exception.message)
        self.assertNotIn(KEY, ctx_net.exception.message)

    def test_response_size_limit_and_missing_key_and_friendly_error(self) -> None:
        with mock.patch.object(getnote_api.urllib.request, "urlopen") as fake:
            with self.assertRaises(getnote_api.GetnoteError) as ctx:
                getnote_api.note_list("", limit=1)
        fake.assert_not_called()
        self.assertIn("API Key", ctx.exception.message)

        with mock.patch.object(getnote_api, "MAX_RESPONSE_BYTES", 10):
            with mock.patch.object(
                getnote_api.urllib.request,
                "urlopen",
                return_value=_Resp("x" * 100),
            ):
                with self.assertRaises(getnote_api.GetnoteError) as ctx_big:
                    getnote_api.note_list(KEY, limit=1)
        self.assertEqual(ctx_big.exception.kind, "too_large")

        exc = getnote_api.GetnoteError("上游说 " + KEY + " 出错")
        text = getnote_api.friendly_error(exc, KEY)
        self.assertNotIn(KEY, text)
        self.assertIn("已脱敏", text)
        self.assertIn("稍后再试", getnote_api.friendly_error(RuntimeError("x"), KEY))


class DedaoBackendTest(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory()
        root = Path(self.tmp.name)
        self.env = mock.patch.dict(
            os.environ,
            {
                "DAILY_MIND_DIR": self.tmp.name,
                "DAILY_MIND_SECRET_PATH": str(root / "secrets.json"),
                "DAILY_MIND_STANDALONE": "0",
                "GETNOTE_API_KEY": "",
                "GETNOTE_CLIENT_ID": "",
            },
        )
        self.env.start()
        if str(BACKEND) not in sys.path:
            sys.path.insert(0, str(BACKEND))
        import daily_mind

        self.dm = importlib.reload(daily_mind)
        self.ga = getnote_api
        self.ga.configure_runtime(None, None)

    def tearDown(self) -> None:
        self.ga.configure_runtime(None, None)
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

    def test_named_secret_provider_and_legacy_model_compatibility(self) -> None:
        dm = self.dm
        named = NamedSecretProvider()
        with mock.patch.object(dm, "_SECRET_PROVIDER", named):
            self.assertEqual(dm._provider_get_secret("dedao"), "")
            self.assertTrue(dm._provider_set_secret("dedao", KEY))
            self.assertEqual(named.values["dedao"], KEY)
            self.assertEqual(dm._provider_get_secret("dedao"), KEY)
            self.assertEqual(dm._provider_get_secret("model"), "")
            self.assertTrue(dm._provider_set_secret("model", "model-key-1234"))
            self.assertEqual(dm._provider_get_secret("model"), "model-key-1234")

        legacy = LegacySecretProvider()
        with mock.patch.object(dm, "_SECRET_PROVIDER", legacy):
            self.assertTrue(dm._provider_set_secret("model", "old-model-key"))
            self.assertEqual(legacy.get_api_key(), "old-model-key")
            self.assertEqual(dm._provider_get_secret("model"), "old-model-key")
            self.assertFalse(dm._provider_set_secret("dedao", "x"))
            self.assertEqual(dm._provider_get_secret("dedao"), "")

        # 模型既支持新命名接口，也兼容旧 get_api_key/set_api_key
        with mock.patch.object(dm, "STANDALONE", True), mock.patch.object(
            dm, "_SECRET_PROVIDER", named
        ):
            self.assertTrue(dm.save_model_config({"apiKey": "model-key-5678"})["hasApiKey"])
            self.assertEqual(named.values["model"], "model-key-5678")
            self.assertTrue(dm.configured_model_key(dm.load_config()))
        with mock.patch.object(dm, "STANDALONE", True), mock.patch.object(
            dm, "_SECRET_PROVIDER", legacy
        ):
            self.assertTrue(dm.save_model_config({"apiKey": "old-model-key-2"})["hasApiKey"])
            self.assertEqual(legacy.key, "old-model-key-2")
            self.assertEqual(dm.configured_model_key(dm.load_config()), "old-model-key-2")

    def test_standalone_settings_save_clear_and_mask(self) -> None:
        dm = self.dm
        provider = NamedSecretProvider()
        with mock.patch.object(dm, "STANDALONE", True), mock.patch.object(
            dm, "_SECRET_PROVIDER", provider
        ), mock.patch.dict(os.environ, {"DAILY_MIND_STANDALONE": "1"}):
            cfg = dm.load_config()
            defaults = dm.dedao_settings_payload(cfg)
            self.assertEqual(
                defaults,
                {
                    "ok": True,
                    "hasApiKey": False,
                    "apiKeyHint": "",
                    "clientId": "",
                    "defaultClientId": dm.DEDAO_DEFAULT_CLIENT_ID,
                    "keyUrl": "https://www.biji.com/openapi?tab=keys",
                    "baseUrl": "https://openapi.biji.com",
                    "sourceReady": False,
                    "message": "",
                },
            )
            no_key = dm.test_dedao_settings(cfg)
            self.assertFalse(no_key["ok"])
            self.assertIn("采集 → 得到大脑", no_key["error"])
            self.assertNotIn(KEY, json.dumps(no_key, ensure_ascii=False))

            saved = dm.save_dedao_settings({"apiKey": "  " + KEY + "  "})
            self.assertTrue(saved["ok"])
            self.assertTrue(saved["hasApiKey"])
            self.assertEqual(saved["apiKeyHint"], dm.mask_key(KEY))
            self.assertTrue(saved["sourceReady"])
            self.assertEqual(provider.values["dedao"], KEY)
            self.assertNotIn(KEY, json.dumps(saved, ensure_ascii=False))
            if dm.CONFIG_PATH.exists():
                self.assertNotIn(KEY, dm.CONFIG_PATH.read_text(encoding="utf-8"))

            # 空 apiKey 不覆盖已有 Key
            kept = dm.save_dedao_settings({"apiKey": "   "})
            self.assertTrue(kept["hasApiKey"])
            self.assertEqual(provider.values["dedao"], KEY)

            cleared = dm.save_dedao_settings({"clearApiKey": True})
            self.assertFalse(cleared["hasApiKey"])
            self.assertFalse(cleared["sourceReady"])
            self.assertEqual(cleared["apiKeyHint"], "")
            self.assertEqual(provider.values, {})
            self.assertNotIn(KEY, json.dumps(cleared, ensure_ascii=False))

            for bad in ("bad\nkey", "x" * 513):
                with self.assertRaises(ValueError):
                    dm.save_dedao_settings({"apiKey": bad})

    def test_key_id_is_not_accepted_as_api_key(self) -> None:
        dm = self.dm
        provider = NamedSecretProvider()
        key_id = "e957e25ab439f4fe097e13be"
        with mock.patch.object(dm, "STANDALONE", True), mock.patch.object(
            dm, "_SECRET_PROVIDER", provider
        ), mock.patch.dict(os.environ, {"DAILY_MIND_STANDALONE": "1"}):
            with self.assertRaises(ValueError) as ctx:
                dm.save_dedao_settings({"apiKey": key_id})
            self.assertIn("Key ID", str(ctx.exception))
            self.assertNotIn(key_id, provider.values.get("dedao", ""))
            self.assertEqual(dm.load_inbox(), [])
            # 已误存 Key ID 时，测试连接给出明确原因，不再让人去改没填错的 Client ID
            provider.values["dedao"] = key_id
            result = dm.test_dedao_settings(dm.load_config())
            self.assertFalse(result["ok"])
            self.assertIn("Key ID", result["error"])
            self.assertIn("完整密钥", result["error"])

        # 适配器本身也不拿 Key ID 发请求
        with self.assertRaises(self.ga.GetnoteError) as api_ctx:
            self.ga.note_list(key_id, limit=1)
        self.assertIn("Key ID", str(api_ctx.exception))

    def test_client_id_settings_save_keep_clear_and_validation(self) -> None:
        dm = self.dm
        defaults = dm.dedao_settings_payload(dm.load_config())
        self.assertEqual(defaults["clientId"], "")
        self.assertEqual(dm.DEDAO_DEFAULT_CLIENT_ID, "cli_a1b2c3d4e5f6789012345678abcdef90")
        self.assertEqual(defaults["defaultClientId"], dm.DEDAO_DEFAULT_CLIENT_ID)
        self.assertEqual(defaults["defaultClientId"], self.ga.DEFAULT_CLIENT_ID)
        # 默认 Client ID 不应被当成用户自己填写并回显
        dm = self.dm
        saved_default = dm.save_dedao_settings({"clientId": dm.DEDAO_DEFAULT_CLIENT_ID})
        self.assertEqual(saved_default["clientId"], "")
        raw_default = json.loads(dm.CONFIG_PATH.read_text(encoding="utf-8"))
        self.assertEqual(raw_default.get("dedaoClientId", ""), "")
        raw_default["dedaoClientId"] = dm.DEDAO_DEFAULT_CLIENT_ID
        dm.write_config_file(raw_default)
        self.assertEqual(dm.dedao_settings_payload(dm.load_config())["clientId"], "")
        dm.save_dedao_settings({"clientId": ""})

        saved = dm.save_dedao_settings({"clientId": "  my_client-01  "})
        self.assertEqual(saved["clientId"], "my_client-01")
        self.assertEqual(saved["defaultClientId"], dm.DEDAO_DEFAULT_CLIENT_ID)
        raw = json.loads(dm.CONFIG_PATH.read_text(encoding="utf-8"))
        self.assertEqual(raw["dedaoClientId"], "my_client-01")
        self.assertNotIn(KEY, dm.CONFIG_PATH.read_text(encoding="utf-8"))

        # 未提供 clientId 时保持现有自定义值；空 apiKey 也不覆盖
        kept = dm.save_dedao_settings({"apiKey": KEY})
        self.assertEqual(kept["clientId"], "my_client-01")
        self.assertTrue(kept["hasApiKey"])
        kept_empty = dm.save_dedao_settings({"apiKey": ""})
        self.assertEqual(kept_empty["clientId"], "my_client-01")
        self.assertTrue(kept_empty["hasApiKey"])

        # 空串清除自定义，回退默认
        cleared = dm.save_dedao_settings({"clientId": ""})
        self.assertEqual(cleared["clientId"], "")
        self.assertEqual(cleared["defaultClientId"], dm.DEDAO_DEFAULT_CLIENT_ID)
        raw_cleared = json.loads(dm.CONFIG_PATH.read_text(encoding="utf-8"))
        self.assertEqual(raw_cleared.get("dedaoClientId", ""), "")
        self.assertNotIn(KEY, dm.CONFIG_PATH.read_text(encoding="utf-8"))

        for bad in ("ab", "a" * 129, "bad id", "bad.id", "bad/id", 123, ["x"], None):
            with self.assertRaises(ValueError):
                dm.save_dedao_settings({"clientId": bad})

        # 非法值不覆盖已保存值
        dm.save_dedao_settings({"clientId": "good_id"})
        with self.assertRaises(ValueError):
            dm.save_dedao_settings({"clientId": "bad id"})
        self.assertEqual(
            dm.dedao_settings_payload(dm.load_config())["clientId"], "good_id"
        )
        self.assertEqual(self.ga.resolve_client_id(dm.load_config()), "good_id")
        dm.save_dedao_settings({"clientId": ""})
        self.assertEqual(
            self.ga.resolve_client_id(dm.load_config()), self.ga.DEFAULT_CLIENT_ID
        )
        # 健康检查缓存键包含 clientId，改 Client ID 后不会沿用旧缓存
        self.assertNotEqual(
            dm._adapter_health_key("dedao", {"dedaoClientId": "a_1"}),
            dm._adapter_health_key("dedao", {"dedaoClientId": "b_1"}),
        )

    def test_plugin_mode_secrets_file_and_env_fallback(self) -> None:
        dm = self.dm
        saved = dm.save_dedao_settings({"apiKey": KEY})
        self.assertTrue(saved["hasApiKey"])
        self.assertEqual(saved["apiKeyHint"], dm.mask_key(KEY))
        secret_text = dm.SECRET_PATH.read_text(encoding="utf-8")
        self.assertIn(KEY, secret_text)
        self.assertIn("dedaoApiKey", secret_text)
        if dm.CONFIG_PATH.exists():
            self.assertNotIn(KEY, dm.CONFIG_PATH.read_text(encoding="utf-8"))
        self.assertNotIn(KEY, json.dumps(saved, ensure_ascii=False))

        # 环境变量兜底（secrets 文件里没有时）
        cleared = dm.save_dedao_settings({"clearApiKey": True})
        self.assertFalse(cleared["hasApiKey"])
        self.assertNotIn("dedaoApiKey", dm.SECRET_PATH.read_text(encoding="utf-8"))
        env_key = "fake-env-dedao-key-2468"
        with mock.patch.dict(os.environ, {"GETNOTE_API_KEY": env_key}):
            env_settings = dm.dedao_settings_payload(dm.load_config())
        self.assertTrue(env_settings["hasApiKey"])
        self.assertEqual(env_settings["apiKeyHint"], dm.mask_key(env_key))
        self.assertNotIn(env_key, json.dumps(env_settings, ensure_ascii=False))

    def test_health_cache_reflects_key_save_and_clear_in_standalone(self) -> None:
        dm = self.dm
        provider = NamedSecretProvider()
        with mock.patch.object(dm, "STANDALONE", True), mock.patch.object(
            dm, "_SECRET_PROVIDER", provider
        ), mock.patch.dict(os.environ, {"DAILY_MIND_STANDALONE": "1"}):
            cfg = dm.load_config()
            before = dm.check_source_environment({"type": "dedao"}, cfg)
            self.assertFalse(before["available"])
            self.assertIn("得到大脑 API Key", before["missing"])
            self.assertEqual(before["configType"], "official_api")
            self.assertEqual(before["configTypeLabel"], "官方 API / Token")
            self.assertFalse(dm._adapter_available("dedao", cfg)[0])

            dm.save_dedao_settings({"apiKey": KEY})
            after = dm.check_source_environment({"type": "dedao"}, cfg)
            self.assertTrue(after["available"])
            self.assertEqual(after["missing"], [])
            self.assertTrue(dm._adapter_available("dedao", cfg)[0])
            catalog = {item["type"]: item for item in dm.adapter_catalog(cfg)}
            self.assertTrue(catalog["dedao"]["available"])
            self.assertEqual(catalog["dedao"]["standalone"]["requires"], ["dedao_api_key"])

            dm.save_dedao_settings({"clearApiKey": True})
            cleared = dm.check_source_environment({"type": "dedao"}, cfg)
            self.assertFalse(cleared["available"])
            self.assertIn("得到大脑 API Key", cleared["missing"])
            self.assertFalse(dm._adapter_available("dedao", cfg)[0])

    def test_http_routes_for_dedao_settings_and_test(self) -> None:
        dm = self.dm
        provider = NamedSecretProvider()
        server = dm.start_server(0)
        try:
            with mock.patch.object(dm, "STANDALONE", True), mock.patch.object(
                dm, "_SECRET_PROVIDER", provider
            ), mock.patch.dict(os.environ, {"DAILY_MIND_STANDALONE": "1"}):
                status, data = self._request(server, "/dedao/settings")
                self.assertEqual(status, 200)
                self.assertEqual(
                    set(data.keys()),
                    {
                        "ok",
                        "hasApiKey",
                        "apiKeyHint",
                        "clientId",
                        "defaultClientId",
                        "keyUrl",
                        "baseUrl",
                        "sourceReady",
                        "message",
                    },
                )
                self.assertTrue(data["ok"])
                self.assertFalse(data["hasApiKey"])
                self.assertFalse(data["sourceReady"])
                self.assertEqual(data["clientId"], "")
                self.assertEqual(data["defaultClientId"], dm.DEDAO_DEFAULT_CLIENT_ID)
                self.assertEqual(data["keyUrl"], "https://www.biji.com/openapi?tab=keys")
                self.assertEqual(data["baseUrl"], "https://openapi.biji.com")

                status, data = self._request(
                    server, "/dedao/test", method="POST", body={}
                )
                self.assertEqual(status, 200)
                self.assertFalse(data["ok"])
                self.assertIn("API Key", data["error"])

                status, data = self._request(
                    server,
                    "/dedao/settings",
                    method="POST",
                    body={"apiKey": KEY},
                )
                self.assertEqual(status, 200)
                self.assertTrue(data["hasApiKey"])
                self.assertEqual(data["apiKeyHint"], dm.mask_key(KEY))
                self.assertTrue(data["sourceReady"])
                self.assertNotIn(KEY, json.dumps(data, ensure_ascii=False))

                status, data = self._request(
                    server,
                    "/dedao/settings",
                    method="POST",
                    body={"clientId": " my-app-client "},
                )
                self.assertEqual(status, 200)
                self.assertEqual(data["clientId"], "my-app-client")
                self.assertEqual(data["defaultClientId"], dm.DEDAO_DEFAULT_CLIENT_ID)
                self.assertTrue(data["hasApiKey"])
                self.assertNotIn(KEY, json.dumps(data, ensure_ascii=False))
                raw_cfg = json.loads(dm.CONFIG_PATH.read_text(encoding="utf-8"))
                self.assertEqual(raw_cfg.get("dedaoClientId"), "my-app-client")
                self.assertNotIn(KEY, dm.CONFIG_PATH.read_text(encoding="utf-8"))

                status, bad_data = self._request(
                    server,
                    "/dedao/settings",
                    method="POST",
                    body={"clientId": "bad id"},
                )
                self.assertEqual(status, 400)
                self.assertTrue(bad_data.get("error"))
                self.assertEqual(
                    dm.dedao_settings_payload(dm.load_config())["clientId"], "my-app-client"
                )

                with mock.patch.object(
                    self.ga, "note_list", return_value={"notes": [], "has_more": False}
                ) as fake_list:
                    status, data = self._request(
                        server, "/dedao/test", method="POST", body={}
                    )
                self.assertEqual(status, 200)
                self.assertTrue(data["ok"])
                self.assertEqual(data["error"], "")
                self.assertTrue(data["message"])
                self.assertEqual(fake_list.call_args[0][0], KEY)
                self.assertEqual(fake_list.call_args[1].get("limit"), 1)
                sent_cfg = fake_list.call_args[1].get("config") or {}
                self.assertEqual(sent_cfg.get("dedaoClientId"), "my-app-client")

                # 401：人话错误同时提醒 API Key 或 Client ID，不回显 Key
                def fail_auth(*args, **kwargs):
                    raise self.ga.GetnoteError(
                        "得到大脑 API Key 或 Client ID 可能不对或不匹配，请重新获取并填写",
                        status=401,
                        kind="auth",
                    )

                with mock.patch.object(self.ga, "note_list", side_effect=fail_auth):
                    status, data = self._request(
                        server, "/dedao/test", method="POST", body={}
                    )
                self.assertEqual(status, 200)
                self.assertFalse(data["ok"])
                self.assertIn("Client ID", data["error"])
                self.assertIn("重新获取并填写", data["error"])
                self.assertNotIn(KEY, json.dumps(data, ensure_ascii=False))

                # 上游失败（即使上游文本里误带 Key）也不能回显 Key
                def fail(*args, **kwargs):
                    raise self.ga.GetnoteError("上游错误 " + KEY)

                with mock.patch.object(self.ga, "note_list", side_effect=fail):
                    status, data = self._request(
                        server, "/dedao/test", method="POST", body={}
                    )
                self.assertEqual(status, 200)
                self.assertFalse(data["ok"])
                self.assertNotIn(KEY, json.dumps(data, ensure_ascii=False))
                self.assertTrue(data["error"])

                status, data = self._request(
                    server,
                    "/dedao/settings",
                    method="POST",
                    body={"clearApiKey": True},
                )
                self.assertEqual(status, 200)
                self.assertFalse(data["hasApiKey"])
                self.assertEqual(provider.values, {})
        finally:
            server.shutdown()
            server.server_close()

    def test_dedao_summary_is_not_truncated_at_6000_in_inbox(self) -> None:
        dm = self.dm
        cfg = dm.load_config()
        summary = "## 得到大脑总结\n\n### 亮点\n" + ("重点内容" * 1800)
        self.assertGreater(len(summary), 7000)
        item = dm.normalize_item(
            {
                "id": "dedao-summary-1",
                "source": "dedao",
                "kind": "note",
                "title": "长总结",
                "text": summary,
                "createdAt": "2026-12-29T10:00:00+08:00",
            },
            cfg,
        )
        self.assertEqual(item["text"], summary)
        self.assertEqual(dm.append_items([item], cfg), 1)
        stored = dm.find_item("dedao-summary-1")
        self.assertIsNotNone(stored)
        self.assertEqual(stored["text"], summary)
        updated = dm.update_item_inbox(
            cfg, "dedao-summary-1", {"text": "新" + summary}
        )
        self.assertEqual(updated["item"]["text"], "新" + summary)
        # 其他来源的短记录仍保持旧上限（8000）
        manual = dm.normalize_item(
            {
                "id": "manual-1",
                "source": "manual",
                "kind": "note",
                "title": "手动",
                "text": "x" * 9000,
            },
            cfg,
        )
        self.assertEqual(len(manual["text"]), 8000)


class DedaoAdapterApiTest(unittest.TestCase):
    def setUp(self) -> None:
        self.env = mock.patch.dict(
            os.environ,
            {"GETNOTE_API_KEY": "", "GETNOTE_CLIENT_ID": "", "DAILY_MIND_STANDALONE": "0"},
        )
        self.env.start()
        getnote_api.configure_runtime(None, None)

    def tearDown(self) -> None:
        getnote_api.configure_runtime(None, None)
        self.env.stop()

    def _list_page(self, notes, has_more=False, cursor="", next_cursor=""):
        data = {"notes": notes, "has_more": has_more}
        if cursor:
            data["cursor"] = cursor
        if next_cursor:
            data["next_cursor"] = next_cursor
        return data

    def _note(self, note_id, **overrides):
        note = {
            "note_id": note_id,
            "display_title": "标题-" + note_id,
            "title": "标题-" + note_id,
            "content": "总结-" + note_id,
            "note_type": "plain_text",
            "tags": [],
            "created_at": "2026-12-29 10:00:00",
            "updated_at": "2026-12-29 10:05:00",
            "note_url": "https://www.biji.com/note/" + note_id,
            "web_page": {},
        }
        note.update(overrides)
        return note

    def test_collect_maps_summary_window_tags_and_keeps_long_content(self) -> None:
        summary = "## 得到大脑总结\n\n### 亮点\n" + ("重点内容" * 2000)
        self.assertGreater(len(summary), 7000)
        page_calls = []

        def fake_list(api_key, *, limit=20, cursor="", config=None, timeout=0):
            page_calls.append((api_key, limit, cursor))
            if not cursor:
                return self._list_page(
                    [
                        self._note("n1", content="", tags=[{"name": "AI"}, "学习"]),
                        self._note(
                            "old",
                            created_at="2026-12-20 10:00:00",
                            updated_at="2026-12-20 10:00:00",
                        ),
                        self._note(
                            "upd",
                            content="更新后的总结",
                            created_at="2026-12-20 09:00:00",
                            updated_at="2026-12-29 09:30:00",
                            tags=["其他"],
                        ),
                    ],
                    has_more=True,
                    cursor="c2",
                    next_cursor="c2",
                )
            return self._list_page(
                [
                    self._note(
                        "fb",
                        content="",
                        web_page={
                            "url": "https://www.dedao.cn/note/fb",
                            "content": "网页原文完整内容，没有总结时回退到原文。",
                        },
                        tags=["学习"],
                    )
                ],
                has_more=False,
            )

        detail_calls = []

        def fake_detail(api_key, note_id, *, config=None, timeout=0):
            detail_calls.append(note_id)
            if note_id == "n1":
                return {
                    "note_id": "n1",
                    "display_title": "标题-n1",
                    "content": summary,
                    "note_type": "plain_text",
                    "tags": [{"name": "AI"}, "学习"],
                    "note_url": "https://www.biji.com/note/n1",
                    "created_at": "2026-12-29 10:00:00",
                    "updated_at": "2026-12-29 10:05:00",
                    "web_page": {
                        "url": "https://www.biji.com/note/n1",
                        "content": "原文内容",
                    },
                }
            if note_id == "upd":
                return {"note_id": "upd", "content": "更新后的总结"}
            return {"note_id": "fb"}

        api_key = "fake-collect-key-1234"
        with mock.patch.object(
            dedao.getnote_api, "resolve_api_key", return_value=api_key
        ), mock.patch.object(
            dedao.getnote_api, "note_list", side_effect=fake_list
        ), mock.patch.object(
            dedao.getnote_api, "note_detail", side_effect=fake_detail
        ):
            items = dedao.collect({}, {}, SINCE, UNTIL)

        self.assertEqual([call[1] for call in page_calls], [100, 100])
        self.assertEqual([call[2] for call in page_calls], ["", "c2"])
        self.assertEqual(set(call[0] for call in page_calls), {api_key})
        self.assertEqual(detail_calls, ["n1", "upd", "fb"])
        self.assertEqual(
            [item["id"] for item in items],
            [dedao._sid("dedao", "n1"), dedao._sid("dedao", "upd"), dedao._sid("dedao", "fb")],
        )
        first = items[0]
        self.assertEqual(first["source"], "dedao")
        self.assertEqual(first["title"], "标题-n1")
        self.assertEqual(first["text"], summary)
        self.assertGreater(len(first["text"]), 7000)
        self.assertNotIn("truncated", first["meta"])
        self.assertEqual(first["meta"]["noteId"], "n1")
        self.assertEqual(first["meta"]["noteType"], "plain_text")
        self.assertEqual(first["meta"]["noteUrl"], "https://www.biji.com/note/n1")
        self.assertEqual(first["meta"]["url"], "https://www.biji.com/note/n1")
        self.assertEqual(first["meta"]["site"], "www.biji.com")
        self.assertEqual(first["meta"]["textFrom"], "summary")
        self.assertIn("得到大脑", first["tags"])
        self.assertIn("学习", first["tags"])
        self.assertEqual(first["createdAt"], "2026-12-29T10:00:00+08:00")
        # 创建时间旧但更新在窗口内：仍收录，保留原始创建时间供排序
        second = items[1]
        self.assertEqual(second["text"], "更新后的总结")
        self.assertEqual(second["createdAt"], "2026-12-20T09:00:00+08:00")
        self.assertEqual(second["meta"]["updatedAt"], "2026-12-29T09:30:00+08:00")
        # 没有 content 时回退 web_page.content
        third = items[2]
        self.assertIn("网页原文完整内容", third["text"])
        self.assertEqual(third["meta"]["textFrom"], "web_page")
        self.assertEqual(third["url"], "https://www.dedao.cn/note/fb")

    def test_collect_tags_filter_and_overlong_content_truncation(self) -> None:
        long_summary = "开头亮点头部" + ("内容" * 12000) + "尾部亮点"
        self.assertGreater(len(long_summary), 20000)
        notes = [
            self._note("keep", content=long_summary, tags=[{"name": "精选"}]),
            self._note("drop", content="不该收的", tags=["其他"]),
        ]
        with mock.patch.object(
            dedao.getnote_api, "resolve_api_key", return_value="fake-collect-key-2"
        ), mock.patch.object(
            dedao.getnote_api,
            "note_list",
            return_value=self._list_page(notes, has_more=False),
        ), mock.patch.object(
            dedao.getnote_api,
            "note_detail",
            side_effect=lambda api_key, note_id, **kw: {
                "note_id": note_id,
                "content": long_summary if note_id == "keep" else "不该收的",
                "tags": [{"name": "精选"}] if note_id == "keep" else ["其他"],
                "created_at": "2026-12-29 12:00:00",
            },
        ):
            items = dedao.collect({"tags": ["精选"]}, {}, SINCE, UNTIL)
        self.assertEqual(len(items), 1)
        item = items[0]
        self.assertLessEqual(len(item["text"]), 20000)
        self.assertTrue(item["meta"].get("truncated"))
        self.assertEqual(item["meta"].get("contentChars"), len(long_summary))
        self.assertTrue(item["text"].startswith("开头亮点头部"))
        self.assertTrue(item["text"].endswith("尾部亮点"))
        self.assertIn("内容过长", item["text"])

    def test_collect_pagination_guards_and_detail_failures(self) -> None:
        same_page = self._list_page([], has_more=True, cursor="same", next_cursor="same")
        with mock.patch.object(
            dedao.getnote_api, "resolve_api_key", return_value="fake-collect-key-3"
        ), mock.patch.object(
            dedao.getnote_api, "note_list", return_value=same_page
        ) as fake_list:
            self.assertEqual(dedao.collect({}, {}, SINCE, UNTIL), [])
        self.assertEqual(fake_list.call_count, 2)

        # 每页游标都变化时，页数有上限
        calls = {"n": 0}

        def many_pages(*args, **kwargs):
            calls["n"] += 1
            return self._list_page(
                [], has_more=True, cursor="c%d" % calls["n"], next_cursor="c%d" % calls["n"]
            )

        with mock.patch.object(
            dedao.getnote_api, "resolve_api_key", return_value="fake-collect-key-4"
        ), mock.patch.object(
            dedao.getnote_api, "note_list", side_effect=many_pages
        ) as fake_list:
            self.assertEqual(dedao.collect({}, {}, SINCE, UNTIL), [])
        self.assertEqual(fake_list.call_count, dedao.API_MAX_PAGES)

        # 详情 401 中止并保留人话错误、不带 Key
        key = "fake-collect-key-5"
        page = self._list_page([self._note("n1")], has_more=False)
        with mock.patch.object(
            dedao.getnote_api, "resolve_api_key", return_value=key
        ), mock.patch.object(
            dedao.getnote_api, "note_list", return_value=page
        ), mock.patch.object(
            dedao.getnote_api,
            "note_detail",
            side_effect=dedao.getnote_api.GetnoteError(
                "得到大脑 API Key 无效或已过期，请重新获取并填写", status=401, kind="auth"
            ),
        ):
            with self.assertRaises(RuntimeError) as ctx:
                dedao.collect({}, {}, SINCE, UNTIL)
        self.assertIn("API Key", str(ctx.exception))
        self.assertNotIn(key, str(ctx.exception))

        # 详情非鉴权失败：使用列表数据继续，并记录错误摘要
        with mock.patch.object(
            dedao.getnote_api, "resolve_api_key", return_value="fake-collect-key-6"
        ), mock.patch.object(
            dedao.getnote_api, "note_list", return_value=page
        ), mock.patch.object(
            dedao.getnote_api,
            "note_detail",
            side_effect=dedao.getnote_api.GetnoteError("读取详情失败", status=500, kind="server"),
        ):
            items = dedao.collect({}, {}, SINCE, UNTIL)
        self.assertEqual(len(items), 1)
        self.assertEqual(items[0]["text"], "总结-n1")
        self.assertIn("读取详情失败", items[0]["meta"]["detailError"])

    def test_standalone_no_key_raises_and_legacy_cli_path_still_works(self) -> None:
        with mock.patch.object(
            dedao.getnote_api, "resolve_api_key", return_value=""
        ), mock.patch.object(
            dedao.getnote_api, "is_standalone_mode", return_value=True
        ), mock.patch.object(
            dedao, "_getnote_exe", side_effect=AssertionError("独立版无 Key 不应调用 CLI")
        ):
            with self.assertRaises(RuntimeError) as ctx:
                dedao.collect({}, {}, SINCE, UNTIL)
        self.assertIn("API Key", str(ctx.exception))

        # 非独立版且没有 Key：保留旧 getnote CLI（列表 + 详情）
        list_payload = {
            "success": True,
            "data": {
                "notes": [
                    {
                        "note_id": "cli1",
                        "title": "旧 CLI 笔记",
                        "created_at": "2026-12-29 10:00:00",
                    }
                ],
                "has_more": False,
            },
        }
        detail_payload = {
            "success": True,
            "data": {
                "note": {
                    "note_id": "cli1",
                    "title": "旧 CLI 笔记",
                    "content": "旧 CLI 拿到的总结",
                    "created_at": "2026-12-29 10:00:00",
                }
            },
        }
        procs = [
            subprocess.CompletedProcess([], 0, json.dumps(list_payload), ""),
            subprocess.CompletedProcess([], 0, json.dumps(detail_payload), ""),
        ]
        with mock.patch.object(
            dedao.getnote_api, "resolve_api_key", return_value=""
        ), mock.patch.object(
            dedao.getnote_api, "is_standalone_mode", return_value=False
        ), mock.patch.object(
            dedao, "_getnote_exe", return_value="/usr/bin/getnote"
        ), mock.patch.object(
            dedao.subprocess, "run", side_effect=procs
        ) as fake_run:
            items = dedao.collect({}, {}, SINCE, UNTIL)
        self.assertEqual(len(items), 1)
        self.assertEqual(items[0]["text"], "旧 CLI 拿到的总结")
        self.assertIn("notes", fake_run.call_args_list[0][0][0])
        self.assertIn("--created-from", fake_run.call_args_list[0][0][0])
        self.assertEqual(
            fake_run.call_args_list[1][0][0],
            ["/usr/bin/getnote", "note", "cli1", "-o", "json"],
        )

    def test_check_environment_depends_on_api_key_in_standalone(self) -> None:
        with mock.patch.object(
            dedao.getnote_api, "resolve_api_key", return_value=""
        ), mock.patch.object(
            dedao.getnote_api, "is_standalone_mode", return_value=True
        ), mock.patch.object(
            dedao.shutil, "which", side_effect=AssertionError("不应查找 getnote CLI")
        ):
            missing = dedao.check_environment({}, {})
        self.assertFalse(missing["ok"])
        self.assertEqual(missing["missing"], ["得到大脑 API Key"])
        self.assertTrue(missing["version_ok"])
        self.assertEqual(missing["configType"], "official_api")
        self.assertEqual(missing["configTypeLabel"], "官方 API / Token")
        self.assertIn("得到大脑 API Key", missing["message"])

        with mock.patch.object(
            dedao.getnote_api, "resolve_api_key", return_value=KEY
        ), mock.patch.object(
            dedao.getnote_api, "is_standalone_mode", return_value=True
        ), mock.patch.object(
            dedao.shutil, "which", side_effect=AssertionError("有 Key 不应查找 CLI")
        ):
            ready = dedao.check_environment({}, {})
        self.assertTrue(ready["ok"])
        self.assertEqual(ready["missing"], [])
        self.assertTrue(ready["version_ok"])
        self.assertEqual(ready["configTypeLabel"], "官方 API / Token")
        self.assertNotIn(KEY, json.dumps(ready, ensure_ascii=False))


if __name__ == "__main__":
    unittest.main(verbosity=2)
