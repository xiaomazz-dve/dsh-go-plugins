"""今日大脑 · 个人化与隐私控制（阶段 5）。

- 个人化：AI 名称 / 性格 / 额外要求 / 完整提示词 / 首页卡片 / 主题 / 分类；
- 隐私：AI 总开关、首次把记录发给模型前的确认、AI 能访问哪几类内容；
- 所有字段都存本地 config.json，不含任何密钥；校验失败返回中文错误，不覆盖旧值。
"""

from __future__ import annotations

import copy
import re
from datetime import datetime

PERSONALITIES = {
    "concise": "简洁",
    "warm": "温和",
    "direct": "直接",
    "humorous": "幽默",
}
DEFAULT_PERSONALITY = "warm"
PERSONALITY_TEXT = {
    "concise": "回答尽量简洁，先给结论和要点，少铺垫。",
    "warm": "语气温和、耐心，先接住对方的感受，再给建议。",
    "direct": "说话直接、不绕弯子，指出问题要清楚明确，但不对人。",
    "humorous": "语气可以轻松一点，偶尔幽默，但事实和建议必须准确，不拿严肃的事开玩笑。",
}

THEMES = ("system", "light", "dark")
HOME_CARDS = ("progress", "summary", "ask", "review")
HOME_CARD_TITLES = {
    "progress": "今天进度",
    "summary": "今天的总结",
    "ask": "问今天",
    "review": "回顾",
}

AI_SCOPES = {
    "inbox": {
        "title": "收件箱记录",
        "hint": "允许 AI 读取和搜索你的记录；关闭后无法搜索、查看或整理记录。",
        "default": True,
    },
    "reports": {
        "title": "报告与总结",
        "hint": "允许 AI 读取日报、周报、月报和已有总结。",
        "default": True,
    },
    "actions": {
        "title": "行动与学习",
        "hint": "允许 AI 读取待办、想学的主题和学习计划。",
        "default": True,
    },
    "sources": {
        "title": "导入来源状态",
        "hint": "允许 AI 查看导入来源、最近读取结果和来源日志。",
        "default": False,
    },
}

DEFAULT_PERSONALIZATION = {
    "aiName": "AI 助手",
    "personality": DEFAULT_PERSONALITY,
    "extraInstructions": "",
    "systemPrompt": "",
    "theme": "system",
    "homeCards": list(HOME_CARDS),
    "homeHidden": [],
}

DEFAULT_PRIVACY = {
    "aiEnabled": True,
    "aiConsent": True,
    "aiConsentAt": "",
    "aiAccess": {key: bool(meta["default"]) for key, meta in AI_SCOPES.items()},
}

MAX_AI_NAME = 12
MAX_EXTRA = 2000
MAX_SYSTEM_PROMPT = 8000


def default_categories() -> list[dict]:
    """内置默认分类（从 daily_mind 的默认配置取拷贝，避免两处漂移）。"""
    import daily_mind as dm

    return copy.deepcopy(dm.DEFAULT_CONFIG.get("categories") or [])


# ------------------------------------------------------------------ normalize
def _clean_text(value, limit: int, allow_newlines: bool = True) -> str:
    text = str(value if value is not None else "")
    text = text.replace("\r\n", "\n").replace("\r", "\n")
    text = "".join(
        ch for ch in text if ch == "\n" or ch == "\t" or ord(ch) >= 32
    )
    if not allow_newlines:
        text = " ".join(text.split())
    text = text.strip()
    if len(text) > limit:
        text = text[:limit]
    return text


def effective_personalization(cfg: dict) -> dict:
    raw = (cfg or {}).get("personalization")
    raw = raw if isinstance(raw, dict) else {}
    out = copy.deepcopy(DEFAULT_PERSONALIZATION)
    name = _clean_text(raw.get("aiName"), MAX_AI_NAME, allow_newlines=False)
    if name:
        out["aiName"] = name
    personality = str(raw.get("personality") or "").strip().lower()
    if personality in PERSONALITIES:
        out["personality"] = personality
    out["extraInstructions"] = _clean_text(raw.get("extraInstructions"), MAX_EXTRA)
    out["systemPrompt"] = _clean_text(raw.get("systemPrompt"), MAX_SYSTEM_PROMPT)
    theme = str(raw.get("theme") or "").strip().lower()
    if theme in THEMES:
        out["theme"] = theme
    out["homeCards"] = _normalize_home_order(raw.get("homeCards"))
    out["homeHidden"] = _normalize_home_hidden(raw.get("homeHidden"))
    return out


def _normalize_home_order(value) -> list[str]:
    order: list[str] = []
    if isinstance(value, list):
        for item in value:
            key = str(item or "").strip()
            if key in HOME_CARDS and key not in order:
                order.append(key)
    for key in HOME_CARDS:
        if key not in order:
            order.append(key)
    return order


def _normalize_home_hidden(value) -> list[str]:
    hidden: list[str] = []
    if isinstance(value, list):
        for item in value:
            key = str(item or "").strip()
            if key in HOME_CARDS and key != "progress" and key not in hidden:
                hidden.append(key)
    return hidden


def effective_privacy(cfg: dict) -> dict:
    raw = (cfg or {}).get("privacy")
    raw = raw if isinstance(raw, dict) else {}
    out = copy.deepcopy(DEFAULT_PRIVACY)
    if isinstance(raw.get("aiEnabled"), bool):
        out["aiEnabled"] = raw["aiEnabled"]
    if isinstance(raw.get("aiConsent"), bool):
        out["aiConsent"] = raw["aiConsent"]
    out["aiConsentAt"] = str(raw.get("aiConsentAt") or "")
    access = raw.get("aiAccess") if isinstance(raw.get("aiAccess"), dict) else {}
    for key in AI_SCOPES:
        if isinstance(access.get(key), bool):
            out["aiAccess"][key] = access[key]
    return out


def personalization_payload(cfg: dict) -> dict:
    p = effective_personalization(cfg)
    return {
        "ok": True,
        "personalization": p,
        "meta": {
            "personalities": [
                {"key": key, "label": label} for key, label in PERSONALITIES.items()
            ],
            "themes": list(THEMES),
            "homeCards": [
                {"key": key, "title": HOME_CARD_TITLES.get(key, key)} for key in HOME_CARDS
            ],
            "maxAiName": MAX_AI_NAME,
            "maxExtra": MAX_EXTRA,
            "maxSystemPrompt": MAX_SYSTEM_PROMPT,
            "canHide": [key for key in HOME_CARDS if key != "progress"],
        },
    }


# ------------------------------------------------------------------ categories
def normalize_categories(raw_categories) -> list[dict]:
    if not isinstance(raw_categories, list) or not raw_categories:
        raise ValueError("至少要保留一个分类")
    if len(raw_categories) > 6:
        raise ValueError("分类最多 6 个")
    rows: list[dict] = []
    seen: set[str] = set()
    for item in raw_categories:
        if not isinstance(item, dict):
            raise ValueError("分类格式不对")
        key = str(item.get("key") or "").strip()
        title = _clean_text(item.get("title"), 40, allow_newlines=False)
        hint = _clean_text(item.get("hint"), 160, allow_newlines=False)
        if not re.match(r"^[a-z][a-z0-9_]{0,23}$", key):
            raise ValueError("分类标识只能用小写字母、数字和下划线，且以字母开头")
        if key in seen:
            raise ValueError("分类标识不能重复")
        seen.add(key)
        if not title:
            raise ValueError("分类名称不能为空")
        if len(title) > 20:
            raise ValueError("分类名称最多 20 个字")
        if len(hint) > 80:
            raise ValueError("分类说明最多 80 个字")
        rows.append({"key": key, "title": title, "hint": hint})
    return rows


def categories_payload(cfg: dict) -> dict:
    rows = []
    for cat in (cfg or {}).get("categories") or []:
        if not isinstance(cat, dict):
            continue
        rows.append(
            {
                "key": str(cat.get("key") or ""),
                "title": str(cat.get("title") or ""),
                "hint": str(cat.get("hint") or ""),
            }
        )
    return {
        "ok": True,
        "categories": rows,
        "defaults": default_categories(),
        "limits": {"maxCount": 6, "maxTitle": 20, "maxHint": 80},
    }


def save_categories(payload) -> dict:
    import daily_mind as dm

    rows = normalize_categories(payload)
    raw = dm.read_raw_config()
    raw["categories"] = rows
    dm.write_config_file(raw)
    return categories_payload(dm.load_config())


# ------------------------------------------------------------------ save
def save_personalization(payload) -> dict:
    import daily_mind as dm

    payload = payload if isinstance(payload, dict) else {}
    raw = dm.read_raw_config()
    # 用 load_config 读当前值：它已经合并了独立/插件模式各自的默认值
    cur = effective_personalization(dm.load_config())
    out = copy.deepcopy(cur)
    if "aiName" in payload:
        name = _clean_text(payload.get("aiName"), MAX_AI_NAME, allow_newlines=False)
        out["aiName"] = name or DEFAULT_PERSONALIZATION["aiName"]
    if "personality" in payload:
        personality = str(payload.get("personality") or "").strip().lower()
        if personality not in PERSONALITIES:
            raise ValueError("没有这个 AI 性格，请从「简洁 / 温和 / 直接 / 幽默」里选")
        out["personality"] = personality
    if "extraInstructions" in payload:
        extra = _clean_text(payload.get("extraInstructions"), MAX_EXTRA)
        if len(str(payload.get("extraInstructions") or "")) > MAX_EXTRA:
            raise ValueError(f"额外要求最多 {MAX_EXTRA} 个字")
        out["extraInstructions"] = extra
    if "systemPrompt" in payload:
        prompt = _clean_text(payload.get("systemPrompt"), MAX_SYSTEM_PROMPT)
        if len(str(payload.get("systemPrompt") or "")) > MAX_SYSTEM_PROMPT:
            raise ValueError(f"完整提示词最多 {MAX_SYSTEM_PROMPT} 个字")
        out["systemPrompt"] = prompt
    if "theme" in payload:
        theme = str(payload.get("theme") or "").strip().lower()
        if theme not in THEMES:
            raise ValueError("主题只能是跟随系统、浅色或深色")
        out["theme"] = theme
    if "homeCards" in payload:
        order = _normalize_home_order(payload.get("homeCards"))
        out["homeCards"] = order
    if "homeHidden" in payload:
        out["homeHidden"] = _normalize_home_hidden(payload.get("homeHidden"))
    if "resetPrompt" in payload and payload.get("resetPrompt"):
        out["extraInstructions"] = ""
        out["systemPrompt"] = ""
        out["personality"] = DEFAULT_PERSONALITY
    raw["personalization"] = out
    dm.write_config_file(raw)
    return personalization_payload(dm.load_config())


def save_privacy(payload) -> dict:
    import daily_mind as dm

    payload = payload if isinstance(payload, dict) else {}
    raw = dm.read_raw_config()
    cur = effective_privacy(dm.load_config())
    out = copy.deepcopy(cur)
    if "aiEnabled" in payload:
        out["aiEnabled"] = bool(payload.get("aiEnabled"))
    access = payload.get("aiAccess")
    if isinstance(access, dict):
        for key in AI_SCOPES:
            if key in access and isinstance(access.get(key), bool):
                out["aiAccess"][key] = access[key]
    if "aiConsent" in payload:
        granted = bool(payload.get("aiConsent"))
        out["aiConsent"] = granted
        out["aiConsentAt"] = (
            datetime.now().astimezone().isoformat(timespec="seconds") if granted else ""
        )
    raw["privacy"] = out
    dm.write_config_file(raw)
    return privacy_payload(dm.load_config())


# ------------------------------------------------------------------ gate / scope
def ai_gate(cfg: dict, feature: str = "") -> dict | None:
    """需要调用模型发用户数据的操作前检查；返回错误对象或 None。"""
    priv = effective_privacy(cfg)
    if not priv["aiEnabled"]:
        return {
            "errorKind": "ai-disabled",
            "error": "AI 助手已关闭。你仍然可以记录、查看、编辑和导出本地内容；需要时可在「设置 → AI 助手」重新打开。",
        }
    if not priv["aiConsent"]:
        return {
            "errorKind": "consent-required",
            "error": "使用 AI 前需要先确认：记录内容会发给你配置的模型服务。请在「设置 → 隐私与 AI」点一次「同意并启用」。",
        }
    return None


def scope_enabled(cfg: dict, scope: str) -> bool:
    priv = effective_privacy(cfg)
    if scope not in AI_SCOPES:
        return True
    return bool(priv["aiAccess"].get(scope, AI_SCOPES[scope]["default"]))


# ------------------------------------------------------------------ prompts
def persona_suffix(cfg: dict) -> str:
    """给「整理/总结/问答/计划」的 system 提示追加用户的额外要求。

    默认不追加任何内容（老用户行为与提示词完全不变）；AI 名称、性格和完整提示词
    只作用于 AI 助手（见 assistant_identity），避免意外改变日报/周报的稳定输出。
    """
    p = effective_personalization(cfg)
    lines = []
    if p["extraInstructions"]:
        lines.append("- 用户的额外要求：" + p["extraInstructions"])
    if not lines:
        return ""
    return (
        "\n\n表达偏好（只影响语气和表达方式；不得改变上面要求的输出格式、事实与安全规则）：\n"
        + "\n".join(lines)
    )


def assistant_identity(cfg: dict, today_text: str) -> str:
    """AI 助手的身份提示：支持 AI 名称、性格、额外要求与高级完整提示词。"""
    p = effective_personalization(cfg)
    if p["systemPrompt"]:
        base = p["systemPrompt"].replace("{name}", p["aiName"]).replace("{today}", today_text)
        return base.strip()
    parts = [f"你是「今日大脑」App 里的 AI 助手，名字叫「{p['aiName']}」。现在是 {today_text}。"]
    label = PERSONALITIES.get(p["personality"], "")
    text = PERSONALITY_TEXT.get(p["personality"], "")
    if text:
        parts.append(f"说话风格（{label}）：{text}")
    if p["extraInstructions"]:
        parts.append("用户的额外要求：" + p["extraInstructions"])
    return "\n".join(parts)


# ------------------------------------------------------------------ notice / payload
def privacy_notice(cfg: dict) -> dict:
    model = (cfg or {}).get("model") if isinstance((cfg or {}).get("model"), dict) else {}
    base = str(model.get("baseUrl") or "")
    name = str(model.get("name") or "")
    return {
        "summary": "记录、报告、待办、学习计划和设置主要保存在这台手机上，不需要注册账号，也没有广告或使用统计。只有你主动使用 AI 或得到大脑采集时，相关数据才会发往你配置的服务。",
        "local": "记录、报告、待办、学习计划、AI 对话和设置保存在应用私有目录；你主动导出备份时，备份文件才会由你保存到选择的位置。",
        "sent": [
            {
                "feature": "得到大脑采集",
                "data": "向你配置的得到大脑官方接口请求笔记列表和正文；会发送得到大脑 API Key 用于身份验证，不会发送收件箱里的其他内容。",
            },
            {
                "feature": "生成今日/每周/每月总结",
                "data": "所选时间范围内的记录（标题、正文节选、链接、来源、时间）和你设置的分类；只发这个范围内的，不会发整个收件箱。",
            },
            {
                "feature": "问今天",
                "data": "当天的总结、当天记录的节选和你的问题。",
            },
            {
                "feature": "深入思考 / 单条总结",
                "data": "这一条记录的正文节选，以及你之前的追问和回答。",
            },
            {
                "feature": "生成学习计划",
                "data": "想学的主题、目标和起因，以及和主题相关的几条记录节选。",
            },
            {
                "feature": "AI 助手",
                "data": "你的问题、当前对话上下文，以及它按「AI 能访问的内容」权限查到的内容。",
            },
        ],
        "neverSent": [
            "得到大脑 API Key（保存在系统安全存储，只在请求得到大脑接口时用于认证）",
            "模型密钥（保存在系统密钥库，只在你发起 AI 请求时用于认证）",
            "不在本次处理范围内的其他记录",
            "整个数据库或全部收件箱",
        ],
        "provider": {
            "configured": bool(base and (str(model.get("name") or "") or base)),
            "baseUrl": base,
            "model": name,
        },
        "permissions": [
            {
                "name": "网络",
                "purpose": "用于调用你自己配置的模型服务和得到大脑官方接口；不联网也能记录、查看和整理本地内容。",
            },
            {
                "name": "所有文件访问",
                "purpose": "用于首次从旧版共享目录导入数据，或导入、导出你主动选择的文件；拒绝后仍可使用应用私有目录和系统文件选择器。",
            },
            {
                "name": "后台任务",
                "purpose": "用于按你设置的时间执行来源采集和定时任务；不开启也不影响手动使用。",
            },
        ],
    }


def privacy_payload(cfg: dict) -> dict:
    priv = effective_privacy(cfg)
    p = effective_personalization(cfg)
    return {
        "ok": True,
        "privacy": priv,
        "aiName": p["aiName"],
        "scopes": [
            {
                "key": key,
                "title": meta["title"],
                "hint": meta["hint"],
                "default": bool(meta["default"]),
                "enabled": bool(priv["aiAccess"].get(key, meta["default"])),
            }
            for key, meta in AI_SCOPES.items()
        ],
        "notice": privacy_notice(cfg),
    }
