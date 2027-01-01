/** The seven topics Life Index CLI documents; the only ones the GUI lets people pick. */
export const TOPICS = [
  { key: 'work', labelKey: 'topicWork' },
  { key: 'learn', labelKey: 'topicLearn' },
  { key: 'health', labelKey: 'topicHealth' },
  { key: 'relation', labelKey: 'topicRelation' },
  { key: 'think', labelKey: 'topicThink' },
  { key: 'create', labelKey: 'topicCreate' },
  { key: 'life', labelKey: 'topicLife' },
] as const;

export type TopicKey = (typeof TOPICS)[number]['key'];
export const TOPIC_KEYS: readonly TopicKey[] = TOPICS.map((topic) => topic.key);
