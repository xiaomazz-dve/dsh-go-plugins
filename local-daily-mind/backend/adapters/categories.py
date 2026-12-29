"""自建采集来源的「软件类型 / 配置类型」枚举与中文标签（后端唯一来源）。

软件类型说明“这是哪一类软件”，配置类型说明“需要用户准备什么环境”。
枚举固定，不允许随意新增；需要更细的名字时用 softwareTypeCustom 做展示名。
"""

from __future__ import annotations

SOFTWARE_CATEGORY_LABELS = {
    "work_agent": "工作类 Agent",
    "ai_chat": "AI 聊天软件",
    "knowledge_base": "知识笔记库",
    "content_feed": "内容/信息流平台",
    "local_system_other": "本地/系统及其他",
}
DEFAULT_SOFTWARE_CATEGORY = "local_system_other"

CONFIG_TYPE_LABELS = {
    "local_directory": "本机目录直读",
    "official_cli": "官方 CLI",
    "virtual_screen_a11y": "虚拟屏 + 无障碍读屏",
    "virtual_screen_vpn": "虚拟屏读屏 + VPN",
    "official_api": "官方 API / Token",
    "file_export": "导出文件导入",
    "link_share": "链接 / 分享 / 剪贴板",
    "lan_service": "局域网 / 自建服务",
}


def software_category_label(category) -> str:
    key = str(category or "").strip()
    return SOFTWARE_CATEGORY_LABELS.get(key, SOFTWARE_CATEGORY_LABELS[DEFAULT_SOFTWARE_CATEGORY])


def software_type_label(category, custom="") -> str:
    text = str(custom or "").strip()
    if text:
        return text
    return software_category_label(category)


def config_type_label(config_type) -> str:
    key = str(config_type or "").strip()
    return CONFIG_TYPE_LABELS.get(key, "")


def display_meta(standalone, custom_override="") -> dict:
    """把 META.standalone / 配置覆盖整理成界面要用的字段（含中文标签）。"""
    st = standalone if isinstance(standalone, dict) else {}
    category = str(st.get("softwareCategory") or DEFAULT_SOFTWARE_CATEGORY).strip()
    if category not in SOFTWARE_CATEGORY_LABELS:
        category = DEFAULT_SOFTWARE_CATEGORY
    override = str(custom_override or "").strip()
    custom = override or str(st.get("softwareTypeCustom") or "").strip()
    config_type = str(st.get("configType") or "").strip()
    return {
        "softwareCategory": category,
        "softwareTypeCustom": custom,
        "softwareTypeLabel": software_type_label(category, custom),
        "configType": config_type,
        "configTypeLabel": config_type_label(config_type),
        "dependencySummary": str(st.get("dependencySummary") or "").strip(),
    }
