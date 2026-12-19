// Track C: tests for the "AR features" list (ui/arFeatures.mjs).
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { AR_FEATURES, featureReport } from '../render/xr-features.mjs';
import { FEATURES, countStates, featureStates, unsupportedReason } from '../ui/arFeatures.mjs';

const ALL = AR_FEATURES.map((f) => f.id);
const IDLE = {
  surfaceUnderReticle: false,
  anchored: false,
  lightEstimate: false,
  depthOcclusion: false,
  planes: 0,
  meshes: 0,
  handsTracked: 0,
  marker: 'searching',
  label: 'in-scene',
};
const status = ({ active = true, enabledFeatures = ALL, requested = ALL, live = {} } = {}) => ({
  active,
  features: featureReport({ enabledFeatures }, requested),
  live: { ...IDLE, ...live },
});
const stateOf = (s, id) => featureStates(s).find((f) => f.id === id).state;

describe('AR features list', () => {
  test('covers exactly the features the AR session asks for, in English and French', () => {
    assert.deepEqual(FEATURES.map((f) => f.id).sort(), [...ALL].sort());
    for (const f of FEATURES) {
      for (const lang of ['en', 'fr']) {
        assert.equal(f[lang].length, 2, `${f.id} ${lang}: name and use`);
        assert.ok(f[lang].every((text) => text.trim()));
      }
    }
  });

  test('before any session everything is unknown', () => {
    for (const s of [null, undefined, { active: false, features: [], live: IDLE }]) {
      assert.equal(countStates(featureStates(s)).unknown, FEATURES.length);
    }
  });

  test('granted but idle is ready, and each live sign turns its own feature to used', () => {
    const signs = {
      'hit-test': { surfaceUnderReticle: true },
      anchors: { anchored: true },
      'light-estimation': { lightEstimate: true },
      'depth-sensing': { depthOcclusion: true },
      'plane-detection': { planes: 2 },
      'mesh-detection': { meshes: 1 },
      'hand-tracking': { handsTracked: 1 },
      'image-tracking': { marker: 'tracked' },
      layers: { label: 'layer' },
    };
    for (const [id, live] of Object.entries(signs)) {
      assert.equal(stateOf(status(), id), 'ready', `${id} idle`);
      assert.equal(stateOf(status({ live }), id), 'used', `${id} working`);
      const used = featureStates(status({ live })).filter((f) => f.state === 'used');
      assert.deepEqual(used.map((f) => f.id).sort(), [id, 'dom-overlay'].sort());
    }
  });

  test('refused, not asked for, and a browser that does not say', () => {
    const some = status({ enabledFeatures: ['hit-test'] });
    assert.equal(stateOf(some, 'anchors'), 'refused');
    assert.equal(stateOf(status({ requested: ['hit-test'] }), 'anchors'), 'unknown');
    const silent = status({ enabledFeatures: null, live: { planes: 1 } });
    assert.equal(stateOf(silent, 'plane-detection'), 'used', 'in use proves it');
    assert.equal(stateOf(silent, 'anchors'), 'unknown');
    assert.equal(stateOf(silent, 'dom-overlay'), 'unknown');
  });

  test('after the session nothing is in use', () => {
    const ended = status({ active: false, live: { planes: 3, anchored: true } });
    assert.equal(countStates(featureStates(ended)).used, 0);
    assert.equal(stateOf(ended, 'anchors'), 'ready');
  });

  test('says the first thing missing for AR', () => {
    const why = (arSupported, hasWebXR, hasBinding) =>
      unsupportedReason({ arSupported, hasWebXR, hasBinding });
    assert.equal(why(true, true, true), null);
    assert.equal(why(false, false, false), 'no-webxr');
    assert.equal(why(false, true, false), 'no-binding');
    assert.equal(why(false, true, true), 'no-device');
  });
});
