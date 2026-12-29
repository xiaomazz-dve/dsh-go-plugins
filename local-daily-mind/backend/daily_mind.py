#!/usr/bin/env python3
"""今日大脑：收集每天在 AI / 笔记 / 视频里的内容，按中午 12 点生成分类总结。

数据目录默认 /sdcard/Download/DSH-Go/DailyMind，可用 DAILY_MIND_DIR 覆盖。
适配器位于 adapters/ 下，每个模块提供 NAME 与 collect(settings, since, until)。
"""

from __future__ import annotations

import argparse
import base64
import fcntl
import hashlib
import json
import math
import os
import re
import subprocess
import sys
import threading
import time
import traceback
import urllib.error
import urllib.request
import uuid
from contextlib import contextmanager
from datetime import datetime, timedelta, timezone
from html.parser import HTMLParser
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import quote, urlparse
from zoneinfo import ZoneInfo

import backup as backup_mod
import personalize

_BACKEND_DIR = str(Path(__file__).resolve().parent)
if _BACKEND_DIR not in sys.path:
    sys.path.insert(0, _BACKEND_DIR)
from adapters import categories as adapter_categories  # noqa: E402

BASE_DIR = Path(os.environ.get("DAILY_MIND_DIR", "/sdcard/Download/DSH-Go/DailyMind"))
# 独立模式：由 embedded.start 在导入前设置 DAILY_MIND_STANDALONE=1，数据根指向应用私有目录。
STANDALONE = os.environ.get("DAILY_MIND_STANDALONE") == "1"
CONFIG_PATH = BASE_DIR / "config.json"
INBOX_PATH = BASE_DIR / "inbox.jsonl"
DELETED_PATH = BASE_DIR / "deleted.jsonl"
DAILY_DIR = BASE_DIR / "daily"
WEEKLY_DIR = BASE_DIR / "weekly"
REPLIES_DIR = BASE_DIR / "replies"
STATUS_PATH = BASE_DIR / "status.json"
LOG_PATH = BASE_DIR / "run.log"
PID_PATH = BASE_DIR / "daemon.pid"
ACTIONS_PATH = BASE_DIR / "actions.json"
THINKING_DIR = BASE_DIR / "thinking"
PLANS_DIR = BASE_DIR / "plans"
TOPICS_PATH = BASE_DIR / "topics.json"
# 密钥：插件模式放在本机 DSH 目录（权限 600；modelApiKey / dedaoApiKey）；独立模式不落盘，
# 由 secretProvider 按名称（"model" / "dedao"）注入内存。密钥不写 config.json、不进日志/返回值。
SECRET_PATH = Path(
    os.environ.get(
        "DAILY_MIND_SECRET_PATH",
        str(Path.home() / ".dsh" / "daily-mind-model.json"),
    )
)
APP_DIR = Path(__file__).resolve().parent / "app"
# 锁：插件模式数据在 /sdcard（FUSE 不支持 flock），锁放 /tmp；独立模式数据在私有目录，锁放数据目录内。
if STANDALONE:
    LOCK_PATH = BASE_DIR / "inbox.lock"
    RUN_LOCK_PATH = BASE_DIR / "run.lock"
else:
    LOCK_PATH = Path("/tmp/daily_mind_inbox.lock")
    RUN_LOCK_PATH = Path("/tmp/daily_mind_run.lock")

_RUN_THREAD_LOCK = threading.RLock()

# 独立模式运行时注入：每次启动 token 与原生 secretProvider（内存明文，不落盘）。
_RUNTIME_TOKEN = ""
_SECRET_PROVIDER = None


def set_standalone(token: str, secret_provider) -> None:
    """独立模式运行时注入：HTTP token 与原生 secretProvider。

    secretProvider 支持 get_secret(name)/set_secret(name, value)（模型用 "model"、
    得到大脑用 "dedao"），旧 get_api_key()/set_api_key(key) 继续兼容。
    """
    global _RUNTIME_TOKEN, _SECRET_PROVIDER
    _RUNTIME_TOKEN = str(token or "")
    _SECRET_PROVIDER = secret_provider

DEFAULT_CONFIG = {
    "enabled": True,
    "timezone": "Asia/Shanghai",
    "summaryTime": "12:00",
    "windowMode": "rolling24h",
    "model": {
        "baseUrl": "https://api.deepseek.com/v1",
        "name": "deepseek-flash",
        "auth": "auto",
        "disableThinking": True,
        "maxTokens": 2000,
        "temperature": 0.3,
    },
    "categories": [
        {"key": "ideas", "title": "灵感想法", "hint": "自己冒出来的想法、点子、想做的事"},
        {"key": "questions", "title": "提问待查", "hint": "在其他 AI 上问过、值得留下结论的问题"},
        {"key": "videos", "title": "视频收获", "hint": "短视频里学到的 AI 知识或观点"},
        {"key": "actions", "title": "看完想做", "hint": "看完之后明确想动手尝试的事"},
        {"key": "later", "title": "以后再看", "hint": "暂时用不上、以后可能回看的资料"},
    ],
    "sources": {
        "dsh": {"enabled": True, "intervalHours": 24},
        "dedao": {"enabled": True, "intervalHours": 24},
        "deepseek": {"enabled": False, "intervalHours": 24},
        "grok": {"enabled": False, "intervalHours": 24},
    },
    "maxItemsPerSummary": 80,
    "maxCharsPerItem": 1500,
    "maxCharsPerConversation": 6000,
    "linkImport": {
        "dedaoOfficial": False,
        "getnotePath": "",
    },
    "dedaoClientId": "",
    # 阶段 5：个人化与隐私控制（不含任何密钥）
    "personalization": {
        "aiName": "AI 助手",
        "personality": "warm",
        "extraInstructions": "",
        "systemPrompt": "",
        "theme": "system",
        "homeCards": ["progress", "summary", "ask", "review"],
        "homeHidden": [],
    },
    "privacy": {
        "aiEnabled": True,
        "aiConsent": True,
        "aiConsentAt": "",
        "aiAccess": {"inbox": True, "reports": True, "actions": True, "sources": False},
    },
}


# ----------------------------------------------------------------- helpers
_FIXED_TZ_OFFSETS = {
    "Asia/Shanghai": 8,
    "Asia/Chongqing": 8,
    "Asia/Harbin": 8,
    "Asia/Macau": 8,
    "Asia/Hong_Kong": 8,
    "Asia/Taipei": 8,
    "Asia/Urumqi": 6,
}


def get_tz(name):
    """返回时区对象；Android 内嵌 Python 可能缺 tzdata，对常用中国时区用固定偏移兜底。"""
    name = str(name or "Asia/Shanghai")
    try:
        return ZoneInfo(name)
    except Exception:  # noqa: BLE001
        if name in _FIXED_TZ_OFFSETS:
            return timezone(timedelta(hours=_FIXED_TZ_OFFSETS[name]))
        raise


def now_local(cfg: dict) -> datetime:
    return datetime.now(get_tz(cfg.get("timezone", "Asia/Shanghai")))


def iso(dt: datetime) -> str:
    return dt.isoformat(timespec="seconds")


def ensure_dirs() -> None:
    BASE_DIR.mkdir(parents=True, exist_ok=True)
    DAILY_DIR.mkdir(parents=True, exist_ok=True)


def log(message: str) -> None:
    try:
        ensure_dirs()
        with open(LOG_PATH, "a", encoding="utf-8") as f:
            f.write(f"[{datetime.now().isoformat(timespec='seconds')}] {_redact_text(message)}\n")
    except OSError:
        pass


def _redact_text(value, limit: int = 0) -> str:
    """把密钥/令牌类片段从日志与错误里抹掉（不记录用户内容）。"""
    text = str(value if value is not None else "")
    text = re.sub(r"sk-[A-Za-z0-9_-]{8,}", "[已脱敏]", text)
    text = re.sub(r"(?i)Bearer\s+[A-Za-z0-9._\-]{8,}", "Bearer [已脱敏]", text)
    text = re.sub(
        r"(?i)(authorization|x-dailymind-token|x-dsh-auth-token|api[_-]?key|token|password)\s*[:=]\s*[^\s,;\"']+",
        r"\1: [已脱敏]",
        text,
    )
    if limit and len(text) > limit:
        text = text[:limit] + "…"
    return text


def deep_merge(base: dict, override: dict) -> dict:
    out = dict(base)
    for key, value in (override or {}).items():
        if isinstance(value, dict) and isinstance(out.get(key), dict):
            out[key] = deep_merge(out[key], value)
        else:
            out[key] = value
    return out


def _default_config() -> dict:
    """默认配置（深拷贝）；独立版默认不启用任何自动采集来源。"""
    cfg = json.loads(json.dumps(DEFAULT_CONFIG))
    if STANDALONE:
        # 独立版用户用「文件导入 / 系统分享 / 手动记录」，不预置自动采集来源。
        cfg["sources"] = {}
        # 独立版首次使用 AI 前要用户确认一次「记录内容会发给模型服务」。
        cfg["privacy"]["aiConsent"] = False
        cfg["privacy"]["aiConsentAt"] = ""
    return cfg


def load_config() -> dict:
    ensure_dirs()
    try:
        data = json.loads(CONFIG_PATH.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        data = {}
    if not isinstance(data, dict):
        data = {}
    cfg = deep_merge(_default_config(), data)
    # sources 是用户配置：文件里一旦出现就只保留文件里的实例，删除/停用的来源
    # 不能因为默认值又自动冒出来。
    if isinstance(data.get("sources"), dict):
        cfg["sources"] = {
            str(name): (dict(value) if isinstance(value, dict) else {})
            for name, value in data["sources"].items()
        }
    return cfg


def parse_hhmm(text, fallback: str = "12:00") -> tuple[int, int]:
    for candidate in (text, fallback, "12:00"):
        match = re.match(r"^(\d{1,2}):(\d{2})$", str(candidate or "").strip())
        if not match:
            continue
        hour, minute = int(match.group(1)), int(match.group(2))
        if 0 <= hour < 24 and 0 <= minute < 60:
            return hour, minute
    return 12, 0


def format_hhmm(hour: int, minute: int) -> str:
    return f"{hour:02d}:{minute:02d}"


def effective_schedule(source_cfg: dict, cfg: dict) -> dict:
    """Return the schedule used by the scheduler.

    Old configs only have intervalHours. They used to be collected at summary
    time, so keep that behavior: 24h -> every day at summary time, 72h -> every
    3 days at summary time. Configs with an explicit scheduleMode are exact.
    """
    summary_time = str(cfg.get("summaryTime") or "12:00")
    mode = str(source_cfg.get("scheduleMode") or "").strip().lower()
    if mode in {"interval", "daily", "days"}:
        try:
            hours = float(source_cfg.get("intervalHours") or 24)
        except (TypeError, ValueError):
            hours = 24.0
        if mode == "interval":
            return {
                "mode": "interval",
                "intervalHours": max(0.1, hours),
                "time": summary_time,
                "days": 1,
            }
        hour, minute = parse_hhmm(source_cfg.get("scheduleTime"), summary_time)
        try:
            days = max(1, int(source_cfg.get("scheduleDays") or 1))
        except (TypeError, ValueError):
            days = 1
        if mode == "daily":
            days = 1
        return {
            "mode": mode,
            "intervalHours": float(days * 24),
            "time": format_hhmm(hour, minute),
            "days": days,
        }
    try:
        hours = float(source_cfg.get("intervalHours") or 24)
    except (TypeError, ValueError):
        hours = 24.0
    if hours >= 24 and abs(hours / 24 - round(hours / 24)) < 1e-9:
        days = max(1, int(round(hours / 24)))
        return {
            "mode": "daily" if days == 1 else "days",
            "intervalHours": hours,
            "time": summary_time,
            "days": days,
        }
    return {"mode": "interval", "intervalHours": max(0.1, hours), "time": summary_time, "days": 1}


def source_window_hours(source_cfg: dict, cfg: dict) -> float:
    eff = effective_schedule(source_cfg, cfg)
    if eff["mode"] == "interval":
        return float(eff["intervalHours"])
    if eff["mode"] == "daily":
        return 24.0
    return float(eff["days"] * 24)


def next_run_at(source_cfg: dict, cfg: dict, last: datetime | None, now: datetime) -> datetime | None:
    eff = effective_schedule(source_cfg, cfg)
    if eff["mode"] == "interval":
        if last is None:
            return None
        return last + timedelta(hours=float(eff["intervalHours"]))
    hour, minute = parse_hhmm(eff["time"], str(cfg.get("summaryTime") or "12:00"))
    if last is None:
        candidate = now.replace(hour=hour, minute=minute, second=0, microsecond=0)
        if candidate <= now:
            candidate += timedelta(days=1)
        return candidate
    if eff["mode"] == "daily":
        candidate = last.replace(hour=hour, minute=minute, second=0, microsecond=0)
        if candidate <= last:
            candidate += timedelta(days=1)
        return candidate
    days = max(1, int(eff["days"]))
    candidate = last.replace(hour=hour, minute=minute, second=0, microsecond=0) + timedelta(days=days)
    while candidate <= last:
        candidate += timedelta(days=days)
    return candidate


def source_is_due(source_cfg: dict, cfg: dict, last: datetime | None, now: datetime) -> bool:
    if effective_schedule(source_cfg, cfg)["mode"] == "interval" and last is None:
        return True
    next_at = next_run_at(source_cfg, cfg, last, now)
    return next_at is not None and now >= next_at


@contextmanager
def run_guard():
    """Serialize collection/summary across daemon threads and CLI processes."""
    with _RUN_THREAD_LOCK:
        handle = open(RUN_LOCK_PATH, "a+", encoding="utf-8")
        try:
            fcntl.flock(handle.fileno(), fcntl.LOCK_EX)
            yield
        finally:
            try:
                fcntl.flock(handle.fileno(), fcntl.LOCK_UN)
            except OSError:
                pass
            handle.close()


def init_config(force: bool = False) -> str:
    ensure_dirs()
    if CONFIG_PATH.exists() and not force:
        return "exists"
    CONFIG_PATH.write_text(
        json.dumps(_default_config(), ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
    )
    return "created"


def load_status() -> dict:
    try:
        data = json.loads(STATUS_PATH.read_text(encoding="utf-8"))
        return data if isinstance(data, dict) else {}
    except (OSError, ValueError):
        return {}


def save_status(status: dict) -> None:
    ensure_dirs()
    tmp = STATUS_PATH.with_suffix(".json.tmp")
    tmp.write_text(json.dumps(status, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    tmp.replace(STATUS_PATH)


def _lock_file():
    import fcntl

    fh = open(LOCK_PATH, "a+", encoding="utf-8")
    fcntl.flock(fh, fcntl.LOCK_EX)
    return fh


def load_inbox() -> list[dict]:
    items: list[dict] = []
    try:
        with open(INBOX_PATH, encoding="utf-8") as f:
            for line in f:
                line = line.strip()
                if not line:
                    continue
                try:
                    item = json.loads(line)
                except ValueError:
                    continue
                if isinstance(item, dict) and item.get("id"):
                    items.append(item)
    except OSError:
        pass
    return items


def make_id(source: str, *parts: str) -> str:
    raw = "|".join([source, *[str(p or "") for p in parts]])
    return hashlib.sha1(raw.encode("utf-8")).hexdigest()[:20]


def normalize_item(item: dict, cfg: dict) -> dict:
    source = str(item.get("source") or "manual").strip().lower()
    kind = str(item.get("kind") or "note")
    title = str(item.get("title") or "").strip()
    text = str(item.get("text") or "").strip()
    if not title:
        title = (text[:40] + "…") if len(text) > 40 else (text or "未命名记录")
    captured = iso(now_local(cfg))
    created = str(item.get("createdAt") or captured)
    uid = str(item.get("id") or make_id(source, item.get("url") or "", text or title))
    # 得到大脑笔记的正文是官方接口给出的完整总结，保留上限与其他长记录一致（20000 字）。
    text_limit = 20000 if (kind in {"conversation", "link"} or source == "dedao") else 8000
    return {
        "id": uid,
        "source": source,
        "kind": kind,
        "title": title[:200],
        "text": text[:text_limit],
        "url": str(item.get("url") or "")[:1000],
        "tags": list(item.get("tags") or [])[:20],
        "createdAt": created,
        "capturedAt": captured,
        "meta": item.get("meta") if isinstance(item.get("meta"), dict) else {},
    }


def append_items(items: list[dict], cfg: dict) -> int:
    """追加新条目，按 id 去重。返回新增数量。"""
    if not items:
        return 0
    ensure_dirs()
    fh = _lock_file()
    try:
        existing = {it["id"]: it for it in load_inbox()}
        new_items = []
        updated = False
        for raw in items:
            item = normalize_item(raw, cfg)
            if item["id"] in existing:
                # 同一 id 拿到更完整的正文时（例如得到大脑 preview -> 全文）更新原条目
                old = existing[item["id"]]
                old_meta = old.get("meta") if isinstance(old.get("meta"), dict) else {}
                new_meta = item.get("meta") if isinstance(item.get("meta"), dict) else {}
                longer = len(item.get("text") or "") > len(old.get("text") or "")
                newer = item.get("kind") == "conversation" and str(
                    new_meta.get("lastAt") or ""
                ) > str(old_meta.get("lastAt") or "")
                if longer or newer:
                    existing[item["id"]] = item
                    updated = True
                continue
            existing[item["id"]] = item
            new_items.append(item)
        # 对话框记录会覆盖同一会话里旧的“只有用户提问”条目：旧条目保留在收件库，
        # 但标记 supersededBy，避免重复进入总结。
        conversations = {}
        for item in existing.values():
            if item.get("kind") == "conversation":
                cid = str((item.get("meta") or {}).get("conversationId") or "")
                if cid:
                    conversations[(item.get("source"), cid)] = item["id"]
        if conversations:
            for item in existing.values():
                if item.get("kind") == "conversation":
                    continue
                meta = item.get("meta")
                if not isinstance(meta, dict):
                    continue
                cid = str(meta.get("sessionId") or "")
                conv_id = conversations.get((item.get("source"), cid))
                if conv_id and meta.get("supersededBy") != conv_id:
                    meta["supersededBy"] = conv_id
                    updated = True
        if new_items or updated:
            with open(INBOX_PATH, "w", encoding="utf-8") as f:
                for item in existing.values():
                    f.write(json.dumps(item, ensure_ascii=False) + "\n")
        return len(new_items)
    finally:
        fh.close()


WELCOME_DOCS = (
    {
        "id": "system-doc-author",
        "title": "作者的话",
        "file": "author-note.md",
        "tag": "作者的话",
        "kind": "author",
    },
    {
        "id": "system-doc-guide",
        "title": "使用说明",
        "file": "usage-guide.md",
        "tag": "使用说明",
        "kind": "guide",
    },
)


def seed_welcome_docs(cfg: dict | None = None) -> int:
    """独立版启动时把两份内置说明放进收件箱，让下载软件的人也能看到。

    文档作为两条独立的收件箱记录保存，但不参与今日总结和今日统计。
    已存在的系统文档不会重复添加；随版本更新内容时会原地刷新文字。
    """
    if not STANDALONE:
        return 0
    cfg = cfg if isinstance(cfg, dict) else load_config()
    docs_dir = APP_DIR / "docs"
    now = iso(now_local(cfg))
    ensure_dirs()
    fh = _lock_file()
    try:
        items = load_inbox()
        by_id = {str(it.get("id") or ""): idx for idx, it in enumerate(items)}
        added = 0
        changed = False
        for spec in WELCOME_DOCS:
            try:
                text = (docs_dir / spec["file"]).read_text(encoding="utf-8").strip()
            except (OSError, UnicodeError):
                continue
            if not text:
                continue
            raw = {
                "id": spec["id"],
                "source": "manual",
                "kind": "note",
                "title": spec["title"],
                "text": text,
                "tags": ["说明", spec["tag"]],
                "createdAt": now,
                "meta": {
                    "format": "markdown",
                    "markdown": True,
                    "systemDoc": spec["kind"],
                },
            }
            if spec["id"] in by_id:
                current = items[by_id[spec["id"]]]
                if (
                    current.get("text") != text
                    or current.get("title") != spec["title"]
                    or current.get("tags") != raw["tags"]
                    or current.get("meta") != raw["meta"]
                ):
                    updated = normalize_item({**current, **raw}, cfg)
                    updated["createdAt"] = current.get("createdAt") or now
                    items[by_id[spec["id"]]] = updated
                    changed = True
                continue
            item = normalize_item(raw, cfg)
            items.append(item)
            by_id[spec["id"]] = len(items) - 1
            added += 1
            changed = True
        if changed:
            with open(INBOX_PATH, "w", encoding="utf-8") as out:
                for item in items:
                    out.write(json.dumps(item, ensure_ascii=False) + "\n")
        return added
    finally:
        fh.close()


# -------------------------------------------------------------------- import
def _import_messages_to_text(msgs) -> str:
    parts: list[str] = []
    for m in msgs:
        if isinstance(m, str):
            s = m.strip()
            if s:
                parts.append(s)
            continue
        if not isinstance(m, dict):
            continue
        role = str(
            m.get("role") or m.get("author") or m.get("sender") or m.get("speaker") or ""
        ).strip().lower()
        content = (
            m.get("content")
            or m.get("text")
            or m.get("message")
            or m.get("body")
            or m.get("value")
            or ""
        )
        if isinstance(content, list):
            chunks = []
            for p in content:
                if isinstance(p, dict):
                    chunks.append(str(p.get("text") or p.get("content") or ""))
                elif isinstance(p, str):
                    chunks.append(p)
            content = "".join(chunks)
        content = str(content or "").strip()
        if not content:
            continue
        if role in ("user", "human"):
            parts.append("【用户】" + content)
        elif role in ("assistant", "ai", "bot", "grok", "deepseek"):
            parts.append("【助手】" + content)
        else:
            parts.append(content)
    return "\n\n".join(parts)


def _import_extract(node, out: list[dict], depth: int = 0) -> None:
    if depth > 8:
        return
    if isinstance(node, dict):
        msgs = None
        for key in ("messages", "contents", "chats", "conversation", "conversations", "history", "dialog"):
            v = node.get(key)
            if isinstance(v, list):
                msgs = v
                break
        title = None
        for key in ("title", "name", "subject", "topic", "label"):
            v = node.get(key)
            if isinstance(v, str) and v.strip():
                title = v.strip()
                break
        if msgs is not None:
            text = _import_messages_to_text(msgs)
            if text:
                out.append({"title": title or "", "text": text})
                return
        for v in node.values():
            _import_extract(v, out, depth + 1)
    elif isinstance(node, list):
        for v in node:
            _import_extract(v, out, depth + 1)


def parse_import_text(text: str, source: str) -> list[dict]:
    text = (text or "").strip()
    if not text:
        return []
    items: list[dict] = []
    try:
        data = json.loads(text)
    except ValueError:
        data = None
    if data is not None:
        _import_extract(data, items)
    if not items:
        title = text[:40] + ("…" if len(text) > 40 else "")
        items.append({"title": title, "text": text})
    result = []
    for it in items[:200]:
        body = str(it.get("text") or "").strip()
        if not body:
            continue
        result.append(
            {
                "title": str(it.get("title") or "").strip()[:200],
                "text": body[:20000],
            }
        )
    return result


def parse_import_zip(zip_b64: str, source: str) -> list[dict]:
    import base64
    import io
    import zipfile

    try:
        raw = base64.b64decode(zip_b64 or "")
    except Exception:  # noqa: BLE001
        return []
    items: list[dict] = []
    try:
        with zipfile.ZipFile(io.BytesIO(raw)) as zf:
            for name in zf.namelist():
                if name.endswith((".json", ".txt", ".md")):
                    try:
                        content = zf.read(name).decode("utf-8", errors="replace")
                    except Exception:  # noqa: BLE001
                        continue
                    items.extend(parse_import_text(content, source))
    except Exception:  # noqa: BLE001
        return []
    return items


_IMPORT_BRAND_PATTERNS = {
    "deepseek": re.compile(r"(?i)\bdeepseek\b"),
    "grok": re.compile(r"(?i)\b(?:grok|x\.ai|xai)\b"),
}


def _zip_detection_text(zip_b64: str) -> str:
    """只读小体积的 zip 条目名和文本内容，用来判断导出文件的来源品牌。"""
    import base64
    import io
    import zipfile

    try:
        raw = base64.b64decode(zip_b64 or "", validate=False)
    except Exception:  # noqa: BLE001
        return ""
    chunks: list[str] = []
    try:
        with zipfile.ZipFile(io.BytesIO(raw)) as zf:
            for index, name in enumerate(zf.namelist()):
                if index > 200:
                    break
                chunks.append(str(name))
                if str(name).endswith((".json", ".txt", ".md")):
                    try:
                        with zf.open(name) as fh:
                            data = fh.read(20000)
                    except Exception:  # noqa: BLE001
                        continue
                    chunks.append(data.decode("utf-8", "replace"))
    except Exception:  # noqa: BLE001
        return ""
    return "\n".join(chunks)


def detect_import_source(text: str, zip_b64: str = "") -> str:
    """根据导出文件内容里的品牌线索自动判断来源：deepseek / grok / 无法判断为空。

    只认明确的品牌标记（deepseek、grok、x.ai、xai）；同时出现两边的标记视为
    不确定，返回空字符串，由用户选择的来源生效。
    """
    try:
        combined = str(text or "")
        if zip_b64:
            zip_text = _zip_detection_text(zip_b64)
            if zip_text:
                combined += "\n" + zip_text
        brands = set()
        for name, pattern in _IMPORT_BRAND_PATTERNS.items():
            if pattern.search(combined):
                brands.add(name)
        if brands == {"deepseek"}:
            return "deepseek"
        if brands == {"grok"}:
            return "grok"
        return ""
    except Exception:  # noqa: BLE001
        return ""


def import_preview(text: str, source: str, cfg: dict, zip_b64: str = "") -> dict:
    requested = str(source or "manual").strip().lower()
    detected = detect_import_source(text, zip_b64)
    source = detected or requested
    parsed = parse_import_zip(zip_b64, source) if zip_b64 else parse_import_text(text, source)
    existing = {it["id"]: it for it in load_inbox()}
    label = source_name(source)
    items = []
    new_count = 0
    dup_count = 0
    for p in parsed:
        body = p["text"]
        title = p["title"] or (body[:40] + ("…" if len(body) > 40 else ""))
        uid = make_id(source, "", body or title)
        status = "dup" if uid in existing else "new"
        if status == "dup":
            dup_count += 1
        else:
            new_count += 1
        items.append(
            {
                "id": uid,
                "title": title,
                "text": body,
                "source": source,
                "kind": "conversation",
                "tags": [label, "对话"],
                "status": status,
                "preview": body[:200],
            }
        )
    return {
        "ok": True,
        "source": source,
        "label": label,
        "items": items,
        "requestedSource": requested,
        "detectedSource": detected,
        "stats": {
            "new": new_count,
            "dup": dup_count,
            "failed": 0,
            "total": new_count + dup_count,
        },
    }


def import_commit(items: list[dict], cfg: dict) -> dict:
    if not isinstance(items, list):
        return {"ok": False, "added": 0, "error": "没有可导入的内容"}
    normalized = []
    for it in items:
        if not isinstance(it, dict):
            continue
        body = str(it.get("text") or "").strip()
        if not body:
            continue
        normalized.append(
            {
                "source": str(it.get("source") or "manual").strip().lower(),
                "kind": str(it.get("kind") or "conversation"),
                "title": str(it.get("title") or "").strip(),
                "text": body,
                "tags": list(it.get("tags") or [])[:20],
            }
        )
    added = append_items(normalized, cfg)
    return {"ok": True, "added": added}


def parse_datetime(value: str, tz) -> datetime | None:
    try:
        dt = datetime.fromisoformat(str(value).replace("Z", "+00:00"))
    except ValueError:
        return None
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=tz)
    return dt.astimezone(tz)


def is_superseded(item: dict) -> bool:
    meta = item.get("meta")
    return isinstance(meta, dict) and bool(meta.get("supersededBy"))


def is_system_doc(item: dict) -> bool:
    """随 App 预置在收件箱里的说明文档（作者的话 / 使用说明）。"""
    meta = item.get("meta")
    if isinstance(meta, dict) and meta.get("systemDoc"):
        return True
    return str(item.get("id") or "") in {"system-doc-author", "system-doc-guide"}


# --------------------------------------------------------------- collection
def load_adapter(source: str):
    import importlib

    sys.path.insert(0, str(Path(__file__).resolve().parent))
    module = importlib.import_module(f"adapters.{source}")
    # daemon 常驻，重新加载适配器以便修改代码后下一次采集立即生效
    try:
        importlib.reload(module)
    except Exception:  # noqa: BLE001
        pass
    return module


def read_raw_config() -> dict:
    ensure_dirs()
    try:
        data = json.loads(CONFIG_PATH.read_text(encoding="utf-8"))
        return data if isinstance(data, dict) else {}
    except (OSError, ValueError):
        return {}


def write_config_file(raw: dict) -> None:
    ensure_dirs()
    if CONFIG_PATH.exists():
        try:
            CONFIG_PATH.with_suffix(".json.bak").write_bytes(CONFIG_PATH.read_bytes())
        except OSError:
            pass
    tmp = CONFIG_PATH.with_suffix(".json.tmp")
    tmp.write_text(json.dumps(raw, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    tmp.replace(CONFIG_PATH)


def link_import_config(raw: dict | None = None) -> dict:
    """归一化 linkImport 设置（缺省/脏数据都给出安全默认值）。"""
    raw = raw if isinstance(raw, dict) else {}
    section = raw.get("linkImport")
    section = section if isinstance(section, dict) else {}
    official = section.get("dedaoOfficial", False)
    if isinstance(official, str):
        official = official.strip().lower() in {"1", "true", "yes", "on"}
    else:
        official = bool(official)
    path = section.get("getnotePath", "")
    path = path.strip() if isinstance(path, str) else ""
    return {"dedaoOfficial": official, "getnotePath": path}


def link_settings_payload() -> dict:
    """前端「链接导入设置」当前值（GET /link/settings）。"""
    cfg = load_config()
    settings = link_import_config(cfg)
    health = _adapter_health("dedao", cfg, force=False)
    return {
        "ok": True,
        "dedaoOfficial": bool(settings["dedaoOfficial"]),
        "getnotePath": settings["getnotePath"],
        "getnoteAvailable": bool(health.get("ok")),
    }


def save_link_settings(payload: dict) -> dict:
    """保存「链接导入设置」；保留无关配置，写法与其他配置保存一致（带 .bak）。"""
    if not isinstance(payload, dict):
        raise ValueError("保存内容格式不正确")
    raw = read_raw_config()
    section = raw.get("linkImport")
    section = dict(section) if isinstance(section, dict) else {}
    if "dedaoOfficial" in payload:
        value = payload.get("dedaoOfficial")
        if isinstance(value, str):
            value = value.strip().lower() in {"1", "true", "yes", "on"}
        section["dedaoOfficial"] = bool(value)
    if "getnotePath" in payload:
        value = payload.get("getnotePath")
        if value is None:
            value = ""
        if not isinstance(value, str):
            raise ValueError("getnote 路径需要是文字")
        path = value.strip()
        if len(path) > 500:
            raise ValueError("getnote 路径太长了")
        if any(ord(ch) < 32 or ch == "\x7f" for ch in path):
            raise ValueError("getnote 路径里不能有控制字符")
        section["getnotePath"] = path
    section.setdefault("dedaoOfficial", False)
    section.setdefault("getnotePath", "")
    raw["linkImport"] = section
    write_config_file(raw)
    return link_settings_payload()


def validate_hhmm(text) -> tuple[int, int]:
    match = re.match(r"^(\d{1,2}):(\d{2})$", str(text or "").strip())
    if not match:
        raise ValueError("导入时间要写成 HH:MM，例如 08:00")
    hour, minute = int(match.group(1)), int(match.group(2))
    if not (0 <= hour < 24 and 0 <= minute < 60):
        raise ValueError("导入时间不在有效范围内")
    return hour, minute


def default_field_value(field: dict):
    if "default" in field:
        return field.get("default")
    kind = str(field.get("type") or "text")
    if kind == "toggle":
        return False
    if kind == "number":
        return field.get("min", 0)
    if kind == "select":
        options = field.get("options") or []
        if options:
            first = options[0]
            return first.get("value", first.get("label")) if isinstance(first, dict) else first
        return ""
    return ""


def coerce_field_value(field: dict, value) -> object:
    label = str(field.get("label") or field.get("key") or "字段")
    kind = str(field.get("type") or "text")
    if kind == "toggle":
        if isinstance(value, bool):
            return value
        return str(value).strip().lower() in {"1", "true", "yes", "on"}
    if kind == "number":
        if value is None or value == "":
            raise ValueError(f"{label}需要一个数字")
        try:
            number = float(value)
        except (TypeError, ValueError):
            raise ValueError(f"{label}需要一个数字")
        if not math.isfinite(number):
            raise ValueError(f"{label}需要一个数字")
        if field.get("min") is not None and number < float(field["min"]):
            raise ValueError(f"{label}不能小于 {field['min']}")
        if field.get("max") is not None and number > float(field["max"]):
            raise ValueError(f"{label}不能大于 {field['max']}")
        if field.get("integer") or float(number).is_integer():
            return int(number)
        return number
    if kind == "select":
        allowed = []
        for option in field.get("options") or []:
            if isinstance(option, dict):
                allowed.append(option.get("value", option.get("label")))
            else:
                allowed.append(option)
        text = str(value or "")
        if text not in [str(item) for item in allowed]:
            raise ValueError(f"{label}的选项不正确")
        return text
    text = str(value or "").strip()
    if field.get("required") and not text:
        raise ValueError(f"{label}不能为空")
    if field.get("maxLength") and len(text) > int(field["maxLength"]):
        raise ValueError(f"{label}太长了")
    return text


# 独立版里需要自建环境的四个适配器；其余适配器保持插件模式可用。
_SELF_MADE_ADAPTERS = ("dsh", "dedao", "deepseek", "grok")
_SOURCE_CHECK_TYPES = _SELF_MADE_ADAPTERS
_ADAPTER_HEALTH_TTL = 25.0
_ADAPTER_HEALTH_CACHE: dict[tuple, tuple[float, dict]] = {}
_ADAPTER_HEALTH_LOCK = threading.Lock()


def _adapter_health_key(name: str, cfg: dict | None) -> tuple:
    link = (cfg or {}).get("linkImport") if isinstance(cfg, dict) else {}
    link = link if isinstance(link, dict) else {}
    getnote_path = link.get("getnotePath")
    getnote_path = getnote_path.strip() if isinstance(getnote_path, str) else ""
    key_fp = ""
    client_id = ""
    if name == "dedao":
        try:
            api_key = dedao_api_key(cfg if isinstance(cfg, dict) else None)
            key_fp = hashlib.sha1(api_key.encode("utf-8")).hexdigest()[:12] if api_key else ""
        except Exception:  # noqa: BLE001
            key_fp = ""
        try:
            value = (cfg or {}).get("dedaoClientId") if isinstance(cfg, dict) else ""
            client_id = value.strip() if isinstance(value, str) else ""
        except Exception:  # noqa: BLE001
            client_id = ""
    return (name, getnote_path, key_fp, client_id)


def _getnote_api_module():
    """懒加载 adapters.getnote_api；失败时返回 None（不让接口崩溃）。"""
    try:
        sys.path.insert(0, str(Path(__file__).resolve().parent))
        import adapters.getnote_api as getnote_api

        return getnote_api
    except Exception:  # noqa: BLE001
        return None


def _ensure_dedao_runtime() -> None:
    """把当前模式下读取 dedao Key / 判断独立版的函数注入得到大脑 API 客户端。"""
    getnote_api = _getnote_api_module()
    if getnote_api is None:
        return
    try:
        getnote_api.configure_runtime(dedao_api_key, lambda: bool(STANDALONE))
    except Exception:  # noqa: BLE001
        pass


def _run_adapter_health(name: str, cfg: dict | None) -> dict:
    if name == "dedao":
        _ensure_dedao_runtime()
    try:
        module = load_adapter(name)
    except Exception as exc:  # noqa: BLE001
        return {
            "ok": False,
            "missing": ["未知来源"],
            "version_ok": True,
            "message": f"没有找到这个来源适配器：{type(exc).__name__}: {exc}",
        }
    fn = getattr(module, "check_environment", None)
    if not callable(fn):
        return {
            "ok": False,
            "missing": ["未知来源"],
            "version_ok": True,
            "message": "这个来源不支持环境检查",
        }
    try:
        result = fn({}, cfg if isinstance(cfg, dict) else {})
    except Exception as exc:  # noqa: BLE001
        return {
            "ok": False,
            "missing": [],
            "version_ok": True,
            "message": f"环境检查失败：{type(exc).__name__}: {exc}",
        }
    if not isinstance(result, dict):
        return {
            "ok": False,
            "missing": [],
            "version_ok": True,
            "message": "环境检查没有返回有效结果",
        }
    missing = [
        str(item) for item in (result.get("missing") or []) if str(item or "").strip()
    ]
    out = {
        "ok": bool(result.get("ok")),
        "missing": missing,
        "version_ok": bool(result.get("version_ok", True)),
        "message": str(result.get("message") or ""),
    }
    for key in (
        "softwareCategory",
        "softwareTypeCustom",
        "softwareTypeLabel",
        "configType",
        "configTypeLabel",
        "dependencySummary",
    ):
        val = str(result.get(key) or "").strip()
        if val:
            out[key] = val
    return out


def _adapter_health(name: str, cfg: dict | None = None, force: bool = False) -> dict:
    """检查适配器运行环境；非强制时缓存约 25 秒，避免 /sources 反复跑子进程。"""
    key = _adapter_health_key(name, cfg)
    if not force:
        now = time.monotonic()
        with _ADAPTER_HEALTH_LOCK:
            cached = _ADAPTER_HEALTH_CACHE.get(key)
            if cached and now - cached[0] < _ADAPTER_HEALTH_TTL:
                return dict(cached[1])
    result = _run_adapter_health(name, cfg)
    with _ADAPTER_HEALTH_LOCK:
        _ADAPTER_HEALTH_CACHE[key] = (time.monotonic(), result)
        if len(_ADAPTER_HEALTH_CACHE) > 32:
            for old_key in list(_ADAPTER_HEALTH_CACHE)[:8]:
                _ADAPTER_HEALTH_CACHE.pop(old_key, None)
    return dict(result)


def _invalidate_adapter_health(name: str | None = None) -> None:
    """保存/清除密钥后立刻丢弃健康检查缓存，让 /sources 与 /source/check 反映新状态。"""
    with _ADAPTER_HEALTH_LOCK:
        if name is None:
            _ADAPTER_HEALTH_CACHE.clear()
            return
        for key in list(_ADAPTER_HEALTH_CACHE):
            if key and key[0] == name:
                _ADAPTER_HEALTH_CACHE.pop(key, None)


def _adapter_available(name: str, cfg: dict | None = None) -> tuple[bool, str]:
    if not STANDALONE or name not in _SELF_MADE_ADAPTERS:
        return True, ""
    health = _adapter_health(name, cfg if isinstance(cfg, dict) else load_config())
    if health.get("ok"):
        return True, ""
    detail = str(health.get("message") or "").strip()
    if not detail:
        detail = "、".join(str(x) for x in (health.get("missing") or []) if str(x or "").strip())
    if not detail:
        detail = "缺少所需运行环境"
    return False, "需自建：" + detail


def check_source_environment(payload: dict, cfg: dict | None = None) -> dict:
    """POST /source/check：强制重新检查某个来源的独立版环境。"""
    source_type = ""
    if isinstance(payload, dict):
        source_type = str(payload.get("type") or "").strip().lower()
    if source_type not in _SOURCE_CHECK_TYPES:
        return {
            "ok": False,
            "type": source_type,
            "available": False,
            "missing": ["未知来源"],
            "versionOk": True,
            "message": "这个来源不支持环境检查，只支持 DSH Go、得到大脑、DeepSeek、Grok",
        }
    cfg = cfg if isinstance(cfg, dict) else load_config()
    health = _adapter_health(source_type, cfg, force=True)
    missing = [str(x) for x in (health.get("missing") or [])]
    message = str(health.get("message") or "")
    if not message and missing:
        message = "缺少：" + "、".join(missing)
    available = bool(health.get("ok"))
    info = {}
    try:
        module = load_adapter(source_type)
        meta = getattr(module, "META", None)
        raw_standalone = meta.get("standalone") if isinstance(meta, dict) else {}
        override = ""
        for sc in (cfg.get("sources") or {}).values():
            if not isinstance(sc, dict):
                continue
            if str(sc.get("type") or "") != source_type:
                continue
            custom = str(sc.get("softwareTypeCustom") or "").strip()
            if custom:
                override = custom
                break
        info = adapter_categories.display_meta(raw_standalone, override)
    except Exception:  # noqa: BLE001
        info = adapter_categories.display_meta({})
    return {
        "ok": available,
        "type": source_type,
        "available": available,
        "missing": missing,
        "versionOk": bool(health.get("version_ok")),
        "message": message,
        **info,
    }


def adapter_catalog(cfg: dict | None = None) -> list[dict]:
    if not isinstance(cfg, dict):
        try:
            cfg = load_config()
        except Exception:  # noqa: BLE001
            cfg = {}
    root = Path(__file__).resolve().parent / "adapters"
    catalog = []
    preference = ["dsh", "dedao", "deepseek", "grok"]
    for path in sorted(root.glob("*.py")):
        name = path.stem
        if name.startswith("_"):
            continue
        try:
            module = load_adapter(name)
        except Exception:  # noqa: BLE001
            continue
        if not hasattr(module, "collect"):
            continue
        meta = getattr(module, "META", None)
        meta = meta if isinstance(meta, dict) else {}
        fields = []
        for field in meta.get("fields") or []:
            if isinstance(field, dict) and field.get("key"):
                fields.append(dict(field))
        title = str(meta.get("title") or getattr(module, "NAME", name) or name)
        available, unavailable_reason = _adapter_available(name, cfg)
        raw_standalone = meta.get("standalone")
        raw_standalone = raw_standalone if isinstance(raw_standalone, dict) else {}
        display = adapter_categories.display_meta(raw_standalone)
        standalone = {
            "builtin": bool(raw_standalone.get("builtin", True)),
            **display,
            "requires": [
                str(x) for x in (raw_standalone.get("requires") or []) if str(x or "").strip()
            ][:12],
            "tutorial": str(raw_standalone.get("tutorial") or ""),
            "healthcheck": str(raw_standalone.get("healthcheck") or ""),
        }
        catalog.append(
            {
                "type": name,
                "title": title,
                "description": str(meta.get("description") or ""),
                "method": [str(x) for x in (meta.get("method") or [])][:12],
                "defaultName": str(meta.get("defaultName") or title),
                "defaultIntervalHours": float(meta.get("defaultIntervalHours") or 24),
                "needsVpn": bool(meta.get("needsVpn")),
                "fields": fields,
                "available": available,
                "unavailableReason": unavailable_reason,
                "standalone": standalone,
            }
        )
    catalog.sort(
        key=lambda item: (
            preference.index(item["type"]) if item["type"] in preference else len(preference),
            item["title"],
        )
    )
    return catalog


def source_meta(source_type: str, catalog: list[dict] | None = None) -> dict:
    for item in catalog or adapter_catalog():
        if item.get("type") == source_type:
            return item
    return {
        "type": source_type,
        "title": source_type,
        "description": "",
        "defaultName": source_type,
        "defaultIntervalHours": 24.0,
        "needsVpn": False,
        "fields": [],
        "available": True,
        "unavailableReason": "",
        "standalone": {
            "builtin": True,
            **adapter_categories.display_meta({}),
            "requires": [],
            "tutorial": "",
            "healthcheck": "",
        },
    }


_TUTORIAL_SOURCES = ("dsh", "dedao", "deepseek", "grok")


def tutorial_payload(source) -> dict:
    """GET /tutorial：只允许固定白名单里的来源教程，避免任意文件读取。"""
    source = str(source or "").strip().lower()
    if source not in _TUTORIAL_SOURCES:
        return {"ok": False, "error": "没有这个来源的教程"}
    # 用当前 APP_DIR 拼路径：独立版启动时 embedded.start 会把 APP_DIR 指到解包后的目录。
    path = APP_DIR / "tutorials" / f"{source}.md"
    try:
        markdown = path.read_text(encoding="utf-8")
    except OSError:
        return {"ok": False, "error": "教程文件不存在"}
    title = source
    try:
        module = load_adapter(source)
        meta = getattr(module, "META", None)
        if isinstance(meta, dict) and meta.get("title"):
            title = str(meta.get("title"))
    except Exception:  # noqa: BLE001
        pass
    return {"ok": True, "source": source, "title": title, "markdown": markdown}


def build_sources_payload(now: datetime | None = None) -> dict:
    cfg = load_config()
    status = load_status()
    now = now or now_local(cfg)
    catalog = adapter_catalog(cfg)
    by_type = {item["type"]: item for item in catalog}
    collected = status.get("collected") if isinstance(status.get("collected"), dict) else {}
    sources = []
    for source_id, source_cfg in (cfg.get("sources") or {}).items():
        if not isinstance(source_cfg, dict):
            continue
        source_type = str(source_cfg.get("type") or source_id)
        meta = by_type.get(source_type) or source_meta(source_type, catalog)
        override_custom = str(source_cfg.get("softwareTypeCustom") or "").strip()
        if override_custom:
            meta = dict(meta)
            standalone_copy = dict(meta.get("standalone") or {})
            standalone_copy.update(
                adapter_categories.display_meta(standalone_copy, override_custom)
            )
            meta["standalone"] = standalone_copy
        available, unavailable_reason = _adapter_available(source_type, cfg)
        entry = collected.get(source_id) if isinstance(collected.get(source_id), dict) else {}
        last = parse_datetime(str(entry.get("at") or ""), now.tzinfo)
        schedule = effective_schedule(source_cfg, cfg)
        next_at = next_run_at(source_cfg, cfg, last, now)
        fields = {}
        for field in meta.get("fields") or []:
            key = field.get("key")
            if key:
                fields[key] = source_cfg.get(key, default_field_value(field))
        sources.append(
            {
                "id": source_id,
                "type": source_type,
                "name": str(source_cfg.get("name") or meta.get("defaultName") or source_id),
                "enabled": bool(source_cfg.get("enabled", True)),
                "scheduleMode": schedule["mode"],
                "intervalHours": schedule["intervalHours"],
                "scheduleTime": schedule["time"],
                "scheduleDays": schedule["days"],
                "nextRunAt": iso(next_at) if next_at else None,
                "due": source_is_due(source_cfg, cfg, last, now),
                "lastAt": str(entry.get("at") or "") or None,
                "lastOk": bool(entry.get("ok")) if entry else None,
                "lastAdded": entry.get("added") if entry else None,
                "lastFetched": entry.get("fetched") if entry else None,
                "lastError": str(entry.get("error") or "") if entry else "",
                "fields": fields,
                "meta": meta,
                "available": available,
                "unavailableReason": unavailable_reason,
            }
        )
    return {
        "ok": True,
        "standalone": STANDALONE,
        "now": iso(now),
        "summaryTime": str(cfg.get("summaryTime") or "12:00"),
        "sources": sources,
        "catalog": catalog,
    }


def save_source_payload(payload: dict) -> dict:
    if not isinstance(payload, dict):
        raise ValueError("保存内容格式不正确")
    cfg = load_config()
    raw = read_raw_config()
    raw_sources = raw.get("sources")
    if not isinstance(raw_sources, dict):
        raw_sources = {}
        raw["sources"] = raw_sources
    catalog = {item["type"]: item for item in adapter_catalog(cfg)}
    source_id = str(payload.get("id") or "").strip()
    if source_id:
        if source_id not in raw_sources:
            raise ValueError("这个导入来源不存在")
        existing = raw_sources[source_id] if isinstance(raw_sources[source_id], dict) else {}
        source_type = str(existing.get("type") or source_id)
        meta = catalog.get(source_type) or source_meta(source_type, list(catalog.values()))
        source = dict(existing)
        is_new = False
        old_schedule = effective_schedule(source, cfg)
    else:
        source_type = str(payload.get("type") or "").strip()
        if source_type not in catalog:
            raise ValueError("没有这个导入方式")
        meta = catalog[source_type]
        source = {"type": source_type}
        is_new = True
        old_schedule = {
            "mode": "interval",
            "intervalHours": float(meta.get("defaultIntervalHours") or 24),
            "time": str(cfg.get("summaryTime") or "12:00"),
            "days": 1,
        }
        source_id = source_type
        if source_id in raw_sources:
            source_id = f"{source_type}-{uuid.uuid4().hex[:6]}"
        while source_id in raw_sources:
            source_id = f"{source_type}-{uuid.uuid4().hex[:6]}"
    if "softwareTypeCustom" in payload:
        custom_raw = payload.get("softwareTypeCustom")
        if custom_raw is None:
            custom_raw = ""
        if not isinstance(custom_raw, str):
            raise ValueError("软件类型显示名需要文字")
        custom = custom_raw.strip()
        if len(custom) > 24:
            raise ValueError("软件类型显示名最多 24 个字")
        if custom:
            source["softwareTypeCustom"] = custom
        else:
            source.pop("softwareTypeCustom", None)
    name = str(payload.get("name", source.get("name", meta.get("defaultName") or source_type)) or "").strip()
    if not name:
        name = str(meta.get("defaultName") or source_type)
    if len(name) > 60:
        raise ValueError("来源名称最多 60 个字")
    enabled = payload.get("enabled", source.get("enabled", True))
    if isinstance(enabled, str):
        enabled = enabled.strip().lower() in {"1", "true", "yes", "on"}
    mode = str(payload.get("scheduleMode") or old_schedule.get("mode") or "interval").strip().lower()
    if mode not in {"interval", "daily", "days"}:
        raise ValueError("调度方式不正确")
    try:
        hours = float(payload.get("intervalHours", old_schedule.get("intervalHours", 24)))
    except (TypeError, ValueError):
        raise ValueError("间隔小时需要数字")
    if not math.isfinite(hours) or hours <= 0 or hours > 24 * 365:
        raise ValueError("间隔小时不在有效范围内")
    hour, minute = validate_hhmm(
        payload.get("scheduleTime", old_schedule.get("time", cfg.get("summaryTime", "12:00")))
    )
    try:
        days = int(payload.get("scheduleDays", old_schedule.get("days", 1)))
    except (TypeError, ValueError):
        raise ValueError("间隔天数需要整数")
    if days < 1 or days > 365:
        raise ValueError("间隔天数不在有效范围内")
    if mode == "daily":
        days = 1
        hours = 24.0
    elif mode == "days":
        hours = float(days * 24)
    source.update(
        {
            "type": source_type,
            "name": name,
            "enabled": bool(enabled),
            "scheduleMode": mode,
            "intervalHours": hours,
            "scheduleTime": format_hhmm(hour, minute),
            "scheduleDays": days,
        }
    )
    fields = payload.get("fields")
    fields = fields if isinstance(fields, dict) else {}
    for field in meta.get("fields") or []:
        key = str(field.get("key") or "")
        if not key:
            continue
        if key in fields:
            source[key] = coerce_field_value(field, fields[key])
        elif is_new:
            source[key] = coerce_field_value(field, default_field_value(field))
    raw_sources[source_id] = source
    write_config_file(raw)
    return {"ok": True, "id": source_id}


def delete_source_payload(payload: dict) -> dict:
    if not isinstance(payload, dict):
        raise ValueError("删除内容格式不正确")
    source_id = str(payload.get("id") or "").strip()
    raw = read_raw_config()
    sources = raw.get("sources")
    if not isinstance(sources, dict) or source_id not in sources:
        raise ValueError("这个导入来源不存在")
    del sources[source_id]
    write_config_file(raw)
    status = load_status()
    collected = status.get("collected")
    if isinstance(collected, dict):
        collected.pop(source_id, None)
        status["collected"] = collected
        save_status(status)
    return {"ok": True, "id": source_id}


def save_summary_time(value) -> dict:
    hour, minute = validate_hhmm(value)
    raw = read_raw_config()
    raw["summaryTime"] = format_hhmm(hour, minute)
    write_config_file(raw)
    return {"ok": True, "summaryTime": raw["summaryTime"]}


def collect_source(name: str, source_cfg: dict, cfg: dict, now: datetime) -> dict:
    status_entry = {"at": iso(now), "ok": False, "added": 0, "error": ""}
    adapter_type = str(source_cfg.get("type") or name)
    if adapter_type == "dedao":
        _ensure_dedao_runtime()
    available, unavailable_reason = _adapter_available(adapter_type, cfg)
    if not available:
        status_entry.update({"skipped": True, "error": unavailable_reason})
        return status_entry
    try:
        module = load_adapter(adapter_type)
        hours = source_window_hours(source_cfg, cfg)
        since = now - timedelta(hours=hours)
        items = module.collect(source_cfg, cfg, since, now)
        added = append_items(list(items or []), cfg)
        status_entry.update({"ok": True, "added": added, "fetched": len(items or [])})
    except Exception as exc:  # noqa: BLE001
        status_entry["error"] = f"{type(exc).__name__}: {exc}"
        log(f"collect {name} failed: {traceback.format_exc()}")
    return status_entry


def collect_all(
    cfg: dict,
    force: bool = False,
    only: list[str] | None = None,
    now: datetime | None = None,
) -> dict:
    status = load_status()
    collected = status.get("collected") if isinstance(status.get("collected"), dict) else {}
    now = now or now_local(cfg)
    results = {}
    for name, source_cfg in cfg.get("sources", {}).items():
        if not isinstance(source_cfg, dict):
            continue
        if only and name not in only:
            continue
        if not source_cfg.get("enabled", True) and not only:
            continue
        last = parse_datetime(str(collected.get(name, {}).get("at") or ""), now.tzinfo)
        if not force and not source_is_due(source_cfg, cfg, last, now):
            continue
        status["collecting"] = {"source": name, "label": source_name(name), "at": iso(now)}
        save_status(status)
        entry = collect_source(name, source_cfg, cfg, now)
        collected[name] = entry
        results[name] = entry
        log(f"collect {name}: ok={entry['ok']} added={entry['added']} error={entry['error']}")
    status.pop("collecting", None)
    status["collected"] = collected
    if results:
        status["lastCollectAt"] = iso(now)
    save_status(status)
    return results


# ------------------------------------------------------------------- summary
def read_dsh_token() -> str:
    if STANDALONE:
        return ""  # 独立模式不复用 DSH 登录态
    path = Path(
        os.environ.get("DSH_CREDENTIALS_PATH", str(Path.home() / ".dsh" / ".credentials.yaml"))
    )
    try:
        import yaml

        data = yaml.safe_load(path.read_text(encoding="utf-8"))
    except Exception:  # noqa: BLE001
        return ""
    records = data.get("records") if isinstance(data, dict) else None
    if not isinstance(records, dict):
        return ""
    candidates = ["deepseek-account-platform/default"] + [
        key
        for key in records
        if isinstance(key, str)
        and key.startswith("deepseek-account-platform/")
        and key != "deepseek-account-platform/default"
    ]
    for key in candidates:
        record = records.get(key)
        payload = record.get("payload") if isinstance(record, dict) else None
        token = payload.get("token") if isinstance(payload, dict) else None
        if token:
            return str(token).strip()
    return ""


def read_secrets() -> dict:
    if STANDALONE:
        return {}
    try:
        data = json.loads(SECRET_PATH.read_text(encoding="utf-8"))
        return data if isinstance(data, dict) else {}
    except (OSError, ValueError):
        return {}


def write_secrets(data: dict) -> None:
    if STANDALONE:
        return
    ensure_dirs()
    tmp = SECRET_PATH.with_suffix(".json.tmp")
    tmp.write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    try:
        os.chmod(tmp, 0o600)
    except OSError:
        pass
    tmp.replace(SECRET_PATH)


def _provider_get_api_key() -> str:
    if _SECRET_PROVIDER is None:
        return ""
    for name in ("get_api_key", "getApiKey", "get"):
        try:
            fn = getattr(_SECRET_PROVIDER, name, None)
            if callable(fn):
                return str(fn() or "")
        except Exception:  # noqa: BLE001
            continue
    return ""


def _provider_set_api_key(value: str) -> bool:
    if _SECRET_PROVIDER is None:
        return False
    for name in ("set_api_key", "setApiKey", "set"):
        try:
            fn = getattr(_SECRET_PROVIDER, name, None)
            if callable(fn):
                fn(value)
                return True
        except Exception:  # noqa: BLE001
            continue
    return False


def configured_model_key(cfg: dict) -> str:
    model = cfg.get("model", {}) or {}
    api_key = str(model.get("apiKey") or "").strip()
    if not api_key:
        api_key = _provider_get_secret("model").strip()
    if not api_key and not STANDALONE:
        api_key = str(read_secrets().get("modelApiKey") or "").strip()
    if not api_key and model.get("apiKeyEnv"):
        api_key = os.environ.get(str(model["apiKeyEnv"]), "").strip()
    return api_key


def mask_key(api_key: str) -> str:
    if not api_key:
        return ""
    return "••••" + api_key[-4:] if len(api_key) > 4 else "••••"


def _resolve_model_auth(cfg: dict, model: dict, base: str, api_key: str) -> str:
    if STANDALONE:
        # 独立模式只走 Bearer Key，不复用 DSH 登录态
        return "bearer" if api_key else "none"
    auth = str(model.get("auth") or "auto").strip().lower()
    if auth in {"", "auto"}:
        token = read_dsh_token()
        if token and ("api.deepseek.com" in base or not api_key):
            return "dsh-account"
        if api_key:
            return "bearer"
        if token:
            return "dsh-account"
        return "none"
    if auth in {"dsh-account", "dsh_account", "account", "dsh"}:
        return "dsh-account"
    if auth in {"bearer", "api-key", "apikey", "key"}:
        return "bearer"
    return auth


def model_public_config(cfg: dict) -> dict:
    model = cfg.get("model", {}) or {}
    base = str(model.get("baseUrl") or "")
    api_key = configured_model_key(cfg)
    dsh_token = read_dsh_token()
    mode = _resolve_model_auth(cfg, model, base.rstrip("/"), api_key)
    temperature = model.get("temperature")
    return {
        "baseUrl": base,
        "name": str(model.get("name") or ""),
        "auth": str(model.get("auth") or "auto"),
        "hasApiKey": bool(api_key),
        "apiKeyHint": mask_key(api_key),
        "dshAvailable": bool(dsh_token),
        "effectiveAuth": mode,
        "disableThinking": bool(model.get("disableThinking", False)),
        "maxTokens": int(model.get("maxTokens") or 2000),
        "temperature": float(temperature) if temperature not in (None, "") else 0.3,
    }


def save_model_config(payload: dict) -> dict:
    raw = read_raw_config()
    model = dict(raw.get("model") or {}) if isinstance(raw.get("model"), dict) else {}
    for field in ("baseUrl", "name", "auth"):
        if field in payload:
            model[field] = str(payload.get(field) or "").strip()
    if "disableThinking" in payload:
        model["disableThinking"] = bool(payload["disableThinking"])
    if "maxTokens" in payload:
        try:
            model["maxTokens"] = max(64, min(16000, int(payload["maxTokens"])))
        except (TypeError, ValueError):
            pass
    if "temperature" in payload:
        try:
            model["temperature"] = max(0.0, min(2.0, float(payload["temperature"])))
        except (TypeError, ValueError):
            pass
    secret = read_secrets()
    if STANDALONE:
        if payload.get("clearApiKey"):
            _provider_set_secret("model", "")
        elif str(payload.get("apiKey") or "").strip():
            _provider_set_secret("model", str(payload["apiKey"]).strip())
    else:
        if payload.get("clearApiKey"):
            secret.pop("modelApiKey", None)
        elif str(payload.get("apiKey") or "").strip():
            secret["modelApiKey"] = str(payload["apiKey"]).strip()
    model.pop("apiKey", None)
    raw["model"] = model
    write_config_file(raw)
    if not STANDALONE:
        write_secrets(secret)
    return model_public_config(load_config())


def test_model_config(cfg: dict) -> dict:
    try:
        reply = llm_chat(cfg, [{"role": "user", "content": "请只回复四个字：连接正常"}], max_tokens=16)
        return {"ok": True, "reply": reply[:200], "error": ""}
    except ModelError as exc:
        return {"ok": False, "reply": "", "error": exc.message, "errorKind": exc.kind}
    except Exception as exc:  # noqa: BLE001
        return {"ok": False, "reply": "", "error": str(exc)[:500]}


# ------------------------------------------------------------ 得到大脑 API Key / 官方接口
DEDAO_API_BASE = "https://openapi.biji.com"
DEDAO_KEY_URL = "https://www.biji.com/openapi?tab=keys"
# 得到大脑官方 CLI 登录对应的默认 OAuth Client ID（不是密钥）；用户自建应用时改填自己的 Client ID。
DEDAO_DEFAULT_CLIENT_ID = "cli_a1b2c3d4e5f6789012345678abcdef90"
_DEDAO_CLIENT_ID_RE = re.compile(r"^[A-Za-z0-9_-]{3,128}$")
_DEDAO_KEY_ID_RE = re.compile(r"^[0-9a-fA-F]{24}$")


def _looks_like_dedao_key_id(value) -> bool:
    """得到大脑开放平台的 Key ID 是 24 位十六进制编号，不是可用的密钥。"""
    return bool(_DEDAO_KEY_ID_RE.match(str(value or "").strip()))


def _provider_get_secret(name: str) -> str:
    """按名称从原生 secretProvider 读密钥（name="model" 兼容旧的 get_api_key）。"""
    if _SECRET_PROVIDER is None:
        return ""
    key_name = str(name or "").strip() or "model"
    for method in ("get_secret", "getSecret"):
        try:
            fn = getattr(_SECRET_PROVIDER, method, None)
            if callable(fn):
                return str(fn(key_name) or "").strip()
        except Exception:  # noqa: BLE001
            continue
    if key_name == "model":
        return _provider_get_api_key().strip()
    return ""


def _provider_set_secret(name: str, value: str) -> bool:
    """按名称写原生 secretProvider（name="model" 兼容旧的 set_api_key）。"""
    if _SECRET_PROVIDER is None:
        return False
    key_name = str(name or "").strip() or "model"
    for method in ("set_secret", "setSecret"):
        try:
            fn = getattr(_SECRET_PROVIDER, method, None)
            if callable(fn):
                fn(key_name, value)
                return True
        except Exception:  # noqa: BLE001
            continue
    if key_name == "model":
        return _provider_set_api_key(value)
    return False


def dedao_api_key(cfg: dict | None = None) -> str:
    """得到大脑 API Key：独立版只用原生 provider；插件版用 secrets.json 或环境变量。"""
    if STANDALONE:
        return _provider_get_secret("dedao").strip()
    key = str(read_secrets().get("dedaoApiKey") or "").strip()
    if not key:
        key = os.environ.get("GETNOTE_API_KEY", "").strip()
    return key


def dedao_client_id_setting(cfg: dict | None = None) -> str:
    """用户已保存的自定义 Client ID（空串表示使用默认 CLI Client ID）。"""
    cfg = cfg if isinstance(cfg, dict) else load_config()
    value = cfg.get("dedaoClientId")
    text = value.strip() if isinstance(value, str) else ""
    # 旧版本把默认 Client ID 当作用户填写值保存并回显，容易让人误以为必须填它。
    return "" if text == DEDAO_DEFAULT_CLIENT_ID else text


def dedao_settings_payload(cfg: dict | None = None) -> dict:
    """GET/POST /dedao/settings 的统一返回（只给掩码，绝不返回明文）。"""
    cfg = cfg if isinstance(cfg, dict) else load_config()
    api_key = dedao_api_key(cfg)
    health = _adapter_health("dedao", cfg, force=False)
    return {
        "ok": True,
        "hasApiKey": bool(api_key),
        "apiKeyHint": mask_key(api_key),
        "clientId": dedao_client_id_setting(cfg),
        "defaultClientId": DEDAO_DEFAULT_CLIENT_ID,
        "keyUrl": DEDAO_KEY_URL,
        "baseUrl": DEDAO_API_BASE,
        "sourceReady": bool(health.get("ok")),
        "message": "",
    }


def save_dedao_settings(payload: dict) -> dict:
    """保存/清除得到大脑 API Key 与可选 Client ID。

    空 apiKey 不覆盖；Client ID 非密钥，存 config.json 的 dedaoClientId（空串=清除、回退默认）。
    密钥只进 provider 或 secrets.json，绝不写 config.json。
    """
    if not isinstance(payload, dict):
        raise ValueError("保存内容格式不正确")
    api_key = str(payload.get("apiKey") or "").strip()
    clear_value = payload.get("clearApiKey")
    if isinstance(clear_value, str):
        clear = clear_value.strip().lower() in {"1", "true", "yes", "on"}
    else:
        clear = bool(clear_value)
    client_present = "clientId" in payload
    new_client_id: str | None = None
    if client_present:
        value = payload.get("clientId")
        if not isinstance(value, str):
            raise ValueError("Client ID 需要是文字")
        client_id = value.strip()
        if client_id and not _DEDAO_CLIENT_ID_RE.match(client_id):
            raise ValueError(
                "Client ID 格式不正确：只能包含字母、数字、下划线和短横线，长度 3–128"
            )
        new_client_id = "" if client_id == DEDAO_DEFAULT_CLIENT_ID else client_id
    if clear:
        if STANDALONE:
            _provider_set_secret("dedao", "")
        else:
            secret = read_secrets()
            if "dedaoApiKey" in secret:
                secret.pop("dedaoApiKey", None)
                write_secrets(secret)
    elif api_key:
        if _looks_like_dedao_key_id(api_key):
            raise ValueError(
                "这串看起来是 Key ID（24 位编号），不是 API Key；"
                "请填创建 API Key 时显示的完整密钥"
            )
        if len(api_key) > 512 or any(ord(ch) < 32 for ch in api_key):
            raise ValueError("得到大脑 API Key 格式不正确")
        if STANDALONE:
            if not _provider_set_secret("dedao", api_key):
                raise ValueError("当前版本还不能保存 API Key，请更新 App 后再试")
        else:
            secret = read_secrets()
            secret["dedaoApiKey"] = api_key
            write_secrets(secret)
    if new_client_id is not None:
        # Client ID 不是密钥，可写入 config.json；API Key 绝不写入这里。
        raw = read_raw_config()
        raw["dedaoClientId"] = new_client_id
        write_config_file(raw)
    _invalidate_adapter_health("dedao")
    return dedao_settings_payload()


def test_dedao_settings(cfg: dict | None = None) -> dict:
    """POST /dedao/test：用已保存的 Key 调 note/list limit=1，不返回上游原文和 Key。"""
    cfg = cfg if isinstance(cfg, dict) else load_config()
    api_key = dedao_api_key(cfg)
    if not api_key:
        return {
            "ok": False,
            "error": "请先在「采集 → 得到大脑」里填写 API Key",
            "message": "",
        }
    if _looks_like_dedao_key_id(api_key):
        return {
            "ok": False,
            "error": "你保存的看起来是 Key ID（24 位编号），不是 API Key；"
            "请重新复制创建时显示的完整密钥",
            "message": "",
        }
    getnote_api = _getnote_api_module()
    if getnote_api is None:
        return {"ok": False, "error": "得到大脑接口组件不可用，请更新 App 后再试", "message": ""}
    _ensure_dedao_runtime()
    try:
        getnote_api.note_list(api_key, limit=1, config=cfg, timeout=15)
    except Exception as exc:  # noqa: BLE001
        return {
            "ok": False,
            "error": getnote_api.friendly_error(exc, api_key),
            "message": "",
        }
    return {"ok": True, "error": "", "message": "连接正常，已能读取得到大脑笔记"}


# ------------------------------------------------------------------ 链接 / 网页抓取
LINK_TIMEOUT = 20
LINK_MAX_BYTES = 2 * 1024 * 1024
LINK_MAX_TEXT = 20000
LINK_MIN_TEXT = 20
LINK_USER_AGENT = (
    "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/124.0.0.0 Mobile Safari/537.36"
)


class _LinkTextExtractor(HTMLParser):
    """从 HTML 提取标题、meta 描述与正文文本；脚本/样式等非正文内容跳过。"""

    SKIP_TAGS = {"script", "style", "noscript", "svg", "template"}
    BLOCK_TAGS = {
        "p", "div", "section", "article", "main", "header", "footer", "aside",
        "li", "ul", "ol", "h1", "h2", "h3", "h4", "h5", "h6", "blockquote",
        "pre", "table", "tr", "td", "th", "hr", "br",
    }

    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self.title_parts: list[str] = []
        self.og_title = ""
        self.description = ""
        self.og_description = ""
        self.parts: list[str] = []
        self._skip: list[str] = []
        self._in_title = False

    def handle_starttag(self, tag, attrs):
        t = str(tag or "").lower()
        if t in self.SKIP_TAGS:
            self._skip.append(t)
            return
        if self._skip:
            return
        if t == "meta":
            data = {str(k or "").lower(): str(v or "") for k, v in attrs}
            content = data.get("content", "").strip()
            if content:
                name = data.get("name", "").strip().lower()
                prop = data.get("property", "").strip().lower()
                if name == "description" and not self.description:
                    self.description = content
                if prop == "og:description" and not self.og_description:
                    self.og_description = content
                if prop == "og:title" and not self.og_title:
                    self.og_title = content
            return
        if t == "title":
            self._in_title = True
            return
        if t in self.BLOCK_TAGS:
            self.parts.append("\n")

    def handle_startendtag(self, tag, attrs):
        t = str(tag or "").lower()
        if t in self.SKIP_TAGS:
            return
        self.handle_starttag(tag, attrs)

    def handle_endtag(self, tag):
        t = str(tag or "").lower()
        if self._skip:
            if t == self._skip[-1]:
                self._skip.pop()
            return
        if t == "title":
            self._in_title = False
            return
        if t in self.BLOCK_TAGS:
            self.parts.append("\n")

    def handle_data(self, data):
        if self._skip:
            return
        if self._in_title:
            self.title_parts.append(data)
            return
        self.parts.append(data)


def _normalize_link_text(text, limit: int = LINK_MAX_TEXT) -> str:
    s = str(text or "")
    s = s.replace("\xa0", " ").replace("\r\n", "\n").replace("\r", "\n")
    s = re.sub(r"[ \t\f\v]+", " ", s)
    lines = [line.strip() for line in s.split("\n")]
    lines = [line for line in lines if line]
    s = "\n".join(lines)
    if limit and len(s) > limit:
        s = s[:limit]
    return s.strip()


def _decode_link_body(raw: bytes, content_type: str) -> str:
    """按 header / meta charset 解码；找不到或未知编码时按 utf-8 replace 兜底。"""
    charset = ""
    m = re.search(r"charset\s*=\s*[\"']?([A-Za-z0-9_\-]+)", content_type or "", re.I)
    if m:
        charset = m.group(1)
    if not charset:
        head = raw[:4096].decode("ascii", "ignore")
        m2 = re.search(r"<meta[^>]+charset\s*=\s*[\"']?\s*([A-Za-z0-9_\-]+)", head, re.I)
        if m2:
            charset = m2.group(1)
    if charset:
        try:
            return raw.decode(charset, "replace")
        except LookupError:
            pass
    return raw.decode("utf-8", "replace")


def _extract_link_url(raw) -> str:
    """从粘贴的文字里取出第一个 http(s) 链接（抖音/微信分享口令常见）。"""
    s = str(raw or "").strip()
    if not s:
        return ""
    if re.match(r"^https?://", s, re.I):
        return s
    m = re.search(r"https?://[^\s\u4e00-\u9fff\"'<>]+", s, re.I)
    if not m:
        return s
    return m.group(0).rstrip("，。；：！？、,.;:!?）)】]")


def _deepseek_share_id(url: str) -> str:
    try:
        parsed = urlparse(url)
    except ValueError:
        return ""
    host = (parsed.hostname or "").lower()
    if host != "chat.deepseek.com":
        return ""
    m = re.match(r"^/share/([A-Za-z0-9_-]+)/?$", parsed.path or "")
    return m.group(1) if m else ""


def _read_json_url(api_url: str, headers: dict) -> dict:
    req = urllib.request.Request(api_url, headers=headers, method="GET")
    with urllib.request.urlopen(req, timeout=LINK_TIMEOUT) as resp:
        raw = resp.read(LINK_MAX_BYTES)
    return json.loads(raw.decode("utf-8", "replace"))


def _deepseek_share_content(share_id: str) -> dict | None:
    """DeepSeek 分享页是前端渲染的，正文从它自己的公开接口取。"""
    headers = {
        "User-Agent": LINK_USER_AGENT,
        "Accept": "application/json",
        "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.6",
        "Accept-Encoding": "identity",
        "Referer": "https://chat.deepseek.com/share/" + quote(share_id, safe=""),
    }
    data = _read_json_url(
        "https://chat.deepseek.com/api/v0/share/content?share_id=" + quote(share_id, safe=""),
        headers,
    )
    if not isinstance(data, dict):
        return None
    biz = (data.get("data") or {}).get("biz_data") or {}
    messages = biz.get("messages") or []
    lines = []
    first_user = ""
    for msg in messages:
        if not isinstance(msg, dict):
            continue
        role = str(msg.get("role") or "").upper()
        label = "用户" if role == "USER" else ("DeepSeek" if role == "ASSISTANT" else "")
        chunks = []
        for frag in msg.get("fragments") or []:
            if not isinstance(frag, dict):
                continue
            ftype = str(frag.get("type") or "").upper()
            if ftype not in ("REQUEST", "RESPONSE"):
                continue
            content = str(frag.get("content") or "").strip()
            if content:
                chunks.append(content)
        body = "\n".join(chunks).strip()
        if body and label:
            if not first_user and role == "USER":
                first_user = body
            lines.append(label + "：\n" + body)
    text = _normalize_link_text("\n\n".join(lines), LINK_MAX_TEXT)
    title = _normalize_link_text(str(biz.get("title") or ""), 200)
    if not title or title.lower() == "shared conversation":
        first_line = _normalize_link_text(first_user, 80).splitlines()
        title = first_line[0] if first_line else "DeepSeek 分享对话"
    if not text:
        return None
    return {"title": title, "text": text}


def _json_after_marker(text: str, marker: str):
    i = text.find(marker)
    if i < 0:
        return None
    j = text.find("{", i)
    if j < 0:
        return None
    try:
        data, _ = json.JSONDecoder().raw_decode(text[j:])
        return data
    except (ValueError, TypeError):
        return None


def _find_aweme_item(node, depth: int = 0):
    if depth > 14:
        return None
    if isinstance(node, dict):
        if node.get("aweme_id") and node.get("desc") is not None:
            return node
        for value in node.values():
            found = _find_aweme_item(value, depth + 1)
            if found:
                return found
    elif isinstance(node, list):
        for value in node[:80]:
            found = _find_aweme_item(value, depth + 1)
            if found:
                return found
    return None


def _douyin_share_content(html: str) -> dict | None:
    """抖音分享页把视频信息放在 window._ROUTER_DATA 里（简介、作者）。"""
    data = _json_after_marker(html, "_ROUTER_DATA")
    if not data:
        return None
    item = _find_aweme_item(data)
    if not item:
        return None
    desc = _normalize_link_text(str(item.get("desc") or ""), LINK_MAX_TEXT)
    author = ""
    author_obj = item.get("author")
    if isinstance(author_obj, dict):
        author = str(author_obj.get("nickname") or "").strip()
    if not desc and not author:
        return None
    parts = []
    if author:
        parts.append("作者：" + author)
    if desc:
        parts.append(desc)
    text = _normalize_link_text("\n\n".join(parts), LINK_MAX_TEXT)
    lines = desc.splitlines() if desc else []
    title = (lines[0] if lines else author) or "抖音"
    return {"title": title[:80], "text": text}


def _is_dedao_link(url: str) -> bool:
    try:
        host = (urlparse(str(url or "")).hostname or "").lower()
    except ValueError:
        return False
    return "dedao" in host


def _try_dedao_official(url: str, cfg: dict | None) -> tuple[dict | None, str]:
    """得到大脑笔记链接走官方 getnote 接口。

    返回 (成功结果或 None, 失败时给用户看的短备注)。只在开关打开且 getnote 可用时尝试；
    任何失败都不抛异常，由调用方继续走通用网页抓取。
    """
    if not isinstance(cfg, dict) or not _is_dedao_link(url):
        return None, ""
    settings = link_import_config(cfg)
    if not settings.get("dedaoOfficial"):
        return None, ""
    health = _adapter_health("dedao", cfg, force=False)
    if not health.get("ok"):
        return None, ""
    _ensure_dedao_runtime()
    try:
        module = load_adapter("dedao")
        fn = getattr(module, "fetch_by_url", None)
        if not callable(fn):
            return None, "得到大脑适配器不支持按链接读取，已改为抓取网页"
        got = fn(url, cfg)
    except Exception as exc:  # noqa: BLE001
        return None, f"得到大脑官方接口读取失败（{type(exc).__name__}），已改为抓取网页"
    if not isinstance(got, dict) or not got.get("ok"):
        reason = ""
        if isinstance(got, dict):
            reason = str(got.get("error") or "").strip()
        note = "得到大脑官方接口没读到这条笔记"
        if reason:
            note += f"（{reason[:120]}）"
        return None, note + "，已改为抓取网页"
    text = _normalize_link_text(str(got.get("text") or ""), LINK_MAX_TEXT)
    if len(text) < LINK_MIN_TEXT:
        return None, "得到大脑官方接口没有返回可读正文，已改为抓取网页"
    title = _normalize_link_text(str(got.get("title") or ""), 200)
    if not title:
        title = text.splitlines()[0][:80] if text else "得到大脑笔记"
    return {
        "title": title,
        "text": text,
        "url": str(got.get("url") or url),
        "noteId": str(got.get("noteId") or ""),
    }, ""


def fetch_link(url: str, cfg: dict | None = None) -> dict:
    """只读取解析一个链接（不改数据）：返回 {ok,url,title,text,site,error}。"""
    raw_url = _extract_link_url(url)
    result = {
        "ok": False,
        "url": raw_url,
        "title": "",
        "text": "",
        "site": "",
        "error": "",
        "note": "",
        "route": "",
    }
    if not raw_url:
        result["error"] = "先粘贴一个网页链接"
        return result
    try:
        parsed = urlparse(raw_url)
        site = (parsed.hostname or parsed.netloc or "").strip()
        scheme = parsed.scheme.lower()
    except ValueError:
        result["error"] = "这个网址格式不对，请检查后再试"
        return result
    result["site"] = site
    if scheme not in {"http", "https"} or not site:
        result["error"] = "只支持 http:// 或 https:// 开头的网页链接"
        return result
    share_id = _deepseek_share_id(raw_url)
    if share_id:
        try:
            got = _deepseek_share_content(share_id)
        except urllib.error.HTTPError as exc:
            code = int(getattr(exc, "code", 0) or 0)
            if code in (401, 403, 404):
                result["error"] = "这个 DeepSeek 分享链接打不开（可能已失效或被删除），请检查链接后再试"
            else:
                result["error"] = f"DeepSeek 分享页返回错误 {code}，抓不到正文；可以直接把文字贴进来"
            return result
        except urllib.error.URLError:
            result["error"] = "现在没网，或打不开这个 DeepSeek 分享链接；请检查网络后再试"
            return result
        except TimeoutError:
            result["error"] = "打开这个 DeepSeek 分享链接超时了，请稍后再试，或直接把文字贴进来"
            return result
        except Exception:  # noqa: BLE001
            result["error"] = "抓不到这个 DeepSeek 分享链接的内容，可以直接把文字贴进来"
            return result
        if not got:
            result["error"] = "这个 DeepSeek 分享链接里没有可读的内容（可能已失效），可以直接把文字贴进来"
            return result
        result["title"] = got["title"]
        result["text"] = got["text"]
        result["ok"] = True
        result["route"] = "deepseek-share"
        return result
    official, dedao_note = _try_dedao_official(raw_url, cfg)
    if official:
        result["title"] = official["title"]
        result["text"] = official["text"]
        result["url"] = official["url"]
        try:
            official_site = (urlparse(result["url"]).hostname or site or "").strip()
        except ValueError:
            official_site = site
        if official_site:
            result["site"] = official_site
        result["route"] = "dedao-official"
        if official.get("noteId"):
            result["noteId"] = official["noteId"]
        result["ok"] = True
        return result
    if dedao_note:
        result["note"] = dedao_note
    fetch_url = raw_url
    m_dy = re.match(r"^https?://(?:www\.)?douyin\.com/(video|note|slides)/(\d+)", raw_url, re.I)
    if m_dy:
        fetch_url = "https://www.iesdouyin.com/share/%s/%s/" % (m_dy.group(1), m_dy.group(2))
    req = urllib.request.Request(
        fetch_url,
        headers={
            "User-Agent": LINK_USER_AGENT,
            "Accept": "text/html,application/xhtml+xml,text/plain;q=0.9,*/*;q=0.8",
            "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.6",
            "Accept-Encoding": "identity",
        },
        method="GET",
    )
    try:
        with urllib.request.urlopen(req, timeout=LINK_TIMEOUT) as resp:
            try:
                raw = resp.read(LINK_MAX_BYTES + 1)
            except TypeError:
                raw = resp.read()
            headers = getattr(resp, "headers", None)
            content_type = ""
            if headers is not None:
                try:
                    content_type = str(headers.get("Content-Type") or headers.get("content-type") or "")
                except Exception:  # noqa: BLE001
                    content_type = ""
            final_url = raw_url
            try:
                got = resp.geturl()
                if got:
                    final_url = str(got)
            except Exception:  # noqa: BLE001
                pass
    except urllib.error.HTTPError as exc:
        code = int(getattr(exc, "code", 0) or 0)
        if code in (401, 403):
            result["error"] = "这个链接需要登录或拒绝访问，抓不到正文；可以直接把文字贴进来"
        elif code == 404:
            result["error"] = "这个链接打不开（404），请检查网址后再试"
        else:
            result["error"] = f"网页返回错误 {code}，抓不到正文；可以直接把文字贴进来"
        return result
    except urllib.error.URLError as exc:
        reason = getattr(exc, "reason", "")
        if isinstance(reason, TimeoutError) or "timed out" in str(reason).lower():
            result["error"] = "打开网页超时了，请稍后再试，或直接把文字贴进来"
        else:
            result["error"] = "现在没网，或打不开这个链接；请检查网络或网址后再试"
        return result
    except TimeoutError:
        result["error"] = "打开网页超时了，请稍后再试，或直接把文字贴进来"
        return result
    except Exception:  # noqa: BLE001
        result["error"] = "抓不到这个链接的内容，可以直接把文字贴进来"
        return result
    if isinstance(raw, str):
        raw = raw.encode("utf-8", "replace")
    if len(raw) > LINK_MAX_BYTES:
        raw = raw[:LINK_MAX_BYTES]
    if not raw:
        result["error"] = "这个链接没有返回内容，可以直接把文字贴进来"
        return result
    try:
        final_parsed = urlparse(final_url)
        final_site = (final_parsed.hostname or final_parsed.netloc or site).strip()
    except ValueError:
        final_site = site
    result["url"] = final_url
    result["site"] = final_site
    ctype = content_type.lower()
    is_html = (not ctype) or ("html" in ctype) or ("xhtml" in ctype)
    is_text = (not is_html) and (
        ctype.startswith("text/")
        or "json" in ctype
        or "xml" in ctype
        or "javascript" in ctype
    )
    if ctype and not is_html and not is_text:
        result["error"] = "这个链接不是网页或纯文本（可能是文件、图片或视频），可以直接把文字贴进来"
        return result
    decoded = _decode_link_body(raw, content_type)
    if not is_html:
        text = _normalize_link_text(decoded)
        if len(text) < LINK_MIN_TEXT:
            result["error"] = "这个链接抓不到正文（可能是视频或需要登录），可以直接把文字贴进来"
            return result
        result["title"] = text.splitlines()[0][:80] if text else ""
        result["text"] = text[:LINK_MAX_TEXT]
        result["route"] = "text"
        result["ok"] = True
        return result
    douyin = _douyin_share_content(decoded)
    if douyin:
        result["title"] = douyin["title"]
        result["text"] = douyin["text"]
        result["route"] = "douyin"
        result["ok"] = True
        return result
    parser = _LinkTextExtractor()
    try:
        parser.feed(decoded)
        parser.close()
    except Exception:  # noqa: BLE001
        pass
    body = _normalize_link_text("".join(parser.parts))
    if len(body) < LINK_MIN_TEXT:
        result["error"] = "这个链接抓不到正文（可能是视频或需要登录），可以直接把文字贴进来"
        return result
    title = _normalize_link_text("".join(parser.title_parts), 200)
    if not title:
        title = _normalize_link_text(parser.og_title, 200)
    description = _normalize_link_text(parser.og_description or parser.description, 500)
    text = body
    if description and description not in body:
        text = _normalize_link_text(description + "\n" + body)
    if not title:
        title = text.splitlines()[0][:80] if text else (result["site"] or result["url"])
    result["title"] = title
    result["text"] = text[:LINK_MAX_TEXT]
    result["route"] = "generic"
    result["ok"] = True
    return result


def list_model_options(cfg: dict, payload: dict | None = None) -> dict:
    """向模型服务商（OpenAI 兼容 GET /models）获取可用模型列表；失败也不抛异常。"""
    payload = payload or {}
    model = cfg.get("model", {}) or {}
    base = str(payload.get("baseUrl") or model.get("baseUrl") or "").strip().rstrip("/")
    if not base:
        return {"ok": False, "models": [], "error": "还没有填写接口地址", "errorKind": "model-missing"}
    api_key = str(payload.get("apiKey") or "").strip()
    if api_key:
        mode = "bearer"
    else:
        api_key = configured_model_key(cfg)
        mode = _resolve_model_auth(cfg, model, base, api_key)
    headers = {"User-Agent": "daily-mind", "Accept": "application/json"}
    if mode == "bearer":
        if not api_key:
            return {"ok": False, "models": [], "error": "还没有填写 API Key", "errorKind": "model-missing"}
        headers["Authorization"] = "Bearer " + api_key
    elif mode == "dsh-account":
        token = read_dsh_token()
        if not token:
            return {"ok": False, "models": [], "error": "还没有配置可用的模型", "errorKind": "model-missing"}
        headers["x-dsh-auth-token"] = token
    elif mode not in {"none", "local", ""}:
        return {"ok": False, "models": [], "error": "当前认证方式不可用", "errorKind": "model-missing"}
    req = urllib.request.Request(base + "/models", headers=headers)
    try:
        with urllib.request.urlopen(req, timeout=20) as resp:
            raw = resp.read().decode("utf-8", "replace")
            data = json.loads(raw)
    except urllib.error.HTTPError as exc:
        if exc.code == 401:
            return {"ok": False, "models": [], "error": "服务拒绝访问（401），API Key 可能不对或已过期", "errorKind": "model-missing"}
        if exc.code == 429:
            return {"ok": False, "models": [], "error": "模型服务限流（429），请稍后再试", "errorKind": "http"}
        if exc.code == 404:
            return {"ok": False, "models": [], "error": "这个服务商不支持获取模型列表，可以手动填写模型名", "errorKind": "unsupported"}
        return {"ok": False, "models": [], "error": f"模型服务返回错误 {exc.code}，可以手动填写模型名", "errorKind": "http"}
    except urllib.error.URLError:
        return {"ok": False, "models": [], "error": "现在没网，或连不上模型服务；请检查网络或接口地址后再试", "errorKind": "network"}
    except ValueError:
        return {"ok": False, "models": [], "error": "服务商返回的内容看不懂，可以手动填写模型名", "errorKind": "http"}
    rows = []
    if isinstance(data, dict):
        rows = data.get("data") or data.get("models") or []
    elif isinstance(data, list):
        rows = data
    ids: list[str] = []
    if isinstance(rows, list):
        for row in rows:
            mid = str((row.get("id") or row.get("name") or "") if isinstance(row, dict) else row).strip()
            if mid and mid not in ids:
                ids.append(mid)
    if not ids:
        return {"ok": False, "models": [], "error": "服务商返回的模型列表是空的，可以手动填写模型名", "errorKind": "http"}
    ids.sort()
    return {"ok": True, "models": ids, "error": ""}


class ModelError(RuntimeError):
    """模型调用失败，message 是对用户友好的中文说明，kind 供前端决定展示方式。"""

    def __init__(self, kind: str, message: str):
        super().__init__(message)
        self.kind = kind
        self.message = message


def friendly_model_error(exc: Exception) -> dict:
    """把模型相关异常转成 {error, errorKind}，绝不把原始响应给用户。"""
    if isinstance(exc, ModelError):
        return {"error": exc.message, "errorKind": exc.kind}
    return {"error": str(exc)[:400], "errorKind": "unknown"}


def llm_chat(cfg: dict, messages: list[dict], max_tokens: int | None = None) -> str:
    model = cfg.get("model", {}) or {}
    base = str(model.get("baseUrl") or "").rstrip("/")
    if not base:
        raise ModelError("model-missing", "还没有配置可用的模型，去设置里填写 API Key")
    api_key = configured_model_key(cfg)
    mode = _resolve_model_auth(cfg, model, base, api_key)
    headers = {"User-Agent": "daily-mind", "Content-Type": "application/json"}
    if mode == "bearer":
        if not api_key:
            raise ModelError("model-missing", "还没有配置可用的模型，去设置里填写 API Key")
        headers["Authorization"] = "Bearer " + api_key
    elif mode == "dsh-account":
        token = read_dsh_token()
        if not token:
            raise ModelError("model-missing", "还没有配置可用的模型，去设置里填写 API Key")
        headers["x-dsh-auth-token"] = token
    elif mode not in {"none", "local", ""}:
        raise ModelError("model-missing", "还没有配置可用的模型，去设置里填写 API Key")
    temperature = model.get("temperature")
    payload = {
        "model": str(model.get("name") or "deepseek-flash"),
        "messages": messages,
        "max_tokens": int(max_tokens or model.get("maxTokens") or 2000),
        "temperature": float(temperature) if temperature not in (None, "") else 0.3,
        "stream": False,
    }
    if bool(model.get("disableThinking", False)):
        payload["thinking"] = {"type": "disabled"}
    req = urllib.request.Request(
        base + "/chat/completions",
        data=json.dumps(payload, ensure_ascii=False).encode("utf-8"),
        headers=headers,
    )
    try:
        with urllib.request.urlopen(req, timeout=120) as resp:
            data = json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as exc:
        if exc.code == 401:
            raise ModelError(
                "model-missing",
                "还没有配置可用的模型：服务拒绝访问（401），API Key 可能不对或已过期，去设置里填写 API Key",
            ) from exc
        if exc.code == 429:
            raise ModelError("http", "模型服务限流（429），请稍后再试") from exc
        raise ModelError(
            "http", f"模型服务返回错误 {exc.code}，请检查接口地址和模型名是否正确"
        ) from exc
    except urllib.error.URLError as exc:
        raise ModelError("network", "现在没网，或连不上模型服务；请检查网络或接口地址后再试") from exc
    try:
        content = data["choices"][0]["message"].get("content") or ""
    except (KeyError, IndexError, TypeError):
        raise ModelError("format", "模型返回的内容格式不对，请换一个模型试试") from None
    return str(content).strip()


def summary_window(cfg: dict, day: str) -> tuple[datetime, datetime]:
    tz = get_tz(cfg.get("timezone", "Asia/Shanghai"))
    hh, mm = (cfg.get("summaryTime") or "12:00").split(":")
    end = datetime.strptime(day, "%Y-%m-%d").replace(
        hour=int(hh), minute=int(mm), second=0, microsecond=0, tzinfo=tz
    )
    if str(cfg.get("windowMode") or "rolling24h") == "naturalDay":
        start = end.replace(hour=0, minute=0, second=0, microsecond=0)
    else:
        start = end - timedelta(days=1)
    return start, end


def select_items(cfg: dict, start: datetime, end: datetime) -> list[dict]:
    tz = start.tzinfo
    selected = []
    for item in load_inbox():
        if is_superseded(item) or is_system_doc(item):
            continue
        created = parse_datetime(item.get("createdAt", ""), tz)
        if created and start <= created < end:
            selected.append(item)
    selected.sort(key=lambda it: it.get("createdAt", ""))
    limit = int(cfg.get("maxItemsPerSummary") or 80)
    if len(selected) > limit:
        selected = selected[-limit:]
    return selected


# ------------------------------------------------------------ learning space
def _learning_space_root(cfg: dict) -> Path:
    env = os.environ.get("DSH_LEARN_SPACE_ROOT")
    if env:
        return Path(env)
    configured = str(cfg.get("learningSpaceRoot") or "").strip()
    if configured:
        return Path(configured)
    if STANDALONE:
        # 独立版没有 DSH 学习空间，返回数据目录下的占位路径（不存在即无课程）。
        return BASE_DIR / "learning-space"
    home = Path(os.environ.get("DSH_HOME") or (Path.home() / ".dsh"))
    profile = os.environ.get("DSH_PROFILE") or "web"
    try:
        text = (home / "profiles" / profile / "cordis.patch.yml").read_text(encoding="utf-8")
        lines = text.splitlines()
        starts = [i for i, line in enumerate(lines) if re.match(r"^-\s", line)]
        starts.append(len(lines))
        for a, b in zip(starts, starts[1:]):
            block = "\n".join(lines[a:b])
            if not re.search(r"(?m)^\s*(?:-\s*)?id:\s*['\"]?learning-space['\"]?\s*$", block):
                continue
            match = re.search(r"(?m)^\s*root:\s*(.+?)\s*(?:#.*)?$", block)
            if match:
                return Path(match.group(1).strip().strip("'\""))
    except OSError:
        pass
    return Path("/sdcard/Download/DSH-Go/learning-space")


def _read_plan_summary(plan: Path) -> dict | None:
    try:
        text = plan.read_text(encoding="utf-8", errors="replace")
    except OSError:
        return None
    goal = ""
    front = re.match(r"^---\r?\n(.*?)\r?\n---", text, re.S)
    if front:
        gm = re.search(r"(?m)^goal:\s*(.+?)\s*$", front.group(1))
        if gm:
            goal = gm.group(1).strip().strip("'\"")
    rows = []
    for match in re.finditer(r"(?m)^- \[([ x~!])\] (.+?)\s*$", text):
        mark, label = match.group(1), match.group(2).strip()
        if not label:
            continue
        state = {"x": "done", "~": "doing", "!": "warn"}.get(mark, "todo")
        rows.append({"label": label, "state": state})
    if not rows:
        return None
    done = sum(1 for row in rows if row["state"] == "done")
    nxt = next((row for row in rows if row["state"] != "done"), None)
    return {
        "topic": plan.parent.name,
        "goal": goal,
        "done": done,
        "total": len(rows),
        "next": nxt["label"] if nxt else "",
        "nextState": nxt["state"] if nxt else "",
    }


def learning_next(cfg: dict) -> list[dict]:
    """读取学习空间每门课的下一个未完成节点（只看学习顺序的复选框）。"""
    root = _learning_space_root(cfg)
    curriculum = root / "curriculum"
    try:
        topics = sorted((p for p in curriculum.iterdir() if p.is_dir()), key=lambda p: p.name)
    except OSError:
        return []
    out = []
    for topic_dir in topics:
        info = _read_plan_summary(topic_dir / "plan.md")
        if info:
            out.append(info)
    return out


def normalize_learning_candidates(data: dict) -> list[dict]:
    raw = data.get("learning") if isinstance(data, dict) else None
    if not isinstance(raw, list):
        return []
    out: list[dict] = []
    seen: set[str] = set()
    for entry in raw:
        if not isinstance(entry, dict):
            continue
        title = str(entry.get("title") or "").strip()[:80]
        if not title or title in seen:
            continue
        seen.add(title)
        out.append(
            {
                "title": title,
                "goal": str(entry.get("goal") or "").strip()[:240],
                "why": str(entry.get("why") or "").strip()[:240],
                "origin": entry.get("origin") if isinstance(entry.get("origin"), list) else [],
            }
        )
        if len(out) >= 3:
            break
    return out


def _clip_text(text: str, limit: int, keep_tail: bool = False) -> str:
    text = str(text or "")
    if limit <= 0 or len(text) <= limit:
        return text
    if not keep_tail:
        return text[:limit] + "…"
    head = max(1, int(limit * 0.4))
    tail = max(1, limit - head)
    return text[:head] + "\n……（中间内容已截断）……\n" + text[-tail:]


def build_prompt(cfg: dict, items: list[dict], day: str, learning: list[dict] | None = None) -> list[dict]:
    limit = int(cfg.get("maxCharsPerItem") or 1500)
    conv_limit = int(cfg.get("maxCharsPerConversation") or 6000)
    lines = []
    for i, item in enumerate(items, 1):
        raw_text = str(item.get("text") or "").strip()
        is_conv = str(item.get("kind") or "") == "conversation"
        if is_conv:
            text = _clip_text(raw_text, conv_limit, keep_tail=True)
            kind_label = "完整对话（用户+助手）"
        else:
            text = _clip_text(raw_text.replace("\n", " "), limit)
            kind_label = item.get("kind")
        url = item.get("url") or ""
        lines.append(
            f"[{i}] 来源:{item.get('source')} 类型:{kind_label} 时间:{item.get('createdAt')}\n"
            f"标题:{item.get('title')}\n内容:{text}\n链接:{url}"
        )
    cats = cfg.get("categories") or []
    cat_text = "\n".join(f"- {c['key']}（{c['title']}）：{c.get('hint', '')}" for c in cats)
    learning_lines = []
    for entry in learning or []:
        if not isinstance(entry, dict):
            continue
        topic = str(entry.get("topic") or "")
        if not topic:
            continue
        if entry.get("next"):
            state = f"下一节点：{entry['next']}（{entry.get('nextState') or 'todo'}）"
        else:
            state = "已完成"
        line = f"- {topic}：{entry.get('done', 0)}/{entry.get('total', 0)}，{state}"
        if entry.get("goal"):
            line += f"，目标：{entry['goal']}"
        learning_lines.append(line)
    learning_text = "\n".join(learning_lines) or "（还没有课程）"
    system = (
        "你是用户的每日 AI 记录整理助手。把今天的记录归类、提炼成简短日报。"
        "只输出一个 JSON 对象，不要 Markdown 代码块。"
        "不要编造原文没有的内容；没有内容的分类不要输出。"
        "每个条目的 summary 用一两句中文讲清楚要点，item 编号用 origin 字段标注。"
        "记录里可能是一整段完整对话（同时包含用户提问和助手回答），请结合双方内容总结，"
        "不要只复述用户的提问而忽略助手的回答。"
        "learning 里的学习候选必须来自记录中的真实线索，不得编造；没有合适的就输出空数组。"
    ) + personalize.persona_suffix(cfg)
    user = (
        f"日期：{day}\n\n分类：\n{cat_text}\n\n"
        f"学习空间现有课程：\n{learning_text}\n\n"
        "另外从今天的记录里挑出真正值得开始或继续学习的主题，最多 3 个，宁缺毋滥："
        "只在用户明确想学、反复出现或标了待查/想深入时推荐，随手一问或闲聊不要推荐；"
        "已有课程能覆盖的不要重复推荐；优先推荐适合看视频学的实操主题。没有合适的就输出空数组。\n\n"
        "请输出如下 JSON：\n"
        '{"summary":"两三句话的今日总览","sections":{"<分类key>":['
        '{"title":"条目名","summary":"要点","origin":[1,2],"action":"可选的下一步"}]},'
        '"todos":["值得马上做的事"],"highlights":["今天最重要的1-3条收获"],'
        '"learning":[{"title":"想学的主题","goal":"一两句可检查的学习目标","why":"为什么值得学（依据哪几条记录）","origin":[1,2]}]}\n\n'
        "记录：\n" + "\n\n".join(lines)
    )
    return [{"role": "system", "content": system}, {"role": "user", "content": user}]


def parse_json_reply(text: str) -> dict | None:
    text = text.strip()
    if text.startswith("```"):
        text = text.split("\n", 1)[-1]
        if text.rstrip().endswith("```"):
            text = text.rstrip()[:-3]
    start = text.find("{")
    end = text.rfind("}")
    if start < 0 or end <= start:
        return None
    try:
        data = json.loads(text[start : end + 1])
        return data if isinstance(data, dict) else None
    except ValueError:
        return None


def fallback_digest(cfg: dict, items: list[dict]) -> dict:
    """模型失败时的兜底：按来源列出原始记录。"""
    sections: dict[str, list[dict]] = {}
    titles: dict[str, str] = {}
    for index, item in enumerate(items, 1):
        source = str(item.get("source") or "unknown")
        key = f"source:{source}"
        titles[key] = source_name(source)
        raw_text = str(item.get("text") or "")
        summary = raw_text[:1200] if item.get("kind") == "conversation" else raw_text[:600]
        sections.setdefault(key, []).append(
            {
                "title": str(item.get("title") or "未命名"),
                "summary": summary,
                "origin": [index],
                "action": "",
            }
        )
    return {
        "summary": f"模型总结失败，下面按来源列出今天的 {len(items)} 条原始记录。",
        "sections": sections,
        "sectionTitles": titles,
        "todos": [],
        "highlights": [],
        "fallback": True,
    }


def summarize_day(day: str | None, cfg: dict, collect_first: bool = False) -> dict:
    tz = get_tz(cfg.get("timezone", "Asia/Shanghai"))
    day = day or now_local(cfg).strftime("%Y-%m-%d")
    start, end = summary_window(cfg, day)
    if collect_first:
        collect_all(cfg, force=True)
    items = select_items(cfg, start, end)
    next_learning = learning_next(cfg)
    data = None
    error = ""
    error_kind = ""
    if items:
        try:
            reply = llm_chat(cfg, build_prompt(cfg, items, day, next_learning))
            data = parse_json_reply(reply)
            if data is None:
                error = "模型返回不是合法 JSON"
        except Exception as exc:  # noqa: BLE001
            friendly = friendly_model_error(exc)
            error = friendly["error"]
            error_kind = friendly["errorKind"]
            log(f"summarize {day} failed:\n{traceback.format_exc()}")
    else:
        data = {
            "summary": "今天还没有收集到记录。",
            "sections": {},
            "todos": [],
            "highlights": [],
        }
    if data is None:
        data = fallback_digest(cfg, items)
    sections_in = data.get("sections") if isinstance(data.get("sections"), dict) else {}
    section_titles = data.get("sectionTitles") if isinstance(data.get("sectionTitles"), dict) else {}
    sections = []
    if data.get("fallback"):
        for key, entries in sections_in.items():
            if not isinstance(entries, list):
                continue
            rows = []
            for entry in entries:
                if not isinstance(entry, dict):
                    continue
                rows.append(
                    {
                        "title": str(entry.get("title") or "")[:160],
                        "summary": str(entry.get("summary") or "")[:600],
                        "action": str(entry.get("action") or "")[:200],
                        "origin": entry.get("origin") if isinstance(entry.get("origin"), list) else [],
                    }
                )
            if rows:
                sections.append(
                    {"key": key, "title": str(section_titles.get(key) or key), "items": rows}
                )
    else:
        for cat in cfg.get("categories") or []:
            key = cat["key"]
            entries = sections_in.get(key)
            if not isinstance(entries, list):
                continue
            rows = []
            for entry in entries:
                if not isinstance(entry, dict):
                    continue
                rows.append(
                    {
                        "title": str(entry.get("title") or "")[:160],
                        "summary": str(entry.get("summary") or "")[:600],
                        "action": str(entry.get("action") or "")[:200],
                        "origin": entry.get("origin") if isinstance(entry.get("origin"), list) else [],
                    }
                )
            if rows:
                sections.append({"key": key, "title": cat.get("title", key), "items": rows})
    candidates = normalize_learning_candidates(data)
    daily = {
        "date": day,
        "window": {"from": iso(start), "to": iso(end)},
        "generatedAt": iso(now_local(cfg)),
        "summary": str(data.get("summary") or ""),
        "highlights": [str(x) for x in (data.get("highlights") or [])][:5],
        "todos": [str(x) for x in (data.get("todos") or [])][:10],
        "sections": sections,
        "fallback": bool(data.get("fallback")),
        "learning": {"next": next_learning, "candidates": candidates},
        "itemCount": len(items),
        "error": error,
        "errorKind": error_kind,
        "items": [
            {
                "id": it.get("id"),
                "source": it.get("source"),
                "title": it.get("title"),
                "url": it.get("url"),
                "createdAt": it.get("createdAt"),
            }
            for it in items
        ],
    }
    DAILY_DIR.mkdir(parents=True, exist_ok=True)
    daily_json = DAILY_DIR / f"{day}.json"
    tmp = daily_json.with_suffix(".json.tmp")
    tmp.write_text(json.dumps(daily, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    tmp.replace(daily_json)
    (DAILY_DIR / f"{day}.md").write_text(render_markdown(daily), encoding="utf-8")
    status = load_status()
    status["lastSummary"] = {
        "date": day,
        "at": iso(now_local(cfg)),
        "itemCount": len(items),
        "error": error,
    }
    save_status(status)
    log(f"summary {day}: items={len(items)} error={error}")
    return daily


def render_markdown(daily: dict) -> str:
    out = [f"# 今日大脑 · {daily['date']}", ""]
    if daily.get("window"):
        out += [f"统计范围：{daily['window']['from']} → {daily['window']['to']}", ""]
    out += [daily.get("summary") or "（暂无总结）", ""]
    if daily.get("highlights"):
        out.append("## 今日亮点")
        out += [f"- {x}" for x in daily["highlights"]]
        out.append("")
    learning = daily.get("learning") if isinstance(daily.get("learning"), dict) else {}
    next_rows = [n for n in (learning.get("next") or []) if isinstance(n, dict)]
    if next_rows:
        out.append("## 今日学习")
        for row in next_rows:
            if row.get("next"):
                out.append(
                    f"- {row.get('topic')}：{row.get('next')}（已确认 {row.get('done', 0)}/{row.get('total', 0)}）"
                )
            else:
                out.append(f"- {row.get('topic')}：已完成（{row.get('done', 0)}/{row.get('total', 0)}）")
        out.append("")
    candidates = learning.get("candidates") or []
    if candidates:
        out.append("## 学习候选（视频优先）")
        for cand in candidates:
            if not isinstance(cand, dict):
                continue
            line = f"- **{cand.get('title', '')}**"
            if cand.get("goal"):
                line += f"：{cand['goal']}"
            if cand.get("why"):
                line += f"（{cand['why']}）"
            out.append(line)
        out.append("")
    for section in daily.get("sections") or []:
        out.append(f"## {section['title']}")
        for item in section.get("items") or []:
            line = f"- **{item['title']}**：{item['summary']}"
            if item.get("action"):
                line += f"（下一步：{item['action']}）"
            out.append(line)
        out.append("")
    if daily.get("todos"):
        out.append("## 待办")
        out += [f"- [ ] {x}" for x in daily["todos"]]
        out.append("")
    if daily.get("error"):
        out += [f"> 注意：{daily['error']}", ""]
    out += [f"共 {daily.get('itemCount', 0)} 条记录。"]
    return "\n".join(out) + "\n"


def read_daily(day: str | None = None) -> dict | None:
    day = day or now_local(load_config()).strftime("%Y-%m-%d")
    try:
        return json.loads((DAILY_DIR / f"{day}.json").read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None


# ------------------------------------------------------------ weekly & ask
def select_items_between(cfg: dict, start: datetime, end: datetime, limit: int) -> list[dict]:
    tz = start.tzinfo
    selected = []
    for item in load_inbox():
        if is_superseded(item) or is_system_doc(item):
            continue
        created = parse_datetime(item.get("createdAt", ""), tz)
        if created and start <= created < end:
            selected.append(item)
    selected.sort(key=lambda it: it.get("createdAt", ""))
    if limit > 0 and len(selected) > limit:
        selected = selected[-limit:]
    return selected


def build_weekly_prompt(cfg: dict, items: list[dict], start: datetime, end: datetime, days: int) -> list[dict]:
    limit = 500 if days <= 7 else 400
    conv_limit = 1500 if days <= 7 else 1000
    lines = []
    for i, item in enumerate(items, 1):
        raw_text = str(item.get("text") or "").strip()
        is_conv = str(item.get("kind") or "") == "conversation"
        if is_conv:
            text = _clip_text(raw_text, conv_limit, keep_tail=True)
            kind_label = "完整对话（用户+助手）"
        else:
            text = _clip_text(raw_text.replace("\n", " "), limit)
            kind_label = item.get("kind")
        lines.append(
            f"[{i}] 来源:{item.get('source')} 类型:{kind_label} 时间:{item.get('createdAt')}\n"
            f"标题:{item.get('title')}\n内容:{text}"
        )
    system = (
        "你是用户的每周/每月回顾助手。只根据给出的记录做归纳，不要编造原文没有的内容。"
        "记录里可能是一整段完整对话（同时包含用户提问和助手回答），请结合双方内容归纳。"
        "只输出一个 JSON 对象，不要 Markdown 代码块。用中文，简洁具体。"
    ) + personalize.persona_suffix(cfg)
    user = (
        f"时间范围：{iso(start)} → {iso(end)}（{days} 天），共 {len(items)} 条记录。\n"
        "请做一次回顾：概括这段时间的主题，找出反复出现的问题或兴趣，这段时间的进展或完成，以及值得继续的下一步。\n"
        "请输出如下 JSON：\n"
        '{"summary":"三四句话的总览","themes":[{"theme":"主题","summary":"要点","origin":[1,2]}],'
        '"patterns":["反复出现的问题或兴趣"],"progress":["这段时间的进展或完成"],"next":["下一步建议"]}\n\n'
        "记录：\n" + "\n\n".join(lines)
    )
    return [{"role": "system", "content": system}, {"role": "user", "content": user}]


def normalize_weekly(data: dict, items: list[dict], start: datetime, end: datetime, days: int, error: str = "") -> dict:
    themes = []
    raw_themes = data.get("themes") if isinstance(data, dict) else None
    if isinstance(raw_themes, list):
        for entry in raw_themes:
            if not isinstance(entry, dict):
                continue
            theme = str(entry.get("theme") or "").strip()[:80]
            if not theme:
                continue
            themes.append(
                {
                    "theme": theme,
                    "summary": str(entry.get("summary") or "").strip()[:300],
                    "origin": entry.get("origin") if isinstance(entry.get("origin"), list) else [],
                }
            )
            if len(themes) >= 8:
                break
    return {
        "days": days,
        "window": {"from": iso(start), "to": iso(end)},
        "generatedAt": "",
        "summary": str(data.get("summary") or "") if isinstance(data, dict) else "",
        "themes": themes,
        "patterns": [str(x)[:200] for x in (data.get("patterns") or [])][:8] if isinstance(data, dict) else [],
        "progress": [str(x)[:200] for x in (data.get("progress") or [])][:8] if isinstance(data, dict) else [],
        "next": [str(x)[:200] for x in (data.get("next") or [])][:8] if isinstance(data, dict) else [],
        "itemCount": len(items),
        "error": error,
    }


def render_weekly_markdown(report: dict) -> str:
    label = "月报" if int(report.get("days") or 7) >= 30 else "周报"
    out = [f"# 今日大脑 · {label}（{report.get('days', 7)} 天）", ""]
    win = report.get("window") or {}
    if win:
        out += [f"统计范围：{win.get('from', '')} → {win.get('to', '')}", ""]
    out += [report.get("summary") or "（暂无总结）", ""]
    if report.get("patterns"):
        out.append("## 反复出现")
        out += [f"- {x}" for x in report["patterns"]]
        out.append("")
    if report.get("progress"):
        out.append("## 这段时间的进展")
        out += [f"- {x}" for x in report["progress"]]
        out.append("")
    if report.get("themes"):
        out.append("## 主题")
        for theme in report["themes"]:
            line = f"- **{theme.get('theme', '')}**"
            if theme.get("summary"):
                line += f"：{theme['summary']}"
            out.append(line)
        out.append("")
    if report.get("next"):
        out.append("## 下一步")
        out += [f"- [ ] {x}" for x in report["next"]]
        out.append("")
    if report.get("error"):
        out += [f"> 注意：{report['error']}", ""]
    out += [f"共 {report.get('itemCount', 0)} 条记录。"]
    return "\n".join(out) + "\n"


def weekly_review(cfg: dict, days: int = 7, end_date: str | None = None) -> dict:
    days = max(1, min(90, int(days or 7)))
    end = now_local(cfg)
    if end_date:
        try:
            end = datetime.strptime(str(end_date), "%Y-%m-%d").replace(
                hour=23, minute=59, second=59, tzinfo=end.tzinfo
            )
        except ValueError:
            pass
    start = end - timedelta(days=days)
    limit = 80 if days <= 7 else 120
    items = select_items_between(cfg, start, end, limit)
    error = ""
    if items:
        try:
            reply = llm_chat(cfg, build_weekly_prompt(cfg, items, start, end, days), max_tokens=1600)
            data = parse_json_reply(reply)
            if data is None:
                error = "模型返回不是合法 JSON"
                data = {}
        except Exception as exc:  # noqa: BLE001
            error = friendly_model_error(exc)["error"]
            log(f"weekly {days}d failed:\n{traceback.format_exc()}")
            data = {}
    else:
        data = {"summary": f"这 {days} 天没有收集到记录。"}
    report = normalize_weekly(data, items, start, end, days, error)
    report["generatedAt"] = iso(now_local(cfg))
    if not report["summary"] and items:
        report["summary"] = f"这 {days} 天共 {len(items)} 条记录，模型没有给出总览。"
    if error:
        # 失败时保底按来源列出条目标题
        counts: dict[str, int] = {}
        for item in items:
            counts[str(item.get("source") or "未知")] = counts.get(str(item.get("source") or "未知"), 0) + 1
        report["patterns"] = [f"{k}：{v} 条" for k, v in counts.items()]
        grouped: dict[str, list[dict]] = {}
        for item in items:
            source = str(item.get("source") or "unknown")
            grouped.setdefault(source, []).append(
                {
                    "id": item.get("id"),
                    "title": item.get("title"),
                    "text": str(item.get("text") or "")[:600],
                    "createdAt": item.get("createdAt"),
                }
            )
        report["fallbackBySource"] = [
            {"source": source, "label": source_name(source), "items": rows}
            for source, rows in grouped.items()
        ]
    WEEKLY_DIR.mkdir(parents=True, exist_ok=True)
    day = end.strftime("%Y-%m-%d")
    base = WEEKLY_DIR / f"{day}-{days}d"
    try:
        base.with_suffix(".json").write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        base.with_suffix(".md").write_text(render_weekly_markdown(report), encoding="utf-8")
    except OSError:
        pass
    log(f"weekly: days={days} items={len(items)} error={error}")
    return report


def _daily_context_lines(daily: dict, items_by_id: dict[str, dict]) -> list[str]:
    lines = []
    for it in (daily.get("items") or [])[:30]:
        raw = items_by_id.get(str(it.get("id")))
        text = str(raw.get("text") or "").replace("\n", " ")[:600] if raw else ""
        lines.append(f"- [{it.get('source')}] {it.get('title')}：{text}")
    return lines


def ask_today(cfg: dict, question: str, day: str | None = None) -> dict:
    question = str(question or "").strip()
    if not question:
        raise ValueError("问题不能为空")
    day = day or now_local(cfg).strftime("%Y-%m-%d")
    daily = read_daily(day)
    items_by_id = {str(it.get("id")): it for it in load_inbox()}
    context_lines = _daily_context_lines(daily or {}, items_by_id)
    if not context_lines:
        tz = get_tz(cfg.get("timezone", "Asia/Shanghai"))
        end = now_local(cfg)
        recent = select_items_between(cfg, end - timedelta(days=1), end, 30)
        for it in recent:
            text = str(it.get("text") or "").replace("\n", " ")[:600]
            context_lines.append(f"- [{it.get('source')}] {it.get('title')}：{text}")
    if not context_lines and not daily:
        return {"ok": False, "day": day, "question": question, "answer": "", "error": "今天还没有记录，先导入或总结再问。"}
    if daily:
        summary_context = json.dumps(
            {key: daily.get(key) for key in ("summary", "highlights", "todos", "sections", "learning")},
            ensure_ascii=False,
        )[:6000]
        header = f"日期：{day}\n\n日报：\n{summary_context}\n\n记录：\n"
    else:
        header = f"日期：{day}\n\n今天还没有生成日报，下面是收件库里的记录：\n"
    messages = [
        {
            "role": "system",
            "content": "你是用户今日大脑的问答助手。只依据给出的今天的记录和日报回答，不要编造；找不到依据就直说没有看到。回答用中文，简洁，必要时列出依据条目标题。"
            + personalize.persona_suffix(cfg),
        },
        {"role": "user", "content": header + "\n".join(context_lines) + f"\n\n问题：{question}"},
    ]
    try:
        answer = llm_chat(cfg, messages, max_tokens=900)
        error = ""
        error_kind = ""
    except Exception as exc:  # noqa: BLE001
        answer = ""
        friendly = friendly_model_error(exc)
        error = friendly["error"]
        error_kind = friendly["errorKind"]
        log(f"ask failed:\n{traceback.format_exc()}")
    if error or not answer:
        return {
            "ok": False,
            "day": day,
            "question": question,
            "answer": "",
            "error": error or "模型没有返回内容",
            "errorKind": error_kind,
        }
    entry = {"at": iso(now_local(cfg)), "question": question, "answer": answer}
    REPLIES_DIR.mkdir(parents=True, exist_ok=True)
    path = REPLIES_DIR / f"{day}.json"
    try:
        entries = json.loads(path.read_text(encoding="utf-8"))
        if not isinstance(entries, list):
            entries = []
    except (OSError, ValueError):
        entries = []
    entries.append(entry)
    try:
        path.write_text(json.dumps(entries[-50:], ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    except OSError:
        pass
    return {"ok": True, "day": day, "question": question, "answer": answer, "at": entry["at"], "error": ""}


def source_name(source) -> str:
    names = {
        "dsh": "DSH Go",
        "dedao": "得到大脑",
        "deepseek": "DeepSeek",
        "grok": "Grok",
        "manual": "手动记录",
        "share": "系统分享",
        "link": "链接导入",
        "douyin": "抖音（历史）",
        "unknown": "未知来源",
    }
    key = str(source or "").strip()
    if not key:
        return "未知来源"
    return names.get(key, key)


def _trim_text(value, limit: int = 3000) -> str:
    text = str(value or "")
    return text if len(text) <= limit else text[:limit] + "…"


REVIEW_DAYS = 7
REVIEW_LIMIT = 3
REVIEW_SECTION_KEYS = {"actions", "later"}


def sha1short(value, length: int = 16) -> str:
    text = "" if value is None else str(value)
    return hashlib.sha1(text.encode("utf-8")).hexdigest()[:length]


def read_actions() -> dict:
    try:
        data = json.loads(ACTIONS_PATH.read_text(encoding="utf-8"))
        if isinstance(data, dict) and isinstance(data.get("items"), dict):
            return data
    except (OSError, ValueError):
        pass
    return {"version": 1, "items": {}}


def write_actions(data: dict) -> bool:
    try:
        ensure_dirs()
        tmp = ACTIONS_PATH.with_suffix(".json.tmp")
        tmp.write_text(json.dumps(data, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
        tmp.replace(ACTIONS_PATH)
        return True
    except OSError:
        return False


def resolve_origins(daily: dict, origin) -> list[dict]:
    if not isinstance(origin, list):
        return []
    items = daily.get("items") if isinstance(daily.get("items"), list) else []
    out = []
    for n in origin:
        try:
            item = items[int(n) - 1]
        except (IndexError, ValueError, TypeError):
            continue
        if not isinstance(item, dict):
            continue
        out.append(
            {
                "id": str(item.get("id") or ""),
                "title": str(item.get("title") or ""),
                "source": str(item.get("source") or ""),
                "url": str(item.get("url") or ""),
                "createdAt": str(item.get("createdAt") or ""),
            }
        )
    return out


def section_entry_key(daily: dict, section: dict, item: dict) -> str:
    origins = resolve_origins(daily, item.get("origin"))
    ids = ",".join(sorted({o["id"] for o in origins if o.get("id")}))
    basis = ids or f"{section.get('key')}|{str(item.get('title') or '').strip()}"
    return f"sec:{section.get('key')}:{sha1short(basis)}"


def entries_from_daily(daily: dict) -> list[dict]:
    day = str(daily.get("date") or "")
    out: list[dict] = []
    for section in daily.get("sections") if isinstance(daily.get("sections"), list) else []:
        if not isinstance(section, dict):
            continue
        for item in section.get("items") if isinstance(section.get("items"), list) else []:
            if not isinstance(item, dict):
                continue
            out.append(
                {
                    "key": section_entry_key(daily, section, item),
                    "kind": "section",
                    "sectionKey": str(section.get("key") or ""),
                    "sectionTitle": str(section.get("title") or ""),
                    "day": day,
                    "title": str(item.get("title") or ""),
                    "summary": str(item.get("summary") or ""),
                    "action": str(item.get("action") or ""),
                    "origins": resolve_origins(daily, item.get("origin")),
                }
            )
    for todo in daily.get("todos") if isinstance(daily.get("todos"), list) else []:
        text = str(todo or "").strip()
        if not text:
            continue
        out.append(
            {
                "key": f"todo:{sha1short(text)}",
                "kind": "todo",
                "sectionKey": "todos",
                "sectionTitle": "待办",
                "day": day,
                "title": text,
                "summary": "",
                "action": "",
                "origins": [],
            }
        )
    learning = daily.get("learning") if isinstance(daily.get("learning"), dict) else {}
    for cand in learning.get("candidates") if isinstance(learning.get("candidates"), list) else []:
        if not isinstance(cand, dict) or not cand.get("title"):
            continue
        title = str(cand.get("title")).strip()
        out.append(
            {
                "key": f"cand:{sha1short(title)}",
                "kind": "candidate",
                "sectionKey": "learning",
                "sectionTitle": "学习候选",
                "day": day,
                "title": title,
                "summary": str(cand.get("goal") or ""),
                "action": str(cand.get("why") or ""),
                "origins": resolve_origins(daily, cand.get("origin")),
            }
        )
    return out


def recent_report_days(days: int = REVIEW_DAYS) -> list[str]:
    try:
        names = [p.name for p in DAILY_DIR.glob("*.json")]
    except OSError:
        return []
    today = now_local(load_config()).strftime("%Y-%m-%d")
    out = []
    for name in names:
        match = re.match(r"^(\d{4}-\d{2}-\d{2})\.json$", name)
        if match and match.group(1) <= today:
            out.append(match.group(1))
    out.sort()
    return out[-days:]


def entry_index(days: int = REVIEW_DAYS) -> dict[str, dict]:
    by_key: dict[str, dict] = {}
    for day in recent_report_days(days):
        daily = read_daily(day)
        if not daily:
            continue
        for entry in entries_from_daily(daily):
            existing = by_key.get(entry["key"])
            if not existing:
                item = dict(entry)
                item["firstDay"] = entry["day"]
                item["latestDay"] = entry["day"]
                by_key[entry["key"]] = item
            else:
                if entry["day"] < existing["firstDay"]:
                    existing["firstDay"] = entry["day"]
                if entry["day"] >= existing["latestDay"]:
                    existing["latestDay"] = entry["day"]
                    for field in (
                        "title",
                        "summary",
                        "action",
                        "origins",
                        "kind",
                        "sectionKey",
                        "sectionTitle",
                    ):
                        existing[field] = entry[field]
    return by_key


def is_reviewable(entry: dict) -> bool:
    if not entry:
        return False
    if entry.get("kind") in {"todo", "candidate"}:
        return True
    return entry.get("kind") == "section" and entry.get("sectionKey") in REVIEW_SECTION_KEYS


def age_in_days(day: str, today: str) -> int:
    try:
        start = datetime.strptime(day, "%Y-%m-%d")
        now = datetime.strptime(today, "%Y-%m-%d")
        return max(0, int(round((now - start).total_seconds() / 86400)))
    except (ValueError, TypeError):
        return 0


def review_queue(cfg: dict, days: int = REVIEW_DAYS, limit: int = REVIEW_LIMIT) -> list[dict]:
    by_key = entry_index(days)
    states = read_actions().get("items") or {}
    now = now_local(cfg)
    today = now.strftime("%Y-%m-%d")
    rows = []
    for entry in by_key.values():
        if not is_reviewable(entry):
            continue
        state = states.get(entry["key"]) or {}
        status = str(state.get("status") or "open")
        if status in {"done", "dismissed"}:
            continue
        pinned = bool(state.get("pinned"))
        reason = ""
        if status == "snoozed":
            until = parse_datetime(str(state.get("snoozeUntil") or ""), now.tzinfo)
            if until and until > now:
                continue
            reason = "推迟到期"
        elif not pinned:
            age = age_in_days(entry.get("firstDay") or "", today)
            reason = f"已放 {age} 天" if age > 0 else "今天新增"
        if pinned:
            reason = "置顶"
        rows.append({"entry": entry, "state": state, "reason": reason, "pinned": pinned})
    rows.sort(
        key=lambda row: (
            not row["pinned"],
            row["state"].get("status") != "snoozed",
            row["entry"].get("firstDay") or "",
            row["entry"].get("key") or "",
        )
    )
    return rows[:limit]


def find_entry(key: str) -> dict | None:
    if not key:
        return None
    found = entry_index(REVIEW_DAYS).get(key)
    if found:
        return found
    state = (read_actions().get("items") or {}).get(key)
    if not state:
        return None
    return {
        "key": key,
        "kind": state.get("kind") or "section",
        "sectionKey": state.get("sectionKey") or "",
        "sectionTitle": state.get("sectionTitle")
        or ("待办" if state.get("kind") == "todo" else "记录"),
        "day": state.get("day") or "",
        "latestDay": state.get("day") or "",
        "title": state.get("title") or "已归档条目",
        "summary": state.get("summary") or "",
        "action": "",
        "origins": [],
        "firstDay": state.get("day") or "",
    }


def apply_action(cfg: dict, key: str, action: str, days: int = 3, payload: dict | None = None) -> dict:
    key = str(key or "").strip()
    if not key:
        raise ValueError("缺少条目")
    action = str(action or "").strip().lower()
    payload = payload if isinstance(payload, dict) else {}
    actions = read_actions()
    items = actions.setdefault("items", {})
    cur = dict(items.get(key) or {"status": "open", "pinned": False})
    entry = find_entry(key)
    if not entry and payload.get("title"):
        day = str(payload.get("day") or now_local(cfg).strftime("%Y-%m-%d"))
        entry = {
            "kind": payload.get("kind") or "section",
            "sectionKey": payload.get("sectionKey") or "",
            "sectionTitle": payload.get("sectionTitle") or "",
            "day": day,
            "latestDay": day,
            "title": str(payload.get("title"))[:160],
            "summary": str(payload.get("summary") or "")[:240],
            "action": "",
            "origins": [],
        }
    now = now_local(cfg)
    if action == "undo":
        prev = cur.get("prev")
        if not isinstance(prev, dict):
            raise ValueError("没有可撤销的操作")
        restored = {
            **cur,
            "status": prev.get("status") or "open",
            "pinned": bool(prev.get("pinned")),
            "updatedAt": iso(now),
        }
        if prev.get("snoozeUntil"):
            restored["snoozeUntil"] = prev["snoozeUntil"]
        else:
            restored.pop("snoozeUntil", None)
        restored.pop("prev", None)
        items[key] = restored
        if not write_actions(actions):
            raise RuntimeError("保存失败，请检查存储目录")
        return {"ok": True, "key": key, "state": restored}
    prev = {"status": cur.get("status") or "open", "pinned": bool(cur.get("pinned"))}
    if cur.get("snoozeUntil"):
        prev["snoozeUntil"] = cur["snoozeUntil"]
    if action == "done":
        patch = {"status": "done", "pinned": False}
    elif action == "snooze":
        try:
            days = max(1, min(90, int(days or 3)))
        except (TypeError, ValueError):
            days = 3
        until = datetime.now(timezone.utc) + timedelta(days=days)
        patch = {
            "status": "snoozed",
            "pinned": False,
            "snoozeUntil": until.isoformat().replace("+00:00", "Z"),
        }
    elif action == "pin":
        patch = {"pinned": True}
    elif action == "unpin":
        patch = {"pinned": False}
    elif action == "dismiss":
        patch = {"status": "dismissed", "pinned": False}
    else:
        raise ValueError("不支持的操作")
    nxt = {**cur, **patch, "updatedAt": iso(now), "prev": prev}
    nxt.setdefault("status", "open")
    if action in {"pin", "unpin"}:
        nxt["status"] = cur.get("status") or "open"
    if entry:
        nxt["kind"] = entry.get("kind") or nxt.get("kind") or "section"
        nxt["day"] = entry.get("latestDay") or entry.get("day") or now.strftime("%Y-%m-%d")
        nxt["title"] = str(entry.get("title") or "")[:160]
        nxt["sectionKey"] = entry.get("sectionKey") or ""
        nxt["summary"] = str(entry.get("summary") or "")[:240]
    items[key] = nxt
    if not write_actions(actions):
        raise RuntimeError("保存失败，请检查存储目录")
    return {"ok": True, "key": key, "state": nxt}


def todos_payload(cfg: dict, days: int = 14) -> list[dict]:
    states = read_actions().get("items") or {}
    by_key = entry_index(days)
    rows = []
    for entry in by_key.values():
        if entry.get("kind") != "todo":
            continue
        rows.append({**entry, "state": dict(states.get(entry["key"]) or {})})
    # 手动创建的待办（不在日报里的）也列出来，方便 AI 助手「新建待办」后能在行动页看到。
    for key, state in states.items():
        if not isinstance(state, dict) or key in by_key:
            continue
        if str(state.get("kind") or "") != "todo":
            continue
        title = str(state.get("title") or "").strip()
        if not title:
            continue
        day = str(state.get("day") or "")
        rows.append(
            {
                "key": key,
                "kind": "todo",
                "sectionKey": str(state.get("sectionKey") or "manual"),
                "sectionTitle": str(state.get("sectionTitle") or "待办"),
                "day": day,
                "latestDay": day,
                "title": title[:160],
                "summary": str(state.get("summary") or ""),
                "action": "",
                "origins": [],
                "firstDay": day,
                "state": dict(state),
            }
        )
    rows.sort(
        key=lambda row: (
            1 if row["state"].get("status") in {"done", "dismissed"} else 0,
            0 if row["state"].get("pinned") else 1,
            row.get("firstDay") or "",
            row.get("key") or "",
        )
    )
    return rows


# ------------------------------------------------------------- deep thinking
def thinking_path(item_id: str) -> Path:
    safe = re.sub(r"[^A-Za-z0-9_.-]", "_", str(item_id or "item"))
    return THINKING_DIR / f"{safe}.json"


def load_thinking(item_id: str) -> dict:
    path = thinking_path(item_id)
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
        if isinstance(data, dict):
            data.setdefault("turns", [])
            return data
    except (OSError, ValueError):
        pass
    return {"itemId": str(item_id), "item": {}, "updatedAt": "", "turns": []}


def save_thinking(item_id: str, session: dict) -> None:
    THINKING_DIR.mkdir(parents=True, exist_ok=True)
    path = thinking_path(item_id)
    tmp = path.with_suffix(".json.tmp")
    tmp.write_text(json.dumps(session, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    tmp.replace(path)


def find_item(item_id: str) -> dict | None:
    for item in load_inbox():
        if str(item.get("id")) == str(item_id):
            return item
    return None


def think_item(cfg: dict, item_id: str, mode: str, text: str) -> dict:
    item = find_item(item_id)
    if not item:
        raise ValueError("这条记录已经不在收件库里")
    mode = str(mode or "followup").strip().lower()
    if mode not in {"followup", "context", "organize"}:
        raise ValueError("不支持的深入思考方式")
    text = str(text or "").strip()
    if mode != "organize" and not text:
        raise ValueError("先写下你的问题或补充")
    session = load_thinking(item_id)
    session["item"] = {
        "id": item.get("id"),
        "title": item.get("title"),
        "source": item.get("source"),
        "createdAt": item.get("createdAt"),
        "url": item.get("url"),
    }
    guides = {
        "followup": (
            "你是用户今日大脑的深入思考助手。只依据原始记录、后续追问和用户补充来回答，"
            "不要编造；中文，具体，必要时指出不确定的地方，并在结尾给一个可以继续追问的方向。"
        ),
        "context": (
            "用户会给这条记录补充背景。请把补充和原始记录结合起来，说明这意味着什么、"
            "还能从哪些角度看、值得继续追踪什么。中文，具体，不编造。"
        ),
        "organize": (
            "把这条记录整理成一个值得继续思考的问题。只输出一个 JSON 对象，不要 Markdown 代码块："
            '{"question":"一个具体而开放的问题","why":"为什么值得继续想","angles":["可以切入的角度"],'
            '"nextStep":"下一步可以做什么"}。中文，问题要具体，不要编造原文没有的事实。'
        ),
    }
    history_lines = []
    for turn in (session.get("turns") or [])[-8:]:
        if not isinstance(turn, dict) or turn.get("error"):
            continue
        label = {"followup": "追问", "context": "补充背景", "organize": "整理问题"}.get(
            str(turn.get("mode") or ""), "思考"
        )
        if turn.get("prompt"):
            history_lines.append(f"- {label}：{str(turn.get('prompt'))[:400]}")
        if turn.get("answer"):
            history_lines.append(f"  回答：{str(turn.get('answer'))[:800]}")
    user_content = (
        "原始记录：\n"
        f"标题：{item.get('title')}\n"
        f"来源：{source_name(item.get('source'))}\n"
        f"时间：{item.get('createdAt')}\n"
        f"原文：{_trim_text(item.get('text'), 3000)}\n"
    )
    if history_lines:
        user_content += "\n之前的思考：\n" + "\n".join(history_lines) + "\n"
    if text:
        user_content += f"\n这次的{'补充背景' if mode == 'context' else '追问' if mode == 'followup' else '补充要求'}：\n{text}\n"
    messages = [
        {"role": "system", "content": guides[mode] + personalize.persona_suffix(cfg)},
        {"role": "user", "content": user_content},
    ]
    answer = ""
    error = ""
    parsed = None
    try:
        reply = llm_chat(cfg, messages, max_tokens=1200)
        if mode == "organize":
            parsed = parse_json_reply(reply)
            if parsed:
                answer = json.dumps(parsed, ensure_ascii=False)
            else:
                answer = reply
        else:
            answer = reply
        if not answer:
            error = "模型没有返回内容"
    except Exception as exc:  # noqa: BLE001
        error = friendly_model_error(exc)["error"]
        log(f"think {item_id} {mode} failed:\n{traceback.format_exc()}")
    turn = {
        "id": uuid.uuid4().hex[:10],
        "mode": mode,
        "prompt": text,
        "answer": answer,
        "at": iso(now_local(cfg)),
        "error": error,
    }
    if parsed:
        turn["question"] = str(parsed.get("question") or "")
        turn["why"] = str(parsed.get("why") or "")
        turn["angles"] = parsed.get("angles") if isinstance(parsed.get("angles"), list) else []
        turn["nextStep"] = str(parsed.get("nextStep") or "")
    session.setdefault("turns", []).append(turn)
    session["updatedAt"] = iso(now_local(cfg))
    save_thinking(item_id, session)
    return {
        "ok": bool(answer) and not error,
        "itemId": str(item_id),
        "turn": turn,
        "session": session,
        "error": error,
    }


# -------------------------------------------------------------- topics/plans
def load_topics() -> dict:
    try:
        data = json.loads(TOPICS_PATH.read_text(encoding="utf-8"))
        if isinstance(data, dict) and isinstance(data.get("items"), list):
            return data
    except (OSError, ValueError):
        pass
    return {"version": 1, "items": []}


def save_topics(data: dict) -> None:
    ensure_dirs()
    tmp = TOPICS_PATH.with_suffix(".json.tmp")
    tmp.write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    tmp.replace(TOPICS_PATH)


def update_topics(cfg: dict, payload: dict) -> dict:
    action = str(payload.get("action") or "add").strip().lower()
    data = load_topics()
    items = data["items"]
    now = iso(now_local(cfg))
    if action == "add":
        title = str(payload.get("title") or "").strip()[:120]
        if not title:
            raise ValueError("主题不能为空")
        for topic in items:
            if str(topic.get("title")) == title:
                return {"ok": True, "item": topic, "created": False}
        entry = {
            "id": "t-" + uuid.uuid4().hex[:10],
            "title": title,
            "goal": str(payload.get("goal") or "")[:300],
            "why": str(payload.get("why") or "")[:300],
            "status": "want",
            "createdAt": now,
            "updatedAt": now,
            "planId": "",
        }
        items.append(entry)
        save_topics(data)
        return {"ok": True, "item": entry, "created": True}
    if action == "update":
        tid = str(payload.get("id") or "")
        for topic in items:
            if topic.get("id") == tid:
                for field in ("title", "goal", "why", "status", "planId"):
                    if field in payload:
                        topic[field] = str(payload.get(field) or "")[:300]
                topic["updatedAt"] = now
                save_topics(data)
                return {"ok": True, "item": topic}
        raise ValueError("找不到这个主题")
    if action == "delete":
        tid = str(payload.get("id") or "")
        kept = [topic for topic in items if topic.get("id") != tid]
        if len(kept) == len(items):
            raise ValueError("找不到这个主题")
        data["items"] = kept
        save_topics(data)
        record_tombstone(cfg, "topic", tid)
        return {"ok": True}
    raise ValueError("不支持的主题操作")


def related_items_for_topic(cfg: dict, topic: str, origin_ids=None, limit: int = 8) -> list[dict]:
    inbox = load_inbox()
    by_id = {str(it.get("id")): it for it in inbox}
    out: list[dict] = []
    seen: set[str] = set()
    for rid in origin_ids or []:
        item = by_id.get(str(rid))
        if item and item["id"] not in seen:
            out.append(item)
            seen.add(item["id"])
    words = [w for w in re.split(r"[\s,，。;；/|]+", topic) if len(w) >= 2]
    if words:
        for item in reversed(inbox):
            if len(out) >= limit:
                break
            if item["id"] in seen:
                continue
            hay = (str(item.get("title") or "") + " " + str(item.get("text") or "")).lower()
            if any(word.lower() in hay for word in words):
                out.append(item)
                seen.add(item["id"])
    return out[:limit]


def related_summaries(items: list[dict]) -> list[dict]:
    return [
        {
            "id": it.get("id"),
            "title": it.get("title"),
            "source": it.get("source"),
            "label": source_name(it.get("source")),
            "text": str(it.get("text") or "")[:500],
            "createdAt": it.get("createdAt"),
        }
        for it in items
    ]


def normalize_plan(data: dict, topic: str, goal: str, why: str) -> dict:
    nodes = []
    raw_nodes = data.get("nodes") if isinstance(data.get("nodes"), list) else []
    for raw in raw_nodes:
        if isinstance(raw, str):
            raw = {"title": raw}
        if not isinstance(raw, dict):
            continue
        title = str(raw.get("title") or raw.get("name") or "").strip()[:120]
        if not title:
            continue
        tasks = raw.get("tasks") if isinstance(raw.get("tasks"), list) else []
        nodes.append(
            {
                "title": title,
                "goal": str(raw.get("goal") or "").strip()[:300],
                "tasks": [str(x)[:200] for x in tasks][:6],
                "check": str(raw.get("check") or "").strip()[:300],
                "videos": str(raw.get("videos") or raw.get("video") or "").strip()[:300],
                "done": bool(raw.get("done")),
            }
        )
        if len(nodes) >= 12:
            break
    if not nodes:
        nodes = [
            {
                "title": "先弄清核心概念",
                "goal": goal or f"弄清 {topic} 最值得先学的 3 个概念",
                "tasks": ["列出 3 个最想解决的问题", "看 1–2 个入门视频并记下要点"],
                "check": "能用自己的话复述核心概念",
                "videos": f"{topic} 入门 视频",
                "done": False,
            }
        ]
    schedule = []
    raw_schedule = data.get("schedule") if isinstance(data.get("schedule"), list) else []
    for raw in raw_schedule:
        if isinstance(raw, str):
            schedule.append({"week": "", "focus": raw[:200]})
        elif isinstance(raw, dict):
            schedule.append(
                {
                    "week": str(raw.get("week") or "")[:40],
                    "focus": str(raw.get("focus") or raw.get("goal") or "")[:200],
                }
            )
        if len(schedule) >= 12:
            break
    now = iso(now_local(load_config()))
    return {
        "id": "p-" + uuid.uuid4().hex[:12],
        "topic": str(data.get("title") or topic).strip()[:120],
        "topicInput": topic,
        "goal": str(data.get("goal") or goal).strip()[:400],
        "why": str(why).strip()[:400],
        "summary": str(data.get("summary") or "").strip()[:600],
        "nodes": nodes,
        "schedule": schedule,
        "status": "draft",
        "createdAt": now,
        "updatedAt": now,
        "source": "daily-mind-app",
    }


def generate_plan(cfg: dict, payload: dict) -> dict:
    payload = payload if isinstance(payload, dict) else {}
    topic = str(payload.get("topic") or "").strip()
    goal = str(payload.get("goal") or "").strip()
    why = str(payload.get("why") or "").strip()
    topic_id = str(payload.get("topicId") or "").strip()
    if topic_id:
        for topic_item in load_topics()["items"]:
            if topic_item.get("id") == topic_id:
                topic = topic or str(topic_item.get("title") or "")
                goal = goal or str(topic_item.get("goal") or "")
                why = why or str(topic_item.get("why") or "")
                break
    if not topic:
        raise ValueError("先写一个想学的主题")
    origin_ids = payload.get("origin") if isinstance(payload.get("origin"), list) else []
    related = related_items_for_topic(cfg, topic, origin_ids)
    lines = []
    for index, item in enumerate(related, 1):
        lines.append(
            f"[{index}] 来源:{source_name(item.get('source'))} 标题:{item.get('title')}\n"
            f"{_trim_text(item.get('text'), 500)}"
        )
    context = "\n\n".join(lines) or "（没有找到直接相关的记录）"
    system = (
        "你是用户今日大脑的学习计划助手。根据主题和用户记录，制定可执行、以视频学习优先的短期学习计划。"
        "只输出一个 JSON 对象，不要 Markdown 代码块，不要编造用户已有的进度。"
        "引用学习资料时，如果没有把握给出确切链接，就只写搜索关键词。"
    ) + personalize.persona_suffix(cfg)
    user = (
        f"想学的主题：{topic}\n学习目标：{goal or '（未指定，请给一个可检查的目标）'}\n"
        f"起因：{why or '（未指定）'}\n\n相关记录：\n{context}\n\n"
        "请输出如下 JSON：\n"
        '{"title":"计划标题","goal":"可检查的目标","summary":"一两句总览",'
        '"nodes":[{"title":"节点","goal":"节点目标","tasks":["具体任务"],"check":"怎么算学会","videos":"视频搜索关键词或建议"}],'
        '"schedule":[{"week":"第 1 周","focus":"重点"}]}\n'
        "节点控制在 3–8 个，每个节点 2–4 个任务，优先能看视频实操的内容。"
    )
    try:
        reply = llm_chat(cfg, [{"role": "system", "content": system}, {"role": "user", "content": user}], max_tokens=1800)
        data = parse_json_reply(reply)
        if data is None:
            raise RuntimeError("模型返回不是合法 JSON")
    except Exception as exc:  # noqa: BLE001
        log(f"plan generate failed:\n{traceback.format_exc()}")
        friendly = friendly_model_error(exc)
        return {
            "ok": False,
            "error": friendly["error"],
            "errorKind": friendly["errorKind"],
            "draft": None,
            "related": related_summaries(related),
        }
    plan = normalize_plan(data, topic, goal, why)
    return {"ok": True, "draft": plan, "related": related_summaries(related), "error": ""}


def list_plans() -> list[dict]:
    out = []
    try:
        files = sorted(PLANS_DIR.glob("*.json"))
    except OSError:
        files = []
    for path in files:
        try:
            data = json.loads(path.read_text(encoding="utf-8"))
            if isinstance(data, dict):
                out.append(data)
        except (OSError, ValueError):
            continue
    out.sort(key=lambda row: str(row.get("updatedAt") or row.get("savedAt") or ""), reverse=True)
    return out


def save_plan(cfg: dict, payload: dict) -> dict:
    plan = payload.get("plan") if isinstance(payload.get("plan"), dict) else payload
    if not isinstance(plan, dict):
        raise ValueError("没有学习计划")
    topic = str(plan.get("topic") or "").strip()
    if not topic:
        raise ValueError("学习计划缺少主题")
    topic_id = str(payload.get("topicId") or plan.get("topicId") or "").strip()
    plan_id = str(plan.get("id") or "").strip()
    if not re.match(r"^p-[A-Za-z0-9]+$", plan_id):
        plan_id = "p-" + uuid.uuid4().hex[:12]
    now = iso(now_local(cfg))
    saved = {
        **plan,
        "id": plan_id,
        "topic": topic[:120],
        "status": "saved",
        "savedAt": now,
        "updatedAt": now,
    }
    saved.pop("topicId", None)
    PLANS_DIR.mkdir(parents=True, exist_ok=True)
    path = PLANS_DIR / f"{plan_id}.json"
    tmp = path.with_suffix(".json.tmp")
    tmp.write_text(json.dumps(saved, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    tmp.replace(path)
    if topic_id:
        topics = load_topics()
        for topic_item in topics["items"]:
            if topic_item.get("id") == topic_id:
                topic_item["status"] = "learning"
                topic_item["planId"] = plan_id
                topic_item["updatedAt"] = now
        save_topics(topics)
    return saved


def update_plan(cfg: dict, payload: dict) -> dict:
    plan_id = str(payload.get("id") or "").strip()
    if not re.match(r"^p-[A-Za-z0-9]+$", plan_id):
        raise ValueError("找不到学习计划")
    path = PLANS_DIR / f"{plan_id}.json"
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        raise ValueError("找不到学习计划") from None
    if not isinstance(data, dict):
        raise ValueError("找不到学习计划")
    if str(payload.get("action") or "").strip().lower() == "step":
        nodes = data.get("nodes")
        if not isinstance(nodes, list):
            raise ValueError("这份计划没有可勾选的步骤")
        try:
            index = int(payload.get("index"))
        except (TypeError, ValueError):
            raise ValueError("缺少步骤序号") from None
        if index < 0 or index >= len(nodes):
            raise ValueError("步骤序号超出范围")
        if not isinstance(nodes[index], dict):
            raise ValueError("这个步骤内容不对")
        nodes[index]["done"] = bool(payload.get("done"))
        data["stepDone"] = sum(1 for n in nodes if isinstance(n, dict) and n.get("done"))
        data["stepTotal"] = len(nodes)
        data["updatedAt"] = iso(now_local(cfg))
        path.write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        return data
    status = str(payload.get("status") or "").strip().lower()
    if status in {"saved", "active", "done"}:
        data["status"] = "saved" if status == "active" else status
    data["stepDone"] = sum(
        1 for n in data.get("nodes") or [] if isinstance(n, dict) and n.get("done")
    )
    data["stepTotal"] = len(data.get("nodes") or [])
    data["updatedAt"] = iso(now_local(cfg))
    path.write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    return data


def delete_plan(cfg: dict, payload: dict) -> dict:
    plan_id = str(payload.get("id") or "").strip()
    if not re.match(r"^p-[A-Za-z0-9]+$", plan_id):
        raise ValueError("找不到学习计划")
    path = PLANS_DIR / f"{plan_id}.json"
    try:
        path.unlink()
    except OSError:
        raise ValueError("找不到学习计划") from None
    record_tombstone(cfg, "plan", plan_id)
    return {"ok": True}


def recent_learning_candidates(cfg: dict, days: int = 14) -> list[dict]:
    out: list[dict] = []
    seen: set[str] = set()
    for day in reversed(recent_report_days(days)):
        daily = read_daily(day)
        if not daily:
            continue
        learning = daily.get("learning") if isinstance(daily.get("learning"), dict) else {}
        daily_items = daily.get("items") if isinstance(daily.get("items"), list) else []
        for candidate in learning.get("candidates") or []:
            if not isinstance(candidate, dict):
                continue
            title = str(candidate.get("title") or "").strip()
            if not title or title in seen:
                continue
            seen.add(title)
            origins = []
            for n in candidate.get("origin") or []:
                try:
                    origin_item = daily_items[int(n) - 1]
                except (IndexError, ValueError, TypeError):
                    continue
                if isinstance(origin_item, dict) and origin_item.get("id"):
                    origins.append(origin_item.get("id"))
            out.append(
                {
                    "title": title,
                    "goal": str(candidate.get("goal") or ""),
                    "why": str(candidate.get("why") or ""),
                    "day": day,
                    "origin": origins,
                }
            )
            if len(out) >= 20:
                return out
    return out


def learning_payload(cfg: dict) -> dict:
    topics = load_topics()["items"]
    plans = list_plans()
    candidates = recent_learning_candidates(cfg, 14)
    saved_titles = {str(topic.get("title")) for topic in topics}
    for candidate in candidates:
        candidate["saved"] = candidate["title"] in saved_titles
    return {
        "topics": topics,
        "candidates": candidates,
        "plans": plans,
        "space": learning_next(cfg),
    }


# ------------------------------------------------------------------ app data
def inbox_payload(
    cfg: dict, q: str = "", source: str = "", limit=50, offset=0, include_legacy: bool = False, want: bool = False
) -> dict:
    items = load_inbox()
    legacy_total = sum(1 for item in items if is_superseded(item))
    visible = items if include_legacy else [item for item in items if not is_superseded(item)]
    actions = read_actions()
    action_items = actions.get("items") if isinstance(actions.get("items"), dict) else {}
    wanted_ids = {
        key[len("item:") :]
        for key, entry in action_items.items()
        if str(key).startswith("item:")
        and isinstance(entry, dict)
        and entry.get("status") == "want"
    }
    all_sources: dict[str, int] = {}
    for item in visible:
        src = str(item.get("source") or "unknown")
        all_sources[src] = all_sources.get(src, 0) + 1
    term = str(q or "").strip().lower()
    source_filter = str(source or "").strip().lower()
    filtered = []
    for item in visible:
        src = str(item.get("source") or "unknown").lower()
        if source_filter and src != source_filter:
            continue
        if want and item.get("id") not in wanted_ids:
            continue
        if term:
            hay = (
                str(item.get("title") or "")
                + " "
                + str(item.get("text") or "")
                + " "
                + " ".join(str(x) for x in (item.get("tags") or []))
            ).lower()
            if term not in hay:
                continue
        filtered.append(item)
    try:
        limit = max(1, min(200, int(limit or 50)))
    except (TypeError, ValueError):
        limit = 50
    try:
        offset = max(0, int(offset or 0))
    except (TypeError, ValueError):
        offset = 0
    tz = get_tz(cfg.get("timezone", "Asia/Shanghai"))

    def time_key(item: dict) -> tuple:
        for field in ("createdAt", "capturedAt"):
            parsed = parse_datetime(str(item.get(field) or ""), tz)
            if parsed is not None:
                return (parsed.timestamp(), str(item.get(field) or ""))
        return (-1.0, "")

    # 按记录时间从新到旧，而不是按写入顺序
    ordered = sorted(filtered, key=time_key, reverse=True)
    for item in ordered:
        item["wanted"] = item.get("id") in wanted_ids
    page = ordered[offset : offset + limit]
    return {
        "items": page,
        "total": len(filtered),
        "totalAll": len(visible),
        "totalWanted": len(wanted_ids),
        "storedTotal": len(items),
        "legacyTotal": legacy_total,
        "includeLegacy": bool(include_legacy),
        "offset": offset,
        "limit": limit,
        "hasMore": offset + limit < len(filtered),
        "sources": [
            {"id": key, "label": source_name(key), "count": count}
            for key, count in sorted(all_sources.items(), key=lambda kv: -kv[1])
        ],
    }


def _rewrite_inbox(mutator) -> bool:
    """在进程锁内重写收件库；mutator(items) 返回是否有改动。"""
    fh = _lock_file()
    try:
        items = load_inbox()
        changed = mutator(items)
        if not changed:
            return False
        with open(INBOX_PATH, "w", encoding="utf-8") as f:
            for item in items:
                f.write(json.dumps(item, ensure_ascii=False) + "\n")
        return True
    finally:
        fh.close()


def record_tombstone(cfg: dict, kind: str, target_id: str) -> None:
    """删除墓碑：恢复合并时删除优先，避免已删的记录/计划/主题从旧备份里复活。"""
    target_id = str(target_id or "").strip()
    if not target_id:
        return
    entry = {"id": target_id, "deletedAt": iso(now_local(cfg))}
    if kind != "inbox":
        entry["kind"] = str(kind)
    try:
        ensure_dirs()
        with open(DELETED_PATH, "a", encoding="utf-8") as fh:
            fh.write(json.dumps(entry, ensure_ascii=False) + "\n")
    except OSError:
        pass


def update_item_inbox(cfg: dict, item_id: str, payload: dict) -> dict:
    item_id = str(item_id or "").strip()
    if not item_id:
        raise ValueError("缺少记录 ID")
    result: dict = {}

    def mutate(items) -> bool:
        for item in items:
            if item.get("id") != item_id:
                continue
            if "title" in payload:
                title = str(payload.get("title") or "").strip()
                if not title:
                    raise ValueError("标题不能为空")
                item["title"] = title[:200]
            if "text" in payload:
                text = str(payload.get("text") or "").strip()
                limit = (
                    20000
                    if (
                        item.get("kind") in {"conversation", "link"}
                        or item.get("source") == "dedao"
                    )
                    else 8000
                )
                item["text"] = text[:limit]
            meta = item.get("meta")
            if not isinstance(meta, dict):
                meta = {}
                item["meta"] = meta
            meta["editedAt"] = iso(now_local(cfg))
            result["item"] = item
            return True
        return False

    if not _rewrite_inbox(mutate):
        raise ValueError("这条记录已经不在收件库里")
    return {"ok": True, "item": result.get("item")}


def delete_item_inbox(cfg: dict, item_id: str) -> dict:
    item_id = str(item_id or "").strip()
    if not item_id:
        raise ValueError("缺少记录 ID")

    def mutate(items) -> bool:
        kept = [item for item in items if item.get("id") != item_id]
        if len(kept) == len(items):
            return False
        items[:] = kept
        return True

    if not _rewrite_inbox(mutate):
        raise ValueError("这条记录已经不在收件库里")
    record_tombstone(cfg, "inbox", item_id)
    actions = read_actions()
    key = "item:" + item_id
    if key in actions.get("items", {}):
        del actions["items"][key]
        write_actions(actions)
    return {"ok": True, "id": item_id}


def set_item_want(cfg: dict, item_id: str, want: bool) -> dict:
    item = find_item(item_id)
    if not item:
        raise ValueError("这条记录已经不在收件库里")
    actions = read_actions()
    items = actions.setdefault("items", {})
    key = "item:" + str(item_id)
    if want:
        entry = items.get(key)
        entry = entry if isinstance(entry, dict) else {}
        entry["status"] = "want"
        entry["at"] = iso(now_local(cfg))
        items[key] = entry
    else:
        items.pop(key, None)
    write_actions(actions)
    return {"ok": True, "id": str(item_id), "wanted": bool(want)}


def _set_meta(items: list[dict], item_id: str, meta: dict) -> bool:
    for it in items:
        if it.get("id") == item_id:
            it["meta"] = meta
            return True
    return False


def summarize_item(cfg: dict, item_id: str, force: bool = False) -> dict:
    """用已配置的模型总结一条记录，总结附在记录 meta.aiSummary 上，原文保留。"""
    item = find_item(item_id)
    if not item:
        raise ValueError("这条记录已经不在收件库里")
    meta = item.get("meta")
    meta = meta if isinstance(meta, dict) else {}
    existing = meta.get("aiSummary")
    if isinstance(existing, dict) and existing.get("text") and not force:
        return {"ok": True, "itemId": str(item_id), "summary": str(existing.get("text")), "cached": True}
    text = str(item.get("text") or "").strip()
    if len(text) < 40:
        raise ValueError("这条记录内容太短，先补充正文再总结")
    if str(item.get("kind") or "") == "conversation":
        system = (
            "你是用户今日大脑的记录总结助手。下面是一条完整对话，用【用户】/【助手】/【DeepSeek】/【Grok】标注双方。"
            "请用中文总结这段对话：用户问了什么、助手答了什么、结论是什么、有什么值得记住或继续追问的点。"
            "直接输出简洁的总结文字，不要 Markdown 标题，不要编造对话里没有的内容。"
        ) + personalize.persona_suffix(cfg)
    else:
        system = (
            "你是用户今日大脑的记录总结助手。请用中文总结这条记录：讲了什么、关键结论、值得记住或继续追问的点。"
            "直接输出简洁的总结文字，不要 Markdown 标题，不要编造原文没有的内容。"
        ) + personalize.persona_suffix(cfg)
    user = f"标题：{item.get('title')}\n来源：{source_name(item.get('source'))}\n\n原文：\n{text[:12000]}"
    try:
        reply = llm_chat(
            cfg, [{"role": "system", "content": system}, {"role": "user", "content": user}], max_tokens=800
        )
    except Exception as exc:  # noqa: BLE001
        friendly = friendly_model_error(exc)
        return {
            "ok": False,
            "itemId": str(item_id),
            "error": friendly["error"],
            "errorKind": friendly["errorKind"],
            "summary": "",
        }
    if not reply:
        return {"ok": False, "itemId": str(item_id), "error": "模型没有返回总结内容", "errorKind": "format", "summary": ""}
    meta["aiSummary"] = {"text": reply, "at": iso(now_local(cfg))}
    meta.pop("aiSummaryError", None)
    if not _rewrite_inbox(lambda items: _set_meta(items, str(item_id), meta)):
        return {
            "ok": False,
            "itemId": str(item_id),
            "error": "保存总结时这条记录不见了",
            "errorKind": "unknown",
            "summary": reply,
        }
    return {"ok": True, "itemId": str(item_id), "summary": reply}


def import_link(cfg: dict, url: str, summarize: bool = True) -> dict:
    """抓取链接并保存为收件箱记录（source=link）；summarize 为真时用用户自己的模型总结。"""
    raw_url = str(url or "").strip()
    fetched = fetch_link(raw_url, cfg)
    if not fetched.get("ok"):
        return {
            "ok": False,
            "item": None,
            "summary": "",
            "error": str(fetched.get("error") or "这个链接抓不到正文（可能是视频或需要登录），可以直接把文字贴进来"),
            "errorKind": "fetch",
            "note": str(fetched.get("note") or ""),
        }
    text = str(fetched.get("text") or "").strip()
    site = str(fetched.get("site") or "").strip()
    title = str(fetched.get("title") or "").strip() or site or "网页链接"
    link_url = str(fetched.get("url") or raw_url).strip()
    meta = {"site": site, "fetchedAt": iso(now_local(cfg))}
    if fetched.get("route"):
        meta["route"] = str(fetched.get("route"))
    if fetched.get("note"):
        meta["linkNote"] = str(fetched.get("note"))
    if fetched.get("noteId"):
        meta["noteId"] = str(fetched.get("noteId"))
    item = normalize_item(
        {
            "id": make_id("link", link_url),
            "source": "link",
            "kind": "link",
            "title": title,
            "text": text,
            "url": link_url,
            "meta": meta,
        },
        cfg,
    )
    append_items([item], cfg)
    stored = find_item(item["id"]) or item
    result = {
        "ok": True,
        "item": stored,
        "summary": "",
        "error": "",
        "errorKind": "",
        "note": str(fetched.get("note") or ""),
    }
    if not summarize:
        return result
    gate = personalize.ai_gate(cfg)
    if gate:
        result["error"] = str(gate.get("error") or "还没确认 AI 数据使用，记录已保存，未总结")
        result["errorKind"] = str(gate.get("errorKind") or "consent-required")
        return result
    try:
        summary = summarize_item(cfg, item["id"], force=True)
    except Exception as exc:  # noqa: BLE001
        friendly = friendly_model_error(exc)
        result["error"] = str(friendly.get("error") or "总结没成功")
        result["errorKind"] = str(friendly.get("errorKind") or "unknown")
        return result
    if summary.get("ok"):
        result["summary"] = str(summary.get("summary") or "")
        stored2 = find_item(item["id"])
        if stored2:
            result["item"] = stored2
    else:
        result["error"] = str(summary.get("error") or "总结没成功")
        result["errorKind"] = str(summary.get("errorKind") or "unknown")
    return result


def summarize_new_conversations(cfg: dict, cap: int = 3) -> dict:
    """采集后给今天新收、还没有总结的完整对话附上模型总结；模型缺失或失败不影响采集。"""
    model = cfg.get("model", {}) or {}
    if not (str(model.get("baseUrl") or "").strip() or read_dsh_token()):
        return {"ok": False, "skipped": "model-missing"}
    today = now_local(cfg).strftime("%Y-%m-%d")
    candidates = []
    for item in load_inbox():
        if item.get("kind") != "conversation" or is_superseded(item):
            continue
        meta = item.get("meta")
        if not isinstance(meta, dict) or not meta.get("contentFetched"):
            continue
        summary = meta.get("aiSummary")
        if isinstance(summary, dict) and summary.get("text"):
            continue
        if len(str(item.get("text") or "").strip()) < 120:
            continue
        if not str(item.get("createdAt") or "").startswith(today):
            continue
        candidates.append(item)
    candidates.sort(key=lambda it: str(it.get("createdAt") or ""), reverse=True)
    done = 0
    failed = 0
    summarized: list[str] = []
    for item in candidates[: max(1, int(cap or 0))]:
        try:
            result = summarize_item(cfg, str(item.get("id")), force=False)
        except Exception as exc:  # noqa: BLE001
            log(f"auto summarize {item.get('id')} failed: {traceback.format_exc()}")
            failed += 1
            continue
        if result.get("ok"):
            done += 1
            summarized.append(str(item.get("id")))
        else:
            failed += 1
            meta = item.get("meta") or {}
            meta["aiSummaryError"] = str(result.get("error") or "")[:200]
            _rewrite_inbox(lambda items, iid=str(item.get("id")), m=meta: _set_meta(items, iid, m))
    return {"ok": True, "summarized": done, "failed": failed, "ids": summarized}


def today_payload(cfg: dict, day: str | None = None) -> dict:
    day = day or now_local(cfg).strftime("%Y-%m-%d")
    daily = read_daily(day)
    status = load_status()
    collected = status.get("collected") if isinstance(status.get("collected"), dict) else {}
    source_info = {
        str(s["id"]): s for s in build_sources_payload().get("sources", [])
    }
    enrich_keys = (
        "nextRunAt",
        "enabled",
        "due",
        "lastOk",
        "lastAdded",
        "lastError",
        "scheduleTime",
        "scheduleMode",
        "intervalHours",
    )
    sources = []
    failed = []
    for src, entry in collected.items():
        if not isinstance(entry, dict):
            continue
        error = str(entry.get("error") or "")
        ok = bool(entry.get("ok", True)) and not error
        row = {
            "source": src,
            "label": source_name(src),
            "ok": ok,
            "error": error,
            "at": str(entry.get("at") or ""),
            "added": entry.get("added", 0),
            "fetched": entry.get("fetched", 0),
        }
        info = source_info.get(src)
        if info:
            for key in enrich_keys:
                row[key] = info.get(key)
        sources.append(row)
        if not ok:
            failed.append(row)
    for src, source_cfg in (cfg.get("sources") or {}).items():
        if isinstance(source_cfg, dict) and source_cfg.get("enabled", True):
            if not any(row["source"] == src for row in sources):
                row = {
                    "source": src,
                    "label": source_name(src),
                    "ok": True,
                    "error": "",
                    "at": "",
                    "added": 0,
                    "fetched": 0,
                    "pending": True,
                }
                info = source_info.get(src)
                if info:
                    for key in enrich_keys:
                        row[key] = info.get(key)
                sources.append(
                    row
                )
    inbox = load_inbox()
    visible = [item for item in inbox if not is_superseded(item)]
    today_count = sum(
        1
        for item in visible
        if not is_system_doc(item) and str(item.get("createdAt") or "").startswith(day)
    )
    return {
        "date": day,
        "daily": daily,
        "review": review_queue(cfg),
        "sources": sources,
        "failedSources": failed,
        "status": status,
        "counts": {
            "inbox": len(visible),
            "today": today_count,
            "legacy": len(inbox) - len(visible),
        },
        "summaryTime": cfg.get("summaryTime"),
        "model": model_public_config(cfg),
    }


def list_reports() -> dict:
    daily = []
    try:
        daily_files = sorted(DAILY_DIR.glob("*.json"))
    except OSError:
        daily_files = []
    for path in daily_files:
        match = re.match(r"^(\d{4}-\d{2}-\d{2})\.json$", path.name)
        if not match:
            continue
        try:
            data = json.loads(path.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            continue
        if not isinstance(data, dict):
            continue
        daily.append(
            {
                "date": match.group(1),
                "generatedAt": data.get("generatedAt", ""),
                "summary": str(data.get("summary") or "")[:120],
                "itemCount": data.get("itemCount", 0),
                "error": str(data.get("error") or ""),
                "fallback": bool(data.get("fallback")),
            }
        )
    daily.sort(key=lambda row: row["date"], reverse=True)
    weekly = []
    monthly = []
    try:
        weekly_files = sorted(WEEKLY_DIR.glob("*.json"))
    except OSError:
        weekly_files = []
    for path in weekly_files:
        match = re.match(r"^(\d{4}-\d{2}-\d{2})-(\d+)d$", path.stem)
        if not match:
            continue
        try:
            data = json.loads(path.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            continue
        if not isinstance(data, dict):
            continue
        days = int(match.group(2))
        row = {
            "id": path.stem,
            "date": match.group(1),
            "days": days,
            "generatedAt": data.get("generatedAt", ""),
            "summary": str(data.get("summary") or "")[:120],
            "itemCount": data.get("itemCount", 0),
            "error": str(data.get("error") or ""),
        }
        (monthly if days >= 30 else weekly).append(row)
    weekly.sort(key=lambda row: (row["date"], row["id"]), reverse=True)
    monthly.sort(key=lambda row: (row["date"], row["id"]), reverse=True)
    return {"daily": daily, "weekly": weekly, "monthly": monthly}


def read_report(kind: str, date: str | None = None, report_id: str | None = None, days=None) -> dict | None:
    kind = str(kind or "daily").strip().lower()
    if kind == "daily":
        day = str(date or now_local(load_config()).strftime("%Y-%m-%d"))
        if not re.match(r"^\d{4}-\d{2}-\d{2}$", day):
            return None
        return read_daily(day)
    if kind not in {"weekly", "monthly"}:
        return None
    if report_id:
        stem = str(report_id).strip()
        if not re.match(r"^\d{4}-\d{2}-\d{2}-\d+d$", stem):
            return None
    else:
        day = str(date or now_local(load_config()).strftime("%Y-%m-%d"))
        if not re.match(r"^\d{4}-\d{2}-\d{2}$", day):
            return None
        try:
            count = int(days or (30 if kind == "monthly" else 7))
        except (TypeError, ValueError):
            count = 30 if kind == "monthly" else 7
        stem = f"{day}-{count}d"
    try:
        data = json.loads((WEEKLY_DIR / f"{stem}.json").read_text(encoding="utf-8"))
        return data if isinstance(data, dict) else None
    except (OSError, ValueError):
        return None


def generate_report(cfg: dict, payload: dict) -> dict:
    kind = str(payload.get("type") or payload.get("kind") or "daily").strip().lower()
    date = str(payload.get("date") or "").strip() or None
    if kind == "daily":
        with run_guard():
            data = summarize_day(date, cfg, collect_first=False)
        return {"ok": True, "type": "daily", "report": data}
    if kind == "weekly":
        days = 7
    elif kind == "monthly":
        days = 30
    else:
        raise ValueError("不支持的报告类型")
    with run_guard():
        report = weekly_review(cfg, days, end_date=date)
    return {"ok": True, "type": kind, "report": report}


# --------------------------------------------------- personalization / privacy
def personalization_payload(cfg: dict) -> dict:
    return personalize.personalization_payload(cfg)


def save_personalization_payload(payload: dict) -> dict:
    return personalize.save_personalization(payload)


def privacy_payload(cfg: dict) -> dict:
    return personalize.privacy_payload(cfg)


def save_privacy_payload(payload: dict) -> dict:
    return personalize.save_privacy(payload)


def categories_payload(cfg: dict) -> dict:
    return personalize.categories_payload(cfg)


def save_categories_payload(payload) -> dict:
    return personalize.save_categories(payload)


def _decode_backup_file(value) -> bytes:
    """前端把选中的 .dmbackup 读成 base64/dataURL 传上来；这里只解码，不信任内容。"""
    text = str(value or "").strip()
    if text.startswith("data:") and "," in text:
        text = text.split(",", 1)[1]
    if not text:
        raise ValueError("还没有选择备份文件")
    try:
        return base64.b64decode(text.encode("ascii"), validate=False)
    except Exception:  # noqa: BLE001
        raise ValueError("备份文件读取失败，换一个文件试试") from None


# -------------------------------------------------------------------- server
class Handler(BaseHTTPRequestHandler):
    server_version = "DailyMind/1.0"

    def _json(self, code: int, data) -> None:
        body = json.dumps(data, ensure_ascii=False).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _bytes(self, code: int, data: bytes, headers: dict | None = None) -> None:
        body = bytes(data)
        self.send_response(code)
        self.send_header("Content-Type", "application/octet-stream")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        for key, value in (headers or {}).items():
            self.send_header(str(key), str(value))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, fmt, *args):  # noqa: A003
        # 只记录方法、路径与状态，不记录 query（搜索词等用户内容）与任何凭据。
        try:
            line = fmt % args
        except Exception:  # noqa: BLE001
            line = str(fmt)
        line = line.split("?", 1)[0]
        log("http " + _redact_text(line))

    def _authorized(self) -> bool:
        # 只允许本机访问（校验 Host）。
        host = (self.headers.get("Host") or "").split(":")[0].strip().lower()
        if host and host not in ("127.0.0.1", "localhost"):
            return False
        if not _RUNTIME_TOKEN:
            return True  # 插件模式 / 测试没有 token，不校验
        url_path = self.path.split("?", 1)[0]
        if url_path == "/app" or url_path.startswith("/app/"):
            # 静态页面与资源不含敏感数据，允许本机无 token 加载；
            # API 请求仍要 token。
            return True
        token = (self.headers.get("X-DailyMind-Token") or "").strip()
        if not token:
            auth = (self.headers.get("Authorization") or "").strip()
            if auth.startswith("Bearer "):
                token = auth[7:].strip()
        if not token:
            from urllib.parse import parse_qs, urlparse

            token = (parse_qs(urlparse(self.path).query).get("t") or [""])[0]
        return token == _RUNTIME_TOKEN

    def _serve_static(self, url_path: str) -> None:
        import mimetypes

        rel = url_path[len("/app/") :] if url_path.startswith("/app/") else ""
        if not rel or rel.endswith("/"):
            rel += "index.html"
        target = (APP_DIR / rel).resolve()
        try:
            target.relative_to(APP_DIR.resolve())
        except ValueError:
            self._json(404, {"error": "没有这个文件"})
            return
        if not target.is_file():
            self._json(404, {"error": "没有这个文件"})
            return
        ctype = mimetypes.guess_type(str(target))[0] or "application/octet-stream"
        if target.suffix == ".js":
            ctype = "text/javascript; charset=utf-8"
        elif target.suffix == ".html":
            ctype = "text/html; charset=utf-8"
        elif target.suffix == ".css":
            ctype = "text/css; charset=utf-8"
        elif target.suffix in {".json", ".webmanifest"}:
            ctype = "application/json; charset=utf-8"
        try:
            body = target.read_bytes()
        except OSError:
            self._json(404, {"error": "没有这个文件"})
            return
        self.send_response(200)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):  # noqa: N802
        from urllib.parse import parse_qs, urlparse

        url = urlparse(self.path)
        if not self._authorized():
            self._json(403, {"error": "没有访问权限"})
            return
        q = parse_qs(url.query)
        cfg = load_config()
        try:
            if url.path in ("/", "/app"):
                self.send_response(302)
                self.send_header("Location", "/app/")
                self.end_headers()
                return
            if url.path.startswith("/app/"):
                self._serve_static(url.path)
                return
            if url.path == "/health":
                self._json(200, {"ok": True, "app": "daily-mind"})
            elif url.path == "/status":
                st = load_status()
                pid = None
                try:
                    pid = int(PID_PATH.read_text().strip())
                except (OSError, ValueError):
                    pass
                st["daemonPid"] = pid
                st["daemonAlive"] = bool(pid and _pid_alive(pid))
                self._json(200, st)
            elif url.path == "/today":
                day = (q.get("date") or [None])[0]
                self._json(200, today_payload(cfg, day))
            elif url.path == "/model":
                self._json(200, model_public_config(cfg))
            elif url.path == "/daily":
                data = read_daily((q.get("date") or [None])[0])
                self._json(200 if data else 404, data or {"error": "还没有这一天的总结"})
            elif url.path == "/reports":
                self._json(200, list_reports())
            elif url.path == "/report":
                kind = (q.get("type") or [None])[0]
                date = (q.get("date") or [None])[0]
                report_id = (q.get("id") or [None])[0]
                days = (q.get("days") or [None])[0]
                data = read_report(kind, date, report_id, days)
                self._json(200 if data else 404, data or {"error": "没有找到这份报告"})
            elif url.path == "/inbox":
                limit = (q.get("limit") or ["50"])[0]
                offset = (q.get("offset") or ["0"])[0]
                term = (q.get("q") or [""])[0]
                source = (q.get("source") or [""])[0]
                include_legacy = str((q.get("includeLegacy") or ["0"])[0]).lower() in {
                    "1",
                    "true",
                    "yes",
                }
                want = str((q.get("want") or ["0"])[0]).lower() in {"1", "true", "yes"}
                self._json(
                    200,
                    inbox_payload(cfg, term, source, limit, offset, include_legacy, want),
                )
            elif url.path == "/search":
                term = (q.get("q") or [""])[0]
                source = (q.get("source") or [""])[0]
                include_legacy = str((q.get("includeLegacy") or ["0"])[0]).lower() in {
                    "1",
                    "true",
                    "yes",
                }
                self._json(200, inbox_payload(cfg, term, source, 100, 0, include_legacy))
            elif url.path == "/actions":
                self._json(200, read_actions())
            elif url.path == "/action-items":
                try:
                    days = int((q.get("days") or ["14"])[0])
                except ValueError:
                    days = 14
                self._json(200, {"todos": todos_payload(cfg, days), "review": review_queue(cfg)})
            elif url.path == "/thinking":
                item_id = (q.get("itemId") or [""])[0]
                if not item_id:
                    self._json(400, {"error": "缺少 itemId"})
                else:
                    self._json(
                        200,
                        {"item": find_item(item_id), "session": load_thinking(item_id)},
                    )
            elif url.path == "/learning":
                self._json(200, learning_payload(cfg))
            elif url.path == "/plan":
                plan_id = (q.get("id") or [""])[0]
                found = next(
                    (p for p in list_plans() if str(p.get("id")) == plan_id), None
                )
                self._json(200 if found else 404, found or {"error": "没有找到这个学习计划"})
            elif url.path == "/sources":
                self._json(200, build_sources_payload())
            elif url.path == "/tutorial":
                source = (q.get("source") or [""])[0]
                payload = tutorial_payload(source)
                self._json(200 if payload.get("ok") else 404, payload)
            elif url.path == "/link/settings":
                self._json(200, link_settings_payload())
            elif url.path == "/dedao/settings":
                self._json(200, dedao_settings_payload(cfg))
            elif url.path == "/source-logs":
                import agent_tools as agent_tools_mod

                source = (q.get("source") or [""])[0]
                try:
                    limit = int((q.get("limit") or ["20"])[0])
                except (TypeError, ValueError):
                    limit = 20
                lines = agent_tools_mod.read_source_logs(source, limit)
                self._json(200, {"ok": True, "source": source, "lines": lines})
            elif url.path == "/agent/capability":
                import agent

                self._json(200, agent.get_capability(cfg))
            elif url.path == "/agent/conversations":
                import agent

                self._json(200, {"ok": True, "conversations": agent.list_conversations(cfg)})
            elif url.path == "/agent/conversation":
                import agent

                cid = (q.get("id") or [""])[0]
                try:
                    conv = agent.get_conversation(cfg, cid)
                except ValueError as exc:
                    self._json(404, {"error": str(exc)})
                    return
                self._json(200, {"ok": True, "conversation": conv})
            elif url.path == "/agent/logs":
                import agent

                try:
                    limit = int((q.get("limit") or ["50"])[0])
                except (TypeError, ValueError):
                    limit = 50
                self._json(200, {"ok": True, "logs": agent.list_logs(cfg, limit)})
            elif url.path == "/personalization":
                self._json(200, personalize.personalization_payload(cfg))
            elif url.path == "/privacy":
                self._json(200, personalize.privacy_payload(cfg))
            elif url.path == "/categories":
                self._json(200, personalize.categories_payload(cfg))
            elif url.path == "/data/stats":
                self._json(200, backup_mod.data_stats())
            elif url.path == "/backup/snapshots":
                self._json(
                    200,
                    {
                        "ok": True,
                        "snapshots": backup_mod.list_snapshots(),
                        "backup": backup_mod.data_stats().get("backup", {}),
                    },
                )
            else:
                self._json(404, {"error": "没有这个接口"})
        except backup_mod.BackupError as exc:
            self._json(400, {"error": exc.message, "errorKind": exc.kind})
        except Exception as exc:  # noqa: BLE001
            log(traceback.format_exc())
            self._json(500, {"error": "本地后台出了点问题，请稍后再试"})

    def do_POST(self):  # noqa: N802
        from urllib.parse import urlparse

        url = urlparse(self.path)
        if not self._authorized():
            self._json(403, {"error": "没有访问权限"})
            return
        cfg = load_config()
        # 需要把用户内容发给模型的接口：先检查 AI 是否开启、是否已确认数据使用范围。
        if url.path in {
            "/summarize",
            "/weekly",
            "/report/generate",
            "/ask",
            "/item/summarize",
            "/think",
            "/plan/generate",
            "/agent/chat",
            "/agent/confirm",
        }:
            gate = personalize.ai_gate(cfg)
            if gate:
                self._json(403, gate)
                return
        try:
            length = int(self.headers.get("Content-Length") or 0)
            if length > 96 * 1024 * 1024:
                self._json(413, {"error": "上传的内容太大了，无法处理"})
                return
            raw = self.rfile.read(length) if length else b"{}"
            try:
                body = json.loads(raw.decode("utf-8") or "{}")
            except ValueError:
                body = {}
            if not isinstance(body, dict):
                body = {}
            if url.path == "/ingest":
                item = normalize_item(body, cfg)
                added = append_items([item], cfg)
                self._json(200, {"ok": True, "added": added, "item": item if added else None})
            elif url.path == "/model":
                self._json(200, {"ok": True, "model": save_model_config(body)})
            elif url.path == "/model/list":
                self._json(200, list_model_options(cfg, body))
            elif url.path == "/model/test":
                result = test_model_config(cfg)
                if result.get("ok"):
                    try:
                        import agent

                        cap = agent.capability_check(cfg)
                        result["toolsSupported"] = cap.get("supported")
                    except Exception:  # noqa: BLE001
                        result["toolsSupported"] = "unknown"
                self._json(200, result)
            elif url.path == "/collect":
                only = body.get("only")
                with run_guard():
                    results = collect_all(cfg, force=True, only=only)
                    summarized = None
                    if personalize.ai_gate(cfg) is None:
                        try:
                            summarized = summarize_new_conversations(cfg, cap=3)
                        except Exception as exc:  # noqa: BLE001
                            log(f"auto summarize after collect failed: {traceback.format_exc()}")
                            summarized = {"ok": False, "error": "自动总结失败，记录已保存"}
                    self._json(
                        200,
                        {"ok": True, "results": results, "summarized": summarized},
                    )
            elif url.path == "/summarize":
                day = body.get("date")
                collect_first = bool(body.get("collect", True))
                with run_guard():
                    data = summarize_day(day, cfg, collect_first=collect_first)
                self._json(200, {"ok": True, "daily": data})
            elif url.path == "/import/preview":
                source = str(body.get("source") or "deepseek")
                text = str(body.get("text") or "")
                zip_b64 = str(body.get("zip") or "")
                self._json(200, import_preview(text, source, cfg, zip_b64))
            elif url.path == "/import/commit":
                items = body.get("items")
                result = import_commit(items if isinstance(items, list) else [], cfg)
                self._json(200, result)
            elif url.path == "/link/fetch":
                self._json(200, fetch_link(str(body.get("url") or ""), cfg))
            elif url.path == "/link/settings":
                self._json(200, save_link_settings(body))
            elif url.path == "/source/check":
                self._json(200, check_source_environment(body, cfg))
            elif url.path == "/dedao/settings":
                self._json(200, save_dedao_settings(body))
            elif url.path == "/dedao/test":
                self._json(200, test_dedao_settings(cfg))
            elif url.path == "/link/import":
                summarize = body.get("summarize")
                if isinstance(summarize, str):
                    summarize = summarize.strip().lower() in {"1", "true", "yes", "on"}
                self._json(
                    200,
                    import_link(cfg, str(body.get("url") or ""), summarize=bool(summarize)),
                )
            elif url.path == "/weekly":
                days = int(body.get("days", 7))
                with run_guard():
                    report = weekly_review(cfg, days)
                self._json(200, {"ok": True, "report": report})
            elif url.path == "/report/generate":
                self._json(200, generate_report(cfg, body))
            elif url.path == "/ask":
                question = str(body.get("question") or "")
                day = body.get("date")
                result = ask_today(cfg, question, day)
                self._json(200, result)
            elif url.path == "/action":
                result = apply_action(
                    cfg,
                    str(body.get("key") or ""),
                    str(body.get("action") or ""),
                    body.get("days", 3),
                    body,
                )
                self._json(200, {**result, "review": review_queue(cfg)})
            elif url.path == "/item/summarize":
                self._json(
                    200,
                    summarize_item(
                        cfg,
                        str(body.get("itemId") or ""),
                        force=bool(body.get("force")),
                    ),
                )
            elif url.path == "/item/update":
                self._json(
                    200,
                    update_item_inbox(cfg, str(body.get("id") or ""), body),
                )
            elif url.path == "/item/delete":
                self._json(200, delete_item_inbox(cfg, str(body.get("id") or "")))
            elif url.path == "/item/want":
                self._json(
                    200,
                    set_item_want(cfg, str(body.get("id") or ""), bool(body.get("want"))),
                )
            elif url.path == "/sources/save":
                self._json(200, save_source_payload(body))
            elif url.path == "/sources/delete":
                self._json(200, delete_source_payload(body))
            elif url.path == "/sources/summary-time":
                self._json(
                    200,
                    save_summary_time(
                        str(body.get("summaryTime") or "") if isinstance(body, dict) else ""
                    ),
                )
            elif url.path == "/think":
                result = think_item(
                    cfg,
                    str(body.get("itemId") or ""),
                    str(body.get("mode") or "followup"),
                    str(body.get("text") or ""),
                )
                self._json(200, result)
            elif url.path == "/topic":
                self._json(200, update_topics(cfg, body))
            elif url.path == "/plan/generate":
                self._json(200, generate_plan(cfg, body))
            elif url.path == "/plan/save":
                self._json(200, {"ok": True, "plan": save_plan(cfg, body)})
            elif url.path == "/plan/update":
                self._json(200, {"ok": True, "plan": update_plan(cfg, body)})
            elif url.path == "/plan/delete":
                self._json(200, delete_plan(cfg, body))
            elif url.path == "/agent/chat":
                import agent

                result = agent.chat(
                    cfg,
                    str(body.get("message") or ""),
                    body.get("conversationId"),
                    mode=str(body.get("mode") or "qa"),
                    page=str(body.get("page") or ""),
                    page_item_id=str(body.get("pageItemId") or ""),
                )
                self._json(200, result)
            elif url.path == "/agent/confirm":
                import agent

                approve = body.get("approve")
                if isinstance(approve, str):
                    approve = approve.strip().lower() in {"1", "true", "yes", "on"}
                result = agent.confirm(
                    cfg,
                    str(body.get("pendingId") or ""),
                    bool(approve),
                )
                self._json(200, result)
            elif url.path == "/agent/cancel":
                import agent

                result = agent.cancel(
                    cfg,
                    conversation_id=str(body.get("conversationId") or ""),
                    pending_id=str(body.get("pendingId") or ""),
                )
                self._json(200, result)
            elif url.path == "/agent/capability/check":
                import agent

                self._json(200, agent.capability_check(cfg))
            elif url.path == "/agent/conversation/delete":
                import agent

                clear_all = body.get("all")
                if isinstance(clear_all, str):
                    clear_all = clear_all.strip().lower() in {"1", "true", "yes", "on"}
                result = agent.delete_conversation(
                    cfg,
                    str(body.get("id") or ""),
                    clear_all=bool(clear_all),
                )
                self._json(200, result)
            elif url.path == "/personalization":
                self._json(200, personalize.save_personalization(body))
            elif url.path == "/privacy":
                self._json(200, personalize.save_privacy(body))
            elif url.path == "/categories":
                self._json(200, personalize.save_categories(body.get("categories")))
            elif url.path == "/data/clear":
                self._json(200, backup_mod.clear_all_user_data(bool(body.get("confirm"))))
            elif url.path == "/backup/export":
                password = str(body.get("password") or "")
                include_settings = bool(body.get("includeSettings", True))
                allow_unencrypted = bool(body.get("allowUnencrypted"))
                blob = backup_mod.create_backup(
                    password=password,
                    include_settings=include_settings,
                    allow_unencrypted=allow_unencrypted,
                )
                counts = backup_mod._counts_from_files(
                    backup_mod._collect_files(include_settings)
                )
                stamp = now_local(cfg).strftime("%Y%m%d-%H%M")
                self._bytes(
                    200,
                    blob,
                    {
                        "Content-Disposition": f'attachment; filename="dailymind-{stamp}.dmbackup"',
                        "X-Backup-Format": backup_mod.FORMAT,
                        "X-Backup-Sha256": hashlib.sha256(blob).hexdigest(),
                        "X-Backup-Size": str(len(blob)),
                        "X-Backup-Encrypted": "1" if password else "0",
                        "X-Backup-Counts": json.dumps(counts, ensure_ascii=True, separators=(",", ":")),
                    },
                )
            elif url.path == "/backup/preview":
                blob = _decode_backup_file(body.get("file"))
                self._json(
                    200,
                    backup_mod.preview_backup(blob, str(body.get("password") or "")),
                )
            elif url.path == "/backup/restore":
                blob = _decode_backup_file(body.get("file"))
                self._json(
                    200,
                    backup_mod.restore_backup(
                        blob,
                        str(body.get("password") or ""),
                        mode=str(body.get("mode") or "merge"),
                        include_settings=bool(body.get("includeSettings")),
                    ),
                )
            elif url.path == "/backup/undo":
                self._json(200, backup_mod.undo_last_restore())
            elif url.path == "/backup/snapshot":
                snapshot = backup_mod.create_snapshot("manual")
                self._json(
                    200,
                    {
                        "ok": True,
                        "snapshot": snapshot,
                        "snapshots": backup_mod.list_snapshots(),
                    },
                )
            elif url.path == "/backup/snapshot/restore":
                self._json(200, backup_mod.restore_snapshot(str(body.get("id") or "")))
            elif url.path == "/backup/snapshot/delete":
                self._json(200, backup_mod.delete_snapshot(str(body.get("id") or "")))
            else:
                self._json(404, {"error": "没有这个接口"})
        except backup_mod.BackupError as exc:
            self._json(400, {"error": exc.message, "errorKind": exc.kind})
        except ValueError as exc:
            self._json(400, {"error": str(exc)})
        except Exception as exc:  # noqa: BLE001
            log(traceback.format_exc())
            self._json(500, {"error": "本地后台出了点问题，请稍后再试"})


def _pid_alive(pid: int) -> bool:
    try:
        os.kill(pid, 0)
        return True
    except OSError:
        return False


def run_server(port: int) -> None:
    ensure_dirs()
    try:
        backup_mod.recover_interrupted()
    except Exception:  # noqa: BLE001
        log("recover interrupted restore failed")
    server = ThreadingHTTPServer(("127.0.0.1", port), Handler)
    log(f"server listening on 127.0.0.1:{port}")
    server.serve_forever()


def start_server(port: int) -> ThreadingHTTPServer:
    """启动 HTTP 服务（后台线程），立即返回；供 embedded.start 使用。"""
    ensure_dirs()
    try:
        backup_mod.recover_interrupted()
    except Exception:  # noqa: BLE001
        log("recover interrupted restore failed")
    server = ThreadingHTTPServer(("127.0.0.1", port), Handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    log(f"server listening on 127.0.0.1:{port}")
    return server


def _already_running() -> bool:
    try:
        pid = int(PID_PATH.read_text().strip())
        if _pid_alive(pid):
            return True
    except (OSError, ValueError):
        pass
    return False


def tick_once() -> dict:
    """执行一轮定时任务：采集到期来源 + 到点日报。供 daemon 与 embedded.tick 复用。"""
    with run_guard():
        cfg = load_config()
        status = load_status()
        now = now_local(cfg)
        status["heartbeatAt"] = iso(now)
        save_status(status)
        if cfg.get("enabled", True):
            # 每个来源按自己的调度到期；不再只在中午一起采集。
            collect_all(cfg, now=now)
            # 只有用户确认过数据发给模型且 AI 开启时，才自动调用模型整理；
            # 关闭 AI 或还没确认时仍然照常采集，但不会把内容发给模型。
            if personalize.ai_gate(cfg) is None:
                try:
                    summarize_new_conversations(cfg, cap=3)
                except Exception:  # noqa: BLE001
                    log(f"tick auto summarize failed:\n{traceback.format_exc()}")
                now = now_local(cfg)
                hour, minute = parse_hhmm(cfg.get("summaryTime"), "12:00")
                due_at = now.replace(hour=hour, minute=minute, second=0, microsecond=0)
                day = now.strftime("%Y-%m-%d")
                if now >= due_at:
                    data = read_daily(day)
                    generated = (
                        parse_datetime(str(data.get("generatedAt") or ""), now.tzinfo)
                        if isinstance(data, dict)
                        else None
                    )
                    if data is None or generated is None or generated < due_at:
                        log(f"tick: scheduled summary for {day}")
                        summarize_day(day, cfg, collect_first=False)
        # 每天一份本地自动快照（只在本机；失败不影响主流程）。
        # 独立版数据在私有目录，自动快照放私有目录；插件版共享目录不做自动快照，避免多写文件。
        if STANDALONE:
            backup_mod.auto_snapshot_if_due()
    return {"ok": True}


def run_daemon(port: int) -> None:
    ensure_dirs()
    if _already_running():
        return
    PID_PATH.write_text(str(os.getpid()), encoding="utf-8")
    server = ThreadingHTTPServer(("127.0.0.1", port), Handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    log(f"daemon started pid={os.getpid()} port={port}")
    while True:
        try:
            tick_once()
        except Exception:  # noqa: BLE001
            log(traceback.format_exc())
        time.sleep(20)


# ---------------------------------------------------------------------- main
def main() -> int:
    parser = argparse.ArgumentParser(description="今日大脑")
    sub = parser.add_subparsers(dest="command")
    sub.add_parser("init", help="创建默认配置")
    p_collect = sub.add_parser("collect", help="立即导入所有来源")
    p_collect.add_argument("--only", nargs="*")
    p_sum = sub.add_parser("summarize", help="生成某天的日报")
    p_sum.add_argument("--date")
    p_sum.add_argument("--no-collect", action="store_true")
    p_sum.add_argument("--force", action="store_true")
    p_week = sub.add_parser("weekly", help="生成周报/月报（按最近 N 天聚合）")
    p_week.add_argument("--days", type=int, default=7)
    p_ask = sub.add_parser("ask", help="基于今天的日报回答问题（从标准输入读 JSON）")
    p_ask.add_argument("--date")
    p_srv = sub.add_parser("serve", help="只启动 HTTP 服务")
    p_srv.add_argument("--port", type=int, default=8790)
    p_dae = sub.add_parser("daemon", help="后台服务 + 每日 12 点定时")
    p_dae.add_argument("--port", type=int, default=8790)
    p_ing = sub.add_parser("ingest", help="从标准输入读取一条 JSON 记录")
    p_ing.add_argument("--source", default="manual")
    p_ing.add_argument("--kind", default="note")
    p_ing.add_argument("--title", default="")
    p_ing.add_argument("--url", default="")
    sub.add_parser("status", help="显示状态")
    sub.add_parser("sources", help="输出导入来源、调度与可用适配器（JSON）")
    sub.add_parser("source-save", help="从标准输入保存一个导入来源（JSON）")
    sub.add_parser("source-delete", help="从标准输入删除一个导入来源（JSON）")
    sub.add_parser("set-summary-time", help="从标准输入设置每日总结时间（JSON）")
    args = parser.parse_args()
    cfg = load_config()
    if args.command == "init":
        print(init_config())
    elif args.command == "collect":
        with run_guard():
            print(json.dumps(collect_all(cfg, force=True, only=args.only), ensure_ascii=False, indent=2))
    elif args.command == "summarize":
        with run_guard():
            data = summarize_day(args.date, cfg, collect_first=not args.no_collect)
            print(json.dumps(data, ensure_ascii=False, indent=2))
    elif args.command == "weekly":
        with run_guard():
            report = weekly_review(cfg, args.days)
        print(json.dumps(report, ensure_ascii=False, indent=2))
    elif args.command == "ask":
        try:
            payload = json.loads(sys.stdin.read() or "{}")
            question = payload.get("question") if isinstance(payload, dict) else ""
            result = ask_today(cfg, str(question or ""), args.date)
            print(json.dumps(result, ensure_ascii=False))
        except Exception as exc:  # noqa: BLE001
            print(str(exc), file=sys.stderr)
            return 1
    elif args.command == "serve":
        run_server(args.port)
    elif args.command == "daemon":
        run_daemon(args.port)
    elif args.command == "ingest":
        text = sys.stdin.read()
        item = normalize_item(
            {
                "source": args.source,
                "kind": args.kind,
                "title": args.title,
                "url": args.url,
                "text": text,
            },
            cfg,
        )
        added = append_items([item], cfg)
        print(json.dumps({"added": added, "item": item if added else None}, ensure_ascii=False))
    elif args.command == "status":
        status = load_status()
        status["inboxCount"] = len(load_inbox())
        print(json.dumps(status, ensure_ascii=False, indent=2))
    elif args.command == "sources":
        print(json.dumps(build_sources_payload(), ensure_ascii=False))
    elif args.command in {"source-save", "source-delete", "set-summary-time"}:
        try:
            payload = json.loads(sys.stdin.read() or "{}")
            if args.command == "source-save":
                result = save_source_payload(payload)
            elif args.command == "source-delete":
                result = delete_source_payload(payload)
            else:
                result = save_summary_time(payload.get("summaryTime") if isinstance(payload, dict) else "")
            print(json.dumps(result, ensure_ascii=False))
        except Exception as exc:  # noqa: BLE001
            print(str(exc), file=sys.stderr)
            return 1
    else:
        parser.print_help()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
