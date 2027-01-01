import { describe, expect, it, vi, beforeEach } from 'vitest';
import {
  MaintenanceAuditResponseSchema,
  MaintenancePlanResponseSchema,
  MaintenanceRepairResponseSchema,
  isValidMaintenanceAudit,
} from '@/lib/schemas';
import { APIClientError, maintenanceAPI } from '@/lib/api-client';
import {
  getErrorMessage,
  getStructuredErrorMessage,
  getUserMessage,
  toStructuredError,
} from '@/lib/error-messages';

// ── Mock fetch for API method tests ────────────────────────────────────────

function mockFetchResponse(data: unknown, status = 200) {
  const envelope = {
    ok: status < 400 && data !== null,
    data: status < 400 ? data : null,
    error: status >= 400 || data === null
      ? { code: 'TEST_ERROR', message: 'test error' }
      : null,
  };
  return {
    ok: envelope.ok,
    status,
    statusText: 'OK',
    json: () => Promise.resolve(envelope),
  } as Response;
}

/** A raw backend envelope, used for error-envelope and CLI-failure responses. */
function mockFetchEnvelope(envelope: unknown) {
  return {
    ok: true,
    status: 200,
    statusText: 'OK',
    json: () => Promise.resolve(envelope),
  } as Response;
}

// ── Schema parsing tests ──────────────────────────────────────────────────

describe('MaintenanceAuditResponseSchema', () => {
  it('parses minimal audit response with issues array', () => {
    const data = {
      schema_version: 'm33.maintenance_audit.v0',
      issues: [
        { id: 'issue-1', severity: 'warning', domain: 'index', description: 'Stale index' },
      ],
    };
    const result = MaintenanceAuditResponseSchema.parse(data);
    expect(result.schema_version).toBe('m33.maintenance_audit.v0');
    expect(result.issues).toHaveLength(1);
  });

  it('preserves future-compatible additive CLI envelope fields', () => {
    const data = {
      schema_version: 'm33.maintenance_audit.v0',
      issues: [],
      future_cli_field: 'preserved',
      nested_future: { extra: [1, 2, 3] },
    };
    const result = MaintenanceAuditResponseSchema.parse(data);
    expect((result as Record<string, unknown>).future_cli_field).toBe('preserved');
    expect((result as Record<string, unknown>).nested_future).toEqual({ extra: [1, 2, 3] });
  });

  it('rejects a payload without an issues array instead of defaulting to "no issues"', () => {
    // An empty-object / truncated adapter result must fail validation: reading a
    // missing list as [] would silently render "no issues found".
    const data = { schema_version: 'm33.maintenance_audit.v0' };
    const result = MaintenanceAuditResponseSchema.safeParse(data);
    expect(result.success).toBe(false);
    expect(MaintenanceAuditResponseSchema.safeParse({}).success).toBe(false);
  });

  it('rejects issues that is not an array', () => {
    const result = MaintenanceAuditResponseSchema.safeParse({
      schema_version: 'm33.maintenance_audit.v0',
      issues: null,
    });
    expect(result.success).toBe(false);
  });

  it('keeps the CLI summary (including truncated) through passthrough', () => {
    const data = {
      schema_version: 'm33.maintenance_audit.v0',
      issues: [],
      success: true,
      error: null,
      summary: { total_issues: 0, domain_counts: {}, detector_status: {}, truncated: false },
    };
    const result = MaintenanceAuditResponseSchema.parse(data) as Record<string, unknown>;
    expect((result.summary as Record<string, unknown>).truncated).toBe(false);
  });
});

describe('isValidMaintenanceAudit (shared fail-closed predicate)', () => {
  it('accepts an explicit success with a null or absent error', () => {
    expect(isValidMaintenanceAudit({ success: true, error: null })).toBe(true);
    expect(isValidMaintenanceAudit({ success: true })).toBe(true);
  });

  it('rejects success === false even with a full issues list', () => {
    expect(isValidMaintenanceAudit({ success: false, error: null })).toBe(false);
    expect(isValidMaintenanceAudit({ success: false, error: 'maintenance-audit-unavailable' })).toBe(false);
    expect(isValidMaintenanceAudit({ success: false, error: { code: 'E0601', message: 'x' } })).toBe(false);
  });

  it('rejects any non-null error in every shape', () => {
    expect(isValidMaintenanceAudit({ success: true, error: {} })).toBe(false);
    expect(isValidMaintenanceAudit({ success: true, error: [] })).toBe(false);
    expect(isValidMaintenanceAudit({ success: true, error: '' })).toBe(false);
    expect(isValidMaintenanceAudit({ success: true, error: 0 })).toBe(false);
    expect(isValidMaintenanceAudit({ success: true, error: 'x' })).toBe(false);
    expect(isValidMaintenanceAudit({ success: true, error: { code: 'E0601' } })).toBe(false);
  });

  it('rejects missing data', () => {
    expect(isValidMaintenanceAudit(null)).toBe(false);
    expect(isValidMaintenanceAudit(undefined)).toBe(false);
  });
});

describe('MaintenancePlanResponseSchema', () => {
  it('parses plan with repairable and path fields', () => {
    const data = {
      schema_version: 'm33.maintenance_plan.v0',
      issue_id: 'issue-1',
      repairable: true,
      path: 'Journals/2026/test.md',
      description: 'Reindex stale entry',
    };
    const result = MaintenancePlanResponseSchema.parse(data);
    expect(result.issue_id).toBe('issue-1');
    expect(result.repairable).toBe(true);
    expect(result.path).toBe('Journals/2026/test.md');
  });

  it('preserves future-compatible additive CLI envelope fields', () => {
    const data = {
      schema_version: 'm33.maintenance_plan.v0',
      issue_id: 'issue-2',
      repairable: false,
      future_plan_field: 'survives',
    };
    const result = MaintenancePlanResponseSchema.parse(data);
    expect((result as Record<string, unknown>).future_plan_field).toBe('survives');
  });

  it('defaults repairable to false when missing', () => {
    const data = {
      schema_version: 'm33.maintenance_plan.v0',
      issue_id: 'issue-3',
    };
    const result = MaintenancePlanResponseSchema.parse(data);
    expect(result.repairable).toBe(false);
  });
});

describe('MaintenanceRepairResponseSchema', () => {
  it('parses dry-run repair response', () => {
    const data = {
      schema_version: 'm33.maintenance_repair.v0',
      issue_id: 'issue-1',
      dry_run: true,
      planned_paths: ['Journals/2026/test.md'],
      changed_paths: [],
      applied: false,
    };
    const result = MaintenanceRepairResponseSchema.parse(data);
    expect(result.dry_run).toBe(true);
    expect(result.planned_paths).toEqual(['Journals/2026/test.md']);
    expect(result.changed_paths).toEqual([]);
    expect(result.applied).toBe(false);
  });

  it('parses applied repair response', () => {
    const data = {
      schema_version: 'm33.maintenance_repair.v0',
      issue_id: 'issue-1',
      dry_run: false,
      planned_paths: ['Journals/2026/test.md'],
      changed_paths: ['Journals/2026/test.md'],
      applied: true,
    };
    const result = MaintenanceRepairResponseSchema.parse(data);
    expect(result.applied).toBe(true);
    expect(result.changed_paths).toEqual(['Journals/2026/test.md']);
  });

  it('preserves future-compatible additive CLI envelope fields', () => {
    const data = {
      schema_version: 'm33.maintenance_repair.v0',
      issue_id: 'issue-4',
      dry_run: false,
      planned_paths: [],
      changed_paths: [],
      applied: true,
      future_repair_field: 42,
    };
    const result = MaintenanceRepairResponseSchema.parse(data);
    expect((result as Record<string, unknown>).future_repair_field).toBe(42);
  });

  it('defaults arrays to empty when missing', () => {
    const data = {
      schema_version: 'm33.maintenance_repair.v0',
      issue_id: 'issue-5',
      dry_run: true,
      applied: false,
    };
    const result = MaintenanceRepairResponseSchema.parse(data);
    expect(result.planned_paths).toEqual([]);
    expect(result.changed_paths).toEqual([]);
  });

  // ── Failure-envelope fields (Issue #10 contract) ───────────────────────

  it('keeps an explicit success flag and the backend dry-run proof', () => {
    const data = {
      schema_version: 'm33.maintenance_repair.v0',
      issue_id: 'issue-proof',
      success: true,
      dry_run: true,
      applied: false,
      planned_paths: ['a.md'],
      changed_paths: [],
      error: null,
      dry_run_proof: 'opaque-token',
    };
    const result = MaintenanceRepairResponseSchema.parse(data);
    expect(result.success).toBe(true);
    expect(result.error).toBeNull();
    expect(result.dry_run_proof).toBe('opaque-token');
  });

  it('accepts a structured {code, message} CLI error unchanged', () => {
    const data = {
      schema_version: 'm33.maintenance_repair.v0',
      issue_id: 'issue-6',
      success: false,
      dry_run: true,
      applied: false,
      planned_paths: [],
      changed_paths: [],
      error: { code: 'E0701', message: 'issue not found' },
    };
    const result = MaintenanceRepairResponseSchema.parse(data);
    expect(result.success).toBe(false);
    expect(result.error).toEqual({ code: 'E0701', message: 'issue not found' });
    expect(result.dry_run_proof).toBeUndefined();
  });

  it('accepts a plain string error (adapter fallback) unchanged', () => {
    const data = {
      schema_version: 'm33.maintenance_repair.v0',
      issue_id: 'issue-7',
      dry_run: true,
      applied: false,
      error: 'maintenance-repair-dry-run-unavailable',
    };
    const result = MaintenanceRepairResponseSchema.parse(data);
    expect(result.error).toBe('maintenance-repair-dry-run-unavailable');
  });

  it('does not invent a success flag or proof when the envelope omits them', () => {
    const data = {
      schema_version: 'm33.maintenance_repair.v0',
      issue_id: 'issue-8',
      dry_run: true,
      applied: false,
    };
    const result = MaintenanceRepairResponseSchema.parse(data);
    expect(result.success).toBeUndefined();
    expect(result.dry_run_proof).toBeUndefined();
  });
});

describe('MaintenancePlanResponseSchema failure-envelope fields', () => {
  it('exposes success and error when the CLI reports a plan failure', () => {
    const data = {
      schema_version: 'm33.maintenance_plan.v0',
      issue_id: 'plan-fail',
      repairable: false,
      success: false,
      error: { code: 'E0601', message: 'unknown issue' },
    };
    const result = MaintenancePlanResponseSchema.parse(data);
    expect(result.success).toBe(false);
    expect(result.error).toEqual({ code: 'E0601', message: 'unknown issue' });
  });

  it('leaves success and error undefined on a normal plan', () => {
    const result = MaintenancePlanResponseSchema.parse({
      schema_version: 'm33.maintenance_plan.v0',
      issue_id: 'plan-ok',
      repairable: true,
    });
    expect(result.success).toBeUndefined();
    expect(result.error).toBeUndefined();
  });
});

describe('MaintenanceAuditResponseSchema failure-envelope fields', () => {
  it('exposes success and a string error when the audit fails', () => {
    const result = MaintenanceAuditResponseSchema.parse({
      schema_version: 'm33.maintenance_audit.v0',
      issues: [],
      success: false,
      error: 'maintenance-audit-unavailable',
    });
    expect(result.success).toBe(false);
    expect(result.error).toBe('maintenance-audit-unavailable');
  });
});

// ── Structured error helpers ──────────────────────────────────────────────

describe('toStructuredError', () => {
  it('treats only null, undefined and an empty/whitespace string as no error', () => {
    expect(toStructuredError(null, 'FALLBACK')).toBeNull();
    expect(toStructuredError(undefined, 'FALLBACK')).toBeNull();
    expect(toStructuredError('', 'FALLBACK')).toBeNull();
    expect(toStructuredError('   \n\t ', 'FALLBACK')).toBeNull();
  });

  it('treats a non-null {} and [] as an opaque error, never as "no error"', () => {
    // Mirrors the backend's strict `error is None`: a non-null error value is
    // always a failure, even when it carries nothing readable.
    expect(toStructuredError({}, 'FALLBACK')).toEqual({ code: 'FALLBACK', message: '' });
    expect(toStructuredError([], 'FALLBACK')).toEqual({ code: 'FALLBACK', message: '' });
    expect(toStructuredError(0, 'FALLBACK')).toEqual({ code: 'FALLBACK', message: '' });
    expect(toStructuredError(false, 'FALLBACK')).toEqual({ code: 'FALLBACK', message: '' });
  });

  it('uses a plain string error (adapter fallback) as the code', () => {
    expect(toStructuredError('maintenance-repair-dry-run-unavailable', 'FALLBACK')).toEqual({
      code: 'maintenance-repair-dry-run-unavailable',
      message: '',
    });
  });

  it('keeps a structured {code, message} CLI error', () => {
    expect(toStructuredError({ code: 'E0701', message: 'issue not found' }, 'FALLBACK')).toEqual({
      code: 'E0701',
      message: 'issue not found',
    });
  });

  it('rejects an empty or whitespace code and falls back', () => {
    expect(toStructuredError({ code: '', message: 'x' }, 'FALLBACK')).toEqual({ code: 'FALLBACK', message: 'x' });
    expect(toStructuredError({ code: '   ', message: 'x' }, 'FALLBACK')).toEqual({ code: 'FALLBACK', message: 'x' });
    expect(toStructuredError({ code: 42, message: 'x' }, 'FALLBACK')).toEqual({ code: 'FALLBACK', message: 'x' });
  });

  it('accepts an APIClientError-like object (code + message)', () => {
    expect(toStructuredError(new APIClientError('spent', 'DRY_RUN_PROOF_REQUIRED', 200), 'FALLBACK')).toEqual({
      code: 'DRY_RUN_PROOF_REQUIRED',
      message: 'spent',
    });
  });

  it('uses the fallback code when a dict error carries only a message', () => {
    expect(toStructuredError({ message: 'boom' }, 'DRY_RUN_FAILED')).toEqual({
      code: 'DRY_RUN_FAILED',
      message: 'boom',
    });
  });

  it('never surfaces a plain Error message; it becomes an opaque fallback error', () => {
    expect(toStructuredError(new Error('Failed to fetch'), 'DRY_RUN_FAILED')).toEqual({
      code: 'DRY_RUN_FAILED',
      message: '',
    });
    expect(toStructuredError(42, 'DRY_RUN_FAILED')).toEqual({ code: 'DRY_RUN_FAILED', message: '' });
  });
});

describe('getStructuredErrorMessage', () => {
  const GENERIC_ZH = '遇到了一点小插曲，请稍后再试';
  const GENERIC_EN = 'Something went wrong. Please try again in a moment.';

  it('prefers the localized table entry for a known code', () => {
    const error = { code: 'DRY_RUN_PROOF_REQUIRED', message: 'raw backend text' };
    expect(getStructuredErrorMessage(error, 'zh')).toBe('需要先完成一次成功的演练，才能执行修复');
    expect(getStructuredErrorMessage(error, 'en')).toBe('A successful dry-run is required before applying this repair.');
  });

  it('maps the common m33 codes and adapter fallbacks to localized text, not raw CLI messages', () => {
    expect(getStructuredErrorMessage({ code: 'E0601', message: 'unknown issue' }, 'zh')).toBe(
      '这个问题已不存在或无法识别，请刷新审计结果后重试',
    );
    expect(getStructuredErrorMessage({ code: 'E0701', message: 'issue not found' }, 'en')).toBe(
      'The issue to repair no longer exists or could not be recognized. Refresh the audit and run the dry-run again.',
    );
    expect(getStructuredErrorMessage({ code: 'E0702', message: 'target busy' }, 'zh')).not.toContain('target busy');
    expect(
      getStructuredErrorMessage({ code: 'maintenance-repair-apply-unavailable', message: '' }, 'zh'),
    ).toBe('无法确认修复是否执行，请刷新审计结果后再试');
    expect(getStructuredErrorMessage({ code: 'maintenance-audit-unavailable', message: '' }, 'en')).toBe(
      'The audit result could not be obtained. Try again later.',
    );
    expect(getStructuredErrorMessage({ code: 'maintenance-plan-unavailable', message: '' }, 'zh')).toBe(
      '无法获取修复计划，请稍后重试',
    );
    expect(getStructuredErrorMessage({ code: 'maintenance-repair-dry-run-unavailable', message: '' }, 'zh')).toBe(
      '演练没有完成，请稍后重新演练',
    );
  });

  it('never renders the raw message for an unknown code — generic text instead', () => {
    // Raw CLI / backend text may carry host paths or technical detail.
    expect(getStructuredErrorMessage({ code: 'SOME_UNKNOWN_CODE', message: 'C:\\Users\\me\\secret.md' }, 'zh')).toBe(
      GENERIC_ZH,
    );
    expect(getStructuredErrorMessage({ code: 'x', message: '' }, 'en')).toBe(GENERIC_EN);
    expect(getStructuredErrorMessage({ code: 'maintenance-repair-dry-run-unavailable', message: '' }, 'zh')).not.toBe(
      GENERIC_ZH,
    );
  });

  it('can never return a prototype function for keys like constructor / toString / __proto__', () => {
    const prototypeKeys = ['constructor', 'toString', '__proto__', 'hasOwnProperty', 'valueOf'];
    for (const code of prototypeKeys) {
      const structured = getStructuredErrorMessage({ code, message: '' }, 'zh');
      const viaError = getErrorMessage({ code, message: '' }, 'en');
      const viaUser = getUserMessage(code, 'zh');
      expect(typeof structured).toBe('string');
      expect(typeof viaError).toBe('string');
      expect(typeof viaUser).toBe('string');
      expect(structured).toBe(GENERIC_ZH);
      expect(viaError).toBe(GENERIC_EN);
      expect(viaUser).toBe(GENERIC_ZH);
    }
    // Missing code also degrades to the generic text.
    expect(getErrorMessage({}, 'zh')).toBe(GENERIC_ZH);
  });
});

// ── API method tests ──────────────────────────────────────────────────────

describe('maintenanceAPI methods', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('maintenanceAPI.getAudit calls GET /api/maintenance/audit', async () => {
    const auditResponse = {
      schema_version: 'm33.maintenance_audit.v0',
      issues: [
        { id: 'issue-1', severity: 'warning', domain: 'index', description: 'Stale index' },
      ],
    };
    let capturedUrl = '';
    let capturedMethod = '';

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, opts) => {
      capturedUrl = url as string;
      capturedMethod = opts?.method as string ?? 'GET';
      return mockFetchResponse(auditResponse) as Response;
    });

    const result = await maintenanceAPI.getAudit();
    expect(capturedUrl).toBe('/api/maintenance/audit');
    expect(capturedMethod).toBe('GET');
    expect(result.issues).toHaveLength(1);
  });

  it('maintenanceAPI.getAudit appends ?domain=... when domain provided', async () => {
    const auditResponse = {
      schema_version: 'm33.maintenance_audit.v0',
      issues: [],
    };
    let capturedUrl = '';

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
      capturedUrl = url as string;
      return mockFetchResponse(auditResponse) as Response;
    });

    await maintenanceAPI.getAudit('index');
    expect(capturedUrl).toBe('/api/maintenance/audit?domain=index');
  });

  it('maintenanceAPI.getAudit omits query param when domain is undefined', async () => {
    const auditResponse = {
      schema_version: 'm33.maintenance_audit.v0',
      issues: [],
    };
    let capturedUrl = '';

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
      capturedUrl = url as string;
      return mockFetchResponse(auditResponse) as Response;
    });

    await maintenanceAPI.getAudit(undefined);
    expect(capturedUrl).toBe('/api/maintenance/audit');
  });

  it('maintenanceAPI.getPlan calls GET /api/maintenance/plan?issueId=...', async () => {
    const planResponse = {
      schema_version: 'm33.maintenance_plan.v0',
      issue_id: 'plan-test-1',
      repairable: true,
      path: 'Journals/2026/test.md',
    };
    let capturedUrl = '';

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
      capturedUrl = url as string;
      return mockFetchResponse(planResponse) as Response;
    });

    const result = await maintenanceAPI.getPlan('plan-test-1');
    expect(capturedUrl).toBe('/api/maintenance/plan?issueId=plan-test-1');
    expect(result.repairable).toBe(true);
  });

  it('maintenanceAPI.repairDryRun calls GET /api/maintenance/repair/dry-run?issueId=...', async () => {
    const dryRunResponse = {
      schema_version: 'm33.maintenance_repair.v0',
      issue_id: 'dry-run-1',
      dry_run: true,
      planned_paths: ['Journals/2026/test.md'],
      changed_paths: [],
      applied: false,
    };
    let capturedUrl = '';

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
      capturedUrl = url as string;
      return mockFetchResponse(dryRunResponse) as Response;
    });

    const result = await maintenanceAPI.repairDryRun('dry-run-1');
    expect(capturedUrl).toBe('/api/maintenance/repair/dry-run?issueId=dry-run-1');
    expect(result.dry_run).toBe(true);
    expect(result.planned_paths).toEqual(['Journals/2026/test.md']);
  });

  it('maintenanceAPI.repairApply calls POST /api/maintenance/repair/apply with confirmed=true and the dry-run proof', async () => {
    const applyResponse = {
      schema_version: 'm33.maintenance_repair.v0',
      issue_id: 'apply-1',
      success: true,
      dry_run: false,
      planned_paths: ['Journals/2026/test.md'],
      changed_paths: ['Journals/2026/test.md'],
      applied: true,
      error: null,
    };
    let capturedUrl = '';
    let capturedBody: unknown = null;
    let capturedMethod = '';

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, opts) => {
      capturedUrl = url as string;
      capturedMethod = opts?.method as string ?? 'GET';
      capturedBody = opts?.body ? JSON.parse(opts?.body as string) : null;
      return mockFetchResponse(applyResponse) as Response;
    });

    const result = await maintenanceAPI.repairApply({
      issueId: 'apply-1',
      confirmed: true,
      dryRunProof: 'proof-apply-1',
    });
    expect(capturedUrl).toBe('/api/maintenance/repair/apply');
    expect(capturedMethod).toBe('POST');
    expect(capturedBody).toEqual({ issueId: 'apply-1', confirmed: true, dryRunProof: 'proof-apply-1' });
    expect(result.applied).toBe(true);
  });

  // ── Honest failure surfacing (Issue #10) ───────────────────────────────

  it('maintenanceAPI.repairApply rejects with APIClientError DRY_RUN_PROOF_REQUIRED on a backend rejection', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
      return mockFetchEnvelope({
        ok: false,
        data: null,
        error: {
          code: 'DRY_RUN_PROOF_REQUIRED',
          message: 'A verified successful dry-run proof for this issue is required before applying repair.',
        },
      }) as Response;
    });

    await expect(
      maintenanceAPI.repairApply({ issueId: 'apply-2', confirmed: true, dryRunProof: 'spent' }),
    ).rejects.toMatchObject({ name: 'APIClientError', code: 'DRY_RUN_PROOF_REQUIRED' });
  });

  it('maintenanceAPI.repairApply rejects with the CLI error code when the backend surfaces a CLI failure envelope', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
      return mockFetchEnvelope({
        ok: false,
        data: null,
        error: { code: 'E0702', message: 'target busy', details: { applied: false } },
      }) as Response;
    });

    await expect(
      maintenanceAPI.repairApply({ issueId: 'apply-3', confirmed: true, dryRunProof: 'proof-3' }),
    ).rejects.toMatchObject({ code: 'E0702', message: 'target busy' });
  });

  it('maintenanceAPI.repairDryRun surfaces the backend proof and structured data', async () => {
    const dryRunResponse = {
      schema_version: 'm33.maintenance_repair.v0',
      issue_id: 'dry-run-proof',
      success: true,
      dry_run: true,
      planned_paths: ['Journals/2026/test.md'],
      changed_paths: [],
      applied: false,
      error: null,
      dry_run_proof: 'backend-minted-token',
    };
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
      return mockFetchResponse(dryRunResponse) as Response;
    });

    const result = await maintenanceAPI.repairDryRun('dry-run-proof');
    expect(result.success).toBe(true);
    expect(result.dry_run_proof).toBe('backend-minted-token');
  });

  it('maintenanceAPI.repairDryRun returns a CLI dry-run failure as data (never a proof)', async () => {
    const dryRunFailure = {
      schema_version: 'm33.maintenance_repair.v0',
      issue_id: 'dry-run-fail',
      success: false,
      dry_run: true,
      planned_paths: [],
      changed_paths: [],
      applied: false,
      error: { code: 'E0701', message: 'issue not found' },
    };
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
      return mockFetchResponse(dryRunFailure) as Response;
    });

    const result = await maintenanceAPI.repairDryRun('dry-run-fail');
    expect(result.success).toBe(false);
    expect(result.error).toEqual({ code: 'E0701', message: 'issue not found' });
    expect(result.dry_run_proof).toBeUndefined();
  });

  it('maintenanceAPI.repairDryRun rejects with the CLI code for an adapter fallback instead of SCHEMA_ERROR', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
      return mockFetchResponse({
        success: false,
        error: 'maintenance-repair-dry-run-unavailable',
      }) as Response;
    });

    await expect(maintenanceAPI.repairDryRun('dry-run-unavailable')).rejects.toMatchObject({
      name: 'APIClientError',
      code: 'maintenance-repair-dry-run-unavailable',
    });
  });

  it('maintenanceAPI.getPlan rejects with the CLI code for an adapter fallback', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
      return mockFetchResponse({ success: false, error: 'maintenance-plan-unavailable' }) as Response;
    });

    await expect(maintenanceAPI.getPlan('plan-unavailable')).rejects.toMatchObject({
      code: 'maintenance-plan-unavailable',
    });
  });

  it('maintenanceAPI.getAudit rejects with the CLI code for an adapter fallback', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
      return mockFetchResponse({ success: false, error: 'maintenance-audit-unavailable' }) as Response;
    });

    await expect(maintenanceAPI.getAudit()).rejects.toMatchObject({
      code: 'maintenance-audit-unavailable',
    });
  });

  // ── getAudit fails closed on any failure envelope (shared across consumers) ──

  it('maintenanceAPI.getAudit rejects a full failure envelope with issues: [] instead of "no issues"', async () => {
    // This exact payload previously parsed cleanly and rendered "no issues".
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
      return mockFetchResponse({
        schema_version: 'm33.maintenance_audit.v0',
        issues: [],
        success: false,
        error: { code: 'E0601', message: 'audit failed' },
      }) as Response;
    });

    await expect(maintenanceAPI.getAudit()).rejects.toMatchObject({
      name: 'APIClientError',
      code: 'E0601',
    });
  });

  it('maintenanceAPI.getAudit rejects success: false with a string error by its code', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
      return mockFetchResponse({
        schema_version: 'm33.maintenance_audit.v0',
        issues: [],
        success: false,
        error: 'maintenance-audit-unavailable',
      }) as Response;
    });

    await expect(maintenanceAPI.getAudit('index')).rejects.toMatchObject({
      code: 'maintenance-audit-unavailable',
    });
  });

  it('maintenanceAPI.getAudit rejects an empty-object error even when success is true', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
      return mockFetchResponse({
        schema_version: 'm33.maintenance_audit.v0',
        issues: [],
        success: true,
        error: {},
      }) as Response;
    });

    await expect(maintenanceAPI.getAudit()).rejects.toMatchObject({
      name: 'APIClientError',
      code: 'AUDIT_FAILED',
    });
  });

  it('maintenanceAPI.getAudit rejects success: false with a null error as AUDIT_FAILED', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
      return mockFetchResponse({
        schema_version: 'm33.maintenance_audit.v0',
        issues: [],
        success: false,
        error: null,
      }) as Response;
    });

    await expect(maintenanceAPI.getAudit()).rejects.toMatchObject({ code: 'AUDIT_FAILED' });
  });

  it('maintenanceAPI.getAudit rejects a payload without issues as SCHEMA_ERROR, never as []', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
      return mockFetchResponse({ schema_version: 'm33.maintenance_audit.v0' }) as Response;
    });

    await expect(maintenanceAPI.getAudit()).rejects.toMatchObject({ code: 'SCHEMA_ERROR' });
  });

  it('maintenanceAPI.getAudit still returns a clean, explicitly successful audit', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
      return mockFetchResponse({
        schema_version: 'm33.maintenance_audit.v0',
        command: 'maintenance audit',
        success: true,
        error: null,
        issues: [{ issue_id: 'a:b', domain: 'index' }],
        summary: { total_issues: 1, truncated: false },
      }) as Response;
    });

    const result = await maintenanceAPI.getAudit();
    expect(result.issues).toHaveLength(1);
    expect(result.success).toBe(true);
  });

  it('maintenanceAPI.repairDryRun keeps returning a failure envelope as data (no throw) for the strict gate', async () => {
    // Dry-run behaviour is deliberately unchanged: the panel's isVerifiedDryRun
    // gate decides on the data, so a structured failure stays data, not an error.
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
      return mockFetchResponse({
        schema_version: 'm33.maintenance_repair.v0',
        issue_id: 'x',
        dry_run: true,
        applied: false,
        success: false,
        error: { code: 'E0701', message: 'issue not found' },
      }) as Response;
    });

    const result = await maintenanceAPI.repairDryRun('x');
    expect(result.success).toBe(false);
    expect(result.dry_run_proof).toBeUndefined();
  });

  it('still reports SCHEMA_ERROR for a malformed payload that is not a failure envelope', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
      return mockFetchResponse({ totally: 'unexpected' }) as Response;
    });

    await expect(maintenanceAPI.repairDryRun('dry-run-garbage')).rejects.toMatchObject({
      code: 'SCHEMA_ERROR',
    });
  });
});
