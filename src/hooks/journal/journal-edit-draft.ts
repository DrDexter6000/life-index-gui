/** The edit form's draft of a stored entry, and the change set it amounts to. */
import { stripTitleHeading, withTitleHeading } from '@/lib/journal-heading';
import type { JournalDetail, UpdateJournalRequest } from '@/lib/api-client';

export type JournalEditField =
  | 'title'
  | 'date'
  | 'content'
  | 'abstract'
  | 'topics'
  | 'moods'
  | 'tags'
  | 'people'
  | 'location'
  | 'weather'
  | 'project'
  | 'links';

export type JournalEditDraft = Record<JournalEditField, string>;

const journalEditFields: JournalEditField[] = [
  'title',
  'date',
  'content',
  'abstract',
  'topics',
  'moods',
  'tags',
  'people',
  'location',
  'weather',
  'project',
  'links',
];

/** A fragment is the user's own words: only its plain facts can be corrected. */
export const FRAGMENT_EDIT_FIELDS: ReadonlySet<JournalEditField> = new Set(['date', 'location', 'links']);

type JournalTextRequestField = {
  [K in keyof UpdateJournalRequest]-?: UpdateJournalRequest[K] extends string | undefined ? K : never;
}[keyof UpdateJournalRequest];

const journalEditRequestFields: Record<JournalEditField, JournalTextRequestField> = {
  title: 'title',
  date: 'date',
  content: 'contentReplace',
  abstract: 'abstract',
  topics: 'topic',
  moods: 'mood',
  tags: 'tags',
  people: 'people',
  location: 'location',
  weather: 'weather',
  project: 'project',
  links: 'links',
};

/** Fields the CLI splits on ASCII commas; people also type 、 and ，. */
const LIST_EDIT_FIELDS: ReadonlySet<JournalEditField> = new Set(['topics', 'moods', 'tags', 'people']);

export function splitListInput(value: string): string[] {
  return value.split(/[,，、\n]/).map((item) => item.trim()).filter(Boolean);
}

function normalizeListInput(value: string): string {
  return splitListInput(value).join(', ');
}

export function toggleListItem(value: string, item: string): string {
  const items = splitListInput(value);
  return (items.includes(item) ? items.filter((entry) => entry !== item) : [...items, item]).join(', ');
}

export function normalizeJournalEditDraft(journal: JournalDetail): JournalEditDraft {
  const title = journal.title ?? '';
  const { body } = stripTitleHeading(journal.content ?? '', title);
  return {
    title,
    date: journal.date ?? '',
    content: body,
    abstract: journal.abstract ?? '',
    topics: (journal.topics ?? []).join(', '),
    moods: (journal.moods ?? []).join(', '),
    tags: (journal.tags ?? []).join(', '),
    people: (journal.people ?? []).join(', '),
    location: journal.location ?? '',
    weather: journal.weather ?? '',
    project: journal.project ?? '',
    links: (journal.links ?? []).join(', '),
  };
}

export function buildJournalEditDiff(
  snapshot: JournalEditDraft,
  draft: JournalEditDraft,
  options?: { restoreLeadingHeading?: boolean; isFragment?: boolean },
): UpdateJournalRequest {
  const diff: UpdateJournalRequest = {};
  for (const field of journalEditFields) {
    if (draft[field] !== snapshot[field]) {
      const requestField = journalEditRequestFields[field];
      diff[requestField] = LIST_EDIT_FIELDS.has(field) ? normalizeListInput(draft[field]) : draft[field];
    }
  }
  if (
    options?.restoreLeadingHeading
    && (diff.contentReplace !== undefined || diff.title !== undefined)
    && draft.title.trim()
  ) {
    diff.contentReplace = withTitleHeading(draft.content, draft.title);
  }
  // CLI v2.0.0 E0504 requires paired weather whenever location changes.
  // A fragment has no weather of its own and refuses one.
  if (
    !options?.isFragment
    && diff.location !== undefined
    && diff.weather === undefined
    && draft.weather.trim().length > 0
  ) {
    diff.weather = draft.weather;
  }
  return diff;
}
