## [Unreleased]

### Architecture & Remote Access
- **Post-ARCH Cleanup & Legacy Index-Tree Retirement (`G13`)**: retired legacy `/api/index-tree/{discover,navigate}` routes (keeping diagnostic `ensure`/`shadow`), enforced `extra="forbid"` on `IndexTreeNavigateRequest`, and migrated `indexTreeAPI`/`useIndexTree` onto `/api/v1/search/index-tree/{discover,navigate}` with `date_from`/`date_to` mapping; added named `extra="allow"` capture response models (`FragmentCaptureData`, `JournalCaptureData`) over `verbatim_success` with malformed `file:` URI redaction hardening; retired test-only `streamAskSse` and replaced `HostAgentStreamPanel`'s `TRANSPORT_ERROR_CODES` blacklist with typed `ApiClientError.source` (`transport` / `host-agent` / `api`) tagged at the BFF SSE relay; added synchronous bidirectional host-switch ↔ Orbit mutation mutual exclusion backed by BFF `X-Expected-Host-Agent-Url` `409 HOST_AGENT_CHANGED` verification, and made `MediaLightbox` history cleanup `<StrictMode>`-safe.
- **Mega-Route State-Ownership Split & Domain CSS Slimming (`ARCH-5`)**: decomposed `JournalDetail.tsx` (`2,383 → 368` lines, keyed entry remount + dedicated edit/review/delete/digest hooks), `HostAgentGuide.tsx` (`1,352 → 37` lines, React Query server state with host-keyed Orbit form/credential isolation, `gcTime: 0`, and in-flight switch locking across 5 domain sections), and `TheCore.tsx` / `MetadataSidebar.tsx` (`1,405 → 638` and `1,500 → 487` lines with shared route-task exit-fade guard `useRouteTaskGuard` and isolated write/proposal/weather hooks); split `src/styles/tailwind.css` (`4,094 → 438` lines) into 9 ordered domain partials eliminating same-context duplicate selectors, migrated all 268 production inline `fontFamily` styles onto `@theme` typography utilities (`font-order`, `font-control`, `font-narrative`, `font-divine`), upgraded all CSS contract tests via shared `read-app-styles.ts`, and added permanent guard `src/test/css-architecture-contract.test.ts`.
- **Host-Path Redaction SSOT, Bounded Temp I/O & Lightbox Event Layering (`ARCH-4`)**: consolidated duplicate host-path regexes and Reader prose-exemption tables into one semantic projection module (`backend/core/host_paths.py`, covering all reader routes, derived digest links, `file:` URIs, Windows drive-relative paths, and archive locator containers while keeping user frontmatter/prose intact); consolidated all three non-archive `os.open` call sites into `backend/core/temp_io.py` (with bounded short-read loops, `O_BINARY`, and fail-closed oversized JSON rejection) and hardened `backend/test_l1_boundary.py` to allow only `os.open` inside `temp_io.py` while blocking `Path.open`, wildcard imports, and alias rebinding; replaced `MediaLightbox` runtime `data-testid` event guards with clean DOM event layering (viewport-owned wheel zoom, stage-level edge-compatible touch swipe, self-isolated EXIF overlay) backed by a TypeScript AST guard (`src/test/no-runtime-testid-logic.test.ts`).
- **OpenAPI SSOT & Single Frontend API Client (`ARCH-3`)**: declared Pydantic v2 `response_model` contracts across all 31 GUI 1.0 JSON endpoints (23 named response models + 8 verbatim dict payloads, with `verbatim_success` preserving additive CLI payloads and accurate nested `IndexTreeData`), removed handwritten `RESPONSE_TYPES_SECTION` and `TS_NAME_OVERRIDES` from `scripts/generate-api-client.mjs` with fail-loud generator tests wired into `npm run api:check` and CI, retired the legacy `APIClientError` class onto canonical `ApiClientError(message, status, code, details?)`, unified fail-closed envelope parsing (`parseApiResponse` + fragment idempotency lock on truncated 2xx) and CRLF-safe SSE streaming (`readSseEvents`), and broke the `api-client.ts ↔ v1-contract.ts` cycle via leaf module `src/lib/domain-types.ts`.
- **Unified Remote Session & Persistent Pairing (`ARCH-2`)**: consolidated remote access under `backend/features/remote/` with one cross-process OS-locked `RemoteSession` store (`~/.life-index-gui/remote-sessions.json`, SHA-256 digests only, fail-closed `503 REMOTE_STATE_*` on persistence errors). Re-opened real Tailscale Serve / Custom HTTPS one-time QR pairing and two-step session revocation in `/maintenance/host-agent`, extracted `usePublicLinkSession` with `jobId`-scoped cancellation, replaced English stderr parsing with structured JSON errors in `start-mobile-cloudflare-tunnel.ps1`, and enforced authenticated target readiness checks before opening a Quick Tunnel.
- **Single Backend Architecture & Declarative Security Posture (`ARCH-1`)**: migrated all remaining active legacy routers into `backend/features/*` on `CLIRunner` + canonical `CLIError`, retired `backend/adapter/` and `backend/routers/` with permanent AST guards, replaced URL prefix tables with declarative `RoutePosture` metadata + fail-closed middleware, and moved the single-flight CLI `v2.1.0+` compatibility gate directly inside `CLIRunner`.

## [1.0.0] - 2027-01-01

### What users get
- **Dual-track capture with zero photo loss**: The Core writes quick **Fragments** by default (idempotent retry with locked `source_message_id` and local timezone offset, safe recovery on partial attachment failures or `E0206` conflicts) and switches dynamically to Save-First structured **Journals** when metadata is filled. Uploaded photos keep lossless original bytes and full EXIF metadata.
- **Magazine reader & 3-state backlinks**: Journal Detail routes cleanly across `journal`, `fragment`, and `digest` entries, displays aligned 2-line editorial drop caps, preserves strict 3-state backlinks (`loaded` / `empty` / `index_missing`), supports Digest `related_entries` optimistic-concurrency updates (`E0903`), and pairs fast derived image previews with an on-demand read-only EXIF Lightbox.
- **Scheme C「星卷疏密」Panel & Star-Loom polish**: Archives combines `brief.v1` (On This Day + 7-Day Digest Pulse), Monthly Weave heatmap, Top-N facets, unified frameless Archive Workbenches & Orbit Studio exhibits (2 rounded Slabs max), smooth 6-stop cursor-tracking radial spotlight + golden border hover across all Panel cards, and calibrated Write/Zen translucency.
- **Orbit AI+ relay & temporary remote access**: Orbit AI+ streams grounded answers via `/api/ask/health` and `/api/ask/stream` with single batched citation fetches (`POST /api/v1/reader/batch-get`). Desktop `/maintenance/host-agent` manages the built-in Orbit companion or external host-agent URL and reports remote channel status; v1.0 mobile remote access runs over temporary `cloudflared` Quick Tunnel links (`Public Link` / `npm run remote-link:start`), with long-term Tailscale Serve / Custom HTTPS pairing planned for v1.1.
- **Mobile-first stability**: Locked App-Shell scroll container prevents Android browser address bars from shifting the fixed Star-Loom background; compact Write viewport eliminates unintended mobile drag while preserving native soft-keyboard behavior; stale-chunk auto-recovery and branded route ErrorBoundary protect open tabs across upgrades.

### Included in this release
- Stateless feature-sliced FastAPI BFF (`backend/features/{system,capture,reader,media,search,brief,ask,public_link}`) + shared `backend/core/*`, verified by 9 real-CLI `v2.1.0` sandbox contract tests and AST L1/APEX boundary guards.
- Startup CLI `v2.1.0+` dual-version handshake (`GET /api/v1/system/handshake`) and upgrade banner (`CliVersionBanner`); the legacy `/api/version` / `/api/health` surfaces and `gui-upgrade --plan` enforce the same single `MIN_CLI_REPO_VERSION` floor.
- Shared Scheme C surface primitives (`src/components/surface/Surface.tsx`), SSOT v2.1.0 contract adapter (`src/lib/v1-contract.ts`), scroll container helper (`src/lib/scroll-container.ts`), and stale-chunk recovery (`src/lib/lazy-route.ts`).
- Retired legacy `/import`, zero-caller legacy write routes (`POST /api/journals`, `PUT /api/journals/{id}`), and embedded runtime-specific code paths in favor of honest Orbit Studio blueprints and provider-neutral Orbit AI+ relay.

## [0.6.0] - 2026-08-05

### What users get
- Historical-photo import leaves "Coming Soon": with Life Index CLI 1.6.2 or newer, the `/import` workbench opens for review, queue, preview, explicit batching, and child rollback.
- Users on CLI 1.5.3, 1.6.0, or 1.6.1 keep full use of the ordinary GUI (journals, search, archives, entities, dashboard) and see a clear bilingual upgrade notice only when they open `/import`. The global CLI floor stays 1.4.5.

### Included in this release
- Historical-photo import workbench behind an import-only CLI floor of 1.6.2+, gated locally on `/import` via `/api/version`: the workbench stays unmounted (no import hooks run) with an honest upgrade prompt when the CLI is globally compatible but below 1.6.2, when the version is missing or unparseable, or when `/api/version` is incompatible or errors.
- No change to the global GUI CLI handshake (still 1.4.5+), no change to the backend adapter's global CLI floor, and no new shared version framework; only `/import` is gated.

## [0.5.4] - 2026-07-27

### What users get
- Daily startup now reports GUI and AI+ readiness truthfully: an explicitly configured Host Agent bridge is preserved, while an unknown process on the bundled bridge port leaves AI+ safely offline without taking down the GUI.
- The GUI exposes only usable actions: Import is clearly marked Coming Soon, dates without journals are not clickable, and the duplicate continuation entry is gone while full-entry editing remains available.
- Archive navigation opens the intended journal date, and journal images can be previewed inside the app, closed on desktop or mobile, and downloaded in their original form.

### Included in this release
- Ownership-safe reference bridge startup and cleanup, with fail-closed handling for unknown or replaced port owners.
- Honest daily GUI/AI+ readiness across bundled and user-configured Host Agent bridges.
- Import, editing-entry, and empty-calendar cleanup for the public navigation surface.
- In-app journal image preview with responsive controls and original-file download.

## [0.5.3] - 2026-07-22

### What users get
- With an already available Hermes connection, AI+ smart search preserves its native natural-language and Markdown answers while presenting CLI-verified journal evidence as clickable links.
- AI+ journal fill places proposed title, abstract, topics, moods, tags, people, and project values into ordinary editable inputs. Successful fields remain usable when another field fails.
- Applying AI+ suggestions does not auto-save and does not overwrite existing or in-flight user values.
- AI+ execution details start collapsed, and the AI+ status identity is cyan.

### Included in this release
- Native smart-search answer preservation with clickable CLI-verified evidence.
- Field-level partial success for editable metadata proposals, with existing and in-flight value protection.
- Collapsed AI+ execution details and cyan AI+ status identity.
- This release does not install, configure, upgrade, repair, or manage Hermes or another host runtime, and does not add ACP/MCP, tunnels, credentials, or new protocols.

## [0.5.2] - 2026-07-21

### What users get
- New journals use the device-local date. Re-entering a fresh blank journal or resetting the draft refreshes that date, and an empty date is blocked before Save.
- If browser location, city lookup, or weather lookup is unavailable, location and weather remain editable so they can be filled in manually and saved.
- With Life Index CLI 1.5.3 or later, explicit structured location and weather values from the GUI remain authoritative; CLI defaults or lookup apply only when the corresponding field is missing.

### Included in this release
- The public source snapshot now includes the focused The Core behavior tests alongside the implementation.
- Runtime-neutral validation and foundation for the existing Host Agent path. This does not add or prove support for a second Host Agent Runtime, Hermes, or ACP.

## [0.5.1] - 2026-07-19

- Removed runtime external font/CDN requests while retaining outlined and rounded icons through local Material Symbols icon fonts from exact `@fontsource` production dependencies.
- Replaced frozen D6 release-state prose in the exported GUI Skill with durable source-versus-shipped wording. Actual publication still requires verification against `package.json`, `CHANGELOG.md`, and the public tag/release; Hermes GUI AI+ compatibility is not claimed.
- Added always-visible, localized 20-character limit feedback to the title input without changing the existing write authority or schema.
- Corrected GUI program-environment lifecycle handling: the upgrade atom is now read-only planning plus fail-closed reinstall guidance, never in-place git/npm/pip/skill/verification mutation. Healthy current installs remain a truthful no-op; replacement leaves existing checkouts and shared/global environments untouched and points to a fresh dedicated GUI install.

## [0.5.0] - 2026-07-17

### What users get
- Start from a first-use empty state, then use the established CLI-backed write, save, search, journal-detail, and Panel paths as your library grows.
- AI+ is an optional host-agent integration in the production path. Its connection and health are shown honestly, while writing and keyword search remain usable when it is unavailable.
- Existing draft recovery, import outcomes, and search activation/result states make it clearer what completed and what needs attention.

### Included in this release
- First-use activation and the established CLI-backed write, search, journal-detail, and Panel workflows.
- Optional host-agent AI+ with visible availability and health states.
- Existing draft recovery, import workflow outcomes, and search activation/result states.
- Life Index GUI remains on its pre-1.0 version line.

## [0.4.0] - 2026-07-09

### What users get
- Entity graph returns are now visible in the GUI: search results can show entity-expansion attribution, entity links open profile pages, review cards let users preview and confirm CLI-backed entity decisions, and health surfaces point to entity maintenance signals.
- Host agents now have a deterministic GUI upgrade path: `npm run gui-upgrade:plan` and `npm run gui-upgrade:apply` inspect and safely repair local git freshness, Node dev dependencies, Python backend dependencies, CLI feature gates, and final `verify-stack` state with fail-closed JSON output.
- This release is licensed AGPL-3.0-only. Local personal use is unaffected; hosted derivative services must publish corresponding source and modifications.

### Included in this release
- Entity graph consumption: search attribution for CLI entity expansion, entity profile pages, entity review cards, and health/entity maintenance signals.
- GUI upgrade atom S1-S5: contract skeleton, git freshness/fail-closed apply, Node devDependency recovery, Python backend dependency checks, CLI feature gates, and verify-stack closure.
- Compatibility: baseline CLI remains `1.3.7+`; entity review cards require CLI `1.4.4+`; CLI `1.4.5` is recommended for this release.

## [0.3.0] - 2026-07-03

### What users get
- Remote access from your phone: open a one-time, token-gated link to your Life Index over a secure tunnel — start it from the GUI, or ask your host agent to run `remote-link:start` headless (e.g. relayed over Telegram). Links auto-expire (default 12h).
- Bring truly any agent: the host-agent handoff is now a versioned, conformance-tested protocol with a provider-neutral reference adapter, so AI+ can be powered by any headless agent you run — not just one.
- Smoother operation: one-command stack verification (`npm run verify-stack`), ownership-safe port self-heal, `/api/version`, and an agent update playbook.

### Included in this release
- Layered remote access: headless `remote-link:start|status|stop` sharing the desktop button's backend; versioned `gui.remote_link.v1` contract; configurable tunnel TTL; fail-closed provisioning; control plane never tunneled.
- Host-agent handoff conformance kit + a second provider-neutral adapter proving portability.
- `verify-stack` / `stop-all` with ownership-safe port self-heal; `/api/version` and version fields on `/api/health`; `docs/AGENT_UPDATE_PLAYBOOK.md`.
- Carried since v0.2.0: public-link fail-fast, honest AI+ wait-state, slim top nav + Starweave console, mobile menu polish, public-sync precheck, and export scan-gate hardening.
