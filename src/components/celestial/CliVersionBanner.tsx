import { useEffect, useState } from 'react';
import { systemAPI } from '@/lib/api-client';
import type { SystemHandshakeData } from '@/api';
import { useTranslation } from '@/hooks/useTranslation';

/**
 * Reader-first CLI v2.1.0 startup version banner.
 *
 * Self-contained (no QueryClient coupling). Stays completely silent during
 * compatible sessions, offline static preview, and unit tests; surfaces an
 * unmistakable upgrade banner only when `/api/v1/system/handshake` explicitly
 * reports an incompatible CLI (`upgrade_required === true`).
 */
export function CliVersionBanner() {
  const { t } = useTranslation();
  const [handshake, setHandshake] = useState<SystemHandshakeData | null>(null);

  useEffect(() => {
    if (import.meta.env.MODE === 'test') return;
    let cancelled = false;
    void systemAPI
      .getHandshake()
      .then((result) => {
        if (!cancelled) setHandshake(result);
      })
      .catch(() => {
        // Offline/static preview stays quiet; explicit incompatibility renders below.
      });
    return () => {
      cancelled = true;
    };
  }, []);

  if (!handshake || (!handshake.upgrade_required && handshake.status !== 'incompatible')) {
    return null;
  }

  const current = handshake.repo_version ?? handshake.package_version ?? 'unknown';
  const minimum = handshake.minimum_repo_version ?? '2.1.0';

  return (
    <div
      role="alert"
      data-testid="cli-version-incompatible-banner"
      className="relative z-40 mx-auto mb-4 max-w-3xl px-4"
    >
      <div className="rounded-xl border border-[var(--color-coral)]/45 bg-[var(--color-ether-surface)] px-5 py-3.5 text-sm text-[var(--color-primary)]">
        <p className="font-medium text-[var(--color-coral)]">
          {t('cliIncompatibleBannerTitle')}
        </p>
        <p className="mt-1 text-xs leading-relaxed text-[var(--color-secondary)]">
          {handshake.error?.message || t('cliIncompatibleBannerDesc', { current, minimum })}
        </p>
      </div>
    </div>
  );
}
