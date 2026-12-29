"""通过得到大脑官方 CLI 读取指定时间窗口内创建的笔记。"""

from __future__ import annotations

import hashlib
import json
import os
import re
import shutil
import subprocess
from datetime import datetime
from urllib.parse import parse_qs, urlparse

from .categories import display_meta

NAME = "dedao"
META = {
    "title": "得到大脑",
    "description": "通过得到大脑（知识笔记库）官方接口 getnote 读取笔记。",
    "defaultName": "得到大脑",
    "defaultIntervalHours": 24,
    "method": [
        "调用官方 getnote CLI 读取笔记列表（官方接口，优先于读屏幕）",
        "对列表里的新笔记读取详情全文",
    ],
    "fields": [],
    "standalone": {
        "builtin": False,
        "softwareCategory": "knowledge_base",
        "configType": "official_cli",
        "dependencySummary": "已安装并可用的 getnote CLI",
        "requires": ["getnote_cli"],
        "tutorial": "tutorials/dedao.md",
        "healthcheck": "check_environment",
    },
}

GETNOTE_FALLBACK = "/usr/local/bin/getnote"
_DEDAO_ID_RE = re.compile(r"/(?:note|notes|n|article|detail)/([A-Za-z0-9_-]{4,64})(?:\.html?)?", re.I)
_DEDAO_QUERY_KEYS = ("note_id", "noteId", "noteid", "id")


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
    """检查 getnote CLI 是否存在且 --version 能运行（best-effort，不抛异常）。"""
    info = display_meta(META.get("standalone"))
    prefix = f"{META['title']}（{info['softwareTypeLabel']}）· {info['configTypeLabel']}"
    try:
        config = config if isinstance(config, dict) else {}
        configured = _configured_exe(config)
        exe = _find_getnote(config)
        if not exe:
            if configured:
                message = f"{prefix} 环境未就绪：配置的 getnote 路径不可用：{configured}"
            else:
                message = (
                    f"{prefix} 环境未就绪：未找到可用的 getnote 命令行；"
                    "安装后可用，或在「采集」→「链接导入」→「得到大脑官方接口」里填写 getnote 路径"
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
            "missing": ["未找到可用的 getnote 命令行"],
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
    preview = note.get("preview")
    if isinstance(preview, dict):
        preview = preview.get("text") or ""
    web_page = note.get("web_page") if isinstance(note.get("web_page"), dict) else {}
    text = str(
        note.get("content")
        or web_page.get("content")
        or note.get("ref_content")
        or preview
        or ""
    ).strip()
    if not title:
        title = (text[:40] + "…") if len(text) > 40 else (text or "得到大脑笔记")
    return title, text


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


def collect(settings: dict, config: dict, since, until) -> list[dict]:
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
    tags_filter = settings.get("tags") or []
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
        note_type = str(note.get("note_type") or "")
        title, text = _note_text(note)
        web_page = note.get("web_page") if isinstance(note.get("web_page"), dict) else {}
        url = str(web_page.get("url") or note.get("note_url") or note.get("url") or "")
        timestamps = note.get("timestamps") if isinstance(note.get("timestamps"), dict) else {}
        created = (
            str(timestamps.get("created_at") or "")
            or _find_time(
                note,
                ("created_at", "createdAt", "create_time", "ctime", "record_created_at"),
                since.tzinfo,
            )
            or since.isoformat(timespec="seconds")
        )
        if not title:
            title = (text[:40] + "…") if len(text) > 40 else (text or "得到大脑笔记")
        kind = "video" if note_type == "link" and "douyin" in url else (
            "note" if note_type in ("plain_text", "img_text", "", "ref") else "note"
        )
        items.append(
            {
                "id": _sid("dedao", note_id),
                "source": "dedao",
                "kind": kind,
                "title": title[:200],
                "text": text[:6000],
                "url": url,
                "tags": tags + ["得到大脑"],
                "createdAt": created,
                "meta": {
                    "noteId": note_id,
                    "noteType": note_type,
                    "noteUrl": str(note.get("note_url") or ""),
                },
            }
        )
    return items
