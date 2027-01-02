import { describe, expect, it } from 'vitest';
import en from './en.json';
import zh from './zh.json';
import i18n from './index';

describe('i18n messages', () => {
  it('localizes the persistent title character limit', () => {
    expect(en.titleCharacterLimit).toContain('{{current}}/{{max}}');
    expect(en.titleCharacterLimit).toMatch(/Maximum/);
    expect(zh.titleCharacterLimit).toContain('{{current}}/{{max}}');
    expect(zh.titleCharacterLimit).toContain('最多');
  });

  it('keeps metadata weather helper copy compact enough for the drawer', () => {
    expect(en.weatherAutoHint).not.toMatch(/Weather is queried after the city resolves/);
    expect(en.weatherAutoHint.length).toBeLessThanOrEqual(42);
    expect(zh.weatherAutoHint.length).toBeLessThanOrEqual(22);
    expect(en.weatherUnavailable).toMatch(/Weather not updated/);
    expect(zh.weatherUnavailable).toMatch(/天气未更新/);
  });

  it('localizes geolocation permission guidance without exposing provider errors', () => {
    expect(en.locationPermissionUnavailable).toMatch(/permission/i);
    expect(en.locationPermissionUnavailable).toMatch(/manually/i);
    expect(zh.locationPermissionUnavailable).toContain('位置权限');
    expect(zh.locationPermissionUnavailable).toContain('手动填写');
  });

  it('uses user-facing Smart capability wording instead of CLI degraded jargon', () => {
    expect(en.smartCapabilityStatus).toMatch(/Smart/i);
    expect(en.smartCapabilityStatusHint).toMatch(/Agent not connected/i);
    expect(zh.smartCapabilityStatus).toContain('Smart');
    expect(zh.smartCapabilityStatusHint).toContain('Agent 未连接');
  });

  it('localizes the compact partial metadata fill summary', () => {
    expect(en.metadataAgentUnfilledSummary).toBe('Not filled: {{fields}}');
    expect(zh.metadataAgentUnfilledSummary).toBe('未填入：{{fields}}');
    expect(en.metadataProposalPreserved).toBe('Preserved');
    expect(zh.metadataProposalPreserved).toBe('已保留');
    expect(en.metadataAgentStatusPartial).toBe('Partially filled');
    expect(zh.metadataAgentStatusPartial).toBe('部分填充');
    expect(en.metadataAgentStatusReviewed).toBe('Processed');
    expect(zh.metadataAgentStatusReviewed).toBe('已处理');
    expect(en.metadataAgentStatusStale).toBe('Fill again');
    expect(zh.metadataAgentStatusStale).toBe('重新生成');
  });

  it('keeps historical-photo import copy truthful in both languages', () => {
    const sharedKeys = [
      'importSourceReadOnly',
      'importPhotoExcludeAction',
      'importSkipCurrent',
      'importConfirmQueuesOnly',
      'importHeicLimitation',
      'importRollback',
      'importRebindGuidance',
      'importRevisionConflict',
      'importDateRequired',
      'importAuthorityBlockedGuidance',
      'importReviewsPrevious',
      'importReviewsNext',
      'importReviewsPage',
    ] as const;

    for (const key of sharedKeys) {
      expect(en[key]).toBeTruthy();
      expect(zh[key]).toBeTruthy();
    }

    expect(en.importSourceReadOnly).toMatch(/never (deleted|moved|modified)/i);
    expect(zh.importSourceReadOnly).toMatch(/不会.*(删除|移动|修改)/);
    expect(zh.importPhotoExcludeAction).toBe('不纳入本篇');
    expect(zh.importSkipCurrent).toBe('本次跳过');
    expect(en.importConfirmQueuesOnly).toMatch(/queue/i);
    expect(zh.importConfirmQueuesOnly).toContain('队列');
    expect(en.importBatchConfirmed_one).toContain('{{count}}');
    expect(en.importBatchConfirmed_other).toContain('{{count}}');
    expect(zh.importBatchConfirmed).toBe('导入已确认的 {{count}} 篇');
    expect(en.importHeicLimitation).toMatch(/HEIC|HEIF/);
    expect(zh.importHeicLimitation).toMatch(/HEIC|HEIF/);
    expect(zh.importRevisionConflict).toContain('草稿已保留');
    expect(zh.importRebindGuidance).toContain('重新绑定');
    expect(en.portalImportDesc).not.toMatch(/coming soon/i);
    expect(zh.portalImportDesc).not.toContain('即将');
  });

  it('keeps <html lang> in step with the chosen language', () => {
    i18n.changeLanguage('en');
    expect(document.documentElement.lang).toBe('en');
    i18n.changeLanguage('zh');
    expect(document.documentElement.lang).toBe('zh-CN');
  });

  it('resolves English count plurals naturally and keeps Chinese on its base keys', () => {
    // English: count-driven keys must never render "(s)" or "1 entries" style text.
    i18n.changeLanguage('en');
    expect(i18n.t('panelDigestTodayCount', { count: 1 })).toBe('1 fragment ingested today (by capture time)');
    expect(i18n.t('panelDigestTodayCount', { count: 3 })).toBe('3 fragments ingested today (by capture time)');
    expect(i18n.t('journalCount', { count: 1 })).toBe('1 entry');
    expect(i18n.t('journalCount', { count: 2 })).toBe('2 entries');
    expect(i18n.t('indexDiagnosticsIssueCount', { count: 1 })).toBe('1 index check issue');
    expect(i18n.t('indexDiagnosticsIssueCount', { count: 2 })).toBe('2 index check issues');
    expect(i18n.t('importBatchConfirmed', { count: 1 })).toBe('Import 1 confirmed entry');

    // Chinese has no plural categories: count lookups fall back to the base key.
    i18n.changeLanguage('zh');
    expect(i18n.t('panelDigestTodayCount', { count: 1 })).toContain('今日新收录 1 条');
    expect(i18n.t('panelDigestTodayCount', { count: 3 })).toContain('今日新收录 3 条');
    expect(i18n.t('importBatchConfirmed', { count: 2 })).toBe('导入已确认的 2 篇');
  });

  it('keeps panel today readouts and health diagnostic hints plain in both languages', () => {
    i18n.changeLanguage('zh');
    expect(i18n.t('panelDigestTodayRecorded', { count: 5 })).toBe('今日已记 5 篇');
    expect(i18n.t('panelDigestTodayWithFragments', { total: 5, count: 1 })).toBe('今日已记 5 篇（含 1 条碎片）');
    expect(i18n.t('panelDigestTodayNone')).toBe('今日尚无新记录');
    expect(i18n.t('healthMsgVirtualEnv')).toBe('当前使用系统 Python 运行，不影响日常写日记与搜索');
    expect(i18n.t('healthMsgEntityGraphPending')).toBe('人物与实体图谱有待整理项，稍后可按需复核');
    expect(i18n.t('healthMsgBackupManifestMissing')).toBe('尚未初始化备份就绪清单，不影响日常读写');
    expect(i18n.t('healthMsgOrphanAttachment')).toBe('磁盘保留了未被日记引用的附件原文件（例如移除附件后保留的原图）');

    i18n.changeLanguage('en');
    expect(i18n.t('panelDigestTodayRecorded', { count: 5 })).toBe('5 recorded today');
    expect(i18n.t('panelDigestTodayWithFragments', { total: 5, count: 1 })).toBe('5 today (1 fragment)');
    expect(i18n.t('panelDigestTodayWithFragments', { total: 5, count: 2 })).toBe('5 today (2 fragments)');
    expect(i18n.t('panelDigestTodayNone')).toBe('None yet today');
    expect(en.healthMsgVirtualEnv).toBeTruthy();
    expect(en.healthMsgEntityGraphPending).toBeTruthy();
    expect(en.healthMsgBackupManifestMissing).toBeTruthy();
    expect(en.healthMsgOrphanAttachment).toBeTruthy();
    expect(en.healthMsgIndexStale).toBeTruthy();
    expect(zh.healthMsgIndexStale).toBeTruthy();
    expect(en.healthMsgSearchIndexUnreadable).toBeTruthy();
    expect(zh.healthMsgSearchIndexUnreadable).toBeTruthy();
    expect(en.healthMsgEmptyFile).toBeTruthy();
    expect(zh.healthMsgEmptyFile).toBeTruthy();
    expect(en.healthMsgMissingFrontmatter).toBeTruthy();
    expect(zh.healthMsgMissingFrontmatter).toBeTruthy();
    i18n.changeLanguage('zh');
  });

  it('keeps the English resource free of "(s)" templates and mixed bilingual user copy', () => {
    const allEnValues = Object.values(en) as string[];
    for (const value of allEnValues) {
      expect(value).not.toMatch(/\(s\)/);
    }
    // These keys previously duplicated both languages in one English string.
    // (The dedicated *Cn keys — recallTitleCn, archivesTitleCn, ... — are the
    // intentional bilingual secondary labels and stay untouched.)
    expect(en.newThreadLabel).toBe('NEW THREAD');
    expect(en.quickWritePlaceholder).toBe("Write down what's on your mind...");
    expect(en.recallFilterToggle).toBe('Filters');
    expect(en.loadMore).toBe('Load more');
    expect(en.remove).toBe('Remove');
    expect(zh.loadMore).toBe('加载更多');
    expect(zh.remove).toBe('移除');
    expect((en as Record<string, unknown>).searchDateOptions).toBeUndefined();
    expect((zh as Record<string, unknown>).searchDateOptions).toBeUndefined();
    expect(en.searchDateStart).toBe('From');
    expect(en.searchDateEnd).toBe('To');
  });

  it('states the cloud-provider privacy truth instead of claiming data never leaves the machine', () => {
    expect(zh.moduleCompanionBrief).not.toContain('隐私不离境');
    expect(zh.moduleCompanionBrief).toContain('保存在本机');
    expect(zh.moduleCompanionBrief).toContain('发送给该服务商');
    expect(en.moduleCompanionBrief).toMatch(/archive stays on this machine/i);
    expect(en.moduleCompanionBrief).toMatch(/sent to that provider/i);
    expect(en.moduleCompanionBrief).not.toMatch(/private, local-first/i);
  });

  it('documents the built-in Orbit port as 8791 in both guide languages', () => {
    expect(zh.hostAgentGuideStepUrlBody).toContain('8791');
    expect(en.hostAgentGuideStepUrlBody).toContain('8791');
    expect(zh.hostAgentGuideStepUrlBody).not.toContain('8787');
    expect(en.hostAgentGuideStepUrlBody).not.toContain('8787');
    expect(zh.hostAgentUrlPlaceholder).toBe('http://127.0.0.1:8791');
    expect(en.hostAgentUrlPlaceholder).toBe('http://127.0.0.1:8791');
  });

  it('keeps phase-1 track-2 keys present in both languages', () => {
    const sharedKeys = [
      'orbitAiSettingsLabel',
      'orbitAiSettingsSubOnline',
      'orbitAiSettingsSubChecking',
      'orbitAiSettingsSubOffline',
      'publicLinkLongTermHint',
      'healthVerifyingDetails',
      'healthTechnicalDetailsToggle',
      'healthTelemetryFts',
      'healthTelemetryVerifyIssues',
      'healthTelemetryCacheDryRun',
      'healthTelemetryCacheWouldRebuild',
      'healthTelemetryCacheNoRebuild',
      'hostAgentRemoteLongTermDesc',
      'hostAgentRemoteQuickLinkNote',
      'indexFtsCountLabel',
    ] as const;

    for (const key of sharedKeys) {
      expect(en[key]).toBeTruthy();
      expect(zh[key]).toBeTruthy();
    }

    expect(en.healthVerifyingDetails).toContain('{{done}}');
    expect(en.healthVerifyingDetails).toContain('{{total}}');
    expect(zh.healthVerifyingDetails).toContain('{{done}}');
    expect(zh.healthVerifyingDetails).toContain('{{total}}');
    expect(en.healthTechnicalDetailsToggle).toMatch(/Technical details/);
    expect(zh.healthTechnicalDetailsToggle).toContain('技术细节');
  });

  it('gives the two host-agent save buttons unmistakably distinct labels', () => {
    expect(zh.hostAgentSaveUrlAction).toBe('保存服务地址');
    expect(en.hostAgentSaveUrlAction).toBe('Save Service Address');
    expect(zh.hostAgentSaveModelAction).toBe('保存模型设置');
    expect(en.hostAgentSaveModelAction).toBe('Save Model Settings');
    const zhAny = zh as Record<string, unknown>;
    const enAny = en as Record<string, unknown>;
    // The old ambiguous labels must stay dead.
    expect(zhAny.hostAgentConfigSave).toBeUndefined();
    expect(enAny.hostAgentConfigSave).toBeUndefined();
    expect(zhAny.hostAgentOrbitSaveAndActivate).toBeUndefined();
    expect(enAny.hostAgentOrbitSaveAndActivate).toBeUndefined();
  });

  it('localizes public-link progress and error copy without English backend leakage', () => {
    const phaseKeys = [
      'publicLinkPhaseQueued',
      'publicLinkPhaseLaunching',
      'publicLinkPhaseWaitingForTunnel',
      'publicLinkPhaseReady',
      'publicLinkPhaseFailed',
    ] as const;
    for (const key of phaseKeys) {
      expect(en[key]).toBeTruthy();
      expect(zh[key]).toBeTruthy();
      expect(zh[key]).toMatch(/[\u4e00-\u9fff]/);
      expect(zh[key]).not.toContain('Waiting for Cloudflare to return a tunnel URL.');
    }

    const errorKeys = [
      'publicLinkErrorTimeout',
      'publicLinkErrorPortInUse',
      'publicLinkErrorCloudflaredMissing',
      'publicLinkErrorScriptMissing',
      'publicLinkErrorStartFailed',
    ] as const;
    for (const key of errorKeys) {
      expect(en[key]).toBeTruthy();
      expect(zh[key]).toBeTruthy();
      expect(zh[key]).toMatch(/[\u4e00-\u9fff]/);
    }
    // Timeouts point at the shipped long-term channels, not at a roadmap.
    expect(zh.publicLinkErrorTimeout).toContain('Tailscale Serve');
    expect(en.publicLinkErrorTimeout).toContain('Tailscale Serve');
    expect(zh.publicLinkErrorPortInUse).toContain('15173');
    expect(en.publicLinkErrorPortInUse).toContain('15173');
    expect(en.publicLinkErrorPortInUse).toMatch(/already in use/i);
    expect(zh.publicLinkCancelGenerating).toBe('取消生成');
    expect(en.publicLinkCancelGenerating).toBe('Cancel generation');
  });

  it('explains Tailscale serve setup and the host-agent connection actions', () => {
    for (const key of ['hostAgentTailscaleServeNotConfigured', 'hostAgentPairBlockedServeOff'] as const) {
      expect(zh[key]).toContain('tailscale serve --bg 5180');
      expect(en[key]).toContain('tailscale serve --bg 5180');
    }
    expect(zh.hostAgentTailscaleServeNotConfigured).toContain('尚未开启转发');
    expect(zh.hostAgentConfigClearConfirm).toBe('确认清除连接');
    expect(en.hostAgentConfigClearConfirm).toBeTruthy();
    expect(zh.hostAgentUseBuiltinOrbit).toContain('一键重连内建 Orbit');
    expect(en.hostAgentUseBuiltinOrbit).toMatch(/Reconnect Built-in Orbit/i);
    expect(zh.hostAgentBuiltinOrbitUnreachable).toContain('Start-LifeIndex.bat');
    expect(zh.hostAgentBuiltinOrbitUnreachable).toContain('npm run start');
  });

  it('pins the live pairing and revocation copy in both languages', () => {
    const liveKeys = [
      'hostAgentChannelReady',
      'hostAgentChannelRecommended',
      'hostAgentChannelTemporary',
      'hostAgentSessionSummaryLabel',
      'hostAgentActiveCodesLabel',
      'hostAgentActiveSessionsLabel',
      'hostAgentChannelLabel',
      'hostAgentCodeTtlLabel',
      'hostAgentCustomOriginLabel',
      'hostAgentCustomOriginInvalid',
      'hostAgentPairGenerate',
      'hostAgentPairBlockedNoTailscale',
      'hostAgentPairQrAlt',
      'hostAgentPairUrlCopy',
      'hostAgentPairUrlCopied',
      'hostAgentPairUrlCopyFailed',
      'hostAgentOneTimeCodeLabel',
      'hostAgentExpiresLabel',
      'hostAgentRevokeAll',
      'hostAgentRevokeConfirm',
      'hostAgentRevokeCancel',
    ] as const;
    for (const key of liveKeys) {
      expect(en[key]).toBeTruthy();
      expect(zh[key]).toBeTruthy();
    }

    for (const messages of [zh, en]) {
      expect(messages.hostAgentCodeTtlSeconds).toContain('{{seconds}}');
      expect(messages.hostAgentPairCodeLifetimeNote).toContain('{{seconds}}');
      expect(messages.hostAgentRevokeSuccess).toContain('{{codes}}');
      expect(messages.hostAgentRevokeSuccess).toContain('{{sessions}}');
      expect(messages.hostAgentPairListenerNote).toContain('LIFE_INDEX_REMOTE_AUTH_ENABLED=1');
      expect(messages.hostAgentCustomOriginInvalid).toContain('https://');
      for (const key of ['hostAgentRemoteLongTermDesc', 'hostAgentCustomHttpsDesc'] as const) {
        expect(messages[key]).toMatch(/pair|配对/i);
      }
    }
    expect(zh.hostAgentRevokeDesc).toContain('公开链接');
    expect(en.hostAgentRevokeDesc).toMatch(/Public Link/);
    expect(zh.hostAgentRemoteQuickLinkNote).toContain('npm run remote-link:start');
    expect(en.hostAgentRemoteQuickLinkNote).toContain('npm run remote-link:start');
  });

  it('retires every planned-for-v1.1 remote string', () => {
    const zhAny = zh as Record<string, unknown>;
    const enAny = en as Record<string, unknown>;
    for (const key of [
      'hostAgentPlannedV11Badge',
      'hostAgentPairingPlannedBody',
      'hostAgentChannelV1Available',
    ]) {
      expect(zhAny[key]).toBeUndefined();
      expect(enAny[key]).toBeUndefined();
    }

    const remoteKey = /^(publicLink|hostAgent)/;
    for (const messages of [zh, en]) {
      const stale = Object.entries(messages)
        .filter(([key, value]) => remoteKey.test(key) && /v1\.1|规划中|planned/i.test(value))
        .map(([key]) => key);
      expect(stale).toEqual([]);
    }
  });

  it('unifies system-page tree naming on the plain-language archive tree', () => {
    expect(zh.diagnosticNavIndexTree).toBe('目录树');
    expect(en.diagnosticNavIndexTree).toBe('Archive Tree');
    expect(zh.indexTreeDiagnostics).toBe('目录树');
    expect(en.indexTreeDiagnostics).toBe('Archive Tree');
  });

  it('speaks plainly about the diary archive instead of internal engine jargon', () => {
    expect(zh.healthHealthyDesc).not.toContain('CLI 核心引擎');
    expect(zh.healthCenterSubtitle).toContain('日记档案');
    expect(en.healthHealthyDesc).not.toMatch(/CLI core engine/i);
    expect(zh.studioSubtitle).not.toContain('模块化人文体验空间');
    expect(zh.dataDoctorSubtitle).not.toContain('派生产物');
    expect(zh.indexTreeDiscoverDesc).not.toContain('确定性导航');
    expect(zh.indexTreeNavigateDesc).not.toContain('日志指针');
    expect(zh.moduleIndexTreeBrief).not.toContain('确定性');
    // The orbit console header subtitles speak about the AI companion, not "宿主 agent".
    expect(zh.orbitConnectedSubtitle).toBe('AI 伴侣已就绪。');
    expect(zh.orbitOfflineSubtitle).toBe('未连接 AI 伴侣。');
    expect(zh.orbitCheckingSubtitle).toBe('正在确认 AI 伴侣状态…');
    expect(en.orbitConnectedSubtitle).toBe('AI companion is ready.');
    expect(en.orbitOfflineSubtitle).toBe('No AI companion connected.');
    expect(en.orbitCheckingSubtitle).toBe('Checking AI companion status…');
    const zhAny = zh as Record<string, unknown>;
    const enAny = en as Record<string, unknown>;
    // The developer contract slab was removed from Orbit Studio entirely.
    expect(zhAny.studioExtensibilityTitle).toBeUndefined();
    expect(enAny.studioExtensibilityTitle).toBeUndefined();
    expect(zhAny.orbitConnectGuideBody).toBeUndefined();
    expect(enAny.orbitConnectGuideBody).toBeUndefined();
  });
});
