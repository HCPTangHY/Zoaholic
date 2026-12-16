"""
Gemini 方言

支持 Google Gemini 原生格式的入口/出口转换：
- parse_request: Gemini native -> Canonical(RequestModel)
- render_response: Canonical(OpenAI 风格) -> Gemini native
- render_stream: Canonical SSE -> Gemini SSE
- endpoints: 自动注册的端点定义
"""

import json
import asyncio
from typing import Any, Dict, List, Optional, TYPE_CHECKING

from fastapi import HTTPException

from core.json_utils import json_loads, json_dumps_text
from core.models import RequestModel, Message, ContentItem, ImageUrl
from core.usage import extract_cache_usage

from .registry import DialectDefinition, EndpointDefinition, register_dialect

if TYPE_CHECKING:
    from fastapi import Request


async def extract_gemini_token(request: "Request") -> Optional[str]:
    """
    从 Gemini 风格请求中提取 API token
    
    支持两种方式：
    1. x-goog-api-key 头部
    2. ?key=xxx 查询参数
    """
    # x-goog-api-key 头
    if request.headers.get("x-goog-api-key"):
        return request.headers.get("x-goog-api-key")
    
    # ?key=xxx 查询参数
    if request.query_params.get("key"):
        return request.query_params.get("key")
    
    return None


def _parse_gemini_tools(native_body: Dict[str, Any]) -> tuple[list[dict] | None, str | dict | None]:
    """将函数声明和调用限制一起转换，避免跨方言转发时扩大可选范围。"""
    native_tools = native_body.get("tools") or []
    if not isinstance(native_tools, list):
        return None, None

    tools: List[Dict[str, Any]] = []
    for tool_group in native_tools:
        if not isinstance(tool_group, dict):
            continue
        declarations = (
            tool_group.get("function_declarations")
            or tool_group.get("functionDeclarations")
            or tool_group.get("function_declaration")
            or tool_group.get("functionDeclaration")
        )
        if not declarations or not isinstance(declarations, list):
            continue
        for decl in declarations:
            if not isinstance(decl, dict):
                continue
            fn = {
                "name": decl.get("name"),
                "description": decl.get("description"),
            }
            if isinstance(decl.get("parameters"), dict):
                fn["parameters"] = decl.get("parameters")
            if isinstance(fn["name"], str) and fn["name"]:
                tools.append({"type": "function", "function": fn})

    if not tools:
        return None, None

    config = native_body.get("toolConfig") or native_body.get("tool_config")
    if not isinstance(config, dict):
        return tools, None
    calling = config.get("functionCallingConfig") or config.get("function_calling_config")
    if not isinstance(calling, dict):
        return tools, None

    mode = str(calling.get("mode") or "").upper()
    if mode in ("AUTO", "NONE"):
        return tools, mode.lower()
    if mode != "ANY":
        return tools, None

    # required 只要求必须调用工具，允许范围由实际转发的函数声明限定。
    if "allowedFunctionNames" not in calling and "allowed_function_names" not in calling:
        return tools, "required"
    names = calling.get("allowedFunctionNames", calling.get("allowed_function_names"))
    if not isinstance(names, list) or not all(isinstance(name, str) and name.strip() for name in names):
        raise HTTPException(status_code=400, detail="allowedFunctionNames must be a list of function names")
    allowed = set(names)
    tools = [tool for tool in tools if tool["function"]["name"] in allowed]
    if not tools:
        raise HTTPException(status_code=400, detail="allowedFunctionNames does not match any declared function")
    if len(tools) == 1:
        return tools, {"type": "function", "function": {"name": tools[0]["function"]["name"]}}
    return tools, "required"


async def parse_gemini_request(
    native_body: Dict[str, Any],
    path_params: Dict[str, str],
    headers: Dict[str, str],
) -> RequestModel:
    """
    Gemini native -> Canonical(RequestModel)

    支持字段：
    - contents[].role/parts -> messages
    - systemInstruction -> system message
    - generationConfig -> temperature/max_tokens/top_p/top_k
    - tools.function_declarations 和 toolConfig -> tools 和 tool_choice
    """
    messages: List[Message] = []

    # systemInstruction
    system_instruction = native_body.get("systemInstruction")
    if isinstance(system_instruction, dict):
        sys_parts = system_instruction.get("parts") or []
        if isinstance(sys_parts, list):
            sys_text = "".join(
                str(p.get("text", "")) for p in sys_parts if isinstance(p, dict)
            ).strip()
            if sys_text:
                messages.append(Message(role="system", content=sys_text))

    # contents
    # [2026-10-19] Gemini native 请求格式的 functionCall 没有 id，只有 name。
    # 上游 OpenAI 兼容通道校验 assistant.tool_calls[].id 与 role=tool.tool_call_id
    # 必须一一对应。这里为每次 functionCall 生成唯一 call_N，并按 name 登记；
    # 遇到 functionResponse 时消费同名调用的 id，避免出现
    # "tool_call_id did not have response messages" 的 400。
    _call_seq = 0
    _pending_call_ids: Dict[str, List[str]] = {}

    for content in native_body.get("contents", []) or []:
        if not isinstance(content, dict):
            continue
        role = content.get("role") or "user"
        if role == "model":
            role = "assistant"

        parts = content.get("parts") or []
        if not isinstance(parts, list):
            continue

        # 每次遇到包含 functionCall 的新 model turn 时清空旧配对队列，防止跨轮次同名工具调用 ID 错配
        if role == "assistant" and any(isinstance(p, dict) and "functionCall" in p for p in parts):
            _pending_call_ids.clear()

        content_items: List[ContentItem] = []
        text_acc: List[str] = []
        reasoning_acc: List[str] = []
        tool_calls: List[Dict[str, Any]] = []
        msg_thought_signature: Optional[str] = None

        for part in parts:
            if not isinstance(part, dict):
                continue
            
            # 提取签名 (优先使用原生驼峰)
            part_signature = part.get("thoughtSignature") or part.get("thought_signature")
            if part_signature:
                msg_thought_signature = part_signature

            # 1. 处理思维链
            if part.get("thought") is True and "text" in part:
                reasoning_acc.append(str(part.get("text", "")))
                continue

            # 2. 处理函数调用 (Gemini native -> Canonical tool_calls)
            if "functionCall" in part:
                fc = part["functionCall"]
                _fc_name = str(fc.get("name") or "")
                tc_id = f"call_{_call_seq}"
                _call_seq += 1
                if part_signature:
                    tc_id = f"{tc_id}__thought__{part_signature}"
                if _fc_name:
                    _pending_call_ids.setdefault(_fc_name, []).append(tc_id)
                tc = {
                    "id": tc_id,
                    "type": "function",
                    "function": {
                        "name": fc.get("name"),
                        "arguments": json_dumps_text(fc.get("args") or {}, ensure_ascii=False)
                    }
                }
                if part_signature:
                    tc["extra_content"] = {"google": {"thoughtSignature": part_signature}}
                tool_calls.append(tc)
                continue

            # 3. 处理函数返回 (Gemini native -> Canonical tool role)
            if "functionResponse" in part:
                fr = part["functionResponse"]
                _fr_name = fr.get("name")
                _fr_queue = _pending_call_ids.get(_fr_name) if _fr_name else None
                if _fr_queue:
                    # 并行同名调用按出现顺序逐个消费，保证 id 不重复。
                    _fr_call_id = _fr_queue.pop(0)
                else:
                    # 找不到对应 functionCall（旧历史或截断请求）时保留旧行为，
                    # 用 name 兜底而不是直接崩溃。
                    _fr_call_id = _fr_name
                raw_resp = fr.get("response")
                if isinstance(raw_resp, dict):
                    resp_dict = {
                        k: v for k, v in raw_resp.items()
                        if not str(k).startswith("media_ref") and not (isinstance(v, dict) and "$ref" in v)
                    }
                else:
                    resp_dict = raw_resp if raw_resp is not None else {}
                messages.append(Message(
                    role="tool",
                    name=_fr_name,
                    content=json_dumps_text(resp_dict, ensure_ascii=False),
                    tool_call_id=_fr_call_id
                ))
                continue

            # 4. 处理普通文本和图片
            if "text" in part:
                text = str(part.get("text", ""))
                text_acc.append(text)
                content_items.append(ContentItem(type="text", text=text))
            elif "inlineData" in part and isinstance(part.get("inlineData"), dict):
                inline = part["inlineData"]
                mime_type = inline.get("mimeType", "image/png")
                data = inline.get("data", "")
                if mime_type.startswith("image/"):
                    # 图片 → OAI 标准 image_url 格式（data URI）
                    data_uri = f"data:{mime_type};base64,{data}"
                    content_items.append(
                        ContentItem(
                            type="image_url",
                            image_url=ImageUrl(url=data_uri),
                        )
                    )
                else:
                    # 非图片（音频/PDF等） → file 格式
                    content_items.append(
                        ContentItem(
                            type="file",
                            file={"mime_type": mime_type, "data": data},
                        )
                    )
            elif "fileData" in part and isinstance(part.get("fileData"), dict):
                file_data = part["fileData"]
                mime_type = file_data.get("mimeType", "application/octet-stream")
                file_uri = file_data.get("fileUri", "")
                content_items.append(
                    ContentItem(
                        type="file",
                        file={"mime_type": mime_type, "file_uri": file_uri},
                    )
                )

        if not content_items and not reasoning_acc and not tool_calls:
            continue

        # 封装消息
        msg_kwargs = {}
        if reasoning_acc:
            msg_kwargs["reasoning_content"] = "".join(reasoning_acc)
        if tool_calls:
            msg_kwargs["tool_calls"] = tool_calls
        if msg_thought_signature:
            msg_kwargs["thoughtSignature"] = msg_thought_signature

        if len(content_items) == 1 and content_items[0].type == "text":
            messages.append(Message(role=role, content="".join(text_acc), **msg_kwargs))
        else:
            messages.append(Message(role=role, content=content_items if content_items else None, **msg_kwargs))

    model = path_params.get("model") or native_body.get("model") or ""
    action = path_params.get("action") or ""
    stream_flag = "streamGenerateContent" in action or bool(native_body.get("stream"))

    gen_config = native_body.get("generationConfig") or {}
    if not isinstance(gen_config, dict):
        gen_config = {}

    tools, tool_choice = _parse_gemini_tools(native_body)

    if not messages:
        messages = [Message(role="user", content="")]

    # 提取所有未显式处理的字段到 extra_body.google
    # 这样可以确保像 thinkingConfig 这样的字段能透传到上游
    google_extra = {
        k: v for k, v in native_body.items()
        if k not in ("contents", "systemInstruction", "generationConfig", "tools", "toolConfig", "tool_config", "model", "stream")
    }
    # 合并 generationConfig 中的额外字段
    for k, v in gen_config.items():
        if k not in ("temperature", "maxOutputTokens", "topP", "topK"):
            google_extra[k] = v

    return RequestModel(
        model=model,
        messages=messages,
        temperature=gen_config.get("temperature"),
        max_tokens=gen_config.get("maxOutputTokens"),
        top_p=gen_config.get("topP"),
        top_k=gen_config.get("topK"),
        tools=tools,
        tool_choice=tool_choice,
        stream=stream_flag,
        extra_body={"google": google_extra} if google_extra else None,
    )


def _build_gemini_function_call_part(
    tc: Dict[str, Any],
    fallback_signature: Optional[str] = None,
) -> Optional[Dict[str, Any]]:
    """将 Canonical tool_call 字典转换为 Gemini functionCall part，并还原 thoughtSignature。"""
    fn = tc.get("function")
    if not isinstance(fn, dict):
        return None
    fn_name = fn.get("name")
    if not fn_name:
        return None
    raw_args = fn.get("arguments")
    if isinstance(raw_args, dict):
        args = raw_args
    elif isinstance(raw_args, str) and raw_args:
        try:
            parsed_args = json_loads(raw_args)
            args = parsed_args if isinstance(parsed_args, dict) else {}
        except json.JSONDecodeError:
            args = {}
    else:
        args = {}

    part: Dict[str, Any] = {
        "functionCall": {
            "name": fn_name,
            "args": args,
        }
    }
    extra = tc.get("extra_content")
    google_extra = extra.get("google") if isinstance(extra, dict) else None
    sig = google_extra.get("thoughtSignature") if isinstance(google_extra, dict) else None
    tc_id = tc.get("id")
    if not sig and isinstance(tc_id, str) and "__thought__" in tc_id:
        sig = tc_id.split("__thought__", 1)[1]
    if not sig and fallback_signature:
        sig = fallback_signature
    if sig:
        part["thoughtSignature"] = sig
    return part


async def render_gemini_response(
    canonical_response: Dict[str, Any],
    model: str,
) -> Dict[str, Any]:
    """
    Canonical(OpenAI 风格) -> Gemini native response
    """
    choices = canonical_response.get("choices") or []
    parts = []
    if choices:
        msg = choices[0].get("message") or {}
        
        # 1. 思维链 (Reasoning)
        reasoning = msg.get("reasoning_content")
        if reasoning:
            parts.append({"thought": True, "text": reasoning})

        # 2. 文本内容 (Content)
        content = msg.get("content") or ""
        if isinstance(content, list):
            # 结构化 content list → Gemini parts
            for item in content:
                if not isinstance(item, dict):
                    continue
                item_type = item.get("type", "")
                if item_type == "text":
                    text = item.get("text", "")
                    if text:
                        parts.append({"text": text})
                elif item_type == "image_url":
                    image_url = item.get("image_url")
                    url = ""
                    if isinstance(image_url, dict):
                        url = image_url.get("url", "")
                    elif isinstance(image_url, str):
                        url = image_url
                    # 解析 data URI → inlineData
                    if url.startswith("data:"):
                        try:
                            # data:image/png;base64,AAAA...
                            header, b64data = url.split(",", 1)
                            mime = header.split(":", 1)[1].split(";", 1)[0]
                            parts.append({"inlineData": {"mimeType": mime, "data": b64data}})
                        except (ValueError, IndexError):
                            # 解析失败，降级为 markdown 文本
                            parts.append({"text": f"![image]({url})"})
                    else:
                        # 普通 URL，Gemini 用 fileData
                        parts.append({"fileData": {"fileUri": url}})
        elif content:
            parts.append({"text": content})

        # 3. 工具调用 (Tool Calls)
        # 如果存在 tool_calls，Gemini 期望渲染为 functionCall parts
        tool_calls = msg.get("tool_calls")
        if isinstance(tool_calls, list):
            for i, tc in enumerate(tool_calls):
                if not isinstance(tc, dict):
                    continue
                part = _build_gemini_function_call_part(
                    tc,
                    fallback_signature=msg.get("thoughtSignature") if i == 0 else None,
                )
                if part is not None:
                    parts.append(part)

        # 4.兜底签名逻辑：如果没有工具调用，将签名附在最后一个文本块上
        if not tool_calls and msg.get("thoughtSignature") and parts:
            parts[-1]["thoughtSignature"] = msg.get("thoughtSignature")

    usage = canonical_response.get("usage") or {}
    # Gemini 出口需要把 OpenAI prompt_tokens_details.cached_tokens 还原为 cachedContentTokenCount。
    cache_usage = extract_cache_usage(usage)
    usage_metadata = {
        "promptTokenCount": usage.get("prompt_tokens", 0),
        "candidatesTokenCount": usage.get("completion_tokens", 0),
        "totalTokenCount": usage.get("total_tokens", 0),
    }
    if cache_usage["cached_tokens"] > 0:
        usage_metadata["cachedContentTokenCount"] = cache_usage["cached_tokens"]

    return {
        "candidates": [
            {
                "content": {"role": "model", "parts": parts or [{"text": ""}]},
                "finishReason": "STOP",
            }
        ],
        "usageMetadata": usage_metadata,
    }


async def render_gemini_stream(canonical_sse_chunk: str) -> str:
    """
    Canonical SSE -> Gemini SSE

    输入: "data: {...}\n\n"
    输出: "data: {...}\n\n" (Gemini candidates 格式)

    支持 delta.content 为结构化 list（图片等）或普通 string。
    """
    if not isinstance(canonical_sse_chunk, str):
        return canonical_sse_chunk

    if not canonical_sse_chunk.startswith("data: "):
        return canonical_sse_chunk

    data_str = canonical_sse_chunk[6:].strip()
    if data_str == "[DONE]":
        return ""

    try:
        canonical = json_loads(data_str)
    except json.JSONDecodeError:
        return canonical_sse_chunk

    error = canonical.get("error")
    if error:
        if not isinstance(error, dict):
            error = {"message": str(error)}
        status_code = canonical.get("status_code") or 502
        status = {400: "INVALID_ARGUMENT", 401: "UNAUTHENTICATED", 403: "PERMISSION_DENIED",
                  404: "NOT_FOUND", 429: "RESOURCE_EXHAUSTED", 503: "UNAVAILABLE",
                  504: "DEADLINE_EXCEEDED"}.get(status_code, "INTERNAL")
        event = {"error": {"code": status_code, "status": status,
                           "message": error.get("message", "Upstream stream failed")}}
        return f"data: {json_dumps_text(event, ensure_ascii=False)}\n\n"

    usage = canonical.get("usage")
    choices = canonical.get("choices") or []
    if not choices:
        if isinstance(usage, dict):
            # usage-only chunk 没有 choices；这里直接输出 Gemini usageMetadata，避免流式转换时丢失缓存命中字段。
            cache_usage = extract_cache_usage(usage)
            usage_metadata = {
                "promptTokenCount": usage.get("prompt_tokens", 0),
                "candidatesTokenCount": usage.get("completion_tokens", 0),
                "totalTokenCount": usage.get("total_tokens", 0),
            }
            if cache_usage["cached_tokens"] > 0:
                usage_metadata["cachedContentTokenCount"] = cache_usage["cached_tokens"]
            return f"data: {json_dumps_text({'usageMetadata': usage_metadata}, ensure_ascii=False)}\n\n"
        return ""

    delta = choices[0].get("delta") or {}
    content = delta.get("content")
    reasoning = delta.get("reasoning_content") or ""
    thought_signature = delta.get("thoughtSignature")

    gemini_chunk: Dict[str, Any] = {
        "candidates": [
            {
                "content": {
                    "role": "model",
                    "parts": [],
                }
            }
        ]
    }

    parts = gemini_chunk["candidates"][0]["content"]["parts"]

    if reasoning:
        parts.append({"thought": True, "text": reasoning})

    if isinstance(content, list):
        # 结构化 content items（图片等）→ Gemini parts
        for item in content:
            if not isinstance(item, dict):
                continue
            item_type = item.get("type", "")
            if item_type == "text":
                text = item.get("text", "")
                if text:
                    parts.append({"text": text})
            elif item_type == "image_url":
                image_url = item.get("image_url")
                url = ""
                if isinstance(image_url, dict):
                    url = image_url.get("url", "")
                elif isinstance(image_url, str):
                    url = image_url
                if url.startswith("data:"):
                    try:
                        header, b64data = url.split(",", 1)
                        mime = header.split(":", 1)[1].split(";", 1)[0]
                        parts.append({"inlineData": {"mimeType": mime, "data": b64data}})
                    except (ValueError, IndexError):
                        parts.append({"text": f"![image]({url})"})
                else:
                    parts.append({"fileData": {"fileUri": url}})
    elif content:
        # 普通 string content
        parts.append({"text": content})

    tool_calls = delta.get("tool_calls")
    if isinstance(tool_calls, list):
        for i, tc in enumerate(tool_calls):
            if not isinstance(tc, dict):
                continue
            part = _build_gemini_function_call_part(
                tc,
                fallback_signature=thought_signature if i == 0 else None,
            )
            if part is not None:
                if part.get("thoughtSignature") == thought_signature:
                    thought_signature = None
                parts.append(part)

    if thought_signature and parts:
        parts[-1]["thoughtSignature"] = thought_signature

    finish_reason = choices[0].get("finish_reason")
    if finish_reason:
        gemini_chunk["candidates"][0]["finishReason"] = "STOP"

    usage = canonical.get("usage")
    if isinstance(usage, dict):
        cache_usage = extract_cache_usage(usage)
        gemini_chunk["usageMetadata"] = {
            "promptTokenCount": usage.get("prompt_tokens", 0),
            "candidatesTokenCount": usage.get("completion_tokens", 0),
            "totalTokenCount": usage.get("total_tokens", 0),
        }
        if cache_usage["cached_tokens"] > 0:
            # 内容 chunk 和 usage chunk 都走同一个映射规则，目的在于保持流式 Gemini 输出格式一致。
            gemini_chunk["usageMetadata"]["cachedContentTokenCount"] = cache_usage["cached_tokens"]

    json_data = json_dumps_text(gemini_chunk, ensure_ascii=False)
    return f"data: {json_data}\n\n"


def parse_gemini_usage(data: Any) -> Optional[Dict[str, int]]:
    """从 Gemini 格式中提取 usage"""
    if not isinstance(data, dict):
        return None
    usage = data.get("usageMetadata")
    if usage:
        prompt = (usage.get("promptTokenCount", 0) or 0) + (usage.get("toolUsePromptTokenCount", 0) or 0)
        completion = (usage.get("candidatesTokenCount", 0) or 0) + (usage.get("thoughtsTokenCount", 0) or 0)
        total = usage.get("totalTokenCount", 0) or (prompt + completion)
        # Gemini 的缓存命中字段在 usageMetadata.cachedContentTokenCount，需映射为统一 cached_tokens。
        cache_usage = extract_cache_usage(usage)
        if prompt or completion or cache_usage["cached_tokens"] or cache_usage["cache_creation_tokens"]:
            return {
                "prompt_tokens": prompt,
                "completion_tokens": completion,
                "total_tokens": total,
                **cache_usage,
            }
    return None


# ============== 自定义端点处理函数 ==============


async def _get_gemini_models(api_index: int, app):
    """获取格式化后的 Gemini 模型列表"""
    # 修改原因：Gemini 方言的 /v1beta/models 也要支持 BYOK 动态模型列表。
    # 修改方式：复用 routes.models.build_models_for_request，保持 OpenAI 和 Gemini 模型列表来源一致。
    # 目的：用户使用 x-goog-api-key 提交 BYOK token 时，也能用真实上游 key 拉取模型。
    from routes.models import build_models_for_request

    models = await build_models_for_request(api_index, app)
    
    gemini_models = []
    for m in models:
        if not isinstance(m, dict) or not m.get("id"):
            continue
        
        model_id = m["id"]
        # 确保 name 以 models/ 开头且不重复
        name = model_id if model_id.startswith("models/") else f"models/{model_id}"
        
        gemini_models.append({
            "name": name,
            "version": "v1beta",
            "displayName": model_id,
            "description": f"Zoaholic provided model: {model_id}",
            "supportedGenerationMethods": ["generateContent", "countTokens"],
            "inputTokenLimit": 30720,
            "outputTokenLimit": 2048,
        })
    return gemini_models


async def list_gemini_models_handler(
    request: "Request",
    api_index: int,
    **kwargs,
):
    """
    Gemini 模型列表端点 - GET /v1/models & /v1beta/models
    """
    from fastapi.responses import JSONResponse
    gemini_models = await _get_gemini_models(api_index, request.app)
    return JSONResponse(content={"models": gemini_models})


async def get_gemini_model_handler(
    request: "Request",
    api_index: int,
    **kwargs,
):
    """
    Gemini 获取单个模型详情 - GET /v1/models/{model} & /v1beta/models/{model}
    """
    from fastapi.responses import JSONResponse
    
    model_id = request.path_params.get("model")
    if not model_id:
        raise HTTPException(status_code=400, detail="Model ID is required")
    
    # 支持带 models/ 前缀的查询
    target_name = model_id if model_id.startswith("models/") else f"models/{model_id}"
    
    models = await _get_gemini_models(api_index, request.app)
    for m in models:
        if m["name"] == target_name:
            return JSONResponse(content=m)
            
    raise HTTPException(status_code=404, detail=f"Model not found: {model_id}")


# ============== 注册 ==============


def register() -> None:
    """注册 Gemini 方言"""
    register_dialect(
        DialectDefinition(
            id="gemini",
            name="Google Gemini",
            description="Google Gemini API 原生格式",
            parse_request=parse_gemini_request,
            render_response=render_gemini_response,
            render_stream=render_gemini_stream,
            parse_usage=parse_gemini_usage,
            target_engine="gemini",
            structured_stream=True,  # Gemini 原生支持 inlineData，保留结构化 content
            extract_token=extract_gemini_token,
            endpoints=[
                # GET /v1beta/models - 列出模型
                EndpointDefinition(
                    prefix="/v1beta",
                    path="/models",
                    methods=["GET"],
                    handler=list_gemini_models_handler,
                    tags=["Gemini Dialect"],
                    summary="List Gemini Models",
                ),
                # GET /v1/models - 列出模型
                EndpointDefinition(
                    prefix="/v1",
                    path="/models",
                    methods=["GET"],
                    handler=list_gemini_models_handler,
                    tags=["Gemini Dialect"],
                    summary="List Gemini Models (v1)",
                ),
                # GET /v1beta/models/{model:path} - 获取模型详情
                EndpointDefinition(
                    prefix="/v1beta",
                    path="/models/{model:path}",
                    methods=["GET"],
                    handler=get_gemini_model_handler,
                    tags=["Gemini Dialect"],
                    summary="Get Gemini Model",
                ),
                # GET /v1/models/{model:path} - 获取模型详情
                EndpointDefinition(
                    prefix="/v1",
                    path="/models/{model:path}",
                    methods=["GET"],
                    handler=get_gemini_model_handler,
                    tags=["Gemini Dialect"],
                    summary="Get Gemini Model (v1)",
                ),
                # POST /v1beta/models/{model:path}:generateContent - 非流式
                EndpointDefinition(
                    prefix="/v1beta",
                    path="/models/{model:path}:generateContent",
                    methods=["POST"],
                    tags=["Gemini Dialect"],
                    summary="Generate Content",
                ),
                # POST /v1/models/{model:path}:generateContent - 非流式
                EndpointDefinition(
                    prefix="/v1",
                    path="/models/{model:path}:generateContent",
                    methods=["POST"],
                    tags=["Gemini Dialect"],
                    summary="Generate Content (v1)",
                ),
                # POST /v1beta/models/{model:path}:streamGenerateContent - 流式
                EndpointDefinition(
                    prefix="/v1beta",
                    path="/models/{model:path}:streamGenerateContent",
                    methods=["POST"],
                    tags=["Gemini Dialect"],
                    summary="Stream Generate Content",
                ),
                # POST /v1/models/{model:path}:streamGenerateContent - 流式
                EndpointDefinition(
                    prefix="/v1",
                    path="/models/{model:path}:streamGenerateContent",
                    methods=["POST"],
                    tags=["Gemini Dialect"],
                    summary="Stream Generate Content (v1)",
                ),
            ],
        )
    )