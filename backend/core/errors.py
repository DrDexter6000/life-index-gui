"""CLI v2.0.0 and attachment-media error mapping for the GUI 1.0 core layer.

Translates ``life-index`` CLI failures (structured JSON error envelopes on
stdout/stderr, exit codes, or local spawn problems) into a closed table of
``MappedError`` records with an HTTP status, a user-facing message, a
retryable flag, and a ``zero_commit`` flag.

``zero_commit=True`` means the CLI guarantees it performed **no disk
mutation** on that failure path, so retrying the exact same command is safe
once the caller fixes the cause (or, for retryable codes, immediately).
``zero_commit=False`` failures may have partially mutated the journal store
— blind retries are forbidden there.

The mapping never passes raw CLI stderr, host paths, or tracebacks through
to the user-facing ``message``; recovery facts ride in ``details``.
"""

from __future__ import annotations

import json
from dataclasses import dataclass
from typing import Any


@dataclass(frozen=True)
class MappedError:
    """Closed-set projection of one CLI failure mode."""

    code: str
    http_status: int
    message: str
    retryable: bool
    #: True ONLY when the CLI guarantees zero disk mutation on this failure,
    #: which makes a fixed-cause retry safe.
    zero_commit: bool


class CLIError(Exception):
    """Raised when a ``life-index`` CLI subprocess fails or misbehaves."""

    def __init__(
        self,
        returncode: int,
        stderr: str,
        stdout: str = "",
        *,
        code: str | None = None,
        details: dict[str, Any] | None = None,
    ):
        self.returncode = returncode
        self.stderr = stderr
        self.stdout = stdout
        self.code = code
        self.details = details
        label = code or "unknown"
        super().__init__(f"CLI exited with code {returncode} [{label}]: {stderr[:200]}")

# ── Error table: every CLI v2.0.0 code the GUI understands ────────────────

CLI_ERROR_TABLE: dict[str, MappedError] = {
    # journal / digest / fragment write & edit surfaces
    "E0001": MappedError(
        "E0001", 400, "提交的内容未通过校验，请检查字段后重试",
        retryable=False, zero_commit=True,
    ),
    "E0005": MappedError(
        "E0005", 503, "日志库正被占用，请稍后重试",
        retryable=True, zero_commit=True,
    ),
    "LOCK_TIMEOUT": MappedError(
        "LOCK_TIMEOUT", 503, "索引正在被其他任务占用，请稍后重试",
        retryable=True, zero_commit=True,
    ),
    "E0100": MappedError(
        "E0100", 400, "提交的数据文件不存在，请重试一次",
        retryable=False, zero_commit=True,
    ),
    "E0200": MappedError(
        "E0200", 500, "写入日志时磁盘操作失败，请检查磁盘空间与权限",
        retryable=False, zero_commit=False,
    ),
    "E0203": MappedError(
        "E0203", 400, "日志内容为空，请写点内容再保存",
        retryable=False, zero_commit=True,
    ),
    "E0204": MappedError(
        "E0204", 400, "日期格式不正确，请检查后重试",
        retryable=False, zero_commit=True,
    ),
    "E0205": MappedError(
        "E0205", 422, "附件导入失败，请检查附件文件后重试",
        retryable=False, zero_commit=False,
    ),
    "E0206": MappedError(
        "E0206", 409, "该消息已保存过且内容不同，请修改后再提交",
        retryable=False, zero_commit=True,
    ),
    # E0207 is retryable ONLY after the caller inspects
    # CLIError.details["leftover_attachments"] (attachments already archived
    # by the interrupted create) and drops them from the retried write.
    "E0207": MappedError(
        "E0207", 409, "条目已存在（仅创建模式），请先查看已有条目",
        retryable=True, zero_commit=True,
    ),
    "E0505": MappedError(
        "E0505", 409, "碎片原话不可修改，仅支持编辑 location / date / links（补记请另发碎片）",
        retryable=False, zero_commit=True,
    ),
    "E0903": MappedError(
        "E0903", 409, "合集已被他人更新，请刷新后重试",
        retryable=False, zero_commit=True,
    ),
    "E0906": MappedError(
        "E0906", 404, "这一天还没有生成摘要",
        retryable=False, zero_commit=True,
    ),
    "JOURNAL_NOT_FOUND": MappedError(
        "JOURNAL_NOT_FOUND", 404, "未找到这篇日志，可能已被移动或删除",
        retryable=False, zero_commit=True,
    ),
    "JOURNAL_KIND_UNSUPPORTED": MappedError(
        "JOURNAL_KIND_UNSUPPORTED", 400, "整理稿不支持在此删除或恢复",
        retryable=False, zero_commit=True,
    ),
    "JOURNAL_CONTENT_CHANGED": MappedError(
        "JOURNAL_CONTENT_CHANGED", 409, "这篇记录在预览后已发生变化，尚未删除，请重新预览确认",
        retryable=False, zero_commit=True,
    ),
    "JOURNAL_ALREADY_DELETED": MappedError(
        "JOURNAL_ALREADY_DELETED", 409, "这篇记录此前已移入已删除列表",
        retryable=False, zero_commit=True,
    ),
    "JOURNAL_FILE_BUSY": MappedError(
        "JOURNAL_FILE_BUSY", 503, "文件正被其他程序占用，条目未被移动，请稍后重试",
        retryable=True, zero_commit=True,
    ),
    "JOURNAL_LOCK_TIMEOUT": MappedError(
        "JOURNAL_LOCK_TIMEOUT", 503, "另一项写入正在进行，条目未被移动，请稍后重试",
        retryable=True, zero_commit=True,
    ),
    "JOURNAL_ARGUMENT_INVALID": MappedError(
        "JOURNAL_ARGUMENT_INVALID", 400, "请求参数无效，请检查后重试",
        retryable=False, zero_commit=True,
    ),
    "JOURNAL_NOT_DELETED": MappedError(
        "JOURNAL_NOT_DELETED", 409, "这篇记录已经在原处，无需恢复",
        retryable=False, zero_commit=True,
    ),
    "JOURNAL_RESTORE_TARGET_EXISTS": MappedError(
        "JOURNAL_RESTORE_TARGET_EXISTS", 409, "目标位置已存在内容不同的文件，未执行恢复",
        retryable=False, zero_commit=True,
    ),
    "JOURNAL_DELETE_FAILED": MappedError(
        "JOURNAL_DELETE_FAILED", 500, "删除未能完成，请刷新确认条目当前状态后再重试",
        retryable=False, zero_commit=False,
    ),
    "JOURNAL_RESTORE_FAILED": MappedError(
        "JOURNAL_RESTORE_FAILED", 500, "恢复未能完成，请刷新确认条目当前状态后再重试",
        retryable=False, zero_commit=False,
    ),
    "E0905": MappedError(
        "E0905", 422, "目标文件不是可读的合集，请检查后重试",
        retryable=False, zero_commit=True,
    ),
    # path / media surfaces (read-only attachment contracts)
    "JOURNAL_PATH_INVALID": MappedError(
        "JOURNAL_PATH_INVALID", 400, "日志路径无效，请刷新后重试",
        retryable=False, zero_commit=True,
    ),
    "ATTACHMENT_PATH_INVALID": MappedError(
        "ATTACHMENT_PATH_INVALID", 400, "附件路径无效，请刷新后重试",
        retryable=False, zero_commit=True,
    ),
    "ATTACHMENT_NOT_FOUND": MappedError(
        "ATTACHMENT_NOT_FOUND", 404, "未找到该附件，可能已被移动或删除",
        retryable=False, zero_commit=True,
    ),
    "ATTACHMENT_NOT_FILE": MappedError(
        "ATTACHMENT_NOT_FILE", 400, "该附件路径不是文件，无法打开",
        retryable=False, zero_commit=True,
    ),
    "ATTACHMENT_MEDIA_INVALID": MappedError(
        "ATTACHMENT_MEDIA_INVALID", 400, "附件参数无效，请刷新后重试",
        retryable=False, zero_commit=True,
    ),
    "ATTACHMENT_RANGE_INVALID": MappedError(
        "ATTACHMENT_RANGE_INVALID", 416, "请求的文件范围无效，请刷新后重试",
        retryable=False, zero_commit=True,
    ),
    "ATTACHMENT_UNSUPPORTED_MEDIA": MappedError(
        "ATTACHMENT_UNSUPPORTED_MEDIA", 415, "暂不支持预览这种文件类型",
        retryable=False, zero_commit=True,
    ),
    "ATTACHMENT_DECODE_FAILED": MappedError(
        "ATTACHMENT_DECODE_FAILED", 422,
        "预览生成失败：文件可能损坏，或宿主机缺少 HEIC 解码依赖 pillow-heif",
        retryable=False, zero_commit=True,
    ),
    # local runner failure modes (raised by cli_runner, not the CLI itself)
    "CLI_TIMEOUT": MappedError(
        "CLI_TIMEOUT", 504, "命令执行超时，请稍后重试",
        retryable=False, zero_commit=False,
    ),
    "CLI_UNAVAILABLE": MappedError(
        "CLI_UNAVAILABLE", 503, "Life Index CLI 暂不可用，请确认安装后重试",
        retryable=True, zero_commit=True,
    ),
    "CLI_VERSION_UNSUPPORTED": MappedError(
        "CLI_VERSION_UNSUPPORTED", 503, "Life Index CLI 版本过低，请先升级 CLI 后重试",
        retryable=False, zero_commit=True,
    ),
    "CLI_VERSION_INVALID": MappedError(
        "CLI_VERSION_INVALID", 503, "无法识别 Life Index CLI 版本，请确认安装后重试",
        retryable=False, zero_commit=True,
    ),
}

#: Fallback for CLI failures with no usable structured envelope. The raw
#: stderr / host paths / tracebacks are never surfaced to users.
CLI_FALLBACK_ERROR = MappedError(
    "CLI_ERROR", 502, "命令执行失败，请稍后重试",
    retryable=False, zero_commit=False,
)

_NEGATIVE_MARKER_KEYS = ("success", "ok")


def extract_cli_error_envelope(
    stdout: str,
    stderr: str,
) -> tuple[str | None, str | None, dict[str, Any] | None]:
    """Extract ``(code, message, details)`` from a structured CLI error envelope.

    Scans stdout first (the v2 CLI prints its JSON envelopes there, even on
    non-zero exit), then stderr.  A channel only counts when it parses as a
    JSON object explicitly marked negative (``{"success": false, ...}`` or
    ``{"ok": false, ...}``) with a non-empty string ``error.code``.
    ``message``/``details`` are returned only when present with the right
    type.  Returns ``(None, None, None)`` when neither channel carries a
    usable envelope — the caller then falls back to :data:`CLI_FALLBACK_ERROR`.
    """
    for channel in (stdout, stderr):
        code, message, details = _extract_from_channel(channel)
        if code is not None:
            return code, message, details
    return None, None, None


def _extract_from_channel(
    channel: str | None,
) -> tuple[str | None, str | None, dict[str, Any] | None]:
    if not channel:
        return None, None, None
    try:
        payload = json.loads(channel)
    except (TypeError, ValueError):
        return None, None, None
    if not isinstance(payload, dict):
        return None, None, None
    # Explicitly negative envelope: at least one of success/ok is False.
    # A *missing* key is not negative (e.g. {"success": false} without "ok").
    if not any(payload.get(key) is False for key in _NEGATIVE_MARKER_KEYS):
        return None, None, None
    error = payload.get("error")
    if not isinstance(error, dict):
        return None, None, None
    code = error.get("code")
    if not isinstance(code, str) or not code.strip():
        return None, None, None
    message = error.get("message")
    details = error.get("details")
    return (
        code,
        message if isinstance(message, str) and message.strip() else None,
        details if isinstance(details, dict) else None,
    )


def map_cli_error(exc: CLIError) -> MappedError:
    """Map a :class:`CLIError` onto the closed :class:`MappedError` table.

    The structured envelope (if any) wins; unknown codes and envelope-less
    failures fall back to :data:`CLI_FALLBACK_ERROR` with a generic message
    that carries no raw host paths or tracebacks.  ``details`` recovery facts
    from the CLI (e.g. ``leftover_attachments`` for ``E0207``) ride through
    on the exception, not in the mapped message.
    """
    code, _message, _details = extract_cli_error_envelope(exc.stdout, exc.stderr)
    effective_code = code or exc.code
    if effective_code and effective_code in CLI_ERROR_TABLE:
        return CLI_ERROR_TABLE[effective_code]
    return CLI_FALLBACK_ERROR


__all__ = [
    "CLIError",
    "MappedError",
    "CLI_ERROR_TABLE",
    "CLI_FALLBACK_ERROR",
    "extract_cli_error_envelope",
    "map_cli_error",
]
