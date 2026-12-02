// Track C: matching for the structure search (search.mjs). No DOM here, so Node can test it.

/**
 * Lower case, no accents, ligatures spelled out, punctuation as spaces: "Cœur" -> "coeur",
 * "Ventricule_gauche" -> "ventricule gauche". Lets a student type without accents.
 */
export function normalize(text) {
  return String(text ?? '')
    .toLowerCase()
    .replace(/œ/g, 'oe')
    .replace(/æ/g, 'ae')
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

// 0 = the whole name, 1 = the name starts with it, 2 = every typed word starts a word of the
// name ("left vent"), 3 = found somewhere inside. null = no match. Lower is better.
function rank(name, query, words) {
  if (!name) return null;
  if (name === query) return 0;
  if (name.startsWith(query)) return 1;
  const nameWords = name.split(' ');
  if (words.every((w) => nameWords.some((n) => n.startsWith(w)))) return 2;
  if (name.includes(query)) return 3;
  return null;
}

/**
 * Finds the structures whose name matches what the user typed, best first.
 * Names are searched in the interface language, then in the other languages, then the id.
 * @param {Record<string, object>} meta organs.json indexed by id
 * @param {string} query what the user typed
 * @param {object} [options]
 * @param {string} [options.lang] interface language, 'en' or 'fr'
 * @param {string | null} [options.organ] organ on screen: records of other organs are left out
 * (records without an `organ` field are always kept, as in data contract v1)
 * @param {number} [options.limit] most results returned (default 8)
 * @returns {{ id: string, record: object, lang: string | null }[]} `lang` is the language of the
 * name that matched (null when only the id matched)
 */
export function searchRecords(meta, query, { lang = 'en', organ = null, limit = 8 } = {}) {
  const q = normalize(query);
  if (!q) return [];
  const words = q.split(' ');
  const hits = [];
  for (const [id, record] of Object.entries(meta ?? {})) {
    if (organ && record?.organ && record.organ !== organ) continue;
    const names = record?.name;
    const langs =
      names && typeof names === 'object'
        ? [lang, ...Object.keys(names).filter((l) => l !== lang)]
        : [lang];
    let best = null;
    langs.forEach((l, order) => {
      const text = typeof names === 'string' ? names : names?.[l];
      const r = rank(normalize(text), q, words);
      if (r !== null && (!best || r < best.rank)) best = { rank: r, order, lang: l };
    });
    if (!best) {
      const r = rank(normalize(id), q, words);
      if (r !== null) best = { rank: r, order: langs.length, lang: null };
    }
    if (best) hits.push({ id, record, ...best, label: normalize(displayName(record, id, lang)) });
  }
  hits.sort(
    (a, b) =>
      a.rank - b.rank ||
      a.order - b.order ||
      a.label.length - b.label.length ||
      a.label.localeCompare(b.label),
  );
  return hits.slice(0, limit).map(({ id, record, lang: l }) => ({ id, record, lang: l }));
}

/** The record's name in `lang`, falling back to English, then to the id. */
export function displayName(record, id, lang = 'en') {
  const name = record?.name;
  if (typeof name === 'string' && name) return name;
  return name?.[lang] || name?.en || id;
}
