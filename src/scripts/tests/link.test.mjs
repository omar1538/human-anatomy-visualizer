// Tests for shareable lesson links (scripts/share/link.mjs).
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readViewParam, viewLink, VIEW_PARAM } from '../share/link.mjs';
import { captureViewState } from '../render/viewstate.mjs';

const v = (x, y, z) => ({ x, y, z });
const state = captureViewState({
  camera: { position: v(0.01, 0.45, 0.3), target: v(-0.022, 0.446, -0.023) },
  selection: 'mitral_valve',
  systems: ['chambers', 'valves', 'cardiac_veins'],
  isSystemVisible: (s) => s !== 'cardiac_veins',
  slice: { axis: 'z', position: 0.5, flip: false },
  xray: true,
  isolated: null,
  organ: 'heart',
});
const PAGE = 'https://example.test/anatomy/index.html?dev&organ=lungs#about';

describe('shareable links', () => {
  test('the link keeps the page address and carries only the view', () => {
    const url = new URL(viewLink(state, PAGE));
    assert.equal(url.origin + url.pathname, 'https://example.test/anatomy/index.html');
    assert.deepEqual([...url.searchParams.keys()], [VIEW_PARAM]);
    assert.equal(url.hash, '');
  });

  test('round trip: opening the link gives back the same view', () => {
    const link = viewLink(state, PAGE);
    const back = readViewParam(new URL(link).search);
    assert.equal(back.organ, 'heart');
    assert.equal(back.selection, 'mitral_valve');
    assert.deepEqual(back.hidden, ['cardiac_veins']);
    assert.deepEqual(back.camera, state.camera);
    assert.deepEqual(back.slice, state.slice);
    assert.equal(back.xray, true);
    assert.equal(back.isolated, null);
  });

  test('the link is short enough to paste anywhere', () => {
    assert.ok(viewLink(state, PAGE).length < 600, `${viewLink(state, PAGE).length} characters`);
  });

  test('no view, a broken view or an oversized one gives null', () => {
    assert.equal(readViewParam(''), null);
    assert.equal(readViewParam('?organ=lungs'), null);
    assert.equal(readViewParam('?view=not-json'), null);
    assert.equal(readViewParam(`?view=${encodeURIComponent('{"v":99}')}`), null);
    const huge = encodeURIComponent(JSON.stringify({ hidden: Array(500).fill('valves') }));
    assert.equal(readViewParam(`?view=${huge}`), null);
  });

  test('a view from a link is checked: unsafe parts are dropped', () => {
    const evil = { organ: '../../etc', selection: '<img onerror=x>', xray: true };
    const back = readViewParam(`?view=${encodeURIComponent(JSON.stringify(evil))}`);
    assert.deepEqual(back, { xray: true });
  });
});
