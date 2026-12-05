"""
核心中间件模块

提供：
- request_info 上下文变量
- StatsMiddleware：纯 ASGI 中间件，统一统计、鉴权、道德审查和流式包装
"""

import os
import json

from core.env import env_bool
from core.db_gate import db_ready
from core.initialization import ensure_initialized
from core.json_utils import json_loads
import uuid
import asyncio
import contextvars
from time import time
from datetime import datetime, timedelta, timezone
from typing import Optional, Any

from pydantic import ValidationError
from fastapi import Request, BackgroundTasks, HTTPException
from fastapi.encoders import jsonable_encoder
from fastapi.responses import JSONResponse
from starlette.types import ASGIApp, Receive, Send, Scope, Message

from core.log_config import logger
from core.models import ModerationRequest, UnifiedRequest
from core.metrics import on_request_start, on_request_end, on_request_model
from core.stats import enqueue_stats
from core.utils import scrub_sensitive_error_text, truncate_for_logging
from core.error_response import openai_error_response
from core.ip_blacklist import (
    extract_client_ip,
    ip_blocked_error_response,
    is_global_ip_blocked,
    is_key_ip_blocked,
)
from core.byok import (
    get_byok_prefixes,
    reset_byok_context,
    resolve_byok_token,
    set_byok_context,
    store_byok_scope_state,
)
from utils import safe_get
from db import DISABLE_DATABASE


# 请求级统计信息上下文
request_info = contextvars.ContextVar("request_info", default={})
# Auth dependencies also need a scoped source IP on non-/v1 management routes.
client_ip_ctx: contextvars.ContextVar = contextvars.ContextVar("client_ip", default=None)

# 修改原因：OAuth 回调是浏览器 302 跳转入口，无法携带 API Key，必须保持公开。
# 修改方式：标准 /v1 鉴权前先匹配公开路径白名单。
# 目的：让中间件鉴权覆盖所有非方言 /v1 端点的同时，不破坏 OAuth 登录回跳。
_PUBLIC_V1_PATHS = frozenset({"/v1/oauth/callback"})


class _RequestBodyTooLarge(HTTPException):
    def __init__(self):
        super().__init__(status_code=413, detail="Request body too large")


def get_api_key_from_headers(headers: list) -> Optional[str]:
    """
    从 ASGI headers 中提取 API Key：
    - 优先使用 x-api-key
    - 其次解析 Authorization: Bearer <token>
    """
    from core.auth import normalize_extracted_token, parse_bearer_authorization

    headers_dict = {k.decode("latin-1").lower(): v.decode("latin-1") for k, v in headers}
    api_key = headers_dict.get("x-api-key")
    if api_key is not None and api_key.strip():
        return normalize_extracted_token(api_key)
    return parse_bearer_authorization(headers_dict.get("authorization"))


async def get_api_key(request: Request) -> Optional[str]:
    """
    从请求头中提取 API Key：
    - 优先使用 x-api-key
    - 其次解析 Authorization: Bearer <token>
    """
    return get_api_key_from_headers(request.scope.get("headers", []))


def should_attempt_unified_request(body: dict) -> bool:
    """
    仅当 body 含统一请求特征字段时才尝试解析 UnifiedRequest。
    避免对渠道管理等非统一 JSON 路由误触发解析。
    """
    if not isinstance(body, dict):
        return False
    keys = set(body.keys())
    # 统一请求典型字段：聊天(messages)、图像(prompt)、审核/embedding/tts 输入(input)、音频(file: JSON 不会出现，但保留以防客户端 JSON 化)
    if any(k in keys for k in ("messages", "prompt", "input", "file")):
        return True
    return False


class StatsMiddleware:
    """
    纯 ASGI 中间件：统一统计 / 鉴权 / 道德审查 / 流式包装。

    行为：
    - 对所有 HTTP body 读取执行大小限制；统计/鉴权仅覆盖 /v1 与方言端点
    - 从 Header 中读取 API Key，没有则 403
    - 根据配置和付费状态决定是否 429（余额不足）
    - 解析请求体，构造 UnifiedRequest，用于：
        - 记录 model
        - 进行 per-api-key 的限流（user_api_keys_rate_limit）
        - 提取需要审查的文本，调用 /v1/moderations
    - 对流式响应包装为 LoggingStreamingResponse 以记录 usage

    使用纯 ASGI 实现，通过缓存 body 并重放给下游，不会"吃掉"请求体。
    """

    def __init__(self, app: ASGIApp, debug: Optional[bool] = None):
        self.app = app
        self.max_request_body_bytes = int(os.getenv("MAX_REQUEST_BODY_BYTES", str(64 * 1024 * 1024)))
        if self.max_request_body_bytes <= 0:
            raise ValueError("MAX_REQUEST_BODY_BYTES must be a positive integer")
        if debug is None:
            self.debug = env_bool("DEBUG", False)
        else:
            self.debug = debug
        
        # 缓存方言端点路径匹配器（精确匹配，避免前缀误伤其他 /v1 端点）
        self._dialect_path_regexes = self._build_dialect_path_regexes()

    def _build_dialect_path_regexes(self) -> list:
        """把已注册方言端点的完整路径模板编译为精确匹配正则。

        修改原因：原来按前缀 startswith 判断方言端点，Gemini 方言注册 /v1 前缀后
        所有 /v1/* 管理端点都被误判为方言，中间件标准 API Key 鉴权分支成为死代码。
        修改方式：对每个方言端点的 prefix+path 模板做精确匹配，
        {param} 匹配 [^/]+，{param:path} 匹配 .+。
        目的：只有真正注册的方言端点跳过标准鉴权，其余 /v1 端点恢复中间件统一鉴权。
        """
        import re
        regexes = []
        try:
            from core.dialects import list_dialects
            for dialect in list_dialects():
                for endpoint in dialect.endpoints:
                    full_path = f"{endpoint.prefix or ''}{endpoint.path}"
                    pattern = ""
                    for part in re.split(r"(\{[^{}]+\})", full_path):
                        if not part:
                            continue
                        if part.startswith("{") and part.endswith("}"):
                            inner = part[1:-1]
                            if ":" in inner:
                                _, conv = inner.split(":", 1)
                                pattern += ".+" if conv == "path" else "[^/]+"
                            else:
                                pattern += "[^/]+"
                        else:
                            pattern += re.escape(part)
                    regexes.append(re.compile(f"^{pattern}$"))
        except Exception:
            pass
        return regexes

    def _is_dialect_endpoint(self, path: str) -> bool:
        """检查路径是否精确匹配某个已注册的方言端点。"""
        return any(rx.match(path) for rx in self._dialect_path_regexes)

    @staticmethod
    def _get_client_ip(scope: Scope, headers: list) -> str:
        """获取客户端真实 IP（统一委托 core.ip_blacklist.extract_client_ip）。"""
        headers_dict = {k.decode("latin-1").lower(): v.decode("latin-1") for k, v in headers}
        client = scope.get("client")
        return extract_client_ip(headers_dict, client[0] if client else "unknown")

    def _normalize_endpoint(self, method: str, path: str) -> str:
        """归一化端点路径，将带模型名的路径转换为模板格式"""
        # 处理 Gemini 风格路径: /v1beta/models/{model}:generateContent
        if "/models/" in path and ":" in path:
            # 提取前缀和动作
            # /v1beta/models/gemini-pro:generateContent -> /v1beta/models/{model}:generateContent
            parts = path.split("/models/", 1)
            prefix = parts[0]
            suffix = parts[1]
            if ":" in suffix:
                action = suffix.split(":", 1)[1]
                return f"{method} {prefix}/models/{{model}}:{action}"
        
        return f"{method} {path}"

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            if scope["type"] == "websocket" and scope.get("app") is not None:
                try:
                    await ensure_initialized(scope["app"])
                except HTTPException:
                    await send({"type": "websocket.close", "code": 1008, "reason": "Instance is not initialized"})
                    return
                client_ip = self._get_client_ip(scope, scope.get("headers", []))
                if is_global_ip_blocked(scope["app"], client_ip):
                    await send({"type": "websocket.close", "code": 1008, "reason": "IP is blocked"})
                    return
            await self.app(scope, receive, send)
            return

        # Enforce at the transport boundary, including management/plugin uploads and
        # non-JSON requests. Do not buffer or consume bodies a handler never reads.
        received_bytes = 0
        exceeded = False
        response_started = False
        rejection_sent = False
        rejection_failed = False

        async def limited_receive() -> Message:
            nonlocal received_bytes, exceeded
            if exceeded:
                raise _RequestBodyTooLarge()
            message = await receive()
            if message["type"] == "http.request":
                received_bytes += len(message.get("body", b""))
                if received_bytes > self.max_request_body_bytes:
                    exceeded = True
                    raise _RequestBodyTooLarge()
            return message  # In particular, preserve http.disconnect unchanged.

        async def reject_body() -> None:
            nonlocal rejection_sent, rejection_failed
            if not rejection_sent:
                rejection_sent = True
                try:
                    await openai_error_response("Request body too large", 413)(scope, receive, send)
                except BaseException:
                    rejection_failed = True
                    raise

        async def limited_send(message: Message) -> None:
            nonlocal response_started
            if exceeded:
                if response_started:
                    # HTTP status/headers are irrevocable; abort instead of emitting
                    # a second response or completing a misleading successful stream.
                    raise _RequestBodyTooLarge()
                await reject_body()
                return
            if message["type"] == "http.response.start":
                response_started = True
            await send(message)

        try:
            await self._handle_http(scope, limited_receive, limited_send)
        except Exception:
            if not exceeded or response_started or rejection_failed:
                raise
            await reject_body()
        else:
            if exceeded:
                if response_started:
                    raise _RequestBodyTooLarge()
                await reject_body()

    async def _handle_http(self, scope: Scope, receive: Receive, send: Send) -> None:
        # 解析一次来源 IP，并在整个下游生命周期内保持一致（含各类提前返回路径）。
        client_ip = self._get_client_ip(scope, scope.get("headers", []))
        client_ip_token = client_ip_ctx.set(client_ip)
        try:
            await self._handle_http_dispatch(scope, receive, send, client_ip)
        finally:
            client_ip_ctx.reset(client_ip_token)

    async def _handle_http_dispatch(
        self, scope: Scope, receive: Receive, send: Send, client_ip: str
    ) -> None:
        # 获取路径
        path = scope.get("path", "")
        method = scope.get("method", "GET")
        headers = scope.get("headers", [])

        # 获取 app 实例
        app = scope.get("app")
        if app and is_global_ip_blocked(app, client_ip):
            # 修改原因：全局 IP 黑名单按需求应对所有 HTTP 请求生效，不能只覆盖 /v1 标准鉴权路径。
            # 修改方式：在 OPTIONS、非 /v1 路径和方言判断之前读取客户端 IP 并检查全局黑名单缓存。
            # 目的：被禁 IP 访问前端、管理接口、方言端点或普通 /v1 端点时都直接返回 ip_blocked。
            response = ip_blocked_error_response()
            await response(scope, receive, send)
            return

        # 数据库压缩期间挂起请求（不返回错误，等压缩完自动放行）
        if not db_ready.is_set():
            try:
                await asyncio.wait_for(db_ready.wait(), timeout=30)
            except asyncio.TimeoutError:
                pass

        # OPTIONS 直接放行
        if method == "OPTIONS":
            await self.app(scope, receive, send)
            return

        # 修改原因：OAuth 回调等浏览器重定向入口无法携带 API Key。
        # 修改方式：在方言判定和标准鉴权之前放行公开路径白名单。
        # 目的：中间件统一鉴权不阻断 OAuth 登录回跳。
        if path in _PUBLIC_V1_PATHS:
            await self.app(scope, receive, send)
            return

        # 方言端点使用自己的认证逻辑，跳过中间件认证但仍初始化 request_info
        # 方言路由处理器会使用 DialectDefinition.extract_token 进行认证
        is_dialect = self._is_dialect_endpoint(path)

        # 非 /v1 路径且非方言端点不做统计和鉴权
        if not path.startswith("/v1") and not is_dialect:
            await self.app(scope, receive, send)
            return

        if not app:
            await self.app(scope, receive, send)
            return

        try:
            await ensure_initialized(app)
        except HTTPException as exc:
            response = openai_error_response(str(exc.detail), exc.status_code)
            await response(scope, receive, send)
            return

        start_time = time()
        # 修改原因：标准鉴权和方言鉴权都可能在请求上下文中写入 BYOK 真实 key。
        # 修改方式：请求开始时建立空 BYOK ContextVar，并在请求结束或早退时恢复。
        # 目的：确保真实上游 key 只在本次请求内可见，不会残留到后续协程上下文。
        byok_context_tokens = set_byok_context(None, None)

        # ── 运行时指标：标记请求开始 ──
        _metrics_model: Optional[str] = None

        # 方言端点跳过中间件认证，但仍需初始化基础上下文
        token = None
        api_index = None
        enable_moderation = False
        config = app.state.config

        if is_dialect:
            # 方言端点：token/api_index 将由路由处理器填充
            token = "dialect-pending"
            api_index = None
        else:
            # 标准端点：执行完整认证
            token = get_api_key_from_headers(headers)
            if not token:
                response = openai_error_response("Invalid or missing API Key", 403)
                await response(scope, receive, send)
                reset_byok_context(byok_context_tokens)
                return

            # 修改原因：BYOK token 由“本地模板前缀 + 用户真实上游 key”组成，不会出现在 api_list 中。
            # 修改方式：精确匹配失败后按 app.state.byok_prefixes 做最长前缀匹配，并把统计 token 改为模板 key。
            # 目的：本地鉴权仍按 api_keys 条目计费/限速，真实上游 key 只放入请求上下文供上游调用。
            # 修改原因：管理后台 /auth/login 下发的是 JWT，不在 api_list 中；方言端点精确匹配修复生效后，
            #           标准鉴权分支把携带 JWT 的管理页面请求全部 403，统计/日志/渠道等页面不可用。
            # 修改方式：key 匹配前先校验 JWT 签名与 admin 角色，命中则跳过 key 匹配与配额/余额检查，
            #           完整校验（含 admin IP 黑名单）由路由层 verify_admin_api_key 执行。
            # 目的：恢复管理后台访问；无凭证、伪造、过期或非 admin 角色的 JWT 仍被中间件拒绝。
            _admin_jwt_ok = False
            if token.count(".") == 2:
                try:
                    from core.jwt_utils import is_admin_jwt

                    _admin_jwt_ok = is_admin_jwt(token)
                except Exception:
                    _admin_jwt_ok = False

            byok_real_key = None
            byok_template_key = None
            try:
                api_list = app.state.api_list
                api_index = api_list.index(token)
                try:
                    from core.byok import is_byok_api_key

                    if is_byok_api_key(getattr(app.state, "api_keys_db", []), api_index):
                        # 修改原因：中间件标准鉴权路径也可能精确命中 BYOK 模板 key。
                        # 修改方式：把模板命中视为未完成鉴权，继续进入 BYOK 前缀解析。
                        # 目的：所有入口都保持同一约束：模板 key 只用于统计归集，不能单独调用上游。
                        api_index = None
                except Exception:
                    pass
            except ValueError:
                api_index = None

            if api_index is None:
                byok_result = resolve_byok_token(token, get_byok_prefixes(app))
                if byok_result is None:
                    api_index = None
                else:
                    api_index, byok_template_key, byok_real_key = byok_result
                    token = byok_template_key

            if api_index is not None:
                # 修改原因：Key 级启用开关需要在中间件标准鉴权分支同样生效（方言前缀变动时的兜底路径）。
                # 修改方式：与 core/auth.py 使用同一判定函数；admin JWT 豁免。
                # 目的：禁用后所有入口一致拒绝。
                from core.auth import check_key_ancestry_access
                try:
                    check_key_ancestry_access(app, api_index, client_ip)
                except HTTPException as exc:
                    response = openai_error_response(exc.detail, exc.status_code)
                    await response(scope, receive, send)
                    reset_byok_context(byok_context_tokens)
                    return
                if is_key_ip_blocked(app, api_index, client_ip):
                    # 修改原因：标准 /v1 鉴权解析出当前 API Key 后，必须继续检查该 Key 自己的 IP 黑名单。
                    # 修改方式：用 api_index 匹配 app.state.api_key_ip_blacklists 中的预解析规则，命中即返回指定 403。
                    # 目的：实现“全局黑名单 → 当前 Key 黑名单”的顺序，并避免进入余额、审查或上游请求流程。
                    response = ip_blocked_error_response()
                    await response(scope, receive, send)
                    reset_byok_context(byok_context_tokens)
                    return

                store_byok_scope_state(
                    scope,
                    byok_real_key=byok_real_key,
                    template_key=byok_template_key,
                    token_for_stats=token,
                )
                enable_moderation = safe_get(
                    config,
                    "api_keys",
                    api_index,
                    "preferences",
                    "ENABLE_MODERATION",
                    default=False,
                )
                if not DISABLE_DATABASE:
                    check_api_key = safe_get(config, "api_keys", api_index, "api")
                    # 修改原因：Phase 2 统一配额要优先于旧 credits 余额系统做耗尽预检，未配置 quota 的 key 不应受影响。
                    # 修改方式：从 app.state 读取 quota_registry，仅在 has_quota(check_api_key) 为真时调用 is_exhausted。
                    # 目的：在进入后续流程前拦截已耗尽的统一配额，同时保留 paid_api_keys_states 作为旧逻辑 fallback。
                    quota_registry = getattr(app.state, 'quota_registry', None)
                    if quota_registry is not None and quota_registry.has_quota(check_api_key):
                        if quota_registry.is_exhausted(check_api_key):
                            response = openai_error_response("Quota exhausted, please check your account.", 429)
                            await response(scope, receive, send)
                            reset_byok_context(byok_context_tokens)
                            return
                    # 余额检查
                    if (
                        safe_get(
                            app.state.paid_api_keys_states,
                            check_api_key,
                            "enabled",
                            default=None,
                        )
                        is False
                        and not path.startswith("/v1/token_usage")
                    ):
                        response = openai_error_response("Balance is insufficient, please check your account.", 429)
                        await response(scope, receive, send)
                        reset_byok_context(byok_context_tokens)
                        return
            elif _admin_jwt_ok:
                # admin JWT：签名与角色已验证；统计 token 改记为固定标识，
                # 避免原始 JWT 被写入统计库。后续权限由路由层 verify_admin_api_key 判定。
                token = "admin-jwt"
            else:
                response = openai_error_response("Invalid or missing API Key", 403)
                await response(scope, receive, send)
                reset_byok_context(byok_context_tokens)
                return

        # 获取用户key相关信息
        api_key_name = safe_get(config, "api_keys", api_index, "name", default=None)
        api_key_group = safe_get(config, "api_keys", api_index, "group", default=None)

        # 初始化 request_info
        request_id = str(uuid.uuid4())
        request_info_data = {
            "request_id": request_id,
            "start_time": start_time,
            "endpoint": self._normalize_endpoint(method, path),
            "client_ip": client_ip,
            "process_time": 0,
            "first_response_time": -1,
            "provider": None,
            "model": None,
            "success": False,
            "api_key": token,
            "api_key_name": api_key_name,
            "api_key_group": api_key_group,
            "is_flagged": False,
            "text": None,
            "prompt_tokens": 0,
            "completion_tokens": 0,
            "total_tokens": 0,
            # Prompt Caching 字段随请求上下文初始化为 0，目的是让没有缓存信息的请求也能稳定写入新列。
            "cached_tokens": 0,
            "cache_creation_tokens": 0,
            # 扩展日志字段
            "provider_id": None,
            "provider_key_index": None,
            "retry_count": 0,
            "retry_path": None,
            "request_headers": None,
            "request_body": None,
            # 修改原因：日志上下文需要完整承载上下游请求与响应的原始数据字段。
            # 修改方式：初始化上游请求头、上游请求体、上游响应头和上游响应体字段为 None。
            # 目的：让后续采集逻辑和数据库写入使用稳定的字段集合。
            "upstream_request_headers": None,
            "upstream_request_body": None,
            "upstream_response_headers": None,
            "upstream_response_body": None,
            "response_body": None,
            "raw_data_expires_at": None,
        }

        if api_index is not None:
            from core.key_hierarchy import snapshot_key_ancestry
            snapshot_key_ancestry(request_info_data, config['api_keys'][api_index])
        current_request_info = request_info.set(request_info_data)
        on_request_start()
        response_completed = False
        response_status = 500
        # 修改原因：request_info 是请求级 ContextVar，body 读取或下游处理异常时也必须恢复旧值。
        # 修改方式：将 set 之后的请求处理全部放入外层 try/finally，并在 finally 中 reset token。
        # 目的：避免客户端断连等异常路径让 ContextVar 残留到同一个异步上下文。
        try:
            current_info = request_info.get()

            # 读取请求体（仅 POST + JSON）
            body_bytes = b""
            parsed_body = None
            headers_dict = {k.decode("latin-1").lower(): v.decode("latin-1") for k, v in headers}
            content_type = headers_dict.get("content-type", "")

            if method == "POST" and "application/json" in content_type:
                # The outer receive guard enforces the limit on every HTTP path.
                body_chunks = []
                while True:
                    message = await receive()
                    if message["type"] == "http.disconnect":
                        return
                    body_chunks.append(message.get("body", b""))
                    if not message.get("more_body", False):
                        break
                body_bytes = b"".join(body_chunks)
                body_chunks.clear()
                del message

                if body_bytes:
                    try:
                        # 大请求体走线程池解码，避免长上下文或 Base64 请求在主事件循环同步阻塞
                        if len(body_bytes) > 65536:
                            parsed_body = await asyncio.to_thread(json_loads, body_bytes)
                        else:
                            parsed_body = json_loads(body_bytes)
                    except (json.JSONDecodeError, UnicodeDecodeError):
                        parsed_body = None

            if isinstance(parsed_body, dict):
                _metrics_model = parsed_body.get("model")
                if not isinstance(_metrics_model, str):
                    _metrics_model = None
            if _metrics_model is None and "/models/" in path:
                _metrics_model = path.split("/models/", 1)[1].split(":", 1)[0]
            on_request_model(_metrics_model)
            if is_dialect and isinstance(parsed_body, dict):
                scope["_zoaholic_parsed_json"] = parsed_body

            # 获取原始数据保留时间配置（小时），默认为24小时
            raw_data_retention_hours = safe_get(
                config, "preferences", "log_raw_data_retention_hours", default=24
            )
        
            # 如果配置了保留时间，保存请求头和请求体
            if raw_data_retention_hours > 0:
                # 修改原因：Gemini 原生入口会使用 x-goog-api-key，BYOK 模式下该头可能携带真实上游 key。
                # 修改方式：请求原始头日志按大小写归一后的名称过滤所有常见认证头。
                # 目的：保留排障头信息时不泄露用户 BYOK 真实 key。
                safe_headers = {k: v for k, v in headers_dict.items()
                              if k not in ("authorization", "x-api-key", "api-key", "x-goog-api-key")}
                current_info["request_headers"] = json.dumps(safe_headers, ensure_ascii=False)
            
                # 保存请求体（使用深度截断，保留结构同时限制大小）
                # 使用 asyncio.to_thread 避免大请求体阻塞事件循环
                if body_bytes:
                    current_info["request_body"] = await asyncio.to_thread(
                        truncate_for_logging, parsed_body if parsed_body is not None else body_bytes
                    )
            
                # 设置过期时间
                current_info["raw_data_expires_at"] = datetime.now(timezone.utc) + timedelta(hours=raw_data_retention_hours)

            # 创建新的 receive 函数，重放已读取的 body
            body_sent = False
            async def receive_wrapper() -> Message:
                nonlocal body_sent, body_bytes
                if method == "POST" and "application/json" in content_type:
                    if not body_sent:
                        body_sent = True
                        message = {"type": "http.request", "body": body_bytes, "more_body": False}
                        body_bytes = b""
                        return message
                    # 等待真正的 disconnect 消息，而不是返回空 body
                    # 这对于 StreamingResponse 的正确迭代很重要
                    return await receive()
                else:
                    return await receive()

            # 修改原因：异常或审查拦截可能发生在 send_wrapper 初始化前，finally 仍会读取响应状态。
            # 修改方式：进入下游处理前先设置保守默认值，后续 send_wrapper 捕获到响应时再覆盖。
            # 目的：确保 request_info.reset 所在的 finally 不会被未初始化的响应状态变量阻断。
            response_started = False
            response_status = 500
            response_headers = []

            try:
                # 如果能解析为 UnifiedRequest，则执行模型记录/限流/审查
                # 注意：方言端点的 api_index 为 None，跳过限流（方言路由自己处理认证）
                if parsed_body and should_attempt_unified_request(parsed_body) and api_index is not None:
                    try:
                        request_model = await asyncio.to_thread(UnifiedRequest.model_validate, parsed_body)
                        request_model = request_model.data
                        if self.debug:
                            pass
                        model = request_model.model
                        current_info["model"] = model


                        moderated_content = None
                        if request_model.request_type == "chat":
                            moderated_content = request_model.get_last_text_message()
                        elif request_model.request_type == "image":
                            moderated_content = request_model.prompt
                        elif request_model.request_type == "tts":
                            moderated_content = request_model.input
                        elif request_model.request_type == "moderation":
                            pass
                        elif request_model.request_type == "embedding":
                            if isinstance(request_model.input, list) and len(request_model.input) > 0 and isinstance(request_model.input[0], str):
                                moderated_content = "\n".join(request_model.input)
                            else:
                                moderated_content = request_model.input
                        else:
                            logger.error("Unknown request type: %s", request_model.request_type)

                        if enable_moderation and moderated_content:
                            background_tasks_for_moderation = BackgroundTasks()
                            moderation_response = await self._moderate_content(moderated_content, api_index, background_tasks_for_moderation, app)
                            is_flagged = moderation_response.get("results", [{}])[0].get("flagged", False)

                            if is_flagged:
                                logger.warning(
                                    "Content did not pass moderation check: path=%s, model=%s",
                                    path,
                                    model,
                                )
                                process_time = time() - start_time
                                current_info["process_time"] = process_time
                                current_info["is_flagged"] = is_flagged
                                if current_info.get("raw_data_expires_at") or self.debug:
                                    current_info["text"] = truncate_for_logging(moderated_content)
                                # 修改原因：直接 await update_stats 会在 SQLite 单写信号量前堆积请求协程。
                                # 修改方式：改为同步入队，由 core.stats 的常驻 consumer 批量写入 request_stats。
                                # 目的：在道德审查拦截路径也避免协程积压，同时保留完整请求统计。
                                enqueue_stats(current_info, app=app)
                                response = openai_error_response("Content did not pass the moral check, please modify and try again.", 400)
                                await response(scope, receive_wrapper, send)
                                return
                    except ValidationError as e:
                        # 不在中间件返回 422，避免对非统一请求路由造成影响
                        # 也不打印庞大的 Payload，防止日志刷屏
                        pass

                # 包装 send 以捕获流式响应
                response_started = False
                response_status = 200
                response_headers = []

                async def send_wrapper(message: Message) -> None:
                    nonlocal response_started, response_status, response_headers, response_completed
                    if message["type"] == "http.response.start":
                        response_started = True
                        response_status = message.get("status", 200)
                        response_headers = message.get("headers", [])
                    await send(message)
                    if message["type"] == "http.response.body" and not message.get("more_body", False):
                        response_completed = True

                # 鉴权与审查完成后立即释放中间件栈帧中的 parsed_body 引用，避免流式期间双份驻留
                parsed_body = None
                await self.app(scope, receive_wrapper, send_wrapper)

            except _RequestBodyTooLarge:
                raise
            except ValidationError as e:
                if response_started:
                    raise
                error_summary = [
                    {"loc": err.get("loc"), "msg": err.get("msg"), "type": err.get("type")}
                    for err in e.errors()[:5]
                ]
                logger.error("Invalid request body on %s: errors=%s", path, error_summary)
                # 将 validation 错误信息格式化为可读字符串
                error_details = "; ".join([f"{err['loc'][-1]}: {err['msg']}" for err in e.errors()[:3]])
                if len(e.errors()) > 3:
                    error_details += f" (and {len(e.errors()) - 3} more errors)"
                response = openai_error_response(f"Invalid request body: {error_details}", 422)
                await response(scope, receive_wrapper, send)
            except Exception as e:
                if response_started:
                    raise
                if self.debug:
                    import traceback
                    traceback.print_exc()
                import traceback as _tb
                safe_err = scrub_sensitive_error_text(str(e))
                logger.error("Error processing request: %s\n%s", safe_err, scrub_sensitive_error_text(_tb.format_exc()))
                response = openai_error_response(f"Internal server error: {safe_err}", 500)
                await response(scope, receive_wrapper, send)
        finally:
            scope.pop("_zoaholic_parsed_json", None)
            status = request_info_data.get("status_code") or response_status
            on_request_end(model=_metrics_model, success=response_completed and 200 <= status < 400)
            request_info.reset(current_request_info)
            reset_byok_context(byok_context_tokens)

    async def _moderate_content(
        self, content: str, api_index: int, background_tasks: BackgroundTasks, app: Any
    ):
        """
        调用 /v1/moderations 路由进行道德审查。
        通过直接调用路由函数重用其逻辑。
        """
        from routes.moderations import moderations  # 延迟导入避免循环

        moderation_request = ModerationRequest(input=content)
        response = await moderations(moderation_request, background_tasks, api_index)

        # 读取流式响应的内容
        moderation_result = b""
        async for chunk in response.body_iterator:
            if isinstance(chunk, str):
                moderation_result += chunk.encode("utf-8")
            else:
                moderation_result += chunk

        # 解码并解析 JSON
        moderation_data = json_loads(moderation_result)
        return moderation_data
