// Shareable lesson links: a teacher copies a link, the class opens the same view (same organ,
// camera, selection, layers, cut, x-ray, isolation). The view itself is the viewer's view state
// (render/viewstate.mjs); this file only puts it in a URL and reads it back.
// Plain functions, no DOM: covered by src/scripts/tests/link.test.mjs.
import { parseViewState } from '../render/viewstate.mjs';

export const VIEW_PARAM = 'view';
// Links are pasted in chats and e-mails: refuse anything far bigger than a real view state.
const MAX_PARAM_LENGTH = 2000;

/**
 * The link to share for a view state: the page address with only `?view=<state as JSON>`.
 * Other parameters (?dev, ?model, ?organ) are left out: the state already names the organ.
 * @param {object} state from viewer.getViewState()
 * @param {string} pageHref the current page, for example location.href
 */
export function viewLink(state, pageHref) {
  const url = new URL(pageHref);
  url.search = '';
  url.hash = '';
  url.searchParams.set(VIEW_PARAM, JSON.stringify(state));
  return url.href;
}

/**
 * The view state carried by a page address, checked like everything that comes from outside.
 * @param {string} search location.search, for example '?view=%7B...%7D'
 * @returns {object | null} the clean state, or null when there is none or it is unusable
 */
export function readViewParam(search) {
  const text = new URLSearchParams(search).get(VIEW_PARAM);
  if (!text || text.length > MAX_PARAM_LENGTH) return null;
  return parseViewState(text);
}
