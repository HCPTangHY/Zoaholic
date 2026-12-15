"""Codex OAuth 回归测试。所有上游请求均使用模拟传输。"""
import json
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock

import httpx
import pytest

from core.channels import codex_channel as codex, get_channel, responses_ws
from core.http import expand_proxy_url
from core.middleware import request_info
from core.oauth.manager import OAuthManager


URL = "https://codex.invalid/responses"
PROXY = "http://{key}:x@proxy.invalid:8080"
WS_PROVIDER = {"preferences": {"websocket": True, "proxy": PROXY}}
UNAUTHORIZED = {"status_code": 401, "error": "unauthorized"}


@pytest.fixture
def context(monkeypatch):
    manager = SimpleNamespace(
        force_refresh=AsyncMock(return_value="fresh"),
        get_credential_metadata=Mock(return_value={"account_id": "account-2"}),
        update_quota=Mock(),
    )
    monkeypatch.setattr(codex, "_oauth_manager", manager)
    info = {"_oauth_channel_id": "channel", "_used_api_key": "key", "_oauth_resolved": True,
            "_oauth_credential_metadata": {"account_id": "account-1"}, "success": True, "status_code": 200}
    token = request_info.set(info)
    try:
        yield manager, info
    finally:
        request_info.reset(token)


@pytest.mark.asyncio
@pytest.mark.parametrize("native", [True, False])
@pytest.mark.parametrize("stream", [True, False])
async def test_replay_real_http_adapters(context, native, stream):
    manager, info = context
    calls = []

    def upstream(request):
        body = json.loads(request.content)
        calls.append((request.headers, body))
        if len(calls) == 1:
            return httpx.Response(401, json={"error": "expired"})
        text = body["prompt_cache_key"]
        headers = {"x-codex-primary-used-percent": "25", "x-ratelimit-remaining-tokens": "1",
                   "x-ratelimit-limit-tokens": "10"}
        if stream:
            events = [{"type": "response.output_text.delta", "delta": text},
                      {"type": "response.completed", "response": {"usage": {}}}]
            sse = "".join(f"data: {json.dumps(event)}\n\n" for event in events)
            return httpx.Response(200, text=sse, headers={**headers, "content-type": "text/event-stream"})
        return httpx.Response(200, headers=headers, json={"output": [
            {"type": "message", "content": [{"type": "output_text", "text": text}]}]})

    channel = get_channel("codex")
    if native:
        adapter = channel.passthrough_stream_adapter if stream else channel.passthrough_response_adapter
    else:
        adapter = channel.stream_adapter if stream else channel.response_adapter
    _, headers, _ = await codex.get_codex_passthrough_meta(None, "codex", {}, "stale")
    payload = {"model": "test", "stream": stream, "prompt_cache_key": "original-session"}
    async with httpx.AsyncClient(transport=httpx.MockTransport(upstream)) as client:
        result = [x async for x in adapter(client, URL, headers, payload, "test", 5)]
    assert [h["authorization"] for h, _ in calls] == ["Bearer stale", "Bearer fresh"]
    assert [h["chatgpt-account-id"] for h, _ in calls] == ["account-1", "account-2"]
    assert calls[0][1] == calls[1][1] and calls[0][1]["prompt_cache_key"] != "original-session"
    assert headers["Authorization"] == "Bearer stale" and payload["prompt_cache_key"] == "original-session"
    assert "original-session" in str(result)
    assert ("choices" in str(result)) != native
    assert info["success"] and info["status_code"] == 200
    manager.force_refresh.assert_awaited_once_with("channel", "key", stale_access_token="stale")
    assert manager.update_quota.call_args.args[2]["quota_outer"] == 75


@pytest.mark.asyncio
@pytest.mark.parametrize("mode", ["twice", "late", "no-key", "no-channel", "no-manager", "failed", "403", "committed", "byok"])
async def test_retry_limits_and_cleanup(context, monkeypatch, mode):
    manager, info = context
    if mode == "no-key":
        info.pop("_used_api_key")
    if mode == "no-channel":
        info.pop("_oauth_channel_id")
    if mode == "no-manager":
        monkeypatch.setattr(codex, "_oauth_manager", None)
    if mode == "failed":
        manager.force_refresh.return_value = None
    if mode == "committed":
        info["_stream_committed"] = True
    if mode == "byok":
        info["_is_byok_request"] = True
    closed = []

    async def adapter(client, url, headers, *args):
        try:
            if mode == "late":
                yield "content"
            yield {"error": "forbidden", "status_code": 403} if mode == "403" else UNAUTHORIZED
        finally:
            closed.append(headers["authorization"])

    monkeypatch.setattr(codex, "fetch_responses_stream", adapter)
    result = [c async for c in codex.fetch_codex_response_stream(None, URL, {"authorization": "Bearer old"}, {}, "m", 5)]
    assert closed == (["Bearer old", "Bearer fresh"] if mode == "twice" else ["Bearer old"])
    assert manager.force_refresh.await_count == int(mode in ("twice", "failed"))
    assert result[-1]["status_code"] == (403 if mode == "403" else 401)
    assert len(result) == (2 if mode == "late" else 1)


@pytest.mark.asyncio
@pytest.mark.parametrize("mode", ["frame", "handshake", "unavailable", "after-output"])
async def test_ws_replay_and_fallback(context, monkeypatch, mode):
    manager, info = context
    info["_oauth_key_id"] = "key"
    calls = []

    async def ws(url, headers, *args, **kwargs):
        calls.append(headers["Authorization"])
        if len(calls) == 1:
            if mode == "handshake":
                cause = RuntimeError()
                cause.response = SimpleNamespace(status_code=401)
                raise responses_ws.WsUnavailable("handshake failed") from cause
            if mode == "unavailable":
                raise responses_ws.WsUnavailable("offline")
            if mode == "after-output":
                yield "start"
            yield UNAUTHORIZED
        else:
            yield "ok"

    async def http(*args):
        calls.append("http")
        yield "ok"

    monkeypatch.setattr(responses_ws, "fetch_responses_ws_stream", ws)
    monkeypatch.setattr(codex, "fetch_responses_stream", http)
    result = [x async for x in codex.fetch_codex_response_stream(
        None, URL, {"Authorization": "Bearer old"}, {}, "test", 5, provider=WS_PROVIDER)]
    if mode == "after-output":
        assert result == ["start", UNAUTHORIZED] and calls == ["Bearer old"]
    else:
        assert result == ["ok"]
        assert calls == ["Bearer old", "http" if mode == "unavailable" else "Bearer fresh"]
    assert manager.force_refresh.await_count == int(mode in ("handshake", "frame"))


@pytest.mark.asyncio
@pytest.mark.parametrize("native,late", [(False, False), (True, False), (True, True)])
async def test_error_event_inside_http_200(context, native, late):
    manager, info = context
    delta = 'event: response.output_text.delta\ndata: {"type":"response.output_text.delta","delta":"ok"}\n\n'
    error = 'event: error\ndata: {"type":"error","status":401,"error":{"message":"expired"}}\n\n'
    done = 'event: response.completed\ndata: {"type":"response.completed","response":{"usage":{}}}\n\n'
    calls = []

    def upstream(request):
        calls.append(request.headers["authorization"])
        body = (delta if late else "") + error if len(calls) == 1 else delta + done
        return httpx.Response(200, text=body, headers={"content-type": "text/event-stream"})

    channel = get_channel("codex")
    adapter = channel.passthrough_stream_adapter if native else channel.stream_adapter
    async with httpx.AsyncClient(transport=httpx.MockTransport(upstream)) as client:
        result = [x async for x in adapter(client, URL, {"Authorization": "Bearer old"}, {"stream": True}, "m", 5)]
    if late:
        assert calls == ["Bearer old"] and result == [delta + error]
        manager.force_refresh.assert_not_awaited()
    else:
        assert calls == ["Bearer old", "Bearer fresh"] and "expired" not in str(result)
        assert info["success"] and info["status_code"] == 200 and "_stream_error" not in info


@pytest.mark.asyncio
async def test_account_headers_after_passthrough_merge(context, monkeypatch):
    _, info = context
    monkeypatch.setattr(codex, "get_responses_payload", AsyncMock(return_value=(URL, {}, {})))
    _, headers, _ = await codex.get_codex_payload(None, "codex", {}, "access")
    assert headers["ChatGPT-Account-Id"] == "account-1"
    assert headers["User-Agent"].startswith(f"codex_cli_rs/{headers['version']} ")
    inbound = {"chatgpt-account-id": "other", "Session-Id": "session", "version": "old"}
    await codex._codex_payload_interceptor(None, "codex", {}, "access", URL, inbound, {})
    assert inbound["chatgpt-account-id"] == "account-1" and inbound["version"] == headers["version"]
    assert inbound["Session-Id"] == "session"
    info.pop("_oauth_credential_metadata")
    await codex._codex_payload_interceptor(None, "codex", {}, "access", URL, inbound, {})
    assert "chatgpt-account-id" not in inbound


@pytest.mark.asyncio
async def test_unresolved_account_never_becomes_bearer_and_static_key_still_works(context):
    from fastapi import HTTPException
    from core.handler import _resolve_oauth_api_key

    manager, info = context
    manager.resolve = AsyncMock(return_value=None)
    app = SimpleNamespace(state=SimpleNamespace(oauth_manager=manager))
    key = await _resolve_oauth_api_key(app, "key", channel_id="channel")
    with pytest.raises(HTTPException) as caught:
        await codex.get_codex_passthrough_meta(None, "codex", {}, key)
    assert caught.value.status_code == 503
    manager.get_credential_metadata.return_value = {}
    info["_used_api_key"] = "static"
    _, headers, _ = await codex.get_codex_passthrough_meta(None, "codex", {}, "static")
    assert headers["Authorization"] == "Bearer static" and "ChatGPT-Account-Id" not in headers


@pytest.mark.asyncio
async def test_proxy_key_is_consistent_across_refresh_and_inference(context, tmp_path):
    _, info = context
    manager = OAuthManager(str(tmp_path / "state.json"))
    provider = codex.CodexProvider()
    manager.set_config_ref(lambda: {"providers": [{"provider": "channel", "engine": "codex", **WS_PROVIDER}]})
    seen = []

    async def refresh(cred, config):
        seen.append(provider._resolve_proxy(config))
        return dict(cred, access_token="new")

    manager.register_provider("codex", SimpleNamespace(refresh_token=refresh))
    for key in ("key", "another"):
        await manager.register("channel", key, "codex", {"refresh_token": "test"})
        info["_used_api_key"] = key
        http_proxy, _ = expand_proxy_url(PROXY)
        assert responses_ws.resolve_transport_proxy(WS_PROVIDER) == http_proxy
        info["_used_api_key"] = "unrelated"
        assert await manager.force_refresh("channel", key) == "new"
        assert seen[-1] == http_proxy
    assert seen[0] != seen[1]
