"""Life Index Orbit — Ultra-lightweight headless companion harness.

Co-located sibling package inside `life-index-gui` that runs as an independent
always-warm local daemon (`127.0.0.1:8791`) strictly behind the public
`docs/HOST_AGENT_HANDOFF.md` HTTP/SSE contract.

Boundaries:
- Never imported by `backend/` (GUI L4 BFF remains zero-intelligence).
- Never reads or writes L1 Life Index user-data files directly; all archive
  access flows through a persistent read-only `life-index` MCP / CLI channel.
- API keys live exclusively in environment variables or user-local Orbit config,
  never in the repository or GUI frontend.
"""

__all__ = ["__version__"]
__version__ = "1.0.0"
