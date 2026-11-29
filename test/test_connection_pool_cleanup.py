import asyncio
from types import SimpleNamespace

import httpx
import pytest
from fastapi import BackgroundTasks

from core.client_manager import ClientManager
from core.dialects.registry import EndpointDefinition
from core.dialects.router import _create_generic_handler
from core.stream_pipeline import iter_sse_with_keepalive
from core.streaming import LoggingStreamingResponse


@pytest.mark.asyncio
async def test_client_manager_keeps_pool_timeout_short_when_request_read_timeout_is_long():
    captured = {}

    async def upstream(request):
        captured.update(request.extensions["timeout"])
        return httpx.Response(200, json={"ok": True})

    manager = ClientManager()
    await manager.init({"transport": httpx.MockTransport(upstream)})
    try:
        async with manager.get_client("https://example.com") as client:
            response = await client.get("https://example.com/test", timeout=900)
        assert response.status_code == 200
        assert captured["read"] == 900
        assert captured["pool"] == 10.0
    finally:
        await manager.close()


@pytest.mark.asyncio
async def test_dialect_stream_closes_inner_iterator_when_outer_stream_is_closed(monkeypatch):
    closed = asyncio.Event()

    async def inner_stream():
        try:
            yield "data: {}\n\n"
            await asyncio.sleep(3600)
        finally:
            closed.set()

    class ModelHandler:
        async def request_model(self, **kwargs):
            return LoggingStreamingResponse(inner_stream(), media_type="text/event-stream")

    monkeypatch.setattr("routes.deps.get_model_handler", lambda: ModelHandler())
    endpoint = EndpointDefinition(path="/v1/chat/completions", methods=["POST"])
    handler = _create_generic_handler("openai", endpoint)
    request = SimpleNamespace(
        json=lambda: _async_value({"model": "test", "messages": [], "stream": True}),
        headers={},
        path_params={},
        url=SimpleNamespace(path="/v1/chat/completions"),
    )

    response = await handler(request, BackgroundTasks(), api_index=0)
    assert await response.body_iterator.__anext__() == "data: {}\n\n"
    await response.body_iterator.aclose()
    await asyncio.wait_for(closed.wait(), timeout=1)


@pytest.mark.asyncio
async def test_keepalive_wait_task_finishes_cancellation_cleanup():
    closed = asyncio.Event()

    async def source():
        try:
            await asyncio.sleep(3600)
            yield "unused"
        finally:
            closed.set()

    stream = iter_sse_with_keepalive(source(), interval=0.01)
    assert await stream.__anext__() == ": keepalive\n\n"
    await stream.aclose()
    await asyncio.wait_for(closed.wait(), timeout=1)


async def _async_value(value):
    return value


@pytest.mark.asyncio
async def test_per_key_proxy_template_isolates_clients_narrows_pool_and_aligns_oauth(monkeypatch, tmp_path):
    import hashlib
    from core.http import expand_proxy_url, format_proxy_key_tag, install as install_http_hooks, proxy_context
    from core.middleware import request_info
    from core.oauth.manager import OAuthManager
    from core.channels import vertex_channel
    from core.channels.responses_ws import resolve_transport_proxy

    install_http_hooks()

    key_a = "sa-alpha@proj.iam.gserviceaccount.com"
    key_b = "sa-beta@proj.iam.gserviceaccount.com"
    expected_tag_a = f"k_{hashlib.sha256(key_a.encode('utf-8')).hexdigest()[:12]}"
    expected_tag_b = f"k_{hashlib.sha256(key_b.encode('utf-8')).hexdigest()[:12]}"
    assert format_proxy_key_tag(key_a) == expected_tag_a
    assert format_proxy_key_tag("*") == "k_default"
    assert format_proxy_key_tag(None) == "k_default"

    # Static proxy stays untouched and is_per_key is False
    assert expand_proxy_url("http://172.28.0.1:10809", key_a) == ("http://172.28.0.1:10809", False)

    template = "http://{key}:x@172.28.0.1:10821"
    manager = ClientManager(pool_size=300, max_keepalive_connections=100, max_clients=2)
    await manager.init({"verify": True})
    try:
        tok_a = request_info.set({"_used_api_key": key_a})
        try:
            async with manager.get_client("https://aiplatform.googleapis.com/v1", template) as client_a1:
                pass
            async with manager.get_client("https://aiplatform.googleapis.com/v1", template) as client_a2:
                pass
            assert client_a1 is client_a2
            assert f"aiplatform.googleapis.com_http://{expected_tag_a}:x@172.28.0.1:10821" in manager.clients
            # Check narrowed per-key connection limits (16 / 4) on proxy transport pool
            proxy_mounts = list(client_a1._mounts.values())
            pool_a = proxy_mounts[0]._pool
            assert pool_a._max_connections == 16
            assert pool_a._max_keepalive_connections == 4

            # WebSocket and bare AsyncClient inside proxy_context get the exact same expanded proxy
            ws_prov = {"preferences": {"proxy": template}}
            assert resolve_transport_proxy(ws_prov) == f"http://{expected_tag_a}:x@172.28.0.1:10821"
            with proxy_context(template):
                async with httpx.AsyncClient() as bare_client:
                    assert len(bare_client._mounts) == 1
        finally:
            request_info.reset(tok_a)

        tok_b = request_info.set({"_used_api_key": key_b})
        try:
            async with manager.get_client("https://aiplatform.googleapis.com/v1", template) as client_b:
                pass
            assert client_b is not client_a1
            assert len(manager.clients) == 2
        finally:
            request_info.reset(tok_b)

        # Touch key_a again so key_b becomes LRU, then insert static proxy -> key_b is evicted cleanly
        tok_a2 = request_info.set({"_used_api_key": key_a})
        try:
            async with manager.get_client("https://aiplatform.googleapis.com/v1", template):
                pass
        finally:
            request_info.reset(tok_a2)

        async with manager.get_client("https://api.openai.com/v1", "http://172.28.0.1:10809") as static_client:
            static_pool = list(static_client._mounts.values())[0]._pool
            assert static_pool._max_connections == 300
            assert static_pool._max_keepalive_connections == 100

        assert len(manager.clients) == 2
        assert f"aiplatform.googleapis.com_http://{expected_tag_a}:x@172.28.0.1:10821" in manager.clients
        assert f"aiplatform.googleapis.com_http://{expected_tag_b}:x@172.28.0.1:10821" not in manager.clients
    finally:
        await manager.close()

    # OAuthManager.resolve() refresh uses the exact same k_<sha256[:12]> proxy tag for key_a
    observed_oauth_proxies = []

    async def fake_get_access_token(client_email: str, private_key: str, proxy_url: str | None = None) -> str:
        observed_oauth_proxies.append(proxy_url)
        return "ya29.refreshed"

    monkeypatch.setattr(vertex_channel, "get_access_token", fake_get_access_token)
    rt_cfg = {
        "providers": [
            {"provider": "Vertex-Sticky", "engine": "vertex-gemini", "preferences": {"proxy": template}},
        ],
        "preferences": {},
    }
    oauth_mgr = OAuthManager(str(tmp_path / "oauth_state.json"))
    oauth_mgr.set_config_ref(lambda: rt_cfg)
    await oauth_mgr.init()
    oauth_mgr.register_provider("vertex-gemini", vertex_channel.VertexProvider())
    oauth_mgr._state["Vertex-Sticky"] = {
        key_a: {
            "type": "vertex-gemini",
            "client_email": key_a,
            "private_key": "-----BEGIN PRIVATE KEY-----\ntest\n-----END PRIVATE KEY-----\n",
            "expires_at": 0,
        }
    }
    resolved_tok = await oauth_mgr.resolve("Vertex-Sticky", key_a)
    assert resolved_tok == "ya29.refreshed"
    assert observed_oauth_proxies == [f"http://{expected_tag_a}:x@172.28.0.1:10821"]
