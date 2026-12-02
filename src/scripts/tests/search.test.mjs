// Track C: tests for the structure search matching (scripts/ui/searchMatch.mjs).
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { normalize, searchRecords, displayName } from '../ui/searchMatch.mjs';

// The real heart records, indexed by id as loadOrganIndex does.
const records = JSON.parse(
  readFileSync(new URL('../../assets/data/organs.json', import.meta.url), 'utf8'),
);
const heart = Object.fromEntries(records.map((r) => [r.id, r]));

const ids = (hits) => hits.map((h) => h.id);

describe('normalize', () => {
  test('drops case, accents and ligatures', () => {
    assert.equal(normalize('Cœur'), 'coeur');
    assert.equal(normalize('Cavités et parois'), 'cavites et parois');
    assert.equal(normalize('  Valve   MITRALE '), 'valve mitrale');
  });

  test('turns punctuation and underscores into spaces', () => {
    assert.equal(normalize('left_ventricle'), 'left ventricle');
    assert.equal(normalize("l'oreillette-droite"), 'l oreillette droite');
  });

  test('accepts missing values', () => {
    assert.equal(normalize(undefined), '');
    assert.equal(normalize(null), '');
  });
});

describe('searchRecords with the real organs.json', () => {
  test('every record can be found by its own English and French name', () => {
    for (const r of records) {
      for (const lang of ['en', 'fr']) {
        const hits = searchRecords(heart, r.name[lang], { lang, limit: 50 });
        assert.equal(hits[0]?.id, r.id, `${lang} "${r.name[lang]}" should come first`);
      }
    }
  });

  test('finds the left ventricle from the start of each word', () => {
    assert.equal(searchRecords(heart, 'left vent')[0].id, 'left_ventricle');
    assert.equal(searchRecords(heart, 'ventricule g', { lang: 'fr' })[0].id, 'left_ventricle');
  });

  test('ignores accents typed or not', () => {
    const plain = ids(searchRecords(heart, 'cavites', { lang: 'fr' }));
    const accented = ids(searchRecords(heart, 'cavités', { lang: 'fr' }));
    assert.ok(plain.includes('chambers'));
    assert.deepEqual(plain, accented);
  });

  test('an empty or blank query gives nothing', () => {
    assert.deepEqual(searchRecords(heart, ''), []);
    assert.deepEqual(searchRecords(heart, '   '), []);
  });

  test('respects the limit', () => {
    assert.ok(searchRecords(heart, 'a', { limit: 3 }).length <= 3);
  });
});

describe('searchRecords ranking and languages', () => {
  const meta = {
    aorta: { id: 'aorta', organ: 'heart', name: { en: 'Aorta', fr: 'Aorte' } },
    aortic_valve: {
      id: 'aortic_valve',
      organ: 'heart',
      name: { en: 'Aortic valve', fr: 'Valve aortique' },
    },
    left_atrium: {
      id: 'left_atrium',
      organ: 'heart',
      name: { en: 'Left atrium', fr: 'Oreillette gauche' },
    },
    trachea: { id: 'trachea', organ: 'lungs', name: { en: 'Trachea', fr: 'Trachée' } },
    old_record: { id: 'old_record', name: 'Old record' }, // v1 style: no organ, plain name
  };

  test('a whole-name match comes before a prefix match', () => {
    assert.deepEqual(ids(searchRecords(meta, 'aorta')), ['aorta']);
    assert.deepEqual(ids(searchRecords(meta, 'aort')).slice(0, 2), ['aorta', 'aortic_valve']);
  });

  test('a word-start match comes before a match inside a word', () => {
    // "valve" starts a word of "Valve aortique"; nothing else contains it.
    assert.deepEqual(ids(searchRecords(meta, 'valve', { lang: 'fr' })), ['aortic_valve']);
  });

  test('finds a structure through the other language and says which one matched', () => {
    const [hit] = searchRecords(meta, 'oreillette', { lang: 'en' });
    assert.equal(hit.id, 'left_atrium');
    assert.equal(hit.lang, 'fr');
    assert.equal(searchRecords(meta, 'left atrium', { lang: 'en' })[0].lang, 'en');
  });

  test('falls back to the id when no name matches', () => {
    const [hit] = searchRecords(meta, 'left_atr');
    assert.equal(hit.id, 'left_atrium');
  });

  test('keeps to the organ on screen, but keeps records without an organ', () => {
    assert.deepEqual(ids(searchRecords(meta, 'trachea', { organ: 'heart' })), []);
    assert.deepEqual(ids(searchRecords(meta, 'trachea', { organ: 'lungs' })), ['trachea']);
    assert.deepEqual(ids(searchRecords(meta, 'trachea', { organ: null })), ['trachea']);
    assert.deepEqual(ids(searchRecords(meta, 'old', { organ: 'lungs' })), ['old_record']);
  });

  test('accepts a missing or empty index', () => {
    assert.deepEqual(searchRecords(undefined, 'heart'), []);
    assert.deepEqual(searchRecords({}, 'heart'), []);
  });
});

describe('displayName', () => {
  test('uses the language, then English, then the id', () => {
    const r = { name: { en: 'Aorta', fr: 'Aorte' } };
    assert.equal(displayName(r, 'aorta', 'fr'), 'Aorte');
    assert.equal(displayName({ name: { en: 'Aorta' } }, 'aorta', 'fr'), 'Aorta');
    assert.equal(displayName({}, 'aorta', 'fr'), 'aorta');
    assert.equal(displayName({ name: 'Old' }, 'old', 'fr'), 'Old');
  });
});
