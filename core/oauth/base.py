"""OAuth provider 抽象基类与渠道作用域配置解析工具。"""

import os
from abc import ABC, abstractmethod
from typing import Callable, Iterable, Literal


def read_env_proxy() -> str | None:
    """读取进程环境变量中的 HTTP(S) 代理配置。"""
    for key in ("HTTPS_PROXY", "https_proxy", "HTTP_PROXY", "http_proxy"):
        val = os.environ.get(key)
        if isinstance(val, str) and val.strip():
            return val.strip()
    return None


def resolve_oauth_provider_context(
    config: dict | None,
    fallback_getter: Callable[[], dict] | None = None,
    engines: Iterable[str] = (),
    *,
    include_env_proxy: bool = True,
) -> tuple[dict, str | None]:
    """解析目标渠道配置字典与生效代理地址，禁止已指定渠道时跨渠道借用其他同引擎渠道配置。

    支持三种输入形态：
    1. OAuthManager 构造的渠道作用域配置 ``{"_oauth_scoped": True, "providers": [...], "preferences": ...}``：
       仅读取 ``providers[0]``（若目标渠道尚未落盘保存则为空字典，绝不回退扫描其他同引擎渠道），
       代理依次回退全局 ``preferences.proxy`` 与环境变量。
    2. 单渠道 provider 配置字典（如 ``fetch_quota`` 直接传入的 ``channel_config``）：
       直接读取该渠道配置，代理回退 ``fallback_getter()`` 的全局 ``preferences.proxy`` 与环境变量。
    3. 未限定渠道的完整运行时配置或 ``None``：
       若 ``providers`` 为含具名渠道（带 ``provider``/``name``）的真实全局配置，绝不猜测或借用任何具体渠道，
       仅回退全局 ``preferences.proxy`` 与环境变量；仅当传入无名测试夹具时匹配首个同引擎匿名项以兼容单测。
    """
    engine_set = {str(e).strip() for e in (engines or ()) if str(e).strip()}
    provider_dict: dict = {}
    global_prefs: dict = {}

    if isinstance(config, dict) and config.get("_oauth_scoped"):
        providers = config.get("providers")
        if isinstance(providers, list) and providers and isinstance(providers[0], dict):
            provider_dict = providers[0]
        if isinstance(config.get("preferences"), dict):
            global_prefs = config["preferences"]
    elif (
        isinstance(config, dict)
        and config
        and "providers" not in config
        and "api_config" not in config
    ):
        provider_dict = config
        if callable(fallback_getter):
            try:
                rt = fallback_getter()
                if isinstance(rt, dict) and isinstance(rt.get("preferences"), dict):
                    global_prefs = rt["preferences"]
            except Exception:
                pass
    else:
        runtime_cfg = config if isinstance(config, dict) else None
        if runtime_cfg is None and callable(fallback_getter):
            try:
                rt = fallback_getter()
                if isinstance(rt, dict):
                    runtime_cfg = rt
            except Exception:
                runtime_cfg = None
        if isinstance(runtime_cfg, dict):
            if isinstance(runtime_cfg.get("preferences"), dict):
                global_prefs = runtime_cfg["preferences"]
            providers = runtime_cfg.get("providers")
            if not isinstance(providers, list):
                api_cfg = runtime_cfg.get("api_config")
                providers = (
                    api_cfg.get("providers")
                    if isinstance(api_cfg, dict) and isinstance(api_cfg.get("providers"), list)
                    else []
                )
            has_named_channels = any(
                isinstance(item, dict) and (item.get("provider") or item.get("name"))
                for item in providers
            )
            if not has_named_channels:
                for item in providers:
                    if not isinstance(item, dict):
                        continue
                    if not engine_set or str(item.get("engine") or "").strip() in engine_set:
                        provider_dict = item
                        break

    prov_prefs = provider_dict.get("preferences") if isinstance(provider_dict.get("preferences"), dict) else {}
    raw_proxy = prov_prefs.get("proxy") if prov_prefs.get("proxy") is not None else provider_dict.get("proxy")
    if isinstance(raw_proxy, str) and raw_proxy.strip():
        from core.http import expand_proxy_url
        expanded, _ = expand_proxy_url(raw_proxy.strip())
        return provider_dict, expanded

    global_proxy = global_prefs.get("proxy") if isinstance(global_prefs, dict) else None
    if isinstance(global_proxy, str) and global_proxy.strip():
        from core.http import expand_proxy_url
        expanded, _ = expand_proxy_url(global_proxy.strip())
        return provider_dict, expanded

    if include_env_proxy:
        env_proxy = read_env_proxy()
        if env_proxy:
            from core.http import expand_proxy_url
            expanded, _ = expand_proxy_url(env_proxy)
            return provider_dict, expanded
    return provider_dict, None


class OAuthProvider(ABC):
    """不同 OAuth 提供商的最小统一接口。"""

    # 修改原因：不同 OAuth provider 对 redirect_uri 的限制不同，authorize 路由不能再硬编码一种回调方式。
    # 修改方式：基类提供默认 auto 声明，子类用类属性覆盖为 manual 或其他固定模式。
    # 目的：让后端可以在前端不传 mode 时按 provider 自动选择直连回调或手动粘贴。
    redirect_mode: Literal["auto", "manual"] = "auto"

    # 修改原因：manual 模式需要使用 provider 白名单内的本机回调地址，而不是 Zoaholic 线上域名。
    # 修改方式：基类提供保守默认值，具体 provider 覆盖为自己的固定 localhost callback。
    # 目的：让手动粘贴模式能复用同一套 authorize 与 exchange 流程。
    localhost_redirect_uri: str = "http://localhost:8080/callback"

    @abstractmethod
    async def refresh_token(self, credential: dict, config: dict | None = None) -> dict:
        """刷新 access_token。"""
        # 修改原因：部分 provider 的 token endpoint 需要读取最新运行时配置，不能只依赖启动时对象状态。
        # 修改方式：基类签名增加可选 config 参数；不需要配置的 provider 可以忽略该参数。
        # 目的：让 OAuthManager 能在调用刷新时把 app.state.config 的当前值传给 provider。
        ...

    @abstractmethod
    def build_auth_url(self, state: str, redirect_uri: str) -> tuple[str, str]:
        """构建 OAuth 授权 URL。"""
        # 修改原因：authorize 路由必须同时拿到授权 URL 和 PKCE verifier，基类签名需要表达真实返回结构。
        # 修改方式：把返回类型标注更新为 tuple[str, str]，与 CodexProvider 的实现保持一致。
        # 目的：减少后续 provider 实现和调用方之间的接口歧义。
        ...

    @abstractmethod
    async def exchange_code(
        self,
        code: str,
        redirect_uri: str,
        code_verifier: str | None = None,
        config: dict | None = None,
    ) -> dict:
        """授权码换 token。"""
        # 修改原因：授权码交换也会访问 token endpoint，部分 provider 需要当前运行时配置。
        # 修改方式：在保留可选 code_verifier 的基础上增加可选 config 参数。
        # 目的：让 OAuthManager 可以统一把最新配置传入 exchange_code，而不需要 provider 反向导入 main.app。
        ...

    async def fetch_quota(self, credential: dict, config: dict | None = None) -> dict | None:
        """获取账号额度信息；不支持时返回 None。"""
        # 修改原因：不同 OAuth provider 的额度来源不同，不能强制所有 provider 都实现主动查询。
        # 修改方式：基类提供可选默认实现，具体 provider 按需覆盖并通过 OAuthManager 注入当前配置。
        # 目的：让前端可以统一调用 quota API，同时保持不支持额度查询的 provider 兼容。
        return None

    @abstractmethod
    def get_default_base_url(self) -> str:
        """返回上游默认地址。"""
        # 修改原因：OAuth 渠道通常有内置上游地址。
        # 修改方式：由 provider 返回默认 base_url。
        # 目的：让注册和导入流程可以按 provider 获取默认目标。
        ...
