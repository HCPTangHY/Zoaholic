"""Offline transport regressions: body limits, handshake gates and trusted IPs."""
import asyncio

import httpx
import pytest
from fastapi import FastAPI, Request, WebSocket
from starlette.requests import ClientDisconnect

from core import middleware
from core.ip_blacklist import extract_client_ip
from core.dialects.openai_responses_ws import _get_client_ip as ws_client_ip
from core.ip_blacklist import apply_runtime_ip_blacklists


@pytest.fixture(autouse=True)
def isolated_runtime(monkeypatch):
    ready = asyncio.Event()
    ready.set()
    monkeypatch.setattr(middleware, "db_ready", ready)
    monkeypatch.setenv("MAX_REQUEST_BODY_BYTES", "8")
    monkeypatch.setenv("TRUSTED_PROXIES", "127.0.0.0/8,10.0.0.0/8,::1")
    monkeypatch.delenv("TRUST_CF_HEADERS", raising=False)
    monkeypatch.setattr(middleware, "DISABLE_DATABASE", True)


def app_state():
    app = FastAPI()
    keys = [{"api": "fixture-key", "role": "admin"}]
    app.state.api_list = ["fixture-key"]
    app.state.api_keys_db = keys
    app.state.config = {"api_keys": keys, "preferences": {"log_raw_data_retention_hours": 0}}
    app.state.admin_initialized = True
    apply_runtime_ip_blacklists(app)
    return app


def scope_for(app=None, path="/plugins/upload", method="POST", headers=()):
    return {"type": "http", "http_version": "1.1", "method": method,
            "path": path, "raw_path": path.encode(), "root_path": "", "query_string": b"",
            "scheme": "http", "client": ("127.0.0.1", 123), "server": ("test", 80),
            "app": app or app_state(), "headers": list(headers)}


def chunks(*parts):
    return [{"type": "http.request", "body": part, "more_body": i < len(parts) - 1}
            for i, part in enumerate(parts)]


async def invoke(target, scope, messages, sent=None):
    sent = [] if sent is None else sent
    queue = iter(messages)

    async def receive():
        return next(queue, {"type": "http.disconnect"})

    async def send(message):
        sent.append(message)

    await target(scope, receive, send)
    return sent


async def echo(scope, receive, send):
    body = await Request(scope, receive).body()
    await send({"type": "http.response.start", "status": 200, "headers": []})
    await send({"type": "http.response.body", "body": body})


@pytest.mark.asyncio
@pytest.mark.parametrize("path,method,content_type", [
    ("/plugins/upload", "POST", b"multipart/form-data; boundary=test"),
    ("/auth/setup", "POST", b"application/json"),
    ("/admin/import", "PUT", b"application/json"),
    ("/v1/oauth/callback", "POST", b"application/octet-stream"),
    ("/v1/transport-test", "POST", b"application/json"),
    ("/v1/transport-test", "PATCH", b"text/plain"),
    ("/v1/transport-test", "OPTIONS", b"application/json"),
])
@pytest.mark.parametrize("length", [None, b"1", b"invalid"])
async def test_actual_cumulative_limit_on_every_body_reader(path, method, content_type, length):
    headers = [(b"content-type", content_type), (b"authorization", b"Bearer fixture-key")]
    if length is not None:
        headers.append((b"content-length", length))
    sent = await invoke(middleware.StatsMiddleware(echo), scope_for(path=path, method=method, headers=headers),
                        chunks(b"1234", b"5678", b"9"))
    assert [m["status"] for m in sent if m["type"] == "http.response.start"] == [413]


@pytest.mark.asyncio
@pytest.mark.parametrize("path", ["/admin/import", "/v1/transport-test"])
async def test_exact_limit_replayed_once_and_disconnect_unchanged(path):
    observed = []

    async def downstream(scope, receive, send):
        await echo(scope, receive, send)
        observed.append(await receive())

    sent = await invoke(middleware.StatsMiddleware(downstream), scope_for(path=path, headers=[
        (b"content-type", b"application/json"), (b"authorization", b"Bearer fixture-key")]),
        chunks(b'{"a":', b' 1}'))
    assert sent[0]["status"] == 200
    assert sent[1]["body"] == b'{"a": 1}'
    assert observed == [{"type": "http.disconnect"}]


@pytest.mark.asyncio
async def test_no_eager_read_when_handler_ignores_body():
    async def no_body(scope, receive, send):
        await send({"type": "http.response.start", "status": 204, "headers": []})
        await send({"type": "http.response.body", "body": b""})

    async def forbidden_receive():
        pytest.fail("body should not be eagerly consumed")

    sent = []
    async def send(message):
        sent.append(message)
    await middleware.StatsMiddleware(no_body)(scope_for(headers=[(b"content-length", b"99999999")]),
                                             forbidden_receive, send)
    assert sent[0]["status"] == 204


@pytest.mark.asyncio
async def test_fastapi_body_parsing_cannot_translate_limit_to_400():
    app = app_state()
    app.add_middleware(middleware.StatsMiddleware)

    @app.post("/admin/import")
    async def upload(payload: dict):
        pytest.fail("Oversized body reached handler")

    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
        response = await client.post("/admin/import", content=b'{"long": "value"}',
                                     headers={"content-type": "application/json"})
    assert response.status_code == 413


@pytest.mark.asyncio
@pytest.mark.parametrize("swallow", [False, True])
async def test_downstream_cannot_replace_413_with_success(swallow):
    async def downstream(scope, receive, send):
        try:
            await receive()
        except Exception:
            if not swallow:
                raise ValueError("wrapped body error")
        await send({"type": "http.response.start", "status": 200, "headers": []})
        await send({"type": "http.response.body", "body": b"incorrect"})
    sent = await invoke(middleware.StatsMiddleware(downstream), scope_for(), chunks(b"123456789"))
    assert [m.get("status") for m in sent if m["type"] == "http.response.start"] == [413]
    assert b"incorrect" not in b"".join(m.get("body", b"") for m in sent)


@pytest.mark.asyncio
@pytest.mark.parametrize("path", ["/admin/import", "/v1/transport-test"])
async def test_overflow_after_response_started_aborts_without_second_response(path):
    async def downstream(scope, receive, send):
        await send({"type": "http.response.start", "status": 200, "headers": []})
        await send({"type": "http.response.body", "body": b"prefix", "more_body": True})
        await receive()

    sent = []
    with pytest.raises(middleware._RequestBodyTooLarge):
        await invoke(middleware.StatsMiddleware(downstream), scope_for(path=path, headers=[
            (b"authorization", b"Bearer fixture-key")]), chunks(b"123456789"), sent)
    assert len(sent) == 2
    assert sent[0]["status"] == 200


@pytest.mark.asyncio
async def test_preread_disconnect_restores_request_context():
    marker = {"marker": True}
    context = middleware.request_info.set(marker)
    try:
        sent = await invoke(middleware.StatsMiddleware(echo), scope_for(path="/v1/transport-test", headers=[
            (b"authorization", b"Bearer fixture-key"), (b"content-type", b"application/json")]),
            [{"type": "http.request", "body": b"{", "more_body": True}, {"type": "http.disconnect"}])
        assert sent == []
        assert middleware.request_info.get() is marker
    finally:
        middleware.request_info.reset(context)


@pytest.mark.asyncio
async def test_non_preread_disconnect_retains_exception_semantics():
    with pytest.raises(ClientDisconnect):
        await invoke(middleware.StatsMiddleware(echo), scope_for(), [{"type": "http.disconnect"}])


@pytest.mark.asyncio
async def test_send_disconnect_during_413_is_not_swallowed():
    async def downstream(scope, receive, send):
        try:
            await receive()
        except middleware._RequestBodyTooLarge:
            await send({"type": "http.response.start", "status": 400, "headers": []})

    async def receive():
        return {"type": "http.request", "body": b"123456789", "more_body": False}

    async def disconnected_send(message):
        raise OSError("client disconnected during rejection")

    with pytest.raises(OSError, match="client disconnected"):
        await middleware.StatsMiddleware(downstream)(scope_for(), receive, disconnected_send)


def test_limit_default_and_positive_configuration(monkeypatch):
    monkeypatch.delenv("MAX_REQUEST_BODY_BYTES")
    assert middleware.StatsMiddleware(echo).max_request_body_bytes == 64 * 1024 * 1024
    for bad in ("0", "-1", "garbage", "1.5", ""):
        monkeypatch.setenv("MAX_REQUEST_BODY_BYTES", bad)
        with pytest.raises(ValueError):
            middleware.StatsMiddleware(echo)


@pytest.mark.parametrize("authorization,api_key,expected", [
    ("Basic fixture-key", None, None), ("Bearer fixture-key extra", None, None),
    ("bEaReR   fixture-key", None, "fixture-key"), ("Bearer fixture-key", " \t ", "fixture-key"),
    ("Bearer fixture-key", "bad key", None), ("Bearer fixture-key", "other-key", "other-key"),
    ("Bearer fixture-key\r", None, None), ("Bearer fixture-key", "other\tkey", None),
])
def test_http_ws_share_strict_header_extraction(authorization, api_key, expected):
    headers = [(b"authorization", authorization.encode())]
    if api_key is not None:
        headers.append((b"x-api-key", api_key.encode()))
    assert middleware.get_api_key_from_headers(headers) == expected
    from core.dialects.openai_responses_ws import _authenticate
    scope = scope_for(headers=headers)
    scope["type"] = "websocket"
    index, _, error = _authenticate(WebSocket(scope, receive=None, send=None))
    assert (index == 0 and error is None) == (expected == "fixture-key")


@pytest.mark.parametrize("enabled,peer,cf,expected", [
    (False, "127.0.0.1", "198.51.100.1", "203.0.113.2"),
    (True, "127.0.0.1", "198.51.100.1", "198.51.100.1"),
    (True, "192.0.2.1", "198.51.100.1", "192.0.2.1"),
    (True, "127.0.0.1", "2001:db8::1", "2001:db8::1"),
    (True, "127.0.0.1", "1.2.3.4, 5.6.7.8", "203.0.113.2"),
    (True, "127.0.0.1", "1.2.3.4:80", "203.0.113.2"),
    (True, "127.0.0.1", "fe80::1%eth0", "203.0.113.2"),
    (True, "127.0.0.1", "bad", "203.0.113.2"),
    (True, "127.0.0.1", "\r198.51.100.1", "203.0.113.2"),
])
def test_cf_is_opt_in_trusted_single_ip_and_http_ws_consistent(monkeypatch, enabled, peer, cf, expected):
    monkeypatch.setenv("TRUST_CF_HEADERS", str(enabled))
    headers = [(b"cf-connecting-ip", cf.encode()), (b"x-forwarded-for", b"198.51.100.9, 203.0.113.2, 10.0.0.1")]
    scope = scope_for(headers=headers)
    scope.update(type="websocket", client=(peer, 1))
    assert middleware.StatsMiddleware._get_client_ip(scope, headers) == expected
    assert ws_client_ip(WebSocket(scope, receive=None, send=None)) == expected


def test_http_ws_combine_forwarded_headers_in_wire_order(monkeypatch):
    monkeypatch.setenv("TRUST_CF_HEADERS", "true")
    headers = [
        (b"cf-connecting-ip", b"198.51.100.1"),
        (b"cf-connecting-ip", b"198.51.100.2"),
        (b"x-forwarded-for", b"198.51.100.7"),
        (b"x-forwarded-for", b"203.0.113.2, 10.0.0.1"),
    ]
    scope = scope_for(headers=headers)
    assert middleware.StatsMiddleware._get_client_ip(scope, headers) == "203.0.113.2"
    scope["type"] = "websocket"
    assert ws_client_ip(WebSocket(scope, receive=None, send=None)) == "203.0.113.2"


@pytest.mark.parametrize("xff", ["1.2.3.4, invalid", "1.2.3.4,", "fe80::1%eth0", "1.2.3.4:80", "invalid, 10.0.0.1"])
def test_invalid_forward_chain_never_becomes_client_identity(xff):
    assert extract_client_ip({"x-forwarded-for": xff, "x-real-ip": "203.0.113.3"}, "127.0.0.1") == "203.0.113.3"
    assert extract_client_ip({"x-forwarded-for": xff, "x-real-ip": "invalid"}, "127.0.0.1") == "127.0.0.1"


@pytest.mark.asyncio
@pytest.mark.parametrize("initialized,blocked,expected", [
    (False, True, "Instance is not initialized"), (True, True, "IP is blocked"), (True, False, None),
])
async def test_ws_initialization_and_global_blacklist_precede_any_accept(initialized, blocked, expected):
    app = app_state()
    app.state.admin_initialized = initialized
    apply_runtime_ip_blacklists(app, {"ip_blacklist": ["127.0.0.1"] if blocked else []})
    async def accept(scope, receive, send):
        await send({"type": "websocket.accept"})
    scope = scope_for(app=app, path="/plugins/custom-ws")
    scope["type"] = "websocket"
    sent = await invoke(middleware.StatsMiddleware(accept), scope, [])
    if expected:
        assert sent == [{"type": "websocket.close", "code": 1008, "reason": expected}]
    else:
        assert sent == [{"type": "websocket.accept"}]


@pytest.mark.asyncio
@pytest.mark.parametrize("transport", ["http", "websocket"])
@pytest.mark.parametrize("trusted", [True, False])
async def test_cf_identity_drives_global_blacklist_only_behind_trusted_peer(monkeypatch, transport, trusted):
    monkeypatch.setenv("TRUST_CF_HEADERS", "true")
    app = app_state()
    apply_runtime_ip_blacklists(app, {"ip_blacklist": ["198.51.100.1"]})

    async def downstream(scope, receive, send):
        if transport == "websocket":
            await send({"type": "websocket.accept"})
        else:
            await send({"type": "http.response.start", "status": 204, "headers": []})
            await send({"type": "http.response.body", "body": b""})

    scope = scope_for(app=app, headers=[(b"cf-connecting-ip", b"198.51.100.1")])
    scope.update(type=transport, client=("127.0.0.1" if trusted else "192.0.2.1", 1))
    sent = await invoke(middleware.StatsMiddleware(downstream), scope, [])
    if transport == "websocket":
        assert sent[0]["type"] == ("websocket.close" if trusted else "websocket.accept")
    else:
        assert sent[0]["status"] == (403 if trusted else 204)
