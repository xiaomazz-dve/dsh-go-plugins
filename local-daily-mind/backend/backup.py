"""今日大脑 · 备份 / 导出 / 恢复 / 快照 / 清除（阶段 5）。

设计要点（对照 phase0/04 第 6-8 节、phase0/05 第 4 节）：
- `.dmbackup` 是 ZIP 容器，内含 manifest.json（版本、时间、文件清单、sha256、条数）
  与 data/ 下的用户数据；默认用口令加密（scrypt + AES-256-GCM，纯标准库实现见 aesgcm.py）。
- 绝不导出：模型 API Key、Keystore 密文、凭据、日志、设备串号、运行状态与调试快照。
- 恢复：预检 → 写出快照（还原点）→ 暂存 → 校验 → 逐文件原子替换（restore.journal 可撤销）
  → 记录 restore-last.json，7 天内可撤销；任何一步失败/中断都回滚到还原点。
- 合并：按 id / 文件主键；删除优先（deleted.jsonl 墓碑）；无法判定时保留当前并把另一份
  另存到 conflicts/，不静默丢。
- 修改前不认识的字段不覆盖；模型地址变化时清除旧 Key，避免把 Key 发往新地址。
"""

from __future__ import annotations

import base64
import copy
import hashlib
import io
import json
import os
import re
import shutil
import time
import uuid
import zipfile
from datetime import datetime, timedelta

import aesgcm

FORMAT = "dmbackup"
FORMAT_VERSION = 1
SCHEMA_VERSION = 1
APP_VERSION = "2.0"

KDF_N = 2 ** 15
KDF_R = 8
KDF_P = 1
SCRYPT_MAXMEM = 256 * 1024 * 1024

MAX_BACKUP_BYTES = 64 * 1024 * 1024
MAX_UNZIPPED = 128 * 1024 * 1024
MAX_ENTRIES = 4000
MAX_SINGLE_FILE = 64 * 1024 * 1024
MAX_PASSWORD = 200
MIN_PASSWORD = 8

UNDO_DAYS = 7

_DATA_DIRS = ("daily", "weekly", "replies", "thinking", "plans", "agent/conversations")
_ROOT_FILES = ("inbox.jsonl", "deleted.jsonl", "actions.json", "topics.json")
_SNAPSHOT_KEEP = {"auto": 3, "manual": 2, "pre-restore": 3}
_SNAPSHOT_ID_RE = re.compile(r"^snap-(auto|manual|pre-restore)-\d{8}-\d{6}-[0-9a-f]{4}$")

_SETTING_KEYS = (
    "enabled",
    "timezone",
    "summaryTime",
    "windowMode",
    "model",
    "categories",
    "sources",
    "maxItemsPerSummary",
    "maxCharsPerItem",
    "maxCharsPerConversation",
    "linkImport",
    "dedaoClientId",
    "personalization",
    "privacy",
)
_SOURCE_PRIVATE_KEYS = ("adbSerial", "androidUser", "autoVpn", "apiKeyEnv", "apiKey")
_DATA_SOURCE_PRIVATE_KEYS = ("adbSerial", "androidUser", "autoVpn", "apiKeyEnv", "apiKey")


class BackupError(ValueError):
    """带错误类型的备份错误；HTTP 层转成 {error, errorKind}。"""

    def __init__(self, kind: str, message: str):
        super().__init__(message)
        self.kind = str(kind or "invalid")
        self.message = str(message or "操作没有成功")


def _dm():
    import daily_mind

    return daily_mind


def _base():
    return _dm().BASE_DIR


def _now_iso() -> str:
    try:
        dm = _dm()
        cfg = dm.load_config()
        return dm.iso(dm.now_local(cfg))
    except Exception:  # noqa: BLE001
        return datetime.now().astimezone().isoformat(timespec="seconds")


def _now_dt() -> datetime:
    try:
        dm = _dm()
        cfg = dm.load_config()
        return dm.now_local(cfg)
    except Exception:  # noqa: BLE001
        return datetime.now().astimezone()


def _sha256(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def _b64e(data: bytes) -> str:
    return base64.b64encode(data).decode("ascii")


def _b64d(text: str) -> bytes:
    return base64.b64decode(str(text or "").encode("ascii"))


def _stamp() -> str:
    return datetime.now().strftime("%Y%m%d-%H%M%S")


# ------------------------------------------------------------------ whitelist
def _is_data_rel(rel: str) -> bool:
    rel = str(rel or "")
    if rel in _ROOT_FILES:
        return True
    for directory in _DATA_DIRS:
        if rel.startswith(directory + "/"):
            rest = rel[len(directory) + 1 :]
            if rest and "/" not in rest and not rest.startswith(".") and rest.endswith((".json", ".md")):
                return True
    return False


def _is_any_rel(rel: str) -> bool:
    return _is_data_rel(rel) or rel == "config.json"


def _iter_disk_rels() -> list[str]:
    base = _base()
    rels: list[str] = []
    for name in _ROOT_FILES:
        if (base / name).is_file():
            rels.append(name)
    for directory in _DATA_DIRS:
        folder = base / directory
        if not folder.is_dir():
            continue
        try:
            children = sorted(folder.iterdir())
        except OSError:
            continue
        for child in children:
            if child.is_file() and not child.name.startswith(".") and child.suffix in (".json", ".md"):
                rels.append(f"{directory}/{child.name}")
    return rels


def _collect_data_files() -> dict[str, bytes]:
    base = _base()
    out: dict[str, bytes] = {}
    for rel in _iter_disk_rels():
        try:
            out[rel] = (base / rel).read_bytes()
        except OSError:
            continue
    return out


def _collect_files(include_settings: bool = True) -> dict[str, bytes]:
    files = _collect_data_files()
    base = _base()
    if include_settings and (base / "config.json").is_file():
        try:
            raw = json.loads((base / "config.json").read_text(encoding="utf-8"))
            if not isinstance(raw, dict):
                raw = {}
        except (OSError, ValueError):
            raw = {}
        files["config.json"] = (
            json.dumps(sanitize_settings(raw), ensure_ascii=False, indent=2) + "\n"
        ).encode("utf-8")
    return files


# ------------------------------------------------------------------ settings sanitize
def sanitize_settings(raw: dict) -> dict:
    """导出/备份用的配置文件：只保留白名单设置，去掉所有密钥与设备标识。"""
    raw = raw if isinstance(raw, dict) else {}
    out: dict = {}
    for key in _SETTING_KEYS:
        if key in raw:
            out[key] = copy.deepcopy(raw[key])
    model = out.get("model")
    if isinstance(model, dict):
        for bad in ("apiKey", "apiKeyEnv", "auth"):
            model.pop(bad, None)
    sources = out.get("sources")
    if isinstance(sources, dict):
        clean_sources = {}
        for name, source_cfg in sources.items():
            if not isinstance(source_cfg, dict):
                continue
            item = copy.deepcopy(source_cfg)
            for bad in _SOURCE_PRIVATE_KEYS:
                item.pop(bad, None)
            clean_sources[str(name)] = item
        out["sources"] = clean_sources
    privacy = out.get("privacy")
    if isinstance(privacy, dict):
        # 同意状态是设备/用户行为，不随备份带走
        privacy.pop("aiConsent", None)
        privacy.pop("aiConsentAt", None)
    if isinstance(out.get("model"), dict):
        out["model"].pop("apiKey", None)
    return out


def _merge_settings(current: dict, incoming: dict) -> dict:
    """把备份里的设置并入当前设置；永远保留当前设备的 AI 同意状态。"""
    out = copy.deepcopy(current) if isinstance(current, dict) else {}
    incoming = incoming if isinstance(incoming, dict) else {}
    current_priv = out.get("privacy") if isinstance(out.get("privacy"), dict) else {}
    for key, value in incoming.items():
        if key not in _SETTING_KEYS:
            continue
        if key == "privacy":
            merged = copy.deepcopy(value) if isinstance(value, dict) else {}
            for consent_key in ("aiConsent", "aiConsentAt"):
                if consent_key in current_priv:
                    merged[consent_key] = current_priv[consent_key]
            out["privacy"] = merged
        elif key == "model":
            model = copy.deepcopy(value) if isinstance(value, dict) else {}
            for bad in ("apiKey", "apiKeyEnv"):
                model.pop(bad, None)
            out["model"] = model
        else:
            out[key] = copy.deepcopy(value)
    return out


def _clear_model_key() -> None:
    dm = _dm()
    try:
        setter = getattr(dm, "_provider_set_api_key", None)
        if callable(setter):
            setter("")
    except Exception:  # noqa: BLE001
        pass
    if not getattr(dm, "STANDALONE", False):
        try:
            secrets = dm.read_secrets()
            if isinstance(secrets, dict) and secrets.pop("modelApiKey", None) is not None:
                dm.write_secrets(secrets)
        except Exception:  # noqa: BLE001
            pass


# ------------------------------------------------------------------ json helpers
def _parse_jsonl(data: bytes) -> list[dict]:
    items: list[dict] = []
    try:
        text = data.decode("utf-8", errors="replace")
    except Exception:  # noqa: BLE001
        return items
    for line in text.splitlines():
        line = line.strip()
        if not line:
            continue
        try:
            obj = json.loads(line)
        except ValueError:
            continue
        if isinstance(obj, dict) and obj.get("id"):
            items.append(obj)
    return items


def _dump_jsonl(items: list[dict]) -> bytes:
    text = "\n".join(json.dumps(item, ensure_ascii=False) for item in items)
    if text:
        text += "\n"
    return text.encode("utf-8")


def _parse_json_obj(data: bytes | None) -> dict:
    if not data:
        return {}
    try:
        obj = json.loads(data.decode("utf-8"))
    except (ValueError, UnicodeDecodeError):
        return {}
    return obj if isinstance(obj, dict) else {}


def _dump_jsonObj(obj: dict) -> bytes:
    return (json.dumps(obj, ensure_ascii=False, indent=2) + "\n").encode("utf-8")


def _counts_from_files(files: dict[str, bytes]) -> dict:
    inbox = _parse_jsonl(files.get("inbox.jsonl", b""))
    deleted = _parse_jsonl(files.get("deleted.jsonl", b""))

    def dir_count(prefix: str) -> int:
        return sum(
            1
            for rel in files
            if rel.startswith(prefix) and rel.endswith(".json") and "/" not in rel[len(prefix) :]
        )

    topics = _parse_json_obj(files.get("topics.json"))
    topic_items = topics.get("items") if isinstance(topics.get("items"), list) else []
    actions = _parse_json_obj(files.get("actions.json"))
    action_items = actions.get("items") if isinstance(actions.get("items"), dict) else {}
    return {
        "inbox": len(inbox),
        "deleted": len(deleted),
        "daily": dir_count("daily/"),
        "weekly": dir_count("weekly/"),
        "replies": dir_count("replies/"),
        "thinking": dir_count("thinking/"),
        "plans": dir_count("plans/"),
        "conversations": dir_count("agent/conversations/"),
        "topics": len(topic_items),
        "actions": len(action_items),
    }


# ------------------------------------------------------------------ zip / container
def _zip_read(blob: bytes) -> dict[str, bytes]:
    if not isinstance(blob, (bytes, bytearray)):
        raise BackupError("invalid", "备份文件读取失败")
    if len(blob) > MAX_BACKUP_BYTES:
        raise BackupError("too-large", "备份文件太大了，无法读取")
    try:
        zf = zipfile.ZipFile(io.BytesIO(bytes(blob)))
    except (zipfile.BadZipFile, OSError):
        raise BackupError("invalid", "这不是今日大脑的备份文件") from None
    out: dict[str, bytes] = {}
    total = 0
    try:
        infos = zf.infolist()
    except Exception:  # noqa: BLE001
        zf.close()
        raise BackupError("invalid", "这不是今日大脑的备份文件") from None
    if len(infos) > MAX_ENTRIES:
        zf.close()
        raise BackupError("invalid", "备份文件内容异常，已拒绝")
    for info in infos:
        name = str(info.filename or "")
        if info.is_dir():
            continue
        parts = name.replace("\\", "/").split("/")
        if not name or name.startswith("/") or any(part == ".." for part in parts):
            zf.close()
            raise BackupError("invalid", "备份文件里有不安全的路径，已拒绝")
        mode = (info.external_attr >> 16) & 0o170000
        if mode not in (0, 0o100000):
            zf.close()
            raise BackupError("invalid", "备份文件里有不支持的文件类型，已拒绝")
        if info.file_size > MAX_SINGLE_FILE:
            zf.close()
            raise BackupError("too-large", "备份里的单个文件太大，已拒绝")
        total += info.file_size
        if total > MAX_UNZIPPED:
            zf.close()
            raise BackupError("too-large", "备份解压后太大，已拒绝")
        try:
            with zf.open(info) as fh:
                data = fh.read(info.file_size + 1)
        except Exception:  # noqa: BLE001
            zf.close()
            raise BackupError("corrupt", "备份文件已损坏，无法读取") from None
        if len(data) > info.file_size:
            zf.close()
            raise BackupError("corrupt", "备份文件已损坏，无法读取")
        out[name] = data
    zf.close()
    return out


def _zip_write(entries: list[tuple[str, bytes]], created: datetime | None = None) -> bytes:
    stamp = created or datetime.now()
    date_time = (max(1980, stamp.year), max(1, stamp.month), max(1, stamp.day), stamp.hour, stamp.minute, stamp.second)
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as zf:
        for name, data in entries:
            info = zipfile.ZipInfo(name, date_time=date_time)
            info.compress_type = zipfile.ZIP_DEFLATED
            info.external_attr = 0o100600 << 16
            zf.writestr(info, data)
    return buf.getvalue()


# ------------------------------------------------------------------ password / kdf
def validate_password(password: str) -> str:
    password = str(password or "")
    if len(password) < MIN_PASSWORD:
        raise BackupError("weak-password", f"备份口令至少 {MIN_PASSWORD} 位，请设一个只有你记得住的口令")
    if len(password) > MAX_PASSWORD:
        raise BackupError("weak-password", "备份口令太长了，请用短一点的")
    if password.isdigit():
        raise BackupError("weak-password", "备份口令不要只用数字，建议混合字母、数字或符号")
    if len(set(password)) == 1:
        raise BackupError("weak-password", "备份口令太简单了，换一个更不容易猜的")
    return password


def _derive_key(password: str, salt: bytes, n: int, r: int, p: int) -> bytes:
    return hashlib.scrypt(
        password.encode("utf-8"),
        salt=salt,
        n=int(n),
        r=int(r),
        p=int(p),
        dklen=32,
        maxmem=SCRYPT_MAXMEM,
    )


def _derive_from_header(password: str, encryption: dict) -> bytes:
    params = encryption.get("kdfParams") if isinstance(encryption.get("kdfParams"), dict) else {}
    try:
        n = int(params.get("n") or 0)
        r = int(params.get("r") or 0)
        p = int(params.get("p") or 0)
        salt = _b64d(params.get("salt") or "")
    except Exception:  # noqa: BLE001
        raise BackupError("invalid", "备份文件的口令参数不对，无法读取") from None
    if n < 2 ** 12 or n > 2 ** 17 or n & (n - 1):
        raise BackupError("invalid", "备份文件的口令参数不对，无法读取")
    if r < 1 or r > 16 or p < 1 or p > 4 or len(salt) < 8 or len(salt) > 64:
        raise BackupError("invalid", "备份文件的口令参数不对，无法读取")
    try:
        return _derive_key(password, salt, n, r, p)
    except Exception:  # noqa: BLE001
        raise BackupError("invalid", "备份文件的口令参数不对，无法读取") from None


# ------------------------------------------------------------------ manifest
def _check_meta(meta: dict) -> None:
    if not isinstance(meta, dict) or str(meta.get("format") or "") != FORMAT:
        raise BackupError("invalid", "这不是今日大脑的备份文件")
    try:
        format_version = int(meta.get("formatVersion") or 0)
        schema_version = int(meta.get("schemaVersion") or 0)
    except (TypeError, ValueError):
        raise BackupError("invalid", "备份文件的版本信息不对") from None
    if format_version > FORMAT_VERSION or schema_version > SCHEMA_VERSION:
        raise BackupError("too-new", "这个备份来自更新版本的今日大脑，请先升级应用再恢复")
    if format_version < 1 or schema_version < 1:
        raise BackupError("invalid", "备份文件的版本信息不对")


def _build_inner(files: dict[str, bytes], created: datetime | None = None) -> tuple[bytes, dict]:
    entries_meta = []
    for rel in sorted(files):
        data = files[rel]
        entries_meta.append(
            {"path": "data/" + rel, "size": len(data), "sha256": _sha256(data)}
        )
    manifest = {
        "format": FORMAT,
        "formatVersion": FORMAT_VERSION,
        "schemaVersion": SCHEMA_VERSION,
        "appVersion": APP_VERSION,
        "createdAt": _now_iso(),
        "kind": "backup",
        "includesSettings": "config.json" in files,
        "counts": _counts_from_files(files),
        "files": entries_meta,
    }
    entries = [("manifest.json", _dump_jsonObj(manifest))]
    for rel in sorted(files):
        entries.append(("data/" + rel, files[rel]))
    return _zip_write(entries, created), manifest


def _parse_inner(entries: dict[str, bytes], header: dict | None = None) -> dict:
    if "manifest.json" not in entries:
        raise BackupError("invalid", "这不是今日大脑的备份文件")
    try:
        manifest = json.loads(entries["manifest.json"].decode("utf-8"))
    except (ValueError, UnicodeDecodeError):
        raise BackupError("invalid", "备份文件的清单读不出来，可能已损坏") from None
    if not isinstance(manifest, dict):
        raise BackupError("invalid", "备份文件的清单读不出来，可能已损坏")
    _check_meta(manifest)
    files: dict[str, bytes] = {}
    listed: set[str] = set()
    raw_files = manifest.get("files")
    if not isinstance(raw_files, list):
        raise BackupError("invalid", "备份文件的清单格式不对")
    for entry in raw_files:
        if not isinstance(entry, dict):
            raise BackupError("invalid", "备份文件的清单格式不对")
        path = str(entry.get("path") or "")
        if not path.startswith("data/"):
            raise BackupError("invalid", "备份文件的清单格式不对")
        rel = path[len("data/") :]
        if not _is_any_rel(rel):
            raise BackupError("invalid", "备份里有不支持的文件，已拒绝")
        if rel in listed:
            raise BackupError("invalid", "备份文件的清单有重复项")
        listed.add(rel)
        data = entries.get(path)
        if data is None:
            raise BackupError("corrupt", "备份文件不完整，缺少部分数据")
        try:
            size = int(entry.get("size"))
        except (TypeError, ValueError):
            raise BackupError("invalid", "备份文件的清单格式不对") from None
        if len(data) != size or _sha256(data) != str(entry.get("sha256") or ""):
            raise BackupError("corrupt", "备份文件校验失败，文件可能已损坏")
        files[rel] = data
    for name in entries:
        if name.startswith("data/") and name[len("data/") :] not in listed:
            raise BackupError("invalid", "备份里有清单之外的文件，已拒绝")
    counts = _counts_from_files(files)
    if isinstance(manifest.get("counts"), dict):
        for key, value in manifest["counts"].items():
            if key in counts and int(value or 0) != counts[key]:
                raise BackupError("corrupt", "备份文件的内容和清单对不上，可能已损坏")
    meta = {
        "formatVersion": int(manifest.get("formatVersion") or 1),
        "schemaVersion": int(manifest.get("schemaVersion") or 1),
        "appVersion": str(manifest.get("appVersion") or ""),
        "createdAt": str(manifest.get("createdAt") or ""),
        "includesSettings": bool(manifest.get("includesSettings")) or ("config.json" in files),
        "counts": counts,
        "manifest": manifest,
    }
    if header:
        for key in ("formatVersion", "schemaVersion", "appVersion", "createdAt"):
            if header.get(key) and not meta.get(key):
                meta[key] = header.get(key)
    meta["files"] = files
    return meta


# ------------------------------------------------------------------ create / inspect
def create_backup(password: str = "", include_settings: bool = True, allow_unencrypted: bool = False) -> bytes:
    """导出 `.dmbackup` 字节。默认必须带口令加密；不加密需要调用方显式确认。"""
    password = str(password or "")
    if not password and not allow_unencrypted:
        raise BackupError(
            "password-required",
            "不设口令时，拿到文件的人能看到你的全部记录。请设置备份口令，或明确选择「不加密导出」。",
        )
    if password:
        validate_password(password)
    files = _collect_files(include_settings=include_settings)
    created = _now_dt()
    inner, _manifest = _build_inner(files, created)
    if not password:
        return inner
    salt = os.urandom(16)
    nonce = os.urandom(12)
    key = _derive_key(password, salt, KDF_N, KDF_R, KDF_P)
    ciphertext, tag = aesgcm.encrypt(key, nonce, inner)
    payload = ciphertext + tag
    header = {
        "format": FORMAT,
        "formatVersion": FORMAT_VERSION,
        "schemaVersion": SCHEMA_VERSION,
        "appVersion": APP_VERSION,
        "createdAt": _now_iso(),
        "includesSettings": bool(include_settings),
        "encryption": {
            "cipher": "AES-256-GCM",
            "kdf": "scrypt",
            "kdfParams": {
                "n": KDF_N,
                "r": KDF_R,
                "p": KDF_P,
                "dklen": 32,
                "salt": _b64e(salt),
            },
            "nonce": _b64e(nonce),
            "payloadSha256": _sha256(payload),
        },
    }
    outer = _zip_write(
        [
            ("header.json", _dump_jsonObj(header)),
            ("payload.bin", payload),
        ],
        created,
    )
    return outer


def inspect_backup(blob: bytes, password: str = "") -> dict:
    entries = _zip_read(blob)
    header: dict = {}
    encrypted = False
    if "header.json" in entries and "payload.bin" in entries:
        encrypted = True
        try:
            header = json.loads(entries["header.json"].decode("utf-8"))
        except (ValueError, UnicodeDecodeError):
            raise BackupError("invalid", "备份文件的头信息读不出来，可能已损坏") from None
        if not isinstance(header, dict):
            raise BackupError("invalid", "备份文件的头信息读不出来，可能已损坏")
        _check_meta(header)
        encryption = header.get("encryption") if isinstance(header.get("encryption"), dict) else {}
        if str(encryption.get("cipher") or "") != "AES-256-GCM" or str(encryption.get("kdf") or "") != "scrypt":
            raise BackupError("invalid", "这个备份的加密方式不受支持")
        if not password:
            raise BackupError("password-required", "这个备份有口令保护，请输入导出时设置的备份口令")
        payload = entries["payload.bin"]
        expected = str(encryption.get("payloadSha256") or "")
        if expected and _sha256(payload) != expected:
            raise BackupError("corrupt", "备份文件校验失败，文件可能已损坏")
        if len(payload) < 16:
            raise BackupError("corrupt", "备份文件校验失败，文件可能已损坏")
        try:
            nonce = _b64d(str(encryption.get("nonce") or ""))
            if len(nonce) != 12:
                raise ValueError("bad nonce")
            key = _derive_from_header(password, encryption)
            inner = aesgcm.decrypt(key, nonce, payload[:-16], payload[-16:])
        except BackupError:
            raise
        except Exception:  # noqa: BLE001
            raise BackupError("bad-password", "口令不对，或备份文件已损坏，请再试一次") from None
        inner_entries = _zip_read(inner)
        meta = _parse_inner(inner_entries, header)
    else:
        meta = _parse_inner(entries, None)
    meta["encrypted"] = encrypted
    return meta


# ------------------------------------------------------------------ merge helpers
def _item_edit_time(item: dict) -> str:
    meta = item.get("meta") if isinstance(item.get("meta"), dict) else {}
    return str(meta.get("editedAt") or "")


def _item_time(item: dict) -> str:
    meta = item.get("meta") if isinstance(item.get("meta"), dict) else {}
    for value in (
        meta.get("editedAt"),
        item.get("capturedAt"),
        item.get("createdAt"),
    ):
        if value:
            return str(value)
    return ""


def _choose_inbox(current_item: dict, backup_item: dict) -> tuple[dict, str]:
    cur_time = _item_edit_time(current_item) or _item_time(current_item)
    bak_time = _item_edit_time(backup_item) or _item_time(backup_item)
    if cur_time and bak_time and cur_time != bak_time:
        if bak_time > cur_time:
            return backup_item, "用备份里较新的版本"
        return current_item, "保留当前较新的版本"
    cur_text = str(current_item.get("text") or "")
    bak_text = str(backup_item.get("text") or "")
    if len(bak_text) > len(cur_text):
        return backup_item, "备份里的正文更完整，已采用；当前版本已另存"
    return current_item, "无法判断哪个更新，保留当前；备份版本已另存"


def _save_conflict(ts: str, rel: str, data: bytes) -> str:
    base = _base()
    parts = []
    for part in str(rel or "").replace("\\", "/").split("/"):
        if part in ("", ".", ".."):
            continue
        parts.append(re.sub(r"[^A-Za-z0-9._-]", "_", part)[:120])
    safe = "/".join(parts) or "conflict.bin"
    target = base / "conflicts" / ts / safe
    try:
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(data)
    except OSError:
        return ""
    return f"conflicts/{ts}/{safe}"


def _parse_tombstones(data: bytes) -> dict[tuple[str, str], str]:
    """删除墓碑：{("inbox"|"plan"|"topic", id): deletedAt}；旧数据没有 kind 时按记录处理。"""
    out: dict[tuple[str, str], str] = {}
    for row in _parse_jsonl(data):
        key = str(row.get("id") or "")
        kind = str(row.get("kind") or "inbox")
        at = str(row.get("deletedAt") or "")
        if not key or not at:
            continue
        current = out.get((kind, key), "")
        if at > current:
            out[(kind, key)] = at
    return out


def _dump_tombstones(tombstones: dict[tuple[str, str], str]) -> bytes:
    rows = []
    for (kind, key), at in sorted(tombstones.items(), key=lambda kv: (kv[1], kv[0][0], kv[0][1])):
        row = {"id": key, "deletedAt": at}
        if kind != "inbox":
            row["kind"] = kind
        rows.append(row)
    return _dump_jsonl(rows)


def _merge_inbox(cur_data: bytes, bak_data: bytes, tombstones: dict[str, str], ts: str):
    cur_items = _parse_jsonl(cur_data)
    bak_items = _parse_jsonl(bak_data)
    result: list[dict] = []
    cur_map: dict[str, dict] = {}
    for item in cur_items:
        key = str(item.get("id"))
        if key in cur_map:
            continue
        cur_map[key] = item
        result.append(item)
    stats = {"new": 0, "same": 0, "conflict": 0, "removedByDeleted": 0}
    conflicts: list[dict] = []
    for item in bak_items:
        key = str(item.get("id") or "")
        if not key:
            continue
        if key not in cur_map:
            cur_map[key] = item
            result.append(item)
            stats["new"] += 1
            continue
        old = cur_map[key]
        if old == item:
            stats["same"] += 1
            continue
        chosen, resolution = _choose_inbox(old, item)
        stats["conflict"] += 1
        title = str(chosen.get("title") or "")[:60]
        conflicts.append({"kind": "inbox", "id": key, "title": title, "resolution": resolution})
        if chosen is item:
            name = "inbox-" + hashlib.sha1(key.encode("utf-8")).hexdigest()[:16] + ".json"
            _save_conflict(ts, name, json.dumps(old, ensure_ascii=False).encode("utf-8"))
            # 用备份版本替换当前版本，位置不变
            for idx, row in enumerate(result):
                if str(row.get("id")) == key:
                    result[idx] = item
                    break
            cur_map[key] = item
        else:
            name = "inbox-" + hashlib.sha1(key.encode("utf-8")).hexdigest()[:16] + ".json"
            _save_conflict(ts, name, json.dumps(item, ensure_ascii=False).encode("utf-8"))
    if tombstones:
        kept = []
        for item in result:
            key = str(item.get("id") or "")
            deleted_at = tombstones.get(key, "")
            if deleted_at and deleted_at >= _item_time(item):
                stats["removedByDeleted"] += 1
                continue
            kept.append(item)
        result = kept
    return result, stats, conflicts


def _merge_keyed_actions(cur_bytes: bytes | None, bak_bytes: bytes) -> tuple[dict, dict, list[dict]]:
    cur = _parse_json_obj(cur_bytes) if cur_bytes else {}
    cur_items = cur.get("items") if isinstance(cur.get("items"), dict) else {}
    bak = _parse_json_obj(bak_bytes)
    bak_items = bak.get("items") if isinstance(bak.get("items"), dict) else {}
    items = copy.deepcopy(cur_items)
    stats = {"new": 0, "same": 0, "conflict": 0}
    conflicts: list[dict] = []
    for key, entry in bak_items.items():
        if not isinstance(entry, dict):
            continue
        if key not in items:
            items[key] = copy.deepcopy(entry)
            stats["new"] += 1
            continue
        old = items[key]
        if old == entry:
            stats["same"] += 1
            continue
        stats["conflict"] += 1
        old_at = str(old.get("updatedAt") or old.get("at") or "")
        new_at = str(entry.get("updatedAt") or entry.get("at") or "")
        if new_at and old_at and new_at > old_at:
            items[key] = copy.deepcopy(entry)
            resolution = "用备份里较新的状态"
        elif old_at and new_at and old_at > new_at:
            resolution = "保留当前较新的状态"
        else:
            resolution = "无法判断哪个更新，保留当前状态"
        conflicts.append({"kind": "actions", "id": str(key), "title": str(entry.get("title") or key)[:60], "resolution": resolution})
    out = {"version": cur.get("version") if cur.get("version") is not None else 1, "items": items}
    return out, stats, conflicts


def _merge_topics(cur_bytes: bytes | None, bak_bytes: bytes, tombstones: dict[tuple[str, str], str] | None = None) -> tuple[dict, dict, list[dict]]:
    tombstones = tombstones or {}
    cur = _parse_json_obj(cur_bytes) if cur_bytes else {}
    cur_items = cur.get("items") if isinstance(cur.get("items"), list) else []
    bak = _parse_json_obj(bak_bytes)
    bak_items = bak.get("items") if isinstance(bak.get("items"), list) else []
    order: list[str] = []
    by_id: dict[str, dict] = {}
    for item in cur_items:
        if isinstance(item, dict) and item.get("id"):
            key = str(item.get("id"))
            if key not in by_id:
                order.append(key)
            by_id[key] = copy.deepcopy(item)
    stats = {"new": 0, "same": 0, "conflict": 0}
    conflicts: list[dict] = []
    for item in bak_items:
        if not isinstance(item, dict) or not item.get("id"):
            continue
        key = str(item.get("id"))
        deleted_at = tombstones.get(("topic", key), "")
        if deleted_at and deleted_at >= str(item.get("updatedAt") or item.get("createdAt") or ""):
            stats["deleted"] = stats.get("deleted", 0) + 1
            continue
        if key not in by_id:
            by_id[key] = copy.deepcopy(item)
            order.append(key)
            stats["new"] += 1
            continue
        old = by_id[key]
        if old == item:
            stats["same"] += 1
            continue
        stats["conflict"] += 1
        old_at = str(old.get("updatedAt") or old.get("createdAt") or "")
        new_at = str(item.get("updatedAt") or item.get("createdAt") or "")
        if new_at and old_at and new_at > old_at:
            by_id[key] = copy.deepcopy(item)
            resolution = "用备份里较新的状态"
        else:
            resolution = "保留当前较新的状态" if old_at or new_at else "无法判断哪个更新，保留当前"
        conflicts.append({"kind": "topics", "id": key, "title": str(item.get("title") or key)[:60], "resolution": resolution})
    out = {"version": cur.get("version") if cur.get("version") is not None else 1, "items": [by_id[k] for k in order]}
    return out, stats, conflicts


def _recency(data: bytes) -> str:
    obj = _parse_json_obj(data)
    for key in ("updatedAt", "generatedAt", "savedAt", "createdAt", "at"):
        value = obj.get(key)
        if isinstance(value, str) and value:
            return value
    return ""


def _merge_data(current: dict[str, bytes], backup: dict[str, bytes], ts: str):
    """把备份数据并入当前数据，返回 (result_files, stats, conflicts, deletes)。"""
    result = dict(current)
    stats = {"inbox": {}, "actions": {}, "topics": {}, "files": {"new": 0, "same": 0, "conflict": 0}}
    conflicts: list[dict] = []
    deletes: set[str] = set()

    tombstones: dict[tuple[str, str], str] = {}
    for source in (
        _parse_tombstones(current.get("deleted.jsonl", b"")),
        _parse_tombstones(backup.get("deleted.jsonl", b"")),
    ):
        for key, at in source.items():
            if at > tombstones.get(key, ""):
                tombstones[key] = at
    inbox_tombstones = {key: at for (kind, key), at in tombstones.items() if kind == "inbox"}
    if "inbox.jsonl" in backup or "deleted.jsonl" in backup:
        merged_inbox, inbox_stats, inbox_conflicts = _merge_inbox(
            current.get("inbox.jsonl", b""),
            backup.get("inbox.jsonl", b""),
            inbox_tombstones,
            ts,
        )
        stats["inbox"] = inbox_stats
        conflicts.extend(inbox_conflicts)
        result["inbox.jsonl"] = _dump_jsonl(merged_inbox)
    if tombstones and ("deleted.jsonl" in current or "deleted.jsonl" in backup):
        result["deleted.jsonl"] = _dump_tombstones(tombstones)

    if "actions.json" in backup:
        merged, action_stats, action_conflicts = _merge_keyed_actions(
            current.get("actions.json"), backup["actions.json"]
        )
        stats["actions"] = action_stats
        conflicts.extend(action_conflicts)
        result["actions.json"] = _dump_jsonObj(merged)

    if "topics.json" in backup:
        merged, topic_stats, topic_conflicts = _merge_topics(
            current.get("topics.json"), backup["topics.json"], tombstones
        )
        stats["topics"] = topic_stats
        conflicts.extend(topic_conflicts)
        result["topics.json"] = _dump_jsonObj(merged)

    handled = {"inbox.jsonl", "deleted.jsonl", "actions.json", "topics.json", "config.json"}
    bak_json = sorted(
        rel for rel in backup if rel not in handled and _is_data_rel(rel) and rel.endswith(".json")
    )
    decisions: dict[str, str] = {}
    for rel in bak_json:
        bak_data = backup[rel]
        if rel.startswith("plans/"):
            plan_id = rel[len("plans/") :]
            if plan_id.endswith(".json"):
                plan_id = plan_id[:-5]
            deleted_at = tombstones.get(("plan", plan_id), "")
            if deleted_at and deleted_at >= _recency(bak_data):
                stats["files"]["removedByDeleted"] = stats["files"].get("removedByDeleted", 0) + 1
                continue
        if rel not in current:
            result[rel] = bak_data
            stats["files"]["new"] += 1
            continue
        cur_data = current[rel]
        if cur_data == bak_data:
            stats["files"]["same"] += 1
            continue
        stats["files"]["conflict"] += 1
        cur_time = _recency(cur_data)
        bak_time = _recency(bak_data)
        title = rel
        if bak_time and cur_time and bak_time > cur_time:
            decisions[rel] = "backup"
            result[rel] = bak_data
            _save_conflict(ts, rel, cur_data)
            resolution = "用备份里较新的版本，当前版本已另存"
        elif cur_time and bak_time and cur_time > bak_time:
            decisions[rel] = "current"
            _save_conflict(ts, rel, bak_data)
            resolution = "保留当前较新的版本，备份里的已另存"
        else:
            decisions[rel] = "current"
            _save_conflict(ts, rel, bak_data)
            resolution = "无法判断哪个更新，保留当前；备份里的已另存"
        conflicts.append({"kind": "file", "id": rel, "title": title, "resolution": resolution})

    bak_md = sorted(
        rel for rel in backup if rel not in handled and _is_data_rel(rel) and rel.endswith(".md")
    )
    for rel in bak_md:
        stem = rel[:-3]
        choice = decisions.get(stem)
        bak_data = backup[rel]
        if rel not in current:
            result[rel] = bak_data
            stats["files"]["new"] += 1
            continue
        cur_data = current[rel]
        if cur_data == bak_data:
            stats["files"]["same"] += 1
            continue
        stats["files"]["conflict"] += 1
        if choice == "backup":
            result[rel] = bak_data
            _save_conflict(ts, rel, cur_data)
            resolution = "跟随同一天报告的较新版本，当前版本已另存"
        else:
            _save_conflict(ts, rel, bak_data)
            resolution = "保留当前版本，备份里的已另存"
        conflicts.append({"kind": "file", "id": rel, "title": rel, "resolution": resolution})

    return result, stats, conflicts, deletes


# ------------------------------------------------------------------ snapshots
def _snapshots_dir():
    path = _base() / "backups"
    path.mkdir(parents=True, exist_ok=True)
    return path


def _read_snapshot_meta(snap_id: str) -> dict | None:
    if not _SNAPSHOT_ID_RE.match(str(snap_id or "")):
        return None
    meta_path = _snapshots_dir() / snap_id / "snapshot.json"
    try:
        data = json.loads(meta_path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    return data if isinstance(data, dict) else None


def _load_snapshot_files(snap_id: str) -> dict[str, bytes] | None:
    meta = _read_snapshot_meta(snap_id)
    if meta is None:
        return None
    folder = _snapshots_dir() / snap_id
    files: dict[str, bytes] = {}
    for entry in meta.get("files") or []:
        if not isinstance(entry, dict):
            continue
        rel = str(entry.get("path") or "")
        if not _is_any_rel(rel):
            continue
        source = folder / "files" / rel
        try:
            data = source.read_bytes()
        except OSError:
            return None
        if len(data) != int(entry.get("size", -1)) or _sha256(data) != str(entry.get("sha256") or ""):
            return None
        files[rel] = data
    return files


def list_snapshots() -> list[dict]:
    out: list[dict] = []
    root = _snapshots_dir()
    try:
        children = sorted(root.iterdir())
    except OSError:
        return out
    for child in children:
        if not child.is_dir() or not _SNAPSHOT_ID_RE.match(child.name):
            continue
        try:
            meta = json.loads((child / "snapshot.json").read_text(encoding="utf-8"))
        except (OSError, ValueError):
            continue
        if not isinstance(meta, dict):
            continue
        size = 0
        files_dir = child / "files"
        if files_dir.is_dir():
            for path in files_dir.rglob("*"):
                if path.is_file():
                    try:
                        size += path.stat().st_size
                    except OSError:
                        pass
        out.append(
            {
                "id": str(meta.get("id") or child.name),
                "kind": str(meta.get("kind") or "manual"),
                "createdAt": str(meta.get("createdAt") or ""),
                "counts": meta.get("counts") if isinstance(meta.get("counts"), dict) else {},
                "size": size,
            }
        )
    out.sort(key=lambda row: str(row.get("createdAt") or ""), reverse=True)
    return out


def _prune_snapshots(kind: str, keep: int, protect: str = "") -> None:
    snaps = [row for row in list_snapshots() if row.get("kind") == kind]
    for row in snaps[keep:]:
        snap_id = str(row.get("id") or "")
        if snap_id and snap_id == protect:
            continue
        shutil.rmtree(_snapshots_dir() / snap_id, ignore_errors=True)


def create_snapshot(kind: str = "manual", protect: str = "") -> dict:
    kind = kind if kind in _SNAPSHOT_KEEP else "manual"
    files = _collect_files(include_settings=True)
    now = _now_dt()
    snap_id = f"snap-{kind}-{now.strftime('%Y%m%d-%H%M%S')}-{uuid.uuid4().hex[:4]}"
    folder = _snapshots_dir() / snap_id
    folder.mkdir(parents=True, exist_ok=True)
    entries = []
    for rel in sorted(files):
        data = files[rel]
        target = folder / "files" / rel
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(data)
        entries.append({"path": rel, "size": len(data), "sha256": _sha256(data)})
    meta = {
        "version": 1,
        "id": snap_id,
        "kind": kind,
        "createdAt": _now_iso(),
        "counts": _counts_from_files(files),
        "files": entries,
    }
    (folder / "snapshot.json").write_text(
        json.dumps(meta, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
    )
    _prune_snapshots(kind, _SNAPSHOT_KEEP.get(kind, 2), protect=protect)
    return {
        "id": snap_id,
        "kind": kind,
        "createdAt": meta["createdAt"],
        "counts": meta["counts"],
        "size": sum(len(data) for data in files.values()),
    }


def delete_snapshot(snap_id: str) -> dict:
    if not _SNAPSHOT_ID_RE.match(str(snap_id or "")) or _read_snapshot_meta(snap_id) is None:
        raise BackupError("snapshot-missing", "这个快照已经不存在了")
    shutil.rmtree(_snapshots_dir() / snap_id, ignore_errors=True)
    last = _read_restore_last()
    if last.get("snapshotId") == snap_id and not last.get("undoneAt"):
        last["snapshotGone"] = True
        _write_json(_base() / "restore-last.json", last)
    return {"ok": True, "id": snap_id, "message": "快照已删除"}


def auto_snapshot_if_due() -> dict:
    """每天自动做一份本地快照（只在本机，不替代导出备份）。失败不影响主流程。"""
    try:
        today = _now_dt().strftime("%Y-%m-%d")
        autos = [row for row in list_snapshots() if row.get("kind") == "auto"]
        if autos and str(autos[0].get("createdAt") or "")[:10] == today:
            return {"created": False}
        counts = _counts_from_files(_collect_data_files())
        if not any(int(counts.get(key) or 0) for key in ("inbox", "deleted", "daily", "weekly", "replies", "plans", "thinking", "conversations")):
            return {"created": False, "reason": "还没有可保存的数据"}
        snap = create_snapshot("auto")
        return {"created": True, "id": snap["id"]}
    except Exception as exc:  # noqa: BLE001
        try:
            _dm().log(f"auto snapshot failed: {type(exc).__name__}")
        except Exception:  # noqa: BLE001
            pass
        return {"created": False}


# ------------------------------------------------------------------ restore commit
def _write_json(path, data: dict) -> None:
    tmp = path.with_name(path.name + ".tmp")
    tmp.write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    os.replace(tmp, path)


def _read_json(path, default=None):
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return default if default is not None else {}
    return data if isinstance(data, dict) else (default if default is not None else {})


def _read_restore_last() -> dict:
    return _read_json(_base() / "restore-last.json", {})


def _commit_files(result_files: dict[str, bytes], deletes: list[str], snapshot_id: str, mode: str) -> None:
    """暂存 → 校验 → journal → 逐文件原子替换；中断时由 restore.journal 回滚到 snapshot。"""
    base = _base()
    for rel in list(result_files) + list(deletes):
        if not _is_any_rel(rel):
            raise BackupError("invalid", "要写入的文件不在允许范围内，已拒绝")
    stamp = f"{_stamp()}-{uuid.uuid4().hex[:4]}"
    staging = base / f"restore-staging-{stamp}"
    files_dir = staging / "files"
    try:
        files_dir.mkdir(parents=True, exist_ok=True)
        for rel, data in result_files.items():
            target = files_dir / rel
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes(data)
            if _sha256(target.read_bytes()) != _sha256(data):
                raise BackupError("corrupt", "暂存校验失败，原数据没有被改动")
        _write_json(
            base / "restore.journal",
            {
                "state": "prepared",
                "snapshotId": snapshot_id,
                "mode": mode,
                "files": sorted(result_files),
                "deletes": sorted(deletes),
                "startedAt": _now_iso(),
            },
        )
        for rel in deletes:
            target = base / rel
            try:
                if target.is_file():
                    target.unlink()
            except OSError:
                pass
        for rel in sorted(result_files):
            src = files_dir / rel
            target = base / rel
            target.parent.mkdir(parents=True, exist_ok=True)
            tmp = target.with_name(target.name + ".restore.tmp")
            shutil.copyfile(src, tmp)
            os.replace(tmp, target)
        _write_json(
            base / "restore.journal",
            {
                "state": "committed",
                "snapshotId": snapshot_id,
                "mode": mode,
                "files": sorted(result_files),
                "deletes": sorted(deletes),
                "finishedAt": _now_iso(),
            },
        )
    finally:
        try:
            shutil.rmtree(staging, ignore_errors=True)
        except Exception:  # noqa: BLE001
            pass
    try:
        (base / "restore.journal").unlink()
    except OSError:
        pass


def _data_config_from_files(files: dict[str, bytes]) -> tuple[dict[str, bytes], bytes | None]:
    data = {rel: data for rel, data in files.items() if rel != "config.json" and _is_data_rel(rel)}
    return data, files.get("config.json")


def _current_config_obj() -> dict:
    raw = _read_json(_base() / "config.json", {})
    return raw if isinstance(raw, dict) else {}


def _apply_settings_result(current_config: dict, src_config_bytes: bytes | None) -> tuple[bytes | None, bool, bool]:
    """返回 (新配置字节或 None, 是否采用了设置, 模型地址是否变化需清 Key)。"""
    if not src_config_bytes:
        return None, False, False
    incoming = _parse_json_obj(src_config_bytes)
    merged = _merge_settings(current_config, incoming)
    cur_model = current_config.get("model") if isinstance(current_config.get("model"), dict) else {}
    new_model = merged.get("model") if isinstance(merged.get("model"), dict) else {}
    model_changed = (
        str(cur_model.get("baseUrl") or "") != str(new_model.get("baseUrl") or "")
        or str(cur_model.get("name") or "") != str(new_model.get("name") or "")
    )
    return _dump_jsonObj(merged), True, model_changed


# ------------------------------------------------------------------ preview
def preview_backup(blob: bytes, password: str = "") -> dict:
    meta = inspect_backup(blob, password)
    backup_files: dict[str, bytes] = meta["files"]
    current_files = _collect_files(include_settings=True)
    bak_counts = meta["counts"]
    cur_counts = _counts_from_files(current_files)

    cur_inbox = {str(it.get("id")): it for it in _parse_jsonl(current_files.get("inbox.jsonl", b""))}
    bak_inbox = {str(it.get("id")): it for it in _parse_jsonl(backup_files.get("inbox.jsonl", b""))}
    inbox_new = 0
    inbox_same = 0
    inbox_conflict = 0
    for key, item in bak_inbox.items():
        if key not in cur_inbox:
            inbox_new += 1
        elif cur_inbox[key] == item:
            inbox_same += 1
        else:
            inbox_conflict += 1

    handled = {"inbox.jsonl", "deleted.jsonl", "actions.json", "topics.json", "config.json"}
    files_new = 0
    files_conflict = 0
    files_same = 0
    for rel, data in backup_files.items():
        if rel in handled or not _is_data_rel(rel):
            continue
        if rel not in current_files:
            files_new += 1
        elif current_files[rel] == data:
            files_same += 1
        else:
            files_conflict += 1

    has_settings = "config.json" in backup_files
    settings_changed: list[str] = []
    model_changed = False
    if has_settings:
        incoming = _parse_json_obj(backup_files["config.json"])
        current_sanitized = sanitize_settings(_current_config_obj())
        for key in sorted(set(incoming) | set(current_sanitized)):
            if incoming.get(key) != current_sanitized.get(key):
                settings_changed.append(key)
        cur_model = _current_config_obj().get("model") if isinstance(_current_config_obj().get("model"), dict) else {}
        new_model = incoming.get("model") if isinstance(incoming.get("model"), dict) else {}
        model_changed = (
            str(cur_model.get("baseUrl") or "") != str(new_model.get("baseUrl") or "")
            or str(cur_model.get("name") or "") != str(new_model.get("name") or "")
        )

    warnings: list[str] = []
    if has_settings and model_changed:
        warnings.append("备份里的模型接口地址或模型名和现在不同；采用备份设置时会自动清除原来的 API Key，需要重新填写。")
    if inbox_conflict or files_conflict:
        warnings.append("有内容两边都改过：合并时会按时间/完整度取较新的，另一份会另存到 conflicts 文件夹，不会丢。")
    if not meta["encrypted"]:
        warnings.append("这个备份没有设置口令，任何拿到文件的人都能读到里面的内容。")
    if bak_counts.get("deleted"):
        warnings.append("备份里包含删除记录：合并时已删除的记录、学习计划和学习主题不会复活（删除优先）。")

    return {
        "ok": True,
        "encrypted": bool(meta["encrypted"]),
        "formatVersion": meta["formatVersion"],
        "schemaVersion": meta["schemaVersion"],
        "appVersion": meta["appVersion"],
        "createdAt": meta["createdAt"],
        "includesSettings": has_settings,
        "counts": bak_counts,
        "current": cur_counts,
        "diff": {
            "inbox": {"new": inbox_new, "same": inbox_same, "conflict": inbox_conflict},
            "files": {"new": files_new, "same": files_same, "conflict": files_conflict},
            "settings": {"has": has_settings, "changed": settings_changed, "modelChanged": model_changed},
        },
        "warnings": warnings,
        "modes": [
            {"key": "merge", "title": "合并（推荐）", "hint": "保留现在的数据，把备份里的内容合进来；已删除的内容不会复活。"},
            {"key": "replace", "title": "替换全部", "hint": "用备份替换现在的数据；当前数据会先存一份还原点，7 天内可撤销。"},
        ],
    }


# ------------------------------------------------------------------ restore / undo
def restore_backup(
    blob: bytes,
    password: str = "",
    mode: str = "merge",
    include_settings: bool = False,
) -> dict:
    mode = str(mode or "merge").strip().lower()
    if mode not in ("merge", "replace"):
        raise BackupError("invalid", "恢复方式只能是合并或替换")
    meta = inspect_backup(blob, password)
    backup_files: dict[str, bytes] = meta["files"]
    ts = _stamp()

    current_data = _collect_data_files()
    current_config = _current_config_obj()

    if mode == "replace":
        result_data = {rel: data for rel, data in backup_files.items() if rel != "config.json" and _is_data_rel(rel)}
        deletes = sorted(set(current_data) - set(result_data))
        stats: dict = {"mode": "replace", "files": {"written": len(result_data), "deleted": len(deletes)}}
        conflicts: list[dict] = []
    else:
        backup_data = {rel: data for rel, data in backup_files.items() if rel != "config.json" and _is_data_rel(rel)}
        result_data, stats, conflicts, deletes = _merge_data(current_data, backup_data, ts)

    settings_applied = False
    model_key_cleared = False
    config_bytes: bytes | None = None
    if include_settings and "config.json" in backup_files:
        config_bytes, settings_applied, model_changed = _apply_settings_result(
            current_config, backup_files["config.json"]
        )
        if settings_applied and model_changed:
            model_key_cleared = True

    result_files = dict(result_data)
    if config_bytes is not None:
        result_files["config.json"] = config_bytes

    if settings_applied and model_key_cleared:
        _clear_model_key()

    snapshot = create_snapshot("pre-restore")
    try:
        _commit_files(result_files, deletes, snapshot["id"], mode)
    except Exception:
        # 提交失败：立刻尝试用还原点恢复
        try:
            _restore_snapshot_files_direct(snapshot["id"])
        except Exception:  # noqa: BLE001
            pass
        try:
            (_base() / "restore.journal").unlink()
        except OSError:
            pass
        raise

    undo_until = _now_dt() + timedelta(days=UNDO_DAYS)
    result_counts = _counts_from_files(result_files)
    record = {
        "id": "r-" + uuid.uuid4().hex[:12],
        "at": _now_iso(),
        "mode": mode,
        "settingsApplied": bool(settings_applied),
        "modelKeyCleared": bool(model_key_cleared),
        "snapshotId": snapshot["id"],
        "snapshotGone": False,
        "undoneAt": "",
        "undoUntil": undo_until.isoformat(timespec="seconds"),
        "counts": result_counts,
        "stats": stats,
        "conflictCount": len(conflicts),
        "conflicts": conflicts[:40],
    }
    _write_json(_base() / "restore-last.json", record)
    return {
        "ok": True,
        "mode": mode,
        "settingsApplied": bool(settings_applied),
        "modelKeyCleared": bool(model_key_cleared),
        "counts": result_counts,
        "stats": stats,
        "conflictCount": len(conflicts),
        "conflicts": conflicts[:40],
        "snapshotId": snapshot["id"],
        "undoUntil": record["undoUntil"],
        "canUndo": True,
        "message": "恢复完成；当前数据已先存为还原点，7 天内可以撤销。",
    }


def _restore_snapshot_files_direct(snap_id: str) -> None:
    files = _load_snapshot_files(snap_id)
    if files is None:
        raise BackupError("snapshot-missing", "还原点已经不存在了，无法撤销")
    base = _base()
    data_files, config_bytes = _data_config_from_files(files)
    current_rels = _iter_disk_rels()
    for rel in current_rels:
        if rel not in data_files:
            try:
                (base / rel).unlink()
            except OSError:
                pass
    for rel, data in data_files.items():
        target = base / rel
        target.parent.mkdir(parents=True, exist_ok=True)
        tmp = target.with_name(target.name + ".restore.tmp")
        tmp.write_bytes(data)
        os.replace(tmp, target)
    if config_bytes:
        current_config = _current_config_obj()
        merged_bytes, _applied, model_changed = _apply_settings_result(current_config, config_bytes)
        if merged_bytes:
            path = base / "config.json"
            tmp = path.with_name("config.json.restore.tmp")
            tmp.write_bytes(merged_bytes)
            os.replace(tmp, path)
        if model_changed:
            _clear_model_key()


def recover_interrupted() -> dict:
    """启动时调用：上次恢复/撤销在写文件中途被打断，就用还原点回滚。"""
    base = _base()
    journal_path = base / "restore.journal"
    if not journal_path.exists():
        return {"recovered": False}
    journal = _read_json(journal_path, {})
    snap_id = str(journal.get("snapshotId") or "")
    try:
        if snap_id:
            _restore_snapshot_files_direct(snap_id)
        for path in base.glob("restore-staging-*"):
            shutil.rmtree(path, ignore_errors=True)
        try:
            journal_path.unlink()
        except OSError:
            pass
        return {"recovered": True, "snapshotId": snap_id, "mode": str(journal.get("mode") or "")}
    except Exception as exc:  # noqa: BLE001
        try:
            _dm().log(f"restore recovery failed: {type(exc).__name__}")
        except Exception:  # noqa: BLE001
            pass
        return {"recovered": False, "error": "上次操作没有完成，还原点恢复失败，请到数据管理里手动恢复快照"}


def undo_last_restore() -> dict:
    record = _read_restore_last()
    if not record:
        raise BackupError("no-undo", "没有可以撤销的恢复")
    if record.get("undoneAt"):
        raise BackupError("no-undo", "上次恢复已经撤销过了")
    if record.get("snapshotGone"):
        raise BackupError("snapshot-missing", "还原点已被删除，无法撤销")
    undo_until = str(record.get("undoUntil") or "")
    now = _now_dt()
    if undo_until:
        try:
            expired = now > datetime.fromisoformat(undo_until)
        except ValueError:
            expired = False
        if expired:
            raise BackupError("undo-expired", "已经超过 7 天，不能撤销了")
    snap_id = str(record.get("snapshotId") or "")
    if _read_snapshot_meta(snap_id) is None:
        raise BackupError("snapshot-missing", "还原点已经不存在了，无法撤销")
    files = _load_snapshot_files(snap_id)
    if files is None:
        raise BackupError("snapshot-missing", "还原点内容不完整，无法撤销")

    current_data = _collect_data_files()
    current_config = _current_config_obj()
    snap_data, snap_config = _data_config_from_files(files)
    result_files = dict(snap_data)
    model_key_cleared = False
    if snap_config:
        config_bytes, _applied, model_changed = _apply_settings_result(current_config, snap_config)
        if config_bytes:
            result_files["config.json"] = config_bytes
        if model_changed:
            model_key_cleared = True
            _clear_model_key()
    deletes = sorted(set(current_data) - set(snap_data))

    snapshot = create_snapshot("pre-restore", protect=snap_id)
    try:
        _commit_files(result_files, deletes, snapshot["id"], "undo")
    except Exception:
        try:
            _restore_snapshot_files_direct(snapshot["id"])
        except Exception:  # noqa: BLE001
            pass
        try:
            (_base() / "restore.journal").unlink()
        except OSError:
            pass
        raise
    record["undoneAt"] = _now_iso()
    record["undoSnapshotId"] = snapshot["id"]
    _write_json(_base() / "restore-last.json", record)
    return {
        "ok": True,
        "undoneAt": record["undoneAt"],
        "counts": _counts_from_files(result_files),
        "modelKeyCleared": bool(model_key_cleared),
        "message": "已撤销上次恢复，数据回到恢复前的状态。",
    }


def restore_snapshot(snap_id: str) -> dict:
    if _read_snapshot_meta(snap_id) is None:
        raise BackupError("snapshot-missing", "这个快照已经不存在了")
    files = _load_snapshot_files(snap_id)
    if files is None:
        raise BackupError("snapshot-missing", "快照内容不完整，无法恢复")
    current_data = _collect_data_files()
    current_config = _current_config_obj()
    snap_data, snap_config = _data_config_from_files(files)
    result_files = dict(snap_data)
    settings_applied = False
    model_key_cleared = False
    if snap_config:
        config_bytes, _applied, model_changed = _apply_settings_result(current_config, snap_config)
        if config_bytes:
            result_files["config.json"] = config_bytes
        settings_applied = True
        if model_changed:
            model_key_cleared = True
            _clear_model_key()
    deletes = sorted(set(current_data) - set(snap_data))
    pre = create_snapshot("pre-restore")
    try:
        _commit_files(result_files, deletes, pre["id"], "snapshot")
    except Exception:
        try:
            _restore_snapshot_files_direct(pre["id"])
        except Exception:  # noqa: BLE001
            pass
        try:
            (_base() / "restore.journal").unlink()
        except OSError:
            pass
        raise
    undo_until = _now_dt() + timedelta(days=UNDO_DAYS)
    record = {
        "id": "r-" + uuid.uuid4().hex[:12],
        "at": _now_iso(),
        "mode": "snapshot",
        "snapshotId": pre["id"],
        "snapshotGone": False,
        "undoneAt": "",
        "undoUntil": undo_until.isoformat(timespec="seconds"),
        "settingsApplied": settings_applied,
        "modelKeyCleared": model_key_cleared,
        "counts": _counts_from_files(result_files),
    }
    _write_json(_base() / "restore-last.json", record)
    return {
        "ok": True,
        "mode": "snapshot",
        "counts": record["counts"],
        "snapshotId": pre["id"],
        "undoUntil": record["undoUntil"],
        "canUndo": True,
        "modelKeyCleared": bool(model_key_cleared),
        "message": "已从这个快照恢复；当前状态已另存为还原点，7 天内可以撤销。",
    }


# ------------------------------------------------------------------ clear / stats
def data_stats() -> dict:
    files = _collect_files(include_settings=True)
    size = 0
    try:
        for rel in _iter_disk_rels():
            path = _base() / rel
            if path.is_file():
                size += path.stat().st_size
        cfg_path = _base() / "config.json"
        if cfg_path.is_file():
            size += cfg_path.stat().st_size
    except OSError:
        size = sum(len(v) for v in files.values())
    counts = _counts_from_files(files)
    snaps = list_snapshots()
    autos = [row for row in snaps if row.get("kind") == "auto"]
    last = _read_restore_last()
    can_undo = bool(
        last
        and not last.get("undoneAt")
        and not last.get("snapshotGone")
        and last.get("snapshotId")
        and _read_snapshot_meta(str(last.get("snapshotId"))) is not None
    )
    return {
        "ok": True,
        "counts": counts,
        "size": size,
        "hasData": any(
            int(counts.get(key) or 0)
            for key in ("inbox", "daily", "weekly", "replies", "thinking", "plans", "conversations", "deleted")
        ),
        "snapshots": {
            "count": len(snaps),
            "latestAt": snaps[0]["createdAt"] if snaps else "",
            "autoCount": len(autos),
            "latestAutoAt": autos[0]["createdAt"] if autos else "",
            "keep": _SNAPSHOT_KEEP,
        },
        "backup": {
            "format": FORMAT,
            "encryptedDefault": True,
            "undoDays": UNDO_DAYS,
            "canUndo": can_undo,
            "undoUntil": last.get("undoUntil") if can_undo else "",
        },
    }


def clear_all_user_data(confirm: bool = False) -> dict:
    """清除这台手机上的全部个人数据；不删除已导出的备份、旧目录原文件与密钥库以外的东西。"""
    if confirm is not True:
        raise BackupError("confirm-required", "清除全部个人数据需要再确认一次")
    base = _base()
    removed_labels: list[str] = []
    for rel in _iter_disk_rels():
        try:
            (base / rel).unlink()
        except OSError:
            pass
    removed_labels.extend(["记录、报告与 AI 对话", "待办与学习计划"])
    for name, label in (
        ("inbox.jsonl", "收件库"),
        ("deleted.jsonl", "删除记录"),
        ("inbox.lock", "锁文件"),
        ("run.lock", "锁文件"),
        ("run.log", "运行日志"),
        ("status.json", "运行状态"),
        ("daemon.pid", "后台状态"),
        ("agent_ops.db", "操作日志"),
        ("restore.journal", "未完成的恢复"),
        ("restore-last.json", "恢复记录"),
        ("config.json.bak", "旧配置"),
    ):
        path = base / name
        if path.is_file():
            try:
                path.unlink()
            except OSError:
                pass
    for name, label in (
        ("daily", "日报"),
        ("weekly", "周报与月报"),
        ("replies", "问答记录"),
        ("thinking", "深入思考"),
        ("plans", "学习计划"),
        ("agent", "AI 对话与操作记录"),
        ("backups", "自动快照与还原点"),
        ("conflicts", "冲突副本"),
    ):
        path = base / name
        if path.is_dir():
            shutil.rmtree(path, ignore_errors=True)
    for path in base.glob("restore-staging-*"):
        shutil.rmtree(path, ignore_errors=True)
    # 模型密钥：从 Keystore / 旧密钥文件里移除（绝不写日志）
    try:
        _clear_model_key()
    except Exception:  # noqa: BLE001
        pass
    # 重新写入默认配置（不含任何旧设置与旧 Key）
    dm = _dm()
    try:
        dm.ensure_dirs()
        dm.init_config(force=True)
    except Exception:  # noqa: BLE001
        pass
    files_after = _collect_data_files()
    counts_after = _counts_from_files(files_after)
    kept = [
        "已经导出到你选择位置的备份文件",
        "旧手机 / 旧共享文件夹里的原文件（不会自动删除）",
        "应用本身、模型服务商信息（需要时重新填写 API Key）",
    ]
    return {
        "ok": True,
        "counts": counts_after,
        "removed": removed_labels,
        "kept": kept,
        "keyCleared": True,
        "message": "已清除这台手机上的全部个人数据；清除后无法恢复。已经导出的备份文件没有被删除。",
    }
