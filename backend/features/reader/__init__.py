"""Reader feature package — journal/fragment/digest read surfaces for v1.0.

Consumes only ``backend/core`` (CLI builders, runner, contracts, errors) and
``backend/models``. Sibling feature packages (e.g. ``backend/features/media``)
are never imported — the features layer is a flat sibling set, not a stack.
"""

from __future__ import annotations

from backend.features.reader.router import get_cli_runner, router

__all__ = [
    "get_cli_runner",
    "router",
]
