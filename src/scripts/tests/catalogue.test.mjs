// Track A: tests for the organ catalogue and the organ cache (scripts/render/catalogue.mjs).
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import {
  createOrganCache,
  isOrganId,
  organCatalogue,
  organModelUrl,
} from '../render/catalogue.mjs';

const byId = (records) => Object.fromEntries(records.map((r) => [r.id, r]));

describe('organCatalogue', () => {
  test('organs.json v1.0 (no organ field): only the heart', () => {
    const meta = byId([
      { id: 'chambers', system: 'chambers' },
      { id: 'left_ventricle', system: 'chambers' },
    ]);
    assert.deepEqual(
      organCatalogue(meta).map((o) => o.id),
      ['heart'],
    );
  });

  test('the real organs.json lists the heart, and every organ it lists has a model', () => {
    const records = JSON.parse(
      readFileSync(new URL('../../assets/data/organs.json', import.meta.url), 'utf8'),
    );
    const organs = organCatalogue(byId(records));
    assert.ok(organs.some((o) => o.id === 'heart'));
    for (const { id } of organs) {
      assert.ok(
        existsSync(new URL(`../../${organModelUrl(id)}`, import.meta.url)),
        `${organModelUrl(id)} is missing`,
      );
    }
  });

  test('no metadata at all: only the heart', () => {
    assert.deepEqual(
      organCatalogue({}).map((o) => o.id),
      ['heart'],
    );
  });

  test('data contract v2: one entry per organ root record, in file order', () => {
    const meta = byId([
      { id: 'heart', organ: 'heart', system: 'heart', name: { en: 'Heart', fr: 'Cœur' } },
      { id: 'chambers', organ: 'heart', system: 'chambers' },
      { id: 'left_ventricle', organ: 'heart', system: 'chambers' },
      { id: 'lungs', organ: 'lungs', system: 'lungs', name: { en: 'Lungs', fr: 'Poumons' } },
      { id: 'lobes', organ: 'lungs', system: 'lobes' },
    ]);
    assert.deepEqual(organCatalogue(meta), [
      { id: 'heart', name: { en: 'Heart', fr: 'Cœur' } },
      { id: 'lungs', name: { en: 'Lungs', fr: 'Poumons' } },
    ]);
  });

  test('an organ record without a name falls back to its id', () => {
    const meta = byId([{ id: 'liver', organ: 'liver', system: 'liver' }]);
    assert.deepEqual(organCatalogue(meta), [{ id: 'liver', name: { en: 'liver', fr: 'liver' } }]);
  });

  test('a record with an id that is not snake_case is left out', () => {
    const meta = byId([{ id: 'Bad Id', organ: 'Bad Id' }]);
    assert.deepEqual(organCatalogue(meta), []);
  });
});

describe('organModelUrl', () => {
  test('one GLB per organ, named after its id', () => {
    assert.equal(organModelUrl('heart'), 'assets/models/heart.glb');
    assert.equal(organModelUrl('lungs'), 'assets/models/lungs.glb');
  });

  test('refuses anything that could point elsewhere (ids come from links)', () => {
    for (const bad of ['../secret', 'https://evil.test/x', 'Heart', '', null, 42]) {
      assert.equal(isOrganId(bad), false, String(bad));
      assert.throws(() => organModelUrl(bad), TypeError);
    }
  });
});

describe('createOrganCache', () => {
  const deferred = () => {
    let resolve, reject;
    const promise = new Promise((res, rej) => ((resolve = res), (reject = rej)));
    return { promise, resolve, reject };
  };

  test('loads an organ once: later requests get the same object without loading', async () => {
    let loads = 0;
    const cache = createOrganCache(async (id) => ({ id, n: ++loads }));
    const a = await cache.get('lungs');
    const b = await cache.get('lungs');
    assert.equal(a, b);
    assert.equal(loads, 1);
  });

  test('two requests during the download share it', async () => {
    const pending = deferred();
    let loads = 0;
    const cache = createOrganCache(() => (loads++, pending.promise));
    const first = cache.get('lungs');
    const second = cache.get('lungs');
    pending.resolve({ id: 'lungs' });
    assert.equal(await first, await second);
    assert.equal(loads, 1);
  });

  test('a failed download is forgotten, so the next request tries again', async () => {
    let attempt = 0;
    const cache = createOrganCache(async () => {
      attempt += 1;
      if (attempt === 1) throw new Error('offline');
      return { ok: true };
    });
    await assert.rejects(cache.get('lungs'), /offline/);
    assert.equal(cache.has('lungs'), false);
    assert.deepEqual(await cache.get('lungs'), { ok: true });
  });

  test('a loader that throws at once rejects instead of throwing', async () => {
    const cache = createOrganCache(() => {
      throw new Error('bad');
    });
    await assert.rejects(cache.get('lungs'), /bad/);
  });

  test('set() stores an organ loaded elsewhere; get() returns it without loading', async () => {
    const heart = { id: 'heart' };
    const cache = createOrganCache(() => assert.fail('must not load'));
    cache.set('heart', heart);
    assert.equal(cache.has('heart'), true);
    assert.equal(await cache.get('heart'), heart);
  });

  test('passes the progress callback to the loader', async () => {
    const seen = [];
    const cache = createOrganCache(async (id, onProgress) => {
      onProgress(0.5);
      onProgress(1);
      return { id };
    });
    await cache.get('lungs', (r) => seen.push(r));
    assert.deepEqual(seen, [0.5, 1]);
  });

  test('an invalid id is refused without loading', async () => {
    const cache = createOrganCache(() => assert.fail('must not load'));
    await assert.rejects(cache.get('../x'), TypeError);
  });
});
