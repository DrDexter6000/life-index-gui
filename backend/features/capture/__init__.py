"""Capture feature package — dual-track write BFF + lossless attachment staging.

Owns the GUI 1.0 capture endpoints (``POST /v1/fragments``, structured
journal ``POST/PUT/confirm``) and the two-stage GUI-owned attachment
staging policy.  Imports only ``backend/core`` + ``backend/models``;
sibling feature packages are never imported.
"""

from backend.features.capture.router import (
    JournalConfirmPayload,
    JournalEditPayload,
    REMOTE_LOCAL_PATH_BLOCKED,
    get_cli_runner,
    router,
)
from backend.features.capture.staging import (
    StagedFile,
    cleanup_staged_files,
    select_cleanable_fragment_paths,
    select_cleanable_journal_paths,
    stage_upload_bytes,
)

__all__ = [
    "JournalConfirmPayload",
    "JournalEditPayload",
    "REMOTE_LOCAL_PATH_BLOCKED",
    "StagedFile",
    "cleanup_staged_files",
    "get_cli_runner",
    "router",
    "select_cleanable_fragment_paths",
    "select_cleanable_journal_paths",
    "stage_upload_bytes",
]
