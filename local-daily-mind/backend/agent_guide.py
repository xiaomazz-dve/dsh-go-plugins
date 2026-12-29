"""内置 AI 助手的功能说明加载器。

说明文件放在 `app/guide/*.md`（功能地图 + 各页/流程说明），自建采集教程在
`app/tutorials/*.md`。这些文件是唯一来源：改说明只需要改文件夹，不用改提示词代码。
读取只走白名单目录，不能读任意文件。
"""

from __future__ import annotations

import re
from pathlib import Path

FEATURE_MAP_FILE = "00-map.md"
TUTORIAL_SOURCES = ("dsh", "dedao", "deepseek", "grok")
MAX_SECTION_CHARS = 16000

_SECTION_ALIASES = {
    "概览": "overview",
    "总览": "overview",
    "地图": "map",
    "功能地图": "map",
    "首页": "today",
    "今日": "today",
    "今天": "today",
    "采集": "collection",
    "来源": "collection",
    "导入": "collection",
    "导入聊天记录": "collection",
    "收件箱": "inbox",
    "记录": "inbox",
    "报告": "reports",
    "日报": "reports",
    "周报": "reports",
    "月报": "reports",
    "行动": "action",
    "待办": "action",
    "学习": "action",
    "学习计划": "action",
    "助手": "assistant",
    "ai": "assistant",
    "ai助手": "assistant",
    "ai 助手": "assistant",
    "模型": "models",
    "连接": "models",
    "模型设置": "models",
    "配置": "models",
    "数据": "data",
    "隐私": "data",
    "备份": "data",
    "数据管理": "data",
    "问题": "troubleshooting",
    "排错": "troubleshooting",
    "常见问题": "troubleshooting",
}


def _app_dir() -> Path:
    try:
        import daily_mind as dm

        app = getattr(dm, "APP_DIR", None)
        if app:
            return Path(app)
    except Exception:  # noqa: BLE001
        pass
    return Path(__file__).resolve().parent / "app"


def _guide_dir() -> Path:
    return _app_dir() / "guide"


def _tutorial_dir() -> Path:
    return _app_dir() / "tutorials"


def _read(path: Path) -> str:
    try:
        return path.read_text(encoding="utf-8").strip()
    except (OSError, UnicodeError):
        return ""


def _section_id(path: Path) -> str:
    return re.sub(r"^\d+[-_]", "", path.stem).strip().lower()


def _title(text: str, fallback: str) -> str:
    for line in text.splitlines():
        line = line.strip()
        if line.startswith("# "):
            return line[2:].strip()
    return fallback


def _tutorial_title(source: str) -> str:
    names = {
        "dsh": "DSH Go 对话",
        "dedao": "得到大脑",
        "deepseek": "DeepSeek 读屏",
        "grok": "Grok 读屏",
    }
    return names.get(source, source) + " · 自建采集教程"


def _load_sections(include_tutorials: bool = True) -> list[dict]:
    sections: list[dict] = []
    gdir = _guide_dir()
    if gdir.is_dir():
        for path in sorted(gdir.glob("*.md")):
            if not path.is_file():
                continue
            text = _read(path)
            if not text:
                continue
            sections.append(
                {
                    "id": _section_id(path),
                    "title": _title(text, path.stem),
                    "tutorial": False,
                    "content": text,
                }
            )
    if include_tutorials:
        tdir = _tutorial_dir()
        if tdir.is_dir():
            for name in TUTORIAL_SOURCES:
                path = tdir / f"{name}.md"
                text = _read(path)
                if not text:
                    continue
                sections.append(
                    {
                        "id": "tutorial:" + name,
                        "title": _tutorial_title(name),
                        "tutorial": True,
                        "content": text,
                    }
                )
    return sections


def list_sections(include_tutorials: bool = True) -> list[dict]:
    return [
        {"id": item["id"], "title": item["title"], "tutorial": item["tutorial"]}
        for item in _load_sections(include_tutorials)
    ]


def index_text(include_tutorials: bool = True) -> str:
    sections = list_sections(include_tutorials)
    if not sections:
        return "没有读到使用说明文件。"
    lines = ["可用说明章节（把章节 id 传给 get_guide 的 section；不传先看目录）："]
    for item in sections:
        lines.append(f"- {item['id']}：{item['title']}")
    return "\n".join(lines)


def feature_map() -> str:
    text = _read(_guide_dir() / FEATURE_MAP_FILE)
    if text:
        return text
    return "（功能说明文件夹暂时读不到；不要编造按钮或功能，可让用户查看 App 界面和教程。）"


def _normalize(raw) -> str:
    key = str(raw or "").strip()
    key = key.strip("#`* ").strip()
    for prefix in ("section:", "guide:", "章节:", "教程:"):
        if key.lower().startswith(prefix):
            key = key[len(prefix):].strip()
    if key.startswith("tutorial:"):
        return "tutorial:" + key.split(":", 1)[1].strip().lower()
    key = re.sub(r"^\d+[-_]", "", key)
    return key.lower()


def read_section(section=None, include_tutorials: bool = True) -> dict:
    key = _normalize(section)
    sections = _load_sections(include_tutorials)
    listing = list_sections(include_tutorials)
    if not key:
        return {"ok": True, "index": index_text(include_tutorials), "sections": listing}
    chosen = None
    if key.startswith("tutorial:"):
        for item in sections:
            if item["id"] == key:
                chosen = item
                break
    else:
        target = _SECTION_ALIASES.get(key, key)
        for item in sections:
            if item["tutorial"]:
                continue
            if item["id"] == key or item["id"] == target:
                chosen = item
                break
        if chosen is None:
            for item in sections:
                if item["tutorial"]:
                    continue
                if key in item["title"].lower() or key in item["id"]:
                    chosen = item
                    break
    if chosen is None:
        return {
            "ok": False,
            "error": "没有找到这个章节；请先不传 section 查看目录再选一个。",
            "index": index_text(include_tutorials),
            "sections": listing,
        }
    content = chosen["content"]
    truncated = False
    if len(content) > MAX_SECTION_CHARS:
        content = content[:MAX_SECTION_CHARS] + "…"
        truncated = True
    return {
        "ok": True,
        "section": chosen["id"],
        "title": chosen["title"],
        "content": content,
        "truncated": truncated,
    }
