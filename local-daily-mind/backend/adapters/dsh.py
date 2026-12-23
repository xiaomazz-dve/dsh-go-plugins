"""读取 DSH Go 本地会话（/root/.dsh/sessions），不需要截屏。"""

from __future__ import annotations

import hashlib
import json
from datetime import datetime
from pathlib import Path

NAME = "dsh"
SESSIONS_ROOT = Path("/root/.dsh/sessions")
META = {
    "title": "DSH Go 对话",
    "description": "读取 DSH Go 本地会话历史，不需要截屏。",
    "defaultName": "DSH Go",
    "defaultIntervalHours": 24,
    "fields": [],
}


def _sid(*parts: str) -> str:
    raw = "|".join(parts)
    return hashlib.sha1(raw.encode("utf-8")).hexdigest()[:20]


def _read_events(path: Path) -> list[dict]:
    try:
        import zstandard
    except ImportError as exc:
        raise RuntimeError("缺少 python zstandard，无法读取 DSH 会话") from exc
    events = []
    with open(path, "rb") as fh:
        try:
            reader = zstandard.ZstdDecompressor().stream_reader(fh)
            text = reader.read().decode("utf-8", errors="replace")
        except Exception:
            return []
    for line in text.splitlines():
        line = line.strip()
        if not line:
            continue
        try:
            obj = json.loads(line)
        except ValueError:
            continue
        if isinstance(obj, dict):
            events.append(obj)
    return events


def collect(settings: dict, config: dict, since, until) -> list[dict]:
    since_ms = since.timestamp() * 1000
    until_ms = until.timestamp() * 1000
    items = []
    if not SESSIONS_ROOT.exists():
        return items
    for path in SESSIONS_ROOT.glob("*/*/session.v4.jsonl.zstd"):
        try:
            if path.stat().st_mtime * 1000 < since_ms - 86_400_000:
                continue
        except OSError:
            continue
        events = _read_events(path)
        session_id = path.parent.name
        title = ""
        for event in events:
            etype = event.get("type")
            data = event.get("data") or {}
            etime = event.get("time") or 0
            if etype == "session/title" and isinstance(data, dict):
                title = str(data.get("title") or "").strip() or title
            elif etype == "user/message" and isinstance(data, dict):
                source = data.get("source") or {}
                if isinstance(source, dict) and source.get("kind") not in (None, "user"):
                    continue
                if not (since_ms <= etime < until_ms):
                    continue
                parts = []
                for block in data.get("content") or []:
                    if isinstance(block, dict) and block.get("type") == "text":
                        parts.append(str(block.get("text") or ""))
                text = "\n".join(p for p in parts if p).strip()
                if len(text) < 4:
                    continue
                # 每条用户消息单独成一条记录，id 稳定，重复采集不会产生新版本
                message_id = str(data.get("id") or event.get("seq") or etime)
                created = datetime.fromtimestamp(int(etime) / 1000.0, since.tzinfo)
                first_line = text.splitlines()[0].strip()
                items.append(
                    {
                        "id": _sid("dsh", session_id, message_id),
                        "source": "dsh",
                        "kind": "question",
                        "title": (first_line[:80] or title or "DSH Go 提问"),
                        "text": text[:4000],
                        "url": "",
                        "tags": ["DSH Go"],
                        "createdAt": created.isoformat(timespec="seconds"),
                        "meta": {
                            "sessionId": session_id,
                            "sessionTitle": title,
                            "messageId": message_id,
                        },
                    }
                )
    return items
