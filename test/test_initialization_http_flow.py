"""Exercise setup and auth together through ASGI using a disposable SQLite DB."""
from contextlib import asynccontextmanager

import httpx
import pytest
from fastapi import Depends, FastAPI
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

import db as database
from core import initialization, jwt_utils
from core.auth import verify_api_key
from routes import auth, setup


@pytest.mark.asyncio
@pytest.mark.parametrize("existing_config", [False, True])
async def test_setup_to_authenticated_api_flow(tmp_path, monkeypatch, existing_config):
    engine = create_async_engine("sqlite+aiosqlite:///" + str(tmp_path / "setup.db"))
    sessions = async_sessionmaker(engine, expire_on_commit=False)
    async with engine.begin() as connection:
        await connection.run_sync(database.AdminUser.__table__.create)

    @asynccontextmanager
    async def session_scope():
        async with sessions() as session:
            yield session

    for module in (database, setup):
        monkeypatch.setattr(module, "async_session_scope", session_scope)
        monkeypatch.setattr(module, "DISABLE_DATABASE", False)
    monkeypatch.setattr(database, "DB_TYPE", "sqlite")
    monkeypatch.setattr(auth, "DISABLE_DATABASE", False)
    monkeypatch.delenv("JWT_SECRET", raising=False)
    monkeypatch.setattr(jwt_utils, "_CACHED_SECRET", None)
    app = FastAPI()
    keys = [{"api": "owner-key", "role": "admin"}, {"api": "user-key", "role": "user"}] if existing_config else []
    app.state.config = {"providers": [], "api_keys": keys, "preferences": {}}
    app.state.api_keys_db = keys
    app.state.api_list = [key["api"] for key in keys]
    app.state.global_rate_limit = [(999999, 60)]
    app.state.admin_initialized = False
    app.state.initialization_checked = True
    for module in (setup, auth):
        monkeypatch.setattr(module, "get_app", lambda: app)

    async def save_config(conf, **kwargs):
        return conf, conf["api_keys"], [key["api"] for key in conf["api_keys"]]

    monkeypatch.setattr(setup, "update_config", save_config)
    app.include_router(setup.router)
    app.include_router(auth.router)

    @app.get("/v1/test")
    async def protected(index: int = Depends(verify_api_key)):
        return {"index": index}

    try:
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://isolated.test") as client:
            status = (await client.get("/setup/status")).json()
            assert status["needs_setup"] and status["database_enabled"]
            assert (await client.get("/v1/test", headers={"Authorization": "Bearer owner-key"})).status_code == 503
            payload = {"username": "owner", "password": "private-test-password", "confirm_password": "private-test-password"}
            if existing_config:
                for headers in ({}, {"Authorization": "Bearer user-key"}):
                    assert (await client.post("/setup/init", json=payload, headers=headers)).status_code == 403
                assert await initialization.get_admin_user() is None
            headers = {"Authorization": "Bearer owner-key"} if existing_config else {}
            response = await client.post("/setup/init", json=payload, headers=headers)
            assert response.status_code == 200, response.text
            assert app.state.admin_initialized
            assert not (await client.get("/setup/status")).json()["needs_setup"]
            if existing_config:
                assert response.json()["admin_api_key"] == "owner-key"
                assert app.state.api_list == ["owner-key", "user-key"]
                assert (await client.get("/v1/test", headers={"Authorization": "Bearer user-key"})).status_code == 200
            assert (await client.post("/setup/init", json=payload)).status_code == 409
            login = await client.post("/auth/login", json={"username": "owner", "password": "private-test-password"})
            assert login.status_code == 200, login.text
            assert "admin_api_key" not in login.json()
            assert "owner-key" not in login.text
            token = login.json()["access_token"]
            me = await client.get("/auth/me", headers={"Authorization": "Bearer " + token})
            assert me.status_code == 200 and me.json()["role"] == "admin"
            assert "admin_api_key" not in me.json()
            assert "owner-key" not in me.text
            legacy_login = await client.post("/setup/login", json={"username": "owner", "password": "private-test-password"})
            assert legacy_login.status_code in (404, 405)
    finally:
        await engine.dispose()


@pytest.mark.asyncio
async def test_websocket_uninitialized_closes_before_accept():
    from core.dialects.openai_responses_ws import router
    app = FastAPI()
    app.state.admin_initialized = False
    app.state.api_list = ["user-key"]
    app.state.api_keys_db = [{"api": "user-key", "role": "user"}]
    app.include_router(router)
    messages = []

    async def receive():
        return {"type": "websocket.connect"}

    async def send(message):
        messages.append(message)

    scope = {"type": "websocket", "asgi": {"version": "3.0"}, "scheme": "ws", "path": "/v1/responses",
             "raw_path": b"/v1/responses", "query_string": b"", "headers": [(b"authorization", b"Bearer user-key")],
             "client": ("127.0.0.1", 10000), "server": ("isolated.test", 80), "subprotocols": []}
    await app(scope, receive, send)
    assert messages == [{"type": "websocket.close", "code": 1008, "reason": "Instance is not initialized"}]


@pytest.mark.asyncio
async def test_fresh_setup_creates_data_yaml_and_works_without_restart(tmp_path, monkeypatch):
    """全新环境无需预创建 api.yaml，初始化后自动写出文件并重建限流器，无需重启即可调用接口。"""
    from core.config import file_store, loader
    import utils

    engine = create_async_engine("sqlite+aiosqlite:///" + str(tmp_path / "fresh.db"))
    sessions = async_sessionmaker(engine, expire_on_commit=False)
    async with engine.begin() as connection:
        await connection.run_sync(database.AdminUser.__table__.create)

    @asynccontextmanager
    async def session_scope():
        async with sessions() as session:
            yield session

    target_yaml = tmp_path / "data" / "api.yaml"
    for module in (database, setup):
        monkeypatch.setattr(module, "async_session_scope", session_scope)
        monkeypatch.setattr(module, "DISABLE_DATABASE", False)
    monkeypatch.setattr(database, "DB_TYPE", "sqlite")
    monkeypatch.setattr(auth, "DISABLE_DATABASE", False)
    monkeypatch.delenv("JWT_SECRET", raising=False)
    monkeypatch.delenv("DATA_DIR", raising=False)
    monkeypatch.setenv("CONFIG_STORAGE", "file")
    monkeypatch.setattr(jwt_utils, "_CACHED_SECRET", None)
    monkeypatch.setattr(file_store, "API_YAML_PATH", str(target_yaml))

    app = FastAPI()
    app.state.config = {}
    app.state.api_keys_db = []
    app.state.api_list = []
    app.state.global_rate_limit = [(999999, 60)]
    app.state.admin_initialized = False
    app.state.initialization_checked = True
    for module in (setup, auth):
        monkeypatch.setattr(module, "get_app", lambda: app)
    app.include_router(setup.router)
    app.include_router(auth.router)

    @app.get("/v1/test")
    async def protected(index: int = Depends(verify_api_key)):
        return {"index": index}

    try:
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://isolated.test") as client:
            status = (await client.get("/setup/status")).json()
            assert status["needs_setup"] is True
            assert status["has_config"] is False
            assert status["has_admin_user"] is False
            assert status["blocked_reason"] == ""

            payload = {"username": "owner", "password": "fresh-password-123", "confirm_password": "fresh-password-123"}
            res = await client.post("/setup/init", json=payload)
            assert res.status_code == 200, res.text
            body = res.json()
            assert body["rebuilt_config"] is True
            assert body["config_backup_path"] is None
            admin_key = body["admin_api_key"]

            assert target_yaml.is_file()
            saved = utils.yaml.load(target_yaml.read_text(encoding="utf-8"))
            assert saved["providers"] == []
            assert any(k["api"] == admin_key and k["role"] == "admin" for k in saved["api_keys"])
            assert admin_key in app.state.user_api_keys_rate_limit

            # 无需重启即可直接通过网关 API Key 鉴权
            assert (await client.get("/v1/test", headers={"Authorization": f"Bearer {admin_key}"})).status_code == 200

            # 模拟重启后从磁盘重新加载配置
            reloaded_config, _, reloaded_list = await loader.load_config(app)
            assert admin_key in reloaded_list
            assert reloaded_config["providers"] == []
    finally:
        await engine.dispose()


@pytest.mark.asyncio
async def test_existing_admin_reinit_backs_up_old_yaml_and_rebuilds(tmp_path, monkeypatch):
    """已有管理员但旧 api.yaml 缺少 api_keys 时，验证原密码后备份旧文件并重建干净 api.yaml。"""
    from pathlib import Path
    from core.config import file_store
    from core.security import hash_password
    import utils

    engine = create_async_engine("sqlite+aiosqlite:///" + str(tmp_path / "reinit.db"))
    sessions = async_sessionmaker(engine, expire_on_commit=False)
    async with engine.begin() as connection:
        await connection.run_sync(database.AdminUser.__table__.create)

    @asynccontextmanager
    async def session_scope():
        async with sessions() as session:
            yield session

    data_dir = tmp_path / "data"
    data_dir.mkdir()
    target_yaml = data_dir / "api.yaml"
    legacy_yaml = {
        "providers": [
            {"provider": "legacy-1", "engine": "openai", "api": "sk-1", "model": ["gpt-4o"]},
            {"provider": "legacy-2", "engine": "openai", "api": "sk-2", "model": ["gpt-4o-mini"]},
        ],
        "preferences": {"rate_limit": "100/min"},
    }
    with target_yaml.open("w", encoding="utf-8") as f:
        utils.yaml.dump(legacy_yaml, f)

    for module in (database, setup):
        monkeypatch.setattr(module, "async_session_scope", session_scope)
        monkeypatch.setattr(module, "DISABLE_DATABASE", False)
    monkeypatch.setattr(database, "DB_TYPE", "sqlite")
    monkeypatch.delenv("JWT_SECRET", raising=False)
    monkeypatch.delenv("DATA_DIR", raising=False)
    monkeypatch.setenv("CONFIG_STORAGE", "file")
    monkeypatch.setattr(jwt_utils, "_CACHED_SECRET", None)
    monkeypatch.setattr(file_store, "API_YAML_PATH", str(target_yaml))

    app = FastAPI()
    app.state.config = legacy_yaml
    app.state.api_keys_db = []
    app.state.api_list = []
    app.state.global_rate_limit = [(999999, 60)]
    app.state.admin_initialized = False
    app.state.initialization_checked = True
    monkeypatch.setattr(setup, "get_app", lambda: app)
    app.include_router(setup.router)

    try:
        async with sessions() as session:
            session.add(database.AdminUser(
                id=1, username="owner", password_hash=hash_password("orig-secret-pass"), jwt_secret="persisted-jwt-secret"
            ))
            await session.commit()

        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://isolated.test") as client:
            status = (await client.get("/setup/status")).json()
            assert status["needs_setup"] is True
            assert status["has_config"] is True
            assert status["has_admin_user"] is True
            assert status["requires_existing_password"] is True
            assert status["requires_admin_key"] is False
            assert status["blocked_reason"] == ""

            wrong = await client.post("/setup/init", json={
                "username": "owner", "password": "wrong-password", "confirm_password": "wrong-password"
            })
            assert wrong.status_code == 403
            assert utils.yaml.load(target_yaml.read_text(encoding="utf-8")) == legacy_yaml

            ok = await client.post("/setup/init", json={
                "username": "owner", "password": "orig-secret-pass", "confirm_password": "orig-secret-pass"
            })
            assert ok.status_code == 200, ok.text
            body = ok.json()
            assert body["rebuilt_config"] is True
            backup_path = Path(body["config_backup_path"])
            assert backup_path.is_file()
            assert backup_path.parent == data_dir / "config_backups"
            assert utils.yaml.load(backup_path.read_text(encoding="utf-8")) == legacy_yaml

            rebuilt = utils.yaml.load(target_yaml.read_text(encoding="utf-8"))
            assert rebuilt["providers"] == []
            assert any(k["api"] == body["admin_api_key"] and k["role"] == "admin" for k in rebuilt["api_keys"])
            assert app.state.admin_initialized is True
    finally:
        await engine.dispose()


@pytest.mark.asyncio
async def test_legacy_yaml_without_admin_or_keys_blocks_anonymous_init(tmp_path, monkeypatch):
    """存在旧 api.yaml（有渠道无 api_keys）且无管理员账号时，必须拒绝匿名初始化并保持文件不动。"""
    from core.config import file_store
    import utils

    engine = create_async_engine("sqlite+aiosqlite:///" + str(tmp_path / "blocked.db"))
    sessions = async_sessionmaker(engine, expire_on_commit=False)
    async with engine.begin() as connection:
        await connection.run_sync(database.AdminUser.__table__.create)

    @asynccontextmanager
    async def session_scope():
        async with sessions() as session:
            yield session

    target_yaml = tmp_path / "api.yaml"
    legacy_yaml = {"providers": [{"provider": "legacy", "engine": "openai", "api": "sk-1", "model": ["gpt-4o"]}]}
    with target_yaml.open("w", encoding="utf-8") as f:
        utils.yaml.dump(legacy_yaml, f)

    for module in (database, setup):
        monkeypatch.setattr(module, "async_session_scope", session_scope)
        monkeypatch.setattr(module, "DISABLE_DATABASE", False)
    monkeypatch.setattr(database, "DB_TYPE", "sqlite")
    monkeypatch.delenv("DATA_DIR", raising=False)
    monkeypatch.setenv("CONFIG_STORAGE", "file")
    monkeypatch.setattr(file_store, "API_YAML_PATH", str(target_yaml))

    app = FastAPI()
    app.state.config = legacy_yaml
    app.state.api_keys_db = []
    app.state.api_list = []
    app.state.global_rate_limit = [(999999, 60)]
    app.state.admin_initialized = False
    app.state.initialization_checked = True
    monkeypatch.setattr(setup, "get_app", lambda: app)
    app.include_router(setup.router)

    try:
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://isolated.test") as client:
            status = (await client.get("/setup/status")).json()
            assert status["needs_setup"] is True
            assert status["has_config"] is True
            assert status["has_admin_user"] is False
            assert status["blocked_reason"] != ""

            res = await client.post("/setup/init", json={
                "username": "attacker", "password": "password123", "confirm_password": "password123"
            })
            assert res.status_code == 409
            assert await initialization.get_admin_user() is None
            assert utils.yaml.load(target_yaml.read_text(encoding="utf-8")) == legacy_yaml
    finally:
        await engine.dispose()


@pytest.mark.asyncio
async def test_setup_persistence_failure_does_not_publish_runtime_state(tmp_path, monkeypatch):
    """初始化落盘失败时必须返回 500，且不污染内存运行态。"""
    from core.config import file_store, service

    engine = create_async_engine("sqlite+aiosqlite:///" + str(tmp_path / "fail.db"))
    sessions = async_sessionmaker(engine, expire_on_commit=False)
    async with engine.begin() as connection:
        await connection.run_sync(database.AdminUser.__table__.create)

    @asynccontextmanager
    async def session_scope():
        async with sessions() as session:
            yield session

    for module in (database, setup):
        monkeypatch.setattr(module, "async_session_scope", session_scope)
        monkeypatch.setattr(module, "DISABLE_DATABASE", False)
    monkeypatch.setattr(database, "DB_TYPE", "sqlite")
    monkeypatch.delenv("DATA_DIR", raising=False)
    monkeypatch.setenv("CONFIG_STORAGE", "file")
    monkeypatch.setattr(file_store, "API_YAML_PATH", str(tmp_path / "api.yaml"))
    monkeypatch.setattr(service, "save_api_yaml", lambda *args, **kwargs: (_ for _ in ()).throw(RuntimeError("disk readonly")))

    app = FastAPI()
    app.state.config = {}
    app.state.api_keys_db = []
    app.state.api_list = []
    app.state.global_rate_limit = [(999999, 60)]
    app.state.admin_initialized = False
    app.state.initialization_checked = True
    monkeypatch.setattr(setup, "get_app", lambda: app)
    app.include_router(setup.router)

    try:
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://isolated.test") as client:
            res = await client.post("/setup/init", json={
                "username": "owner", "password": "password123", "confirm_password": "password123"
            })
            assert res.status_code == 500
            assert app.state.api_list == []
            assert app.state.admin_initialized is False
    finally:
        await engine.dispose()


@pytest.mark.asyncio
@pytest.mark.parametrize("content", ["# comment only\n", "providers: []\napi_keys: []\npreferences: {}\n"])
async def test_empty_or_template_yaml_does_not_block_fresh_setup(tmp_path, monkeypatch, content):
    """仅含注释或空骨架的 api.yaml 不应阻塞全新环境匿名初始化。"""
    from core.config import file_store

    engine = create_async_engine("sqlite+aiosqlite:///" + str(tmp_path / "template.db"))
    sessions = async_sessionmaker(engine, expire_on_commit=False)
    async with engine.begin() as connection:
        await connection.run_sync(database.AdminUser.__table__.create)

    @asynccontextmanager
    async def session_scope():
        async with sessions() as session:
            yield session

    target_yaml = tmp_path / "data" / "api.yaml"
    target_yaml.parent.mkdir()
    target_yaml.write_text(content, encoding="utf-8")

    for module in (database, setup):
        monkeypatch.setattr(module, "async_session_scope", session_scope)
        monkeypatch.setattr(module, "DISABLE_DATABASE", False)
    monkeypatch.setattr(database, "DB_TYPE", "sqlite")
    monkeypatch.delenv("JWT_SECRET", raising=False)
    monkeypatch.delenv("DATA_DIR", raising=False)
    monkeypatch.setenv("CONFIG_STORAGE", "file")
    monkeypatch.setattr(jwt_utils, "_CACHED_SECRET", None)
    monkeypatch.setattr(file_store, "API_YAML_PATH", str(target_yaml))

    app = FastAPI()
    app.state.config = {}
    app.state.api_keys_db = []
    app.state.api_list = []
    app.state.global_rate_limit = [(999999, 60)]
    app.state.admin_initialized = False
    app.state.initialization_checked = True
    monkeypatch.setattr(setup, "get_app", lambda: app)
    app.include_router(setup.router)

    try:
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://isolated.test") as client:
            status = (await client.get("/setup/status")).json()
            assert status["blocked_reason"] == ""
            assert status["has_config"] is False
            res = await client.post("/setup/init", json={
                "username": "owner", "password": "password123", "confirm_password": "password123"
            })
            assert res.status_code == 200, res.text
    finally:
        await engine.dispose()


@pytest.mark.asyncio
@pytest.mark.parametrize("storage_mode", ["url", "files"])
async def test_setup_rejects_unwritable_or_unknown_config_storage(tmp_path, monkeypatch, storage_mode):
    """只读 CONFIG_STORAGE=url 或拼写错误的存储模式必须在建账号前返回 400。"""
    from core.config import file_store

    engine = create_async_engine("sqlite+aiosqlite:///" + str(tmp_path / "storage.db"))
    sessions = async_sessionmaker(engine, expire_on_commit=False)
    async with engine.begin() as connection:
        await connection.run_sync(database.AdminUser.__table__.create)

    @asynccontextmanager
    async def session_scope():
        async with sessions() as session:
            yield session

    for module in (database, setup):
        monkeypatch.setattr(module, "async_session_scope", session_scope)
        monkeypatch.setattr(module, "DISABLE_DATABASE", False)
    monkeypatch.setattr(database, "DB_TYPE", "sqlite")
    monkeypatch.delenv("DATA_DIR", raising=False)
    monkeypatch.delenv("SYNC_CONFIG_TO_FILE", raising=False)
    monkeypatch.setenv("CONFIG_STORAGE", storage_mode)
    monkeypatch.setattr(file_store, "API_YAML_PATH", str(tmp_path / "api.yaml"))

    app = FastAPI()
    app.state.config = {}
    app.state.api_keys_db = []
    app.state.api_list = []
    app.state.global_rate_limit = [(999999, 60)]
    app.state.admin_initialized = False
    app.state.initialization_checked = True
    monkeypatch.setattr(setup, "get_app", lambda: app)
    app.include_router(setup.router)

    try:
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://isolated.test") as client:
            res = await client.post("/setup/init", json={
                "username": "owner", "password": "password123", "confirm_password": "password123"
            })
            assert res.status_code == 400
            assert await initialization.get_admin_user() is None
    finally:
        await engine.dispose()
