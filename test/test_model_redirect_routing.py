import asyncio
from types import SimpleNamespace

import pytest

from core.config.service import _expand_sub_channels
from core.model_catalog import post_all_models
from core.routing import get_matching_providers
from core.utils import get_model_dict


def _make_config(providers, key_models=None):
    expanded = _expand_sub_channels(providers)
    for p in expanded:
        p["_model_dict_cache"] = get_model_dict(p)
    return {
        "api_keys": [
            {
                "api": "zk-test",
                "model": key_models or ["all"],
                "groups": ["default"],
            }
        ],
        "providers": expanded,
        "preferences": {},
    }


@pytest.mark.parametrize(
    "key_models",
    [
        ["all"],
        ["gemini-4-hydrogen", "gemini-4-hydrogen-nothinking"],
        ["AIS Free/*", "AIS Free:gemini/*"],
    ],
)
def test_redirect_only_sub_channel_never_matches_unredirected_parent_model(key_models):
    """同引擎子渠道仅配置 {upstream: alias} 重定向时，请求无后缀原名只命中主渠道，请求别名只命中子渠道。"""
    providers = [
        {
            "provider": "AIS Free",
            "engine": "gemini",
            "api": ["k1"],
            "model": ["gemini-3.8-flash", "gemini-4-hydrogen"],
            "groups": ["default"],
            "sub_channels": [
                {
                    "engine": "gemini",
                    "model": [
                        {"gemini-3.8-flash": "gemini-3.8-flash-nothinking"},
                        {"gemini-4-hydrogen": "gemini-4-hydrogen-nothinking"},
                    ],
                }
            ],
        }
    ]
    cfg = _make_config(providers, key_models=key_models)
    app = SimpleNamespace(state=SimpleNamespace(api_list=[], models_list={}))

    plain_matches = asyncio.run(get_matching_providers("gemini-4-hydrogen", cfg, 0, app))
    assert [p["provider"] for p in plain_matches] == ["AIS Free"]

    nothink_matches = asyncio.run(get_matching_providers("gemini-4-hydrogen-nothinking", cfg, 0, app))
    assert [p["provider"] for p in nothink_matches] == ["AIS Free:gemini"]
    assert get_model_dict(nothink_matches[0])["gemini-4-hydrogen-nothinking"] == "gemini-4-hydrogen"


def test_yaml_explicit_both_original_and_redirect_exposes_both_in_routing_and_catalog():
    """在 YAML 中显式同时配置裸原名与映射字典时，路由与 /v1/models 均按字面同时暴露两者。"""
    providers = [
        {
            "provider": "dual-channel",
            "engine": "claude",
            "api": ["k1"],
            "model": [
                "claude-opus-4-6",
                {"claude-opus-4-6": "claude-opus-4-6-fast"},
            ],
            "groups": ["default"],
        }
    ]
    cfg = _make_config(providers, key_models=["all"])
    app = SimpleNamespace(state=SimpleNamespace(api_list=[], models_list={}))

    listed_ids = [item["id"] for item in post_all_models(0, cfg, [], {})]
    assert listed_ids == ["claude-opus-4-6", "claude-opus-4-6-fast"]

    orig_matches = asyncio.run(get_matching_providers("claude-opus-4-6", cfg, 0, app))
    fast_matches = asyncio.run(get_matching_providers("claude-opus-4-6-fast", cfg, 0, app))
    assert [p["provider"] for p in orig_matches] == ["dual-channel"]
    assert [p["provider"] for p in fast_matches] == ["dual-channel"]
    assert get_model_dict(fast_matches[0])["claude-opus-4-6-fast"] == "claude-opus-4-6"
