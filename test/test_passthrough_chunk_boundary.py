"""Gemini 非流式透传按完整响应执行空回检测和出站拦截。"""

import httpx
import pytest

from core.middleware import request_info
from plugins.gemini_empty_retry import wrapped_passthrough_gemini_response


ANSWER = '{"candidates":[{"content":{"parts":[{"text":"正常回复"}]}}]}\n'
THOUGHT_ONLY = '{"candidates":[{"content":{"parts":[{"thought":true,"text":"思考"}]}}]}'


async def _collect(*bodies, retry=True, status=200):
    calls = 0

    async def fragments(body):
        # 同时切开 JSON 字段与 UTF-8 多字节字符，经过真实的 HTTPX 增量解码。
        for byte in body.encode():
            yield bytes([byte])

    def upstream(request):
        nonlocal calls
        assert calls < len(bodies), "非空响应或上游错误触发了多余的重试"
        body = bodies[calls]
        calls += 1
        return httpx.Response(status, content=fragments(body), headers={"content-type": "application/json"})

    token = request_info.set({"_gemini_empty_retry_enabled": retry, "_gemini_empty_retry_max": 2})
    try:
        async with httpx.AsyncClient(transport=httpx.MockTransport(upstream)) as client:
            source = wrapped_passthrough_gemini_response(client, "https://gemini.invalid", {}, {}, "gemini-test", 5)
            chunks = [chunk async for chunk in source]
    finally:
        request_info.reset(token)
    assert calls == len(bodies)
    return chunks


@pytest.mark.asyncio
@pytest.mark.parametrize("retry", [False, True])
async def test_fragmented_response_reaches_outbound_in_one_piece(retry):
    assert await _collect(ANSWER, retry=retry) == [ANSWER]


@pytest.mark.asyncio
async def test_retry_discards_only_the_empty_attempt():
    assert await _collect(THOUGHT_ONLY, ANSWER) == [ANSWER]


@pytest.mark.asyncio
async def test_upstream_error_stays_structured_without_retry():
    assert await _collect('{"error":"quota"}', status=429) == [
        {"error": "passthrough_non_stream HTTP Error", "status_code": 429, "details": {"error": "quota"}}
    ]
