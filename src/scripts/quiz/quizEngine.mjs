// Track C: quiz logic, no DOM, so Node can test it (tests/quiz.test.mjs).
// Questions follow docs/DATA_CONTRACT.md (quiz.json): find-it, name-it and mcq.

export const TYPES = ['find-it', 'name-it', 'mcq'];
export const SESSION_LENGTH = 10;

/** The organ a question belongs to: its structure's `organ` field (data contract v2), or null. */
export function organOfQuestion(question, meta) {
  const record = meta?.[question?.organId];
  return record?.organ ?? null;
}

/**
 * The questions that can be asked now: well-formed, of the chosen type, and about the organ on
 * screen (questions whose structure has no `organ` field are kept, as in data contract v1).
 * @param {object[]} bank quiz.json
 * @param {Record<string, object>} meta organs.json indexed by id
 * @param {{ organ?: string | null, type?: string | null, ids?: string[] | null }} [filter]
 * `type` null = every type; `ids` = only these questions (retry the missed ones)
 */
export function availableQuestions(bank, meta, { organ = null, type = null, ids = null } = {}) {
  const wanted = ids ? new Set(ids) : null;
  return (Array.isArray(bank) ? bank : []).filter((q) => {
    if (!isValid(q)) return false;
    if (type && q.type !== type) return false;
    if (wanted && !wanted.has(q.id)) return false;
    const questionOrgan = organOfQuestion(q, meta);
    return !organ || !questionOrgan || questionOrgan === organ;
  });
}

function isValid(q) {
  if (!q || typeof q.id !== 'string' || !TYPES.includes(q.type)) return false;
  if (q.type === 'find-it') return typeof q.answer === 'string';
  if (!Array.isArray(q.choices) || q.choices.length < 2) return false;
  if (q.type === 'name-it') return q.choices.includes(q.answer);
  return Number.isInteger(q.answer) && q.answer >= 0 && q.answer < q.choices.length;
}

/** Fisher-Yates shuffle into a new array. `random` returns numbers in [0, 1). */
export function shuffle(items, random = Math.random) {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i -= 1) {
    const j = Math.floor(random() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

/**
 * Whether the structure the user clicked answers a find-it question. Clicking a part of the
 * asked group counts (the answer "valves" accepts the mitral valve), and so does any part of the
 * asked organ.
 */
export function isFindAnswer(question, pickedId, meta) {
  if (!pickedId) return false;
  if (pickedId === question.answer) return true;
  const record = meta?.[pickedId];
  return record?.system === question.answer || record?.organ === question.answer;
}

/**
 * A quiz session: a fixed list of questions asked one by one, with the score.
 * @param {object[]} questions from availableQuestions()
 * @param {{ length?: number, random?: () => number }} [options]
 */
export function createSession(questions, { length = SESSION_LENGTH, random = Math.random } = {}) {
  // Choices are shuffled per session too, so the right answer is not always in the same place.
  const list = shuffle(questions, random)
    .slice(0, length)
    .map((q) => {
      if (q.type === 'find-it') return q;
      const order = shuffle(
        q.choices.map((_, i) => i),
        random,
      );
      const choices = order.map((i) => q.choices[i]);
      const answer = q.type === 'mcq' ? order.indexOf(q.answer) : q.answer;
      return { ...q, choices, answer };
    });
  const results = []; // { question, correct, given }
  let index = 0;

  return {
    get length() {
      return list.length;
    },
    /** 0-based number of the current question; equals `length` once finished. */
    get index() {
      return index;
    },
    get finished() {
      return index >= list.length;
    },
    get score() {
      return results.filter((r) => r.correct).length;
    },
    /** The question being asked, or null once finished. */
    current() {
      return list[index] ?? null;
    },
    /** Whether the current question was already answered (then `next()` moves on). */
    answered() {
      return results.length > index;
    },
    /**
     * Answers the current question: a clicked id (find-it), a chosen id (name-it) or a choice
     * index (mcq). A second answer to the same question is ignored.
     * @returns {{ correct: boolean } | null}
     */
    answer(given, meta) {
      const q = list[index];
      if (!q || results.length > index) return null;
      const correct = q.type === 'find-it' ? isFindAnswer(q, given, meta) : given === q.answer;
      results.push({ question: q, correct, given });
      return { correct };
    },
    /** Skips the current question: counts as missed. */
    skip() {
      const q = list[index];
      if (!q) return;
      if (results.length <= index) results.push({ question: q, correct: false, given: null });
      index += 1;
    },
    next() {
      if (results.length > index) index += 1;
    },
    /** Right answers per type, for the end screen: { 'find-it': { right, total }, ... } */
    byType() {
      const out = {};
      for (const { question, correct } of results) {
        out[question.type] ??= { right: 0, total: 0 };
        out[question.type].total += 1;
        if (correct) out[question.type].right += 1;
      }
      return out;
    },
    /** Questions answered wrong or skipped, in the order they were asked. */
    missed() {
      return results.filter((r) => !r.correct).map((r) => r.question);
    },
  };
}
