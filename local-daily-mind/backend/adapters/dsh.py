"""读取 DSH Go 本地会话，按“对话框”采集用户和助手的完整对话。

旧版本只收集用户提问；现在每个被今天窗口激活的会话（session）会生成一条
`kind=conversation` 记录，包含这个会话里双方的消息：用户真正说的话，以及
助手每一轮最终的文本回答（不包含隐藏推理和工具调用）。
数据仍来自 /root/.dsh/sessions，不需要截屏。
"""

from __future__ import annotations

import hashlib
import json
import os
from datetime import datetime
from pathlib import Path

from .categories import display_meta

NAME = "dsh"
SESSIONS_ROOT = Path("/root/.dsh/sessions")
META = {
    "title": "DSH Go 对话",
    "description": "从这台手机上的 DSH Go（工作类 Agent）本地会话里读取对话。",
    "defaultName": "DSH Go",
    "defaultIntervalHours": 24,
    "method": [
        "读取 /root/.dsh/sessions 下今天的会话日志（zstd 压缩的本地文件）",
        "按会话把每一轮用户消息和助手最后一段正式回答按先后顺序拼成一条对话",
        "过滤系统注入提醒、隐藏推理和工具调用；正文超长时截掉中间并标注",
    ],
    "fields": [],
    "standalone": {
        "builtin": False,
        "softwareCategory": "work_agent",
        "configType": "local_directory",
        "dependencySummary": "DSH Go 本机环境 + /root/.dsh/sessions 目录",
        "requires": ["dsh_sessions_dir"],
        "tutorial": "tutorials/dsh.md",
        "healthcheck": "check_environment",
    },
}
CONVERSATION_MAX_CHARS = 16000
SYSTEM_PREFIXES = (
    "<system-reminder>",
    "<ctx-search-hint>",
    "<magic-context>",
    "<available_skills>",
)


def check_environment(settings=None, config=None) -> dict:
    """检查 DSH Go 会话目录是否可读（独立版自建适配器用，不抛异常）。"""
    info = display_meta(META.get("standalone"))
    prefix = f"{META['title']}（{info['softwareTypeLabel']}）· {info['configTypeLabel']}"
    try:
        root = SESSIONS_ROOT
        missing: list[str] = []
        if not root.exists() or not root.is_dir():
            missing.append(f"未找到本机目录 {root}")
        else:
            try:
                os.listdir(root)
            except OSError:
                missing.append(f"未找到本机目录 {root}")
        if missing:
            return {
                **info,
                "ok": False,
                "missing": missing,
                "version_ok": True,
                "message": f"{prefix} 环境未就绪：未找到本机目录 {root}，读不到 DSH Go 的本地会话",
            }
        return {
            **info,
            "ok": True,
            "missing": [],
            "version_ok": True,
            "message": f"{prefix} 环境已就绪：已找到本机会话目录 {root}",
        }
    except Exception as exc:  # noqa: BLE001
        return {
            **info,
            "ok": False,
            "missing": ["未找到本机目录"],
            "version_ok": True,
            "message": f"{prefix} 环境检查失败：{type(exc).__name__}: {exc}",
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


def _content_text(content) -> str:
    if isinstance(content, str):
        return content.strip()
    parts = []
    if isinstance(content, list):
        for block in content:
            if isinstance(block, dict) and block.get("type") == "text":
                text = str(block.get("text") or "").strip()
                if text:
                    parts.append(text)
    return "\n".join(parts).strip()


def _is_real_user_message(event: dict) -> bool:
    data = event.get("data") or {}
    source = data.get("source")
    if isinstance(source, dict):
        kind = source.get("kind")
        if kind not in (None, "user"):
            return False
    text = _content_text(data.get("content"))
    if not text:
        return False
    head = text.lstrip()
    if head.startswith(SYSTEM_PREFIXES):
        return False
    return True


def _extract_conversation(events: list[dict], tz) -> tuple[str, list[dict]]:
    """返回（会话标题, 按时间排序的双边消息）。

    - 用户：只保留真正由用户发出的消息（过滤运行时注入的提醒）；
    - 助手：每一轮只取最后一个有文本的回答，避免把中间步骤的进度话术、
      隐藏推理和工具调用当成聊天内容。
    """
    title = ""
    current_turn = None
    user_rows: list[dict] = []
    assistant_by_turn: dict[object, dict] = {}
    assistant_loose: list[dict] = []
    seen_user_ids: set[str] = set()
    for event in events:
        etype = event.get("type")
        data = event.get("data") or {}
        if etype == "session/title":
            new_title = str(data.get("title") or "").strip()
            if new_title:
                title = new_title
        elif etype == "turn/start":
            turn = data.get("turn")
            if turn is not None:
                current_turn = turn
        elif etype == "user/message":
            if not _is_real_user_message(event):
                continue
            text = _content_text(data.get("content"))
            message_id = str(data.get("id") or event.get("seq") or "")
            if message_id and message_id in seen_user_ids:
                continue
            if message_id:
                seen_user_ids.add(message_id)
            user_rows.append(
                {"role": "user", "text": text, "time": event.get("time") or 0}
            )
        elif etype == "assistant/message":
            message = data.get("message") or {}
            text = _content_text(message.get("content"))
            if not text:
                continue
            turn = data.get("turn")
            if turn is None:
                turn = current_turn
            row = {"role": "assistant", "text": text, "time": event.get("time") or 0}
            if turn is None:
                assistant_loose.append(row)
            else:
                assistant_by_turn[turn] = row
    messages = user_rows + list(assistant_by_turn.values()) + assistant_loose
    messages.sort(key=lambda row: (row.get("time") or 0, 0 if row["role"] == "user" else 1))
    return title, messages


def _clip_middle(text: str, limit: int) -> str:
    if len(text) <= limit:
        return text
    head = int(limit * 0.4)
    tail = limit - head
    return text[:head] + "\n……（中间内容已截断）……\n" + text[-tail:]


def _conversation_block(
    messages: list[dict], limit: int = CONVERSATION_MAX_CHARS
) -> tuple[str, bool]:
    lines = []
    for message in messages:
        role = "用户" if message.get("role") == "user" else "助手"
        text = str(message.get("text") or "").strip()
        if not text:
            continue
        lines.append(f"【{role}】{text}")
    full = "\n".join(lines)
    clipped = _clip_middle(full, limit)
    return clipped, len(clipped) < len(full)


def _iso_from_ms(ms, tz) -> str:
    try:
        return datetime.fromtimestamp(int(ms) / 1000.0, tz).isoformat(timespec="seconds")
    except (TypeError, ValueError, OSError):
        return ""


def collect(settings: dict, config: dict, since, until) -> list[dict]:
    since_ms = since.timestamp() * 1000
    until_ms = until.timestamp() * 1000
    tz = since.tzinfo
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
        if not events:
            continue
        session_id = path.parent.name
        title, messages = _extract_conversation(events, tz)
        messages = [
            message
            for message in messages
            if (message.get("time") or 0) <= until_ms
        ]
        if not messages:
            continue
        active = [
            message
            for message in messages
            if since_ms <= (message.get("time") or 0) < until_ms
        ]
        if not active:
            continue
        latest = max(messages, key=lambda row: row.get("time") or 0)
        created = _iso_from_ms(latest.get("time"), tz) or until.isoformat(timespec="seconds")
        if not title:
            first_user = next(
                (m["text"] for m in messages if m["role"] == "user"), messages[0]["text"]
            )
            title = first_user.splitlines()[0].strip()[:80] or "DSH Go 对话"
        body, truncated = _conversation_block(messages)
        if not body:
            continue
        first_time = min(messages, key=lambda row: row.get("time") or 0)
        items.append(
            {
                "id": _sid("dsh-conversation", session_id),
                "source": "dsh",
                "kind": "conversation",
                "title": title[:150],
                "text": body,
                "url": "",
                "tags": ["DSH Go", "对话"],
                "createdAt": created,
                "meta": {
                    "conversationId": session_id,
                    "sessionId": session_id,
                    "sessionTitle": title,
                    "messageCount": len(messages),
                    "userCount": sum(1 for m in messages if m["role"] == "user"),
                    "assistantCount": sum(1 for m in messages if m["role"] == "assistant"),
                    "firstAt": _iso_from_ms(first_time.get("time"), tz),
                    "lastAt": created,
                    "contentFetched": True,
                    **({"truncated": True} if truncated else {}),
                },
            }
        )
    return items
