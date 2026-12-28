"""今日大脑 · AI 工具注册表（阶段 3）。

每个工具统一声明：
    name / description / parameters(JSON Schema) / level(1|2) / title
    handler(cfg, args) -> dict
    preview(cfg, args) -> {title, detail, consequences}（2 级写操作必须有）

约定：
- 1 级只读，直接执行；2 级写操作，必须由界面点按「同意」后由引擎执行；
- 3 级能力（删除/清空/恢复/改 Key）不注册，模型看不到也调不到；
- 只调用 daily_mind 的既有业务函数，不接收路径、URL、命令，不直接改库；
- 参数先用 JSON Schema 校验；业务校验在 handler 里，失败抛 ValueError。
"""

from __future__ import annotations

import json
import re
import time
import uuid
from datetime import datetime
from pathlib import Path

import daily_mind as dm
import personalize

MAX_SOURCE_LOGS = 50
DEFAULT_LOG_LIMIT = 20

# 生成的学习计划草稿暂存在内存里（确认保存前不落盘），键是草稿 id。
_DRAFTS: dict[str, dict] = {}
_DRAFT_TTL_SECONDS = 3600

OPEN_PAGES = {
    "today": "今日",
    "inbox": "收件箱",
    "reports": "报告",
    "action": "行动",
    "learning": "学习（行动页）",
    "settings": "模型设置",
    "sources": "导入来源",
    "import": "导入聊天记录",
    "assistant": "AI 助手",
    "item": "一条记录",
}

GUIDE_TEXT = """今日大脑的真实功能（只按这里说的回答，不要编造不存在的按钮或功能）：

一、四个底部页面
- 今日：看今天进度、生成或查看今天总结、问今天、回顾（最近值得回看的记录）。进度卡有「导入聊天记录」和「看今日总结」；「管理来源」在进度卡右上角。
- 收件箱：查看、搜索记录（顶部搜索框），按来源筛选；点一条记录可看原文、追问/补充背景/整理成问题、编辑、删除、标记「想学」。
- 报告：查看日报、周报、月报。
- 行动：待办（完成后可勾选，也能推迟、置顶、标记误识别）；想学的主题；学习计划（生成草稿、确认保存、勾选步骤）。

二、常用操作在哪
- 手动记一条：右上角「＋」，填内容和标题后保存。
- 导入聊天记录（DeepSeek / Grok）：今日页「导入聊天记录」→ 选软件 → 按提示在对应 App 里导出 → 选导出文件或粘贴内容 → 预览（新增/重复）→ 确认导入。
- 管理来源：今日页「管理来源」；可以添加支持的来源、开启/关闭、改时间。独立版默认用文件导入，不预置自动采集来源。
- 导入文件：目前支持 DeepSeek、Grok 导出的聊天记录文件。
- 添加想学的主题：行动页「加一个想学的主题」，填主题、目标、为什么想学。
- 生成学习计划：行动页在想学主题或学习候选上点生成，确认草稿后保存，之后可以勾选步骤。
- 模型设置：右上角齿轮 → 「模型设置」，填接口地址、模型名、API Key，可测试连接和保存；高级里能调回答长度、回答风格、关闭思考模式。没有配置模型也能记录、查看、导入和生成报告前的手动操作，但生成总结/计划/问助手需要模型。
- AI 助手：右上角「AI」按钮或今日页「打开 AI 助手」；有「问答 / 帮我操作 / 教我使用」三种模式。
- 删除记录、删除来源、删除学习计划、清除模型密钥：这些需要用户自己在页面上点并按确认，AI 助手不能代做。

三、常见问题
- 没有 Key 怎么办：去「设置 → 模型设置」填写你自己的 API Key（提示：服务商官网创建）；不填也能用本地功能。
- 导入后没看到记录：检查预览里是否选了文件、是否点了「确认导入」；今日页的「今天进度」会显示各来源是否失败。
- 总结没生成：看今日页是否提示模型错误（Key/网络/额度）；「重新生成」会调用模型并覆盖当天总结。
- 想找以前的记录：收件箱顶部搜索，或在「报告」里翻日期。
- 添加学习计划：行动页 → 想学主题/学习候选 → 生成计划 → 确认保存。
"""


# ------------------------------------------------------------------ helpers
def redact_text(value, limit: int = 300) -> str:
    """把可能的密钥/令牌替换掉，并压缩空白、截断；日志、日志工具、错误信息都用它。"""
    s = str(value or "")
    s = re.sub(r"sk-[A-Za-z0-9_-]{8,}", "[已脱敏]", s)
    s = re.sub(r"(?i)Bearer\s+[A-Za-z0-9._\-]{8,}", "Bearer [已脱敏]", s)
    s = re.sub(
        r"(?i)(authorization|x-dailymind-token|x-dsh-auth-token|api[_-]?key|token)\s*[:=]\s*[^\s,;\"']+",
        r"\1: [已脱敏]",
        s,
    )
    s = re.sub(r"\s+", " ", s).strip()
    if limit and len(s) > limit:
        s = s[:limit] + "…"
    return s


def _today(cfg: dict) -> str:
    return dm.now_local(cfg).strftime("%Y-%m-%d")


def _iso_now(cfg: dict) -> str:
    return dm.iso(dm.now_local(cfg))


def _date_arg(cfg: dict, args: dict, key: str = "date") -> str:
    day = str(args.get(key) or "").strip()
    if not day:
        return _today(cfg)
    if not re.match(r"^\d{4}-\d{2}-\d{2}$", day):
        raise ValueError("日期格式应为 2026-12-28 这样的写法")
    try:
        datetime.strptime(day, "%Y-%m-%d")
    except ValueError:
        raise ValueError("日期不存在，请检查年月日") from None
    today = _today(cfg)
    if day < "2024-01-01" or day > today:
        raise ValueError("只能查询或生成 2024-01-01 到今天之间的日期")
    return day


def _source_rows(cfg: dict) -> list[dict]:
    payload = dm.build_sources_payload()
    rows = []
    for src in payload.get("sources") or []:
        if not isinstance(src, dict):
            continue
        rows.append(
            {
                "id": src.get("id"),
                "name": src.get("name") or src.get("id"),
                "type": src.get("type"),
                "enabled": bool(src.get("enabled", True)),
                "available": src.get("available", True) is not False,
                "unavailableReason": str(src.get("unavailableReason") or ""),
                "scheduleMode": src.get("scheduleMode"),
                "scheduleTime": src.get("scheduleTime"),
                "intervalHours": src.get("intervalHours"),
                "nextRunAt": src.get("nextRunAt"),
                "lastAt": src.get("lastAt"),
                "lastOk": src.get("lastOk"),
                "lastError": redact_text(src.get("lastError") or "", 200),
            }
        )
    return rows


def _get_source(cfg: dict, source_id: str) -> dict:
    source_id = str(source_id or "").strip()
    for row in _source_rows(cfg):
        if str(row.get("id")) == source_id:
            return row
    raise ValueError("没有这个导入来源，请先用 get_sources 查看来源 id")


def _compact_daily(daily: dict) -> dict:
    sections = []
    for section in daily.get("sections") if isinstance(daily.get("sections"), list) else []:
        if not isinstance(section, dict):
            continue
        rows = []
        for item in section.get("items") if isinstance(section.get("items"), list) else []:
            if not isinstance(item, dict):
                continue
            rows.append(
                {
                    "title": str(item.get("title") or "")[:160],
                    "summary": str(item.get("summary") or "")[:300],
                    "action": str(item.get("action") or "")[:200],
                }
            )
        if rows:
            sections.append(
                {
                    "key": str(section.get("key") or ""),
                    "title": str(section.get("title") or ""),
                    "items": rows[:20],
                }
            )
    return {
        "date": str(daily.get("date") or ""),
        "summary": str(daily.get("summary") or "")[:1200],
        "highlights": [str(x)[:200] for x in (daily.get("highlights") or [])][:5],
        "todos": [str(x)[:200] for x in (daily.get("todos") or [])][:10],
        "sections": sections,
        "generatedAt": str(daily.get("generatedAt") or ""),
        "itemCount": daily.get("itemCount", 0),
        "fallback": bool(daily.get("fallback")),
        "error": redact_text(daily.get("error") or "", 200),
    }


def _plan_rows(cfg: dict) -> list[dict]:
    rows = []
    for plan in dm.list_plans():
        if not isinstance(plan, dict):
            continue
        nodes = [n for n in (plan.get("nodes") or []) if isinstance(n, dict)]
        rows.append(
            {
                "id": plan.get("id"),
                "topic": str(plan.get("topic") or "")[:120],
                "goal": str(plan.get("goal") or "")[:200],
                "status": plan.get("status") or "saved",
                "stepDone": len([n for n in nodes if n.get("done")]),
                "stepTotal": len(nodes),
                "updatedAt": plan.get("updatedAt") or plan.get("savedAt") or "",
                "nodes": [{"title": str(n.get("title") or "")[:120], "done": bool(n.get("done"))} for n in nodes[:12]],
            }
        )
    return rows


def _find_plan(plan_id: str) -> dict:
    plan_id = str(plan_id or "").strip()
    if not re.match(r"^p-[A-Za-z0-9]{1,20}$", plan_id):
        raise ValueError("找不到这份学习计划")
    for plan in dm.list_plans():
        if isinstance(plan, dict) and str(plan.get("id")) == plan_id:
            return plan
    raise ValueError("找不到这份学习计划，可能已经被删除")


def _prune_drafts() -> None:
    now = time.time()
    for did in list(_DRAFTS.keys()):
        entry = _DRAFTS.get(did) or {}
        if now - float(entry.get("at") or 0) > _DRAFT_TTL_SECONDS:
            _DRAFTS.pop(did, None)
    if len(_DRAFTS) > 20:
        for did in sorted(_DRAFTS.keys(), key=lambda k: float((_DRAFTS.get(k) or {}).get("at") or 0))[: len(_DRAFTS) - 20]:
            _DRAFTS.pop(did, None)


# ------------------------------------------------------------------ source logs
def read_source_logs(source_id: str = "", limit: int = DEFAULT_LOG_LIMIT) -> list[str]:
    """读 run.log 尾部并脱敏；过滤访问日志。source_id 为空则不过滤来源。"""
    try:
        limit = int(limit or DEFAULT_LOG_LIMIT)
    except (TypeError, ValueError):
        limit = DEFAULT_LOG_LIMIT
    limit = max(1, min(MAX_SOURCE_LOGS, limit))
    try:
        size = dm.LOG_PATH.stat().st_size
        with open(dm.LOG_PATH, "rb") as fh:
            if size > 65536:
                fh.seek(size - 65536)
            raw = fh.read().decode("utf-8", errors="ignore")
    except OSError:
        return []
    lines = [ln.strip() for ln in raw.splitlines() if ln.strip()]
    lines = [ln for ln in lines if " http " not in f" {ln} "]
    if source_id:
        wanted = {str(source_id).lower(), str(dm.source_name(source_id)).lower()}
        lines = [ln for ln in lines if any(w and w in ln.lower() for w in wanted)]
    return [redact_text(ln, 300) for ln in lines[-limit:]]


# ------------------------------------------------------------ schema helpers
def _obj(properties: dict, required: list[str] | None = None, allow_extra: bool = False) -> dict:
    return {
        "type": "object",
        "properties": properties,
        "required": list(required or []),
        "additionalProperties": bool(allow_extra),
    }


def _s(description: str = "", min_length=None, max_length=None, enum=None) -> dict:
    schema = {"type": "string", "description": description}
    if min_length is not None:
        schema["minLength"] = int(min_length)
    if max_length is not None:
        schema["maxLength"] = int(max_length)
    if enum:
        schema["enum"] = list(enum)
    return schema


def _i(description: str = "", minimum=None, maximum=None) -> dict:
    schema = {"type": "integer", "description": description}
    if minimum is not None:
        schema["minimum"] = int(minimum)
    if maximum is not None:
        schema["maximum"] = int(maximum)
    return schema


def _n(description: str = "", minimum=None, maximum=None) -> dict:
    schema = {"type": "number", "description": description}
    if minimum is not None:
        schema["minimum"] = minimum
    if maximum is not None:
        schema["maximum"] = maximum
    return schema


def _b(description: str = "") -> dict:
    return {"type": "boolean", "description": description}


def _validate_value(schema: dict, value, path: str) -> None:
    if "enum" in schema and value not in schema["enum"]:
        raise ValueError(f"{path}只能是：{'、'.join(str(x) for x in schema['enum'])}")
    kind = schema.get("type")
    if kind == "object":
        if not isinstance(value, dict):
            raise ValueError(f"{path}的格式不对")
        props = schema.get("properties") or {}
        for key in schema.get("required") or []:
            if key not in value or value.get(key) is None:
                raise ValueError(f"缺少 {path}.{key}")
        if schema.get("additionalProperties") is False:
            for key in value:
                if key not in props:
                    raise ValueError(f"不需要的参数 {path}.{key}")
        for key, sub in props.items():
            if key in value and value[key] is not None:
                _validate_value(sub, value[key], f"{path}.{key}")
        return
    if kind == "string":
        if not isinstance(value, str):
            raise ValueError(f"{path}应该是文字")
        if "minLength" in schema and len(value) < int(schema["minLength"]):
            if not value.strip() and int(schema["minLength"]) <= 1:
                raise ValueError(f"{path}不能为空")
            raise ValueError(f"{path}太短了")
        if "maxLength" in schema and len(value) > int(schema["maxLength"]):
            raise ValueError(f"{path}太长了（最多 {int(schema['maxLength'])} 字）")
        return
    if kind == "integer":
        if isinstance(value, bool) or not isinstance(value, int):
            if isinstance(value, float) and value.is_integer():
                return
            raise ValueError(f"{path}应该是整数")
        if "minimum" in schema and value < schema["minimum"]:
            raise ValueError(f"{path}不能小于 {schema['minimum']}")
        if "maximum" in schema and value > schema["maximum"]:
            raise ValueError(f"{path}不能大于 {schema['maximum']}")
        return
    if kind == "number":
        if isinstance(value, bool) or not isinstance(value, (int, float)):
            raise ValueError(f"{path}应该是数字")
        if "minimum" in schema and value < schema["minimum"]:
            raise ValueError(f"{path}不能小于 {schema['minimum']}")
        if "maximum" in schema and value > schema["maximum"]:
            raise ValueError(f"{path}不能大于 {schema['maximum']}")
        return
    if kind == "boolean":
        if not isinstance(value, bool):
            raise ValueError(f"{path}应该是 true 或 false")
        return
    if kind == "array":
        if not isinstance(value, list):
            raise ValueError(f"{path}应该是列表")
        if "minItems" in schema and len(value) < int(schema["minItems"]):
            raise ValueError(f"{path}至少要有 {schema['minItems']} 项")
        if "maxItems" in schema and len(value) > int(schema["maxItems"]):
            raise ValueError(f"{path}最多 {schema['maxItems']} 项")
        item_schema = schema.get("items")
        if isinstance(item_schema, dict):
            for idx, item in enumerate(value):
                _validate_value(item_schema, item, f"{path}[{idx}]")
        return
    # 没写 type 的 schema（如纯 additionalProperties）不限制


# ------------------------------------------------------------------ handlers
def h_get_app_status(cfg: dict, args: dict) -> dict:
    status = dm.load_status()
    inbox = dm.load_inbox()
    today = _today(cfg)
    visible = [it for it in inbox if not dm.is_superseded(it)]
    today_count = sum(1 for it in visible if str(it.get("createdAt") or "").startswith(today))
    summary = status.get("lastSummary") if isinstance(status.get("lastSummary"), dict) else {}
    model = dm.model_public_config(cfg)
    return {
        "ok": True,
        "today": today,
        "inboxCount": len(visible),
        "todayCount": today_count,
        "summaryTime": str(cfg.get("summaryTime") or "12:00"),
        "lastCollectAt": str(status.get("lastCollectAt") or ""),
        "lastSummary": {
            "date": str(summary.get("date") or ""),
            "at": str(summary.get("at") or ""),
            "itemCount": summary.get("itemCount", 0),
            "error": redact_text(summary.get("error") or "", 200),
        },
        "model": {
            "configured": bool(model.get("hasApiKey") or model.get("effectiveAuth") not in {"none", ""}),
            "name": model.get("name") or "",
            "effectiveAuth": model.get("effectiveAuth") or "",
        },
    }


def h_get_today_stats(cfg: dict, args: dict) -> dict:
    day = _date_arg(cfg, args)
    payload = dm.today_payload(cfg, day)
    counts = payload.get("counts") if isinstance(payload.get("counts"), dict) else {}
    sources = []
    failed = []
    if personalize.scope_enabled(cfg, "sources"):
        for src in payload.get("sources") or []:
            if not isinstance(src, dict):
                continue
            row = {
                "name": src.get("label") or dm.source_name(src.get("source")),
                "source": src.get("source"),
                "ok": src.get("ok"),
                "added": src.get("added", 0),
                "at": src.get("at") or "",
                "lastError": redact_text(src.get("error") or "", 200),
            }
            if src.get("pending"):
                row["pending"] = True
            sources.append(row)
            if src.get("ok") is False:
                failed.append(row["name"])
    return {
        "ok": True,
        "date": payload.get("date") or day,
        "counts": {
            "inbox": counts.get("inbox", 0),
            "today": counts.get("today", 0),
            "legacy": counts.get("legacy", 0),
        },
        "sources": sources,
        "failedSources": failed,
        "hasSummary": bool(payload.get("daily")),
        "sourcesHidden": not personalize.scope_enabled(cfg, "sources"),
    }


def h_get_sources(cfg: dict, args: dict) -> dict:
    return {
        "ok": True,
        "summaryTime": str(cfg.get("summaryTime") or "12:00"),
        "sources": _source_rows(cfg),
        "availableTypes": [
            {
                "type": c.get("type"),
                "title": c.get("title"),
                "available": c.get("available", True) is not False,
                "unavailableReason": str(c.get("unavailableReason") or ""),
                "description": str(c.get("description") or "")[:120],
            }
            for c in dm.adapter_catalog()
        ],
    }


def h_get_source_status(cfg: dict, args: dict) -> dict:
    row = _get_source(cfg, args.get("sourceId"))
    return {"ok": True, "source": row}


def h_get_source_logs(cfg: dict, args: dict) -> dict:
    source_id = str(args.get("sourceId") or "").strip()
    if source_id:
        _get_source(cfg, source_id)
    limit = int(args.get("limit") or DEFAULT_LOG_LIMIT)
    lines = read_source_logs(source_id, limit)
    return {
        "ok": True,
        "sourceId": source_id,
        "count": len(lines),
        "lines": lines,
        "note": "" if lines else "没有找到相关日志",
    }


def h_retry_source(cfg: dict, args: dict) -> dict:
    source = _get_source(cfg, args.get("sourceId"))
    if source.get("available") is False:
        reason = source.get("unavailableReason") or "当前版本不支持自动读取"
        raise ValueError(f"这个来源现在不能自动读取：{reason}。可以用「导入聊天记录」选文件导入。")
    with dm.run_guard():
        results = dm.collect_all(cfg, force=True, only=[str(source["id"])])
    entry = (results or {}).get(str(source["id"])) or {}
    if not entry:
        raise RuntimeError("没有读到这个来源，可能它被停用了或者配置有问题")
    if not entry.get("ok"):
        error = redact_text(entry.get("error") or "未知原因", 200)
        if entry.get("skipped"):
            raise ValueError(f"这个来源现在不能自动读取：{error}")
        raise RuntimeError(f"没读到：{error}")
    added = int(entry.get("added") or 0)
    return {
        "ok": True,
        "sourceId": source["id"],
        "name": source.get("name"),
        "added": added,
        "fetched": int(entry.get("fetched") or 0),
        "message": f"已重新读取「{source.get('name') or source['id']}」，新增 {added} 条。",
    }


def h_import_file(cfg: dict, args: dict) -> dict:
    return {
        "ok": True,
        "uiAction": {"type": "open_import"},
        "message": "已打开「导入聊天记录」向导，请选择导出的文件并确认导入。",
    }


def h_add_source(cfg: dict, args: dict) -> dict:
    source_type = str(args.get("type") or "").strip()
    catalog = {str(c.get("type")): c for c in dm.adapter_catalog()}
    meta = catalog.get(source_type)
    if not meta:
        raise ValueError("没有这个导入方式，可以用 get_sources 查看可用类型")
    if meta.get("available") is False:
        raise ValueError(
            f"这个来源在独立版不能自动读取：{meta.get('unavailableReason') or '当前版本不支持'}。可以用「导入聊天记录」选文件导入。"
        )
    payload = {"type": source_type}
    for key in ("name", "enabled", "scheduleMode", "intervalHours", "scheduleDays", "scheduleTime"):
        if key in args:
            payload[key] = args[key]
    if isinstance(args.get("fields"), dict):
        payload["fields"] = args["fields"]
    result = dm.save_source_payload(payload)
    name = str(payload.get("name") or meta.get("defaultName") or source_type)
    return {
        "ok": True,
        "id": result.get("id"),
        "type": source_type,
        "name": name,
        "message": f"已添加导入来源「{name}」。",
    }


def h_get_today_summary(cfg: dict, args: dict) -> dict:
    day = _today(cfg)
    daily = dm.read_daily(day)
    if not daily:
        return {"ok": True, "date": day, "exists": False, "message": "今天还没有生成总结。"}
    return {"ok": True, "date": day, "exists": True, "daily": _compact_daily(daily)}


def h_generate_summary(cfg: dict, args: dict) -> dict:
    day = _date_arg(cfg, args)
    with dm.run_guard():
        data = dm.summarize_day(day, cfg, collect_first=False)
    error = redact_text(data.get("error") or "", 200)
    return {
        "ok": True,
        "date": day,
        "itemCount": data.get("itemCount", 0),
        "summary": str(data.get("summary") or "")[:1000],
        "fallback": bool(data.get("fallback")),
        "error": error,
        "message": f"已重新生成 {day} 的总结。" if not error else f"总结已重新生成，但模型出了点问题：{error}",
    }


def h_get_daily_report(cfg: dict, args: dict) -> dict:
    day = _date_arg(cfg, args)
    daily = dm.read_daily(day)
    if not daily:
        return {"ok": True, "date": day, "exists": False, "message": f"{day} 还没有总结。"}
    return {"ok": True, "date": day, "exists": True, "daily": _compact_daily(daily)}


def h_list_reports(cfg: dict, args: dict) -> dict:
    payload = dm.list_reports()
    return {
        "ok": True,
        "daily": [str(row.get("date")) for row in (payload.get("daily") or [])][:15],
        "weekly": [
            {"id": row.get("id"), "date": row.get("date"), "days": row.get("days")}
            for row in (payload.get("weekly") or [])
        ][:10],
        "monthly": [
            {"id": row.get("id"), "date": row.get("date"), "days": row.get("days")}
            for row in (payload.get("monthly") or [])
        ][:10],
    }


def h_get_report(cfg: dict, args: dict) -> dict:
    kind = str(args.get("type") or "weekly").strip().lower()
    if kind not in {"weekly", "monthly"}:
        raise ValueError("报告类型只能是 weekly（每周）或 monthly（每月）")
    date = str(args.get("date") or "").strip()
    date = _date_arg(cfg, args) if date else None
    report_id = str(args.get("reportId") or "").strip()
    if report_id and not re.match(r"^\d{4}-\d{2}-\d{2}-\d+d$", report_id):
        raise ValueError("报告标识不对，请先用 list_reports 查看")
    try:
        days = int(args.get("days") or (30 if kind == "monthly" else 7))
    except (TypeError, ValueError):
        days = 30 if kind == "monthly" else 7
    days = max(1, min(90, days))
    data = dm.read_report(kind, date, report_id or None, days)
    if not data:
        return {"ok": True, "exists": False, "message": "还没有这份报告，可以先用 generate_weekly_report 生成。"}
    themes = []
    for theme in data.get("themes") if isinstance(data.get("themes"), list) else []:
        if isinstance(theme, dict):
            themes.append(
                {
                    "theme": str(theme.get("theme") or "")[:80],
                    "summary": str(theme.get("summary") or "")[:300],
                }
            )
    return {
        "ok": True,
        "exists": True,
        "type": kind,
        "days": data.get("days", days),
        "summary": str(data.get("summary") or "")[:1200],
        "themes": themes[:8],
        "patterns": [str(x)[:200] for x in (data.get("patterns") or [])][:5],
        "progress": [str(x)[:200] for x in (data.get("progress") or [])][:5],
        "next": [str(x)[:200] for x in (data.get("next") or [])][:5],
        "itemCount": data.get("itemCount", 0),
        "error": redact_text(data.get("error") or "", 200),
    }


def h_generate_weekly_report(cfg: dict, args: dict) -> dict:
    kind = str(args.get("type") or "weekly").strip().lower()
    if kind not in {"weekly", "monthly"}:
        raise ValueError("报告类型只能是 weekly（每周）或 monthly（每月）")
    payload = {"type": kind}
    date = str(args.get("date") or "").strip()
    if date:
        payload["date"] = _date_arg(cfg, args)
    result = dm.generate_report(cfg, payload)
    report = result.get("report") if isinstance(result.get("report"), dict) else {}
    error = redact_text(report.get("error") or "", 200)
    label = "每周" if kind == "weekly" else "每月"
    return {
        "ok": True,
        "type": kind,
        "date": str(report.get("endDate") or report.get("date") or date or _today(cfg)),
        "itemCount": report.get("itemCount", 0),
        "summary": str(report.get("summary") or "")[:1000],
        "error": error,
        "message": f"已生成{label}总结。" if not error else f"{label}总结已生成，但模型出了点问题：{error}",
    }


def h_search_inbox(cfg: dict, args: dict) -> dict:
    term = str(args.get("q") or "").strip()
    if not term:
        raise ValueError("请告诉我要搜索什么词")
    source = str(args.get("source") or "").strip()
    limit = int(args.get("limit") or 8)
    payload = dm.inbox_payload(cfg, term, source, limit, 0, False)
    items = []
    for item in payload.get("items") or []:
        if not isinstance(item, dict):
            continue
        items.append(
            {
                "id": item.get("id"),
                "title": str(item.get("title") or "")[:160],
                "source": dm.source_name(item.get("source")),
                "createdAt": str(item.get("createdAt") or ""),
                "snippet": str(item.get("text") or "")[:180],
            }
        )
    return {
        "ok": True,
        "query": term,
        "total": payload.get("total", 0),
        "items": items,
        "message": "" if items else "没有搜到相关的记录。",
    }


def h_get_item(cfg: dict, args: dict) -> dict:
    item_id = str(args.get("itemId") or "").strip()
    item = dm.find_item(item_id)
    if not item:
        raise ValueError("这条记录已经不在收件库里")
    session = dm.load_thinking(item_id)
    turns = session.get("turns") if isinstance(session.get("turns"), list) else []
    thinking = []
    for turn in turns[-3:]:
        if not isinstance(turn, dict):
            continue
        thinking.append(
            {
                "mode": str(turn.get("mode") or ""),
                "prompt": str(turn.get("prompt") or "")[:200],
                "answer": str(turn.get("answer") or "")[:500],
                "at": str(turn.get("at") or ""),
                "error": redact_text(turn.get("error") or "", 120),
            }
        )
    return {
        "ok": True,
        "item": {
            "id": item.get("id"),
            "title": str(item.get("title") or "")[:200],
            "source": dm.source_name(item.get("source")),
            "kind": str(item.get("kind") or ""),
            "createdAt": str(item.get("createdAt") or ""),
            "url": str(item.get("url") or ""),
            "text": str(item.get("text") or "")[:3000],
        },
        "thinking": thinking,
    }


def h_add_note(cfg: dict, args: dict) -> dict:
    title = str(args.get("title") or "").strip()
    text = str(args.get("text") or "").strip()
    if not title:
        raise ValueError("标题不能为空")
    if not text:
        raise ValueError("内容不能为空")
    url = str(args.get("url") or "").strip()
    if url and not re.match(r"^https?://", url, re.I):
        raise ValueError("链接只能以 http:// 或 https:// 开头")
    kind = str(args.get("kind") or "note").strip().lower()
    if kind not in {"note", "thought", "link"}:
        raise ValueError("记录类型只能是 note / thought / link")
    item = dm.normalize_item(
        {"source": "manual", "kind": kind, "title": title, "text": text, "url": url}, cfg
    )
    added = dm.append_items([item], cfg)
    if added:
        return {
            "ok": True,
            "added": True,
            "itemId": item["id"],
            "title": item["title"],
            "message": "已保存这条记录。",
        }
    return {
        "ok": True,
        "added": False,
        "itemId": item["id"],
        "title": item["title"],
        "message": "收件库里已经有同样的内容，没有重复保存。",
    }


def h_edit_item(cfg: dict, args: dict) -> dict:
    item_id = str(args.get("itemId") or "").strip()
    item = dm.find_item(item_id)
    if not item:
        raise ValueError("这条记录已经不在收件库里")
    payload = {}
    if "title" in args and args.get("title") is not None:
        title = str(args.get("title") or "").strip()
        if not title:
            raise ValueError("标题不能为空")
        payload["title"] = title
    if "text" in args and args.get("text") is not None:
        text = str(args.get("text") or "").strip()
        if not text:
            raise ValueError("正文不能为空")
        payload["text"] = text
    if not payload:
        raise ValueError("没有要修改的内容")
    result = dm.update_item_inbox(cfg, item_id, payload)
    updated = result.get("item") if isinstance(result.get("item"), dict) else {}
    return {
        "ok": True,
        "itemId": item_id,
        "title": str(updated.get("title") or ""),
        "message": "已更新这条记录。",
    }


def h_set_item_want(cfg: dict, args: dict) -> dict:
    item_id = str(args.get("itemId") or "").strip()
    item = dm.find_item(item_id)
    if not item:
        raise ValueError("这条记录已经不在收件库里")
    want = bool(args.get("want"))
    dm.set_item_want(cfg, item_id, want)
    return {
        "ok": True,
        "itemId": item_id,
        "wanted": want,
        "title": str(item.get("title") or "")[:120],
        "message": "已标为想学。" if want else "已取消想学。",
    }


def h_think_about_item(cfg: dict, args: dict) -> dict:
    item_id = str(args.get("itemId") or "").strip()
    item = dm.find_item(item_id)
    if not item:
        raise ValueError("这条记录已经不在收件库里")
    mode = str(args.get("mode") or "followup").strip().lower()
    if mode not in {"followup", "context", "organize"}:
        raise ValueError("思考方式只能是 followup / context / organize")
    text = str(args.get("text") or "").strip()
    if mode != "organize" and not text:
        raise ValueError("先写下你想问或补充的内容")
    result = dm.think_item(cfg, item_id, mode, text)
    turn = result.get("turn") if isinstance(result.get("turn"), dict) else {}
    if not result.get("ok"):
        raise RuntimeError(redact_text(turn.get("error") or "这次没想出来", 200))
    return {
        "ok": True,
        "itemId": item_id,
        "title": str(item.get("title") or "")[:120],
        "mode": mode,
        "answer": str(turn.get("answer") or "")[:1500],
        "message": "已把这次思考记在这条记录下面。",
    }


def h_get_todos(cfg: dict, args: dict) -> dict:
    days = int(args.get("days") or 14)
    rows = dm.todos_payload(cfg, days)
    todos = []
    for row in rows[:40]:
        if not isinstance(row, dict):
            continue
        state = row.get("state") if isinstance(row.get("state"), dict) else {}
        todos.append(
            {
                "key": row.get("key"),
                "title": str(row.get("title") or "")[:160],
                "day": str(row.get("day") or row.get("firstDay") or ""),
                "status": str(state.get("status") or "open"),
                "pinned": bool(state.get("pinned")),
            }
        )
    review = dm.review_queue(cfg)
    return {
        "ok": True,
        "todos": todos,
        "reviewCount": len(review),
        "message": "" if todos else "现在没有待办。",
    }


def h_update_todo(cfg: dict, args: dict) -> dict:
    key = str(args.get("key") or "").strip()
    entry = dm.find_entry(key)
    if not entry:
        raise ValueError("找不到这条待办，可能已经过期；请先查看待办列表再选")
    action = str(args.get("action") or "").strip().lower()
    if action not in {"done", "snooze", "pin", "unpin", "dismiss", "undo"}:
        raise ValueError("不支持的操作")
    days = int(args.get("days") or 3)
    result = dm.apply_action(cfg, key, action, days)
    state = result.get("state") if isinstance(result.get("state"), dict) else {}
    return {
        "ok": True,
        "key": key,
        "title": str(entry.get("title") or "")[:160],
        "action": action,
        "status": str(state.get("status") or "open"),
        "pinned": bool(state.get("pinned")),
        "message": "已更新这条待办。",
    }


def h_create_todo(cfg: dict, args: dict) -> dict:
    title = str(args.get("title") or "").strip()
    if not title:
        raise ValueError("待办内容不能为空")
    note = str(args.get("note") or "").strip()[:200]
    now = dm.now_local(cfg)
    key = "todo:manual:" + dm.sha1short(title)
    actions = dm.read_actions()
    items = actions.setdefault("items", {})
    cur = items.get(key)
    if isinstance(cur, dict) and str(cur.get("status") or "") not in {"done", "dismissed"}:
        return {
            "ok": True,
            "created": False,
            "key": key,
            "title": title[:160],
            "message": "已经有一条内容一样的待办。",
        }
    items[key] = {
        "status": "open",
        "pinned": False,
        "kind": "todo",
        "sectionKey": "manual",
        "sectionTitle": "待办",
        "day": now.strftime("%Y-%m-%d"),
        "title": title[:160],
        "summary": note,
        "createdAt": dm.iso(now),
        "updatedAt": dm.iso(now),
    }
    if not dm.write_actions(actions):
        raise RuntimeError("保存失败，请检查存储目录")
    return {
        "ok": True,
        "created": True,
        "key": key,
        "title": title[:160],
        "message": "已新建一条待办。",
    }


def h_get_learning(cfg: dict, args: dict) -> dict:
    payload = dm.learning_payload(cfg)
    topics = [
        {
            "id": t.get("id"),
            "title": str(t.get("title") or "")[:120],
            "goal": str(t.get("goal") or "")[:200],
            "status": str(t.get("status") or "want"),
            "planId": str(t.get("planId") or ""),
        }
        for t in (payload.get("topics") or [])
        if isinstance(t, dict)
    ]
    candidates = [
        {"title": str(c.get("title") or "")[:120], "goal": str(c.get("goal") or "")[:160], "day": c.get("day")}
        for c in (payload.get("candidates") or [])
        if isinstance(c, dict)
    ][:8]
    return {
        "ok": True,
        "topics": topics[:20],
        "plans": _plan_rows(cfg),
        "candidates": candidates,
        "space": payload.get("space") or [],
    }


def h_add_learning_topic(cfg: dict, args: dict) -> dict:
    title = str(args.get("title") or "").strip()
    if not title:
        raise ValueError("主题不能为空")
    result = dm.update_topics(
        cfg,
        {
            "action": "add",
            "title": title,
            "goal": str(args.get("goal") or ""),
            "why": str(args.get("why") or ""),
        },
    )
    topic = result.get("item") if isinstance(result.get("item"), dict) else {}
    return {
        "ok": True,
        "topicId": topic.get("id"),
        "title": str(topic.get("title") or title),
        "created": bool(result.get("created")),
        "message": "已加入想学。" if result.get("created") else "这个主题已经在想学列表里了。",
    }


def h_generate_learning_plan(cfg: dict, args: dict) -> dict:
    topic = str(args.get("topic") or "").strip()
    topic_id = str(args.get("topicId") or "").strip()
    if not topic and not topic_id:
        raise ValueError("先告诉我想学什么主题")
    payload = {
        "topic": topic,
        "goal": str(args.get("goal") or ""),
        "why": str(args.get("why") or ""),
        "topicId": topic_id,
    }
    result = dm.generate_plan(cfg, payload)
    if not result.get("ok"):
        raise RuntimeError(redact_text(result.get("error") or "计划没有生成出来", 200))
    draft = result.get("draft") if isinstance(result.get("draft"), dict) else {}
    _prune_drafts()
    draft_id = "d-" + uuid.uuid4().hex[:10]
    _DRAFTS[draft_id] = {"draft": draft, "topicId": topic_id, "at": time.time()}
    nodes = draft.get("nodes") if isinstance(draft.get("nodes"), list) else []
    return {
        "ok": True,
        "draftId": draft_id,
        "title": str(draft.get("topic") or topic)[:120],
        "goal": str(draft.get("goal") or "")[:200],
        "summary": str(draft.get("summary") or "")[:300],
        "nodes": [{"title": str(n.get("title") or "")[:120]} for n in nodes if isinstance(n, dict)],
        "message": "学习计划草稿已生成，还没有保存。要保存请告诉我。",
    }


def h_save_learning_plan(cfg: dict, args: dict) -> dict:
    draft_id = str(args.get("draftId") or "").strip()
    _prune_drafts()
    entry = _DRAFTS.get(draft_id)
    if not entry:
        raise ValueError("学习计划草稿已经过期，请重新生成")
    draft = entry.get("draft") if isinstance(entry.get("draft"), dict) else {}
    saved = dm.save_plan(cfg, {"plan": draft, "topicId": entry.get("topicId") or ""})
    _DRAFTS.pop(draft_id, None)
    return {
        "ok": True,
        "planId": saved.get("id"),
        "title": str(saved.get("topic") or "")[:120],
        "message": "学习计划已保存。",
    }


def h_mark_plan_step(cfg: dict, args: dict) -> dict:
    plan = _find_plan(str(args.get("planId") or ""))
    nodes = plan.get("nodes") if isinstance(plan.get("nodes"), list) else []
    index = int(args.get("index", -1))
    if index < 0 or index >= len(nodes):
        raise ValueError("步骤序号超出范围")
    done = bool(args.get("done"))
    updated = dm.update_plan(cfg, {"id": plan["id"], "action": "step", "index": index, "done": done})
    node = (updated.get("nodes") or [])[index] if isinstance(updated.get("nodes"), list) and index < len(updated.get("nodes")) else {}
    return {
        "ok": True,
        "planId": plan["id"],
        "node": str(node.get("title") or "")[:120],
        "done": done,
        "stepDone": updated.get("stepDone"),
        "stepTotal": updated.get("stepTotal"),
        "message": "已更新学习进度。",
    }


def h_open_page(cfg: dict, args: dict) -> dict:
    page = str(args.get("page") or "").strip()
    if page not in OPEN_PAGES:
        raise ValueError("不能打开这个页面")
    if page == "item":
        item_id = str(args.get("itemId") or "").strip()
        item = dm.find_item(item_id)
        if not item:
            raise ValueError("这条记录已经不在收件库里")
        return {
            "ok": True,
            "uiAction": {"type": "open_page", "page": "item", "itemId": item_id},
            "message": "已打开这条记录。",
        }
    return {
        "ok": True,
        "uiAction": {"type": "open_page", "page": page},
        "message": f"已打开「{OPEN_PAGES[page]}」。",
    }


def h_set_summary_time(cfg: dict, args: dict) -> dict:
    value = str(args.get("summaryTime") or "").strip()
    hour, minute = dm.validate_hhmm(value)
    formatted = dm.format_hhmm(hour, minute)
    dm.save_summary_time(formatted)
    return {
        "ok": True,
        "summaryTime": formatted,
        "message": f"已把每天整理总结的时间改为 {formatted}。",
    }


def h_get_categories(cfg: dict, args: dict) -> dict:
    rows = []
    for cat in cfg.get("categories") or []:
        if not isinstance(cat, dict):
            continue
        rows.append(
            {
                "key": str(cat.get("key") or ""),
                "title": str(cat.get("title") or ""),
                "hint": str(cat.get("hint") or ""),
            }
        )
    return {"ok": True, "categories": rows}


def h_update_categories(cfg: dict, args: dict) -> dict:
    raw_categories = args.get("categories")
    rows = personalize.normalize_categories(raw_categories)
    raw = dm.read_raw_config()
    raw["categories"] = rows
    dm.write_config_file(raw)
    return {
        "ok": True,
        "categories": rows,
        "count": len(rows),
        "message": "已更新总结分类；之后的总结会按新分类整理，已有总结不变。",
    }


# ------------------------------------------------------------------ previews
def _pv(title: str, detail: str, consequences: list[str]) -> dict:
    return {"title": title, "detail": detail, "consequences": list(consequences)}


def pv_generate_summary(cfg: dict, args: dict) -> dict:
    day = _date_arg(cfg, args)
    return _pv(
        f"重新生成 {day} 的总结",
        "会调用你的模型服务，按这一天的记录重写总结。",
        ["会调用模型服务", "会覆盖这一天已有的总结"],
    )


def pv_generate_weekly_report(cfg: dict, args: dict) -> dict:
    kind = str(args.get("type") or "weekly").strip().lower()
    label = "每周" if kind == "weekly" else "每月"
    return _pv(
        f"生成{label}总结",
        "会调用你的模型服务并写入报告文件；同一日期已有的报告会被覆盖。",
        ["会调用模型服务", "会覆盖同日期已有的报告"],
    )


def pv_retry_source(cfg: dict, args: dict) -> dict:
    source = _get_source(cfg, args.get("sourceId"))
    return _pv(
        f"重新读取来源「{source.get('name') or source.get('id')}」",
        "会立刻尝试读取这个来源的新记录。",
        ["可能会往收件库新增记录"],
    )


def pv_import_file(cfg: dict, args: dict) -> dict:
    return _pv(
        "打开「导入聊天记录」向导",
        "接下来由你选择文件、预览并确认，才会真正导入。",
        ["这一步不会自动导入任何文件"],
    )


def pv_add_source(cfg: dict, args: dict) -> dict:
    source_type = str(args.get("type") or "").strip()
    catalog = {str(c.get("type")): c for c in dm.adapter_catalog()}
    meta = catalog.get(source_type) or {}
    name = str(args.get("name") or meta.get("defaultName") or source_type)
    return _pv(
        f"添加导入来源「{name}」",
        "会保存一个新的来源配置，之后按设定的时间自动读取。",
        ["会修改来源设置"],
    )


def pv_add_note(cfg: dict, args: dict) -> dict:
    title = str(args.get("title") or "").strip()
    text = str(args.get("text") or "")
    return _pv(
        f"保存这条记录：{title[:40]}",
        f"会以「手动记录」写入收件库，正文 {len(text)} 字。",
        ["会写入收件库"],
    )


def pv_edit_item(cfg: dict, args: dict) -> dict:
    item_id = str(args.get("itemId") or "").strip()
    item = dm.find_item(item_id)
    if not item:
        raise ValueError("这条记录已经不在收件库里")
    changes = []
    if "title" in args and args.get("title") is not None:
        changes.append(f"标题改为「{str(args.get('title') or '').strip()[:40]}」")
    if "text" in args and args.get("text") is not None:
        changes.append(f"正文改为 {len(str(args.get('text') or '').strip())} 字")
    return _pv(
        f"修改记录「{str(item.get('title') or '')[:30]}」",
        "、".join(changes) or "修改这条记录",
        ["修改后原内容会被替换"],
    )


def pv_set_item_want(cfg: dict, args: dict) -> dict:
    item_id = str(args.get("itemId") or "").strip()
    item = dm.find_item(item_id)
    if not item:
        raise ValueError("这条记录已经不在收件库里")
    want = bool(args.get("want"))
    return _pv(
        f"把「{str(item.get('title') or '')[:30]}」{'标为想学' if want else '取消想学'}",
        "只改这条记录的「想学」标记，不会修改原文。",
        ["会修改这条记录的标记"],
    )


def pv_think_about_item(cfg: dict, args: dict) -> dict:
    item_id = str(args.get("itemId") or "").strip()
    item = dm.find_item(item_id)
    if not item:
        raise ValueError("这条记录已经不在收件库里")
    labels = {"followup": "追问", "context": "补充背景", "organize": "整理成问题"}
    mode = str(args.get("mode") or "followup").strip().lower()
    return _pv(
        f"对「{str(item.get('title') or '')[:30]}」{labels.get(mode, '深入思考')}",
        "会调用你的模型服务，并把这次思考记在这条记录下面。",
        ["会调用模型服务", "会写入这条记录的思考历史"],
    )


def pv_update_todo(cfg: dict, args: dict) -> dict:
    key = str(args.get("key") or "").strip()
    entry = dm.find_entry(key)
    if not entry:
        raise ValueError("找不到这条待办，可能已经过期")
    action = str(args.get("action") or "").strip().lower()
    days = int(args.get("days") or 3)
    verbs = {
        "done": "标为完成",
        "snooze": f"推迟 {days} 天",
        "pin": "置顶",
        "unpin": "取消置顶",
        "dismiss": "标记为误识别",
        "undo": "撤销上一次操作",
    }
    return _pv(
        f"把「{str(entry.get('title') or '')[:30]}」{verbs.get(action, '更新状态')}",
        "只改这一条待办/回顾的状态，不会删除记录。",
        ["会修改这条待办的状态"],
    )


def pv_create_todo(cfg: dict, args: dict) -> dict:
    title = str(args.get("title") or "").strip()
    return _pv(
        f"新建待办：{title[:40]}",
        "会加入行动页的待办列表。",
        ["会新增一条待办"],
    )


def pv_add_learning_topic(cfg: dict, args: dict) -> dict:
    title = str(args.get("title") or "").strip()
    return _pv(
        f"添加想学的主题：{title[:40]}",
        "会加入行动页的想学列表。",
        ["会修改想学主题列表"],
    )


def pv_generate_learning_plan(cfg: dict, args: dict) -> dict:
    topic = str(args.get("topic") or "").strip()
    topic_id = str(args.get("topicId") or "").strip()
    if not topic and topic_id:
        for item in dm.load_topics().get("items") or []:
            if isinstance(item, dict) and item.get("id") == topic_id:
                topic = str(item.get("title") or "")
                break
    if not topic:
        raise ValueError("先告诉我想学什么主题")
    return _pv(
        f"为「{topic[:40]}」生成学习计划草稿",
        "会调用你的模型服务生成草稿；这一步不会保存计划。",
        ["会调用模型服务"],
    )


def pv_save_learning_plan(cfg: dict, args: dict) -> dict:
    draft_id = str(args.get("draftId") or "").strip()
    _prune_drafts()
    entry = _DRAFTS.get(draft_id)
    if not entry:
        raise ValueError("学习计划草稿已经过期，请重新生成")
    draft = entry.get("draft") if isinstance(entry.get("draft"), dict) else {}
    nodes = draft.get("nodes") if isinstance(draft.get("nodes"), list) else []
    return _pv(
        f"保存学习计划「{str(draft.get('topic') or '')[:40]}」",
        f"会保存为正式学习计划，共 {len(nodes)} 个节点。",
        ["会写入学习计划列表"],
    )


def pv_mark_plan_step(cfg: dict, args: dict) -> dict:
    plan = _find_plan(str(args.get("planId") or ""))
    nodes = plan.get("nodes") if isinstance(plan.get("nodes"), list) else []
    index = int(args.get("index", -1))
    if index < 0 or index >= len(nodes):
        raise ValueError("步骤序号超出范围")
    node = nodes[index] if isinstance(nodes[index], dict) else {}
    done = bool(args.get("done"))
    return _pv(
        f"把学习计划「{str(plan.get('topic') or '')[:30]}」的第 {index + 1} 步标为{'完成' if done else '未完成'}",
        f"节点：「{str(node.get('title') or '')[:60]}」",
        ["会更新学习进度"],
    )


def pv_set_summary_time(cfg: dict, args: dict) -> dict:
    hour, minute = dm.validate_hhmm(str(args.get("summaryTime") or "").strip())
    formatted = dm.format_hhmm(hour, minute)
    return _pv(
        f"把每天整理总结的时间改为 {formatted}",
        "之后每天到这个时间会自动整理总结。",
        ["会修改每日总结时间"],
    )


def pv_update_categories(cfg: dict, args: dict) -> dict:
    rows = args.get("categories") if isinstance(args.get("categories"), list) else []
    titles = [str((row or {}).get("title") or "") for row in rows if isinstance(row, dict)]
    return _pv(
        "更新总结分类",
        "新分类：" + "、".join(titles[:8]) + f"（共 {len(titles)} 个）。已有总结不变，之后的总结按新分类整理。",
        ["会修改分类设置"],
    )


def pv_open_page(cfg: dict, args: dict) -> dict:
    page = str(args.get("page") or "").strip()
    label = OPEN_PAGES.get(page) or page or "页面"
    return _pv(
        f"打开「{label}」页面",
        "只是切换到你指定的页面，不会修改任何数据。",
        ["只是切换页面，不会改动数据"],
    )


# ------------------------------------------------------------------ registry
def _tool(name: str, description: str, parameters: dict, level: int, title: str, handler, preview=None, confirm: bool = False) -> dict:
    return {
        "name": name,
        "description": description,
        "parameters": parameters,
        "level": int(level),
        "title": title,
        "handler": handler,
        "preview": preview,
        "confirm": bool(confirm),
    }


TOOLS: list[dict] = [
    # ---- 状态与来源
    _tool(
        "get_app_status",
        "查看今天大脑的运行状态：收件库数量、今天新增、最近一次采集和总结、模型是否配置。",
        _obj({}),
        1,
        "查看运行状态",
        h_get_app_status,
    ),
    _tool(
        "get_today_stats",
        "查看某一天收集了多少条记录、各来源是否成功，以及今天是否已有总结。",
        _obj({"date": _s("日期，YYYY-MM-DD；不传就是今天", min_length=10, max_length=10)}),
        1,
        "查看今天的记录统计",
        h_get_today_stats,
    ),
    _tool(
        "get_sources",
        "查看已配置的导入来源、各自是否启用/可用、上次读取结果和下次读取时间。",
        _obj({}),
        1,
        "查看导入来源",
        h_get_sources,
    ),
    _tool(
        "get_source_status",
        "查看某一个导入来源的详情：上次是否成功、失败原因、下次时间。sourceId 从 get_sources 的结果里取。",
        _obj({"sourceId": _s("来源 id，例如 deepseek", min_length=1, max_length=60)}, ["sourceId"]),
        1,
        "查看来源状态",
        h_get_source_status,
    ),
    _tool(
        "get_source_logs",
        "查看最近的来源读取日志（run.log 尾部，已去除访问日志并脱敏），用来排查为什么没读到。",
        _obj(
            {
                "sourceId": _s("来源 id；不传则查看全部来源", max_length=60),
                "limit": _i("最多返回几行，1-50，默认 20", minimum=1, maximum=50),
            }
        ),
        1,
        "查看来源日志",
        h_get_source_logs,
    ),
    _tool(
        "retry_source",
        "立刻重新读取一个来源；只对可用的来源有效，独立版里不可用的来源会说明原因。",
        _obj({"sourceId": _s("来源 id", min_length=1, max_length=60)}, ["sourceId"]),
        2,
        "重新读取来源",
        h_retry_source,
        pv_retry_source,
    ),
    _tool(
        "import_file",
        "打开「导入聊天记录」向导。聊天记录文件必须由用户在文件选择器里选，不能由你提供路径或内容。",
        _obj({}),
        2,
        "打开导入向导",
        h_import_file,
        pv_import_file,
    ),
    _tool(
        "add_source",
        "添加一个导入来源。type 必须是 get_sources 返回的 availableTypes 里的类型；独立版里不可用的类型不能添加。",
        _obj(
            {
                "type": _s("来源类型，例如 deepseek", min_length=1, max_length=40),
                "name": _s("来源显示名称，0-60 字", max_length=60),
                "enabled": _b("是否启用"),
                "scheduleMode": _s("调度方式", enum=["interval", "daily", "days"]),
                "intervalHours": _n("间隔小时，0.1-8760", minimum=0.1, maximum=8760),
                "scheduleDays": _i("每几天，1-365", minimum=1, maximum=365),
                "scheduleTime": _s("每天几点，HH:MM", max_length=5),
                "fields": {"type": "object", "additionalProperties": True, "description": "该来源类型的专属字段"},
            },
            ["type"],
        ),
        2,
        "添加导入来源",
        h_add_source,
        pv_add_source,
    ),
    # ---- 总结与报告
    _tool(
        "get_today_summary",
        "读取今天已经生成的总结（摘要、亮点、待办、分类）。",
        _obj({}),
        1,
        "查看今天的总结",
        h_get_today_summary,
    ),
    _tool(
        "generate_summary",
        "重新生成某一天的总结。会调用模型，并覆盖这一天已有的总结；不传日期就是今天。",
        _obj({"date": _s("日期 YYYY-MM-DD；不传就是今天", min_length=10, max_length=10)}),
        2,
        "重新生成总结",
        h_generate_summary,
        pv_generate_summary,
    ),
    _tool(
        "get_daily_report",
        "读取某一天的总结；不传日期就是今天。",
        _obj({"date": _s("日期 YYYY-MM-DD；不传就是今天", min_length=10, max_length=10)}),
        1,
        "查看某天的总结",
        h_get_daily_report,
    ),
    _tool(
        "list_reports",
        "列出已有哪些日报、周报、月报（只返回日期和标识）。",
        _obj({}),
        1,
        "查看报告列表",
        h_list_reports,
    ),
    _tool(
        "get_report",
        "读取已经生成的周报或月报（摘要、主题、反复出现、进展、下一步）。不传 date 时取最近一次对应日期的报告。",
        _obj(
            {
                "type": _s("报告类型", enum=["weekly", "monthly"]),
                "date": _s("结束日期 YYYY-MM-DD；不传就是今天", min_length=10, max_length=10),
                "days": _i("报告覆盖天数，1-90；不传则周报 7 天、月报 30 天", minimum=1, maximum=90),
                "reportId": _s("报告标识（list_reports 返回的 id），可不传", max_length=40),
            },
            ["type"],
        ),
        1,
        "查看周报/月报",
        h_get_report,
    ),
    _tool(
        "generate_weekly_report",
        "生成每周或每月总结。会调用模型并写入报告文件，同一日期已有报告会被覆盖。",
        _obj(
            {
                "type": _s("报告类型", enum=["weekly", "monthly"]),
                "date": _s("结束日期 YYYY-MM-DD；不传就是今天", min_length=10, max_length=10),
            },
            ["type"],
        ),
        2,
        "生成周报/月报",
        h_generate_weekly_report,
        pv_generate_weekly_report,
    ),
    # ---- 收件库与思考
    _tool(
        "search_inbox",
        "在收件库里按关键词搜索记录（标题、正文、标签）。要查用户以前记过什么、找相关资料时用。",
        _obj(
            {
                "q": _s("搜索词", min_length=1, max_length=100),
                "source": _s("只看某个来源（如 manual、deepseek），可不传", max_length=40),
                "limit": _i("最多返回几条，1-20，默认 8", minimum=1, maximum=20),
            },
            ["q"],
        ),
        1,
        "搜索收件库",
        h_search_inbox,
    ),
    _tool(
        "get_item",
        "读取某一条记录的标题、正文和已有的深入思考；itemId 从搜索结果或待办里取。",
        _obj({"itemId": _s("记录 id", min_length=1, max_length=80)}, ["itemId"]),
        1,
        "查看一条记录",
        h_get_item,
    ),
    _tool(
        "add_note",
        "把一条想法/笔记保存到收件库（来源记为手动记录）。用户说「帮我记一下…」时使用。",
        _obj(
            {
                "title": _s("标题，1-200 字", min_length=1, max_length=200),
                "text": _s("正文，1-8000 字", min_length=1, max_length=8000),
                "kind": _s("记录类型", enum=["note", "thought", "link"]),
                "url": _s("链接（可选，仅 http/https）", max_length=1000),
            },
            ["title", "text"],
        ),
        2,
        "保存一条记录",
        h_add_note,
        pv_add_note,
    ),
    _tool(
        "edit_item",
        "修改某条记录的标题或正文。至少提供标题和正文中的一个。",
        _obj(
            {
                "itemId": _s("记录 id", min_length=1, max_length=80),
                "title": _s("新的标题，1-200 字", min_length=1, max_length=200),
                "text": _s("新的正文，1-8000 字", min_length=1, max_length=8000),
            },
            ["itemId"],
        ),
        2,
        "修改一条记录",
        h_edit_item,
        pv_edit_item,
    ),
    _tool(
        "set_item_want",
        "把某条记录标为「想学」，或取消这个标记。",
        _obj(
            {
                "itemId": _s("记录 id", min_length=1, max_length=80),
                "want": _b("true 表示标为想学，false 表示取消"),
            },
            ["itemId", "want"],
        ),
        2,
        "标记想学",
        h_set_item_want,
        pv_set_item_want,
    ),
    _tool(
        "think_about_item",
        "对某一条记录深入思考：追问（followup）、补充背景（context）或整理成一个值得继续想的问题（organize）。会调用模型并记在这条记录下面。",
        _obj(
            {
                "itemId": _s("记录 id", min_length=1, max_length=80),
                "mode": _s("思考方式", enum=["followup", "context", "organize"]),
                "text": _s("你的追问或补充内容；organize 时可以留空", max_length=4000),
            },
            ["itemId"],
        ),
        2,
        "深入思考这条记录",
        h_think_about_item,
        pv_think_about_item,
    ),
    # ---- 待办与行动
    _tool(
        "get_todos",
        "查看最近的待办和回顾队列。返回的 key 用来更新状态（update_todo）。",
        _obj({"days": _i("看最近几天，1-30，默认 14", minimum=1, maximum=30)}),
        1,
        "查看待办",
        h_get_todos,
    ),
    _tool(
        "update_todo",
        "更新一条待办/回顾的状态：完成、推迟、置顶、取消置顶、标记误识别、撤销上一次操作。key 必须来自 get_todos 或今日总结。",
        _obj(
            {
                "key": _s("条目的 key", min_length=1, max_length=200),
                "action": _s("操作", enum=["done", "snooze", "pin", "unpin", "dismiss", "undo"]),
                "days": _i("推迟天数，1-90，默认 3；只有 snooze 用", minimum=1, maximum=90),
            },
            ["key", "action"],
        ),
        2,
        "更新待办状态",
        h_update_todo,
        pv_update_todo,
    ),
    _tool(
        "create_todo",
        "新建一条待办，会出现在行动页的待办列表里。",
        _obj(
            {
                "title": _s("待办内容，1-160 字", min_length=1, max_length=160),
                "note": _s("备注（可选）", max_length=200),
            },
            ["title"],
        ),
        2,
        "新建待办",
        h_create_todo,
        pv_create_todo,
    ),
    # ---- 学习
    _tool(
        "get_learning",
        "查看想学的主题、学习候选、已保存的学习计划和每个计划的进度。",
        _obj({}),
        1,
        "查看学习计划",
        h_get_learning,
    ),
    _tool(
        "add_learning_topic",
        "把一个主题加入「想学」。之后可以基于它生成学习计划。",
        _obj(
            {
                "title": _s("主题名称，1-120 字", min_length=1, max_length=120),
                "goal": _s("目标（可选）", max_length=300),
                "why": _s("为什么想学（可选）", max_length=300),
            },
            ["title"],
        ),
        2,
        "添加想学的主题",
        h_add_learning_topic,
        pv_add_learning_topic,
    ),
    _tool(
        "generate_learning_plan",
        "为某个主题生成学习计划草稿（会调用模型，但不会保存）。返回的 draftId 用来保存计划（save_learning_plan）。",
        _obj(
            {
                "topic": _s("想学的主题；已有主题可直接传 topicId", max_length=120),
                "topicId": _s("想学主题的 id（可选）", max_length=40),
                "goal": _s("学习目标（可选）", max_length=300),
                "why": _s("为什么想学（可选）", max_length=300),
            }
        ),
        2,
        "生成学习计划草稿",
        h_generate_learning_plan,
        pv_generate_learning_plan,
    ),
    _tool(
        "save_learning_plan",
        "保存刚才生成的学习计划草稿（draftId 来自 generate_learning_plan）。",
        _obj({"draftId": _s("草稿 id", min_length=1, max_length=40)}, ["draftId"]),
        2,
        "保存学习计划",
        h_save_learning_plan,
        pv_save_learning_plan,
    ),
    _tool(
        "mark_plan_step",
        "勾选或取消学习计划里的某一节（index 从 0 开始）。",
        _obj(
            {
                "planId": _s("学习计划 id，例如 p-xxxx", min_length=1, max_length=40),
                "index": _i("第几节，从 0 开始", minimum=0, maximum=11),
                "done": _b("true 表示已完成，false 表示取消完成"),
            },
            ["planId", "index", "done"],
        ),
        2,
        "勾选学习进度",
        h_mark_plan_step,
        pv_mark_plan_step,
    ),
    # ---- 界面与配置
    _tool(
        "open_page",
        "打开 App 里的某个页面（今日、收件箱、报告、行动、学习、来源、导入、AI 助手、设置），或打开某条记录详情。",
        _obj(
            {
                "page": _s("要打开的页面", enum=sorted(OPEN_PAGES.keys())),
                "itemId": _s("当 page=item 时要打开的记录 id", max_length=80),
            },
            ["page"],
        ),
        1,
        "打开页面",
        h_open_page,
        pv_open_page,
        True,
    ),
    _tool(
        "set_summary_time",
        "修改每天自动整理总结的时间（HH:MM）。",
        _obj({"summaryTime": _s("时间，例如 12:00", min_length=4, max_length=5)}, ["summaryTime"]),
        2,
        "修改总结时间",
        h_set_summary_time,
        pv_set_summary_time,
    ),
    _tool(
        "get_categories",
        "查看总结使用的分类（key、名称、说明）。",
        _obj({}),
        1,
        "查看总结分类",
        h_get_categories,
    ),
    _tool(
        "update_categories",
        "更新总结使用的分类（最多 6 个）。会修改分类设置；已有总结不变，之后的总结按新分类整理。",
        _obj(
            {
                "categories": {
                    "type": "array",
                    "description": "完整的新分类列表（至少 1 个、最多 6 个）",
                    "minItems": 1,
                    "maxItems": 6,
                    "items": _obj(
                        {
                            "key": _s("分类标识，小写字母开头，只能字母数字下划线", min_length=1, max_length=24),
                            "title": _s("分类名称，1-20 字", min_length=1, max_length=20),
                            "hint": _s("给模型的说明，0-80 字", max_length=80),
                        },
                        ["key", "title"],
                    ),
                }
            },
            ["categories"],
        ),
        2,
        "更新总结分类",
        h_update_categories,
        pv_update_categories,
    ),
]

TOOLS_BY_NAME: dict[str, dict] = {t["name"]: t for t in TOOLS}


# ------------------------------------------------------------------ public API
def get_tool(name: str) -> dict | None:
    return TOOLS_BY_NAME.get(str(name or ""))


# 工具需要的「AI 能访问的内容」权限：全部开启才允许模型看到和调用该工具。
TOOL_SCOPES: dict[str, tuple[str, ...]] = {
    "get_app_status": ("inbox",),
    "get_today_stats": ("inbox",),
    "get_sources": ("sources",),
    "get_source_status": ("sources",),
    "get_source_logs": ("sources",),
    "retry_source": ("sources",),
    "import_file": (),
    "add_source": ("sources",),
    "get_today_summary": ("reports",),
    "generate_summary": ("inbox", "reports"),
    "get_daily_report": ("reports",),
    "list_reports": ("reports",),
    "get_report": ("reports",),
    "generate_weekly_report": ("inbox", "reports"),
    "search_inbox": ("inbox",),
    "get_item": ("inbox",),
    "add_note": ("inbox",),
    "edit_item": ("inbox",),
    "set_item_want": ("inbox",),
    "think_about_item": ("inbox",),
    "get_todos": ("actions",),
    "update_todo": ("actions",),
    "create_todo": ("actions",),
    "get_learning": ("actions",),
    "add_learning_topic": ("actions",),
    "generate_learning_plan": ("actions", "inbox"),
    "save_learning_plan": ("actions",),
    "mark_plan_step": ("actions",),
    "open_page": (),
    "set_summary_time": (),
    "get_categories": (),
    "update_categories": (),
}


def tool_allowed(cfg: dict, name: str) -> bool:
    scopes = TOOL_SCOPES.get(str(name or ""), ())
    return all(personalize.scope_enabled(cfg, scope) for scope in scopes)


def names_for_mode(mode: str, cfg: dict | None = None) -> set[str]:
    mode = str(mode or "qa").strip().lower()
    if mode == "operate":
        base = {t["name"] for t in TOOLS if t["level"] in (1, 2)}
    else:
        base = {t["name"] for t in TOOLS if t["level"] == 1}
    if cfg is None:
        return base
    return {name for name in base if tool_allowed(cfg, name)}


def schemas_for_mode(mode: str, cfg: dict | None = None) -> list[dict]:
    allowed = names_for_mode(mode, cfg)
    out = []
    for tool in TOOLS:
        if tool["name"] not in allowed:
            continue
        out.append(
            {
                "type": "function",
                "function": {
                    "name": tool["name"],
                    "description": tool["description"],
                    "parameters": tool["parameters"],
                },
            }
        )
    return out


def validate_args(tool: dict, args) -> None:
    if args is None:
        args = {}
    if not isinstance(args, dict):
        raise ValueError("参数应该是对象")
    _validate_value(tool["parameters"], args, "参数")


def call_handler(cfg: dict, tool: dict, args) -> dict:
    if args is None:
        args = {}
    handler = tool.get("handler")
    if not callable(handler):
        raise RuntimeError("这个工具还不能用")
    result = handler(cfg, args)
    if isinstance(result, dict):
        return result
    return {"ok": True, "result": result}


def preview(cfg: dict, tool: dict, args) -> dict:
    fn = tool.get("preview")
    if not callable(fn):
        return {"title": tool.get("title") or "执行操作", "detail": "", "consequences": []}
    pv = fn(cfg, args)
    if not isinstance(pv, dict):
        pv = {}
    return {
        "title": str(pv.get("title") or tool.get("title") or "执行操作")[:120],
        "detail": str(pv.get("detail") or "")[:300],
        "consequences": [str(x)[:120] for x in (pv.get("consequences") or [])][:5],
    }
