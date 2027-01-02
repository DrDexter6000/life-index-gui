import { describe, expect, it } from 'vitest';
import type { JournalMetadata } from '@/stores/journal-draft';
import {
  evaluateMetadataProposal,
  metadataProposalRevisionIdentity,
  snapshotFieldValues,
  withoutFilledValues,
} from '@/hooks/editor/useMetadataProposal';
import { parseCoordinates } from '@/hooks/editor/useLocationWeatherAutofill';

const baseMetadata: JournalMetadata = {
  title: '',
  date: '2026-05-05',
  topics: [],
  moods: [],
  people: [],
  location: '',
  weather: '',
  project: '',
  abstract: '',
  tags: [],
  links: [],
};

describe('metadata proposal evaluation', () => {
  it('fills request-snapshot-empty fields, preserves populated ones, and reports untouched ones', () => {
    const initial = { ...baseMetadata, title: 'Manual title' };
    const baseValues = snapshotFieldValues(initial);
    const { patch, outcomes } = evaluateMetadataProposal(
      {
        title: { value: 'Proposed title' },
        project: { value: 'Proposed project' },
      },
      baseValues,
      initial,
    );

    expect(patch).toEqual({ project: 'Proposed project' });
    expect(outcomes.title).toBe('preserved');
    expect(outcomes.project).toBe('filled');
    expect(outcomes.people).toBe('not-filled');
  });

  it('never overwrites a field the person edited while the proposal was in flight', () => {
    const baseValues = snapshotFieldValues(baseMetadata);
    const concurrentlyEdited = { ...baseMetadata, project: 'User project' };
    const { patch, outcomes } = evaluateMetadataProposal(
      { project: { value: 'Proposed project' } },
      baseValues,
      concurrentlyEdited,
    );

    expect(patch).toEqual({});
    expect(outcomes.project).toBe('preserved');
  });

  it('leaves an overlong proposed title empty while still filling siblings', () => {
    const baseValues = snapshotFieldValues(baseMetadata);
    const { patch, outcomes } = evaluateMetadataProposal(
      {
        title: { value: '123456789012345678901' },
        project: { value: 'Proposed project' },
      },
      baseValues,
      baseMetadata,
    );

    expect(patch).toEqual({ project: 'Proposed project' });
    expect(outcomes.title).toBe('not-filled');
    expect(outcomes.project).toBe('filled');
  });

  it('treats values filled by an earlier lookup or proposal as empty for a new request', () => {
    const metadata = { ...baseMetadata, title: 'AI title', topics: ['work'] };
    const filled = { values: { title: 'AI title', topics: ['work'] }, body: 'draft' };

    const own = withoutFilledValues(metadata, filled);

    expect(own.title).toBe('');
    expect(own.topics).toEqual([]);
    expect(metadata.title).toBe('AI title');
  });

  it('keeps proposal-controlled fields out of the revision identity used for staleness', () => {
    const withTitle = { ...baseMetadata, title: 'A title', topics: ['work'] };

    expect(metadataProposalRevisionIdentity(withTitle, 'draft')).toBe(
      metadataProposalRevisionIdentity(baseMetadata, 'draft'),
    );
    expect(metadataProposalRevisionIdentity(withTitle, 'draft')).not.toBe(
      metadataProposalRevisionIdentity(withTitle, 'changed draft'),
    );
    expect(metadataProposalRevisionIdentity(withTitle, 'draft')).not.toBe(
      metadataProposalRevisionIdentity({ ...withTitle, date: '2026-05-06' }, 'draft'),
    );
  });
});

describe('weather lookup coordinates', () => {
  it('parses valid lat,lng pairs and rejects malformed or out-of-range values', () => {
    expect(parseCoordinates(' 6.5244, 3.3792 ')).toEqual({ lat: 6.5244, lng: 3.3792 });
    expect(parseCoordinates('6.5,3.4')).toEqual({ lat: 6.5, lng: 3.4 });
    expect(parseCoordinates('91, 0')).toBeNull();
    expect(parseCoordinates('0, 181')).toBeNull();
    expect(parseCoordinates('not coordinates')).toBeNull();
  });
});
