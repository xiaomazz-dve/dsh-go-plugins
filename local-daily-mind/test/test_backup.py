#!/usr/bin/env python3
"""阶段 5 数据安全离线测试：备份/导出/恢复/快照/清除/墓碑/脱敏。

只读写临时目录，不联网、不调用模型。AES-256-GCM 用 NIST 标准向量校验。
"""

from __future__ import annotations

import importlib
import io
import json
import os
import sys
import tempfile
import unittest
import zipfile
from pathlib import Path
from unittest import mock

BACKEND = Path(__file__).resolve().parents[1] / "backend"
API_KEY = "sk-test-secret-12345678"


class BackupTest(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory()
        root = Path(self.tmp.name)
        self.env = mock.patch.dict(
            os.environ,
            {
                "DAILY_MIND_DIR": self.tmp.name,
                "DAILY_MIND_SECRET_PATH": str(root / "model-secret.json"),
                "DAILY_MIND_STANDALONE": "1",
                "DSH_HOME": str(root / "dsh-home"),
                "DSH_CREDENTIALS_PATH": str(root / "none.yml"),
                "DSH_LEARN_SPACE_ROOT": str(root / "learn-space"),
            },
        )
        self.env.start()
        if str(BACKEND) not in sys.path:
            sys.path.insert(0, str(BACKEND))
        import aesgcm
        import daily_mind
        import personalize
        import backup
        import agent_tools
        import agent

        self.aesgcm = aesgcm
        self.dm = importlib.reload(daily_mind)
        self.personalize = importlib.reload(personalize)
        self.backup = importlib.reload(backup)
        self.tools = importlib.reload(agent_tools)
        self.agent = importlib.reload(agent)
        # 离线测试把 scrypt 成本调低，加快速度；默认导出仍用 2**15。
        self.backup.KDF_N = 2 ** 12
        self.dm.init_config(force=True)
        self.cfg = self.dm.load_config()

    def tearDown(self) -> None:
        self.env.stop()
        self.tmp.cleanup()

    # ------------------------------------------------------------ helpers
    def _seed(self) -> None:
        items = [
            {
                "id": "item-a",
                "source": "manual",
                "kind": "note",
                "title": "A",
                "text": "第一条记录",
                "createdAt": "2026-12-20T09:00:00+08:00",
            },
            {
                "id": "item-b",
                "source": "manual",
                "kind": "note",
                "title": "B",
                "text": "第二条记录",
                "createdAt": "2026-12-21T09:00:00+08:00",
            },
        ]
        self.dm.append_items([self.dm.normalize_item(it, self.cfg) for it in items], self.cfg)
        self.dm.DAILY_DIR.mkdir(parents=True, exist_ok=True)
        day = "2026-12-21"
        (self.dm.DAILY_DIR / f"{day}.json").write_text(
            json.dumps(
                {
                    "date": day,
                    "summary": "一条真实的小结",
                    "todos": ["做一件事"],
                    "sections": [],
                    "learning": {"candidates": []},
                },
                ensure_ascii=False,
            ),
            encoding="utf-8",
        )
        self.dm.update_topics(self.cfg, {"action": "add", "title": "学 Python"})

    # ------------------------------------------------------------ crypto
    def test_aes_gcm_matches_nist_vectors(self) -> None:
        aes = self.aesgcm
        self.assertEqual(aes._SBOX[0], 0x63)
        self.assertEqual(aes._SBOX[1], 0x7C)
        self.assertEqual(aes._SBOX[0x53], 0xED)
        words = aes._expand_key(bytes(range(32)))
        block = aes._encrypt_block(words, bytes.fromhex("00112233445566778899aabbccddeeff"))
        self.assertEqual(block.hex(), "8ea2b7ca516745bfeafc49904b496089")

        key = bytes(32)
        nonce = bytes(12)
        ct, tag = aes.encrypt(key, nonce, b"")
        self.assertEqual(ct, b"")
        self.assertEqual(tag.hex(), "530f8afbc74536b9a963b4f1c4cb738b")
        ct, tag = aes.encrypt(key, nonce, bytes(16))
        self.assertEqual(ct.hex(), "cea7403d4d606b6e074ec5d3baf39d18")
        self.assertEqual(tag.hex(), "d0d1c8a799996bf0265b98b5d48ab919")
        with self.assertRaises(ValueError):
            aes.decrypt(key, nonce, ct, bytes(16))

        ct2, tag2 = aes.encrypt(bytes(range(32)), bytes(range(12)), b"hello world" * 3, b"meta")
        self.assertEqual(
            aes.decrypt(bytes(range(32)), bytes(range(12)), ct2, tag2, b"meta"),
            b"hello world" * 3,
        )
        with self.assertRaises(ValueError):
            aes.decrypt(bytes(range(32)), bytes(range(12)), ct2, tag2, b"other")

    # ------------------------------------------------------------ backup
    def test_backup_roundtrip_manifest_and_no_secrets(self) -> None:
        self._seed()
        raw = self.dm.read_raw_config()
        raw.setdefault("model", {})["apiKey"] = API_KEY
        raw["sources"] = {
            "deepseek": {"enabled": False, "adbSerial": "127.0.0.1:5555", "scheduleMode": "daily"}
        }
        self.dm.write_config_file(raw)

        with self.assertRaises(self.backup.BackupError) as ctx:
            self.backup.create_backup(password="")
        self.assertEqual(ctx.exception.kind, "password-required")

        blob = self.backup.create_backup(password="my-backup-pass-1", include_settings=True)
        with zipfile.ZipFile(io.BytesIO(blob)) as zf:
            names = set(zf.namelist())
        self.assertEqual(names, {"header.json", "payload.bin"})
        self.assertLess(len(blob), 4 * 1024 * 1024)
        meta = self.backup.inspect_backup(blob, "my-backup-pass-1")
        self.assertTrue(meta["encrypted"])
        self.assertEqual(meta["counts"]["inbox"], 2)
        self.assertEqual(meta["counts"]["daily"], 1)
        self.assertIn("inbox.jsonl", meta["files"])
        self.assertIn("config.json", meta["files"])
        config = json.loads(meta["files"]["config.json"].decode("utf-8"))
        self.assertNotIn("apiKey", config.get("model", {}))
        self.assertNotIn("adbSerial", config.get("sources", {}).get("deepseek", {}))
        self.assertNotIn(API_KEY.encode(), blob)
        self.assertNotIn("第一条记录".encode("utf-8"), blob)

        with self.assertRaises(self.backup.BackupError) as ctx:
            self.backup.inspect_backup(blob, "wrong-pass-123")
        self.assertEqual(ctx.exception.kind, "bad-password")
        with self.assertRaises(self.backup.BackupError) as ctx:
            self.backup.inspect_backup(blob, "")
        self.assertEqual(ctx.exception.kind, "password-required")

        plain = self.backup.create_backup(
            password="", include_settings=False, allow_unencrypted=True
        )
        plain_meta = self.backup.inspect_backup(plain, "")
        self.assertFalse(plain_meta["encrypted"])
        self.assertNotIn("config.json", plain_meta["files"])

    def test_tampered_backup_is_rejected(self) -> None:
        self._seed()
        blob = self.backup.create_backup(password="tamper-pass-1")
        entries = {}
        with zipfile.ZipFile(io.BytesIO(blob)) as zf:
            for name in zf.namelist():
                entries[name] = zf.read(name)
        payload = bytearray(entries["payload.bin"])
        payload[0] ^= 0x01
        entries["payload.bin"] = bytes(payload)
        buf = io.BytesIO()
        with zipfile.ZipFile(buf, "w") as zf:
            for name, data in entries.items():
                zf.writestr(name, data)
        with self.assertRaises(self.backup.BackupError) as ctx:
            self.backup.inspect_backup(buf.getvalue(), "tamper-pass-1")
        self.assertEqual(ctx.exception.kind, "corrupt")
        with self.assertRaises(self.backup.BackupError):
            self.backup.inspect_backup(b"not a zip", "")
        with self.assertRaises(self.backup.BackupError) as ctx:
            self.backup.create_backup(password="12345678")
        self.assertEqual(ctx.exception.kind, "weak-password")

    # ------------------------------------------------------------ merge/restore
    def test_merge_delete_first_and_undo(self) -> None:
        self._seed()
        blob = self.backup.create_backup(password="merge-pass-123", include_settings=True)
        self.dm.delete_item_inbox(self.cfg, "item-a")
        self.assertTrue(self.dm.DELETED_PATH.exists())
        extra = self.dm.normalize_item(
            {
                "id": "item-c",
                "source": "manual",
                "kind": "note",
                "title": "C",
                "text": "备份之后新加的",
                "createdAt": "2026-12-22T09:00:00+08:00",
            },
            self.cfg,
        )
        self.dm.append_items([extra], self.cfg)

        preview = self.backup.preview_backup(blob, "merge-pass-123")
        self.assertEqual(preview["counts"]["inbox"], 2)
        self.assertGreaterEqual(preview["diff"]["inbox"]["new"], 1)

        res = self.backup.restore_backup(
            blob, "merge-pass-123", mode="merge", include_settings=False
        )
        self.assertTrue(res["ok"])
        ids = {it["id"] for it in self.dm.load_inbox()}
        self.assertNotIn("item-a", ids)  # 删除优先：备份里的 A 不复活
        self.assertIn("item-b", ids)
        self.assertIn("item-c", ids)
        self.assertEqual(res["counts"]["inbox"], 2)
        self.assertTrue(res["canUndo"])
        self.assertTrue(res["snapshotId"].startswith("snap-pre-restore-"))

        undo = self.backup.undo_last_restore()
        self.assertTrue(undo["ok"])
        ids2 = {it["id"] for it in self.dm.load_inbox()}
        self.assertIn("item-c", ids2)
        self.assertNotIn("item-a", ids2)
        with self.assertRaises(self.backup.BackupError):
            self.backup.undo_last_restore()

    def test_replace_restore_and_undo(self) -> None:
        self._seed()
        blob = self.backup.create_backup(password="replace-pass-1", include_settings=False)
        self.dm.delete_item_inbox(self.cfg, "item-b")
        self.assertEqual({it["id"] for it in self.dm.load_inbox()}, {"item-a"})
        res = self.backup.restore_backup(
            blob, "replace-pass-1", mode="replace", include_settings=False
        )
        self.assertEqual(res["mode"], "replace")
        self.assertEqual({it["id"] for it in self.dm.load_inbox()}, {"item-a", "item-b"})
        undo = self.backup.undo_last_restore()
        self.assertTrue(undo["ok"])
        self.assertEqual({it["id"] for it in self.dm.load_inbox()}, {"item-a"})

    def test_replace_history_and_settings_are_not_adopted_by_default(self) -> None:
        self._seed()
        blob = self.backup.create_backup(password="history-pass-1", include_settings=True)
        self.dm.delete_item_inbox(self.cfg, "item-a")
        res = self.backup.restore_backup(
            blob, "history-pass-1", mode="merge", include_settings=False
        )
        self.assertFalse(res["settingsApplied"])
        self.assertNotIn("item-a", {it["id"] for it in self.dm.load_inbox()})
        # 备份里旧的 topic 还在；删除主题后不应被旧备份复活
        topics = self.dm.load_topics()["items"]
        self.assertEqual(len(topics), 1)
        tid = topics[0]["id"]
        self.dm.update_topics(self.cfg, {"action": "delete", "id": tid})
        res2 = self.backup.restore_backup(
            blob, "history-pass-1", mode="merge", include_settings=False
        )
        self.assertTrue(res2["ok"])
        self.assertEqual(self.dm.load_topics()["items"], [])

    # ------------------------------------------------------------ snapshots/clear
    def test_snapshot_restore_and_clear_all(self) -> None:
        self._seed()
        (Path(self.tmp.name) / "migration.json").write_text("{}", encoding="utf-8")
        snap = self.backup.create_snapshot("manual")
        self.assertTrue(snap["id"].startswith("snap-manual-"))
        self.dm.delete_item_inbox(self.cfg, "item-a")
        restored = self.backup.restore_snapshot(snap["id"])
        self.assertTrue(restored["ok"])
        self.assertEqual({it["id"] for it in self.dm.load_inbox()}, {"item-a", "item-b"})

        with self.assertRaises(self.backup.BackupError):
            self.backup.clear_all_user_data(confirm=False)
        cleared = self.backup.clear_all_user_data(confirm=True)
        self.assertTrue(cleared["ok"])
        self.assertEqual(self.dm.load_inbox(), [])
        self.assertFalse(self.dm.DELETED_PATH.exists())
        # 清空后的语义是「没有任何个人数据文件残留」，而不是「目录必须不存在」：
        # 空目录不算个人数据，backend 下一次 load_config()/ensure_dirs() 也会按需重建 daily/。
        # 所以这里逐个目录扫描，要求 daily/backups 等目录里一个文件都不剩（目录可以存在或不存在）。
        root = Path(self.tmp.name)
        leftovers = []
        for name in (
            "daily",
            "weekly",
            "replies",
            "thinking",
            "plans",
            "agent",
            "backups",
            "conflicts",
        ):
            folder = root / name
            if folder.is_dir():
                leftovers.extend(
                    str(path.relative_to(root)) for path in folder.rglob("*") if path.is_file()
                )
        self.assertEqual(leftovers, [])
        for name in (
            "inbox.jsonl",
            "deleted.jsonl",
            "actions.json",
            "topics.json",
            "run.log",
            "status.json",
            "agent_ops.db",
            "restore-last.json",
            "restore.journal",
        ):
            self.assertFalse((root / name).exists(), f"清空后不应该残留 {name}")
        self.assertEqual(sum(int(v or 0) for v in cleared["counts"].values()), 0)
        # 清空后配置回到默认（显式写入一份默认配置，避免沿用旧设置或旧 Key）
        self.assertTrue((root / "config.json").is_file())
        # 保留迁移标记，避免下次启动又弹出一次旧数据迁移
        self.assertTrue((Path(self.tmp.name) / "migration.json").exists())
        cfg = self.dm.load_config()
        self.assertEqual(cfg["personalization"]["aiName"], "AI 助手")
        self.assertFalse(cfg["privacy"]["aiConsent"])
        self.assertEqual(cfg["sources"], {})

    def test_auto_snapshot_once_per_day(self) -> None:
        self._seed()
        first = self.backup.auto_snapshot_if_due()
        self.assertTrue(first["created"])
        second = self.backup.auto_snapshot_if_due()
        self.assertFalse(second["created"])
        stats = self.backup.data_stats()
        self.assertGreaterEqual(stats["snapshots"]["autoCount"], 1)
        self.assertEqual(stats["counts"]["inbox"], 2)

    # ------------------------------------------------------------ redaction
    def test_secret_not_written_to_log(self) -> None:
        self.dm.log(f"test key {API_KEY} Authorization: Bearer abcdefgh12345678")
        text = self.dm.LOG_PATH.read_text(encoding="utf-8")
        self.assertNotIn(API_KEY, text)
        self.assertNotIn("abcdefgh12345678", text)
        self.assertIn("已脱敏", text)


if __name__ == "__main__":
    unittest.main(verbosity=2)
