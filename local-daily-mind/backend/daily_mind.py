#!/usr/bin/env python3
"""每日大脑：收集每天在 AI / 笔记 / 视频里的内容，按中午 12 点生成分类总结。

数据目录默认 /sdcard/Download/DSH-Go/DailyMind，可用 DAILY_MIND_DIR 覆盖。
适配器位于 adapters/ 下，每个模块提供 NAME 与 collect(settings, since, until)。
"""

from __future__ import annotations

import argparse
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
from datetime import datetime, timedelta
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from zoneinfo import ZoneInfo

BASE_DIR = Path(os.environ.get("DAILY_MIND_DIR", "/sdcard/Download/DSH-Go/DailyMind"))
CONFIG_PATH = BASE_DIR / "config.json"
INBOX_PATH = BASE_DIR / "inbox.jsonl"
DAILY_DIR = BASE_DIR / "daily"
STATUS_PATH = BASE_DIR / "status.json"
LOG_PATH = BASE_DIR / "run.log"
PID_PATH = BASE_DIR / "daemon.pid"
# /sdcard 的 FUSE 文件系统不支持 flock，锁放在 /tmp。
LOCK_PATH = Path("/tmp/daily_mind_inbox.lock")
RUN_LOCK_PATH = Path("/tmp/daily_mind_run.lock")

_RUN_THREAD_LOCK = threading.RLock()

DEFAULT_CONFIG = {
    "enabled": True,
    "timezone": "Asia/Shanghai",
    "summaryTime": "12:00",
    "windowMode": "rolling24h",
    "model": {
        "baseUrl": "https://api.deepseek.com/v1",
        "name": "deepseek-flash",
        "auth": "dsh-account",
        "disableThinking": True,
        "maxTokens": 2000,
        "temperature": 0.3,
    },
    "categories": [
        {"key": "ideas", "title": "灵感想法", "hint": "自己冒出来的想法、点子、想做的事"},
        {"key": "questions", "title": "提问待查", "hint": "在其他 AI 上问过、值得留下结论的问题"},
        {"key": "videos", "title": "视频收获", "hint": "抖音等短视频里学到的 AI 知识或观点"},
        {"key": "actions", "title": "看完想做", "hint": "看完之后明确想动手尝试的事"},
        {"key": "later", "title": "以后再看", "hint": "暂时用不上、以后可能回看的资料"},
    ],
    "sources": {
        "dsh": {"enabled": True, "intervalHours": 24},
        "dedao": {"enabled": True, "intervalHours": 24},
        "deepseek": {"enabled": False, "intervalHours": 24},
        "grok": {"enabled": False, "intervalHours": 72},
        "douyin": {"enabled": False, "intervalHours": 24},
    },
    "maxItemsPerSummary": 80,
    "maxCharsPerItem": 1500,
}


# ----------------------------------------------------------------- helpers
def now_local(cfg: dict) -> datetime:
    return datetime.now(ZoneInfo(cfg.get("timezone", "Asia/Shanghai")))


def iso(dt: datetime) -> str:
    return dt.isoformat(timespec="seconds")


def ensure_dirs() -> None:
    BASE_DIR.mkdir(parents=True, exist_ok=True)
    DAILY_DIR.mkdir(parents=True, exist_ok=True)


def log(message: str) -> None:
    try:
        ensure_dirs()
        with open(LOG_PATH, "a", encoding="utf-8") as f:
            f.write(f"[{datetime.now().isoformat(timespec='seconds')}] {message}\n")
    except OSError:
        pass


def deep_merge(base: dict, override: dict) -> dict:
    out = dict(base)
    for key, value in (override or {}).items():
        if isinstance(value, dict) and isinstance(out.get(key), dict):
            out[key] = deep_merge(out[key], value)
        else:
            out[key] = value
    return out


def load_config() -> dict:
    ensure_dirs()
    try:
        data = json.loads(CONFIG_PATH.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        data = {}
    if not isinstance(data, dict):
        data = {}
    cfg = deep_merge(DEFAULT_CONFIG, data)
    # sources 是用户配置：文件里一旦出现就只保留文件里的实例，删除/停用的来源
    # 不能因为默认值又自动冒出来。
    if isinstance(data.get("sources"), dict):
        cfg["sources"] = {
            str(name): (dict(value) if isinstance(value, dict) else {})
            for name, value in data["sources"].items()
        }
    else:
        cfg["sources"] = {name: dict(value) for name, value in DEFAULT_CONFIG["sources"].items()}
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
        json.dumps(DEFAULT_CONFIG, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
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
    title = str(item.get("title") or "").strip()
    text = str(item.get("text") or "").strip()
    if not title:
        title = (text[:40] + "…") if len(text) > 40 else (text or "未命名记录")
    captured = iso(now_local(cfg))
    created = str(item.get("createdAt") or captured)
    uid = str(item.get("id") or make_id(source, item.get("url") or "", text or title))
    return {
        "id": uid,
        "source": source,
        "kind": str(item.get("kind") or "note"),
        "title": title[:200],
        "text": text[:8000],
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
                if len(item.get("text") or "") > len(existing[item["id"]].get("text") or ""):
                    existing[item["id"]] = item
                    updated = True
                continue
            existing[item["id"]] = item
            new_items.append(item)
        if new_items or updated:
            with open(INBOX_PATH, "w", encoding="utf-8") as f:
                for item in existing.values():
                    f.write(json.dumps(item, ensure_ascii=False) + "\n")
        return len(new_items)
    finally:
        fh.close()


def parse_datetime(value: str, tz) -> datetime | None:
    try:
        dt = datetime.fromisoformat(str(value).replace("Z", "+00:00"))
    except ValueError:
        return None
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=tz)
    return dt.astimezone(tz)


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


def validate_hhmm(text) -> tuple[int, int]:
    match = re.match(r"^(\d{1,2}):(\d{2})$", str(text or "").strip())
    if not match:
        raise ValueError("采集时刻要写成 HH:MM，例如 08:00")
    hour, minute = int(match.group(1)), int(match.group(2))
    if not (0 <= hour < 24 and 0 <= minute < 60):
        raise ValueError("采集时刻不在有效范围内")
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


def adapter_catalog() -> list[dict]:
    root = Path(__file__).resolve().parent / "adapters"
    catalog = []
    preference = ["dsh", "dedao", "deepseek", "grok", "douyin"]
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
        catalog.append(
            {
                "type": name,
                "title": title,
                "description": str(meta.get("description") or ""),
                "defaultName": str(meta.get("defaultName") or title),
                "defaultIntervalHours": float(meta.get("defaultIntervalHours") or 24),
                "needsVpn": bool(meta.get("needsVpn")),
                "fields": fields,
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
    }


def build_sources_payload(now: datetime | None = None) -> dict:
    cfg = load_config()
    status = load_status()
    now = now or now_local(cfg)
    catalog = adapter_catalog()
    by_type = {item["type"]: item for item in catalog}
    collected = status.get("collected") if isinstance(status.get("collected"), dict) else {}
    sources = []
    for source_id, source_cfg in (cfg.get("sources") or {}).items():
        if not isinstance(source_cfg, dict):
            continue
        source_type = str(source_cfg.get("type") or source_id)
        meta = by_type.get(source_type) or source_meta(source_type, catalog)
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
            }
        )
    return {
        "ok": True,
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
    catalog = {item["type"]: item for item in adapter_catalog()}
    source_id = str(payload.get("id") or "").strip()
    if source_id:
        if source_id not in raw_sources:
            raise ValueError("这个采集源不存在")
        existing = raw_sources[source_id] if isinstance(raw_sources[source_id], dict) else {}
        source_type = str(existing.get("type") or source_id)
        meta = catalog.get(source_type) or source_meta(source_type, list(catalog.values()))
        source = dict(existing)
        is_new = False
        old_schedule = effective_schedule(source, cfg)
    else:
        source_type = str(payload.get("type") or "").strip()
        if source_type not in catalog:
            raise ValueError("没有这个采集器")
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
        raise ValueError("这个采集源不存在")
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
    try:
        adapter_type = str(source_cfg.get("type") or name)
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
        entry = collect_source(name, source_cfg, cfg, now)
        collected[name] = entry
        results[name] = entry
        log(f"collect {name}: ok={entry['ok']} added={entry['added']} error={entry['error']}")
    status["collected"] = collected
    if results:
        status["lastCollectAt"] = iso(now)
    save_status(status)
    return results


# ------------------------------------------------------------------- summary
def read_dsh_token() -> str:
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


def llm_chat(cfg: dict, messages: list[dict], max_tokens: int | None = None) -> str:
    model = cfg.get("model", {}) or {}
    base = str(model.get("baseUrl") or "").rstrip("/")
    if not base:
        raise RuntimeError("没有配置总结模型地址")
    auth = str(model.get("auth") or "none").strip().lower()
    headers = {"User-Agent": "daily-mind", "Content-Type": "application/json"}
    api_key = str(model.get("apiKey") or "").strip()
    if not api_key and model.get("apiKeyEnv"):
        api_key = os.environ.get(str(model["apiKeyEnv"]), "").strip()
    if auth in {"bearer", "api-key", "apikey"}:
        if not api_key:
            raise RuntimeError("总结模型缺少 API Key")
        headers["Authorization"] = "Bearer " + api_key
    elif auth in {"dsh-account", "dsh_account", "account"}:
        token = read_dsh_token()
        if not token:
            raise RuntimeError("没有找到 DSH 的 DeepSeek 账号令牌")
        headers["x-dsh-auth-token"] = token
    elif auth not in {"none", "local", "auto", ""}:
        raise RuntimeError(f"不支持的模型认证方式：{auth}")
    payload = {
        "model": str(model.get("name") or "deepseek-flash"),
        "messages": messages,
        "max_tokens": int(max_tokens or model.get("maxTokens") or 2000),
        "temperature": float(model.get("temperature") or 0.3),
        "stream": False,
    }
    if bool(model.get("disableThinking", False)):
        payload["thinking"] = {"type": "disabled"}
    req = urllib.request.Request(
        base + "/chat/completions",
        data=json.dumps(payload, ensure_ascii=False).encode("utf-8"),
        headers=headers,
    )
    with urllib.request.urlopen(req, timeout=120) as resp:
        data = json.loads(resp.read().decode("utf-8"))
    content = data["choices"][0]["message"].get("content") or ""
    return str(content).strip()


def summary_window(cfg: dict, day: str) -> tuple[datetime, datetime]:
    tz = ZoneInfo(cfg.get("timezone", "Asia/Shanghai"))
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
        created = parse_datetime(item.get("createdAt", ""), tz)
        if created and start <= created < end:
            selected.append(item)
    selected.sort(key=lambda it: it.get("createdAt", ""))
    limit = int(cfg.get("maxItemsPerSummary") or 80)
    if len(selected) > limit:
        selected = selected[-limit:]
    return selected


def build_prompt(cfg: dict, items: list[dict], day: str) -> list[dict]:
    limit = int(cfg.get("maxCharsPerItem") or 1500)
    lines = []
    for i, item in enumerate(items, 1):
        text = str(item.get("text") or "").strip().replace("\n", " ")
        if len(text) > limit:
            text = text[:limit] + "…"
        url = item.get("url") or ""
        lines.append(
            f"[{i}] 来源:{item.get('source')} 类型:{item.get('kind')} 时间:{item.get('createdAt')}\n"
            f"标题:{item.get('title')}\n内容:{text}\n链接:{url}"
        )
    cats = cfg.get("categories") or []
    cat_text = "\n".join(f"- {c['key']}（{c['title']}）：{c.get('hint', '')}" for c in cats)
    system = (
        "你是用户的每日 AI 记录整理助手。把今天的记录归类、提炼成简短日报。"
        "只输出一个 JSON 对象，不要 Markdown 代码块。"
        "不要编造原文没有的内容；没有内容的分类不要输出。"
        "每个条目的 summary 用一两句中文讲清楚要点，item 编号用 origin 字段标注。"
    )
    user = (
        f"日期：{day}\n\n分类：\n{cat_text}\n\n"
        "请输出如下 JSON：\n"
        '{"summary":"两三句话的今日总览","sections":{"<分类key>":['
        '{"title":"条目名","summary":"要点","origin":[1,2],"action":"可选的下一步"}]},'
        '"todos":["值得马上做的事"],"highlights":["今天最重要的1-3条收获"]}\n\n'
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
    sections: dict[str, list[dict]] = {}
    for item in items:
        key = "questions" if item.get("kind") == "question" else "ideas"
        sections.setdefault(key, []).append(
            {
                "title": item.get("title", "未命名"),
                "summary": str(item.get("text") or "")[:160],
                "origin": [],
                "action": "",
            }
        )
    return {
        "summary": f"今日共收集 {len(items)} 条记录（模型总结失败，已按来源列出）。",
        "sections": sections,
        "todos": [],
        "highlights": [],
    }


def summarize_day(day: str | None, cfg: dict, collect_first: bool = False) -> dict:
    tz = ZoneInfo(cfg.get("timezone", "Asia/Shanghai"))
    day = day or now_local(cfg).strftime("%Y-%m-%d")
    start, end = summary_window(cfg, day)
    if collect_first:
        collect_all(cfg, force=True)
    items = select_items(cfg, start, end)
    data = None
    error = ""
    if items:
        try:
            reply = llm_chat(cfg, build_prompt(cfg, items, day))
            data = parse_json_reply(reply)
            if data is None:
                error = "模型返回不是合法 JSON"
        except Exception as exc:  # noqa: BLE001
            error = f"{type(exc).__name__}: {exc}"
            log(f"summarize {day} failed:\n{traceback.format_exc()}")
    if data is None:
        data = fallback_digest(cfg, items)
    sections_in = data.get("sections") if isinstance(data.get("sections"), dict) else {}
    sections = []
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
    daily = {
        "date": day,
        "window": {"from": iso(start), "to": iso(end)},
        "generatedAt": iso(now_local(cfg)),
        "summary": str(data.get("summary") or ""),
        "highlights": [str(x) for x in (data.get("highlights") or [])][:5],
        "todos": [str(x) for x in (data.get("todos") or [])][:10],
        "sections": sections,
        "itemCount": len(items),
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
        "error": error,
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
    out = [f"# 每日大脑 · {daily['date']}", ""]
    if daily.get("window"):
        out += [f"统计范围：{daily['window']['from']} → {daily['window']['to']}", ""]
    out += [daily.get("summary") or "（暂无总结）", ""]
    if daily.get("highlights"):
        out.append("## 今日亮点")
        out += [f"- {x}" for x in daily["highlights"]]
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

    def log_message(self, fmt, *args):  # noqa: A003
        log("http " + fmt % args)

    def do_GET(self):  # noqa: N802
        from urllib.parse import parse_qs, urlparse

        url = urlparse(self.path)
        q = parse_qs(url.query)
        cfg = load_config()
        try:
            if url.path == "/health":
                self._json(200, {"ok": True})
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
            elif url.path == "/daily":
                data = read_daily((q.get("date") or [None])[0])
                self._json(200 if data else 404, data or {"error": "还没有这一天的总结"})
            elif url.path == "/inbox":
                limit = int((q.get("limit") or ["50"])[0])
                items = load_inbox()
                self._json(200, {"items": items[-limit:][::-1], "total": len(items)})
            elif url.path == "/search":
                term = (q.get("q") or [""])[0].strip().lower()
                items = [
                    it
                    for it in load_inbox()
                    if term
                    and (
                        term in str(it.get("title", "")).lower()
                        or term in str(it.get("text", "")).lower()
                    )
                ]
                self._json(200, {"items": items[::-1][:100], "total": len(items)})
            elif url.path == "/sources":
                self._json(200, build_sources_payload())
            else:
                self._json(404, {"error": "没有这个接口"})
        except Exception as exc:  # noqa: BLE001
            log(traceback.format_exc())
            self._json(500, {"error": str(exc)})

    def do_POST(self):  # noqa: N802
        from urllib.parse import urlparse

        url = urlparse(self.path)
        cfg = load_config()
        try:
            length = int(self.headers.get("Content-Length") or 0)
            raw = self.rfile.read(length) if length else b"{}"
            try:
                body = json.loads(raw.decode("utf-8") or "{}")
            except ValueError:
                body = {}
            if url.path == "/ingest":
                item = normalize_item(body if isinstance(body, dict) else {}, cfg)
                added = append_items([item], cfg)
                self._json(200, {"ok": True, "added": added, "item": item if added else None})
            elif url.path == "/collect":
                only = body.get("only") if isinstance(body, dict) else None
                with run_guard():
                    self._json(200, {"ok": True, "results": collect_all(cfg, force=True, only=only)})
            elif url.path == "/summarize":
                day = body.get("date") if isinstance(body, dict) else None
                collect_first = bool(body.get("collect", True)) if isinstance(body, dict) else True
                with run_guard():
                    data = summarize_day(day, cfg, collect_first=collect_first)
                self._json(200, {"ok": True, "daily": data})
            else:
                self._json(404, {"error": "没有这个接口"})
        except Exception as exc:  # noqa: BLE001
            log(traceback.format_exc())
            self._json(500, {"error": str(exc)})


def _pid_alive(pid: int) -> bool:
    try:
        os.kill(pid, 0)
        return True
    except OSError:
        return False


def run_server(port: int) -> None:
    ensure_dirs()
    server = ThreadingHTTPServer(("127.0.0.1", port), Handler)
    log(f"server listening on 127.0.0.1:{port}")
    server.serve_forever()


def _already_running() -> bool:
    try:
        pid = int(PID_PATH.read_text().strip())
        if _pid_alive(pid):
            return True
    except (OSError, ValueError):
        pass
    return False


def run_daemon(port: int) -> None:
    ensure_dirs()
    if _already_running():
        return
    PID_PATH.write_text(str(os.getpid()), encoding="utf-8")
    server = ThreadingHTTPServer(("127.0.0.1", port), Handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    log(f"daemon started pid={os.getpid()} port={port}")
    last_summary_date = ""
    while True:
        try:
            with run_guard():
                cfg = load_config()
                status = load_status()
                now = now_local(cfg)
                status["heartbeatAt"] = iso(now)
                save_status(status)
                if cfg.get("enabled", True):
                    # 每个来源按照自己的调度到期；不再只在中午一起采集。
                    collect_all(cfg, now=now)
                    now = now_local(cfg)
                    hour, minute = parse_hhmm(cfg.get("summaryTime"), "12:00")
                    due_at = now.replace(hour=hour, minute=minute, second=0, microsecond=0)
                    day = now.strftime("%Y-%m-%d")
                    if now >= due_at and last_summary_date != day:
                        last_summary_date = day
                        data = read_daily(day)
                        generated = (
                            parse_datetime(str(data.get("generatedAt") or ""), now.tzinfo)
                            if isinstance(data, dict)
                            else None
                        )
                        if data is None or generated is None or generated < due_at:
                            log(f"daemon: scheduled summary for {day}")
                            summarize_day(day, cfg, collect_first=False)
        except Exception:  # noqa: BLE001
            log(traceback.format_exc())
        time.sleep(20)


# ---------------------------------------------------------------------- main
def main() -> int:
    parser = argparse.ArgumentParser(description="每日大脑")
    sub = parser.add_subparsers(dest="command")
    sub.add_parser("init", help="创建默认配置")
    p_collect = sub.add_parser("collect", help="立即采集所有来源")
    p_collect.add_argument("--only", nargs="*")
    p_sum = sub.add_parser("summarize", help="生成某天的日报")
    p_sum.add_argument("--date")
    p_sum.add_argument("--no-collect", action="store_true")
    p_sum.add_argument("--force", action="store_true")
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
    sub.add_parser("sources", help="输出采集源、调度与可用适配器（JSON）")
    sub.add_parser("source-save", help="从标准输入保存一个采集源（JSON）")
    sub.add_parser("source-delete", help="从标准输入删除一个采集源（JSON）")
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
