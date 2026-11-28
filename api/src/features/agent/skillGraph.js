// Related skills. A hand-written map, not a learned model: each pair says "someone who has one of
// these can usually pick up the other quickly". A related skill earns partial credit in matching,
// and the match card says so ("has Next.js, related to React").

export const RELATED_CREDIT = 0.5;

const PAIRS = [
  ['React', 'Next.js'], ['React', 'React Native'], ['React', 'Vue'], ['React', 'JavaScript'],
  ['JavaScript', 'TypeScript'], ['JavaScript', 'HTML/CSS'], ['JavaScript', 'Vue'], ['JavaScript', 'Node.js'],
  ['TypeScript', 'Next.js'], ['Node.js', 'Express'], ['Node.js', 'REST APIs'], ['Express', 'REST APIs'],
  ['PostgreSQL', 'SQL'], ['PostgreSQL', 'MongoDB'], ['SQL', 'Data Analysis'], ['Java', 'Kotlin'],
  ['Python', 'Data Analysis'], ['Machine Learning', 'LLM Apps'], ['Machine Learning', 'Data Analysis'],
  ['React Native', 'Flutter'], ['Kotlin', 'Flutter'],
  ['Figma', 'UI/UX Design'], ['Figma', 'Prototyping'], ['UI/UX Design', 'Prototyping'],
  ['Pitching', 'Public Speaking'], ['Market Research', 'Product Management'], ['Pitching', 'Product Management'],
  ['Docker', 'CI/CD'], ['Docker', 'AWS'], ['AWS', 'CI/CD'],
];

const graph = new Map();
for (const [a, b] of PAIRS) {
  for (const [from, to] of [[a, b], [b, a]]) {
    const key = from.toLowerCase();
    graph.set(key, [...(graph.get(key) ?? []), to]);
  }
}

/** Skills related to `skill` (canonical names). */
export const relatedTo = (skill) => graph.get(skill.toLowerCase()) ?? [];

/** `skills` plus everything related to them, for widening a candidate search. */
export function withRelated(skills) {
  return [...new Set(skills.flatMap((s) => [s, ...relatedTo(s)]))];
}

/**
 * How well a person covers one required skill.
 * @param has Map of lower-cased skill name -> canonical name, for one person
 * @returns { credit: 1 | 0.5 | 0, via: the related skill that earned partial credit, or null }
 */
export function skillCredit(has, required) {
  if (has.has(required.toLowerCase())) return { credit: 1, via: null };
  const via = relatedTo(required).find((s) => has.has(s.toLowerCase()));
  return via ? { credit: RELATED_CREDIT, via } : { credit: 0, via: null };
}
