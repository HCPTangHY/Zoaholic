"""Setup / 初始化向导

目标：首次启动时可以通过 Web UI 或接口设置管理员账号密码，并生成最小可用配置。

设计要点：
- 全新环境：匿名创建管理员账号，生成管理员 Key，自动写出配置文件（默认 data/api.yaml）。
- 已有有效配置（包含 api_keys）但缺少管理员账号：需验证配置中显式 role: admin 的 Key，保留原配置并补建管理员。
- 已有管理员账号但缺少可用 api_keys：需验证原管理员账号密码，覆盖前自动备份旧 api.yaml 到 data/config_backups/，然后重建干净配置。
- 存在旧 api.yaml（含渠道或非空内容）但既无管理员账号也无 api_keys：拒绝匿名初始化，提示先在服务器上移走旧配置。
- 旧配置迁移由用户自行复制文件完成，初始化不做自动合并。

注意：
- 该路由使用 /setup 前缀（非 /v1），避免被 StatsMiddleware 对 /v1 的 API Key 鉴权拦截。
"""

import asyncio
import os
import secrets
from typing import Optional

from fastapi import APIRouter, Body, Depends, HTTPException, Request
from pydantic import BaseModel, Field

from core.auth import _extract_token, authenticate_admin_api_key_token, select_admin_api_key
from core.config import file_store as config_file
from core.env import env_bool
from core.initialization import get_admin_user, refresh_initialization
from core.log_config import logger
from core.security import MAX_PASSWORD_INPUT_CHARS, hash_password, verify_user_credentials
from db import DISABLE_DATABASE, async_session_scope
from routes.auth import (
    _check_login_lockout,
    _clear_login_failures,
    _extract_login_client_ip,
    _record_login_failure,
)
from routes.deps import get_app, rate_limit_dependency
from utils import update_config, yaml


router = APIRouter(prefix="/setup", tags=["Setup"])
_setup_lock = asyncio.Lock()


def _get_config_storage() -> str:
    """配置存储策略。

    默认 file：以 api.yaml 为权威配置源。
    """

    return (os.getenv("CONFIG_STORAGE") or "file").strip().lower()


class SetupStatus(BaseModel):
    needs_setup: bool
    has_config: bool
    has_admin_user: bool
    database_enabled: bool
    # 修改原因：前端需要区分“补建管理员”“验证原密码重建配置”与“旧文件阻塞”，不能只靠 has_config 猜测。
    # 修改方式：由服务端统一判定并返回明确字段。
    # 目的：避免缺少 api_keys 时误判为空配置，也避免对已存在配置的恢复给出错误提示。
    requires_admin_key: bool = False
    requires_existing_password: bool = False
    blocked_reason: str = ""


class SetupInitRequest(BaseModel):
    username: str = Field(..., min_length=1, max_length=64)
    password: str = Field(..., min_length=6, max_length=MAX_PASSWORD_INPUT_CHARS, strict=True)
    confirm_password: str = Field(..., min_length=6, max_length=MAX_PASSWORD_INPUT_CHARS, strict=True)

    # 可选：允许用户自己指定管理员 API Key（否则沿用旧配置中的管理员 Key，或自动生成）
    admin_api_key: Optional[str] = Field(default=None)


class SetupInitResponse(BaseModel):
    admin_api_key: str
    # 修改原因：重建配置时需要告知调用方是否重写了配置及旧文件备份位置。
    # 修改方式：响应增加 rebuilt_config 与 config_backup_path 字段。
    # 目的：让用户清楚初始化已生成新配置，并可按备份路径自行迁移旧配置。
    rebuilt_config: bool = False
    config_backup_path: Optional[str] = None


async def _get_admin_user():
    return await get_admin_user()


async def _create_admin_user(username: str, password: str, jwt_secret: str) -> None:
    from db import AdminUser

    if DISABLE_DATABASE:
        raise HTTPException(status_code=500, detail="Database is disabled; cannot persist admin user.")

    from db import DB_TYPE

    try:
        pwd_hash = hash_password(password)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from None
    jwt_secret = (jwt_secret or "").strip()

    # Keep create-only behavior. The unique id arbitrates concurrent setup
    # requests across workers; report the losing insert as a conflict.
    try:
        async with async_session_scope() as db:
            if (DB_TYPE or "sqlite").lower() == "d1":
                await db.execute(
                    "INSERT INTO admin_user (id, username, password_hash, jwt_secret) VALUES (?, ?, ?, ?)",
                    [1, username, pwd_hash, jwt_secret],
                )
            else:
                db.add(AdminUser(id=1, username=username, password_hash=pwd_hash, jwt_secret=jwt_secret))
                await db.commit()
    except Exception:
        if await _get_admin_user() is not None:
            raise HTTPException(status_code=409, detail="Administrator was initialized by another request") from None
        raise


def _generate_admin_api_key() -> str:
    # 使用 zk- 前缀
    return "zk-" + secrets.token_urlsafe(36)


_select_admin_api_key_from_config = select_admin_api_key


def _has_existing_config_file() -> bool:
    """file/auto 模式下检查磁盘是否已有包含实际渠道/Key 或损坏内容的 api.yaml。

    空文件、纯注释或空的模板骨架（providers/api_keys 均为空）不阻塞全新初始化；
    文件无法读取或 YAML 损坏时按存在旧配置处理（fail-closed），避免静默覆盖。
    """
    if _get_config_storage() in ("db", "url"):
        return False
    path = getattr(config_file, "API_YAML_PATH", "")
    if not path or not os.path.isfile(path):
        return False
    try:
        with open(path, "r", encoding="utf-8") as file:
            raw = file.read()
        if not raw.strip():
            return False
        parsed = yaml.load(raw)
        if parsed is None:
            return False
        if not isinstance(parsed, dict):
            return True
        return bool(parsed.get("providers") or parsed.get("api_keys"))
    except Exception:
        return True


def _setup_requirements(app, admin_user) -> tuple:
    """返回 (has_api_keys, has_existing_config, requires_admin_key, requires_existing_password, blocked_reason)。"""
    has_api_keys = bool(getattr(app.state, "api_list", None))
    config_obj = getattr(app.state, "config", None)
    has_existing_providers = bool(isinstance(config_obj, dict) and config_obj.get("providers"))
    has_existing_file = False if (has_api_keys or has_existing_providers) else _has_existing_config_file()
    has_existing_config = has_api_keys or has_existing_providers or has_existing_file

    if admin_user is not None and has_api_keys:
        return True, True, False, False, ""

    if admin_user is not None:
        return False, has_existing_config, False, True, ""

    if has_api_keys:
        return True, True, True, False, ""

    if has_existing_config:
        # 修改原因：存在旧配置但既无管理员账号也无 api_keys 时，匿名初始化会允许未授权访问者直接覆盖现有实例。
        # 修改方式：拦截匿名重建，要求管理员先在服务器上移走旧配置或补充 role: admin Key。
        # 目的：在保持全新环境开箱即用的同时，不给已有实例留下未授权接管入口。
        if _get_config_storage() == "db":
            blocked_reason = (
                "检测到数据库中已有配置，但当前没有管理员账号，也缺少可用的 api_keys。"
                "为避免未授权覆盖，请先在数据库中备份并清理旧配置后重新初始化，"
                "或在配置中添加一把 role: admin 的 Key 后重启服务。"
            )
        else:
            blocked_reason = (
                "检测到已有配置文件，但当前没有管理员账号，也缺少可用的 api_keys。"
                "为避免未授权覆盖，请先在服务器上备份并移走现有 api.yaml 后刷新页面重新初始化；"
                "如需保留原配置，请在 api_keys 中添加一把 role: admin 的 Key 并重启服务。"
            )
        return False, True, False, False, blocked_reason

    return False, False, False, False, ""


def _publish_runtime_config(app, config: dict, keys: list, api_list: list) -> None:
    """把持久化成功的配置同步到运行时状态，保证初始化后无需重启即可使用。"""
    app.state.config = config
    app.state.api_keys_db = keys
    app.state.api_list = api_list

    from core.byok import build_byok_prefixes
    from core.ip_blacklist import apply_runtime_ip_blacklists
    from routes.admin import _rebuild_runtime_rate_limits

    app.state.byok_prefixes = build_byok_prefixes(keys)
    apply_runtime_ip_blacklists(app, config=config, api_keys_db=keys)
    # 修改原因：首次初始化后若不重建限流器，用户立即调用网关可能因缺少限流项而触发限流异常。
    # 修改方式：复用管理端保存配置后的限流与配额重建逻辑。
    # 目的：保证初始化完成后无需重启服务即可正常处理请求。
    _rebuild_runtime_rate_limits(app)


@router.get("/status", response_model=SetupStatus)
async def setup_status():
    app = get_app()

    try:
        admin_user = await _get_admin_user()
        ready = await refresh_initialization(app, force=True)
    except Exception:
        app.state.admin_initialized = False
        app.state.needs_setup = True
        raise HTTPException(status_code=503, detail="Initialization state is unavailable") from None

    _, has_existing_config, requires_admin_key, requires_existing_password, blocked_reason = _setup_requirements(
        app, admin_user
    )

    return SetupStatus(
        needs_setup=not ready,
        has_config=has_existing_config,
        has_admin_user=admin_user is not None,
        database_enabled=not DISABLE_DATABASE,
        requires_admin_key=requires_admin_key,
        requires_existing_password=requires_existing_password,
        blocked_reason=blocked_reason,
    )


@router.post("/init", response_model=SetupInitResponse, dependencies=[Depends(rate_limit_dependency)])
async def setup_init(request: Request, payload: SetupInitRequest = Body(...)):
    """执行初始化：创建或验证管理员，并在需要时重建最小可用配置。"""

    async with _setup_lock:
        return await _setup_init(request, payload)


async def _setup_init(request: Request, payload: SetupInitRequest):
    if DISABLE_DATABASE:
        raise HTTPException(
            status_code=500,
            detail="Database is disabled; cannot run setup wizard. Please set DISABLE_DATABASE=false and provide DATABASE_URL.",
        )

    if payload.password != payload.confirm_password:
        raise HTTPException(status_code=400, detail="Passwords do not match")

    app = get_app()
    admin_user = await _get_admin_user()
    has_api_keys, _, _, _, blocked_reason = _setup_requirements(app, admin_user)

    if has_api_keys and admin_user is not None:
        raise HTTPException(status_code=409, detail="Already initialized")

    client_ip = _extract_login_client_ip(request)

    # 场景 A：已有有效配置（含 api_keys）但缺管理员账号 -> 验证显式 role: admin Key，保留原配置并补建管理员。
    if has_api_keys:
        token = await _extract_token(request, None)
        authenticate_admin_api_key_token(app, token, client_ip, require_explicit_role=True)
        await _create_admin_user(payload.username.strip(), payload.password, secrets.token_urlsafe(48))

        admin_api_key = _select_admin_api_key_from_config(
            getattr(app.state, "config", None)
        ) or _select_admin_api_key_from_config(
            {"api_keys": getattr(app.state, "api_keys_db", None) or []}
        )
        if not admin_api_key:
            raise HTTPException(status_code=500, detail="Administrator API Key is missing from existing configuration")

        if not await refresh_initialization(app, force=True, repair_secret=True):
            raise HTTPException(
                status_code=503,
                detail="Initialization is incomplete; check database and JWT configuration",
            )
        app.state.admin_api_key = [admin_api_key]
        logger.info("Setup completed; admin account created for existing configuration.")
        return SetupInitResponse(admin_api_key=admin_api_key, rebuilt_config=False, config_backup_path=None)

    # 场景 B：存在旧配置但既无管理员也无 api_keys -> 拒绝匿名覆盖。
    if blocked_reason:
        raise HTTPException(status_code=409, detail=blocked_reason)

    # 场景 C / D（全新初始化，或已有管理员但缺少 api_keys）都需要写出新配置，先校验配置存储可写。
    config_storage = _get_config_storage()
    save_to_db = config_storage in ("auto", "db")
    save_to_file = config_storage in ("file", "auto") or env_bool("SYNC_CONFIG_TO_FILE", False)
    if config_storage == "url" and not save_to_db:
        raise HTTPException(
            status_code=400,
            detail="当前配置来自只读 CONFIG_URL，无法通过初始化写入新配置。请改用 CONFIG_STORAGE=file 或 db。",
        )
    if not (save_to_file or save_to_db):
        raise HTTPException(
            status_code=400,
            detail=f"不支持的配置存储模式 CONFIG_STORAGE={config_storage!r}，无法写入配置。请设置为 file、db 或 auto。",
        )

    if admin_user is not None:
        # 场景 C：已有管理员但缺少 api_keys -> 验证原账号密码后重建干净配置（不修改管理员账号密码）。
        _check_login_lockout(client_ip)
        if not verify_user_credentials(
            admin_user.username, admin_user.password_hash, payload.username.strip(), payload.password
        ):
            _record_login_failure(client_ip)
            raise HTTPException(status_code=403, detail="Existing administrator credentials are required")
        _clear_login_failures(client_ip)
    else:
        # 场景 D：全新环境 -> 匿名创建管理员账号。
        await _create_admin_user(payload.username.strip(), payload.password, secrets.token_urlsafe(48))

    admin_api_key = (payload.admin_api_key or "").strip() or _generate_admin_api_key()
    conf_seed = {
        "providers": [],
        "api_keys": [
            {
                "api": admin_api_key,
                "role": "admin",
                "model": ["all"],
            }
        ],
        "preferences": {},
    }

    persistence_meta: dict = {}
    try:
        # 修改原因：初始化向导明确要求重建可用配置文件，同时旧文件必须先备份到 data/config_backups/。
        # 修改方式：通过 update_config 的显式参数放宽本次渠道数量保护、触发备份并执行落盘校验。
        # 目的：避免旧配置阻塞初始化，并防止保存失败时误报成功。
        config, api_keys_db, api_list = await update_config(
            conf_seed,
            use_config_url=False,
            skip_model_fetch=True,
            save_to_file=save_to_file,
            save_to_db=save_to_db,
            allow_mass_shrink=True,
            backup_existing=True,
            strict_persistence=True,
            persistence_meta=persistence_meta,
        )
    except HTTPException:
        raise
    except (ValueError, TypeError) as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:
        logger.exception("Setup failed to persist configuration")
        raise HTTPException(status_code=500, detail=f"初始化写入配置失败：{exc}") from exc

    _publish_runtime_config(app, config, api_keys_db, api_list)

    # Only this authenticated recovery path (or startup) may repair a missing
    # persisted signing secret; the public status endpoint remains read-only.
    if not await refresh_initialization(app, force=True, repair_secret=True):
        raise HTTPException(status_code=503, detail="Initialization is incomplete; check database and JWT configuration")
    app.state.admin_api_key = [admin_api_key]

    backup_path = persistence_meta.get("backup_path")
    logger.info("Setup completed; configuration initialized (backup=%s).", backup_path)
    return SetupInitResponse(
        admin_api_key=admin_api_key,
        rebuilt_config=True,
        config_backup_path=backup_path,
    )
