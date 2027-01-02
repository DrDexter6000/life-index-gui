# Host Agent Handoff Contract

Life Index GUI does not contain an LLM, model router, planner, or bundled
agent bridge. AI+ is a thin, runtime-neutral handoff surface: the GUI backend
forwards bounded requests to a user-provided external Host Agent companion
service and relays SSE frames verbatim, while the frontend renders status,
streaming text, and CLI-verified evidence.

Cross-layer role ownership and delivery status are normative in the
**Authority, Roles, And Delivery State** block of `docs/ARCHITECTURE.md`; this
document owns the GUI `1.0` HTTP/SSE handoff wire contract.

## Architecture & Roles

- **Life Index CLI (`2.1.0+`)** owns durable L1 user data and deterministic
  JSON/binary tools.
- **Life Index GUI (`1.0.x`)** owns human-facing presentation and the thin BFF
  relay (`backend/features/ask/`).
- **External Host Agent (Companion Harness)** runs outside the GUI repository
  as an always-warm process (configured via `LIFE_INDEX_HOST_AGENT_URL`). It
  owns model choice, planning, retrieval orchestration, and synthesis.
- The historical in-repo `host_agent_bridge/` and `examples/host-agent-runtime/`
  codebases have been retired from the GUI repository. The GUI never embeds
  provider SDKs, never stores API keys, and never spawns `codex` or `claude`
  subprocesses.

## Backend Relay Configuration

The GUI backend connects to one user-configured Host Agent URL:

```text
LIFE_INDEX_HOST_AGENT_URL=http://127.0.0.1:8791
```

Rules enforced by `backend/features/ask/router.py`:

- Outbound HTTP requests are bounded and never forward the browser's `Cookie`
  header to the upstream Host Agent.
- When `LIFE_INDEX_HOST_AGENT_URL` is unset or unreachable, AI+ surfaces an
  honest offline/unavailable state and never fabricates answers.
- On remote transport channels where streaming AI+ is disabled
  (`LIFE_INDEX_REMOTE_AI_DISABLED=1`, such as Cloudflare Quick Tunnel),
  `/api/ask/*` is blocked with `403 REMOTE_CHANNEL_AI_DISABLED` (and
  `/api/ask/health` reports `state: "disabled_on_channel"`).
- Trusted private HTTPS channels (`tailscale serve` or custom HTTPS reverse
  proxy) carry full AI+ streaming over authenticated `RemoteSession` cookies.
  The temporary `cloudflared` Quick Tunnel keeps AI+ off
  (`LIFE_INDEX_REMOTE_AI_DISABLED=1`).

## GUI BFF Surfaces

### `GET /api/ask/health`

Returns a compact 4-state connection status (never blocks ordinary
deterministic journal capture, reading, or keyword search):

```json
{
  "state": "ready",
  "configured": true,
  "ready": true,
  "reason": "configured",
  "runtime": {
    "kind": "external-host-agent",
    "interface_version": "v1"
  }
}
```

Closed `state` values:

- `ready`: Host Agent is configured and its `GET /health` reports ready.
- `not_configured`: `LIFE_INDEX_HOST_AGENT_URL` is unset.
- `configured_unreachable`: URL is configured, but upstream failed, timed out,
  or reported non-ready.
- `disabled_on_channel`: Remote channel explicitly disables AI+ streaming.

### `POST /api/ask/stream`

Accepts an `AskStreamRequest` (`query`, optional `conversation_id`,
`request_id`, `module`, `context`), forwards it to upstream
`POST /query/stream`, and relays SSE frames verbatim:

- Emits `: ping\n\n` keepalive comments when idle so reverse proxies and mobile
  browsers keep the stream open.
- Cancels the upstream request immediately when the client disconnects.
- Never parses, rewrites, or repairs model prose in the backend.

## Upstream Companion Wire Contract

Any external Host Agent companion service may be paired with Life Index GUI by
implementing the following runtime-neutral HTTP/SSE endpoints:

### `GET /health`

Returns `gui.host_agent.health.v1` readiness:

```json
{
  "schema_version": "gui.host_agent.health.v1",
  "running": true,
  "ready": true,
  "degraded": false,
  "mode": "READY",
  "reason": "configured",
  "runtime": {
    "kind": "external-host-agent",
    "interface_version": "v1"
  },
  "checks": []
}
```

### `POST /query/stream`

Returns `text/event-stream` SSE frames:

- `status`: progress phase (`connecting`, `planning`, `searching`, `answering`, `complete`, `error`).
- `evidence`: bounded evidence preview array.
- `delta`: incremental answer text chunks for immediate time-to-first-token UX.
- `final`: one `gui.host_agent.query_response.v1` JSON envelope.
- `error`: structured transport/runtime error payload.

Final response shape (`gui.host_agent.query_response.v1`):

```json
{
  "schema_version": "gui.host_agent.query_response.v1",
  "request_id": "optional-request-id",
  "conversation_id": "optional-conversation-id",
  "source": "host-agent",
  "mode": "GROUNDED",
  "reason": "cited evidence was read",
  "query": "What did I write about SkyVision Africa?",
  "answer": {
    "mode": "GROUNDED",
    "reason": "cited evidence was read",
    "summary": "You wrote one note about the SkyVision Africa planning thread.",
    "insights": [],
    "gap": null,
    "suggestions": []
  },
  "evidence": [
    {
      "id": "2026/02/life-index_2026-02-22_002",
      "rel_path": "Journals/2026/02/life-index_2026-02-22_002.md",
      "title": "SkyVision Africa planning note",
      "date": "2026-02-22"
    }
  ],
  "tool_trace": []
}
```

### Citation Verification Boundary

Claimed citations in Host Agent answers are treated as untrusted until
independently verified against CLI `v2.1.0`. The GUI frontend batches candidate
ids through `POST /api/v1/reader/batch-get` (backed by `life-index journal
batch-get --json`) and renders clickable internal journal links only for
entries confirmed by CLI metadata (`rel_path`, `title`, `date`).

### Optional `POST /metadata/propose`

If an external Host Agent implements `POST /metadata/propose`, it returns a
`gui.host_agent.metadata_proposal.v1` envelope covering only the canonical
eight editable fields (`title`, `abstract`, `project`, `topics`, `moods`,
`people`, `tags`, `links`) while respecting `policy.preserve_user_fields=true`.
This surface is optional in GUI `1.0` because fast fragment capture relies on
CLI nightly digest synthesis rather than blocking capture on LLM fill.

## Remote GUI Link For Host Agents

Remote browser access is a GUI capability managed locally on the desktop host:

```bash
npm run remote-link:start
```

The command prints a `gui.remote_link.v1` JSON envelope containing the pairing
`url` and `one_time_code`, and can be torn down with:

```bash
npm run remote-link:stop
```

This temporary Quick Tunnel link is the short-lived channel. Long-term phone
access goes over Tailscale Serve or a custom HTTPS reverse proxy and shares the
same `backend/features/remote/` authority and `RemoteSession` store.

Desktop control surface:

- `GET /api/v1/remote/channels` — channel capability matrix plus
  `session_summary` (`active_codes`, `active_sessions`). Tailscale Serve is
  `available` only when an HTTPS serve listener is actually configured.
- `POST /api/v1/remote/pair` — body `{ "channel": "tailscale_serve" |
  "custom_https", "custom_origin": string | null, "code_ttl_seconds": 120 }`;
  returns a single-use `one_time_code`, its `pairing_url`
  (`<origin>/link?code=…`), `qr_data_url`, and `expires_at` (Unix epoch
  seconds).
- `POST /api/v1/remote/revoke` — clears every pending code and revokes every
  session (`revoked_codes`, `revoked_sessions`). It does not stop a running
  Quick Tunnel; use `npm run remote-link:stop` for that.

The paired phone talks to a separate remote listener, started with
`LIFE_INDEX_REMOTE_AUTH_ENABLED=1` behind a page server that forwards `/api`,
`/auth` and `/attachments` to it (launch steps are in `README.en.md`). It
redeems the code at `POST /auth/exchange` for an `HttpOnly/Secure/SameSite=Lax`
session cookie. Both processes must share the state file
`~/.life-index-gui/remote-sessions.json` (override:
`LIFE_INDEX_REMOTE_STATE_PATH`), which stores only SHA-256 digests. Never
forward the desktop listener: it has no session authentication.

Desktop-only control routes (`/api/v1/remote/*`, `/api/public-link/*`,
`/api/system/config*`) are always blocked (`403`) on remote listeners.
