import { useTranslation } from '@/hooks/useTranslation';

export type TimeOfDayBucket = 'morning' | 'afternoon' | 'night' | 'lateNight';

export function getTimeOfDayBucket(date: Date = new Date()): TimeOfDayBucket {
  const hour = date.getHours();
  if (hour >= 6 && hour < 12) return 'morning';
  if (hour >= 12 && hour < 18) return 'afternoon';
  if (hour >= 18 && hour < 24) return 'night';
  return 'lateNight';
}

function getGreetingKeys(): { cn: string; en: string } {
  const bucket = getTimeOfDayBucket();
  if (bucket === 'morning') {
    return { cn: 'chronologicalGreetingMorningCn', en: 'chronologicalGreetingMorningEn' };
  }
  if (bucket === 'afternoon') {
    return { cn: 'chronologicalGreetingAfternoonCn', en: 'chronologicalGreetingAfternoonEn' };
  }
  if (bucket === 'night') {
    return { cn: 'chronologicalGreetingNightCn', en: 'chronologicalGreetingNightEn' };
  }
  return { cn: 'chronologicalGreetingLateNightCn', en: 'chronologicalGreetingLateNightEn' };
}

/**
 * ChronologicalGreetings — time-aware BIS write-page greeting, in the current language.
 * Switches copy based on the hour of day, matching the original prototype.
 */
export function ChronologicalGreetings() {
  const { t, lang } = useTranslation();
  const keys = getGreetingKeys();
  const isEnglish = lang === 'en';

  return (
    <div className="home-greeting relative text-center px-8 max-[640px]:px-4">
      {/* Radial backdrop */}
      <div
        className="absolute inset-0 rounded-3xl pointer-events-none"
        style={{
          background: 'radial-gradient(ellipse 70% 60% at 50% 50%, rgba(0,0,0,0.2) 0%, rgba(0,0,0,0.12) 50%, transparent 80%)',
        }}
      />
      <p
        data-testid="chronological-greeting"
        className={`li-page-title relative ${isEnglish ? 'home-greeting-title--en' : ''}`}
        style={{
          fontFamily: 'var(--font-narrative)',
        }}
      >
        {t(isEnglish ? keys.en : keys.cn)}
      </p>
    </div>
  );
}
