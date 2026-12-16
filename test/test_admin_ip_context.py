"""Offline admin-IP regressions: synthetic app state, actual auth, no upstream HTTP."""
import asyncio
from types import SimpleNamespace

import httpx
import pytest
from fastapi import Depends, FastAPI, WebSocket

BLOCKED_IP = "203.0.113.8"
ALLOWED_IP = "198.51.100.9"
ADMIN_KEY = "fixture-admin-ip-key"


@pytest.fixture(autouse=True)
def isolated_runtime(tmp_path, monkeypatch):
    monkeypatch.chdir(tmp_path)
    monkeypatch.setenv("DISABLE_DATABASE", "true")
    monkeypatch.setenv("DB_TYPE", "sqlite")
    monkeypatch.setenv("DATABASE_URL", "sqlite+aiosqlite:///:memory:")
    monkeypatch.setenv("DB_PATH", str(tmp_path / "unused.db"))
    monkeypatch.setenv("API_YAML_PATH", str(tmp_path / "unused-api.yaml"))
    monkeypatch.setenv("JWT_SECRET", "offline-admin-ip-signing-secret-not-a-real-credential")
    monkeypatch.setenv("TRUSTED_PROXIES", "127.0.0.0/8,10.0.0.0/8,::1")
    monkeypatch.delenv("TRUST_CF_HEADERS", raising=False)
    monkeypatch.setenv("MAX_REQUEST_BODY_BYTES", "1024")

    async def deny_async(*args, **kwargs):
        pytest.fail("Real HTTP is forbidden in admin-IP regression tests")

    def deny_sync(*args, **kwargs):
        pytest.fail("Real HTTP is forbidden in admin-IP regression tests")

    monkeypatch.setattr(httpx.AsyncHTTPTransport, "handle_async_request", deny_async)
    monkeypatch.setattr(httpx.HTTPTransport, "handle_request", deny_sync)
    ready = asyncio.Event()
    ready.set()
    from core import db_gate
    monkeypatch.setattr(db_gate, "db_ready", ready)
    from core import middleware
    monkeypatch.setattr(middleware, "DISABLE_DATABASE", True)
    monkeypatch.setattr(middleware, "db_ready", ready)
    info_token = middleware.request_info.set({})
    ip_token = middleware.client_ip_ctx.set(None)
    try:
        yield middleware
    finally:
        middleware.client_ip_ctx.reset(ip_token)
        middleware.request_info.reset(info_token)


@pytest.fixture
def gateway(isolated_runtime, monkeypatch):
    from core.auth import verify_admin_api_key
    from core.dialects.openai_responses_ws import _authenticate
    from core.ip_blacklist import apply_runtime_ip_blacklists, get_client_ip_from_request_info
    from core.jwt_utils import issue_jwt
    from routes import auth

    app = FastAPI()
    app.state.admin_initialized = True
    app.state.initialization_checked = True
    app.state.api_list = [ADMIN_KEY]
    app.state.api_keys_db = [{"api": ADMIN_KEY, "role": "admin"}]
    app.state.config = {"api_keys": app.state.api_keys_db,
                        "preferences": {"log_raw_data_retention_hours": 0}}
    app.add_middleware(isolated_runtime.StatsMiddleware)
    monkeypatch.setattr(auth, "get_app", lambda: app)
    app.dependency_overrides[auth.rate_limit_dependency] = lambda: None
    app.include_router(auth.router)

    # /auth/me intentionally requires a JWT after admin authentication. Use the
    # actual admin dependency on another non-/v1 route to cover static API keys.
    @app.get("/admin/ip-probe")
    async def admin_probe(token=Depends(verify_admin_api_key)):
        return {"client_ip": get_client_ip_from_request_info()}

    @app.websocket("/admin/ws-ip-probe")
    async def ws_probe(websocket: WebSocket):
        index, _, error = _authenticate(websocket)
        if index is None:
            await websocket.close(code=1008, reason=error or "Unauthorized")
            return
        await websocket.accept()
        await websocket.close()

    def policy(level):
        app.state.config.pop("ip_blacklist", None)
        app.state.api_keys_db[0].pop("ip_blacklist", None)
        if level == "global":
            app.state.config["ip_blacklist"] = [BLOCKED_IP]
        elif level == "key":
            app.state.api_keys_db[0]["ip_blacklist"] = [BLOCKED_IP]
        apply_runtime_ip_blacklists(app)

    policy(None)
    return SimpleNamespace(app=app, policy=policy, middleware=isolated_runtime,
                           jwt=issue_jwt({"sub": "fixture-admin", "role": "admin"}))


def identity(gateway, credential):
    return (("/auth/me", gateway.jwt) if credential == "jwt"
            else ("/admin/ip-probe", ADMIN_KEY))


async def http_get(gateway, path, token, peer, extra_headers=()):
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=gateway.app, client=(peer, 123)),
        base_url="http://isolated.test", trust_env=False,
    ) as client:
        return await client.get(path, headers=[("authorization", "Bearer " + token), *extra_headers])


@pytest.mark.asyncio
@pytest.mark.parametrize("credential", ["jwt", "key"])
@pytest.mark.parametrize("level", ["global", "key"])
@pytest.mark.parametrize("peer", [BLOCKED_IP, ALLOWED_IP])
async def test_non_v1_admin_auth_enforces_ip_policies(gateway, credential, level, peer):
    gateway.policy(level)
    path, token = identity(gateway, credential)
    response = await http_get(gateway, path, token, peer)
    assert response.status_code == (403 if peer == BLOCKED_IP else 200)
    if peer == BLOCKED_IP:
        assert "admin_api_key" not in response.json()
    elif credential == "jwt":
        assert "admin_api_key" not in response.json()
        assert response.json()["role"] == "admin"
    else:
        assert response.json()["client_ip"] == peer
    assert gateway.middleware.client_ip_ctx.get() is None


@pytest.mark.asyncio
@pytest.mark.parametrize("credential", ["jwt", "key"])
@pytest.mark.parametrize("peer,old_ip", [(BLOCKED_IP, ALLOWED_IP), (ALLOWED_IP, BLOCKED_IP)])
async def test_current_source_overrides_stale_statistics_and_restores_outer_context(gateway, credential, peer, old_ip):
    gateway.policy("key")
    m = gateway.middleware
    marker = {"client_ip": old_ip, "outer_marker": True}
    info_token = m.request_info.set(marker)
    ip_token = m.client_ip_ctx.set(old_ip)
    try:
        path, token = identity(gateway, credential)
        response = await http_get(gateway, path, token, peer)
        assert response.status_code == (403 if peer == BLOCKED_IP else 200)
        assert m.request_info.get() is marker
        assert m.client_ip_ctx.get() == old_ip
    finally:
        m.client_ip_ctx.reset(ip_token)
        m.request_info.reset(info_token)


def test_legacy_request_info_fallback_only_without_current_http_context(isolated_runtime):
    from core.ip_blacklist import get_client_ip_from_request_info
    m = isolated_runtime
    info_token = m.request_info.set({"client_ip": BLOCKED_IP})
    ip_token = m.client_ip_ctx.set(ALLOWED_IP)
    try:
        assert get_client_ip_from_request_info() == ALLOWED_IP
        m.client_ip_ctx.set(None)
        assert get_client_ip_from_request_info() == BLOCKED_IP
        m.request_info.set({})
        assert get_client_ip_from_request_info("missing") == "missing"
    finally:
        m.client_ip_ctx.reset(ip_token)
        m.request_info.reset(info_token)


def http_scope(app, peer=BLOCKED_IP, path="/admin/probe", method="GET"):
    return {"type": "http", "http_version": "1.1", "method": method,
            "path": path, "raw_path": path.encode(), "root_path": "", "query_string": b"",
            "scheme": "http", "client": (peer, 123), "server": ("isolated.test", 80),
            "app": app, "headers": []}


async def receive_disconnect():
    return {"type": "http.disconnect"}


async def ignore_send(message):
    pass


@pytest.mark.asyncio
@pytest.mark.parametrize("outcome", ["success", "exception", "cancel"])
async def test_context_resets_on_success_exception_and_actual_task_cancellation(gateway, outcome):
    from core.ip_blacklist import get_client_ip_from_request_info
    m = gateway.middleware
    entered = asyncio.Event()
    restored = []
    marker = {"client_ip": ALLOWED_IP}

    async def downstream(scope, receive, send):
        assert get_client_ip_from_request_info() == BLOCKED_IP
        entered.set()
        if outcome == "exception":
            raise RuntimeError("synthetic downstream error")
        if outcome == "cancel":
            await asyncio.Event().wait()
        await send({"type": "http.response.start", "status": 204, "headers": []})
        await send({"type": "http.response.body", "body": b""})

    async def run_request():
        info_token = m.request_info.set(marker)
        ip_token = m.client_ip_ctx.set(ALLOWED_IP)
        try:
            await m.StatsMiddleware(downstream)(http_scope(gateway.app), receive_disconnect, ignore_send)
        finally:
            restored.append((m.client_ip_ctx.get(), m.request_info.get() is marker))
            m.client_ip_ctx.reset(ip_token)
            m.request_info.reset(info_token)

    task = asyncio.create_task(run_request())
    await asyncio.wait_for(entered.wait(), 2)
    if outcome == "cancel":
        task.cancel()
        with pytest.raises(asyncio.CancelledError):
            await task
    elif outcome == "exception":
        with pytest.raises(RuntimeError, match="synthetic downstream"):
            await task
    else:
        await task
    assert restored == [(ALLOWED_IP, True)]
    assert m.client_ip_ctx.get() is None


@pytest.mark.asyncio
@pytest.mark.parametrize("path,method", [("/admin/probe", "GET"), ("/v1/oauth/callback", "GET"), ("/anything", "OPTIONS")])
async def test_context_covers_early_dispatch_paths_and_restores_after_global_rejection(gateway, path, method):
    from core.ip_blacklist import get_client_ip_from_request_info
    m = gateway.middleware
    calls = []
    sent = []

    async def downstream(scope, receive, send):
        calls.append(get_client_ip_from_request_info())

    async def send(message):
        sent.append(message)

    ip_token = m.client_ip_ctx.set(ALLOWED_IP)
    try:
        wrapped = m.StatsMiddleware(downstream)
        await wrapped(http_scope(gateway.app, path=path, method=method), receive_disconnect, send)
        assert calls == [BLOCKED_IP]
        assert m.client_ip_ctx.get() == ALLOWED_IP
        gateway.policy("global")
        await wrapped(http_scope(gateway.app, path=path, method=method), receive_disconnect, send)
        assert calls == [BLOCKED_IP]
        assert sent[0]["status"] == 403
        assert m.client_ip_ctx.get() == ALLOWED_IP
    finally:
        m.client_ip_ctx.reset(ip_token)


@pytest.mark.asyncio
@pytest.mark.parametrize("nested_exception", [False, True])
async def test_nested_requests_restore_current_outer_ip_not_stale_statistics(gateway, nested_exception):
    from core.ip_blacklist import get_client_ip_from_request_info
    m = gateway.middleware
    seen = []

    async def inner(scope, receive, send):
        seen.append(get_client_ip_from_request_info())
        if nested_exception:
            raise RuntimeError("inner failed")

    async def outer(scope, receive, send):
        seen.append(get_client_ip_from_request_info())
        try:
            await m.StatsMiddleware(inner)(http_scope(gateway.app, ALLOWED_IP), receive, send)
        except RuntimeError:
            assert nested_exception
        seen.append(get_client_ip_from_request_info())

    marker = {"client_ip": "192.0.2.7"}
    info_token = m.request_info.set(marker)
    ip_token = m.client_ip_ctx.set("192.0.2.6")
    try:
        await m.StatsMiddleware(outer)(http_scope(gateway.app), receive_disconnect, ignore_send)
        assert seen == [BLOCKED_IP, ALLOWED_IP, BLOCKED_IP]
        assert m.client_ip_ctx.get() == "192.0.2.6"
        assert m.request_info.get() is marker
    finally:
        m.client_ip_ctx.reset(ip_token)
        m.request_info.reset(info_token)


@pytest.mark.asyncio
@pytest.mark.parametrize("transport", ["http", "websocket"])
@pytest.mark.parametrize("level", [None, "global", "key"])
async def test_invalid_left_xff_prefix_preserves_real_ip_policy_http_and_ws(gateway, transport, level):
    gateway.policy(level)
    xff = "invalid, " + BLOCKED_IP + ", 10.0.0.2"
    if transport == "http":
        response = await http_get(gateway, "/admin/ip-probe", ADMIN_KEY, "127.0.0.1", [("x-forwarded-for", xff)])
        assert response.status_code == (403 if level else 200)
        if not level:
            assert response.json()["client_ip"] == BLOCKED_IP
    else:
        scope = http_scope(gateway.app, "127.0.0.1", "/admin/ws-ip-probe")
        scope.update(type="websocket", scheme="ws", subprotocols=[], headers=[
            (b"authorization", ("Bearer " + ADMIN_KEY).encode()), (b"x-forwarded-for", xff.encode())])
        sent = []
        messages = iter([{"type": "websocket.connect"}, {"type": "websocket.disconnect", "code": 1000}])

        async def receive():
            return next(messages)

        async def send(message):
            sent.append(message)

        await gateway.app(scope, receive, send)
        if level:
            assert sent == [{"type": "websocket.close", "code": 1008, "reason": "IP is blocked"}]
        else:
            assert sent[0]["type"] == "websocket.accept"
