#!/usr/bin/env python3
"""SecretStore 多命名密钥的静态检查：不启动 Android，只核对 Java 源码契约。"""

from __future__ import annotations

import re
import unittest
from pathlib import Path

REPO = Path(__file__).resolve().parents[2]
PRIMARY = REPO / "daily-mind-app" / "app" / "src" / "main" / "java"
SECRET_STORE = PRIMARY / "com" / "xiaomazz" / "dailymind" / "SecretStore.java"


def method_body(source: str, name: str) -> str:
    """按花括号配对截取方法体；允许 throws 子句跟在参数表后。"""
    pattern = (
        r"\b"
        + re.escape(name)
        + r"\s*\([^)]*\)\s*(?:throws\s+[\w.,\s]+)?\{"
    )
    match = re.search(pattern, source)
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


class AndroidSecretStoreTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls.java = SECRET_STORE.read_text(encoding="utf-8")

    def test_public_named_secret_methods_exist(self) -> None:
        # Chaquopy 只能调用 public 方法
        self.assertRegex(
            self.java,
            r"public\s+String\s+get_secret\s*\(\s*String\s+name\s*\)\s*\{",
        )
        self.assertRegex(
            self.java,
            r"public\s+void\s+set_secret\s*\(\s*String\s+name\s*,\s*String\s+value\s*\)\s*\{",
        )
        # 旧方法保留
        self.assertRegex(self.java, r"public\s+String\s+get_api_key\s*\(\s*\)\s*\{")
        self.assertRegex(
            self.java, r"public\s+void\s+set_api_key\s*\(\s*String\s+key\s*\)\s*\{"
        )

    def test_model_reuses_legacy_pref_key(self) -> None:
        self.assertRegex(self.java, r'PREF_KEY\s*=\s*"encrypted"')
        self.assertRegex(self.java, r'PREF_KEY_PREFIX\s*=\s*"encrypted_"')
        mapping = method_body(self.java, "prefKeyFor")
        self.assertIn('if ("model".equals(normalized)) return PREF_KEY;', mapping)
        self.assertIn("return PREF_KEY_PREFIX + normalized;", mapping)
        # 旧 get_api_key/set_api_key 委托给 model，旧密文继续能读
        self.assertIn('return get_secret("model");', self.java)
        self.assertIn('set_secret("model", key);', self.java)
        self.assertLess(
            mapping.index('"model"'),
            mapping.index("PREF_KEY_PREFIX + normalized"),
        )

    def test_empty_or_null_clears_entry(self) -> None:
        setter = method_body(self.java, "set_secret")
        self.assertIn("if (value == null || value.isEmpty())", setter)
        self.assertIn("prefs().edit().remove(prefKey).apply();", setter)
        self.assertRegex(setter, r"return;")
        # 空名字直接忽略，不读不写
        self.assertIn("if (prefKey == null) return;", setter)
        getter = method_body(self.java, "get_secret")
        self.assertIn("if (prefKey == null) return \"\";", getter)
        self.assertIn("if (enc == null || enc.isEmpty()) return \"\";", getter)

    def test_no_plaintext_written_or_logged(self) -> None:
        # 全文件只有一处 putString，且写入的必须是 encrypt(...) 的密文
        writes = re.findall(r"putString\([^\n]*", self.java)
        self.assertEqual(len(writes), 1, f"意外的明文写入：{writes}")
        self.assertIn("encrypt(value)", writes[0])
        self.assertNotRegex(writes[0], r"putString\([^,]+,\s*(value|key|name|plain)\s*\)")
        # 设置方法只能写密文；解密失败/空值都返回空串
        setter = method_body(self.java, "set_secret")
        self.assertIn("prefs().edit().putString(prefKey, encrypt(value)).apply();", setter)
        getter = method_body(self.java, "get_secret")
        self.assertIn("return decrypt(enc);", getter)
        self.assertIn("catch (Throwable", getter)
        self.assertRegex(getter, r'return "";')
        self.assertIn("catch (Throwable", setter)
        # 任何日志/打印都不能输出密钥明文
        for forbidden in (
            "android.util.Log",
            "Log.d(",
            "Log.e(",
            "Log.i(",
            "Log.w(",
            "System.out",
            "printStackTrace",
        ):
            self.assertNotIn(forbidden, self.java, f"不应输出日志：{forbidden}")
        # 方法内不能把异常抛给 Python
        for name in ("get_secret", "set_secret"):
            body = method_body(self.java, name)
            self.assertNotIn("throw ", body)

    def test_shared_keystore_key_and_name_validation(self) -> None:
        # 继续用同一个 Keystore alias，命名密钥共用一把 AES-GCM Key
        self.assertRegex(self.java, r'KEY_ALIAS\s*=\s*"dailymind_model_api_key"')
        self.assertRegex(self.java, r'PREFS\s*=\s*"daily_mind_secret"')
        self.assertEqual(self.java.count("new KeyGenParameterSpec.Builder(KEY_ALIAS"), 1)
        self.assertIn("ks.containsAlias(KEY_ALIAS)", self.java)
        get_key = method_body(self.java, "getKey")
        self.assertIn("KEY_ALIAS", get_key)
        encrypt = method_body(self.java, "encrypt")
        self.assertIn("cipher.init(Cipher.ENCRYPT_MODE, getKey())", encrypt)
        decrypt = method_body(self.java, "decrypt")
        self.assertIn("cipher.init(Cipher.DECRYPT_MODE, getKey(),", decrypt)
        # get_secret/set_secret 不各自建 Key，统一走 encrypt/decrypt
        self.assertNotIn("KeyGenerator", method_body(self.java, "get_secret"))
        self.assertNotIn("KeyGenerator", method_body(self.java, "set_secret"))

        validator = method_body(self.java, "normalizeName")
        self.assertIn("if (name == null) return \"\";", validator)
        self.assertIn("name.trim().toLowerCase(Locale.ROOT)", validator)
        self.assertIn("normalized.length() > MAX_NAME_LENGTH", validator)
        self.assertIn("c >= 'a' && c <= 'z'", validator)
        self.assertIn("c >= '0' && c <= '9'", validator)
        self.assertIn("c == '_'", validator)
        self.assertIn("c == '-'", validator)
        self.assertRegex(validator, r"if \(!allowed\) return \"\";")

        mapping = method_body(self.java, "prefKeyFor")
        self.assertIn("String normalized = normalizeName(name);", mapping)
        self.assertIn("if (normalized.isEmpty()) return null;", mapping)


if __name__ == "__main__":
    unittest.main()
