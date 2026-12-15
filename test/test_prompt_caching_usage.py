"""Prompt caching usage extraction tests.

这些测试先固定各上游 usage 字段的输入与期望输出，目的是防止后续修改
只记录普通 token 而遗漏缓存命中和缓存创建 token。
"""

import json

import pytest

from core.channels.openai_responses_channel import _responses_events_to_sse, convert_responses_to_chat_completions
from core.dialects.passthrough import parse_passthrough_usage
from core.stream_convert import assemble_stream_to_json
from core.streaming import LoggingStreamingResponse
from core.utils import truncate_for_logging
from core.dialects.claude import parse_claude_usage
from core.dialects.gemini import parse_gemini_usage
from core.dialects.openai import parse_openai_usage
from core.dialects.openai_responses import parse_responses_usage
from core.middleware import request_info
from core.response_context import merge_usage


def test_openai_chat_usage_extracts_cached_tokens():
    # 这里覆盖 Chat Completions 的官方嵌套字段，确保缓存命中 token 会进入统一 usage 字典。
    usage = parse_openai_usage({
        "usage": {
            "prompt_tokens": 2006,
            "completion_tokens": 300,
            "total_tokens": 2306,
            "prompt_tokens_details": {"cached_tokens": 1920},
        }
    })

    assert usage == {
        "prompt_tokens": 2006,
        "completion_tokens": 300,
        "total_tokens": 2306,
        "cached_tokens": 1920,
        "cache_creation_tokens": 0,
    }


def test_openai_usage_extracts_deepseek_prompt_cache_hits():
    # DeepSeek 走 OpenAI 兼容通道，但字段名不同；该测试避免只支持 OpenAI 官方字段。
    usage = parse_openai_usage({
        "usage": {
            "prompt_tokens": 120,
            "completion_tokens": 30,
            "total_tokens": 150,
            "prompt_cache_hit_tokens": 96,
        }
    })

    assert usage["cached_tokens"] == 96
    assert usage["cache_creation_tokens"] == 0


def test_responses_usage_extracts_cached_tokens():
    # Responses API 的缓存字段位于 input_tokens_details，不能依赖 Chat Completions 的字段路径。
    usage = parse_responses_usage({
        "usage": {
            "input_tokens": 1000,
            "output_tokens": 50,
            "total_tokens": 1050,
            "input_tokens_details": {"cached_tokens": 880},
        }
    })

    assert usage == {
        "prompt_tokens": 1000,
        "completion_tokens": 50,
        "total_tokens": 1050,
        "cached_tokens": 880,
        "cache_creation_tokens": 0,
    }


def responses_event(kind="response.completed", cached=1536):
    return {"type": kind, "response": {
        "object": "response", "output": [],
        "usage": {"input_tokens": 2048, "output_tokens": 50,
                  "input_tokens_details": {"cached_tokens": cached},
                  "prompt_tokens_details": {"cached_tokens": 12}, "cache_read_input_tokens": 24},
    }}


@pytest.mark.parametrize("cached", [1536, 0])
@pytest.mark.parametrize("kind", ["response.completed", "response.incomplete"])
@pytest.mark.asyncio
async def test_responses_native_cache_wins_in_json_sse_and_adapter(kind, cached):
    event = responses_event(kind, cached)
    expected = {"prompt_tokens": 2048, "completion_tokens": 50, "total_tokens": 2098,
                "cached_tokens": cached, "cache_creation_tokens": 0}
    for parser in (parse_responses_usage, parse_passthrough_usage):
        assert parser(event) == expected
        assert parser(event["response"]) == expected
    converted = await convert_responses_to_chat_completions(event["response"], "test")
    assert parse_openai_usage(converted) == expected

    async def events():
        yield {"type": "response.output_text.delta", "delta": "ok"}
        yield event
        pytest.fail("terminal event must finish a persistent connection")

    info = {"model": "test", "cached_tokens": 0}
    token = request_info.set(info)
    try:
        result = await assemble_stream_to_json(_responses_events_to_sse(events(), "test"))
    finally:
        request_info.reset(token)
    assert parse_openai_usage(result) == expected
    assert info["cached_tokens"] == cached and info["prompt_tokens"] == 2048


@pytest.mark.asyncio
async def test_responses_native_stream_assembly_and_event_log():
    final = responses_event()
    start = {"type": "response.output_text.delta", "delta": "x" * 3500}
    wire = ''.join(f'event: {e["type"]}\r\ndata: {json.dumps(e)}\r\n\r\n' for e in (start, final))
    saved = truncate_for_logging(wire)
    assert '"cached_tokens": 1536' in saved and "x" * 3000 not in saved

    async def chunks():
        yield wire.encode()

    assert await assemble_stream_to_json(chunks()) == final["response"]
    info = {"model": "test"}
    wrapper = LoggingStreamingResponse(chunks(), media_type="text/event-stream", current_info=info,
                                       dialect_id="openai-responses")
    assert b''.join([chunk async for chunk in wrapper._logging_iterator()]) == wire.encode()
    assert info["cached_tokens"] == 1536 and info["prompt_tokens"] == 2048


@pytest.mark.parametrize("dialect", ["openai-responses", "openai"])
@pytest.mark.parametrize("stream", [True, False])
def test_final_native_zero_replaces_provisional_cache_without_adding_to_input(dialect, stream):
    info = {"model": "test"}
    response = LoggingStreamingResponse(None, current_info=info, dialect_id=dialect)
    response._try_extract_usage({"type": "response.in_progress", "response": {"usage": {
        "input_tokens": 3000, "input_tokens_details": {"cached_tokens": 2345},
    }}})
    final = responses_event(cached=0)
    response._try_extract_usage(final if stream else final["response"])
    assert (info["cached_tokens"], info["prompt_tokens"], info["total_tokens"]) == (0, 2048, 2098)


def test_responses_usage_without_object_and_chat_keep_distinct_field_priority():
    usage = responses_event(cached=0)["response"]["usage"]
    usage["prompt_tokens"] = 40
    assert parse_passthrough_usage({"usage": usage})["cached_tokens"] == 0
    for data, expected in [({"usage": usage}, (2048, 0)),
                           ({"object": "chat.completion", "choices": [], "usage": usage}, (40, 12))]:
        info = {"model": "test"}
        LoggingStreamingResponse(None, current_info=info)._try_extract_usage(data)
        assert (info["prompt_tokens"], info.get("cached_tokens", 0)) == expected


def test_responses_missing_details_falls_back_to_chat_without_affecting_chat_precedence():
    event = responses_event()
    usage = event["response"]["usage"]
    del usage["input_tokens_details"]
    assert parse_responses_usage(event)["cached_tokens"] == 12
    assert parse_responses_usage({"type": "response.completed", "response": {"usage": None}}) is None
    assert parse_openai_usage({"usage": {"prompt_tokens": 2048, "prompt_tokens_details": {"cached_tokens": 12},
                                          "input_tokens_details": {"cached_tokens": 1536}}})["cached_tokens"] == 12


@pytest.mark.asyncio
async def test_force_stream_plugin_keeps_cache_when_assembling_chat_chunks(monkeypatch):
    from plugins.force_stream import _assemble_stream_to_response

    async def chunks(*args, **kwargs):
        yield 'data: {"usage":{"prompt_tokens":20,"prompt_tokens_details":{"cached_tokens":12}}}\n\n'
        yield 'data: {"usage":{"completion_tokens":3}}\n\n'

    monkeypatch.setattr("core.response.fetch_response_stream", chunks)
    result = [part async for part in _assemble_stream_to_response(None, "", {}, {}, "openai-responses", "test", 5)]
    assert parse_openai_usage(result[0]) == {"prompt_tokens": 20, "completion_tokens": 3, "total_tokens": 23,
                                             "cached_tokens": 12, "cache_creation_tokens": 0}


def test_claude_usage_adds_cache_tokens_to_prompt_total():
    # Claude 的 input_tokens 不包含缓存部分；统一 prompt_tokens 需要补上创建和读取缓存的 token。
    usage = parse_claude_usage({
        "usage": {
            "input_tokens": 86,
            "output_tokens": 300,
            "cache_read_input_tokens": 1920,
            "cache_creation_input_tokens": 86,
        }
    })

    assert usage == {
        "prompt_tokens": 2092,
        "completion_tokens": 300,
        "total_tokens": 2392,
        "cached_tokens": 1920,
        "cache_creation_tokens": 86,
    }


def test_gemini_usage_extracts_cached_content_token_count():
    # Gemini 使用 usageMetadata.cachedContentTokenCount；该字段需要映射到统一 cached_tokens。
    usage = parse_gemini_usage({
        "usageMetadata": {
            "promptTokenCount": 600,
            "candidatesTokenCount": 40,
            "totalTokenCount": 640,
            "cachedContentTokenCount": 512,
        }
    })

    assert usage == {
        "prompt_tokens": 600,
        "completion_tokens": 40,
        "total_tokens": 640,
        "cached_tokens": 512,
        "cache_creation_tokens": 0,
    }


def test_merge_usage_persists_cache_fields_in_current_request_info():
    # 适配器直接写 current_info 时也要保留缓存字段，避免只在方言解析路径生效。
    current = {"prompt_tokens": 0, "completion_tokens": 0, "total_tokens": 0}
    token = request_info.set(current)
    try:
        merge_usage(
            prompt_tokens=2006,
            completion_tokens=300,
            total_tokens=2306,
            cached_tokens=1920,
            cache_creation_tokens=86,
        )
    finally:
        request_info.reset(token)

    assert current["cached_tokens"] == 1920
    assert current["cache_creation_tokens"] == 86
