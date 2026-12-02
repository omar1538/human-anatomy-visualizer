// Track C: tests for Quiz mode's logic (scripts/quiz/quizEngine.mjs) and saved progress
// (scripts/quiz/progress.mjs), with the real quiz.json and organs.json.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  availableQuestions,
  createSession,
  isFindAnswer,
  organOfQuestion,
  shuffle,
  SESSION_LENGTH,
} from '../quiz/quizEngine.mjs';
import { createProgress } from '../quiz/progress.mjs';

// organs.json may start with a byte-order mark (code 0xFEFF): drop it before parsing.
const readJSON = (path) => {
  const text = readFileSync(new URL(path, import.meta.url), 'utf8');
  return JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text);
};
const bank = readJSON('../../assets/data/quiz.json');
const meta = Object.fromEntries(readJSON('../../assets/data/organs.json').map((r) => [r.id, r]));

// Deterministic "random" numbers, so a test always gets the same order.
function seeded(seed = 1) {
  let s = seed;
  return () => {
    s = (s * 16807) % 2147483647;
    return (s - 1) / 2147483646;
  };
}

const q = {
  find: { id: 'f', type: 'find-it', organId: 'lv', choices: [], answer: 'lv' },
  findGroup: { id: 'fg', type: 'find-it', organId: 'valves', choices: [], answer: 'valves' },
  name: {
    id: 'n',
    type: 'name-it',
    organId: 'lv',
    choices: ['lv', 'rv', 'la', 'ra'],
    answer: 'lv',
  },
  mcq: {
    id: 'm',
    type: 'mcq',
    organId: 'lv',
    choices: [{ en: 'A' }, { en: 'B' }, { en: 'C' }, { en: 'D' }],
    answer: 2,
  },
};
const tinyMeta = {
  lv: { id: 'lv', organ: 'heart', system: 'chambers' },
  mitral: { id: 'mitral', organ: 'heart', system: 'valves' },
  valves: { id: 'valves', organ: 'heart', system: 'valves' },
  lobe: { id: 'lobe', organ: 'lungs', system: 'lobes' },
};

describe('the real question bank', () => {
  test('every question in quiz.json can be asked', () => {
    const usable = availableQuestions(bank, meta);
    assert.equal(usable.length, bank.length, 'no question is dropped as malformed');
  });

  test('each type has questions', () => {
    for (const type of ['find-it', 'name-it', 'mcq']) {
      assert.ok(availableQuestions(bank, meta, { type }).length > 0, type);
    }
  });

  test('every question is about a structure that exists in organs.json', () => {
    for (const question of bank) assert.ok(meta[question.organId], question.id);
  });
});

describe('availableQuestions', () => {
  const small = [
    q.find,
    { ...q.name, id: 'lung_q', organId: 'lobe', choices: ['lobe', 'lv'], answer: 'lobe' },
  ];

  test('keeps to the organ on screen', () => {
    const ids = (organ) => availableQuestions(small, tinyMeta, { organ }).map((x) => x.id);
    assert.deepEqual(ids('heart'), ['f']);
    assert.deepEqual(ids('lungs'), ['lung_q']);
    assert.deepEqual(ids(null), ['f', 'lung_q'], 'no organ known: every question');
  });

  test('keeps questions whose structure has no organ field (data contract v1)', () => {
    const v1 = { lv: { id: 'lv', system: 'chambers' } };
    assert.equal(availableQuestions([q.find], v1, { organ: 'lungs' }).length, 1);
  });

  test('filters by type and by id', () => {
    const all = [q.find, q.name, q.mcq];
    assert.deepEqual(
      availableQuestions(all, tinyMeta, { type: 'mcq' }).map((x) => x.id),
      ['m'],
    );
    assert.deepEqual(
      availableQuestions(all, tinyMeta, { ids: ['n', 'f'] }).map((x) => x.id),
      ['f', 'n'],
    );
  });

  test('drops malformed questions instead of failing', () => {
    const bad = [
      { id: 'x', type: 'unknown' },
      { id: 'y', type: 'name-it', choices: ['a', 'b'], answer: 'c' },
      { id: 'z', type: 'mcq', choices: [{ en: 'A' }], answer: 0 },
      null,
    ];
    assert.deepEqual(availableQuestions(bad, tinyMeta), []);
    assert.deepEqual(availableQuestions(undefined, tinyMeta), []);
  });

  test('finds the organ of a question', () => {
    assert.equal(organOfQuestion(q.find, tinyMeta), 'heart');
    assert.equal(organOfQuestion({ organId: 'missing' }, tinyMeta), null);
  });
});

describe('isFindAnswer', () => {
  test('the asked structure is right, another one is wrong', () => {
    assert.equal(isFindAnswer(q.find, 'lv', tinyMeta), true);
    assert.equal(isFindAnswer(q.find, 'mitral', tinyMeta), false);
    assert.equal(isFindAnswer(q.find, null, tinyMeta), false);
  });

  test('any part of an asked group or organ is right', () => {
    assert.equal(isFindAnswer(q.findGroup, 'mitral', tinyMeta), true);
    const findHeart = { ...q.find, answer: 'heart' };
    assert.equal(isFindAnswer(findHeart, 'lv', tinyMeta), true);
    assert.equal(isFindAnswer(findHeart, 'lobe', tinyMeta), false);
  });
});

describe('createSession', () => {
  test('asks at most SESSION_LENGTH questions, each once', () => {
    const session = createSession(availableQuestions(bank, meta), { random: seeded(3) });
    assert.equal(session.length, SESSION_LENGTH);
    const seen = new Set();
    while (!session.finished) {
      seen.add(session.current().id);
      session.skip();
    }
    assert.equal(seen.size, SESSION_LENGTH);
  });

  test('a short bank gives a short session', () => {
    assert.equal(createSession([q.find, q.mcq]).length, 2);
    assert.equal(createSession([]).finished, true);
  });

  test('scores right and wrong answers of every type', () => {
    const session = createSession([q.find, q.name, q.mcq], { random: seeded(7) });
    const answers = { 'find-it': 'lv', 'name-it': 'lv' };
    let right = 0;
    while (!session.finished) {
      const current = session.current();
      // mcq: answer is the index of the right choice after this session's shuffle.
      const given = current.type === 'mcq' ? current.answer : answers[current.type];
      assert.deepEqual(session.answer(given, tinyMeta), { correct: true });
      right += 1;
      session.next();
    }
    assert.equal(session.score, right);
    assert.deepEqual(session.missed(), []);
  });

  test('shuffling the choices keeps the right answer right', () => {
    for (let seed = 1; seed < 30; seed += 1) {
      const [asked] = [createSession([q.mcq], { random: seeded(seed) }).current()];
      assert.deepEqual(asked.choices[asked.answer], { en: 'C' }, `seed ${seed}`);
      assert.deepEqual(q.mcq.choices[q.mcq.answer], { en: 'C' }, 'the bank is not changed');
    }
  });

  test('a wrong answer, a skip and "show me" count as missed', () => {
    const session = createSession([q.find, q.name, q.mcq], { random: seeded(2) });
    session.answer('not-it', tinyMeta);
    session.next();
    session.skip();
    session.answer(null, tinyMeta); // "Show me" on a find-it, or no answer
    session.next();
    assert.equal(session.finished, true);
    assert.equal(session.score, 0);
    assert.equal(session.missed().length, 3);
  });

  test('a second answer to the same question is ignored', () => {
    const session = createSession([q.find]);
    assert.deepEqual(session.answer('rv', tinyMeta), { correct: false });
    assert.equal(session.answer('lv', tinyMeta), null);
    assert.equal(session.score, 0);
  });

  test('next() does not move on before an answer', () => {
    const session = createSession([q.find, q.mcq]);
    session.next();
    assert.equal(session.index, 0);
  });

  test('counts right answers per type', () => {
    const session = createSession([q.find, q.mcq], { random: seeded(5) });
    while (!session.finished) {
      const current = session.current();
      session.answer(current.type === 'find-it' ? 'lv' : (current.answer + 1) % 4, tinyMeta);
      session.next();
    }
    assert.deepEqual(session.byType(), {
      'find-it': { right: 1, total: 1 },
      mcq: { right: 0, total: 1 },
    });
  });
});

describe('shuffle', () => {
  test('keeps every item and does not change the input', () => {
    const input = [1, 2, 3, 4, 5];
    const out = shuffle(input, seeded(9));
    assert.deepEqual([...out].sort(), input);
    assert.deepEqual(input, [1, 2, 3, 4, 5]);
  });
});

describe('progress saved on the device', () => {
  const fakeStorage = () => {
    const data = new Map();
    return { getItem: (k) => data.get(k) ?? null, setItem: (k, v) => data.set(k, v) };
  };

  test('starts empty', () => {
    assert.deepEqual(createProgress(fakeStorage()).get('heart'), {
      best: null,
      bestOf: null,
      played: 0,
      missed: [],
    });
  });

  test('keeps the best score per organ, compared as a share', () => {
    const storage = fakeStorage();
    const progress = createProgress(storage);
    assert.equal(progress.record('heart', { score: 6, total: 10, missed: ['a'] }).newBest, true);
    assert.equal(progress.record('heart', { score: 5, total: 10, missed: [] }).newBest, false);
    assert.equal(progress.record('heart', { score: 9, total: 10, missed: ['b'] }).newBest, true);
    const heart = createProgress(storage).get('heart'); // read back, as after a reload
    assert.equal(heart.best, 9);
    assert.equal(heart.bestOf, 10);
    assert.equal(heart.played, 3);
    assert.deepEqual(heart.missed, ['b']);
    assert.equal(createProgress(storage).get('lungs').played, 0, 'organs are separate');
  });

  test('a retry of missed questions does not count for the best score', () => {
    const progress = createProgress(fakeStorage());
    progress.record('heart', { score: 5, total: 10, missed: ['a', 'b'] });
    const retry = progress.record('heart', {
      score: 2,
      total: 2,
      missed: [],
      countsForBest: false,
    });
    assert.equal(retry.newBest, false);
    assert.equal(progress.get('heart').best, 5);
    assert.deepEqual(progress.get('heart').missed, []);
  });

  test('blocked or broken storage does not break the quiz', () => {
    const blocked = {
      getItem: () => {
        throw new Error('blocked');
      },
      setItem: () => {
        throw new Error('blocked');
      },
    };
    const progress = createProgress(blocked);
    assert.equal(progress.get('heart').played, 0);
    progress.record('heart', { score: 3, total: 10, missed: [] });
    assert.equal(progress.get('heart').best, 3, 'kept in memory until the page closes');

    const garbage = fakeStorage();
    garbage.setItem('hav.quiz.v1', '{not json');
    assert.equal(createProgress(garbage).get('heart').played, 0);
  });
});
