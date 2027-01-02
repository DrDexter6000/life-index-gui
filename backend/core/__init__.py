"""GUI 1.0 backend core layer — CLI execution, contracts, errors, security.

The single source of truth for:

- :mod:`backend.core.cli_runner` — the only new CLI subprocess executor
  (serialized writes, no kill-on-timeout for writes, UTF-8 no-BOM payload
  files);
- :mod:`backend.core.commands` — pure CLI v2.0.0 argv/payload builders;
- :mod:`backend.core.contracts` — the CLI schema-version registry and
  additive-safe validation helpers;
- :mod:`backend.core.errors` — CLI v2.0.0 error-code → HTTP mapping
  (``zero_commit`` / ``retryable`` semantics);
- :mod:`backend.core.handshake` — reader-first CLI compatibility handshake;
- :mod:`backend.core.host_paths` — the single host-path grammar and redaction;
- :mod:`backend.core.security` — channel-isolated security guards;
- :mod:`backend.core.tunnel_launcher` — allowlisted remote-channel helpers.

``host_agent_contracts`` (handoff wire models) lives alongside but is owned
by the existing host-agent relay and is not re-exported here.
"""

from __future__ import annotations

from backend.core.commands import (
    aggregate_daily_counts_args,
    attachment_inspect_args,
    attachment_media_args,
    brief_args,
    build_fragment_payload,
    digest_link_args,
    digest_list_args,
    digest_show_args,
    fragment_add_base_args,
    health_args,
    health_data_audit_args,
    help_supports_subcommand,
    index_check_args,
    index_rebuild_args,
    index_tree_discover_args,
    index_tree_navigate_args,
    journal_batch_get_args,
    journal_delete_args,
    journal_edit_args,
    journal_get_args,
    journal_help_args,
    journal_list_deleted_args,
    journal_list_recent_args,
    journal_restore_args,
    journal_write_base_args,
    search_compact_args,
    verify_args,
    version_args,
)
from backend.core.contracts import (
    MIN_CLI_REPO_VERSION,
    SCHEMA_AGGREGATE,
    SCHEMA_ATTACHMENT_INSPECT,
    SCHEMA_ATTACHMENT_INSPECT_BATCH,
    SCHEMA_ATTACHMENT_LEGACY,
    SCHEMA_ATTACHMENT_MEDIA,
    SCHEMA_BRIEF,
    SCHEMA_DIGEST,
    SCHEMA_HEALTH,
    SCHEMA_INDEX_TREE,
    SCHEMA_JOURNAL,
    BacklinkState,
    EntryKind,
    classify_backlinks,
    is_version_at_least,
    parse_semver,
    require_schema_version,
)
from backend.core.errors import (
    CLI_FALLBACK_ERROR,
    CLI_ERROR_TABLE,
    CLIError,
    MappedError,
    extract_cli_error_envelope,
    map_cli_error,
)
from backend.core.cli_runner import (
    CLIRunner,
    redact_args_for_log,
    write_utf8_no_bom_tempfile,
)
from backend.core.handshake import run_handshake
from backend.core.presentation import (
    canonical_archive_key,
    is_host_absolute_path,
    normalize_journal_rel_path,
    redact_entry_payload,
    scrub_host_paths,
)
from backend.core.security import (
    RoutePosture,
    apply_router_posture,
    contains_local_host_path,
    get_route_posture,
    is_loopback_host,
    is_loopback_origin,
    is_remote_ai_disabled,
    is_remote_listener_mode,
    resolve_route_posture,
    route_posture,
)
from backend.core.tunnel_launcher import (
    detect_tailscale_serve_https_url,
    generate_pairing_qr_data_url,
    validate_custom_https_origin,
)

__all__ = [
    # contracts
    "MIN_CLI_REPO_VERSION",
    "SCHEMA_HEALTH",
    "SCHEMA_JOURNAL",
    "SCHEMA_DIGEST",
    "SCHEMA_BRIEF",
    "SCHEMA_ATTACHMENT_MEDIA",
    "SCHEMA_ATTACHMENT_INSPECT",
    "SCHEMA_ATTACHMENT_INSPECT_BATCH",
    "SCHEMA_ATTACHMENT_LEGACY",
    "SCHEMA_AGGREGATE",
    "SCHEMA_INDEX_TREE",
    "EntryKind",
    "BacklinkState",
    "parse_semver",
    "is_version_at_least",
    "require_schema_version",
    "classify_backlinks",
    # errors
    "CLIError",
    "MappedError",
    "CLI_ERROR_TABLE",
    "CLI_FALLBACK_ERROR",
    "extract_cli_error_envelope",
    "map_cli_error",
    # runner
    "CLIRunner",
    "redact_args_for_log",
    "write_utf8_no_bom_tempfile",
    # handshake
    "run_handshake",
    # presentation & path helpers
    "canonical_archive_key",
    "is_host_absolute_path",
    "normalize_journal_rel_path",
    "redact_entry_payload",
    "scrub_host_paths",
    # command builders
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
    # security guards
    "RoutePosture",
    "route_posture",
    "apply_router_posture",
    "get_route_posture",
    "resolve_route_posture",
    "is_remote_listener_mode",
    "is_remote_ai_disabled",
    "is_loopback_host",
    "is_loopback_origin",
    "contains_local_host_path",
    # remote-channel helpers
    "detect_tailscale_serve_https_url",
    "validate_custom_https_origin",
    "generate_pairing_qr_data_url",
]
