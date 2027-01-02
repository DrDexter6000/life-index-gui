import { CelestialLoader } from '@/components/celestial/CelestialLoader';
import { MemoryFragments } from '@/components/celestial/MemoryFragments';
import { useTranslation } from '@/hooks/useTranslation';

/** The cover greets by the hour on the person's own clock. */
export function getHeroGreetingKey(hour: number) {
  if (hour >= 5 && hour < 12) return 'heroGreetingMorning';
  if (hour >= 12 && hour < 18) return 'heroGreetingAfternoon';
  if (hour >= 18 && hour < 22) return 'heroGreetingEvening';
  return 'heroGreetingLateNight';
}

/** Words on the cover: today's date, a short greeting and what can be written. */
export function HeroWelcomeCopy() {
  const { t, lang } = useTranslation();
  const now = new Date();
  const today = new Intl.DateTimeFormat(lang === 'en' ? 'en-US' : 'zh-CN', {
    month: 'short',
    day: 'numeric',
    weekday: 'short',
  }).format(now);

  return (
    <div className="hero-welcome-copy text-center">
      <p
        data-testid="hero-welcome-eyebrow"
        className="text-xs max-sm:text-sm text-[var(--color-gold)] tracking-[0.28em] uppercase mb-3 font-divine"
        style={{
          textShadow: '0 0 40px rgba(0,0,0,0.9), 0 0 80px rgba(0,0,0,0.6)',
        }}
      >
        {today}
      </p>
      <h1
        data-testid="hero-product-title"
        className="mx-auto max-w-lg px-4 text-balance text-[clamp(1.35rem,2.6vw,1.95rem)] max-sm:text-[clamp(1.25rem,5.8vw,1.65rem)] font-normal leading-snug tracking-[0.06em] text-[var(--color-primary)] font-divine"
        style={{
          textShadow: '0 0 40px rgba(0,0,0,0.9), 0 0 80px rgba(0,0,0,0.6), 0 0 120px rgba(0,0,0,0.3), 0 0 20px rgba(0,0,0,0.9)',
        }}
      >
        {t(getHeroGreetingKey(now.getHours()))}
      </h1>
      <p
        data-testid="hero-tagline"
        className="mx-auto mt-3 max-w-md px-6 text-balance text-sm leading-relaxed text-[var(--color-secondary)] font-narrative"
        style={{
          textShadow: '0 0 30px rgba(0,0,0,0.9), 0 0 60px rgba(0,0,0,0.6)',
        }}
      >
        {t('heroGreetingSubtitle')}
      </p>
    </div>
  );
}

/** Full-bright game-cover Hero Screen before entering the write surface. */
export function HeroScreen({ onEnter }: { onEnter: () => void }) {
  const { t } = useTranslation();
  return (
    <div
      className="hero-screen-layer"
      onClick={onEnter}
    >
      <MemoryFragments enabled={true} />
      <HeroWelcomeCopy />
      <p
        data-testid="hero-weave-prompt"
        className="hero-weave-prompt text-xs text-[var(--color-gold)] tracking-[0.12em] font-order"
        style={{
          textShadow: '0 0 30px rgba(0,0,0,0.9), 0 0 60px rgba(0,0,0,0.6), 0 0 90px rgba(0,0,0,0.3)',
        }}
      >
        {t('heroWeavePrompt')}
      </p>
    </div>
  );
}

/** A label as wide as the longer of its two wordings, so switching never moves the next button. */
export function SteadyLabel({ children, other }: { children: string; other: string }) {
  return (
    <span
      data-other-label={other}
      className="inline-grid after:invisible after:h-0 after:overflow-hidden after:content-[attr(data-other-label)]"
    >
      {children}
    </span>
  );
}

export function SavingScreen() {
  const { t } = useTranslation();
  return (
    <div className="flex items-center justify-center min-h-[60vh]">
      <CelestialLoader text={t('saving')} />
    </div>
  );
}
