"""通过得到大脑官方 API（或旧版 getnote CLI）读取指定时间窗口内创建的笔记。

独立 App / 已填 API Key 时走 https://openapi.biji.com 的官方 OpenAPI；
没有 API Key 且非独立模式时保留 getnote CLI 路径，兼容旧 DSH Go 部署。
"""

from __future__ import annotations

import hashlib
import json
import os
import re
import shutil
import subprocess
from datetime import datetime
from urllib.parse import parse_qs, urlparse

from . import getnote_api
from .categories import display_meta

NAME = "dedao"
META = {
    "title": "得到大脑",
    "description": "通过得到大脑（知识笔记库）官方 API 读取笔记，保留得到大脑生成的总结全文。",
    "defaultName": "得到大脑",
    "defaultIntervalHours": 24,
    "method": [
        "用填写在「采集 → 得到大脑」里的 API Key 调用官方 OpenAPI 读取笔记列表",
        "对时间窗口内的笔记读取详情，完整保留得到大脑生成的总结（Markdown）",
        "旧 DSH Go 部署没有填写 API Key 时，仍可回退到本机 getnote CLI",
    ],
    "fields": [],
    "standalone": {
        "builtin": False,
        "softwareCategory": "knowledge_base",
        "configType": "official_api",
        "dependencySummary": "得到大脑 API Key（在 biji.com/openapi 获取）",
        "requires": ["dedao_api_key"],
        "tutorial": "tutorials/dedao.md",
        "healthcheck": "check_environment",
    },
}

GETNOTE_FALLBACK = "/usr/local/bin/getnote"
_DEDAO_ID_RE = re.compile(r"/(?:note|notes|n|article|detail)/([A-Za-z0-9_-]{4,64})(?:\.html?)?", re.I)
_DEDAO_QUERY_KEYS = ("note_id", "noteId", "noteid", "id")
DEDAO_TEXT_LIMIT = 20000
DEDAO_TEXT_MARKER = "\n……（内容过长，中间已截断）……\n"
API_PAGE_LIMIT = 100
API_MAX_PAGES = 10
API_MAX_DETAILS = 200


def _configured_exe(config) -> str:
    """读取 linkImport.getnotePath（用户手动指定的 getnote 路径）。"""
    try:
        link = (config or {}).get("linkImport") if isinstance(config, dict) else {}
        link = link if isinstance(link, dict) else {}
        raw = link.get("getnotePath")
        if isinstance(raw, str) and raw.strip():
            return raw.strip()
    except Exception:  # noqa: BLE001
        pass
    return ""


def _find_getnote(config) -> str:
    """找可用的 getnote：先看配置路径，再查 PATH，最后看常见安装位置。"""
    configured = _configured_exe(config)
    if configured:
        resolved = _resolve_command(configured)
        if resolved:
            return resolved
        return ""
    found = shutil.which("getnote")
    if found:
        return found
    try:
        if os.path.isfile(GETNOTE_FALLBACK) and os.access(GETNOTE_FALLBACK, os.X_OK):
            return GETNOTE_FALLBACK
    except OSError:
        pass
    return ""


def _resolve_command(configured: str) -> str:
    """配置项既可以是完整路径，也可以是命令名（如 getnote）。"""
    try:
        if os.path.isfile(configured) and os.access(configured, os.X_OK):
            return configured
        if os.sep not in configured:
            found = shutil.which(configured)
            if found:
                return found
    except OSError:
        pass
    return ""


def _getnote_exe(config) -> str:
    configured = _configured_exe(config)
    if configured:
        return _resolve_command(configured) or configured
    return shutil.which("getnote") or GETNOTE_FALLBACK


def check_environment(settings=None, config=None) -> dict:
    """检查得到大脑是否可用：有 API Key 即可；无 Key 时独立版不可用、插件版回退 CLI。"""
    info = display_meta(META.get("standalone"))
    prefix = f"{META['title']}（{info['softwareTypeLabel']}）· {info['configTypeLabel']}"
    try:
        config = config if isinstance(config, dict) else {}
        api_key = getnote_api.resolve_api_key(config)
        if api_key:
            return {
                **info,
                "ok": True,
                "missing": [],
                "version_ok": True,
                "message": f"{prefix} 环境已就绪：已配置得到大脑 API Key",
            }
        if getnote_api.is_standalone_mode():
            return {
                **info,
                "ok": False,
                "missing": ["得到大脑 API Key"],
                "version_ok": True,
                "message": (
                    f"{prefix} 环境未就绪：还没有填写得到大脑 API Key；"
                    f"请在「采集 → 得到大脑」里填写（获取地址：{getnote_api.KEY_URL}）"
                ),
            }
        # 旧 DSH Go 插件部署：没有 API Key 时保留 getnote CLI 路径
        configured = _configured_exe(config)
        exe = _find_getnote(config)
        if not exe:
            if configured:
                message = (
                    f"{prefix} 环境未就绪：还没有填写得到大脑 API Key，"
                    f"且配置的 getnote 路径不可用：{configured}"
                )
            else:
                message = (
                    f"{prefix} 环境未就绪：还没有填写得到大脑 API Key，"
                    "也没有找到可用的 getnote 命令行；请在「采集 → 得到大脑」里填写 API Key"
                )
            return {
                **info,
                "ok": False,
                "missing": ["未找到可用的 getnote 命令行"],
                "version_ok": True,
                "message": message,
            }
        version_ok = False
        version_text = ""
        try:
            proc = subprocess.run(
                [exe, "--version"], capture_output=True, text=True, timeout=5
            )
            if proc.returncode == 0:
                version_ok = True
                version_text = (proc.stdout or proc.stderr or "").strip()
        except Exception:  # noqa: BLE001
            version_ok = False
        if not version_ok:
            return {
                **info,
                "ok": False,
                "missing": [],
                "version_ok": False,
                "message": (
                    f"{prefix} 环境未就绪：找到 getnote（{exe}），但 --version 运行失败，"
                    "可能版本不兼容"
                ),
            }
        first_line = version_text.splitlines()[0].strip()[:80] if version_text else ""
        message = (
            f"{prefix} 环境已就绪：已找到 getnote：{exe}"
            + (f"（{first_line}）" if first_line else "")
        )
        return {**info, "ok": True, "missing": [], "version_ok": True, "message": message}
    except Exception as exc:  # noqa: BLE001
        return {
            **info,
            "ok": False,
            "missing": ["得到大脑 API Key"],
            "version_ok": True,
            "message": f"{prefix} 环境检查失败：{type(exc).__name__}: {exc}",
        }


def is_dedao_url(url: str) -> bool:
    """按主机名粗略判断是不是得到大脑链接。"""
    try:
        host = (urlparse(str(url or "")).hostname or "").lower()
    except ValueError:
        return False
    return "dedao" in host


def extract_note_id(url: str) -> str:
    """从得到大脑链接路径/查询参数里提取笔记编号；认不出时返回空字符串。"""
    try:
        parsed = urlparse(str(url or ""))
    except ValueError:
        return ""
    m = _DEDAO_ID_RE.search(parsed.path or "")
    if m:
        return m.group(1)
    try:
        query = parse_qs(parsed.query or "")
    except Exception:  # noqa: BLE001
        query = {}
    for key in _DEDAO_QUERY_KEYS:
        vals = query.get(key) or []
        if vals:
            value = str(vals[0] or "").strip()
            if re.fullmatch(r"[A-Za-z0-9_-]{4,64}", value):
                return value
    parts = [p for p in (parsed.path or "").split("/") if p]
    if parts:
        last = parts[-1]
        if last.lower().endswith((".html", ".htm")):
            last = last.rsplit(".", 1)[0]
        if re.fullmatch(r"[A-Za-z0-9_-]{6,64}", last) and any(ch.isdigit() for ch in last):
            return last
    return ""


def _note_text(note: dict) -> tuple[str, str]:
    """从 getnote 笔记对象里取标题和正文 (title, text)。"""
    title = str(note.get("display_title") or note.get("title") or "").strip()
    text, _source = _note_summary_text(note)
    if not title:
        title = (text[:40] + "…") if len(text) > 40 else (text or "得到大脑笔记")
    return title, text


def _note_summary_text(note: dict) -> tuple[str, str]:
    """返回（正文, 来源）：content 是得到大脑 AI 总结；没有时回退原文/预览。"""
    if not isinstance(note, dict):
        return "", "none"
    summary = str(note.get("content") or "").strip()
    if summary:
        return summary, "summary"
    web_page = note.get("web_page") if isinstance(note.get("web_page"), dict) else {}
    web_content = str(web_page.get("content") or "").strip()
    if web_content:
        return web_content, "web_page"
    ref_content = str(note.get("ref_content") or "").strip()
    if ref_content:
        return ref_content, "ref_content"
    preview = note.get("preview")
    if isinstance(preview, dict):
        preview = preview.get("text") or ""
    preview_text = str(preview or "").strip()
    if preview_text:
        return preview_text, "preview"
    return "", "none"


def _note_tags(note: dict) -> list[str]:
    tags: list[str] = []
    raw_tags = note.get("tags")
    if isinstance(raw_tags, list):
        for tag in raw_tags:
            if isinstance(tag, dict):
                tags.append(str(tag.get("name") or tag.get("title") or ""))
            else:
                tags.append(str(tag))
    return [t for t in tags if t]


def _parse_note_time(value, tz):
    """解析 API 时间：数字时间戳（秒/毫秒）或 '2026-12-29 21:12:24' / ISO 字符串。"""
    if isinstance(value, (int, float)) and value > 0:
        try:
            ts = float(value)
            if ts > 1e12:
                ts /= 1000.0
            return datetime.fromtimestamp(ts, tz)
        except (ValueError, OSError, OverflowError):
            return None
    if isinstance(value, str):
        text = value.strip()
        if not text:
            return None
        if text.isdigit():
            try:
                ts = float(text)
                if ts > 1e12:
                    ts /= 1000.0
                return datetime.fromtimestamp(ts, tz)
            except (ValueError, OSError, OverflowError):
                return None
        try:
            dt = datetime.fromisoformat(text.replace("Z", "+00:00"))
        except ValueError:
            return None
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=tz)
        return dt.astimezone(tz)
    return None


def _note_dt(note: dict, keys: tuple[str, ...], tz):
    containers: list[dict] = []
    timestamps = note.get("timestamps")
    if isinstance(timestamps, dict):
        containers.append(timestamps)
    containers.append(note)
    for container in containers:
        for key in keys:
            if key in container:
                dt = _parse_note_time(container.get(key), tz)
                if dt is not None:
                    return dt
    return None


def _note_created_dt(note: dict, tz):
    return _note_dt(
        note,
        ("created_at", "createdAt", "create_time", "ctime", "record_created_at"),
        tz,
    )


def _note_updated_dt(note: dict, tz):
    return _note_dt(
        note,
        ("updated_at", "updatedAt", "update_time", "edit_time", "mtime"),
        tz,
    )


def _truncate_content(text: str, limit: int = DEDAO_TEXT_LIMIT) -> tuple[str, bool]:
    """总结完整保留，仅超过上限时截掉中间并标记（首尾都保留，尽量不丢亮点）。"""
    if len(text) <= limit:
        return text, False
    head = int(limit * 0.4)
    tail = limit - head - len(DEDAO_TEXT_MARKER)
    if tail <= 0:
        return text[:limit], True
    return text[:head] + DEDAO_TEXT_MARKER + text[-tail:], True


def _note_time_window(note: dict, since, until, tz) -> tuple[bool, object, object]:
    created_dt = _note_created_dt(note, tz)
    updated_dt = _note_updated_dt(note, tz)
    if created_dt is None and updated_dt is None:
        # 时间字段缺失时无法判断，按列表返回处理，避免静默漏收。
        return True, created_dt, updated_dt
    in_window = any(
        dt is not None and since <= dt < until for dt in (created_dt, updated_dt)
    )
    return in_window, created_dt, updated_dt


def _build_item(note: dict, since, *, detail_error: str = "") -> dict | None:
    """把一条得到大脑笔记映射成收件库记录；content（AI 总结）完整保留到 20000 字。"""
    if not isinstance(note, dict):
        return None
    note_id = str(note.get("note_id") or note.get("id") or "").strip()
    if not note_id:
        return None
    tz = since.tzinfo
    title = str(note.get("display_title") or note.get("title") or "").strip()
    raw_text, text_from = _note_summary_text(note)
    full_len = len(raw_text)
    text, truncated = _truncate_content(raw_text)
    if not title:
        title = (text[:40] + "…") if len(text) > 40 else (text or "得到大脑笔记")
    tags = _note_tags(note)
    web_page = note.get("web_page") if isinstance(note.get("web_page"), dict) else {}
    url = str(
        web_page.get("url") or note.get("note_url") or note.get("url") or ""
    ).strip()
    site = ""
    if url:
        try:
            site = (urlparse(url).hostname or "").strip()
        except ValueError:
            site = ""
    note_type = str(note.get("note_type") or "")
    created_dt = _note_created_dt(note, tz)
    updated_dt = _note_updated_dt(note, tz)
    base_dt = created_dt or updated_dt
    created = (
        base_dt.isoformat(timespec="seconds")
        if base_dt is not None
        else since.isoformat(timespec="seconds")
    )
    meta = {
        "noteId": note_id,
        "noteType": note_type,
        "noteUrl": str(note.get("note_url") or ""),
        "url": url,
        "site": site,
        "textFrom": text_from,
    }
    if updated_dt is not None:
        meta["updatedAt"] = updated_dt.isoformat(timespec="seconds")
    note_source = str(note.get("source") or "").strip()
    if note_source:
        meta["source"] = note_source
    entry_type = str(note.get("entry_type") or "").strip()
    if entry_type:
        meta["entryType"] = entry_type
    if full_len:
        meta["contentChars"] = full_len
    if truncated:
        meta["truncated"] = True
    if detail_error:
        meta["detailError"] = getnote_api.sanitize_error(detail_error)[:160]
    kind = "video" if note_type == "link" and "douyin" in url else "note"
    return {
        "id": _sid("dedao", note_id),
        "source": "dedao",
        "kind": kind,
        "title": title[:200],
        "text": text,
        "url": url,
        "tags": tags + ["得到大脑"],
        "createdAt": created,
        "meta": meta,
    }


def fetch_by_url(url: str, config: dict | None = None) -> dict:
    """按得到大脑笔记链接读取一条笔记（官方 getnote 接口，best-effort，不抛异常）。"""
    result = {
        "ok": False,
        "url": str(url or ""),
        "title": "",
        "text": "",
        "tags": [],
        "noteId": "",
        "error": "",
    }
    try:
        raw_url = str(url or "").strip()
        if not is_dedao_url(raw_url):
            result["error"] = "不是得到大脑链接"
            return result
        note_id = extract_note_id(raw_url)
        if not note_id:
            result["error"] = "没从链接里认出得到大脑笔记编号"
            return result
        result["noteId"] = note_id
        exe = _getnote_exe(config)
        if not exe:
            result["error"] = "没有找到 getnote 命令行"
            return result
        try:
            proc = subprocess.run(
                [exe, "note", note_id, "-o", "json"],
                capture_output=True,
                text=True,
                timeout=60,
            )
        except Exception as exc:  # noqa: BLE001
            result["error"] = f"getnote 运行失败：{type(exc).__name__}"
            return result
        if proc.returncode != 0:
            result["error"] = (proc.stderr or proc.stdout or "getnote 调用失败").strip()[:200]
            return result
        try:
            payload = json.loads(proc.stdout)
        except ValueError:
            result["error"] = "getnote 返回不是 JSON"
            return result
        if not isinstance(payload, dict) or not payload.get("success"):
            err = payload.get("error") if isinstance(payload, dict) else {}
            err = err if isinstance(err, dict) else {}
            result["error"] = str(err.get("message") or err.get("code") or "得到大脑返回失败")
            return result
        data = payload.get("data") if isinstance(payload.get("data"), dict) else {}
        note = data.get("note") if isinstance(data.get("note"), dict) else data
        if not isinstance(note, dict):
            result["error"] = "得到大脑没有返回笔记"
            return result
        title, text = _note_text(note)
        web_page = note.get("web_page") if isinstance(note.get("web_page"), dict) else {}
        note_url = str(web_page.get("url") or note.get("note_url") or note.get("url") or raw_url)
        result.update(
            {
                "ok": bool(text),
                "title": title[:200],
                "text": text[:6000],
                "url": note_url,
                "tags": _note_tags(note),
            }
        )
        if not text:
            result["error"] = "笔记里没有可读正文"
        return result
    except Exception as exc:  # noqa: BLE001
        result["error"] = f"读取得到大脑笔记失败：{type(exc).__name__}"
        return result


def _sid(*parts: str) -> str:
    raw = "|".join(parts)
    return hashlib.sha1(raw.encode("utf-8")).hexdigest()[:20]


def _find_time(note: dict, keys: tuple[str, ...], tz) -> str:
    for key in keys:
        value = note.get(key)
        if isinstance(value, (int, float)) and value > 0:
            try:
                ts = float(value)
                if ts > 1e12:
                    ts /= 1000.0
                return datetime.fromtimestamp(ts, tz).isoformat(timespec="seconds")
            except (ValueError, OSError):
                continue
        if isinstance(value, str) and value.strip():
            text = value.strip()
            if text.isdigit():
                continue
            return text
    return ""


def _collect_via_cli(settings: dict, config: dict, since, until) -> list[dict]:
    """旧 DSH Go 部署兼容路径：调用本机 getnote CLI（列表 + 详情）。"""
    exe = _getnote_exe(config)
    if not exe:
        raise RuntimeError("没有找到得到大脑 CLI（getnote）")
    base = [
        exe,
        "notes",
        "--created-from",
        since.isoformat(timespec="seconds"),
        "--created-to",
        until.isoformat(timespec="seconds"),
        "--page-size",
        "100",
        "--response-mode",
        "compact",
        "-o",
        "json",
    ]
    notes = []
    cursor = ""
    for _page in range(20):
        cmd = list(base)
        if cursor:
            cmd += ["--cursor", cursor]
        proc = subprocess.run(cmd, capture_output=True, text=True, timeout=150)
        if proc.returncode != 0:
            raise RuntimeError((proc.stderr or proc.stdout or "getnote 调用失败").strip()[:500])
        try:
            payload = json.loads(proc.stdout)
        except ValueError as exc:
            raise RuntimeError("getnote 返回不是 JSON") from exc
        if not payload.get("success"):
            err = payload.get("error") or {}
            raise RuntimeError(str(err.get("message") or err.get("code") or "得到大脑返回失败"))
        data = payload.get("data") or {}
        page_notes = data.get("notes") or data.get("items") or []
        if isinstance(page_notes, list):
            notes.extend(page_notes)
        pagination = data.get("pagination") if isinstance(data.get("pagination"), dict) else data
        has_more = bool(pagination.get("has_more"))
        next_cursor = str(pagination.get("next_cursor") or pagination.get("cursor") or "")
        if not has_more or not next_cursor:
            break
        cursor = next_cursor
    tags_filter = (settings or {}).get("tags") or []
    items = []
    for note in notes:
        if not isinstance(note, dict):
            continue
        note_id = str(note.get("note_id") or note.get("id") or "")
        if not note_id:
            continue
        # 列表模式只给 preview；再读一次详情拿完整正文/原始链接。
        detail = {}
        try:
            proc_detail = subprocess.run(
                [exe, "note", note_id, "-o", "json"],
                capture_output=True,
                text=True,
                timeout=60,
            )
            if proc_detail.returncode == 0:
                payload_detail = json.loads(proc_detail.stdout)
                if payload_detail.get("success"):
                    detail = (payload_detail.get("data") or {}).get("note") or {}
        except Exception:
            detail = {}
        if isinstance(detail, dict) and detail:
            note = {**note, **detail}
        tags = _note_tags(note)
        if tags_filter and not any(t in tags_filter for t in tags):
            continue
        item = _build_item(note, since)
        if item is not None:
            items.append(item)
    return items


def _collect_via_api(
    settings: dict, config: dict, since, until, api_key: str
) -> list[dict]:
    """官方 OpenAPI 直连：分页拉列表 → 按时间窗口筛选 → 逐条取详情（含 AI 总结）。"""
    tz = since.tzinfo
    raw_notes: list[dict] = []
    cursor = ""
    seen_cursors: set[str] = set()
    for _page in range(API_MAX_PAGES):
        data = getnote_api.note_list(
            api_key,
            limit=API_PAGE_LIMIT,
            cursor=cursor,
            config=config,
        )
        if not isinstance(data, dict):
            break
        page_notes = data.get("notes")
        if not isinstance(page_notes, list):
            page_notes = data.get("items") if isinstance(data.get("items"), list) else []
        raw_notes.extend(note for note in page_notes if isinstance(note, dict))
        has_more = bool(data.get("has_more"))
        next_cursor = str(
            data.get("next_cursor") or data.get("cursor") or ""
        ).strip()
        if not has_more or not next_cursor or next_cursor == cursor or next_cursor in seen_cursors:
            break
        seen_cursors.add(next_cursor)
        cursor = next_cursor

    tags_filter = (settings or {}).get("tags") or []
    items: list[dict] = []
    seen_ids: set[str] = set()
    detail_calls = 0
    for listed in raw_notes:
        note_id = str(listed.get("note_id") or listed.get("id") or "").strip()
        if not note_id or note_id in seen_ids:
            continue
        seen_ids.add(note_id)
        in_window, _created_dt, _updated_dt = _note_time_window(
            listed, since, until, tz
        )
        if not in_window:
            continue
        note = dict(listed)
        detail_error = ""
        if detail_calls < API_MAX_DETAILS:
            detail_calls += 1
            try:
                detail = getnote_api.note_detail(api_key, note_id, config=config)
            except getnote_api.GetnoteError as exc:
                if exc.status in (401, 403, 429) or exc.kind in (
                    "auth",
                    "forbidden",
                    "rate_limit",
                    "membership",
                ):
                    raise
                detail_error = exc.message
                detail = {}
            except Exception:  # noqa: BLE001
                detail_error = "读取这条笔记的详情失败"
                detail = {}
            if isinstance(detail, dict) and detail:
                note = {**listed, **detail}
        else:
            detail_error = "本次需要读取的笔记太多，没有逐条读取详情"
        tags = _note_tags(note)
        if tags_filter and not any(t in tags_filter for t in tags):
            continue
        item = _build_item(note, since, detail_error=detail_error)
        if item is not None:
            items.append(item)
    return items


def collect(settings: dict, config: dict, since, until) -> list[dict]:
    """有 API Key 走官方 OpenAPI；没有 Key 时独立版报错、插件版保留旧 CLI。"""
    api_key = getnote_api.resolve_api_key(config)
    if api_key:
        try:
            return _collect_via_api(settings, config, since, until, api_key)
        except getnote_api.GetnoteError as exc:
            raise RuntimeError(exc.message) from None
        except RuntimeError:
            raise
        except Exception:  # noqa: BLE001
            raise RuntimeError("读取得到大脑失败，请稍后再试") from None
    if getnote_api.is_standalone_mode():
        raise RuntimeError(
            "还没有填写得到大脑 API Key，请先在「采集 → 得到大脑」里填写"
        )
    return _collect_via_cli(settings, config, since, until)
