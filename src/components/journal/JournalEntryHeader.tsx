import { Link } from 'react-router';
import { useTranslation } from '@/hooks/useTranslation';
import type { JournalDetail } from '@/lib/api-client';
import { formatDateParts, formatWeather, getTopicName, getWeatherIcon } from '@/lib/formatters';

interface JournalEntryHeaderProps {
  journal: JournalDetail;
  isEditable: boolean;
  canDelete: boolean;
  onEdit: () => void;
  onDelete: () => void;
}

/** Kind, title and actions, then the date pillar with place, weather, moods and topics. */
export function JournalEntryHeader({
  journal,
  isEditable,
  canDelete,
  onEdit,
  onDelete,
}: JournalEntryHeaderProps) {
  const { t, lang } = useTranslation();
  const entryKind = journal.entryKind ?? 'journal';
  const entryKindLabel =
    entryKind === 'fragment'
      ? t('entryKindBadgeFragment')
      : entryKind === 'digest'
        ? t('entryKindBadgeDigest')
        : t('entryKindBadgeJournal');
  const isFragmentDuplicateTitle = Boolean(
    entryKind === 'fragment'
    && journal.title?.trim()
    && journal.content?.trim()
    && journal.content.trim().startsWith(journal.title.trim().replace(/[….]+$/, '').trim()),
  );

  return (
    <div className="mb-8">
      <p
        data-testid="journal-entry-kind-badge"
        data-entry-kind={entryKind}
        className="li-panel-kicker mb-2 text-[var(--color-gold)] opacity-85"
      >
        {entryKindLabel}
      </p>
      <div className="flex items-start justify-between gap-4">
        {!isFragmentDuplicateTitle ? (
          <h1 className="mb-5 flex-1 text-3xl font-normal leading-snug tracking-wide text-[var(--color-primary)] font-divine">
            {journal.title}
          </h1>
        ) : (
          <div className="mb-3 flex-1" />
        )}
        {isEditable && (
          <div className="flex flex-shrink-0 items-center gap-2">
            <button
              type="button"
              aria-label={t('editJournal')}
              onClick={onEdit}
              className="cursor-pointer rounded-xl bg-[var(--color-ether-surface-ghost)] p-3 text-[var(--color-muted)] transition-colors duration-300 hover:bg-[var(--color-ether-control)] hover:text-[var(--color-gold)]"
              title={t('edit')}
            >
              <span className="material-symbols-outlined text-lg">edit</span>
            </button>
            {canDelete && (
              <button
                type="button"
                data-testid="journal-delete-button"
                aria-label={t('deleteJournal')}
                onClick={onDelete}
                className="cursor-pointer rounded-xl bg-[var(--color-ether-surface-ghost)] p-3 text-[var(--color-muted)] transition-colors duration-300 hover:bg-[var(--color-ether-control)] hover:text-[var(--color-coral)]"
                title={t('deleteJournal')}
              >
                <span className="material-symbols-outlined text-lg">delete_outline</span>
              </button>
            )}
          </div>
        )}
      </div>

      {/* Date + meta — magazine-style */}
      <div className="flex items-center gap-5">
        {/* Date pillar */}
        {journal.date && (() => {
          const { monthAbbr, dayNum, year } = formatDateParts(journal.date);
          return (
            <div className="flex flex-col items-center gap-0.5 border-r border-white/[0.08] pr-5">
              <span className="text-xs uppercase tracking-widest font-order" style={{ color: 'var(--color-gold)' }}>
                {monthAbbr}
              </span>
              <span className="text-3xl font-light leading-none font-divine" style={{ color: 'var(--color-primary)' }}>
                {dayNum}
              </span>
              <span className="text-xs tracking-wider font-order" style={{ color: 'var(--color-muted)' }}>
                {year}
              </span>
            </div>
          );
        })()}

        {/* Meta row — location · weather */}
        <div className="flex flex-col gap-1.5">
          <div className="flex flex-wrap items-center gap-2.5 text-sm" style={{ color: 'var(--color-secondary)' }}>
            {journal.location && (
              <span className="flex items-center gap-1">
                <span className="material-symbols-outlined text-sm">location_on</span>
                <span>{journal.location}</span>
              </span>
            )}
            {journal.weather && (
              <>
                {journal.location && <span className="text-xs text-[var(--color-muted)]">·</span>}
                <span className="flex items-center gap-1">
                  <span className="material-symbols-outlined text-sm">{getWeatherIcon(journal.weather)}</span>
                  <span>{formatWeather(journal.weather, lang)}</span>
                </span>
              </>
            )}
          </div>

          {/* Moods | Tags */}
          {(journal.moods.length > 0 || journal.topics.length > 0) && (
            <div className="flex flex-wrap items-center gap-2 text-sm">
              {journal.moods.length > 0 && (
                <span className="flex items-center gap-1" style={{ color: 'var(--color-secondary)' }}>
                  <span className="material-symbols-outlined text-sm">mood</span>
                  <span>{journal.moods.join(' · ')}</span>
                </span>
              )}
              {journal.moods.length > 0 && journal.topics.length > 0 && (
                <span className="text-[var(--color-muted)]">|</span>
              )}
              {journal.topics.length > 0 && (
                <div className="flex flex-wrap items-center gap-3">
                  {journal.topics.map((topic) => (
                    <Link
                      key={topic}
                      to={`/recall?topic=${encodeURIComponent(topic)}`}
                      className="text-xs opacity-75 transition-opacity duration-300 hover:opacity-100 font-order"
                      style={{
                        color: 'var(--color-cyan)',
                        letterSpacing: '0.04em',
                      }}
                    >
                      #{getTopicName(topic, lang)}
                    </Link>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      {entryKind === 'fragment' && (
        <p className="mt-4 text-xs text-[var(--color-muted)] font-order">
          {t('fragmentBodyImmutableHint')}
        </p>
      )}
    </div>
  );
}
