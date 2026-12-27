"""通过得到大脑官方 CLI 读取指定时间窗口内创建的笔记。"""

from __future__ import annotations

import hashlib
import json
import shutil
import subprocess
from datetime import datetime

NAME = "dedao"
META = {
    "title": "得到大脑",
    "description": "用得到官方的 getnote 命令行读取得到大脑的笔记列表和全文；不打开页面、不截屏。",
    "defaultName": "得到大脑",
    "defaultIntervalHours": 24,
    "method": [
        "调用官方 getnote CLI 读取笔记列表（官方接口，优先于读屏幕）",
        "对列表里的新笔记读取详情全文",
    ],
    "fields": [],
}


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
    exe = shutil.which("getnote") or "/usr/local/bin/getnote"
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
        tags = []
        raw_tags = note.get("tags")
        if isinstance(raw_tags, list):
            for tag in raw_tags:
                if isinstance(tag, dict):
                    tags.append(str(tag.get("name") or tag.get("title") or ""))
                else:
                    tags.append(str(tag))
        tags = [t for t in tags if t]
        if tags_filter and not any(t in tags_filter for t in tags):
            continue
        note_type = str(note.get("note_type") or "")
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
