"""Gemini 跨方言工具选择及请求顶层字段。"""

import pytest
from fastapi import HTTPException

from core.channels.claude_channel import get_claude_payload
from core.channels.gemini_channel import get_gemini_payload
from core.channels.openai_channel import get_gpt_payload
from core.dialects.gemini import parse_gemini_request
from core.models import RequestModel


pytestmark = pytest.mark.asyncio
MODEL = "gemini-test"
PATH = {"model": MODEL, "action": "generateContent"}
CONTENTS = [{"role": "user", "parts": [{"text": "查询天气"}]}]
FUNCTIONS = [{"name": name} for name in ("weather", "time", "date")]
TOOLS = [{"functionDeclarations": FUNCTIONS}]
GEMINI = {"base_url": "https://generativelanguage.googleapis.com/v1beta", "model": [MODEL]}
CLAUDE = {"base_url": "https://api.anthropic.com/v1", "model": [MODEL]}
OPENAI = {"base_url": "https://api.openai.com/v1", "model": [MODEL]}


@pytest.mark.parametrize("mode, choice", [("AUTO", "auto"), ("NONE", "none"), ("ANY", "required")])
async def test_gemini_function_calling_mode(mode, choice):
    body = {"contents": CONTENTS, "tools": TOOLS, "toolConfig": {"functionCallingConfig": {"mode": mode}}}
    request = await parse_gemini_request(body, PATH, {})
    assert request.tool_choice == choice
    assert len(request.tools) == 3
    assert request.extra_body is None


async def test_no_tool_choice_without_declared_functions():
    body = {"contents": CONTENTS, "toolConfig": {"functionCallingConfig": {"mode": "ANY"}}}
    request = await parse_gemini_request(body, PATH, {})
    assert request.tools is None
    assert request.tool_choice is None
    assert request.extra_body is None


async def test_single_allowed_function_is_forced_in_both_dialects():
    body = {
        "contents": CONTENTS,
        "tools": [{"function_declarations": FUNCTIONS}],
        "tool_config": {"function_calling_config": {"mode": "ANY", "allowed_function_names": ["weather"]}},
    }
    request = await parse_gemini_request(body, PATH, {})
    assert [tool.function.name for tool in request.tools] == ["weather"]
    assert request.extra_body is None
    _, _, claude = await get_claude_payload(request, "claude", CLAUDE)
    _, _, gpt = await get_gpt_payload(request, "openai", OPENAI)
    assert claude["tool_choice"] == {"type": "tool", "name": "weather"}
    assert gpt["tool_choice"] == {"type": "function", "function": {"name": "weather"}}
    assert "extra_body" not in claude and "extra_body" not in gpt


async def test_any_preserves_allowed_subset_in_both_dialects():
    body = {
        "contents": CONTENTS,
        "tools": TOOLS,
        "toolConfig": {"functionCallingConfig": {"mode": "ANY", "allowedFunctionNames": ["date", "weather", "unknown"]}},
    }
    request = await parse_gemini_request(body, PATH, {})
    _, _, claude = await get_claude_payload(request, "claude", CLAUDE)
    _, _, gpt = await get_gpt_payload(request, "openai", OPENAI)
    assert claude["tool_choice"] == {"type": "any"}
    assert [tool["name"] for tool in claude["tools"]] == ["weather", "date"]
    assert gpt["tool_choice"] == "required"
    assert [tool["function"]["name"] for tool in gpt["tools"]] == ["weather", "date"]
    assert len(body["tools"][0]["functionDeclarations"]) == 3


@pytest.mark.parametrize("names", [["missing"], ["missing", "also_missing"], [], [""], "weather", [None]])
async def test_invalid_or_unmatched_allowlist_never_enables_all_functions(names):
    body = {
        "contents": CONTENTS,
        "tools": TOOLS,
        "toolConfig": {"functionCallingConfig": {"mode": "ANY", "allowedFunctionNames": names}},
    }
    with pytest.raises(HTTPException) as exc:
        await parse_gemini_request(body, PATH, {})
    assert exc.value.status_code == 400
    assert "allowedFunctionNames" in exc.value.detail


@pytest.mark.parametrize("with_tools", [False, True])
async def test_explicit_google_fields_override_generated_defaults(with_tools):
    safety = [{"category": "HARM_CATEGORY_HARASSMENT", "threshold": "BLOCK_ONLY_HIGH"}]
    request = RequestModel(
        model=MODEL,
        messages=[{"role": "user", "content": "hi"}],
        tools=[{"type": "function", "function": FUNCTIONS[0]}] if with_tools else None,
        extra_body={"google": {
            "cached_content": "cachedContents/abc",
            "safety_settings": safety,
            "tool_config": {"function_calling_config": {"mode": "NONE"}},
            "thinking_config": {"include_thoughts": True},
        }},
    )
    original = request.model_dump()
    _, _, payload = await get_gemini_payload(request, "gemini", GEMINI)
    assert payload["safetySettings"] == safety
    assert payload["cachedContent"] == "cachedContents/abc"
    assert payload["tool_config"] == {"functionCallingConfig": {"mode": "NONE"}}
    assert "toolConfig" not in payload
    assert payload["generationConfig"]["thinkingConfig"] == {"includeThoughts": True}
    assert {"safetySettings", "cachedContent", "toolConfig", "tool_config"}.isdisjoint(payload["generationConfig"])
    assert request.model_dump() == original


async def test_unrelated_google_tool_settings_preserve_explicit_tool_choice():
    request = RequestModel(
        model=MODEL,
        messages=[{"role": "user", "content": "hi"}],
        tools=[{"type": "function", "function": FUNCTIONS[0]}],
        tool_choice="none",
        extra_body={"google": {"toolConfig": {"retrievalConfig": {"languageCode": "zh"}}}},
    )
    _, _, payload = await get_gemini_payload(request, "gemini", GEMINI)
    assert payload["tool_config"] == {
        "function_calling_config": {"mode": "NONE"},
        "retrievalConfig": {"languageCode": "zh"},
    }
