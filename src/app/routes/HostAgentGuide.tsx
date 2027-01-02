import { useEffect } from 'react';
import { useLocation } from 'react-router';
import { ExternalHarnessSection } from '@/components/host-agent/ExternalHarnessSection';
import { HostAgentConnectionSection } from '@/components/host-agent/HostAgentConnectionSection';
import { OrbitCompanionSection } from '@/components/host-agent/OrbitCompanionSection';
import { RemotePairingSection } from '@/components/host-agent/RemotePairingSection';
import { useTranslation } from '@/hooks/useTranslation';

/** /maintenance/host-agent — each section owns its domain's state. */
export default function HostAgentGuide() {
  const { t } = useTranslation();
  const { hash } = useLocation();

  useEffect(() => {
    if (!hash) return;
    const id = hash.slice(1);
    if (!id) return;
    const target = document.getElementById(id);
    if (target && typeof target.scrollIntoView === 'function') {
      target.scrollIntoView({ behavior: 'auto', block: 'start' });
    }
  }, [hash]);

  return (
    <div className="space-y-4" data-testid="host-agent-control-plane">
      <p className="text-sm leading-relaxed text-[var(--color-secondary)] font-narrative">
        {t('hostAgentGuideDesc')}
      </p>

      <HostAgentConnectionSection>
        <OrbitCompanionSection />
      </HostAgentConnectionSection>
      <RemotePairingSection />
      <ExternalHarnessSection />
    </div>
  );
}
