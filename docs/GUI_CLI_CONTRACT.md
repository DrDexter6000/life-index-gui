# GUI/CLI Contract

Status: active public contract for Life Index GUI `1.0.x` consuming stable
`life-index` CLI `2.1.0+`.

The Life Index CLI is the sole data provider and source of truth. The GUI is a
pure L4 presentation and interaction layer: zero embedded LLM/orchestration,
zero direct reads or writes to L1 user data (`Journals/`, `attachments/`,
`entity_graph.yaml`, `.index/`, `.life-index/`).

## Authority

| Layer | Owner | Source |
|---|---|---|
| CLI provider behavior | `life-index` | `life-index/CHARTER.md`, `life-index/docs/GUI_2_0_CONTRACT.md`, `life-index/docs/API.md` |
| GUI consumer behavior | Life Index GUI | this file, `backend/core/contracts.py`, and `openapi.json` |
| Unmet provider needs | Cross-repo handoffs / CLI RFCs | not invented in GUI |

Cross-layer roles, CURRENT/TARGET topology, and delivery sequence are normative
in the **Authority, Roles, And Delivery State** block of `docs/ARCHITECTURE.md`.
This contract owns only consumed GUI/CLI shapes, the L1 data boundary, and the
stateless BFF contract.

**CURRENT production route:** GUI frontend → stateless GUI BFF (`backend/core/` +
`backend/features/*`) → `life-index` CLI `2.1.0+` JSON/binary contracts.

## Data Boundary

| Read class | Meaning | GUI/backend rule |
|---|---|---|
| R0 | No user-data access | UI layout, view state, visual transforms |
| R1 | CLI-mediated read/write | Mandatory default for fragments, journals, digests, brief, search, index-tree, aggregate, and attachments |
| R2 | Constrained direct read exception | Forbidden unless explicitly documented with CLI path provenance and retirement plan |
| R3 | Forbidden direct structural read | Direct journal/frontmatter parsing, directory scans, SQLite/index queries, entity graph parsing, static attachment serving |

Hard rules enforced by AST architecture gates in `backend/test_l1_boundary.py`
and `backend/test_north_star_boundary.py`:

- Production backend code never calls builtin `open()`, `Path.read_text()`,
  `Path.write_bytes()`, `sqlite3`, `FileResponse`, or `StaticFiles`.
- `subprocess` is allowlisted strictly to `backend/core/cli_runner.py`,
  `backend/core/tunnel_launcher.py`, and legacy transitional adapters.
- Outbound HTTP clients (`httpx`/`requests`/`urllib.request`) are allowlisted
  strictly to the thin Host Agent SSE relay (`backend/features/ask/`).
- Feature packages under `backend/features/<name>` are a flat sibling set and
  never cross-import each other.
- Every CLI `schema_version` constant lives in a single registry:
  `backend/core/contracts.py`.
- No hardcoded `codex` or `claude` runtime invocation exists in GUI code.

## Runtime Handshake (`CLI >= 2.1.0`)

`GET /api/v1/system/handshake` performs a reader-first startup handshake:

1. Invoke `life-index version --json`.
2. Compare `bootstrap_manifest.repo_version` (fallback `package_version`) against
   `MIN_CLI_REPO_VERSION = "2.1.0"`.
   - `bootstrap_manifest.onboarding_schema_version` (e.g. `"2.0"`) is display
     metadata only and is **never** compared as a product semver.
   - If below `2.1.0` or unparseable, fail closed with `status: "incompatible"`
     and `upgrade_required: true` **without invoking any data or health command**.
3. Only after version compatibility passes, invoke `life-index health --json` and
   validate `schema_version == "m16.health.v0"` additively.
4. Surface `checks[]` (including any `suggested_command`) as read-only display
   metadata; the GUI never auto-executes suggested maintenance commands.

Configuration:

| Env Var | Purpose |
|---|---|
| `LIFE_INDEX_CLI` | Optional CLI executable override (supports multi-token commands such as `python -m tools`) |
| `LIFE_INDEX_DATA_DIR` | Optional isolated sandbox data directory for development and contract tests |
| `LIFE_INDEX_VALIDATION_MODE` | Set `1` in automated tests to guarantee sandbox isolation |
| `LIFE_INDEX_NO_NET` | Set `1` on structured `write` calls so GUI writes never block on external weather/geocode network lookups |
| `CLI_TIMEOUT` | General CLI subprocess timeout |
| `CLI_HEALTH_TIMEOUT` | Separate timeout for `health` probes |

## Backend Envelope & Typed Client

All v1.0 JSON endpoints emit the standard `APIResponse` envelope
(`{ "ok": true, "data": ..., "error": null, "meta": ... }`; `GET /api/ask/health`
emits its compact 4-state readiness object directly).

- `openapi.json` is exported offline from `backend.main:app` via
  `python scripts/export-openapi.py`.
- `src/api/generated.ts` is generated deterministically from `openapi.json` via
  `node scripts/generate-api-client.mjs` (CI enforces `--check` drift gates).
- Non-JSON transport (SSE streaming, lossless `FormData` upload, media file URLs)
  lives in `src/api/transport.ts`.

## Stable CLI `v2.1.0` Command Matrix

| Domain | CLI `v2.1.0` command | Pinned `schema_version` | GUI BFF route | Contract notes |
|---|---|---|---|---|
| Handshake | `version --json`, `health --json`, `journal --help` | `m16.health.v0` | `GET /api/v1/system/handshake` | Version checked first; fails closed `< 2.1.0`; probes additive capabilities (`capabilities.journal_delete`) via `journal --help` |
| Fragment capture | `fragment add --data-file <tmp> --compact --json` | — | `POST /api/v1/fragments` | Lossless byte staging; idempotent via `source_channel` + `source_message_id` (`source.{channel,message_id}`, retries MUST reuse the exact same pair); `E0206` → 409; `deleted: true` clears pending retries without recreating; retains staged files whenever `unapplied_attachments_count > 0` or CLI fails; `place` is 4-key dict; `reply_to` is `[{"id": ...}]` |
| Journal write | `write --data-file <tmp> --compact --json` | — | `POST /api/v1/journals` | Runs with `LIFE_INDEX_NO_NET=1`; remote listeners reject local host paths in text (`REMOTE_LOCAL_PATH_BLOCKED`); per-file `attachments_processed[]` fail-closed retention |
| Journal edit | `edit --journal <path> ...` | — | `PUT /api/v1/journals/{id}`, `POST /api/v1/journals/{id}/edit`, `POST /api/v1/journals/{id}/confirm` | `edit` has **no** `--json` flag (always emits JSON); `E0505` (immutable fragment body) → 409; CLI `v2.1.0+` allows incremental `--add-attachment` / `--remove-attachment` on fragments (`content_modified: false`, body & `fragment note` untouched, removal only unlinks frontmatter without deleting disk files); remote `add_attachments` → 403 |
| Journal delete / restore | `journal delete --path P (--dry-run \| --apply --expected-sha256 SHA) --json`, `journal restore --path P (--dry-run \| --apply) --json`, `journal list --deleted --json` | `m16.journal.v1` | `POST /api/v1/journals/{id}/delete/preview`, `POST /api/v1/journals/{id}/delete`, `POST /api/v1/journals/{id}/restore`, `GET /api/v1/reader/deleted` | Preview is zero-write and returns `file_sha256`, `attachments.{moves,kept}`, `referenced_by`; apply requires preview `file_sha256` (`JOURNAL_CONTENT_CHANGED` → 409, never auto-retried; `JOURNAL_ALREADY_DELETED` → 409); recoverable byte-for-byte; hidden when `capabilities.journal_delete` is false |
| Reader list | `journal list --recent [--limit N] [--offset M] --json` | `m16.journal.v1` | `GET /api/v1/reader/entries` | Optional digests fetched in one batched `index-tree navigate` call (never per-day `digest show`) |
| Reader detail | `journal get (--path P \| --id ID) --json` | `m16.journal.v1` | `GET /api/v1/reader/journal` | Strict 3-state `backlinked_by`: `null` (`index_missing`) is never coerced to `[]` (`empty`); backlink titles come from the CLI-native `backlinked_by_items` (4-field, since `v2.1.0`) passed through verbatim — the BFF never re-fetches backlinks; outgoing `related_entries` (bare paths) are titled in one `journal batch-get`; surfaces `deleted_related_entries` and `JOURNAL_NOT_FOUND` `details.deleted` |
| Reader batch | `journal batch-get [--path P ...] [--id ID ...] --json` | `m16.journal.v1` | `POST /api/v1/reader/batch-get` | Capped at 50 locators; used by frontend to verify AI+ citations |
| Digest read/link | `digest show ... --json`, `digest link ... --json` | `m16.digest.v1` | `GET /api/v1/reader/digest`, `POST /api/v1/reader/digest/link` | Optimistic concurrency (`expected_revision`, `expected_file_sha256`); `E0903` → 409; same strict 3-state backlinks with CLI-native `backlinked_by_items` (since `v2.1.0`), outgoing `related_entries` / `inputs` titled in one `journal batch-get` |
| Media stream | `attachment media <path> --variant <v> --output - --metadata-output <tmp>` | `m17.attachment-media.v1` | `GET/HEAD /api/v1/media/file/{path}` | Raw stdout bytes + strict sidecar validation; supports `original` (with `Range` 206), `thumbnail`, `preview` (HEIC derived by CLI); zero legacy base64 fallback |
| Media inspect | `attachment inspect <path> --json` | `m18.attachment-inspect.v1` | `GET /api/v1/media/inspect/{path}` | Read-only EXIF/image/conflict metadata for Lightbox drawer |
| Search | `search ... --compact --json` | — | `POST /api/v1/search/query` | Deterministic compact projection preserving `entry_kind`, `entity_expansion`, `warnings`, `meta`, and `overview.outside_filters` when present. Supports optional `--has-attachments` (`has_attachments: true`) filter and additively passes through top-level `no_confident_match` (`boolean`, ignored if non-boolean) and per-result `attachment_count` (`int >= 0`), `display_label` (`string`), `match_level` (`string`), `confidence` (`string \| number`), `matched_wordings` (`string[]`), and `matched_in` (`string[]`); unknown fields stay excluded. Results keep the CLI order; the GUI sorts by date only when no words are searched. Every filter is the CLI's: `--people` (alias-aware since `v2.1.0`) is forwarded verbatim and CLI hits and `total_matches` are never re-filtered or re-derived GUI-side; a CLI-supplied boolean `has_more` is passed through unchanged and is derived (from `total_matches`, falling back to `limit`) only when the CLI omits it; `index_stale: …` warnings are hidden as internal upkeep while every other warning is shown |
| Index Tree | `index-tree discover/navigate ... --json` | `m31.index_tree.v1` | `GET /api/v1/search/index-tree/discover`, `POST /api/v1/search/index-tree/navigate` | Single-call month/facet navigation returning both `entries[]` and `digests[]` |
| Brief & heatmap | `brief --view session\|day [--date D] --json`, `aggregate --unit day --predicate journal_count --json` | `brief.v1`, `m16.aggregate.v0` | `GET /api/v1/brief`, `GET /api/v1/brief/heatmap` | Single CLI call per surface; never fabricates zeros for missing source buckets |

## Channel Isolation & Security

- **Desktop default**: binds `127.0.0.1` only; rejects non-loopback `Host`
  headers (DNS rebinding guard) and cross-origin mutating `Origin` headers.
- **Remote listener mode** (`LIFE_INDEX_PUBLIC_LINK_*` active): requires valid
  `HttpOnly; SameSite=Lax` session cookie on all `/api/*` routes; blocks
  local-only control/config paths (`/api/public-link/*`, `/api/v1/remote/*`,
  `/api/system/config*`) with `403 PUBLIC_LINK_AUTH_BLOCKED`; blocks local host
  paths in `write` content (`REMOTE_LOCAL_PATH_BLOCKED`) and `add_attachments`
  on `edit`.
- **AI+ channel gating**: `LIFE_INDEX_REMOTE_AI_DISABLED=1` (e.g. Cloudflare
  Quick Tunnel) blocks `/api/ask/*` with `403 REMOTE_CHANNEL_AI_DISABLED`.

## Retired & Deferred Surfaces

- **Retired**: `/api/stats`, `/api/geocode`, `/api/smart-search`, in-repo
  `host_agent_bridge/` and `examples/host-agent-runtime/`, and deprecated
  `search --semantic*` flags.
- **Deferred (post-1.0 modules)**: Historical-photo batch import workbench
  (`/import`) and Entity Graph interactive visualization (retained as explicit
  UI placeholder).

## Contract Tests

Unit tests use injected deterministic `CLIRunner` doubles. Real integration is
verified by `backend/tests/contract/test_cli_2_0_contract.py` against a live
`life-index@2.1.0+` binary inside an isolated `tmp_path` sandbox
(`LIFE_INDEX_VALIDATION_MODE=1`, `LIFE_INDEX_NO_NET=1`, unset
`LIFE_INDEX_DEFAULT_LOCATION`), never touching user production data.
