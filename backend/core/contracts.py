"""CLI v2.1.0 schema-version registry and additive-safe validation helpers.

Single source of truth for every ``schema_version`` string the GUI 1.0
backend accepts from the ``life-index`` CLI, plus the small pure helpers
(semver parsing, version floor comparison, schema checks, backlink
classification) shared by the CLI-facing modules.

All helpers are additive-safe: unknown fields in CLI payloads are never
rejected, only the fields the contract actually pins are validated.
"""

from __future__ import annotations

import re
from typing import Any, Literal

MIN_CLI_REPO_VERSION = "2.1.0"

SCHEMA_HEALTH = "m16.health.v0"
SCHEMA_JOURNAL = "m16.journal.v1"
#: The read-only ``journal get`` CLI envelope (host-agent evidence reads);
#: writes use the newer :data:`SCHEMA_JOURNAL`.
SCHEMA_JOURNAL_GET = "m16.journal.v0"
SCHEMA_DIGEST = "m16.digest.v1"
SCHEMA_BRIEF = "brief.v1"
SCHEMA_ATTACHMENT_MEDIA = "m17.attachment-media.v1"
SCHEMA_ATTACHMENT_INSPECT = "m18.attachment-inspect.v1"
SCHEMA_ATTACHMENT_INSPECT_BATCH = "m18.attachment-inspect-batch.v1"
SCHEMA_ATTACHMENT_LEGACY = "m16.attachment.v0"
SCHEMA_AGGREGATE = "m16.aggregate.v0"
SCHEMA_INDEX_TREE = "m31.index_tree.v1"

EntryKind = Literal["fragment", "journal", "digest", "derived_index"]

BacklinkState = Literal["index_missing", "empty", "linked"]

_SEMVER_PATTERN = re.compile(
    r"^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z][0-9A-Za-z.-]*))?"
    r"(?:\+([0-9A-Za-z][0-9A-Za-z.-]*))?$"
)

_INDEX_STATUS_UNAVAILABLE = frozenset({"missing", "unavailable"})


def parse_semver(version: str) -> tuple[int, int, int] | None:
    """Parse an ``X.Y.Z`` semantic version into its numeric triple.

    Tolerates an optional leading ``v`` prefix and optional
    ``-prerelease`` / ``+build`` suffixes (``v2.1.0-rc.1+build.5``).  Returns
    ``None`` for anything that is not a clean ``X.Y.Z`` core version — most
    importantly for two-part strings such as ``"2.0"`` (an
    ``onboarding_schema_version``), which must never be mistaken for a
    product version.
    """
    if not isinstance(version, str):
        return None
    match = _SEMVER_PATTERN.fullmatch(version.strip())
    if match is None:
        return None
    major, minor, patch = (int(part) for part in match.group(1, 2, 3))
    return (major, minor, patch)


def is_version_at_least(
    version: str | None,
    minimum: str = MIN_CLI_REPO_VERSION,
) -> bool:
    """Return True iff *version* parses as semver and is >= *minimum*.

    A ``None`` or unparseable version fails closed (False) — the GUI never
    treats an unknown CLI version as compatible.
    """
    actual = parse_semver(version) if version is not None else None
    floor = parse_semver(minimum)
    if actual is None or floor is None:
        return False
    return actual >= floor


def require_schema_version(payload: object, expected: str) -> dict[str, Any]:
    """Validate a CLI payload's ``schema_version`` additively.

    Returns the payload unchanged (as a ``dict``) when it is a dict carrying
    exactly the *expected* ``schema_version``; any additional unknown fields
    are tolerated and passed through untouched.  Raises ``ValueError`` when
    the payload is not a dict or carries a different schema version — the
    GUI never guesses across schema generations.
    """
    if not isinstance(payload, dict):
        raise ValueError(
            f"CLI payload must be a JSON object, got {type(payload).__name__}"
        )
    actual = payload.get("schema_version")
    if actual != expected:
        raise ValueError(
            f"CLI payload schema_version mismatch: expected {expected!r}, "
            f"got {actual!r}"
        )
    return payload


def classify_backlinks(
    backlinked_by: object,
    relation_index_status: str | None,
) -> BacklinkState:
    """Classify the backlink state of an entry for GUI presentation.

    - ``relation_index_status`` ``"missing"``/``"unavailable"`` (or a ``None``
      ``backlinked_by``) means the relation index could not answer — the
      state is ``"index_missing"`` and the GUI must present "unknown", never
      "no backlinks".
    - An empty list means the index answered and found nothing (``"empty"``).
    - A non-empty list means at least one backlink exists (``"linked"``).
    - Anything else (wrong JSON shape, scalar, dict…) fails closed to
      ``"index_missing"``: a malformed answer is never fabricated into an
      authoritative "empty".
    """
    if relation_index_status is not None and str(relation_index_status) in _INDEX_STATUS_UNAVAILABLE:
        return "index_missing"
    if backlinked_by is None:
        return "index_missing"
    if isinstance(backlinked_by, list):
        if len(backlinked_by) == 0:
            return "empty"
        return "linked"
    return "index_missing"
