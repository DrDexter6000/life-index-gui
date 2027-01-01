import { useTranslation } from '@/hooks/useTranslation';
import { TOPICS, TOPIC_KEYS } from '@/lib/topics';

interface TopicPickerProps {
  /** Accessible name, since the chips have no input to label. */
  label: string;
  selected: readonly string[];
  onToggle: (topic: string) => void;
}

/**
 * Picks from the CLI's topics. A value outside that list (written by an older
 * version or another tool) stays visible and can only be taken off.
 */
export function TopicPicker({ label, selected, onToggle }: TopicPickerProps) {
  const { t } = useTranslation();
  const foreign = selected.filter((topic) => !(TOPIC_KEYS as readonly string[]).includes(topic));
  const chips = [
    ...TOPICS.map(({ key, labelKey }) => ({ key: key as string, text: t(labelKey) })),
    ...foreign.map((key) => ({ key, text: `${key} ×` })),
  ];

  return (
    <div role="group" aria-label={label} className="flex flex-wrap gap-2">
      {chips.map(({ key, text }) => {
        const active = selected.includes(key);
        return (
          <button
            key={key}
            type="button"
            aria-pressed={active}
            onClick={() => onToggle(key)}
            className={`px-3 py-1.5 rounded-full text-xs font-medium transition-colors duration-300 ${
              active
                ? 'bg-[var(--color-gold)]/20 text-[var(--color-gold)] border border-[var(--color-gold)]/30'
                : 'bg-[var(--color-ether-surface-ghost)] text-[var(--color-muted)] border border-white/[0.06] hover:bg-[var(--color-ether-control)]'
            }`}
          >
            {text}
          </button>
        );
      })}
    </div>
  );
}
