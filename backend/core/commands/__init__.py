"""CLI v2.0.0 command builders for the GUI 1.0 backend core layer.

Pure argv/payload construction only — no subprocess calls, no I/O, fully
unit-testable.  Execution lives in :mod:`backend.core.cli_runner`; these
builders produce exactly what that runner consumes.
"""

from __future__ import annotations

from backend.core.commands import (
    brief,
    capture,
    media,
    reader,
    search,
    system,
)
from backend.core.commands.brief import aggregate_daily_counts_args, brief_args
from backend.core.commands.capture import (
    build_fragment_payload,
    fragment_add_base_args,
    journal_delete_args,
    journal_edit_args,
    journal_restore_args,
    journal_write_base_args,
)
from backend.core.commands.media import attachment_inspect_args, attachment_media_args
from backend.core.commands.reader import (
    digest_link_args,
    digest_list_args,
    digest_show_args,
    help_supports_subcommand,
    journal_batch_get_args,
    journal_get_args,
    journal_help_args,
    journal_list_deleted_args,
    journal_list_recent_args,
)
from backend.core.commands.search import (
    index_tree_discover_args,
    index_tree_navigate_args,
    search_compact_args,
)
from backend.core.commands.system import (
    health_args,
    health_data_audit_args,
    index_check_args,
    index_rebuild_args,
    verify_args,
    version_args,
)

__all__ = [
    "brief",
    "capture",
    "media",
    "reader",
    "search",
    "system",
    "version_args",
    "health_args",
    "health_data_audit_args",
    "index_check_args",
    "index_rebuild_args",
    "verify_args",
    "fragment_add_base_args",
    "build_fragment_payload",
    "journal_write_base_args",
    "journal_edit_args",
    "journal_delete_args",
    "journal_restore_args",
    "journal_list_recent_args",
    "journal_list_deleted_args",
    "journal_help_args",
    "help_supports_subcommand",
    "journal_get_args",
    "journal_batch_get_args",
    "digest_list_args",
    "digest_show_args",
    "digest_link_args",
    "attachment_media_args",
    "attachment_inspect_args",
    "search_compact_args",
    "index_tree_discover_args",
    "index_tree_navigate_args",
    "brief_args",
    "aggregate_daily_counts_args",
]
