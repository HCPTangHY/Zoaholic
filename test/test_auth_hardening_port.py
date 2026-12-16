"""Selective authentication hardening; in-process ASGI only, no real configuration."""
import base64
import hashlib
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock

import httpx
import pytest
from fastapi import Depends, FastAPI, HTTPException
from fastapi.security import HTTPAuthorizationCredentials

from core import security
from core.auth import (
    _extract_token,
    normalize_extracted_token,
    parse_bearer_authorization,
    verify_admin_api_key,
    verify_api_key,
)
from routes import auth, setup


def legacy_hash(password="fixture-password", iterations=120_000):
    salt = b"legacy-fixed-salt"
    digest = hashlib.pbkdf2_hmac("sha256", password.encode(), salt, iterations)
    return f"pbkdf2_sha256${iterations}${base64.b64encode(salt).decode()}${base64.b64encode(digest).decode()}"


@pytest.mark.parametrize("password", ["", "fixture-password", "密" * 256])
def test_password_storage_and_length_boundary_round_trip(password):
    stored = security.hash_password(password, iterations=1)
    assert security.verify_password(password, stored)
    assert not security.verify_password(password + "x", stored)


def test_legacy_hash_remains_compatible():
    assert security.verify_password("fixture-password", legacy_hash())


@pytest.mark.parametrize("password", [None, 7, True, b"password", [], "x" * 257])
def test_password_type_and_length_rejected_before_hashing(monkeypatch, password):
    pbkdf = Mock(side_effect=AssertionError("must not hash invalid input"))
    monkeypatch.setattr(security.hashlib, "pbkdf2_hmac", pbkdf)
    with pytest.raises(ValueError):
        security.hash_password(password)
    assert not security.verify_password(password, security._DUMMY_PASSWORD_HASH)
    pbkdf.assert_not_called()


@pytest.mark.parametrize("iterations", [0, -1, 2_000_001, True, False, "120000", 1.0, None])
def test_iteration_creation_bounds(monkeypatch, iterations):
    pbkdf = Mock(side_effect=AssertionError("must not hash invalid input"))
    monkeypatch.setattr(security.hashlib, "pbkdf2_hmac", pbkdf)
    with pytest.raises(ValueError):
        security.hash_password("password", iterations=iterations)
    pbkdf.assert_not_called()


@pytest.mark.parametrize("iterations", [1, 2_000_000])
def test_iteration_bounds_accepted_for_creation_and_verification(monkeypatch, iterations):
    pbkdf = Mock(return_value=b"x" * 32)
    monkeypatch.setattr(security.hashlib, "pbkdf2_hmac", pbkdf)
    stored = security.hash_password("password", iterations=iterations)
    assert security.verify_password("password", stored)
    assert [call.args[3] for call in pbkdf.call_args_list] == [iterations, iterations]


@pytest.mark.parametrize("bad_hash", [
    None, 12, "", "x" * 1025,
    "wrong$1$c2FsdA==$" + "MA==",
    *[f"pbkdf2_sha256${value}$c2FsdA==$" + base64.b64encode(b"x" * 32).decode()
      for value in ["0", "-1", "2000001", "True", "1.0", "+1", " 1", "١"]],
    "pbkdf2_sha256$1$$" + base64.b64encode(b"x" * 32).decode(),
    "pbkdf2_sha256$1$c2FsdA==!$" + base64.b64encode(b"x" * 32).decode(),
    "pbkdf2_sha256$1$c2FsdA==$MA==",
    "pbkdf2_sha256$1$c2FsdA==$" + base64.b64encode(b"x" * 32).decode() + "$extra",
])
def test_malformed_hash_fails_closed_without_pbkdf(monkeypatch, bad_hash):
    pbkdf = Mock(side_effect=AssertionError("must not hash invalid stored format"))
    monkeypatch.setattr(security.hashlib, "pbkdf2_hmac", pbkdf)
    assert not security.verify_password("password", bad_hash)
    pbkdf.assert_not_called()


def test_username_mismatch_still_verifies_password(monkeypatch):
    verify = Mock(return_value=True)
    monkeypatch.setattr(security, "verify_password", verify)
    assert not security.verify_user_credentials("owner", "stored", "wrong-user", "password")
    verify.assert_called_once_with("password", "stored")
    assert security.verify_user_credentials("owner", "stored", "owner", "password")
    assert not security.verify_user_credentials(None, None, "owner", "password")
    assert verify.call_args.args[1] == security._DUMMY_PASSWORD_HASH


@pytest.mark.parametrize("value", [None, 1, "", " ", "two tokens", "one,two", "a\tb", "\ttoken", "a\r\nb", "a\x00", "a\x7f", "a\x85", "a\u00a0b", "x" * 8193])
def test_invalid_token_normalization(value):
    assert normalize_extracted_token(value) is None


@pytest.mark.parametrize("value", [None, 1, "", "Basic key", "Digest key", "Bearer", "Bearer ", "Bearer key other", "Bearer key,other", "Bearer\tkey", "Bearer key\n", "Bearer key\x7f"])
def test_invalid_bearer_headers(value):
    assert parse_bearer_authorization(value) is None


def test_valid_token_formats():
    assert normalize_extracted_token(" key ") == "key"
    assert parse_bearer_authorization("  bEaReR   key  ") == "key"
    assert parse_bearer_authorization("Bearer byok-channel-upstream/key+suffix==") == "byok-channel-upstream/key+suffix=="


@pytest.mark.asyncio
@pytest.mark.parametrize("headers,scheme,expected", [
    ({"x-api-key": " x-key ", "Authorization": "Basic other"}, "Bearer", "x-key"),
    ({"x-api-key": "", "Authorization": "Bearer bearer-key"}, "Bearer", "bearer-key"),
    ({"x-api-key": " \t ", "Authorization": "Bearer bearer-key"}, "Bearer", "bearer-key"),
    ({"x-api-key": "bad key", "Authorization": "Bearer bearer-key"}, "Bearer", None),
    ({"Authorization": "Basic key"}, "Bearer", None),
    ({"Authorization": "Bearer key extra"}, "Bearer", None),
    ({"Authorization": ""}, "Bearer", None),
    ({}, "Basic", None),
    ({}, "Bearer", "dependency-key"),
])
async def test_header_precedence_cannot_be_masked_by_credentials(headers, scheme, expected):
    request = SimpleNamespace(headers=headers)
    credentials = HTTPAuthorizationCredentials(scheme=scheme, credentials="dependency-key")
    assert await _extract_token(request, credentials) == expected


@pytest.mark.asyncio
@pytest.mark.parametrize("name, value", [(b"authorization", b"Bearer key"), (b"x-api-key", b"key")])
async def test_repeated_credentials_are_rejected_by_all_entry_points(name, value):
    from starlette.requests import Request
    from core.middleware import get_api_key_from_headers

    headers = [(name, value), (name, value + b"2")]
    assert get_api_key_from_headers(headers) is None
    assert await _extract_token(Request({"type": "http", "headers": headers})) is None


@pytest.fixture
def login_app(monkeypatch):
    monkeypatch.setattr(auth, "_LOGIN_FAILURES", {})
    app = FastAPI()
    app.state.config = {"api_keys": [{"api": "fixture-key", "role": "admin"}]}
    app.state.api_list = []
    user = SimpleNamespace(username="owner", password_hash=legacy_hash())
    for module in (auth, setup):
        monkeypatch.setattr(module, "get_app", lambda: app)
        monkeypatch.setattr(module, "DISABLE_DATABASE", False)
    monkeypatch.setattr(auth, "ensure_initialized", AsyncMock())
    monkeypatch.setattr(setup, "_has_existing_config_file", lambda: False)
    monkeypatch.setenv("CONFIG_STORAGE", "file")
    monkeypatch.setattr(auth, "get_admin_user", AsyncMock(return_value=user))
    monkeypatch.setattr(setup, "_get_admin_user", AsyncMock(return_value=user))
    monkeypatch.setattr(setup, "_create_admin_user", AsyncMock(side_effect=AssertionError("unexpected DB write")))
    monkeypatch.setattr(setup, "update_config", AsyncMock(side_effect=AssertionError("unexpected config write")))
    monkeypatch.setattr(auth, "issue_jwt", lambda payload: "fixture-jwt")
    app.dependency_overrides[auth.rate_limit_dependency] = lambda: None
    app.include_router(auth.router)
    app.include_router(setup.router)
    return app


@pytest.mark.asyncio
@pytest.mark.parametrize("path", ["/auth/login", "/setup/init"])
@pytest.mark.parametrize("password", ["x" * 257, None, 123, True, ["password"]])
async def test_all_password_http_entries_reject_bad_input(login_app, path, password):
    body = {"username": "owner", "password": password, "confirm_password": password}
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=login_app), base_url="http://test") as client:
        response = await client.post(path, json=body)
    assert response.status_code == 422
    assert any(error["loc"][-1] == "password" for error in response.json()["detail"])
    if isinstance(password, str):
        assert "256" in str(response.json()["detail"])


@pytest.mark.asyncio
@pytest.mark.parametrize("path", ["/auth/login", "/setup/init"])
async def test_wrong_username_still_hashes_at_every_login_entry(login_app, monkeypatch, path):
    verify = Mock(wraps=security.verify_password)
    monkeypatch.setattr(security, "verify_password", verify)
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=login_app), base_url="http://test") as client:
        response = await client.post(path, json={"username": "wrong", "password": "fixture-password", "confirm_password": "fixture-password"})
    assert response.status_code == 403
    verify.assert_called_once()


@pytest.mark.asyncio
@pytest.mark.parametrize("path", ["/auth/login"])
async def test_successful_legacy_login(login_app, path):
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=login_app), base_url="http://test") as client:
        response = await client.post(path, json={"username": "owner", "password": "fixture-password"})
    assert response.status_code == 200
    assert response.json()["access_token"] == "fixture-jwt"
    assert "admin_api_key" not in response.json()


@pytest.mark.asyncio
@pytest.mark.parametrize("path", ["/auth/login"])
async def test_maximum_password_length_can_login(login_app, monkeypatch, path):
    password = "密" * security.MAX_PASSWORD_INPUT_CHARS
    user = SimpleNamespace(username="owner", password_hash=security.hash_password(password, iterations=1))
    monkeypatch.setattr(auth, "get_admin_user", AsyncMock(return_value=user))
    monkeypatch.setattr(setup, "_get_admin_user", AsyncMock(return_value=user))
    assert security.MAX_PASSWORD_INPUT_CHARS == 256
    setup.SetupInitRequest(username="owner", password=password, confirm_password=password)
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=login_app), base_url="http://test") as client:
        response = await client.post(path, json={"username": "owner", "password": password})
    assert response.status_code == 200


@pytest.mark.asyncio
async def test_login_hardening_preserves_lockout_and_never_returns_admin_key(login_app, monkeypatch):
    verify = Mock(wraps=security.verify_password)
    monkeypatch.setattr(security, "verify_password", verify)
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=login_app), base_url="http://test") as client:
        for _ in range(auth.MAX_LOGIN_FAILURES):
            response = await client.post("/auth/login", json={"username": "wrong", "password": "fixture-password"})
            assert response.status_code == 403
        response = await client.post("/auth/login", json={"username": "owner", "password": "fixture-password"})
        assert response.status_code == 429
        assert verify.call_count == auth.MAX_LOGIN_FAILURES
        response = await client.post("/setup/login", json={"username": "owner", "password": "fixture-password"})
        assert response.status_code == 404  # Removed upstream endpoint stays removed.
        assert "admin_api_key" not in response.json()


@pytest.mark.asyncio
async def test_confirmation_password_length_is_also_bounded(login_app):
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=login_app), base_url="http://test") as client:
        response = await client.post("/setup/init", json={"username": "owner", "password": "fixture-password", "confirm_password": "x" * 257})
    assert response.status_code == 422
    assert response.json()["detail"][0]["loc"][-1] == "confirm_password"


@pytest.mark.asyncio
async def test_create_helper_reports_invalid_password_as_4xx(monkeypatch):
    monkeypatch.setattr(setup, "DISABLE_DATABASE", False)
    with pytest.raises(HTTPException) as error:
        await setup._create_admin_user("owner", "x" * 257, "secret")
    assert error.value.status_code == 400
    assert "256" in error.value.detail


@pytest.mark.asyncio
@pytest.mark.parametrize("dependency", [verify_api_key, verify_admin_api_key])
async def test_real_http_bearer_dependency_uses_strict_raw_header(monkeypatch, dependency):
    import core.auth as core_auth
    app = FastAPI()
    app.state.api_list = ["fixture-key"]
    app.state.api_keys_db = [{"api": "fixture-key", "role": "admin"}]
    app.state.config = {"api_keys": app.state.api_keys_db}
    app.state.admin_initialized = True
    app.state.initialization_checked = True
    monkeypatch.setattr(core_auth, "get_client_ip_from_request_info", lambda: "127.0.0.1")

    @app.get("/protected")
    async def protected(token=Depends(dependency)):
        return {"ok": True}

    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
        for value in ["Basic fixture-key", "Bearer fixture-key extra", "Bearer fixture-key,other", "Bearer fixture-key\t"]:
            response = await client.get("/protected", headers={"Authorization": value})
            assert response.status_code == 403
        response = await client.get("/protected", headers={"x-api-key": "  ", "Authorization": "bEaReR   fixture-key"})
        assert response.status_code == 200
