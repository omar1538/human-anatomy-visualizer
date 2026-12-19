// Track C: what the "AR features" panel says about each WebXR feature. No DOM, so Node can test it
// (tests/arFeatures.test.mjs). The panel itself is arPanel.mjs.
// The input is viewer.arStatus() (docs/RENDERING_API.md, "AR features"): which features the session
// asked for and was granted, and what the AR mode is really using at this moment.

/**
 * Every feature, in the order of the list, with its texts and how to see in `live` that it is
 * working right now (not only granted).
 */
export const FEATURES = [
  {
    id: 'hit-test',
    inUse: (live) => live.surfaceUnderReticle === true,
    en: ['Surface detection', 'The ring sits on the real surface; a tap places the organ there'],
    fr: [
      'Détection de surface',
      "L'anneau se pose sur la surface réelle ; un toucher y place l'organe",
    ],
  },
  {
    id: 'anchors',
    inUse: (live) => live.anchored === true,
    en: ['Anchors', 'The organ stays on its real spot when you walk around'],
    fr: ['Ancres', "L'organe reste à sa place réelle quand vous vous déplacez"],
  },
  {
    id: 'light-estimation',
    inUse: (live) => live.lightEstimate === true,
    en: ['Room light', 'The organ is lit like the real room'],
    fr: ['Lumière de la pièce', "L'organe est éclairé comme la pièce réelle"],
  },
  {
    id: 'depth-sensing',
    inUse: (live) => live.depthOcclusion === true,
    en: ['Depth', 'A real object in front of the organ hides it'],
    fr: ['Profondeur', "Un objet réel devant l'organe le cache"],
  },
  {
    id: 'plane-detection',
    inUse: (live) => live.planes > 0,
    en: ['Planes', 'Floors, tables and walls are drawn as a grid'],
    fr: ['Plans', 'Les sols, tables et murs sont dessinés en grille'],
  },
  {
    id: 'mesh-detection',
    inUse: (live) => live.meshes > 0,
    en: ['Room scan', 'The shape of the room is drawn as a wireframe (headsets)'],
    fr: ['Scan de la pièce', 'La forme de la pièce est dessinée en fil de fer (casques)'],
  },
  {
    id: 'image-tracking',
    inUse: (live) => live.marker === 'tracked',
    en: ['Marker card', 'The organ stands on the printed card and follows it'],
    fr: ['Carte marqueur', "L'organe se pose sur la carte imprimée et la suit"],
  },
  {
    id: 'hand-tracking',
    inUse: (live) => live.handsTracked > 0,
    en: ['Hands', 'Pinch near the organ to grab and move it (headsets)'],
    fr: ['Mains', "Pincez près de l'organe pour le saisir et le déplacer (casques)"],
  },
  {
    id: 'layers',
    inUse: (live) => live.label === 'layer',
    en: ['Layers', "The structure's name is drawn on its own WebXR layer"],
    fr: ['Couches (layers)', 'Le nom de la structure est dessiné sur sa propre couche WebXR'],
  },
  {
    id: 'dom-overlay',
    inUse: () => true, // granted = this very panel is shown over the camera
    en: ['Interface over the camera', 'These buttons stay over the camera image'],
    fr: ['Interface sur la caméra', "Ces boutons restent par-dessus l'image de la caméra"],
  },
];

/**
 * The state of each feature:
 * - 'used': working right now;
 * - 'ready': granted by the browser, waiting (for example no card in view yet);
 * - 'refused': asked for, not granted by this browser or device;
 * - 'unknown': not asked for, the browser does not say, or AR was never started.
 * After a session ends, what was granted is still known but nothing is in use.
 * @param {{ active: boolean, features: { id: string, requested: boolean, enabled: boolean | null }[],
 *   live: object } | null | undefined} status viewer.arStatus()
 * @returns {{ id: string, state: 'used' | 'ready' | 'refused' | 'unknown' }[]}
 */
export function featureStates(status) {
  const granted = new Map((status?.features ?? []).map((f) => [f.id, f]));
  const live = status?.live ?? {};
  return FEATURES.map(({ id, inUse }) => {
    const feature = granted.get(id);
    if (!feature?.requested) return { id, state: 'unknown' };
    if (feature.enabled === false) return { id, state: 'refused' };
    // The browser may not say what it granted (enabled null): being in use still proves it. The
    // DOM overlay has no live sign of its own, so there only a clear yes counts.
    const sign = id === 'dom-overlay' ? feature.enabled === true : inUse(live);
    if (status.active && sign) return { id, state: 'used' };
    return { id, state: feature.enabled === true ? 'ready' : 'unknown' };
  });
}

/** How many features are in each state, for the summary line. */
export function countStates(states) {
  const counts = { used: 0, ready: 0, refused: 0, unknown: 0 };
  for (const { state } of states) counts[state] += 1;
  return counts;
}

/**
 * Why "View in AR" cannot start here, or null when it can. The checks go from the browser's most
 * basic support to the most specific, so the first one missing is the one worth telling.
 * @param {{ arSupported: boolean, hasWebXR: boolean, hasBinding: boolean }} support
 * @returns {null | 'no-webxr' | 'no-binding' | 'no-device'}
 */
export function unsupportedReason({ arSupported, hasWebXR, hasBinding }) {
  if (arSupported) return null;
  if (!hasWebXR) return 'no-webxr';
  if (!hasBinding) return 'no-binding';
  return 'no-device';
}
