<h1 align="center">Life Index GUI</h1>

<p align="center">
  <em>Your life, indexed. Now visible.</em>
</p>

<p align="center">
  <strong>Life Index CLI serves your agent. Life Index GUI serves you.</strong><br />
  The GUI is the human experience layer built on the Life Index CLI foundation: writing, search, review, AI+ evidence panels, and temporary mobile access.
</p>

<p align="center">
  <a href="README.md">中文</a>
</p>

<p align="center">
  <a href="https://github.com/DrDexter6000/life-index-gui/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/DrDexter6000/life-index-gui/actions/workflows/ci.yml/badge.svg" /></a>
  <img alt="License: AGPL-3.0-only" src="https://img.shields.io/badge/license-AGPL--3.0-blue" />
  <img alt="React" src="https://img.shields.io/badge/frontend-React-61dafb" />
  <img alt="FastAPI" src="https://img.shields.io/badge/backend-FastAPI-009688" />
  <img alt="Built on Life Index CLI" src="https://img.shields.io/badge/built_on-Life_Index_CLI-gold" />
</p>

<p align="center">
  <img src="public/launch/life-index-gui-hero-screen-en.webp" alt="First five seconds of the Life Index GUI hero screen in English mode" width="860" />
</p>

<p align="center">
  <a href="#tldr">TL;DR</a> ·
  <a href="#why-life-index-gui">Why GUI</a> ·
  <a href="#three-promises">Three Promises</a> ·
  <a href="#real-interface">Real Interface</a> ·
  <a href="#quick-start">Quick Start</a> ·
  <a href="#upgrade">Upgrade</a> ·
  <a href="#architecture--cli-relationship">Architecture</a>
</p>

---

## TL;DR

Life Index CLI (`v2.1.0+`) is the native tool layer for agents. Life Index GUI is the pure L4 presentation and interaction layer for human users. The CLI owns durable data, lossless photo archival, and deterministic capability boundaries; the GUI turns dual-track Fragment/Journal capture, deterministic keyword & Orbit AI+ search, magazine-style reading (with 3-state backlinks and on-demand EXIF inspection), Living Brief panels, and authenticated mobile access into an interface people can actually live with.

The GUI also consumes CLI entity-graph returns: search can show entity-expansion attribution, entity links open profile pages, and review cards let you preview and confirm CLI-backed maintenance actions. See [CHANGELOG.md](CHANGELOG.md) for release scope and `/api/v1/system/handshake` (plus `/api/version`) for local compatibility.

<p align="center">
  <img src="public/launch/life-index-gui-poster-quiet-star-ring.png" alt="Life Index GUI product overview poster for writing and mobile browsing" width="860" />
</p>

<p align="center">
  <img src="public/launch/life-index-gui-poster-index-constellation.png" alt="Life Index GUI product overview poster for search and AI+ evidence panels" width="860" />
</p>

<p align="center">
  <img src="public/launch/life-index-gui-poster-glass-archive.png" alt="Life Index GUI product overview poster for journal review, image attachments, and mobile browsing" width="860" />
</p>

```text
Human -> Life Index GUI -> FastAPI backend -> Life Index CLI -> local archive
Human -> Life Index GUI -> FastAPI backend -> optional host agent -> Life Index CLI
```

- **A human-first experience layer**: human experience still matters in an agent-native world.
- **UI/UX with the ambition of an artful indie game**: star trails, layered surfaces, light, and rhythm serve long-term review instead of turning a personal archive into an admin form.
- **Mobility beyond the desk**: keep the agent running on the home machine while a temporary secure path lets the GUI travel with your phone.

## Why Life Index GUI

The Life Index core is useful to agents, but humans need a surface that is scannable, calm, and worth returning to. The GUI does not replace the CLI and does not add its own intelligence layer; it presents CLI-backed data and host-agent results so the archive becomes a daily interface, not just command output.

| If you want | Use |
| --- | --- |
| A stable, deterministic, composable life-archive tool layer for agents | Life Index CLI |
| A writing, search, review, and mobile interface for yourself | Life Index GUI |
| Planning, multi-hop retrieval, reasoning, synthesis, and model choice | Your host agent |

## Three Promises

| Promise | Meaning |
| --- | --- |
| Human experience first | The GUI serves human users: quiet writing, scannable search, traceable evidence, and mobile capture without interrupting the moment. |
| Faithful boundaries | The GUI/backend do not directly read or write journals, attachments, indexes, SQLite caches, or entity graphs; durable data access goes through the CLI contract. |
| Intelligence belongs to the host | Orbit AI+ only performs the handoff and renders evidence, status, citations, and output; the GUI does not bundle a model, pick a provider, or pretend to have its own mind. |

## Real Interface

These screenshots are rendered by the real GUI against sanitized fictional demo entries.

<p align="center">
  <img src="public/launch/life-index-gui-home-write-en.png" alt="Real Life Index GUI writing screen in English mode" width="860" />
</p>

<p align="center">
  <img src="public/launch/life-index-gui-journal-detail-en.png" alt="Real Life Index GUI journal detail screen with an image attachment in English mode" width="860" />
</p>

<p align="center">
  <img src="public/launch/life-index-gui-search-results-en.png" alt="Real Life Index GUI search results screen in English mode" width="860" />
</p>

<p align="center">
  <img src="public/launch/life-index-gui-ai-grounded-panel-en.png" alt="Real Life Index GUI AI+ grounded answer screen in English mode" width="860" />
</p>

Orbit AI+ sends your question to your host agent. The host agent uses the Life Index CLI to retrieve evidence and synthesize a grounded answer. When no host agent is connected, Orbit AI+ honestly appears `offline` / `unavailable`; deterministic writing, keyword search, and local browsing still work.

## Quick Start

Prerequisites:

- Node.js 22+
- Python 3.11-3.13 (`pydantic-core` / `Pillow` wheels are not yet available for Python 3.14 in this pinned dependency set)
- Life Index CLI `v2.1.0+` installed and runnable locally (optional `pillow-heif` for HEIC preview derivation)
- Optional: a host agent for Orbit AI+ grounded answers
- Optional, for phone access: Tailscale Serve or your own HTTPS reverse proxy for long-term pairing; `cloudflared` for temporary access

```bash
git clone https://github.com/DrDexter6000/life-index-gui.git
cd life-index-gui
npm ci --include=dev
python -m venv .venv
source .venv/bin/activate   # Windows PowerShell: .venv\Scripts\Activate.ps1
pip install -r backend/requirements.txt
```

The local dev, test, and build tools (`vite` / `typescript` / `vitest` / `eslint` / `tailwindcss`) live in devDependencies. `npm ci --include=dev` overrides `NODE_ENV=production` or `npm config omit=dev`, avoiding `vite: not found` or build failures.

### One-Command Turnkey Launch (Recommended)

- **Windows**: double-click `Start-LifeIndex.bat` in the repo root (double-click `Stop-LifeIndex.bat` to stop cleanly)
- **CLI / Agents**:

```bash
npm run start        # Starts built-in Orbit AI+ (:8791) + Backend (:8000) + GUI (:5173) and opens browser
npm run stop         # Cleanly stops all project-owned services without touching unrelated processes
# Headless JSON mode for CLI / Host Agents:
npm run start -- --json --no-open
```

To activate Orbit AI+ once, open `http://127.0.0.1:5173/maintenance/host-agent`, pick a provider preset (DeepSeek / OpenAI / Anthropic / local Ollama), and save your API key (stored only in user-local `~/.life-index-orbit/config.json`, hot-reloaded with zero restart).

<details>
<summary>Developer hot-reload mode (manual terminals)</summary>

```bash
# Terminal 1: backend
python -m uvicorn backend.main:app --host 127.0.0.1 --port 8000
# Terminal 2: frontend dev server
npm run dev
# Production build
npm run build
```

</details>

### Teach Your Agent Where The GUI Lives

After installation, run:

```bash
npm run sync-skill
```

This writes the `life-index-gui` launch skill into the existing host skill registry with this GUI checkout's absolute path, start/stop commands, and default URL.

## Upgrade

Host agents should start with the GUI upgrade atom for read-only diagnostics:

```bash
npm run gui-upgrade:plan
npm run gui-upgrade:apply
```

`plan` only checks checkout, Node, Python backend, and CLI dependency state; `apply` does not run in-place git, npm, pip, skill-sync, or stack-verification work. When an update or inconsistent program environment requires replacement, it fails closed with `GUI_UPGRADE_REINSTALL_REQUIRED` and tells you to leave the existing checkout and shared/global environments untouched while creating a fresh dedicated GUI install via [docs/AGENT_UPDATE_PLAYBOOK.md](docs/AGENT_UPDATE_PLAYBOOK.md). Run `npm run verify-stack` separately after the clean install is complete.

## Remote & Temporary Phone Access

Phone access comes in two kinds of channel. Pairing and sessions are owned by one `backend/features/remote/` feature and its `RemoteSession` store:

- **Long-term (Tailscale Serve / Custom HTTPS)**: generate a one-time pairing QR on the desktop at `/maintenance/host-agent`. The phone opens the link and trades the code at `/auth/exchange` for an `HttpOnly` session cookie (30 days by default), with Orbit AI+ available. The same page revokes every pairing code and session at once.
- **Temporary (`cloudflared` Quick Tunnel)**: top-right Public Link or `npm run remote-link:start`, one-time-code authenticated, no SSE relay, AI+ off by default.

Unauthenticated LAN exposure and SSH/ngrok/frp paths remain unsupported; all local control and config-mutation endpoints fail closed on remote listeners.

### Long-Term Pairing (Tailscale Serve / Custom HTTPS)

The phone must reach a **separate remote listener**, never the desktop service:

```bash
npm run build

# Terminal 1: remote-facing backend (session auth on)
LIFE_INDEX_REMOTE_AUTH_ENABLED=1 python -m uvicorn backend.main:app --host 127.0.0.1 --port 8022
# Windows PowerShell: $env:LIFE_INDEX_REMOTE_AUTH_ENABLED='1'; python -m uvicorn backend.main:app --host 127.0.0.1 --port 8022

# Terminal 2: page server, forwarding /api, /auth and /attachments to that backend
node scripts/mobile-acceptance-server.mjs --host 127.0.0.1 --port 5180 --backend http://127.0.0.1:8022

# Terminal 3: point Tailscale Serve at the page server
tailscale serve --bg 5180
```

- **Never** point Tailscale Serve or a reverse proxy at the desktop backend, or at a page server that proxies to it: the desktop listener has no session authentication.
- Custom HTTPS: point your reverse proxy at the same page server, then enter its `https://` origin on the pairing page.
- Run the desktop and the remote listener as the same OS user so they share `~/.life-index-gui/remote-sessions.json` (`LIFE_INDEX_REMOTE_STATE_PATH` overrides it; set it identically on both). The file holds only SHA-256 digests of pairing codes and session tokens.
- The desktop endpoints are `POST /api/v1/remote/pair` and `POST /api/v1/remote/revoke`; both answer `403` on remote listeners.

### Temporary Public Link (Quick Tunnel)

Host agents and headless sessions can run:

```bash
npm run remote-link:start
npm run remote-link:status
npm run remote-link:stop
```

`remote-link:start` verifies the local GUI stack, then reuses the same backend
public-link logic as the desktop button and prints a `gui.remote_link.v1` JSON
envelope. Relay `url` and `one_time_code` to the user. `expires_at` is the
tunnel TTL; `code_expires_at` is the short-lived one-time code expiry. Control
operations remain local; the public tunnel reaches only the token-gated GUI data
plane.

On Windows, a bundled PowerShell helper starts the stable mobile stack, `cloudflared` Quick Tunnel, and one-time code. Use it through the command below or the Public Link button in the GUI; the helper refuses to start without session auth arguments (`TUNNEL_AUTH_INVALID`), so do not run it directly:

```powershell
# Generates the auth values, then calls scripts/start-mobile-cloudflare-tunnel.ps1
npm run remote-link:start
```

Native Linux / WSL shells do not currently run this `.ps1` helper directly. If you need a manual `cloudflared` path, keep the same token-gated backend constraint and start three terminals:

```bash
# Terminal 1: generate temporary session values and start the backend
SESSION_TOKEN="$(node -e "console.log(crypto.randomBytes(32).toString('base64url'))")"
ONE_TIME_CODE="$(node -e "console.log(crypto.randomBytes(24).toString('base64url'))")"
ISSUED_AT="$(node -e "console.log(Math.floor(Date.now() / 1000))")"
CODE_EXPIRES_AT="$(node -e "console.log(Math.floor(Date.now() / 1000) + 600)")"
printf 'Open /link?code=%s after cloudflared prints the public host\n' "$ONE_TIME_CODE"

LIFE_INDEX_PUBLIC_LINK_SESSION_TOKEN="$SESSION_TOKEN" \
LIFE_INDEX_PUBLIC_LINK_ONE_TIME_CODE="$ONE_TIME_CODE" \
LIFE_INDEX_PUBLIC_LINK_ISSUED_AT="$ISSUED_AT" \
LIFE_INDEX_PUBLIC_LINK_CODE_EXPIRES_AT="$CODE_EXPIRES_AT" \
python -m uvicorn backend.main:app --host 127.0.0.1 --port 8000
```

```bash
# Terminal 2: build and start the stable frontend proxy
npm run build
node scripts/mobile-acceptance-server.mjs --host 127.0.0.1 --port 5173 --backend http://127.0.0.1:8000 --dist dist
```

```bash
# Terminal 3: expose only the frontend proxy through cloudflared
cloudflared tunnel --url http://127.0.0.1:5173
```

Open `https://<cloudflared-host>.trycloudflare.com/link?code=<ONE_TIME_CODE>`. This manual path still supports only `cloudflared`; SSH/ngrok/frp are not supported. Stop all three terminal processes when finished.

## Architecture / CLI Relationship

- **CLI** is the data and capability SSOT. It is built for agents and exposes deterministic writing, search, maintenance, and indexing tools.
- **Host agent** is the intelligence layer. It plans, retrieves, reasons, synthesizes, and chooses its own model/runtime; the GUI/backend only forwards requests to the bridge configured by `LIFE_INDEX_HOST_AGENT_URL`. The public handoff is a versioned protocol, conformance kit, and multiple provider-neutral reference adapters in [docs/HOST_AGENT_HANDOFF.md](docs/HOST_AGENT_HANDOFF.md).
- **GUI** is the experience layer. It presents CLI-backed data, relays AI+ handoff requests, and renders evidence and status.
- **Data stays separate from program code**. The GUI/backend must not directly read or write journals, attachments, indexes, SQLite caches, entity graph files, or user-data directories. Durable data access goes through the CLI contract.

## Design And Contributing

- Design tokens: [design/tokens.json](design/tokens.json)
- Architecture: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)
- GUI/CLI contract: [docs/GUI_CLI_CONTRACT.md](docs/GUI_CLI_CONTRACT.md)
- Host Agent Handoff contract / Conformance Kit: [docs/HOST_AGENT_HANDOFF.md](docs/HOST_AGENT_HANDOFF.md)
- Docs index: [docs/README.md](docs/README.md)

## License

[GNU Affero General Public License v3.0](LICENSE) (`AGPL-3.0-only`).

Plain-language summary: local use, personal journaling, and running Life Index GUI on your own machine are unaffected. If you offer a hosted or networked derivative service based on a modified version, AGPL requires you to publish the corresponding service source and modifications.
