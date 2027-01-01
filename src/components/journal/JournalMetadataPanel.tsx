import { Link } from 'react-router';
import { Slab } from '@/components/surface';
import { TopicBadge } from '@/components/celestial/TopicBadge';
import { MoodTag } from '@/components/celestial/MoodTag';
import { formatDate, formatWeather, formatWordCount } from '@/lib/formatters';
import { useTranslation } from '@/hooks/useTranslation';

interface JournalMetadataPanelProps {
  metadata: {
    date: string;
    topics: string[];
    moods: string[];
    people: string[];
    tags?: string[];
    abstract?: string;
    location?: string;
    weather?: string;
    project?: string;
    links?: string[];
    wordCount: number;
  };
  /**
   * The page header already shows date, location, weather, moods and topics:
   * render only the rest, as a hairline footer instead of a card.
   */
  hideHeaderFields?: boolean;
}

/** Same tag typed twice (any casing) counts once; the first spelling is kept. */
function uniqueTags(tags: string[]): string[] {
  const byKey = new Map<string, string>();
  for (const raw of tags) {
    const tag = raw.trim();
    const key = tag.toLowerCase();
    if (tag && !byKey.has(key)) byKey.set(key, tag);
  }
  return [...byKey.values()];
}

function TagLinks({ tags }: { tags: string[] }) {
  return (
    <div className="flex flex-wrap gap-2">
      {tags.map((tag) => (
        <Link
          key={tag}
          to={`/recall?q=${encodeURIComponent(tag)}`}
          className="px-3 py-1 bg-[var(--color-ether-surface-ghost)] text-[var(--color-cyan)] rounded-full text-xs border border-white/[0.06] transition-opacity duration-300 hover:opacity-80"
          style={{ fontFamily: 'var(--font-order)' }}
        >
          #{tag}
        </Link>
      ))}
    </div>
  );
}

function PeopleLinks({ people }: { people: string[] }) {
  return (
    <div className="flex flex-wrap gap-2">
      {people.map((person) => (
        <Link
          key={person}
          to={`/recall?person=${encodeURIComponent(person)}`}
          className="px-3 py-1 bg-[var(--color-ether-surface-ghost)] text-[var(--color-primary)] rounded-full text-xs border border-white/[0.06] transition-opacity duration-300 hover:opacity-80"
        >
          {person}
        </Link>
      ))}
    </div>
  );
}

/** Web addresses open in a new tab; anything else stays plain text. */
function SafeLinks({ links }: { links: string[] }) {
  return (
    <div className="flex flex-col items-start gap-1.5">
      {links.map((link, i) => {
        const href = link.trim();
        return /^https?:\/\//i.test(href) ? (
          <a
            key={i}
            href={href}
            target="_blank"
            rel="noopener noreferrer"
            className="text-[var(--color-cyan)] hover:text-[var(--color-gold)] text-xs underline underline-offset-2 transition-colors break-all line-clamp-2"
          >
            {href}
          </a>
        ) : (
          <span key={i} className="text-[var(--color-secondary)] text-xs break-all line-clamp-2">
            {link}
          </span>
        );
      })}
    </div>
  );
}

/** Thin divider line between metadata groups */
function Divider() {
  return <div className="h-px bg-white/[0.06] my-5" />;
}

/** Metadata row label with Material Symbols icon */
function MetaLabel({ icon, text }: { icon: string; text: string }) {
  return (
    <div className="flex items-center gap-1.5 text-[0.6875rem] text-[var(--color-secondary)] uppercase tracking-wider mb-2">
      <span className="material-symbols-outlined text-sm">{icon}</span>
      <span>{text}</span>
    </div>
  );
}

/** Metadata value text */
function MetaValue({ children }: { children: React.ReactNode }) {
  return <div className="text-sm text-[var(--color-primary)] font-medium">{children}</div>;
}

/**
 * JournalMetadataPanel — 日志元数据面板
 * Compact two-column grid layout with visual grouping.
 */
export function JournalMetadataPanel({ metadata, hideHeaderFields = false }: JournalMetadataPanelProps) {
  const { t, lang } = useTranslation();
  const hasLocationOrWeather = Boolean(metadata.location || metadata.weather);
  const hasPeople = metadata.people.length > 0;
  const tags = uniqueTags(metadata.tags ?? []);
  const links = (metadata.links ?? []).filter((link) => link.trim());
  const hasTags = tags.length > 0;
  const hasAbstract = Boolean(metadata.abstract && metadata.abstract.trim());
  const hasProject = Boolean(metadata.project);
  const hasLinks = links.length > 0;

  if (hideHeaderFields) {
    const hasWords = metadata.wordCount > 0;
    if (!hasAbstract && !hasTags && !hasPeople && !hasProject && !hasLinks && !hasWords) return null;
    return (
      <section
        data-testid="journal-metadata-footer"
        data-surface-tier="ruled"
        aria-label={t('metadata')}
        className="li-ruled space-y-5 pt-5"
      >
        {hasAbstract && (
          <div data-testid="journal-metadata-abstract">
            <MetaLabel icon="subject" text={t('abstractLabel')} />
            <p className="text-sm leading-relaxed text-[var(--color-secondary)]">{metadata.abstract}</p>
          </div>
        )}
        {hasTags && (
          <div data-testid="journal-metadata-tags">
            <MetaLabel icon="tag" text={t('tagsLabel')} />
            <TagLinks tags={tags} />
          </div>
        )}
        {hasPeople && (
          <div>
            <MetaLabel icon="group" text={t('people')} />
            <PeopleLinks people={metadata.people} />
          </div>
        )}
        {hasLinks && (
          <div>
            <MetaLabel icon="link" text={t('linksLabel')} />
            <SafeLinks links={links} />
          </div>
        )}
        {(hasProject || hasWords) && (
          <div className="flex flex-wrap gap-x-10 gap-y-4">
            {hasProject && (
              <div>
                <MetaLabel icon="folder_open" text={t('project')} />
                <MetaValue>{metadata.project}</MetaValue>
              </div>
            )}
            {hasWords && (
              <div>
                <MetaLabel icon="edit_note" text={t('words')} />
                <MetaValue>{formatWordCount(metadata.wordCount, lang)}</MetaValue>
              </div>
            )}
          </div>
        )}
      </section>
    );
  }

  return (
    <Slab intent="stage" className="p-6">
      {/* Header */}
      <div className="flex items-center gap-2 mb-5">
        <span className="material-symbols-outlined text-lg text-[var(--color-secondary)]">data_object</span>
        <h3 className="text-sm font-semibold text-[var(--color-primary)]">{t('metadata')}</h3>
      </div>

      <div className="space-y-0">
        {/* Row 1: Date + Word Count */}
        <div className="grid grid-cols-2 max-[640px]:grid-cols-1 gap-4">
          {metadata.date && (
            <div>
              <MetaLabel icon="calendar_today" text={t('date')} />
              <MetaValue>{formatDate(metadata.date, lang)}</MetaValue>
            </div>
          )}
          {metadata.wordCount > 0 && (
            <div>
              <MetaLabel icon="edit_note" text={t('words')} />
              <MetaValue>{formatWordCount(metadata.wordCount, lang)}</MetaValue>
            </div>
          )}
        </div>

        {/* Abstract */}
        {hasAbstract && <Divider />}
        {hasAbstract && (
          <div data-testid="journal-metadata-abstract">
            <MetaLabel icon="subject" text={t('abstractLabel')} />
            <p className="text-sm leading-relaxed text-[var(--color-secondary)]">
              {metadata.abstract}
            </p>
          </div>
        )}

        {/* Tags section */}
        {(metadata.topics.length > 0 || metadata.moods.length > 0 || hasTags) && <Divider />}

        {metadata.topics.length > 0 && (
          <div>
            <MetaLabel icon="label" text={t('topics')} />
            <div className="flex flex-wrap gap-2">
              {metadata.topics.map((topic) => (
                <Link
                  key={topic}
                  to={`/recall?topic=${encodeURIComponent(topic)}`}
                  className="transition-opacity duration-300 hover:opacity-80"
                >
                  <TopicBadge topic={topic} />
                </Link>
              ))}
            </div>
          </div>
        )}

        {metadata.moods.length > 0 && (
          <div className={metadata.topics.length > 0 ? 'mt-4' : ''}>
            <MetaLabel icon="mood" text={t('moods')} />
            <div className="flex flex-wrap gap-2">
              {metadata.moods.map((mood) => (
                <MoodTag key={mood} mood={mood} />
              ))}
            </div>
          </div>
        )}

        {hasTags && (
          <div
            data-testid="journal-metadata-tags"
            className={metadata.topics.length > 0 || metadata.moods.length > 0 ? 'mt-4' : ''}
          >
            <MetaLabel icon="tag" text={t('tagsLabel')} />
            <TagLinks tags={tags} />
          </div>
        )}

        {/* People */}
        {hasPeople && <Divider />}
        {hasPeople && (
          <div>
            <MetaLabel icon="group" text={t('people')} />
            <PeopleLinks people={metadata.people} />
          </div>
        )}

        {/* Context: Location + Weather + Project */}
        {(hasLocationOrWeather || hasProject) && <Divider />}
        {hasLocationOrWeather && (
          <div className="grid grid-cols-2 max-[640px]:grid-cols-1 gap-4">
            {metadata.location && (
              <div>
                <MetaLabel icon="location_on" text={t('locationLabel')} />
                <MetaValue>{metadata.location}</MetaValue>
              </div>
            )}
            {metadata.weather && (
              <div>
                <MetaLabel icon="partly_cloudy_day" text={t('weatherLabel')} />
                <MetaValue>{formatWeather(metadata.weather, lang)}</MetaValue>
              </div>
            )}
          </div>
        )}

        {hasProject && (
          <div className={hasLocationOrWeather ? 'mt-4' : ''}>
            <MetaLabel icon="folder_open" text={t('project')} />
            <MetaValue>{metadata.project}</MetaValue>
          </div>
        )}

        {/* Links */}
        {hasLinks && <Divider />}
        {hasLinks && (
          <div>
            <MetaLabel icon="link" text={t('linksLabel')} />
            <SafeLinks links={links} />
          </div>
        )}
      </div>
    </Slab>
  );
}
