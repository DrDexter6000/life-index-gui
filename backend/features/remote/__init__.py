"""Remote access feature package: unified ``RemoteSession`` authority.

Consolidates the former ``backend/routers/public_link.py``,
``backend/features/public_link/router.py`` and ``backend/public_link_auth.py``
into one cohesive feature slice:

- :mod:`backend.features.remote.session_store` — shared owner-private
  pairing/session authority (SHA-256 digests only on disk).
- :mod:`backend.features.remote.auth` — code exchange + session verification.
- :mod:`backend.features.remote.tunnel` — Cloudflare Quick Tunnel lifecycle.
- :mod:`backend.features.remote.router` — ``/api/public-link/*`` and
  ``/api/v1/remote/*`` local-only control endpoints.

Must never import sibling feature packages; router: ``backend.features.remote.router``.
"""

from __future__ import annotations

from typing import Any


def __getattr__(name: str) -> Any:
    if name == "remote_feature_router":
        from backend.features.remote.router import router as feature_router

        globals()[name] = feature_router
        return feature_router
    raise AttributeError(f"module {__name__!r} has no attribute {name!r}")


__all__ = ["remote_feature_router"]
