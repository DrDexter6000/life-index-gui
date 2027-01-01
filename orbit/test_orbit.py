"""Unit and contract tests for the Orbit companion harness."""

from __future__ import annotations

import asyncio
from contextlib import asynccontextmanager
import json
import os
from pathlib import Path
from types import SimpleNamespace
from typing import Any, AsyncIterator
import pytest
from fastapi.testclient import TestClient

from orbit.app import create_orbit_app
from orbit.config import OrbitConfig
from orbit.ledger import (
    ConversationStore,
    ProvenanceLedger,
    VerifiedEvidence,
    build_query_response_v1,
    describe_tool_call,
    extract_evidence_from_tool_result,
    strip_cite_tokens,
)
from orbit.modules import compose_search_prompt
from orbit.providers import (
    AnthropicMessagesProvider,
    OpenAICompatProvider,
    ProviderEvent,
    ToolCallRequest,
)
from orbit import tool_channel
from orbit.tool_channel import MAX_TOOL_RESULT_CHARS, LifeIndexToolChannel, fit_search_page


class _FakeToolChannel(LifeIndexToolChannel):
    def __init__(self, responses: dict[str, dict[str, Any]] | None = None, *, ready: bool = True) -> None:
        super().__init__(cli_command="life-index")
        self._responses = responses or {}
        self._transport = "mcp" if ready else "unavailable"
        self._session = object() if ready else None  # type: ignore[assignment]
        self._available_tools = {"search", "journal_get", "brief", "health"} if ready else set()
        self.calls: list[tuple[str, dict[str, Any]]] = []

    async def start(self) -> bool:
        return self.is_ready

    async def stop(self) -> None:
        return None

    async def _call_mcp(self, tool_name: str, arguments: dict[str, Any]) -> dict[str, Any]:
        self.calls.append((tool_name, arguments))
        return self._responses.get(tool_name, {"success": True, "merged_results": []})


class _ScriptedProvider:
    def __init__(self, rounds: list[list[ProviderEvent]]) -> None:
        self._rounds = list(rounds)
        self.calls = 0
        self.seen_system_prompts: list[str] = []
        self.seen_tools: list[list[dict[str, Any]]] = []
        self.seen_allow_tools: list[bool] = []
        self.seen_tool_choices: list[str | None] = []
        self.seen_messages: list[list[dict[str, Any]]] = []

    async def stream_turn(
        self,
        *,
        system_prompt: str,
        messages: list[dict[str, Any]],
        tools: list[dict[str, Any]],
        allow_tools: bool = True,
        tool_choice: str | None = None,
    ) -> AsyncIterator[ProviderEvent]:
        self.seen_system_prompts.append(system_prompt)
        self.seen_tools.append(tools)
        self.seen_allow_tools.append(allow_tools)
        self.seen_tool_choices.append(tool_choice)
        self.seen_messages.append(messages)
        idx = min(self.calls, len(self._rounds) - 1)
        self.calls += 1
        for event in self._rounds[idx]:
            yield event


def _test_config(*, api_key: str = "test-key", model: str = "deepseek-chat") -> OrbitConfig:
    return OrbitConfig(
        host="127.0.0.1",
        port=8791,
        provider="openai",
        model=model,
        api_key=api_key,
        base_url="https://api.deepseek.com",
        cli_command="life-index",
        mcp_command=None,
        max_tool_rounds=4,
        conversation_ttl_seconds=3600,
        max_conversations=16,
        max_turns_per_conversation=8,
    )


def _parse_sse(raw: str) -> list[tuple[str, Any]]:
    events: list[tuple[str, Any]] = []
    for block in raw.strip().split("\n\n"):
        if not block.strip():
            continue
        event_name = "message"
        data_lines: list[str] = []
        for line in block.splitlines():
            if line.startswith("event:"):
                event_name = line.split(":", 1)[1].strip()
            elif line.startswith("data:"):
                data_lines.append(line.split(":", 1)[1].strip())
        if data_lines:
            events.append((event_name, json.loads("\n".join(data_lines))))
    return events


def test_health_reports_ready_when_provider_and_tools_ready() -> None:
    app = create_orbit_app(
        config=_test_config(),
        tool_channel=_FakeToolChannel(ready=True),
        provider=_ScriptedProvider([]),
    )
    with TestClient(app) as client:
        resp = client.get("/health")
        assert resp.status_code == 200
        body = resp.json()
        assert body["schema_version"] == "gui.host_agent.health.v1"
        assert body["running"] is True
        assert body["ready"] is True
        assert body["degraded"] is False
        assert body["runtime"]["kind"] == "orbit-companion"


def test_health_reports_not_configured_without_api_key() -> None:
    cfg = OrbitConfig(
        host="127.0.0.1",
        port=8791,
        provider="openai",
        model="gpt-4o-mini",
        api_key="",
        base_url=None,
        cli_command="life-index",
        mcp_command=None,
        max_tool_rounds=4,
        conversation_ttl_seconds=3600,
        max_conversations=16,
        max_turns_per_conversation=8,
    )
    app = create_orbit_app(config=cfg, tool_channel=_FakeToolChannel(ready=True), provider=None)
    with TestClient(app) as client:
        resp = client.get("/health")
        assert resp.status_code == 200
        body = resp.json()
        assert body["running"] is True
        assert body["ready"] is False
        assert body["degraded"] is True
        assert body["mode"] == "NOT_CONFIGURED"


@pytest.mark.asyncio
async def test_read_only_allowlist_blocks_fragment_add() -> None:
    channel = _FakeToolChannel(
        responses={
            "search": {
                "success": True,
                "merged_results": [
                    {
                        "rel_path": "Journals/2026/05/life-index_2026-05-01_001.md",
                        "title": "湖畔散步",
                        "date": "2026-05-01",
                        "snippet": "傍晚在湖畔散步。",
                    }
                ],
            }
        },
        ready=True,
    )
    with pytest.raises(PermissionError, match="blocked by Orbit read-only allowlist"):
        await channel.call_tool("fragment_add", {"text": "should never write"})


def test_oversized_search_page_continues_without_skipping_entries() -> None:
    archive = [
        {"rel_path": f"Journals/2026/01/life-index_{i:04d}.md", "snippet": "湖畔散步" * 60} for i in range(400)
    ]

    def search(offset: int, limit: int) -> dict[str, Any]:
        rows = archive[offset : offset + limit]
        end = offset + len(rows)
        next_offset = end if end < len(archive) else None
        return {
            "success": True,
            "merged_results": rows,
            "has_more": next_offset is not None,
            "overview": {
                "total_matches": len(archive),
                "offset": offset,
                "returned": len(rows),
                "next_offset": next_offset,
            },
            "retrieval_coverage": {"status": "complete", "next_offset": next_offset},
        }

    seen: list[str] = []
    offset: int | None = 0
    while offset is not None:
        page = fit_search_page(search(offset, 300))
        assert len(json.dumps(page, ensure_ascii=False)) <= MAX_TOOL_RESULT_CHARS + 500
        assert page["overview"]["returned"] == len(page["merged_results"])
        assert page["has_more"] is (page["overview"]["next_offset"] is not None)
        assert page["retrieval_coverage"]["next_offset"] == page["overview"]["next_offset"]
        seen += [row["rel_path"] for row in page["merged_results"]]
        offset = page["overview"]["next_offset"]
    assert seen == [row["rel_path"] for row in archive]

    small = search(0, 5)
    assert fit_search_page(small) is small


def _install_cli_behind_shim(monkeypatch, tmp_path, target: str) -> Path:
    shim = tmp_path / "life-index.cmd"
    shim.write_text(f'@echo off\n"{target}" %*\n', encoding="utf-8")
    monkeypatch.setattr(tool_channel.shutil, "which", lambda name: str(shim) if name == "life-index" else None)
    return shim


@pytest.mark.asyncio
async def test_slow_mcp_start_falls_back_to_running_the_cli_behind_its_shim(monkeypatch, tmp_path) -> None:
    program = str(tmp_path / "Scripts" / "life-index.exe")
    _install_cli_behind_shim(monkeypatch, tmp_path, program)

    @asynccontextmanager
    async def stdio_that_breaks_on_close(_params):
        yield None, None
        # What the MCP library does when the server answers while being closed.
        raise RuntimeError("late reply met a closed stream")

    class NeverReadySession:
        def __init__(self, *_args) -> None: ...
        async def __aenter__(self):
            return self
        async def __aexit__(self, *_exc) -> None: ...
        async def initialize(self) -> None:
            await asyncio.sleep(60)

    commands: list[tuple[str, ...]] = []

    class Finished:
        async def communicate(self):
            return b'{"success": true, "merged_results": []}', b""

    async def spawn(*cmd, **_kwargs):
        commands.append(cmd)
        return Finished()

    monkeypatch.setattr(tool_channel, "MCP_START_TIMEOUT_SECONDS", 0.05)
    monkeypatch.setattr(tool_channel, "stdio_client", stdio_that_breaks_on_close)
    monkeypatch.setattr(tool_channel, "ClientSession", NeverReadySession)
    monkeypatch.setattr(tool_channel.asyncio, "create_subprocess_exec", spawn)

    channel = LifeIndexToolChannel(mcp_command="python")
    assert await channel.start() is True
    assert channel.transport == "cli"
    result = await channel.call_tool("search", {"query": "-散步", "limit": 100, "offset": 100})
    assert result["success"] is True
    assert commands == [
        (program, "search", "--json", "--compact", "--query=-散步", "--limit", "100", "--offset", "100")
    ]

    class ReadySession(NeverReadySession):
        async def initialize(self) -> None: ...
        async def list_tools(self):
            return SimpleNamespace(tools=[SimpleNamespace(name="search", description="", inputSchema={})])

    # Only slow the first time: it is not tried again at once, but it is a little later.
    monkeypatch.setattr(tool_channel, "MCP_START_TIMEOUT_SECONDS", 5)
    monkeypatch.setattr(tool_channel, "ClientSession", ReadySession)
    await channel.recover_mcp()
    assert channel.transport == "cli"
    monkeypatch.setattr(tool_channel, "MCP_RETRY_SECONDS", 0)
    await channel.recover_mcp()
    assert channel.transport == "mcp"


@pytest.mark.asyncio
async def test_fallback_never_hands_search_text_to_a_batch_file(monkeypatch, tmp_path) -> None:
    _install_cli_behind_shim(monkeypatch, tmp_path, "C:/tools/run-something.exe")
    channel = LifeIndexToolChannel()
    assert await channel.start() is False
    assert channel.transport == "unavailable"
    assert channel.last_error == "life_index_cli_not_found"

    # A real reason from MCP is not replaced by the one about the fallback.
    def broken_stdio(_params):
        raise OSError("no such program")

    monkeypatch.setattr(tool_channel, "stdio_client", broken_stdio)
    channel = LifeIndexToolChannel(mcp_command="python")
    assert await channel.start() is False
    assert channel.last_error == "mcp_init_failed:OSError"


def test_provenance_ledger_prevents_hallucinated_paths_and_enforces_ungrounded() -> None:
    ledger = ProvenanceLedger()
    ledger.begin_turn()
    items = extract_evidence_from_tool_result(
        "search",
        {
            "success": True,
            "merged_results": [
                {
                    "id": "entry-1",
                    "rel_path": "Journals/2026/12/life-index_2026-12-22_002.md",
                    "title": "西湖冬日漫步",
                    "date": "2026-12-22",
                    "snippet": "<mark>西湖</mark>冬日漫步",
                }
            ],
        },
    )
    ledger.record(items)

    # Hallucinated path is dropped; only verified path survives
    envelope = build_query_response_v1(
        request_id="req_1",
        conversation_id="conv_1",
        query="西湖",
        summary="你在西湖散了步。",
        ledger=ledger,
        claimed_paths=[
            "Journals/2026/12/life-index_2026-12-22_002.md",
            "Journals/2099/01/hallucinated.md",
        ],
    )
    assert envelope["mode"] == "GROUNDED"
    assert envelope["answer"]["mode"] == "GROUNDED"
    assert [e["rel_path"] for e in envelope["evidence"]] == ["Journals/2026/12/life-index_2026-12-22_002.md"]
    assert "<mark>" not in envelope["evidence"][0]["snippet"]

    # Empty ledger forces UNGROUNDED with empty evidence
    empty_ledger = ProvenanceLedger()
    empty_ledger.begin_turn()
    ungrounded = build_query_response_v1(
        request_id="req_2",
        conversation_id="conv_2",
        query="火星旅行",
        summary="未找到相关记录。",
        ledger=empty_ledger,
    )
    assert ungrounded["mode"] == "UNGROUNDED"
    assert ungrounded["answer"]["mode"] == "UNGROUNDED"
    assert ungrounded["evidence"] == []


def test_query_stream_rejects_unknown_module() -> None:
    app = create_orbit_app(
        config=_test_config(),
        tool_channel=_FakeToolChannel(ready=True),
        provider=_ScriptedProvider([]),
    )
    with TestClient(app) as client:
        resp = client.post("/query/stream", json={"query": "hello", "module": "unknown_module"})
        assert resp.status_code == 400
        assert resp.json()["code"] == "UNKNOWN_MODULE"


def test_query_stream_full_tool_loop_emits_verified_sse_contract() -> None:
    channel = _FakeToolChannel(
        ready=True,
        responses={
            "search": {
                "success": True,
                "merged_results": [
                    {
                        "id": "entry-2",
                        "rel_path": "Journals/2026/12/life-index_2026-12-22_002.md",
                        "title": "西湖冬日漫步",
                        "date": "2026-12-22",
                        "snippet": "午后沿着苏堤走了半圈",
                    }
                ],
            }
        },
    )
    provider = _ScriptedProvider(
        [
            [
                ProviderEvent(
                    kind="tool_calls",
                    tool_calls=[ToolCallRequest(id="c1", name="search", arguments={"query": "西湖"})],
                )
            ],
            [
                ProviderEvent(kind="delta", text="2026年12月22日你在"),
                ProviderEvent(kind="delta", text="西湖苏堤散了步。"),
                ProviderEvent(kind="done"),
            ],
        ]
    )
    app = create_orbit_app(config=_test_config(), tool_channel=channel, provider=provider)
    with TestClient(app) as client:
        resp = client.post(
            "/query/stream",
            json={"query": "我最近去西湖了吗？", "module": "search", "conversation_id": "conv_test"},
        )
        assert resp.status_code == 200
        events = _parse_sse(resp.text)
        names = [name for name, _ in events]
        assert "status" in names
        assert "evidence" in names
        assert names.count("delta") == 2
        assert names[-1] == "final"

        final_payload = events[-1][1]
        assert final_payload["schema_version"] == "gui.host_agent.query_response.v1"
        assert final_payload["mode"] == "GROUNDED"
        assert final_payload["answer"]["mode"] == "GROUNDED"
        assert "西湖苏堤" in final_payload["answer"]["summary"]
        assert len(final_payload["evidence"]) == 1
        assert final_payload["evidence"][0]["rel_path"] == "Journals/2026/12/life-index_2026-12-22_002.md"


def test_conversation_store_lru_eviction() -> None:
    store = ConversationStore(max_conversations=2, ttl_seconds=3600, max_turns=2)
    store.append_turn("c1", "q1", "a1")
    store.append_turn("c2", "q2", "a2")
    store.append_turn("c3", "q3", "a3")
    _, existed_c1 = store.get_or_create("c1")
    assert existed_c1 is False


def test_config_get_and_put_hot_reload_without_restart(tmp_path, monkeypatch) -> None:
    config_file = tmp_path / "orbit-config.json"
    monkeypatch.setenv("ORBIT_CONFIG_PATH", str(config_file))
    for key in (
        "ORBIT_API_KEY",
        "ORBIT_PROVIDER",
        "ORBIT_MODEL",
        "ORBIT_BASE_URL",
        "OPENAI_API_KEY",
        "DEEPSEEK_API_KEY",
        "ANTHROPIC_API_KEY",
    ):
        monkeypatch.delenv(key, raising=False)

    initial_cfg = OrbitConfig(
        host="127.0.0.1",
        port=8791,
        provider="openai",
        model="gpt-4o-mini",
        api_key="",
        base_url=None,
        cli_command="life-index",
        mcp_command=None,
        max_tool_rounds=4,
        conversation_ttl_seconds=3600,
        max_conversations=16,
        max_turns_per_conversation=8,
    )
    app = create_orbit_app(config=initial_cfg, tool_channel=_FakeToolChannel(ready=True), provider=None)
    with TestClient(app) as client:
        assert client.get("/health").json()["mode"] == "NOT_CONFIGURED"
        cfg_before = client.get("/config").json()
        assert cfg_before["api_key_set"] is False

        put_resp = client.put(
            "/config",
            json={
                "provider": "openai",
                "model": "deepseek-chat",
                "base_url": "https://api.deepseek.com",
                "api_key": "fake-orbit-unit-token",
            },
        )
        assert put_resp.status_code == 200
        assert "fake-orbit-unit-token" not in put_resp.text
        updated = put_resp.json()
        assert updated["api_key_set"] is True
        assert updated["provider_configured"] is True
        assert updated["model"] == "deepseek-chat"
        assert config_file.exists()

        # Hot-reloaded in-process: /health immediately becomes READY without restart
        health_after = client.get("/health").json()
        assert health_after["ready"] is True
        assert health_after["degraded"] is False
        assert health_after["mode"] == "READY"

        # Subsequent update omitting api_key preserves saved key
        put_model_only = client.put(
            "/config",
            json={
                "provider": "openai",
                "model": "deepseek-reasoner",
                "base_url": "https://api.deepseek.com",
            },
        )
        assert put_model_only.status_code == 200
        assert put_model_only.json()["api_key_set"] is True
        assert put_model_only.json()["model"] == "deepseek-reasoner"


def test_metadata_propose_returns_valid_v1_and_respects_preserve_user_fields() -> None:
    provider = _ScriptedProvider(
        [
            [
                ProviderEvent(
                    kind="delta",
                    text=(
                        '```json\n'
                        '{"title": "机场中转赶去接朋友吃晚饭（超长截断测试）",'
                        ' "abstract": "在机场中转后第一时间赶去接朋友吃晚饭。",'
                        ' "topics": ["relation", "life", "invalid_topic"],'
                        ' "moods": ["期待"],'
                        ' "people": ["小林"],'
                        ' "tags": ["中转", "晚饭"],'
                        ' "weather": "sunny"}'
                        '\n```'
                    ),
                ),
                ProviderEvent(kind="done"),
            ]
        ]
    )
    app = create_orbit_app(
        config=_test_config(),
        tool_channel=_FakeToolChannel(ready=True),
        provider=provider,
    )
    with TestClient(app) as client:
        resp = client.post(
            "/metadata/propose",
            json={
                "request_id": "req_meta_1",
                "draft": {
                    "content": "在机场中转，落地之后争取赶去接朋友吃晚饭。",
                    "title": "",
                    "people": ["小林"],
                },
                "policy": {"preserve_user_fields": True},
            },
        )
        assert resp.status_code == 200
        body = resp.json()
        assert body["schema_version"] == "gui.host_agent.metadata_proposal.v1"
        assert body["request_id"] == "req_meta_1"
        assert body["mode"] == "PROPOSED"
        fields = body["fields"]
        assert "weather" not in fields  # unsupported key stripped
        assert "people" not in fields  # user already filled people -> preserved
        assert len(fields["title"]["value"]) <= 20
        assert fields["topics"]["value"] == ["relation", "life"]
        assert fields["tags"]["value"] == ["中转", "晚饭"]


def test_orbit_injects_cli_skill_and_native_mcp_schemas_verbatim() -> None:
    channel = _FakeToolChannel(
        responses={
            "search": {
                "success": True,
                "merged_results": [
                    {
                        "rel_path": "Journals/2026/05/life-index_2026-05-01_001.md",
                        "title": "湖畔散步",
                        "date": "2026-05-01",
                        "snippet": "傍晚在湖畔散步。",
                    }
                ],
            }
        },
        ready=True,
    )
    channel._skill_text = "# OFFICIAL CLI SKILL SENTINEL\nAlways follow CLI v2.0.0 rules."
    channel._mcp_tool_schemas = {
        "search": {
            "name": "search",
            "description": "Native CLI MCP search tool description",
            "parameters": {
                "type": "object",
                "properties": {
                    "query": {"type": "string"},
                    "semantic": {"type": "boolean"},
                    "people": {"type": "string"},
                },
            },
        }
    }
    provider = _ScriptedProvider(
        [
            [ProviderEvent(kind="delta", text="未找到记录。"), ProviderEvent(kind="done")],
            [ProviderEvent(kind="delta", text='{"title": "测试标题"}'), ProviderEvent(kind="done")],
        ]
    )
    app = create_orbit_app(config=_test_config(), tool_channel=channel, provider=provider)
    with TestClient(app) as client:
        health = client.get("/health").json()
        assert health["runtime"]["skill_loaded"] is True
        assert health["runtime"]["tool_schema_source"] == "mcp-native"

        client.post("/query/stream", json={"query": "测试", "module": "search"})
        assert "OFFICIAL CLI SKILL SENTINEL" in provider.seen_system_prompts[0]
        assert provider.seen_tools[0][0]["description"] == "Native CLI MCP search tool description"
        assert "semantic" in provider.seen_tools[0][0]["parameters"]["properties"]

        client.post("/metadata/propose", json={"draft": {"content": "今天去公园散步"}})
        assert "OFFICIAL CLI SKILL SENTINEL" in provider.seen_system_prompts[1]


def test_final_synthesis_round_preserves_tools_prefix_and_sets_allow_tools_false() -> None:
    cfg = _test_config()
    cfg_one_round = OrbitConfig(
        host=cfg.host,
        port=cfg.port,
        provider=cfg.provider,
        model=cfg.model,
        api_key=cfg.api_key,
        base_url=cfg.base_url,
        cli_command=cfg.cli_command,
        mcp_command=cfg.mcp_command,
        max_tool_rounds=1,
        conversation_ttl_seconds=cfg.conversation_ttl_seconds,
        max_conversations=cfg.max_conversations,
        max_turns_per_conversation=cfg.max_turns_per_conversation,
    )
    channel = _FakeToolChannel(
        responses={
            "search": {
                "success": True,
                "merged_results": [
                    {
                        "rel_path": "Journals/2026/05/life-index_2026-05-01_001.md",
                        "title": "湖畔散步",
                        "date": "2026-05-01",
                        "snippet": "傍晚在湖畔散步。",
                    }
                ],
            }
        },
        ready=True,
    )
    provider = _ScriptedProvider(
        [
            [ProviderEvent(kind="tool_calls", tool_calls=[ToolCallRequest(id="c1", name="search", arguments={"query": "西湖"})])],
            [ProviderEvent(kind="delta", text="收尾回答。"), ProviderEvent(kind="done")],
        ]
    )
    app = create_orbit_app(config=cfg_one_round, tool_channel=channel, provider=provider)
    with TestClient(app) as client:
        resp = client.post("/query/stream", json={"query": "西湖", "module": "search"})
        assert resp.status_code == 200
        assert provider.seen_allow_tools == [True, False]
        # Tools schema list stays identical across rounds to avoid prefix KV cache bust.
        assert provider.seen_tools[0] == provider.seen_tools[1]
        assert len(provider.seen_tools[1]) > 0


def test_metadata_propose_preserves_long_drafts_and_flags_truncation() -> None:
    provider = _ScriptedProvider(
        [[ProviderEvent(kind="delta", text='{"title": "长文测试"}'), ProviderEvent(kind="done")]]
    )
    app = create_orbit_app(config=_test_config(), tool_channel=_FakeToolChannel(ready=True), provider=provider)
    long_body = "甲" * 45_000
    with TestClient(app) as client:
        resp = client.post("/metadata/propose", json={"draft": {"content": long_body}})
        assert resp.status_code == 200
        sent = json.loads(provider.seen_messages[0][0]["content"])
        assert len(sent["draft"]["content"]) == 40_000
        assert sent["draft"]["content_truncated"] is True
        assert sent["draft"]["original_length"] == 45_000


@pytest.mark.asyncio
async def test_anthropic_provider_sets_cache_control_and_sums_total_input_tokens() -> None:
    captured_kwargs: dict[str, Any] = {}

    class _FakeUsage:
        input_tokens = 120
        cache_read_input_tokens = 18_000
        cache_creation_input_tokens = 500
        output_tokens = 64

    class _FakeFinalMsg:
        usage = _FakeUsage()
        content: list[Any] = []

    class _FakeStreamCtx:
        async def __aenter__(self):
            return self

        async def __aexit__(self, *_args):
            return False

        def __aiter__(self):
            async def _gen():
                if False:
                    yield None
            return _gen()

        async def get_final_message(self):
            return _FakeFinalMsg()

    class _FakeMessagesAPI:
        def stream(self, **kwargs):
            captured_kwargs.update(kwargs)
            return _FakeStreamCtx()

    prov = AnthropicMessagesProvider(_test_config())
    prov._client.messages = _FakeMessagesAPI()  # type: ignore[assignment]

    events = [
        ev
        async for ev in prov.stream_turn(
            system_prompt="SYS",
            messages=[{"role": "user", "content": "hi"}],
            tools=[{"name": "search", "description": "d", "parameters": {"type": "object"}}],
            allow_tools=False,
        )
    ]
    assert captured_kwargs["system"][0]["cache_control"] == {"type": "ephemeral"}
    assert captured_kwargs["tools"][-1]["cache_control"] == {"type": "ephemeral"}
    assert captured_kwargs["tool_choice"] == {"type": "none"}
    usage_events = [e for e in events if e.kind == "usage"]
    assert len(usage_events) == 1
    assert usage_events[0].usage is not None
    assert usage_events[0].usage.total_input_tokens == 18_620
    assert usage_events[0].usage.cached_input_tokens == 18_000


@pytest.mark.asyncio
async def test_openai_provider_sets_include_usage_and_tool_choice_none() -> None:
    captured_kwargs: dict[str, Any] = {}

    class _FakeDetails:
        cached_tokens = 12_000

    class _FakeUsage:
        prompt_tokens = 15_000
        completion_tokens = 80
        prompt_tokens_details = _FakeDetails()

    class _FakeChunk:
        def __init__(self, choices, usage=None):
            self.choices = choices
            self.usage = usage

    class _FakeCompletionsAPI:
        async def create(self, **kwargs):
            captured_kwargs.update(kwargs)

            async def _gen():
                yield _FakeChunk(choices=[], usage=_FakeUsage())

            return _gen()

    prov = OpenAICompatProvider(_test_config())
    prov._client.chat.completions = _FakeCompletionsAPI()  # type: ignore[assignment]

    events = [
        ev
        async for ev in prov.stream_turn(
            system_prompt="SYS",
            messages=[{"role": "user", "content": "hi"}],
            tools=[{"name": "search", "description": "d", "parameters": {"type": "object"}}],
            allow_tools=False,
        )
    ]
    assert captured_kwargs["stream_options"] == {"include_usage": True}
    assert captured_kwargs["tool_choice"] == "none"
    usage_events = [e for e in events if e.kind == "usage"]
    assert len(usage_events) == 1
    assert usage_events[0].usage is not None
    assert usage_events[0].usage.total_input_tokens == 15_000
    assert usage_events[0].usage.cached_input_tokens == 12_000


def test_ledger_extracts_legacy_h1_title_and_path_date_fallback() -> None:
    payload = {
        "success": True,
        "merged_results": [
            {
                "id": "2026/04/life-index_2026-04-21_001.md",
                "rel_path": "Journals/2026/04/life-index_2026-04-21_001.md",
                "title": "",
                "date": "",
                "snippet": "# 春日行程记事 晨雾散去后沿着河岸走了一圈。",
            }
        ],
    }
    items = extract_evidence_from_tool_result("search", payload)
    assert len(items) == 1
    assert items[0].title == "春日行程记事 晨雾散去后沿着河岸走了一圈。" or "春日行程记事" in items[0].title
    assert items[0].date == "2026-04-21"


def test_evidence_snippets_preserve_author_spacing_verbatim() -> None:
    """CLI v2.1.0 (TOKENIZER_VERSION=3) emits lossless snippets, so Orbit no
    longer strips CJK tokenizer gaps: the author's own spacing — including a
    deliberate space between CJK words — and Latin word boundaries survive."""
    items = extract_evidence_from_tool_result(
        "search",
        {
            "success": True,
            "merged_results": [
                {
                    "rel_path": "Journals/2026/12/life-index_2026-12-22_002.md",
                    "title": "冬夜观星",
                    "date": "2026-12-22",
                    "snippet": (
                        "晚上散步看到很亮的猎户座。 "
                        "你好 世界，SkyVision Africa 在 2026 年记录了 2 次观测。"
                    ),
                }
            ],
        },
    )

    assert items[0].snippet == (
        "晚上散步看到很亮的猎户座。 "
        "你好 世界，SkyVision Africa 在 2026 年记录了 2 次观测。"
    )


def test_orbit_three_state_tool_choice_followup_reuse_and_recovery() -> None:
    channel = _FakeToolChannel(
        ready=True,
        responses={
            "search": {
                "success": True,
                "merged_results": [
                    {
                        "id": "entry-a",
                        "rel_path": "Journals/2026/05/life-index_2026-05-01_001.md",
                        "title": "湖畔散步",
                        "date": "2026-05-01",
                        "snippet": "傍晚微风很舒服。",
                    }
                ],
            }
        },
    )
    provider = _ScriptedProvider(
        [
            # Turn 1 Round 0 (empty ledger -> tool_choice="required")
            [
                ProviderEvent(
                    kind="tool_calls",
                    tool_calls=[ToolCallRequest(id="c1", name="search", arguments={"query": "湖畔"})],
                )
            ],
            # Turn 1 Round 1 -> grounded final answer with [[cite:...]]
            [
                ProviderEvent(
                    kind="delta",
                    text="你在五月一日去了湖畔 [[cite:Journals/2026/05/life-index_2026-05-01_001.md]]。",
                ),
                ProviderEvent(kind="done"),
            ],
            # Turn 2 Round 0 (follow-up with prior evidence -> tool_choice="auto", cites prior path)
            [
                ProviderEvent(
                    kind="delta",
                    text="| 日期 | 摘要 |\n|---|---|\n| 2026-05-01 | 湖畔散步 [[cite:Journals/2026/05/life-index_2026-05-01_001.md]] |",
                ),
                ProviderEvent(kind="done"),
            ],
        ]
    )
    app = create_orbit_app(config=_test_config(), tool_channel=channel, provider=provider)
    with TestClient(app) as client:
        r1 = client.post(
            "/query/stream",
            json={"query": "我去过湖畔吗？", "module": "search", "conversation_id": "conv_reuse"},
        )
        assert r1.status_code == 200
        e1 = dict(_parse_sse(r1.text))
        assert e1["final"]["mode"] == "GROUNDED"
        assert e1["final"]["reason"] == "verified_tool_evidence"
        assert "[[cite:" not in e1["final"]["answer"]["summary"]
        assert provider.seen_tool_choices[0] == "required"

        r2 = client.post(
            "/query/stream",
            json={"query": "整理成表格", "module": "search", "conversation_id": "conv_reuse"},
        )
        assert r2.status_code == 200
        e2 = dict(_parse_sse(r2.text))
        assert e2["final"]["mode"] == "GROUNDED"
        assert e2["final"]["reason"] == "reused_session_evidence"
        assert len(e2["final"]["evidence"]) == 1
        assert provider.seen_tool_choices[2] == "auto"

        reset_resp = client.post("/conversations/reset")
        assert reset_resp.status_code == 200
        assert reset_resp.json()["cleared"] >= 1


def test_orbit_config_persists_reasoning_effort_and_clears_sessions(tmp_path, monkeypatch) -> None:
    cfg_path = tmp_path / "orbit-config.json"
    monkeypatch.setenv("ORBIT_CONFIG_PATH", str(cfg_path))
    channel = _FakeToolChannel(
        responses={
            "search": {
                "success": True,
                "merged_results": [
                    {
                        "rel_path": "Journals/2026/05/life-index_2026-05-01_001.md",
                        "title": "湖畔散步",
                        "date": "2026-05-01",
                        "snippet": "傍晚在湖畔散步。",
                    }
                ],
            }
        },
        ready=True,
    )
    app = create_orbit_app(config=_test_config(), tool_channel=channel)
    with TestClient(app) as client:
        put_resp = client.put(
            "/config",
            json={
                "provider": "openai",
                "model": "example-flash-model",
                "base_url": "https://api.example.test/v1",
                "reasoning_effort": "high",
            },
        )
        assert put_resp.status_code == 200
        body = put_resp.json()
        assert body["model"] == "example-flash-model"
        assert body["reasoning_effort"] == "high"
        get_resp = client.get("/config")
        assert get_resp.json()["reasoning_effort"] == "high"


def test_orbit_recovers_from_dsml_leak_on_final_synthesis_round() -> None:
    from orbit.ledger import strip_raw_tool_markup

    leaked = (
        '<｜DSML｜function_calls>\n'
        '<｜DSML｜invoke name="search">\n'
        '<｜DSML｜parameter name="query" string="true">体检</｜DSML｜parameter>\n'
        '</｜DSML｜invoke>\n'
        '</｜DSML｜function_calls>'
    )
    assert strip_raw_tool_markup(leaked) == ""
    assert strip_raw_tool_markup("结论在此。\n< | | DSML | | invoke name=\"search\">") == "结论在此。"

    channel = _FakeToolChannel(
        responses={
            "search": {
                "success": True,
                "merged_results": [
                    {
                        "rel_path": "Journals/2026/05/life-index_2026-05-01_001.md",
                        "title": "湖畔散步",
                        "date": "2026-05-01",
                        "snippet": "傍晚在湖畔散步。",
                    }
                ],
            }
        },
        ready=True,
    )
    provider = _ScriptedProvider(
        [
            # Round 0: tool call hits max_tool_rounds=1
            [
                ProviderEvent(
                    kind="tool_calls",
                    tool_calls=[ToolCallRequest(id="call_dsml", name="search", arguments={"query": "湖畔"})],
                ),
                ProviderEvent(kind="done"),
            ],
            # Round 1 (tool_choice="none"): model leaks raw DSML instead of answering
            [
                ProviderEvent(kind="delta", text=leaked),
                ProviderEvent(kind="done"),
            ],
            # Clean retry with tools=[]: model outputs clean grounded prose
            [
                ProviderEvent(
                    kind="delta",
                    text="档案里记录了湖畔散步经历 [[cite:Journals/2026/05/life-index_2026-05-01_001.md]]。",
                ),
                ProviderEvent(kind="done"),
            ],
        ]
    )
    cfg = OrbitConfig(
        host="127.0.0.1",
        port=8791,
        provider="openai",
        model="deepseek-flash",
        api_key="test-key",
        base_url=None,
        cli_command="life-index",
        mcp_command=None,
        max_tool_rounds=1,
        conversation_ttl_seconds=1800,
        max_conversations=8,
        max_turns_per_conversation=12,
    )
    app = create_orbit_app(config=cfg, tool_channel=channel, provider=provider)
    with TestClient(app) as client:
        resp = client.post(
            "/query/stream",
            json={"query": "湖畔散步", "module": "search", "conversation_id": "conv_dsml"},
        )
        assert resp.status_code == 200
        events = _parse_sse(resp.text)
        deltas = "".join(payload["text"] for kind, payload in events if kind == "delta")
        assert "DSML" not in deltas
        final_payload = dict(events)["final"]
        assert "DSML" not in final_payload["answer"]["summary"]
        assert "湖畔散步经历" in final_payload["answer"]["summary"]
        assert final_payload["mode"] == "GROUNDED"
        assert len(final_payload["evidence"]) == 1
        # Third call must be the clean tools=[] retry (no tools attached)
        assert provider.seen_tools[-1] == []


@pytest.mark.skipif(
    os.environ.get("LIFE_INDEX_RUN_REAL_CLI_TESTS") != "1",
    reason="Real CLI MCP sandbox test gated behind LIFE_INDEX_RUN_REAL_CLI_TESTS=1",
)
@pytest.mark.asyncio
async def test_real_life_index_mcp_channel_in_isolated_sandbox(tmp_path, monkeypatch) -> None:
    monkeypatch.setenv("LIFE_INDEX_VALIDATION_MODE", "1")
    monkeypatch.setenv("LIFE_INDEX_NO_NET", "1")
    monkeypatch.setenv("LIFE_INDEX_DATA_DIR", str(tmp_path))
    monkeypatch.delenv("LIFE_INDEX_DEFAULT_LOCATION", raising=False)

    channel = LifeIndexToolChannel()
    try:
        started = await channel.start()
        assert started is True
        assert channel.transport in {"mcp", "cli"}
        assert "fragment_add" not in channel.available_tools
        if channel.transport == "mcp":
            assert channel.schema_source == "mcp-native"
            schemas = {s["name"]: s for s in channel.schemas_for_module(channel.available_tools)}
            assert "search" in schemas
            search_props = schemas["search"]["parameters"].get("properties", {})
            assert {"query", "topic", "mood", "people", "semantic"}.issubset(search_props.keys())
        assert channel.skill_text and len(channel.skill_text) > 500
        health = await channel.call_tool("health", {})
        assert isinstance(health, dict)
    finally:
        await channel.stop()


def _populated_ledger() -> ProvenanceLedger:
    ledger = ProvenanceLedger()
    ledger.begin_turn()
    items = extract_evidence_from_tool_result(
        "search",
        {
            "success": True,
            "merged_results": [
                {
                    "rel_path": "Journals/2026/05/life-index_2026-05-06_001.md",
                    "title": "五月的一次重要决定",
                    "date": "2026-05-06",
                    "snippet": "决定了下半年的方向",
                },
                {
                    "rel_path": "Journals/2026/06/life-index_2026-06-15_001.md",
                    "title": "大理洱海边骑行",
                    "date": "2026-06-15",
                    "snippet": "环洱海骑行三十公里",
                },
            ],
        },
    )
    ledger.record(items)
    return ledger


def test_strip_cite_tokens_replaces_table_citation_cell_with_label() -> None:
    ledger = _populated_ledger()
    text = (
        "| 决定 | 对应日记 |\n"
        "|---|---|\n"
        "| 决定方向 | [[cite:Journals/2026/05/life-index_2026-05-06_001.md]] |\n"
    )
    cleaned = strip_cite_tokens(text, ledger=ledger)
    link = "(Journals/2026/05/life-index_2026-05-06_001.md)"
    assert f"| 决定方向 | [《五月的一次重要决定》(2026-05-06)]{link} |" in cleaned
    assert "| 决定方向 |  |" not in cleaned
    assert "[[cite:" not in cleaned

    # A row that already names the entry gets the date only, not the title twice.
    repeated = strip_cite_tokens(
        "| 五月的一次重要决定 | [[cite:Journals/2026/05/life-index_2026-05-06_001.md]] |",
        ledger=ledger,
    )
    assert repeated == f"| 五月的一次重要决定 | [2026-05-06]{link} |"

    # Unresolved ledger token still falls back to date/basename, never blank.
    fallback = strip_cite_tokens(
        "| 决定 | [[cite:Journals/2025/03/life-index_2025-03-09_002.md]] |"
    )
    assert "| 决定 | 2025-03-09 |" in fallback


def test_strip_cite_tokens_keeps_prose_clean_without_footer_artifacts() -> None:
    ledger = _populated_ledger()
    raw = (
        "你在五月做了一个重要决定 [[cite:Journals/2026/05/life-index_2026-05-06_001.md]] 。\n\n"
        "[已核验引文: [[cite:Journals/2026/05/life-index_2026-05-06_001.md]]]"
    )
    cleaned = strip_cite_tokens(raw, ledger=ledger)
    assert cleaned == "你在五月做了一个重要决定。"
    assert "已核验引文" not in cleaned
    assert "[已核验引文: ]" not in cleaned
    assert "[[cite:" not in cleaned


def test_strip_cite_tokens_never_shows_a_typed_out_file_path() -> None:
    ledger = _populated_ledger()
    path = "Journals/2026/05/life-index_2026-05-06_001.md"
    label = f"[《五月的一次重要决定》(2026-05-06)]({path})"
    for cell in (f"{path} [[cite:{path}]]", f"`{path}`", path):
        assert strip_cite_tokens(f"| 决定 | {cell} |", ledger=ledger) == f"| 决定 | {label} |"
    assert strip_cite_tokens(f"出自 {path}。", ledger=ledger) == f"出自 {label}。"
    cite = f"[[cite:{path}]]"
    assert strip_cite_tokens(f"7 月 8 次，例如 {cite}、{cite}。", ledger=ledger) == f"7 月 8 次，例如 {label}、{label}。"
    assert strip_cite_tokens(f"走了 5 公里 {cite}，很舒服 {cite}。", ledger=ledger) == "走了 5 公里，很舒服。"
    # A link the model wrote itself is left intact.
    assert strip_cite_tokens(f"见[这篇]({path})", ledger=ledger) == f"见[这篇]({path})"


def test_strip_cite_tokens_never_leaves_a_source_phrase_dangling() -> None:
    cleaned = strip_cite_tokens(
        "这句话出自 [[cite:Journals/2026/05/life-index_2026-05-06_001.md]]。",
        ledger=_populated_ledger(),
    )
    assert cleaned == (
        "这句话出自 [《五月的一次重要决定》(2026-05-06)]"
        "(Journals/2026/05/life-index_2026-05-06_001.md)。"
    )


def test_negative_absent_query_never_fabricates_grounded_from_turn_items() -> None:
    ledger = _populated_ledger()
    envelope = build_query_response_v1(
        request_id="req_neg",
        conversation_id="conv_neg",
        query="我今年去冰岛看极光花了多少钱？",
        summary="档案里没有任何今年去冰岛看极光的记录，因此无法给出相关花费。",
        ledger=ledger,
        tool_trace=[{"tool": "search", "round": 1}],
    )
    assert envelope["mode"] == "UNGROUNDED"
    assert envelope["answer"]["mode"] == "UNGROUNDED"
    assert envelope["evidence"] == []
    assert envelope["answer"]["gap"]
    assert "未执行档案检索" not in envelope["answer"]["gap"]


def test_unmatched_summary_does_not_fall_back_to_unrelated_turn_items() -> None:
    ledger = _populated_ledger()
    envelope = build_query_response_v1(
        request_id="req_unmatched",
        conversation_id="conv_unmatched",
        query="总结这些旅行",
        summary="根据检索结果，相关信息整理如下（具体细节仍不完整）。",
        ledger=ledger,
        tool_trace=[{"tool": "search", "round": 1}],
    )
    assert envelope["mode"] == "UNGROUNDED"
    assert envelope["evidence"] == []


def test_positive_answer_with_title_or_chinese_date_without_tokens_stays_grounded() -> None:
    ledger = _populated_ledger()
    by_title = build_query_response_v1(
        request_id="req_t",
        conversation_id="conv_t",
        query="五月那次决定是什么？",
        summary="你在《五月的一次重要决定》中明确了下半年的方向。",
        ledger=ledger,
        tool_trace=[{"tool": "search", "round": 1}],
    )
    assert by_title["mode"] == "GROUNDED"
    assert [e["title"] for e in by_title["evidence"]] == ["五月的一次重要决定"]

    ledger2 = _populated_ledger()
    by_zh_date = build_query_response_v1(
        request_id="req_d",
        conversation_id="conv_d",
        query="6月15日做了什么？",
        summary="2026年6月15日你去洱海边骑行了。",
        ledger=ledger2,
        tool_trace=[{"tool": "search", "round": 1}],
    )
    assert by_zh_date["mode"] == "GROUNDED"
    assert len(by_zh_date["evidence"]) == 1


#: Retriever telemetry fields CLI v2.1.0 still emits and the sanitizer must strip.
_LIVE_TELEMETRY_FIELDS = ("has_more", "partial_reasons", "threshold_excluded", "complete")


def test_orbit_prompt_and_sanitizer_guard_retriever_telemetry_fields() -> None:
    prompt = compose_search_prompt(None)
    for field in _LIVE_TELEMETRY_FIELDS:
        assert field in prompt
    assert "NEVER echo" in prompt

    ledger = ProvenanceLedger()
    ledger.begin_turn()
    envelope = build_query_response_v1(
        request_id="req_tel",
        conversation_id="conv_tel",
        query="最近一次旅行",
        summary=(
            '你去了大理。`has_more`: false, "partial_reasons": [], '
            "threshold_excluded=2, complete: true"
        ),
        ledger=ledger,
        tool_trace=[{"tool": "search", "round": 1}],
    )
    summary = envelope["answer"]["summary"]
    for field in _LIVE_TELEMETRY_FIELDS:
        assert field not in summary
    assert "你去了大理。" in summary


def test_orbit_no_longer_special_cases_retired_query_classification() -> None:
    """The retired field is absent from the prompt and is NOT stripped from prose.

    Before CLI v2.1.0 the prompt listed ``query_classification`` under "NEVER echo"
    and the sanitizer deleted it from answers; both special cases went with the
    other 2.0.0 shims (CLI v2.1.0 baseline). The token is now ordinary text that passes
    through verbatim, while the live telemetry fields keep being removed from the
    very same summary.
    """
    assert "query_classification" not in compose_search_prompt(None)

    ledger = ProvenanceLedger()
    ledger.begin_turn()
    envelope = build_query_response_v1(
        request_id="req_retired",
        conversation_id="conv_retired",
        query="最近一次旅行",
        summary=(
            '`has_more`: false. 你去了大理（query_classification: broad）。'
            '"partial_reasons": [], threshold_excluded=2, complete: true'
        ),
        ledger=ledger,
        tool_trace=[{"tool": "search", "round": 1}],
    )
    summary = envelope["answer"]["summary"]
    assert "query_classification: broad" in summary
    for field in _LIVE_TELEMETRY_FIELDS:
        assert field not in summary
    assert "你去了大理" in summary


def _ledger_with(*entries: tuple[str, str]) -> ProvenanceLedger:
    ledger = ProvenanceLedger()
    ledger.record(
        [
            VerifiedEvidence(
                id=f"Journals/{date[:4]}/{date[5:7]}/life-index_{date}_00{number}",
                rel_path=f"Journals/{date[:4]}/{date[5:7]}/life-index_{date}_00{number}.md",
                title=title,
                date=date,
                snippet=title,
            )
            for number, (date, title) in enumerate(entries, start=1)
        ]
    )
    return ledger


def test_entries_the_answer_names_are_listed_as_sources_too() -> None:
    ledger = _ledger_with(
        ("2026-12-21", "西湖冬日漫步"),
        ("2026-12-19", "和小林吃火锅"),
        ("2026-12-10", "没有用到的一篇"),
    )
    envelope = build_query_response_v1(
        request_id="req",
        conversation_id="conv",
        query="上周做了什么？",
        summary=(
            "你去了西湖[[cite:Journals/2026/12/life-index_2026-12-21_001.md]]，"
            "12月19日又和小林吃了火锅。"
        ),
        ledger=ledger,
        tool_trace=[{"tool": "search", "round": 1}],
    )
    assert [e["date"] for e in envelope["evidence"]] == ["2026-12-21", "2026-12-19"]


def test_a_short_date_counts_only_when_it_can_mean_one_entry() -> None:
    def cited(summary: str, *entries: tuple[str, str]) -> list[str]:
        envelope = build_query_response_v1(
            request_id="req",
            conversation_id="conv",
            query="那天做了什么？",
            summary=summary,
            ledger=_ledger_with(*entries),
            tool_trace=[{"tool": "search", "round": 1}],
        )
        return [e["date"] for e in envelope["evidence"]]

    assert cited("12月21日你去散步了。", ("2026-12-21", "冬日散步")) == ["2026-12-21"]
    # Two entries share the day, or the prose names another year: do not guess.
    assert cited("12月21日你去散步了。", ("2026-12-21", "冬日散步"), ("2025-12-21", "去年今日")) == []
    assert cited("2024年12月21日你去散步了。", ("2026-12-21", "冬日散步")) == []


def test_progress_names_what_is_being_read() -> None:
    ledger = _ledger_with(("2026-12-21", "西湖冬日漫步"))
    path = "Journals/2026/12/life-index_2026-12-21_001.md"
    assert describe_tool_call("search", {"query": "西湖"}, ledger) == "正在查找“西湖”"
    assert describe_tool_call("search", {"date_from": "2026-12-01"}, ledger) == "正在按日期翻看日记"
    assert describe_tool_call("journal_get", {"path": path}, ledger) == "正在读《西湖冬日漫步》"
    assert describe_tool_call("journal_get", {"path": "Journals/x.md"}, ledger) == "正在读其中一篇日记"


def test_search_prompt_forbids_negative_citations_and_premature_archive_exhaustiveness() -> None:
    prompt = compose_search_prompt("# CLI SKILL")
    assert "negative-verification entries" in prompt
    assert "checked vs unchecked" in prompt
    assert "NEVER make archive-wide exhaustive claims" in prompt
