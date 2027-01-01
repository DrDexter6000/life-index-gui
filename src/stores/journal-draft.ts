import { create } from 'zustand';
import { immer } from 'zustand/middleware/immer';

export interface JournalMetadata {
  title: string;
  date: string;
  topics: string[];
  moods: string[];
  people: string[];
  location: string;
  weather: string;
  project: string;
  abstract?: string;
  tags?: string[];
  links?: string[];
}

/** Values a lookup or the AI put in, kept apart from what the person typed. */
export interface FilledMetadata {
  values: Partial<JournalMetadata>;
  /** The text the AI read, so later edits can be noticed; null until the AI has filled. */
  body: string | null;
}

/** True while a field still holds exactly what was filled in for the person. */
export function isStillFilled(
  metadata: JournalMetadata,
  filled: FilledMetadata | null | undefined,
  field: keyof JournalMetadata,
): boolean {
  const value = filled?.values[field];
  return Boolean(value?.length) && JSON.stringify(value) === JSON.stringify(metadata[field]);
}

/** True once the text says something else than what the AI read. Spacing does not count. */
export function isFilledTextEdited(filled: FilledMetadata | null | undefined, content: string): boolean {
  return filled?.body != null && filled.body.replace(/\s+/g, '') !== content.replace(/\s+/g, '');
}

interface JournalDraftState {
  content: string;
  metadata: JournalMetadata;
  filled: FilledMetadata | null;
  isDirty: boolean;
  lastSaved: Date | null;
  /** A save outlives the page that started it, so its state lives here. */
  saving: boolean;
  /** How a save ended after its page was left: where the entry is, an error, or a neutral notice. */
  leftSaveOutcome:
    | { to: string; state?: Record<string, unknown> }
    | { error: string }
    | { notice: string; noticeLink?: string }
    | null;
}

interface JournalDraftActions {
  setContent: (content: string) => void;
  updateMetadata: (metadata: Partial<JournalMetadata>) => void;
  /** Put looked-up or AI values in; `body` is the text the AI read. */
  fillMetadata: (values: Partial<JournalMetadata>, body?: string) => void;
  setFilled: (filled: FilledMetadata | null) => void;
  addTopic: (topic: string) => void;
  removeTopic: (topic: string) => void;
  addMood: (mood: string) => void;
  removeMood: (mood: string) => void;
  addPerson: (person: string) => void;
  removePerson: (person: string) => void;
  setLocation: (location: string) => void;
  setWeather: (weather: string) => void;
  setProject: (project: string) => void;
  refreshDateIfPristine: () => void;
  markAsSaved: () => void;
  reset: () => void;
}

function createDefaultMetadata(): JournalMetadata {
  const now = new Date();
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, '0');
  const day = String(now.getDate()).padStart(2, '0');

  return {
    title: '',
    date: `${year}-${month}-${day}`,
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
}

export const useJournalDraftStore = create<JournalDraftState & JournalDraftActions>()(
  immer((set) => ({
    content: '',
    metadata: createDefaultMetadata(),
    filled: null,
    isDirty: false,
    lastSaved: null,
    saving: false,
    leftSaveOutcome: null,

    setContent: (content) =>
      set((state) => {
        state.content = content;
        state.isDirty = true;
      }),

    updateMetadata: (metadata) =>
      set((state) => {
        Object.assign(state.metadata, metadata);
        state.isDirty = true;
      }),

    fillMetadata: (values, body) =>
      set((state) => {
        Object.assign(state.metadata, values);
        state.filled = {
          values: { ...state.filled?.values, ...values },
          body: body ?? state.filled?.body ?? null,
        };
        state.isDirty = true;
      }),

    setFilled: (filled) =>
      set((state) => {
        state.filled = filled;
      }),

    addTopic: (topic) =>
      set((state) => {
        if (!state.metadata.topics.includes(topic)) {
          state.metadata.topics.push(topic);
          state.isDirty = true;
        }
      }),

    removeTopic: (topic) =>
      set((state) => {
        state.metadata.topics = state.metadata.topics.filter((t) => t !== topic);
        state.isDirty = true;
      }),

    addMood: (mood) =>
      set((state) => {
        if (!state.metadata.moods.includes(mood)) {
          state.metadata.moods.push(mood);
          state.isDirty = true;
        }
      }),

    removeMood: (mood) =>
      set((state) => {
        state.metadata.moods = state.metadata.moods.filter((m) => m !== mood);
        state.isDirty = true;
      }),

    addPerson: (person) =>
      set((state) => {
        if (!state.metadata.people.includes(person)) {
          state.metadata.people.push(person);
          state.isDirty = true;
        }
      }),

    removePerson: (person) =>
      set((state) => {
        state.metadata.people = state.metadata.people.filter((p) => p !== person);
        state.isDirty = true;
      }),

    setLocation: (location) =>
      set((state) => {
        state.metadata.location = location;
        state.isDirty = true;
      }),

    setWeather: (weather) =>
      set((state) => {
        state.metadata.weather = weather;
        state.isDirty = true;
      }),

    setProject: (project) =>
      set((state) => {
        state.metadata.project = project;
        state.isDirty = true;
      }),

    refreshDateIfPristine: () =>
      set((state) => {
        if (!state.isDirty && state.content === '') {
          state.metadata.date = createDefaultMetadata().date;
        }
      }),

    markAsSaved: () =>
      set((state) => {
        state.isDirty = false;
        state.lastSaved = new Date();
      }),

    reset: () =>
      set((state) => {
        state.content = '';
        state.metadata = createDefaultMetadata();
        state.filled = null;
        state.isDirty = false;
        state.lastSaved = null;
      }),
  }))
);
