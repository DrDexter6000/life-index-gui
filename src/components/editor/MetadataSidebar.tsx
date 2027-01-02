import { useState } from 'react';
import { GlassCard } from '@/components/celestial/GlassCard';
import { TopicPicker } from '@/components/editor/TopicPicker';
import { MetadataProposalHeader } from '@/components/editor/MetadataProposalHeader';
import { useTranslation } from '@/hooks/useTranslation';
import { DateField } from '@/components/surface/DateField';
import { TITLE_MAX_LENGTH } from '@/lib/journal-heading';
import {
  parseListProposal,
  useMetadataProposal,
} from '@/hooks/editor/useMetadataProposal';
import { useLocationWeatherAutofill } from '@/hooks/editor/useLocationWeatherAutofill';
import type { FilledMetadata, JournalMetadata } from '@/stores/journal-draft';

export { forgetMetadataProposal } from '@/hooks/editor/useMetadataProposal';

interface MetadataSidebarProps {
  metadata: JournalMetadata;
  draftContent?: string;
  draftScope?: string;
  onUpdate: (metadata: Partial<JournalMetadata>) => void;
  /** What a lookup or the AI has filled in so far, and the text the AI read. */
  filled?: FilledMetadata | null;
  onFill?: (values: Partial<JournalMetadata>, body?: string) => void;
  onFillingChange?: (filling: boolean) => void;
  /** The panel stays mounted while collapsed, so a running fill still lands. */
  open?: boolean;
  /** Fill by itself when opened, for entries that are not stored yet. */
  autoFill?: boolean;
  /** Raise to fill again from outside the panel. */
  refillSignal?: number;
  smartCapabilityAvailable?: boolean;
  topicMode?: TopicMode;
  fieldScope?: 'full' | 'import-review';
  /** Adds a save button at the foot of the panel on phones, where the main one has scrolled away. */
  onSave?: () => void;
  saveDisabled?: boolean;
  isSaving?: boolean;
  saveLabel?: string;
}

export type TopicMode = 'multiple' | 'single';

/** Comma-separated list that keeps the separators and spaces being typed. */
function ListInput({ id, values, onChange }: {
  id: string;
  values: string[];
  onChange: (values: string[]) => void;
}) {
  const [text, setText] = useState('');
  const typedMatches = JSON.stringify(parseListProposal(text)) === JSON.stringify(values);
  return (
    <input
      id={id}
      type="text"
      value={typedMatches ? text : values.join(', ')}
      onChange={(event) => {
        setText(event.target.value);
        onChange(parseListProposal(event.target.value));
      }}
      className="li-field-placeholder li-ether-input w-full px-4 py-2 rounded-xl text-[var(--color-primary)] text-sm placeholder:text-[var(--color-secondary)]"
    />
  );
}

/**
 * MetadataSidebar - metadata editor with transient location/weather enrichment.
 *
 * The browser only provides coordinates. Naming and weather lookup go through
 * backend adapter routes, and writing still happens through the journal save
 * contract. Smart metadata may fill only request-snapshot-empty fields that
 * remain empty; normal journal Save remains the only persistence boundary.
 */
export function MetadataSidebar({
  metadata,
  draftContent = '',
  draftScope = 'new',
  onUpdate,
  filled = null,
  onFill,
  onFillingChange,
  open = true,
  autoFill = false,
  refillSignal = 0,
  smartCapabilityAvailable = true,
  topicMode = 'multiple',
  fieldScope = 'full',
  onSave,
  saveDisabled = false,
  isSaving = false,
  saveLabel,
}: MetadataSidebarProps) {
  const { t, lang } = useTranslation();
  const isImportReviewScope = fieldScope === 'import-review';
  const fill = onFill ?? onUpdate;
  const [newPerson, setNewPerson] = useState('');
  const [newMood, setNewMood] = useState('');

  const {
    proposalReview,
    proposalContextStale,
    unfilledProposalTargets,
    metadataAgentStatus,
    metadataIssueEnvelope,
    metadataAgentCanRequest,
    metadataAgentHasDetails,
    metadataAgentDetailReason,
    metadataAgentTiming,
    isProposalPending,
    handleRequestProposal,
  } = useMetadataProposal({
    metadata,
    draftContent,
    draftScope,
    filled,
    onUpdate,
    onFill,
    onFillingChange,
    open,
    autoFill,
    refillSignal,
    smartCapabilityAvailable,
    fieldScope,
  });

  const {
    locationStatus,
    weatherStatus,
    isResolvingLocation,
    isResolvingWeather,
    queryWeatherForLocation,
    detectLocationAndWeather,
    updatePlaceOrDate,
    handleWeatherEdit,
  } = useLocationWeatherAutofill({
    metadata,
    filled,
    fieldScope,
    fill,
    onUpdate,
    t,
    lang,
  });

  const toggleTopic = (topic: string) => {
    const currentTopics = metadata.topics || [];
    if (topicMode === 'single') {
      // Single mode is exclusive: selecting a topic replaces any other, and
      // re-clicking the active topic clears the selection.
      onUpdate({ topics: currentTopics.includes(topic) ? [] : [topic] });
      return;
    }
    if (currentTopics.includes(topic)) {
      onUpdate({
        topics: currentTopics.filter((t) => t !== topic),
      });
    } else {
      onUpdate({
        topics: [...currentTopics, topic],
      });
    }
  };

  const addMood = () => {
    const moods = metadata.moods || [];
    const added = parseListProposal(newMood).filter((mood) => !moods.includes(mood));
    if (added.length > 0) onUpdate({ moods: [...moods, ...added] });
    setNewMood('');
  };

  const removeMood = (mood: string) => {
    onUpdate({
      moods: metadata.moods?.filter((m) => m !== mood) || [],
    });
  };

  const addPerson = () => {
    const people = metadata.people || [];
    const added = parseListProposal(newPerson).filter((person) => !people.includes(person));
    if (added.length > 0) onUpdate({ people: [...people, ...added] });
    setNewPerson('');
  };

  const removePerson = (person: string) => {
    onUpdate({
      people: metadata.people?.filter((p) => p !== person) || [],
    });
  };

  return (
    <GlassCard className="p-6 no-hover" hoverable={false} glowEffect={false}>
      <MetadataProposalHeader
        isImportReviewScope={isImportReviewScope}
        metadata={metadata}
        proposalReview={proposalReview}
        proposalContextStale={proposalContextStale}
        unfilledProposalTargets={unfilledProposalTargets}
        metadataAgentStatus={metadataAgentStatus}
        metadataIssueEnvelope={metadataIssueEnvelope}
        metadataAgentCanRequest={metadataAgentCanRequest}
        metadataAgentHasDetails={metadataAgentHasDetails}
        metadataAgentDetailReason={metadataAgentDetailReason}
        metadataAgentTiming={metadataAgentTiming}
        isProposalPending={isProposalPending}
        onRequestProposal={handleRequestProposal}
      />

      <div className="space-y-5">
        {/* Title */}
        <div>
          <label htmlFor="metadata-title" className="text-[var(--text-label)] text-[var(--color-muted)] mb-2 block font-order" style={{ letterSpacing: '0.08em' }}>{t('titleLabel')}</label>
          <input
            id="metadata-title"
            type="text"
            value={metadata.title || ''}
            onChange={(e) => onUpdate({ title: e.target.value })}
            placeholder={t('recordPlaceholder')}
            maxLength={TITLE_MAX_LENGTH}
            aria-describedby="metadata-title-limit"
            data-editor-title
            className="li-field-placeholder li-ether-input w-full px-4 py-2.5 rounded-xl text-[var(--color-primary)] text-sm placeholder:text-[var(--color-secondary)]"
          />
          <p
            id="metadata-title-limit"
            className="mt-1.5 text-right text-[var(--text-caption)] text-[var(--color-muted)] opacity-70"
          >
            {t('titleCharacterLimit', {
              current: (metadata.title || '').length,
              max: TITLE_MAX_LENGTH,
            })}
          </p>
        </div>

        {!isImportReviewScope && (
          <div>
            {/* Abstract */}
            <label htmlFor="metadata-abstract" className="text-[var(--text-label)] text-[var(--color-muted)] mb-2 block font-order" style={{ letterSpacing: '0.08em' }}>
              {t('abstractLabel')}
            </label>
            <textarea
              id="metadata-abstract"
              value={metadata.abstract || ''}
              onChange={(e) => onUpdate({ abstract: e.target.value })}
              rows={3}
              className="li-field-placeholder li-ether-input w-full resize-y px-4 py-2.5 rounded-xl text-[var(--color-primary)] text-sm placeholder:text-[var(--color-secondary)]"
            />
          </div>
        )}

        {/* Date */}
        <div>
          <label htmlFor="metadata-date" className="text-[var(--text-label)] text-[var(--color-muted)] mb-2 block font-order" style={{ letterSpacing: '0.08em' }}>{t('date')}</label>
          <DateField
            id="metadata-date"
            value={metadata.date}
            onCommit={(date) => updatePlaceOrDate({ date })}
            commitOnComplete
            className="li-ether-input w-full px-4 py-2.5 rounded-xl text-[var(--color-primary)] text-sm"
          />
        </div>

        {/* Topics */}
        <div>
          <p className="text-[var(--text-label)] text-[var(--color-muted)] mb-2 block font-order" style={{ letterSpacing: '0.08em' }}>{t('topics')}</p>
          <TopicPicker label={t('topics')} selected={metadata.topics || []} onToggle={toggleTopic} />
        </div>

        {!isImportReviewScope && (
          <div>
            {/* Moods */}
            <label htmlFor="metadata-mood" className="text-[var(--text-label)] text-[var(--color-muted)] mb-2 block font-order" style={{ letterSpacing: '0.08em' }}>
              {t('moods')}
            </label>
            <div className="flex gap-2 mb-2">
              <input
                id="metadata-mood"
                type="text"
                value={newMood}
                onChange={(e) => setNewMood(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && (e.preventDefault(), addMood())}
                onBlur={addMood}
                placeholder={t('moodInputPlaceholder')}
                className="li-field-placeholder li-ether-input flex-1 px-4 py-2 rounded-xl text-[var(--color-primary)] text-sm placeholder:text-[var(--color-secondary)]"
              />
              <button
                type="button"
                onClick={addMood}
                disabled={!newMood.trim()}
                aria-label={t('add')}
                className="inline-flex h-10 w-10 shrink-0 cursor-pointer items-center justify-center rounded-xl border border-white/[0.08] bg-[var(--color-ether-surface-ghost)] text-[var(--color-secondary)] transition-colors hover:border-[var(--color-gold)]/45 hover:text-[var(--color-gold)] disabled:cursor-not-allowed disabled:opacity-40"
              >
                <span className="material-symbols-outlined text-base" aria-hidden="true">add</span>
              </button>
            </div>
            <div className="flex flex-wrap gap-2">
              {metadata.moods?.map((mood) => (
                <span
                  key={mood}
                  className="inline-flex items-center gap-1 px-3 py-1 bg-[var(--color-cyan)]/20 text-[var(--color-cyan)] rounded-full text-xs border border-[var(--color-cyan)]/30"
                >
                  {mood}
                  <button
                    type="button"
                    aria-label={`${t('remove')} ${mood}`}
                    onClick={() => removeMood(mood)}
                    className="text-[var(--color-cyan)]/70 hover:text-[var(--color-cyan)] transition-colors"
                  >
                    ×
                  </button>
                </span>
              ))}
            </div>
          </div>
        )}

        {/* Tags */}
        <div>
          <label htmlFor="metadata-tags" className="text-[var(--text-label)] text-[var(--color-muted)] mb-2 block font-order" style={{ letterSpacing: '0.08em' }}>
            {t('tagsLabel')}
          </label>
          <ListInput id="metadata-tags" values={metadata.tags || []} onChange={(tags) => onUpdate({ tags })} />
        </div>

        {!isImportReviewScope && (
          <div className="grid grid-cols-2 max-[640px]:grid-cols-1 gap-4">
          {/* Location + Weather */}
          <div>
            <div className="mb-2 flex items-center justify-between gap-2">
              <label htmlFor="metadata-location" className="text-[var(--text-label)] text-[var(--color-muted)] block font-order" style={{ letterSpacing: '0.08em' }}>
                {t('locationLabel')}
              </label>
              <button
                type="button"
                data-action="detect-location"
                disabled={isResolvingLocation}
                onClick={() => void detectLocationAndWeather()}
                title={t('locationDetectHint')}
                aria-label={t('locationDetectHint')}
                className="li-ghost-btn li-ghost-btn--cyan inline-flex min-h-9 min-w-9 cursor-pointer items-center justify-center rounded-full px-2.5 max-sm:min-h-10 max-sm:min-w-10 disabled:cursor-not-allowed disabled:opacity-50 font-order"
              >
                <span className={`material-symbols-outlined text-base leading-none ${isResolvingLocation ? 'animate-spin' : ''}`} aria-hidden="true">
                  {isResolvingLocation ? 'progress_activity' : 'my_location'}
                </span>
              </button>
            </div>
            <input
              id="metadata-location"
              type="text"
              value={metadata.location || ''}
              onChange={(e) => updatePlaceOrDate({ location: e.target.value })}
              placeholder={t('locationManualPlaceholder')}
              className="li-field-placeholder li-ether-input w-full px-4 py-2.5 rounded-xl text-[var(--color-primary)] text-sm placeholder:text-[var(--color-secondary)]"
            />
            {locationStatus && (
              <p className="mt-1 text-[0.68rem] text-[var(--color-muted)] font-order">
                {locationStatus}
              </p>
            )}
          </div>

          <div>
            <div className="mb-2 flex items-center justify-between gap-2">
              <label htmlFor="metadata-weather" className="text-[var(--text-label)] text-[var(--color-muted)] block font-order" style={{ letterSpacing: '0.08em' }}>
                {t('weatherLabel')}
              </label>
              <button
                type="button"
                data-action="query-weather"
                disabled={isResolvingWeather || !(metadata.location || '').trim()}
                onClick={() => void queryWeatherForLocation(metadata.location)}
                title={t('weatherQueryHint')}
                aria-label={t('weatherQueryHint')}
                className="li-ghost-btn li-ghost-btn--cyan inline-flex min-h-9 min-w-9 cursor-pointer items-center justify-center rounded-full px-2.5 max-sm:min-h-10 max-sm:min-w-10 disabled:cursor-not-allowed disabled:opacity-45 font-order"
              >
                <span className={`material-symbols-outlined text-base leading-none ${isResolvingWeather ? 'animate-spin' : ''}`} aria-hidden="true">
                  {isResolvingWeather ? 'progress_activity' : 'partly_cloudy_day'}
                </span>
              </button>
            </div>
            <input
              id="metadata-weather"
              type="text"
              value={metadata.weather || ''}
              onChange={(e) => handleWeatherEdit(e.target.value)}
              placeholder={t('weatherPlaceholder')}
              className="li-field-placeholder li-ether-input w-full px-4 py-2.5 rounded-xl text-[var(--color-primary)] text-sm placeholder:text-[var(--color-secondary)]"
            />
            {weatherStatus && (
              <p className="mt-1 text-[0.68rem] text-[var(--color-muted)] font-order">
                {weatherStatus}
              </p>
            )}
          </div>
          </div>
        )}

        {!isImportReviewScope && (
          <div className="grid grid-cols-2 max-[640px]:grid-cols-1 gap-4">
          {/* People + Project */}
          <div>
            <label htmlFor="metadata-person" className="text-[var(--text-label)] text-[var(--color-muted)] mb-2 block font-order" style={{ letterSpacing: '0.08em' }}>{t('people')}</label>
            <div className="flex gap-2 mb-2">
              <input
                id="metadata-person"
                type="text"
                value={newPerson}
                onChange={(e) => setNewPerson(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && (e.preventDefault(), addPerson())}
                onBlur={addPerson}
                placeholder={t('people')}
                className="li-field-placeholder li-ether-input flex-1 px-4 py-2 rounded-xl text-[var(--color-primary)] text-sm placeholder:text-[var(--color-secondary)]"
              />
              <button
                type="button"
                onClick={addPerson}
                disabled={!newPerson.trim()}
                aria-label={t('add')}
                className="inline-flex h-10 w-10 shrink-0 cursor-pointer items-center justify-center rounded-xl border border-white/[0.08] bg-[var(--color-ether-surface-ghost)] text-[var(--color-secondary)] transition-colors hover:border-[var(--color-gold)]/45 hover:text-[var(--color-gold)] disabled:cursor-not-allowed disabled:opacity-40"
              >
                <span className="material-symbols-outlined text-base" aria-hidden="true">add</span>
              </button>
            </div>
            <div className="flex flex-wrap gap-2">
              {metadata.people?.map((person) => (
                <span
                  key={person}
                  className="inline-flex items-center gap-1 rounded-full border border-[var(--color-cyan)]/30 bg-[var(--color-cyan-15)] px-3 py-1 text-xs text-[var(--color-cyan)]"
                >
                  {person}
                  <button
                    type="button"
                    aria-label={`${t('remove')} ${person}`}
                    onClick={() => removePerson(person)}
                    className="text-[var(--color-muted)] hover:text-[var(--color-coral)] transition-colors"
                  >
                    ×
                  </button>
                </span>
              ))}
            </div>
          </div>

          <div>
            <label htmlFor="metadata-project" className="text-[var(--text-label)] text-[var(--color-muted)] mb-2 block font-order" style={{ letterSpacing: '0.08em' }}>{t('project')}</label>
            <input
              id="metadata-project"
              type="text"
              value={metadata.project || ''}
              onChange={(e) => onUpdate({ project: e.target.value })}
              placeholder="Project..."
              className="li-field-placeholder li-ether-input w-full px-4 py-2.5 rounded-xl text-[var(--color-primary)] text-sm placeholder:text-[var(--color-secondary)]"
            />
          </div>
          </div>
        )}

        {!isImportReviewScope && (
          <div>
            {/* Links */}
            <label htmlFor="metadata-links" className="text-[var(--text-label)] text-[var(--color-muted)] mb-2 block font-order" style={{ letterSpacing: '0.08em' }}>
              {t('linksLabel')}
            </label>
            <ListInput id="metadata-links" values={metadata.links || []} onChange={(links) => onUpdate({ links })} />
          </div>
        )}
      </div>

      {onSave && (
        <div className="mt-6 border-t border-white/[0.08] pt-4 sm:hidden">
          <button
            type="button"
            data-testid="metadata-mobile-save-button"
            data-action-state={isSaving ? 'pending' : 'idle'}
            onClick={onSave}
            disabled={saveDisabled || isSaving}
            className="li-action-btn flex min-h-12 w-full cursor-pointer items-center justify-center gap-2 whitespace-nowrap rounded-full border border-[var(--color-gold)]/30 px-6 text-sm font-medium text-[var(--color-gold)] disabled:cursor-not-allowed disabled:opacity-50 font-control"
          >
            {isSaving ? t('writeSavingAction') : saveLabel ?? t('metadataMobileSaveAction')}
          </button>
        </div>
      )}
    </GlassCard>
  );
}
