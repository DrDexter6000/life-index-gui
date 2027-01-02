/**
 * Frontend error message mapping — translates backend error codes
 * to user-friendly localized messages (zh / en).
 *
 * No traceback, no raw CLI error text, no stack traces leaking.
 */

const ERROR_MESSAGES_ZH: Record<string, string> = {
  // Client errors
  NOT_FOUND: '未找到这篇日志',
  VALIDATION_ERROR: '信息不完整，请检查后重试',
  PERMISSION_DENIED: '没有权限执行此操作',
  ORIGIN_NOT_ALLOWED: '当前访问来源未被本机后端允许（请通过本机地址、已授权来源或远程配对访问）',
  HOST_NOT_ALLOWED: '当前主机头未被本机后端允许',
  PUBLIC_LINK_AUTH_REQUIRED: '远程访问会话已失效，请重新扫码配对',
  PUBLIC_LINK_AUTH_BLOCKED: '远程访问模式下不可修改主机配置',
  HOST_AGENT_CHANGED: 'Host Agent 地址已变更，请刷新后重试',
  REMOTE_CHANNEL_AI_DISABLED: '当前远程通道已关闭 AI+ 能力',

  // CLI/Backend errors
  CLI_ERROR: '遇到了一点小插曲，请稍后再试',
  CLI_TIMEOUT: '连接超时，请稍后重试',
  CLI_UNAVAILABLE: '本机 Life Index CLI 暂不可用，请确认已安装并在 PATH 中',
  CLI_VERSION_UNSUPPORTED: 'Life Index CLI 版本过低，请先升级至 2.1.0 或更高版本',
  CLI_CONTRACT_ERROR: '数据契约版本不匹配，请检查版本或稍后重试',
  INVALID_CLI_PAYLOAD: '返回的数据格式异常，请稍后重试',
  WRITE_ERROR: '保存失败，请重试',
  EDIT_ERROR: '编辑保存时遇到了问题，请重试',
  LIST_ERROR: '加载日志列表时遇到了问题',
  READ_ERROR: '读取日志时遇到了问题',
  SEARCH_ERROR: '搜索时遇到了问题',

  // CLI v2.0.0 domain conflict & guard codes
  E0206: '这条碎片编号已存在不同正文内容，请选择作为新碎片提交或查看原碎片',
  E0504: '修改地点时请一并填写对应的天气信息',
  E0505: '碎片原话与批注不可改写；仅支持编辑日期、地点、链接与增删附件',
  EDIT_CONFLICT: '这篇日志刚在别处被修改过，为避免覆盖，本次没有保存。你的改动仍在这里：请先复制要保留的内容，再点“取消”查看最新版本',
  JOURNAL_NOT_FOUND: '未找到这篇日志，可能已被移动或删除',
  JOURNAL_KIND_UNSUPPORTED: '整理稿不支持在此删除或恢复',
  JOURNAL_CONTENT_CHANGED: '这篇记录在预览后发生了变化，尚未删除，请重新盘点影响后再确认',
  JOURNAL_ALREADY_DELETED: '这篇记录此前已移入已删除列表',
  JOURNAL_FILE_BUSY: '文件正被其他程序占用，条目未被移动，请稍后重试',
  JOURNAL_LOCK_TIMEOUT: '另一项写入正在进行，条目未被移动，请稍后重试',
  JOURNAL_ARGUMENT_INVALID: '请求参数无效，请刷新后重试',
  JOURNAL_NOT_DELETED: '这篇记录已经在原处，无需恢复',
  JOURNAL_RESTORE_TARGET_EXISTS: '目标位置已有内容不同的文件，为避免覆盖未执行恢复',
  JOURNAL_DELETE_FAILED: '删除未能完成，请刷新确认条目当前状态后再重试',
  JOURNAL_RESTORE_FAILED: '恢复未能完成，请刷新确认条目当前状态后再重试',
  E0906: '这一天还没有生成摘要',
  E0903: '摘要已被其他操作更新，请先刷新最新版本后再重试',
  REMOTE_LOCAL_PATH_BLOCKED: '远程访问模式下不可直接引用主机本地路径，请改用碎片采集或直接上传附件',
  ATTACHMENT_NOT_FOUND: '未找到该附件文件',
  ATTACHMENT_DECODE_FAILED: '该图片格式解码失败，请尝试查看或下载原图',

  // Data Doctor repair contract (M33) — GUI/backend codes and CLI fallbacks
  AUDIT_FAILED: '审计数据加载失败',
  CONFIRMATION_REQUIRED: '请先确认修复操作',
  DRY_RUN_PROOF_REQUIRED: '需要先完成一次成功的演练，才能执行修复',
  REPAIR_PLAN_FAILED: '无法生成修复计划，请重试',
  DRY_RUN_FAILED: '演练没有成功完成，请重新演练',
  DRY_RUN_UNVERIFIED: '演练结果缺少成功证明，请重新演练',
  REPAIR_APPLY_FAILED: '修复没有执行成功，请重新演练后再试',
  REPAIR_NOT_APPLIED: '修复没有执行成功，请重新演练后再试',
  POST_CHECK_FAILED: '无法获取最新的审计结果，无法确认问题是否已解决',
  // CLI m33 codes: plan for an unknown issue / repair target unknown / repair not completed
  E0601: '这个问题已不存在或无法识别，请刷新审计结果后重试',
  E0701: '要修复的问题已不存在或无法识别，请刷新审计结果后重新演练',
  E0702: '修复未能完成，目标可能正被占用，请稍后重新演练',
  // Adapter fallbacks: the CLI produced no usable result for this step
  'maintenance-audit-unavailable': '无法获取审计结果，请稍后重试',
  'maintenance-plan-unavailable': '无法获取修复计划，请稍后重试',
  'maintenance-repair-dry-run-unavailable': '演练没有完成，请稍后重新演练',
  'maintenance-repair-apply-unavailable': '无法确认修复是否执行，请刷新审计结果后再试',

  // External service
  GEOCODE_ERROR: '暂时无法获取位置，请手动输入',

  // Schema / response errors
  SCHEMA_ERROR: '遇到了一点小插曲，请稍后再试',
  MALFORMED_RESPONSE: '遇到了一点小插曲，请稍后再试',

  // Transport & HTTP errors: genuine network failures reject fetch (no HTTP status);
  // HTTP_ERROR / SERVER_ERROR mean the server or gateway actually responded.
  NETWORK_ERROR: '网络连接失败，请稍后重试',
  HTTP_ERROR: '请求未被接受，请稍后重试',

  // Server-side errors — the network is fine, the server responded with an
  // error. Must not be mislabeled as a network failure.
  SERVER_ERROR: '服务暂时出错了，请稍后重试',
  INTERNAL_ERROR: '服务暂时出错了，请稍后重试',

  // Catch-all
  UNKNOWN_ERROR: '遇到了一点小插曲，请稍后再试',
};

const ERROR_MESSAGES_EN: Record<string, string> = {
  NOT_FOUND: 'This entry could not be found.',
  VALIDATION_ERROR: 'Some required details are missing. Please check and try again.',
  PERMISSION_DENIED: 'You do not have permission to perform this action.',
  ORIGIN_NOT_ALLOWED: 'This origin is not permitted by the local backend. Use a local address, authorized origin, or remote pairing link.',
  HOST_NOT_ALLOWED: 'This host header is not permitted by the local backend.',
  PUBLIC_LINK_AUTH_REQUIRED: 'Remote access session expired. Please scan to pair again.',
  PUBLIC_LINK_AUTH_BLOCKED: 'Host configuration cannot be modified in remote access mode.',
  HOST_AGENT_CHANGED: 'Host Agent address changed. Refresh and try again.',
  REMOTE_CHANNEL_AI_DISABLED: 'AI+ is disabled on this remote access channel.',

  CLI_ERROR: 'Something went wrong. Please try again in a moment.',
  CLI_TIMEOUT: 'The request timed out. Please try again.',
  CLI_UNAVAILABLE: 'Local Life Index CLI is unavailable. Please ensure it is installed and on PATH.',
  CLI_VERSION_UNSUPPORTED: 'Life Index CLI version is too old. Please upgrade to 2.1.0 or newer.',
  CLI_CONTRACT_ERROR: 'Data contract version mismatch. Please check versions or try again.',
  INVALID_CLI_PAYLOAD: 'Unexpected data format returned. Please try again.',
  WRITE_ERROR: 'Could not save this entry. Please try again.',
  EDIT_ERROR: 'Could not save your edits. Please try again.',
  LIST_ERROR: 'Could not load entries. Please try again.',
  READ_ERROR: 'Could not open this entry. Please try again.',
  SEARCH_ERROR: 'Search encountered an issue. Please try again.',

  E0206: 'A fragment with this ID already exists with different text. Submit as a new fragment or open the existing one.',
  E0504: 'Please provide matching weather information when changing the location.',
  E0505: 'Saved fragment body and notes are immutable; only date, location, links, and incremental attachments can be edited.',
  EDIT_CONFLICT: 'This entry was just changed elsewhere, so nothing was saved over it. Your edits are still here: copy what you want to keep, then choose Cancel to see the latest version.',
  JOURNAL_NOT_FOUND: 'This entry could not be found. It may have been moved or deleted.',
  JOURNAL_KIND_UNSUPPORTED: 'Digests cannot be deleted or restored here.',
  JOURNAL_CONTENT_CHANGED: 'This entry changed after the preview, so nothing was deleted. Re-check the latest version before confirming.',
  JOURNAL_ALREADY_DELETED: 'This entry is already in Deleted Entries.',
  JOURNAL_FILE_BUSY: 'The file is busy in another app. Nothing was moved; try again shortly.',
  JOURNAL_LOCK_TIMEOUT: 'Another write is in progress. Nothing was moved; try again shortly.',
  JOURNAL_ARGUMENT_INVALID: 'The request parameters were invalid. Refresh and try again.',
  JOURNAL_NOT_DELETED: 'This entry is already back in place.',
  JOURNAL_RESTORE_TARGET_EXISTS: 'A different file already exists at the target path, so nothing was overwritten.',
  JOURNAL_DELETE_FAILED: 'Could not finish moving this entry. Refresh to check its current state before retrying.',
  JOURNAL_RESTORE_FAILED: 'Could not finish restoring this entry. Refresh to check its current state before retrying.',
  E0906: 'There is no digest for this day yet.',
  E0903: 'This digest was updated elsewhere. Reload the latest version and try again.',
  REMOTE_LOCAL_PATH_BLOCKED: 'Local host paths cannot be referenced in remote mode. Upload attachments directly instead.',
  ATTACHMENT_NOT_FOUND: 'Attachment file could not be found.',
  ATTACHMENT_DECODE_FAILED: 'Could not decode this image preview. Try viewing or downloading the original file.',

  // Data Doctor repair contract (M33) — GUI/backend codes and CLI fallbacks
  AUDIT_FAILED: 'Audit data could not be loaded.',
  CONFIRMATION_REQUIRED: 'Confirm the repair before applying it.',
  DRY_RUN_PROOF_REQUIRED: 'A successful dry-run is required before applying this repair.',
  REPAIR_PLAN_FAILED: 'The repair plan could not be generated. Try again.',
  DRY_RUN_FAILED: 'The dry-run did not complete successfully. Run it again.',
  DRY_RUN_UNVERIFIED: 'The dry-run result is missing a success proof. Run it again.',
  REPAIR_APPLY_FAILED: 'The repair did not complete. Re-run the dry-run and try again.',
  REPAIR_NOT_APPLIED: 'The repair was not applied. Re-run the dry-run and try again.',
  POST_CHECK_FAILED: 'The latest audit result could not be obtained, so the issue cannot be confirmed as resolved.',
  // CLI m33 codes: plan for an unknown issue / repair target unknown / repair not completed
  E0601: 'This issue no longer exists or could not be recognized. Refresh the audit and try again.',
  E0701: 'The issue to repair no longer exists or could not be recognized. Refresh the audit and run the dry-run again.',
  E0702: 'The repair could not be completed; the target may be busy. Run the dry-run again later.',
  // Adapter fallbacks: the CLI produced no usable result for this step
  'maintenance-audit-unavailable': 'The audit result could not be obtained. Try again later.',
  'maintenance-plan-unavailable': 'The repair plan could not be obtained. Try again later.',
  'maintenance-repair-dry-run-unavailable': 'The dry-run did not complete. Run it again later.',
  'maintenance-repair-apply-unavailable': 'It could not be confirmed whether the repair ran. Refresh the audit before retrying.',

  GEOCODE_ERROR: 'Could not detect location automatically. Please enter it manually.',
  SCHEMA_ERROR: 'Something went wrong. Please try again in a moment.',
  MALFORMED_RESPONSE: 'Something went wrong. Please try again in a moment.',
  NETWORK_ERROR: 'Network connection failed. Please try again.',
  HTTP_ERROR: 'The request was not accepted. Please try again.',
  SERVER_ERROR: 'The service hit a temporary error. Please try again.',
  INTERNAL_ERROR: 'The service hit a temporary error. Please try again.',
  UNKNOWN_ERROR: 'Something went wrong. Please try again in a moment.',
};

function resolveLang(lang?: 'zh' | 'en'): 'zh' | 'en' {
  return lang === 'en' ? 'en' : 'zh';
}

/**
 * Look a code up in a message table without ever reaching the prototype chain.
 * `table[code]` alone would return a function for `constructor`, `toString` or
 * `__proto__`; `Object.hasOwn` restricts the lookup to the table's own keys.
 */
function lookupMessage(
  table: Record<string, string>,
  code: string | undefined,
): string | undefined {
  return code && Object.hasOwn(table, code) ? table[code] : undefined;
}

/**
 * Get a user-friendly error message from a backend error code.
 * Falls back to the generic catch-all for unknown codes.
 */
export function getUserMessage(code: string, lang?: 'zh' | 'en'): string {
  const table = resolveLang(lang) === 'en' ? ERROR_MESSAGES_EN : ERROR_MESSAGES_ZH;
  return lookupMessage(table, code) ?? table.UNKNOWN_ERROR;
}

/**
 * Get a user-friendly error message from an ApiClientError.
 */
export function getErrorMessage(error: { code?: string; message?: string }, lang?: 'zh' | 'en'): string {
  const table = resolveLang(lang) === 'en' ? ERROR_MESSAGES_EN : ERROR_MESSAGES_ZH;
  // Don't expose raw error messages — they might contain technical details
  return lookupMessage(table, error.code) ?? table.UNKNOWN_ERROR;
}

export interface StructuredError {
  /** Stable machine code: backend envelope code, CLI error code, or a GUI fallback code. */
  code: string;
  /** Message carried by the CLI contract / backend envelope; empty when none was given. */
  message: string;
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

/**
 * Normalize a CLI / adapter / backend error into `{ code, message }`.
 *
 * Maintenance payloads carry `error` as `null`, a plain string (adapter
 * fallback such as "maintenance-repair-dry-run-unavailable", used as the
 * code), or a structured `{ code, message }`. An ApiClientError-like object
 * (has a string `code`) is accepted as-is. Only `null`, `undefined` and an
 * empty / whitespace string mean "no error" — this mirrors the backend's
 * strict `error is None`. Any other object that carries no usable code
 * (`{}`, `[]`, a plain `Error`, a dict with only a non-string code) is an
 * *opaque error* under *fallbackCode*, never "no error": a non-null error
 * value is always treated as a failure. A plain `Error.message` is never
 * surfaced.
 */
export function toStructuredError(error: unknown, fallbackCode: string): StructuredError | null {
  if (error === null || error === undefined) {
    return null;
  }
  if (typeof error === 'string') {
    return isNonEmptyString(error) ? { code: error, message: '' } : null;
  }
  if (typeof error !== 'object') {
    return { code: fallbackCode, message: '' };
  }
  const { code, message } = error as { code?: unknown; message?: unknown };
  if (isNonEmptyString(code)) {
    return { code, message: typeof message === 'string' ? message : '' };
  }
  // An array, an empty object, an Error instance or a dict without a string
  // code: opaque. Only a dict-provided message is kept; Error.message is not.
  if (error instanceof Error || Array.isArray(error)) {
    return { code: fallbackCode, message: '' };
  }
  return { code: fallbackCode, message: typeof message === 'string' ? message : '' };
}

/**
 * User-facing text for a structured repair error. A known code gets its
 * localized message; an unknown code gets the generic catch-all. The raw
 * `message` carried by the CLI / backend envelope is never rendered — it may
 * contain host paths or technical text (the machine code is shown separately).
 */
export function getStructuredErrorMessage(error: StructuredError, lang?: 'zh' | 'en'): string {
  const table = resolveLang(lang) === 'en' ? ERROR_MESSAGES_EN : ERROR_MESSAGES_ZH;
  return lookupMessage(table, error.code) ?? table.UNKNOWN_ERROR;
}
