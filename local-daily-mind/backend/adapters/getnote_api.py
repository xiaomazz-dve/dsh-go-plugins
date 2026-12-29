"""得到大脑官方 OpenAPI 客户端（纯标准库，无第三方依赖）。

接口来自 getnote CLI 开源实现（internal/client/client.go）：
- Base URL: https://openapi.biji.com
- 鉴权：Authorization: <api_key>（裸 Key，无 Bearer 前缀），X-Client-ID: 应用 Client ID
- 列表：GET /open/api/v1/resource/note/list?limit=&cursor=
- 详情：GET /open/api/v1/resource/note/detail?id=

安全约定：不在异常、日志或返回值里放明文 API Key；错误只给出截断、脱敏后的中文说明。
"""

from __future__ import annotations

import json
import os
import re
import urllib.error
import urllib.request
from urllib.parse import urlencode

API_BASE_URL = "https://openapi.biji.com"
# 得到大脑开放接口要求带上签发 API Key 时的 OAuth 客户端标识。
# 取自官方 getnote-cli 开源实现（cmd/auth/auth.go 的 productionOAuthClientID）；
# 这不是密钥，API Key 本身仍然只放在 Authorization 头和加密存储里。
DEFAULT_CLIENT_ID = "cli_a1b2c3d4e5f6789012345678abcdef90"
KEY_URL = "https://www.biji.com/openapi?tab=keys"
LIST_PATH = "/open/api/v1/resource/note/list"
DETAIL_PATH = "/open/api/v1/resource/note/detail"
REQUEST_TIMEOUT = 20
MAX_RESPONSE_BYTES = 8 * 1024 * 1024
MAX_ERROR_BYTES = 64 * 1024
MAX_ERROR_TEXT = 160
_USER_AGENT = "DailyMind/1.0"

_key_provider = None
_standalone_provider = None


class GetnoteError(RuntimeError):
    """得到大脑接口错误：message 已经是可展示的中文、已脱敏文本。"""

    def __init__(
        self,
        message: str,
        *,
        status: int = 0,
        code=None,
        reason: str = "",
        kind: str = "api",
        retry_after: int = 0,
    ) -> None:
        text = sanitize_error(message)
        super().__init__(text)
        self.message = text
        self.status = int(status or 0)
        self.code = code
        self.reason = str(reason or "")
        self.kind = str(kind or "api")
        self.retry_after = int(retry_after or 0)


def configure_runtime(key_provider=None, standalone_provider=None) -> None:
    """由 daily_mind 注入密钥读取（按模式）与独立版判断函数。"""
    global _key_provider, _standalone_provider
    _key_provider = key_provider if callable(key_provider) else None
    _standalone_provider = standalone_provider if callable(standalone_provider) else None


def is_standalone_mode() -> bool:
    if _standalone_provider is not None:
        try:
            return bool(_standalone_provider())
        except Exception:  # noqa: BLE001
            pass
    return os.environ.get("DAILY_MIND_STANDALONE") == "1"


def resolve_api_key(config=None) -> str:
    """优先用 daily_mind 注入的读取函数；直接调用适配器时回退环境变量。

    注意：不读取 config.json，也不自己读任何明文密钥文件。
    """
    if _key_provider is not None:
        try:
            return str(_key_provider(config if isinstance(config, dict) else {}) or "").strip()
        except Exception:  # noqa: BLE001
            return ""
    return os.environ.get("GETNOTE_API_KEY", "").strip()


def resolve_client_id(config=None, client_id=None) -> str:
    """显式参数 > 已保存的 config.dedaoClientId > 官方 CLI 默认 Client ID。"""
    if isinstance(client_id, str) and client_id.strip():
        return client_id.strip()
    if isinstance(config, dict):
        direct = config.get("dedaoClientId")
        if isinstance(direct, str) and direct.strip():
            return direct.strip()
    return DEFAULT_CLIENT_ID


_BEARER_RE = re.compile(r"(?i)Bearer\s+[A-Za-z0-9._\-]{4,}")
_KEY_ID_RE = re.compile(r"^[0-9a-fA-F]{24}$")


def scrubbed(text, api_key: str = "") -> str:
    """去掉文本里的 API Key 与 Bearer 凭证。"""
    out = str(text or "")
    key = str(api_key or "").strip()
    if key:
        out = out.replace(key, "[已脱敏]")
    out = _BEARER_RE.sub("Bearer [已脱敏]", out)
    return out


def sanitize_error(text, api_key: str = "") -> str:
    """错误文本统一压缩空白并去掉密钥。"""
    out = scrubbed(text, api_key)
    return re.sub(r"\s+", " ", out).strip()


def _clip(text, limit: int = MAX_ERROR_TEXT) -> str:
    value = str(text or "").strip()
    if len(value) <= limit:
        return value
    return value[: max(0, limit - 1)] + "…"


def _int_or_none(value):
    try:
        if value is None or value == "":
            return None
        return int(float(value))
    except (TypeError, ValueError):
        return None


def _parse_retry_after(value) -> int:
    if value is None:
        return 0
    text = str(value).strip()
    if not text:
        return 0
    try:
        return max(0, int(float(text)))
    except (TypeError, ValueError):
        return 0


def _friendly_error(status: int, err, api_key: str = "", retry_after: int = 0, header_retry: int = 0):
    """把上游 error 对象整理成（中文消息, kind）；绝不拼接完整响应或请求头。"""
    err = err if isinstance(err, dict) else {}
    code = err.get("code")
    code_int = _int_or_none(code)
    reason = str(err.get("reason") or "").strip()
    message = str(err.get("message") or "").strip()
    low = f"{reason} {message}".lower()
    err_retry = _int_or_none(err.get("retry_after_seconds")) or 0
    retry = max(int(retry_after or 0), int(header_retry or 0), int(err_retry or 0))
    retry = max(0, min(retry, 86400))
    retryable = bool(err.get("retryable"))
    membership = bool(err.get("membership_url"))
    if (
        status == 429
        or code_int == 429
        or retry > 0
        or "rate limit" in low
        or "rate_limit" in low
        or "too many" in low
        or "频繁" in low
    ):
        wait = f"{retry} 秒" if retry > 0 else "稍后"
        return f"得到大脑请求太频繁，请{wait}后再试", "rate_limit", retry
    if (
        status == 401
        or code_int == 401
        or any(
            token in low
            for token in (
                "unauthorized",
                "invalid api key",
                "invalid_api_key",
                "api key is invalid",
                "authentication failed",
                "api key 无效",
                "未授权",
                "invalid client",
                "invalid_client",
                "client id",
                "client_id",
            )
        )
    ):
        return (
            "得到大脑 API Key 或 Client ID 可能不对或不匹配，请重新获取并填写"
            "（API Key 是创建时显示的完整密钥，不是 Key ID）",
            "auth",
            retry,
        )
    if membership or "membership" in low or "会员" in low:
        return "这个功能需要开通得到大脑会员，请到得到大脑开通后再试", "membership", retry
    if status == 403 or code_int == 403:
        return "得到大脑拒绝访问：API Key 或 Client ID 可能不对或不匹配，请重新获取并填写", "forbidden", retry
    if status >= 500 or retryable:
        return "得到大脑服务暂时不可用，请稍后再试", "server", retry
    if not message and not reason and not status:
        return "得到大脑请求失败，请稍后再试", "api", retry
    detail = _clip(sanitize_error(message or reason, api_key))
    return ("得到大脑返回错误" + (f"：{detail}" if detail else "")), "api", retry


def _make_error(payload, status: int, api_key: str = "", retry_header=None) -> GetnoteError:
    err = payload.get("error") if isinstance(payload, dict) else None
    err = err if isinstance(err, dict) else {}
    header_retry = _parse_retry_after(retry_header)
    message, kind, retry = _friendly_error(
        status, err, api_key, retry_after=0, header_retry=header_retry
    )
    return GetnoteError(
        message,
        status=status,
        code=err.get("code"),
        reason=str(err.get("reason") or ""),
        kind=kind,
        retry_after=retry,
    )


def _decode_json(raw):
    try:
        if isinstance(raw, str):
            raw = raw.encode("utf-8", "replace")
        return json.loads(bytes(raw or b"").decode("utf-8", "replace") or "{}")
    except (ValueError, TypeError):
        return None


def _response_retry_header(response):
    try:
        headers = getattr(response, "headers", None)
        if headers is None:
            return None
        return headers.get("Retry-After") or headers.get("retry-after")
    except Exception:  # noqa: BLE001
        return None


def _raise_http_error(status: int, raw, api_key: str, retry_header) -> None:
    payload = _decode_json(raw)
    if isinstance(payload, dict) and (
        payload.get("success") is False or isinstance(payload.get("error"), dict)
    ):
        raise _make_error(payload, status, api_key, retry_header)
    header_retry = _parse_retry_after(retry_header)
    message, kind, retry = _friendly_error(
        status, {}, api_key, header_retry=header_retry
    )
    raise GetnoteError(
        message, status=status, kind=kind, retry_after=retry
    )


def _request_json(
    path: str,
    api_key: str,
    params: dict | None = None,
    *,
    client_id=None,
    config=None,
    timeout: int = REQUEST_TIMEOUT,
) -> dict:
    key = str(api_key or "").strip()
    if not key:
        raise GetnoteError(
            "还没有填写得到大脑 API Key，请先在「采集 → 得到大脑」里填写",
            kind="missing-key",
        )
    if _KEY_ID_RE.match(key):
        raise GetnoteError(
            "这串看起来是 Key ID（24 位编号），不是 API Key；"
            "请填创建 API Key 时显示的完整密钥",
            kind="key-id",
        )
    query = urlencode(
        {str(k): str(v) for k, v in (params or {}).items() if v not in (None, "")}
    )
    url = API_BASE_URL.rstrip("/") + path
    if query:
        url += "?" + query
    headers = {
        "Authorization": key,
        "X-Client-ID": resolve_client_id(config, client_id),
        "Accept": "application/json",
        "Content-Type": "application/json",
        "User-Agent": _USER_AGENT,
    }
    req = urllib.request.Request(url, headers=headers, method="GET")
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            status = int(getattr(resp, "status", 0) or getattr(resp, "code", 0) or 200)
            retry_header = _response_retry_header(resp)
            try:
                raw = resp.read(MAX_RESPONSE_BYTES + 1)
            except TypeError:
                raw = resp.read()
    except urllib.error.HTTPError as exc:
        status = int(getattr(exc, "code", 0) or 0)
        retry_header = _response_retry_header(exc)
        try:
            raw = exc.read(MAX_ERROR_BYTES)
        except Exception:  # noqa: BLE001
            raw = b""
        _raise_http_error(status, raw, key, retry_header)
        raise GetnoteError("得到大脑请求失败，请稍后再试", status=status)
    except urllib.error.URLError as exc:
        reason = getattr(exc, "reason", "")
        if isinstance(reason, TimeoutError) or "timed out" in str(reason).lower():
            raise GetnoteError("连接得到大脑超时了，请稍后再试", kind="network_timeout") from None
        raise GetnoteError("现在没网，或连不上得到大脑；请检查网络后再试", kind="network") from None
    except TimeoutError:
        raise GetnoteError("连接得到大脑超时了，请稍后再试", kind="network_timeout") from None
    except GetnoteError:
        raise
    except Exception:  # noqa: BLE001
        raise GetnoteError("连接得到大脑失败，请稍后再试", kind="network") from None

    if isinstance(raw, str):
        raw = raw.encode("utf-8", "replace")
    if len(raw) > MAX_RESPONSE_BYTES:
        raise GetnoteError("得到大脑返回的内容太大了，请稍后再试", kind="too_large")
    if status >= 400:
        _raise_http_error(status, raw, key, retry_header)
    payload = _decode_json(raw)
    if not isinstance(payload, dict):
        raise GetnoteError("得到大脑返回的内容看不懂，请稍后再试", kind="parse")
    if payload.get("success") is False or isinstance(payload.get("error"), dict):
        raise _make_error(payload, status or 200, key, retry_header)
    return payload


def note_list(
    api_key: str,
    *,
    limit: int = 20,
    cursor: str = "",
    client_id=None,
    config=None,
    timeout: int = REQUEST_TIMEOUT,
) -> dict:
    """GET note/list；返回 data 对象（notes / has_more / next_cursor / cursor）。"""
    try:
        page_limit = int(limit)
    except (TypeError, ValueError):
        page_limit = 20
    page_limit = max(1, min(100, page_limit))
    params = {"limit": str(page_limit)}
    cursor_text = str(cursor or "").strip()
    if cursor_text:
        params["cursor"] = cursor_text
    payload = _request_json(
        LIST_PATH,
        api_key,
        params,
        client_id=client_id,
        config=config,
        timeout=timeout,
    )
    data = payload.get("data")
    return data if isinstance(data, dict) else {}


def note_detail(
    api_key: str,
    note_id: str,
    *,
    client_id=None,
    config=None,
    timeout: int = REQUEST_TIMEOUT,
) -> dict:
    """GET note/detail；返回 data.note 笔记对象。"""
    note_id_text = str(note_id or "").strip()
    if not note_id_text:
        raise GetnoteError("得到大脑笔记编号为空", kind="parse")
    payload = _request_json(
        DETAIL_PATH,
        api_key,
        {"id": note_id_text},
        client_id=client_id,
        config=config,
        timeout=timeout,
    )
    data = payload.get("data")
    if isinstance(data, dict):
        note = data.get("note")
        if isinstance(note, dict):
            return note
        return data
    raise GetnoteError("得到大脑没有返回这条笔记的详情", kind="parse")


def friendly_error(exc: Exception, api_key: str = "") -> str:
    """给接口/页面用的错误文案：已知错误用已脱敏 message，其余统一兜底。"""
    if isinstance(exc, GetnoteError):
        return sanitize_error(exc.message, api_key) or "得到大脑请求失败，请稍后再试"
    return "连接得到大脑失败，请稍后再试"
