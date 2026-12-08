import asyncio

import core.channels  # noqa: F401
from core.dialects.passthrough import apply_passthrough_modifications
from core.models import RequestModel
from core.request import get_payload


def test_vertex_gemini_chat_completions_normalizes_camel_case_overrides():
    """vertex-gemini 聊天补全路径：camelCase overrides 必须归一化到 snake_case，不能产生双份 safety/generation 键。"""
    req = RequestModel(
        model="gemini-4-hydrogen",
        messages=[{"role": "user", "content": "hello"}],
        stream=True,
    )
    custom_safety = [
        {"category": "HARM_CATEGORY_HARASSMENT", "threshold": "BLOCK_NONE"},
        {"category": "HARM_CATEGORY_HATE_SPEECH", "threshold": "BLOCK_NONE"},
        {"category": "HARM_CATEGORY_JAILBREAK", "threshold": "BLOCK_NONE"},
    ]
    provider = {
        "provider": "gemini-vertex-test",
        "engine": "vertex-gemini",
        "base_url": "http://127.0.0.1:10825/v1beta1",
        "project_id": "test-proj",
        "model": ["gemini-4-hydrogen"],
        "preferences": {
            "post_body_parameter_overrides": {
                "all": {
                    "generationConfig": {
                        "thinkingConfig": {
                            "thinkingLevel": "high",
                            "includeThoughts": True,
                        }
                    },
                    "safetySettings": custom_safety,
                }
            }
        },
    }

    _, _, payload = asyncio.run(get_payload(req, "vertex-gemini", provider, api_key="AQ.test"))

    assert "safetySettings" not in payload
    assert "generationConfig" not in payload
    assert payload["safety_settings"] == custom_safety
    assert payload["generation_config"]["thinkingConfig"] == {
        "thinkingLevel": "high",
        "includeThoughts": True,
    }
    assert "max_output_tokens" in payload["generation_config"]


def test_gemini_chat_completions_normalizes_snake_case_overrides():
    """AI Studio gemini 聊天补全路径：snake_case overrides 必须归一化到 camelCase，避免双键并存。"""
    req = RequestModel(
        model="gemini-3.8-flash",
        messages=[{"role": "user", "content": "hello"}],
        stream=True,
    )
    custom_safety = [
        {"category": "HARM_CATEGORY_HARASSMENT", "threshold": "OFF"},
    ]
    provider = {
        "provider": "ais-test",
        "engine": "gemini",
        "base_url": "https://generativelanguage.googleapis.com/v1beta",
        "model": ["gemini-3.8-flash"],
        "preferences": {
            "post_body_parameter_overrides": {
                "all": {
                    "safety_settings": custom_safety,
                    "generation_config": {"temperature": 0.2},
                }
            }
        },
    }

    _, _, payload = asyncio.run(get_payload(req, "gemini", provider, api_key="AIzaTest"))

    assert "safety_settings" not in payload
    assert "generation_config" not in payload
    assert payload["safetySettings"] == custom_safety
    assert payload["generationConfig"]["temperature"] == 0.2


def test_gemini_passthrough_collapses_mixed_case_safety_overrides():
    """Gemini 原生透传路径：客户端发 snake_case 且覆写用 camelCase 时，不应产生重复键。"""
    raw = {
        "contents": [{"role": "user", "parts": [{"text": "hi"}]}],
        "safety_settings": [{"category": "HARM_CATEGORY_HARASSMENT", "threshold": "BLOCK_MEDIUM_AND_ABOVE"}],
    }
    modifications = {
        "overrides": {
            "all": {
                "safetySettings": [{"category": "HARM_CATEGORY_HARASSMENT", "threshold": "BLOCK_NONE"}],
            }
        }
    }
    out = apply_passthrough_modifications(raw, modifications, "gemini", "gemini-4-hydrogen", "gemini-4-hydrogen")
    assert "safety_settings" not in out
    assert out["safetySettings"] == [{"category": "HARM_CATEGORY_HARASSMENT", "threshold": "BLOCK_NONE"}]
