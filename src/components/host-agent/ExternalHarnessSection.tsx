/** Setup band: onboarding steps and the self-setup prompt for an external harness. */
import { useState } from 'react';
import { Link } from 'react-router';
import { Band, RuledGrid, Slab } from '@/components/surface';
import { useTranslation } from '@/hooks/useTranslation';
import {
  buildExternalHarnessOnboardingPrompt,
  GuideStep,
  SECONDARY_BUTTON,
  type CopyState,
} from './host-agent-guide-shared';

export function ExternalHarnessSection() {
  const { t, lang } = useTranslation();
  const [promptCopyState, setPromptCopyState] = useState<CopyState>('idle');

  return (
    <Band
      numeral="III"
      kicker={t('hostAgentSetupBandKicker')}
      title={t('hostAgentSetupBandTitle')}
      headingId="host-agent-setup-heading"
      testId="host-agent-setup-band"
    >
      <RuledGrid layout="exhibits" ariaLabel={t('hostAgentSetupBandTitle')}>
        <GuideStep number="01" title={t('hostAgentGuideStepRuntimeTitle')} body={t('hostAgentGuideStepRuntimeBody')} />
        <GuideStep number="02" title={t('hostAgentGuideStepUrlTitle')} body={t('hostAgentGuideStepUrlBody')} />
        <GuideStep number="03" title={t('hostAgentGuideStepCheckTitle')} body={t('hostAgentGuideStepCheckBody')} />
      </RuledGrid>

      <Slab intent="stage" className="mt-6 p-6 sm:p-8" testId="host-agent-onboarding-slab">
        <div className="grid grid-cols-1 gap-6 md:grid-cols-2">
          <div>
            <p className="li-panel-kicker text-[var(--color-gold)]">{t('hostAgentBuiltinOrbitKicker')}</p>
            <h3 className="mt-2 text-base text-[var(--color-primary)] font-divine">
              {t('hostAgentBuiltinOrbitTitle')}
            </h3>
            <p className="mt-2 text-sm leading-relaxed text-[var(--color-secondary)] font-narrative">
              {t('hostAgentBuiltinOrbitDesc')}
            </p>
            <pre
              className="mt-3 overflow-x-auto rounded-xl border border-[var(--color-hairline)] bg-[var(--color-ether-surface-ghost)] p-3 text-xs leading-relaxed text-[var(--color-primary)] font-order"
            >
              {`# One-command launch (GUI + Backend + Built-in Orbit)\nnpm run start   # Windows: double-click Start-LifeIndex.bat`}
            </pre>
          </div>

          <div className="md:border-l md:border-[var(--color-hairline)] md:pl-6">
            <p className="li-panel-kicker text-[var(--color-cyan)]">{t('hostAgentExternalHarnessKicker')}</p>
            <h3 className="mt-2 text-base text-[var(--color-primary)] font-divine">
              {t('hostAgentExternalHarnessTitle')}
            </h3>
            <p className="mt-2 text-sm leading-relaxed text-[var(--color-secondary)] font-narrative">
              {t('hostAgentExternalHarnessDesc')}
            </p>
            <div className="mt-4 flex flex-wrap items-center gap-3">
              <button
                type="button"
                data-testid="copy-agent-onboarding-prompt"
                onClick={() => {
                  const text = buildExternalHarnessOnboardingPrompt(lang);
                  if (typeof navigator === 'undefined' || !navigator.clipboard?.writeText) {
                    setPromptCopyState('error');
                    return;
                  }
                  void navigator.clipboard.writeText(text).then(
                    () => setPromptCopyState('copied'),
                    () => setPromptCopyState('error'),
                  );
                }}
                className={`${SECONDARY_BUTTON} font-control`}
              >
                <span className="material-symbols-outlined text-base" aria-hidden="true">content_copy</span>
                {promptCopyState === 'copied'
                  ? t('hostAgentCopyPromptSuccess')
                  : promptCopyState === 'error'
                    ? t('hostAgentCopyPromptFailed')
                    : t('hostAgentCopyPromptButton')}
              </button>
            </div>
          </div>
        </div>
      </Slab>

      <div className="mt-8 border-t border-[var(--color-hairline)] pt-5">
        <p className="text-sm leading-relaxed text-[var(--color-secondary)] font-narrative">
          {t('hostAgentGuideContractDesc')}
        </p>
        <code className="mt-2 block text-xs text-[var(--color-primary)] font-order">
          docs/HOST_AGENT_HANDOFF.md
        </code>
        <Link to="/maintenance/health" className="li-text-link mt-6">
          {t('hostAgentGuideBackToHealth')}
          <span className="li-text-link-arrow" aria-hidden="true">→</span>
        </Link>
      </div>
    </Band>
  );
}
