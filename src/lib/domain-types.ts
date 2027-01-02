/**
 * GUI presentation domain types shared by `api-client` and `v1-contract`.
 *
 * Leaf module: it imports nothing, so neither consumer can form a cycle.
 */

export type EntryKind = 'journal' | 'fragment' | 'digest';

export interface LinkedEntryRef {
  id: string;
  relPath?: string;
  title: string;
  date?: string;
  entryKind?: EntryKind;
}

export type BacklinksStatus = 'resolved' | 'empty' | 'unindexed';

export interface JournalAttachment {
  relPath: string;
  filename: string;
  contentType: string;
  sizeBytes: number | null;
}

export interface JournalSummary {
  id: string;
  relPath?: string;
  title: string;
  date: string;
  abstract: string | null;
  /** Display excerpt — derived from abstract or title */
  excerpt?: string;
  topics: string[];
  moods: string[];
  people: string[];
  tags: string[];
  location: string | null;
  project: string | null;
  entryKind?: EntryKind;
  attachmentCount?: number;
  matchLevel?: string;
  confidence?: string | number;
  matchedWordings?: string[];
  matchedIn?: string[];
}

export interface JournalDetail {
  id: string;
  entryId?: string;
  relPath?: string;
  title: string;
  date: string;
  content: string;
  abstract: string | null;
  topics: string[];
  moods: string[];
  people: string[];
  tags?: string[];
  location: string | null;
  weather: string | null;
  project: string | null;
  links: string[];
  wordCount: number;
  attachments: JournalAttachment[];
  entryKind?: EntryKind;
  backlinkedBy?: LinkedEntryRef[];
  backlinksStatus?: BacklinksStatus;
  sourceFragments?: LinkedEntryRef[];
  relatedEntries?: string[];
  /** Titles/dates for `relatedEntries`, resolved by the backend. */
  relatedEntryRefs?: LinkedEntryRef[];
  /** Subset of `relatedEntries` that currently live in recoverable deleted storage. */
  deletedRelatedEntries?: string[];
  digestRevision?: number;
  digestFileSha256?: string;
}

export interface DeletedEntryItem {
  id: string;
  relPath: string;
  title: string;
  date: string;
  entryKind: EntryKind;
  deletedAt: string | null;
}

export type DeletedJournalSummary = DeletedEntryItem;

export interface DeletedEntriesResponse {
  items: DeletedJournalSummary[];
  totalMatches: number;
  totalFound: number;
  hasMore: boolean;
  sort: string;
}
