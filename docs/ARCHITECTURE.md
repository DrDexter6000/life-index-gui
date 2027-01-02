# Life Index GUI Architecture

Status: active public architecture.

Life Index GUI is the presentation and interaction layer for Life Index. It is
rich at the user-experience layer and thin at the data-authority layer.

<!-- GUI_AUTHORITY_CONTRACT_START -->
## Authority, Roles, And Delivery State

This block is the normative GUI-side authority for cross-layer roles,
implemented topology, ratified targets, and delivery order. `CURRENT` describes
implemented production behavior. `TARGET` describes accepted work that remains
unimplemented until its named phase lands with evidence.

| Actor | Owns | Does not own |
|---|---|---|
| CLI Core | Deterministic tools, canonical Life Index data, and stable contracts. | Planning, reasoning, orchestration, interpretation, or synthesis. |
| Host Agent + installed Life Index Skill | Natural-language understanding, planning, multi-hop tool orchestration, interpretation, and answer synthesis. | Canonical data or stable Core contract authority. |
| GUI | A first-class human product entry and presentation/interaction shell. | Domain intelligence or semantics, and direct L1 reads or writes. |
| P2 Gateway target | An optional, read-only, deterministic typed 1:1 projection of canonical Core contracts. | Agent bridging, a second semantic API, intelligence, or required GUI infrastructure. |

**CURRENT — production route:** GUI frontend → GUI backend/BFF → direct CLI/Core contracts. The GUI does not depend on Gateway.

**CURRENT — co-located default Orbit Companion (`orbit/`):** The repository ships a self-contained, zero-L1-access Python/FastAPI companion daemon under `orbit/` (`127.0.0.1:8791`) strictly decoupled from `backend/` (AST-enforced: `backend/` must never import `orbit/`). It talks to GUI exclusively over the public HTTP/SSE wire contract in `docs/HOST_AGENT_HANDOFF.md` and to Life Index exclusively over a persistent read-only `life-index` MCP / CLI channel (strict allowlist excluding write tools). Users may run the built-in `orbit/` companion out of the box or point `LIFE_INDEX_HOST_AGENT_URL` at any external Host Agent harness that implements `docs/HOST_AGENT_HANDOFF.md`.

**CURRENT — D3 deterministic GUI core:** Archives uses deterministic
health/aggregate/Index Tree contracts; an explicit metadata proposal request
may fill only draft targets that were empty at request time and remain
unchanged, while persistence still requires normal Save. Host Agent terminality
and safe evidence navigation are retained, and journal editing stays in detail
context through the existing write authority. The D3 product DoD is accepted
as `GO`.

**CURRENT — D4/D5 MCP & transport posture:** The accepted runtime includes the direct
GUI → CLI/Core production route plus the optional 6-tool generic MCP projection
(`tools.mcp_projection`: `health`, `search`, `journal_get`, `attachment_inspect`,
`brief`, `fragment_add`) for Host Agents and the `orbit/` companion. GUI `backend/`
itself does not depend on MCP, and the original newline-JSON-RPC D5 transport
remains Human-Owner **DEFERRED / NOT NECESSARY NOW**.

**CURRENT — GUI 1.0 architecture on CLI `v2.1.0+`:**
- **Backend feature-sliced BFF**: `backend/features/{system,capture,reader,media,search,brief,ask,remote}` and shared `backend/core/*` expose stateless `/api/v1/*` and `/api/ask/*` routes directly over the frozen `life-index` CLI `v2.1.0+` JSON contract (`docs/GUI_2_0_CONTRACT.md`). Sibling feature routers never cross-import each other, and `backend/test_l1_boundary.py` enforces zero direct L1 user-data reads/writes, zero embedded LLM SDK imports, and zero hardcoded runtime CLI commands.
- **Dual-track capture & lossless photo preservation**: The Core defaults to idempotent Fragment capture (`POST /api/v1/fragments` with locked `source_message_id` / `expressed_at` retry and zero-photo-loss `unapplied_attachments_count > 0` / `E0206` recovery) and switches dynamically to Save-First structured Journal capture (`POST /api/v1/journals` → `/journal/*?review=1`) when structured metadata is supplied. Browser uploads preserve lossless original bytes and full EXIF metadata; `/api/v1/media/*` serves fast CLI-derived previews and on-demand read-only EXIF inspection.
- **Reader-first surfaces & Scheme C Star-Loom UI**: Journal Detail routes by `entry_kind` (`journal` / `fragment` / `digest`), preserves strict 3-state backlinks (`loaded` / `empty` / `index_missing` without coercing `null`), supports Digest `related_entries` optimistic concurrency (`E0903`), and renders all surfaces through the shared Scheme C primitives (`src/components/surface/Surface.tsx`) inside a fixed App-Shell scroll container (`src/lib/scroll-container.ts`) with stale-chunk auto-recovery (`src/lib/lazy-route.ts`).
- **Orbit AI+ & channel-isolated remote access**: Orbit AI+ streams via `/api/ask/health` and `/api/ask/stream` with batched citation resolution (`POST /api/v1/reader/batch-get`). Desktop `/maintenance/host-agent` configures the external host-agent URL and pairs phones. `backend/features/remote/` is the single remote-access authority: the temporary `cloudflared` Quick Tunnel public link (`npm run remote-link:start`) and persistent Tailscale Serve / Custom HTTPS pairing (`POST /api/v1/remote/pair`, revocation via `POST /api/v1/remote/revoke`) share one `RemoteSession` store (`~/.life-index-gui/remote-sessions.json`, SHA-256 digests only). A separately launched remote listener (`LIFE_INDEX_REMOTE_AUTH_ENABLED=1` for persistent channels) redeems one-time codes at `/auth/exchange`, enforces `HttpOnly/Secure/SameSite=Lax` session cookies, and fails closed on local control routes and remote local-path writes; the desktop listener stays loopback-only and is never the forwarded origin.

**CURRENT — source and shipped-state boundary:** Package version source of truth is `package.json`; actual shipped state must be verified from `package.json`, `CHANGELOG.md`, and the public tag/release rather than frozen phase prose (see [`docs/VERSIONING.md`](./VERSIONING.md)). The CLI retains all Life Index data and write authority, direct L1 access remains forbidden, and the runtime-neutral Host Agent handoff contract is shared by supported external runtimes. Life Index owns only detect, invoke, and report integration; it does not own Runtime installation, upgrade, repair, persistent configuration, or credentials. GUI Orbit AI+ is ready only when structured Host health reports `running=true`, `ready=true`, and `degraded=false`; reference bridge reachability is reported separately and never proves external Host or AI+ readiness.

**CURRENT Panel composition:** The Archives Panel composes `brief.v1` (`GET /api/v1/brief?view=day`), monthly daily-activity heatmaps (`GET /api/v1/brief/heatmap?month=YYYY-MM`), and deterministic dashboard metrics/facets (`GET /api/dashboard`) transiently without any local cache or domain intelligence. Planned extensions (Historical Photo Import Workbench, Entity Graph visualization, and Orbit Studio narrative experiences) live as read-only blueprints under `/studio` until dedicated workpacks unlock them.

**Shared program sequence:** The D4/D5 states above are one shared formal
program sequence, not separate GUI phase tracks. The optional MCP projection
does not create a GUI migration or route dependency.

**Future only:** P3/Addons—including memoir, letters, psychology, persona, and
social-network import beyond the active historical-photo workbench—have no SDK,
schema, placeholder UI, or current product promise.

**Authority status:** The CLI `CHARTER.md §1.10` owns the active closed C1–C7
Core admission domains and related non-Core/compatibility rules. GUI public
documents neither duplicate nor enumerate those domain descriptions; they
record only GUI roles, boundaries, and delivery state. Design memos and
execution-control packs are decision background, not parallel public SSOT.

**License rationale pointer:** The canonical non-constitutional rationale for
AGPL-3.0-only distribution is [Life Index CLI inline ADR-005](https://github.com/DrDexter6000/life-index/blob/main/docs/ARCHITECTURE.md#adr-005-agpl-30-only-distribution). This GUI document only points to that rationale; it does not create a second licensing ADR.
<!-- GUI_AUTHORITY_CONTRACT_END -->

## Product Shape

The GUI provides these durable surface groups:

- **The Core (`/`, `/home`)**: Game-cover Star-Loom Hero entrance, dual-track Fragment / structured Journal capture, lossless photo upload, and full-entry editing;
- **Recall (`/recall`)**: deterministic keyword/date/kind search plus Orbit AI+ grounded-query streaming handoff with batched citations;
- **Panel (`/archives`)**: Living Brief (`brief.v1` On This Day + 7-Day Digest Pulse), Monthly Weave calendar heatmap, Top-N facets, frameless Archive Workbenches, Orbit Studio preview, and Vault & System footer;
- **Journal Detail (`/journal/*`)**: magazine-style reader routed by `entry_kind` (`journal` / `fragment` / `digest`), 3-state logical backlinks, Save-First review confirmation, fast media preview + on-demand EXIF Lightbox;
- **Orbit Studio (`/studio`, `/studio/:moduleId`)**: extensible catalog and honest blueprints for future narrative modules and workbenches;
- **Diagnostic Center (`/maintenance/*`)**: Health, Index Diagnostics, Chronicle Index Tree, Entity Graph placeholder, and Desktop-only Orbit AI+ & Remote Access control plane (`/maintenance/host-agent`: host connection, channel status, long-term pairing and revocation).

Future capability direction belongs in product planning outside the public
active SSOT. This architecture records only stable product structure and
boundaries.

## Layer Model

| Layer | Responsibility | GUI rule |
|---|---|---|
| L1 data | Markdown journals, attachments, indexes, entity graph, caches | GUI never mutates or structurally reads these directly |
| L2 CLI core | Deterministic durable data capabilities | CLI owns user-data reads, writes, parsing, repair, and reusable contracts |
| L3 backend adapter | HTTP API and stateless CLI translation | May normalize CLI payloads and hold transient request state only |
| L4 frontend | Routes, components, view state, visual system | Owns interaction and presentation, not durable truth |

## Frontend

The frontend is a React/Vite application. Exact package versions live in
`package.json`.

Core routes and surfaces:

- **The Core (`/`, `/home`)**: Hero cover ritual, dual-track Fragment/Journal capture, lossless photo upload, and full-entry edit handoff.
- **Recall (`/recall`)**: deterministic keyword/date/entry-kind search plus Orbit AI+ grounded-query streaming handoff.
- **Panel (`/archives`)**: Living Brief (`brief.v1`), Monthly Weave heatmap, Top-N facets, frameless Archive Workbenches, Orbit Studio showcase, and Vault & System colophon.
- **Journal Detail (`/journal/*`)**: CLI-mediated `journal` / `fragment` / `digest` reader, 3-state backlinks, and preview + on-demand EXIF Lightbox.
- **Orbit Studio (`/studio`) & Diagnostic Center (`/maintenance/*`)**: blueprint catalog, Health, Index Diagnostics, Index Tree, and Desktop Orbit AI+ / Remote Access control plane.

Frontend state is UI state. Browser storage remembers user preferences and
in-flight capture snapshots (including idempotency keys and pending photo blobs
for safe retry), but it never becomes a durable source of truth for Life Index
data. All route scrolling runs inside `#main-content.li-main-shell` so mobile
browser toolbars never shift the fixed Star-Loom stage, and `src/lib/lazy-route.ts`
handles single-shot stale-chunk recovery across builds.

## Backend

The backend is a Python FastAPI adapter. It calls the `life-index` executable as
an external process and exposes normalized HTTP models to the frontend.

Backend responsibilities:

- resolve CLI executable and sandbox/data-dir configuration;
- run version/health handshake;
- call supported CLI commands with bounded timeouts;
- normalize command-specific JSON envelopes;
- preserve CLI provenance, schema versions, structured errors, and useful
  events;
- enforce GUI-side limits only on already-returned CLI payloads;
- hold transient request state only when needed to bridge CLI command shapes.

For any future workbench (including historical-photo import), the production
route remains GUI → backend → CLI, with the CLI owning all durable state and
ledgers. Browser state never becomes durable authority.

Backend routes must not directly open, read, write, stat, serve, scan, or query
Life Index user-data files, SQLite caches, attachments, index files, entity
graph files, or user-data directories.

## Contract Boundary

`docs/GUI_CLI_CONTRACT.md` is the authority for what CLI surfaces the GUI may
consume and which assumptions remain unsupported. Any backend or frontend change
that affects durable data behavior must be checked against that contract before
implementation.

Unmet CLI/L2 needs are not public GUI SSOT. They belong in CLI provider planning
or in ignored local workpacks until a stable CLI contract exists.

## Design Boundary

`DESIGN.md` is the human-readable design authority. `design/tokens.json` is its
machine-readable token projection. `src/styles/tailwind.css` is the
implementation layer.

UI work should cite the relevant named rule or token in local execution notes.
If a new durable visual value is introduced, update both `DESIGN.md` and
`design/tokens.json`, or explicitly state that existing tokens were consumed.
