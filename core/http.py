"""
统一出站 HTTP 请求拦截与记录。

通过 monkey-patch httpx.AsyncClient.__init__，在所有出站请求上
自动注入 event_hooks，记录 URL、状态码、耗时等信息到内存环形缓冲区。

本模块由 core/log_config.py 末尾触发安装，确保在任何 httpx.AsyncClient
实例创建之前完成 patch。
"""

import hashlib
import httpx
from collections import deque
from contextlib import contextmanager
from contextvars import ContextVar
from datetime import datetime, timezone
from threading import RLock
from time import monotonic
from typing import Any, Callable, Dict, List, Optional, Tuple

# ==================== 配置 ====================

DEFAULT_OUTBOUND_LOG_BUFFER_SIZE = 500
MAX_OUTBOUND_LOG_BUFFER_SIZE = 10000

# ==================== 缓冲区 ====================

_outbound_log_buffer: deque = deque(maxlen=DEFAULT_OUTBOUND_LOG_BUFFER_SIZE)
_outbound_log_lock = RLock()
_outbound_log_next_id = 1

# 上下文代理：在此 ContextVar 有值时，裸创建的 httpx.AsyncClient() 自动注入代理
_current_proxy: ContextVar[Optional[str]] = ContextVar("_current_proxy", default=None)
# 上下文代理粘性身份：供后台 OAuth 刷新 / 查额度等无 request_info 场景绑定稳定的账号 key_id
_current_proxy_key: ContextVar[Optional[str]] = ContextVar("_current_proxy_key", default=None)

_PROXY_KEY_PLACEHOLDER = "{key}"


def _resolve_active_proxy_key(explicit_key: Optional[str] = None) -> Optional[str]:
    """读取当前上下文中的稳定上游凭据标识（原始 API Key 或 OAuth key_id），忽略 BYOK '*' 占位符。"""
    candidate = explicit_key if explicit_key is not None else _current_proxy_key.get(None)
    if candidate is None:
        try:
            from core.middleware import request_info
            info = request_info.get(None)
            if isinstance(info, dict):
                candidate = info.get("_used_api_key") or info.get("_oauth_key_id")
        except Exception:
            candidate = None
    if not isinstance(candidate, str):
        return None
    cleaned = candidate.strip()
    if not cleaned or cleaned == "*":
        return None
    return cleaned


def format_proxy_key_tag(raw_key: Optional[str]) -> str:
    """将稳定凭据标识映射为固定长度脱敏标签 k_<sha256[:12]>，无标识时回退 k_default。"""
    if not raw_key or not isinstance(raw_key, str):
        return "k_default"
    cleaned = raw_key.strip()
    if not cleaned or cleaned == "*":
        return "k_default"
    digest = hashlib.sha256(cleaned.encode("utf-8")).hexdigest()[:12]
    return f"k_{digest}"


def expand_proxy_url(proxy_url: Optional[str], key_hint: Optional[str] = None) -> Tuple[Optional[str], bool]:
    """展开代理地址中的 {key} 占位符，返回 (展开后地址, 是否属于按 Key 隔离模板)。"""
    if not proxy_url or not isinstance(proxy_url, str):
        return None, False
    stripped = proxy_url.strip()
    if not stripped:
        return None, False
    if _PROXY_KEY_PLACEHOLDER not in stripped:
        return stripped, False
    active_key = _resolve_active_proxy_key(key_hint)
    key_tag = format_proxy_key_tag(active_key)
    return stripped.replace(_PROXY_KEY_PLACEHOLDER, key_tag), True


@contextmanager
def proxy_key_context(key_id: Optional[str] = None):
    """在后台 OAuth 刷新、导入校验或查额度期间绑定稳定的账号标识供 {key} 代理模板展开。"""
    if isinstance(key_id, str) and key_id.strip() and key_id.strip() != "*":
        token = _current_proxy_key.set(key_id.strip())
        try:
            yield
        finally:
            _current_proxy_key.reset(token)
    else:
        yield

# ==================== event_hooks ====================


async def _on_request(request: httpx.Request):
    """请求发出前：记录开始时间和基本信息（用于异常路径回填）"""
    request.extensions["_trace_start"] = monotonic()


class _ReleaseOnCloseStream(httpx.AsyncByteStream):
    """Drop the closed transport stream, breaking httpx's response/stream cycle."""

    def __init__(self, stream):
        self._stream = stream

    async def __aiter__(self):
        async for chunk in self._stream:
            yield chunk

    async def aclose(self):
        stream = self._stream
        if stream is not None:
            # Retain the stream if close fails; callers must still be able to clean it up.
            await stream.aclose()
            self._stream = None


async def _on_response(response: httpx.Response):
    """收到响应后：记录到缓冲区"""
    if response.is_closed:
        # Cached responses may be closed before hooks run (e.g. a custom transport).
        # Their body stays in Response._content; no transport needs retaining.
        response.stream = httpx.ByteStream(b"")
    elif not isinstance(response.stream, _ReleaseOnCloseStream):
        response.stream = _ReleaseOnCloseStream(response.stream)
    global _outbound_log_next_id

    start = response.request.extensions.get("_trace_start")
    elapsed_ms = int((monotonic() - start) * 1000) if start else None

    url_str = str(response.request.url)
    if len(url_str) > 500:
        url_str = url_str[:500] + "..."

    entry: Dict[str, Any] = {
        "id": _outbound_log_next_id,
        "timestamp": datetime.now(timezone.utc).isoformat(),
        "method": response.request.method,
        "url": url_str,
        "host": response.request.url.host,
        "status_code": response.status_code,
        "elapsed_ms": elapsed_ms,
    }

    with _outbound_log_lock:
        _outbound_log_buffer.append(entry)
        _outbound_log_next_id += 1


# ==================== monkey-patch ====================

_original_async_init = httpx.AsyncClient.__init__
_original_async_send = httpx.AsyncClient.send
_installed = False


async def _patched_async_send(self, request: httpx.Request, **kwargs):
    """包装 send 方法，在传输异常时也写入失败记录。"""
    try:
        return await _original_async_send(self, request, **kwargs)
    except Exception as exc:
        _record_transport_error(request, exc)
        raise


def _record_transport_error(request: httpx.Request, exc: Exception):
    """将传输层异常（ConnectError / ReadTimeout / TLS 等）写入缓冲区。"""
    global _outbound_log_next_id

    start = request.extensions.get("_trace_start")
    elapsed_ms = int((monotonic() - start) * 1000) if start else None

    url_str = str(request.url)
    if len(url_str) > 500:
        url_str = url_str[:500] + "..."

    error_type = type(exc).__name__
    error_msg = str(exc)[:200] if str(exc) else error_type

    entry: Dict[str, Any] = {
        "id": _outbound_log_next_id,
        "timestamp": datetime.now(timezone.utc).isoformat(),
        "method": request.method,
        "url": url_str,
        "host": request.url.host,
        "status_code": None,
        "elapsed_ms": elapsed_ms,
        "error": True,
        "error_type": error_type,
        "error_message": error_msg,
    }

    with _outbound_log_lock:
        _outbound_log_buffer.append(entry)
        _outbound_log_next_id += 1


def _patched_async_client_init(self, *args, **kwargs):
    """在 httpx.AsyncClient 创建时自动注入 tracing event_hooks 和上下文代理"""
    existing_hooks = kwargs.get("event_hooks") or {}

    merged_request = [_on_request] + list(existing_hooks.get("request") or [])
    merged_response = [_on_response] + list(existing_hooks.get("response") or [])

    kwargs["event_hooks"] = {
        "request": merged_request,
        "response": merged_response,
    }

    # 展开显式传入或上下文继承的代理地址（支持 {key} 粘性占位符与 socks5h:// 远端解析）
    if "transport" not in kwargs:
        explicit_proxy = kwargs.get("proxy")
        if isinstance(explicit_proxy, str) and explicit_proxy.strip():
            expanded_proxy, _ = expand_proxy_url(explicit_proxy)
            if expanded_proxy and expanded_proxy.lower().startswith(("socks4://", "socks4a://", "socks5://", "socks5h://")):
                from core.utils import get_proxy
                kwargs.pop("proxy", None)
                kwargs.update(get_proxy(expanded_proxy, {}))
            else:
                kwargs["proxy"] = expanded_proxy
        elif "proxy" not in kwargs:
            _proxy_url = _current_proxy.get(None)
            if _proxy_url:
                expanded_proxy, _ = expand_proxy_url(_proxy_url)
                if expanded_proxy:
                    from core.utils import get_proxy
                    kwargs.update(get_proxy(expanded_proxy, {}))

    _original_async_init(self, *args, **kwargs)


def install():
    """安装 monkey-patch。幂等，多次调用安全。"""
    global _installed
    if _installed:
        return
    httpx.AsyncClient.__init__ = _patched_async_client_init
    httpx.AsyncClient.send = _patched_async_send  # type: ignore[assignment]
    _installed = True


@contextmanager
def proxy_context(proxy_url: Optional[str] = None):
    """设置当前上下文的代理 URL。

    在此上下文中裸创建的 httpx.AsyncClient() 会自动注入该代理，
    无需每个调用点手动传递。已显式指定 proxy/proxies/transport 的不受影响。
    """
    if proxy_url:
        token = _current_proxy.set(proxy_url)
        try:
            yield
        finally:
            _current_proxy.reset(token)
    else:
        yield


# ==================== 查询接口 ====================


def get_outbound_log_entries(
    *,
    since_id: Optional[int] = None,
    limit: int = 200,
    host: Optional[str] = None,
    method: Optional[str] = None,
    status_min: Optional[int] = None,
    status_max: Optional[int] = None,
    search: Optional[str] = None,
) -> Dict[str, Any]:
    """返回最近的出站请求记录。"""

    normalized_host = (host or "").strip().lower() or None
    normalized_method = (method or "").strip().upper() or None
    normalized_search = (search or "").strip().lower() or None

    with _outbound_log_lock:
        snapshot: List[Dict[str, Any]] = list(_outbound_log_buffer)
        max_id = _outbound_log_next_id - 1

    filtered: List[Dict[str, Any]] = []
    for entry in snapshot:
        if since_id is not None and entry["id"] <= since_id:
            continue
        if normalized_host and normalized_host not in (entry.get("host") or "").lower():
            continue
        if normalized_method and entry.get("method") != normalized_method:
            continue
        if status_min is not None and (entry.get("status_code") or 0) < status_min:
            continue
        if status_max is not None and (entry.get("status_code") or 0) > status_max:
            continue
        if normalized_search and normalized_search not in (entry.get("url") or "").lower():
            continue
        filtered.append(entry)

    total = len(filtered)
    if limit > 0:
        if since_id is not None:
            filtered = filtered[:limit]
        else:
            filtered = filtered[-limit:]

    return {
        "items": filtered,
        "total": total,
        "max_id": max_id,
        "buffer_size": DEFAULT_OUTBOUND_LOG_BUFFER_SIZE,
    }

