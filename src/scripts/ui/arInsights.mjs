// Track C: what the AR overlay's "In the room" panel says, from viewer.arStatus().live: what the
// deeper use of each WebXR feature has found (the surface under the reticle, the distance measured
// by depth, the room light, the room's planes and mesh, anchors, cards, hands, inputs, session).
// No DOM, so Node can test it (tests/arInsights.test.mjs); the panel is arTools.mjs.

const KINDS = {
  en: {
    floor: 'floor',
    table: 'table',
    seat: 'seat',
    wall: 'wall',
    ceiling: 'ceiling',
    other: 'surface',
  },
  fr: {
    floor: 'sol',
    table: 'table',
    seat: 'siège',
    wall: 'mur',
    ceiling: 'plafond',
    other: 'surface',
  },
};

const RETICLE_KINDS = {
  en: { floor: 'flat surface', wall: 'wall', ceiling: 'ceiling', slope: 'slope' },
  fr: { floor: 'surface plane', wall: 'mur', ceiling: 'plafond', slope: 'pente' },
};

const TEXT = {
  en: {
    surface: 'Under the ring',
    aim: 'Point at a table or the floor',
    atFinger: 'taps place at the finger',
    above: (cm) => `${cm} cm above the floor`,
    distance: 'Distance',
    depthCover: (p) => `depth on ${p} % of the view`,
    tooClose: 'Too close: step back',
    light: 'Room light',
    warm: 'warm',
    neutral: 'neutral',
    cool: 'cool',
    levels: { dark: 'dark room: tracking may fail', dim: 'dim room', bright: 'well lit' },
    room: 'Room',
    floorArea: (a) => `floor ${a} m²`,
    tables: (n) => `${n} table${n === 1 ? '' : 's'}`,
    walls: (n) => `${n} wall${n === 1 ? '' : 's'}`,
    ceiling: (h) => `ceiling ${h} m`,
    scan: 'Room scan',
    meshes: (n) => `${n} mesh${n === 1 ? '' : 'es'}`,
    occluding: 'real objects hide the organ',
    anchors: 'Anchors',
    pins: (n) => `${n} pinned`,
    lost: (n) => `${n} lost`,
    saved: (n) => `${n} spot${n === 1 ? '' : 's'} remembered`,
    restored: (n) => `${n} brought back`,
    cards: 'Cards',
    cardStates: {
      tracked: 'seen',
      emulated: 'out of view',
      searching: 'not seen',
      off: 'off',
      untrackable: 'not trackable',
    },
    stand: 'stand',
    turntable: 'turntable',
    printed: (p) => `printed at ${p} %`,
    hands: 'Hands',
    handsTracked: (n) => `${n} tracked`,
    twoHands: 'two-hand pinch',
    menu: 'menu open',
    inputs: 'Inputs',
    kinds: {
      touch: 'touch screen',
      controller: 'controller',
      hand: 'hand',
      gaze: 'gaze',
      'eyes-and-pinch': 'eyes and pinch',
      pointer: 'pointer',
    },
    sides: { left: 'left', right: 'right', none: '' },
    device: 'Device',
    devices: { phone: 'phone', headset: 'headset', glasses: 'glasses', unknown: 'AR device' },
    paused: 'paused (system menu)',
    fps: (n) => `${n} fps`,
    target: (n) => `target ${n} Hz`,
  },
  fr: {
    surface: "Sous l'anneau",
    aim: 'Visez une table ou le sol',
    atFinger: 'le toucher place sous le doigt',
    above: (cm) => `à ${cm} cm du sol`,
    distance: 'Distance',
    depthCover: (p) => `profondeur sur ${p} % de la vue`,
    tooClose: 'Trop près : reculez',
    light: 'Lumière de la pièce',
    warm: 'chaude',
    neutral: 'neutre',
    cool: 'froide',
    levels: {
      dark: 'pièce sombre : le suivi peut échouer',
      dim: 'pièce peu éclairée',
      bright: 'bien éclairée',
    },
    room: 'Pièce',
    floorArea: (a) => `sol ${a} m²`,
    tables: (n) => `${n} table${n > 1 ? 's' : ''}`,
    walls: (n) => `${n} mur${n > 1 ? 's' : ''}`,
    ceiling: (h) => `plafond ${h} m`,
    scan: 'Scan de la pièce',
    meshes: (n) => `${n} maillage${n > 1 ? 's' : ''}`,
    occluding: "les objets réels cachent l'organe",
    anchors: 'Ancres',
    pins: (n) => `${n} épinglé${n > 1 ? 's' : ''}`,
    lost: (n) => `${n} perdu${n > 1 ? 's' : ''}`,
    saved: (n) => `${n} place${n > 1 ? 's' : ''} mémorisée${n > 1 ? 's' : ''}`,
    restored: (n) => `${n} retrouvée${n > 1 ? 's' : ''}`,
    cards: 'Cartes',
    cardStates: {
      tracked: 'vue',
      emulated: 'hors champ',
      searching: 'non vue',
      off: 'inactive',
      untrackable: 'non suivable',
    },
    stand: 'support',
    turntable: 'plateau',
    printed: (p) => `imprimée à ${p} %`,
    hands: 'Mains',
    handsTracked: (n) => `${n} suivie${n > 1 ? 's' : ''}`,
    twoHands: 'pincement à deux mains',
    menu: 'menu ouvert',
    inputs: 'Entrées',
    kinds: {
      touch: 'écran tactile',
      controller: 'manette',
      hand: 'main',
      gaze: 'regard',
      'eyes-and-pinch': 'regard et pincement',
      pointer: 'pointeur',
    },
    sides: { left: 'gauche', right: 'droite', none: '' },
    device: 'Appareil',
    devices: { phone: 'téléphone', headset: 'casque', glasses: 'lunettes', unknown: 'appareil RA' },
    paused: 'en pause (menu système)',
    fps: (n) => `${n} img/s`,
    target: (n) => `cible ${n} Hz`,
  },
};

/** A number with a fixed count of decimals, written the way the language writes it. */
export function formatNumber(value, lang, digits = 1) {
  return new Intl.NumberFormat(lang === 'fr' ? 'fr-FR' : 'en-GB', {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  }).format(value);
}

/** Warm below 3500 K, cool above 5500 K. */
export function warmth(kelvin) {
  if (!Number.isFinite(kelvin)) return null;
  return kelvin < 3500 ? 'warm' : kelvin > 5500 ? 'cool' : 'neutral';
}

const join = (parts) => parts.filter(Boolean).join(' · ');

/**
 * The panel's lines, in order. A feature that has found nothing (or is off) gives no line, so the
 * panel only says what is true right now.
 * @param {{ active?: boolean, live?: object } | null} status viewer.arStatus()
 * @param {'en' | 'fr'} lang
 * @returns {{ id: string, label: string, text: string, tone: 'ok' | 'warn' | 'info' }[]}
 */
export function insightLines(status, lang = 'en') {
  const t = TEXT[lang] ?? TEXT.en;
  const live = status?.live;
  if (!status?.active || !live) return [];
  const lines = [];
  const add = (id, label, text, tone = 'info') => text && lines.push({ id, label, text, tone });

  // Surface under the reticle (hit test + plane understanding).
  const hit = live.hitTest ?? {};
  if (live.surface) {
    const kind = (KINDS[lang] ?? KINDS.en)[live.surface.kind] ?? live.surface.kind;
    const height =
      live.surface.height !== null &&
      live.surface.height !== undefined &&
      live.surface.kind !== 'floor'
        ? t.above(Math.round(live.surface.height * 100))
        : null;
    add(
      'surface',
      t.surface,
      join([kind, `${formatNumber(live.surface.area, lang)} m²`, height]),
      'ok',
    );
  } else if (hit.surface) {
    const kind = (RETICLE_KINDS[lang] ?? RETICLE_KINDS.en)[hit.surface] ?? hit.surface;
    add('surface', t.surface, join([kind, hit.atFinger ? t.atFinger : null]), 'ok');
  } else if (live.surfaceUnderReticle === false) {
    add('surface', t.surface, t.aim, 'info');
  }

  // Depth: distance and quality.
  const depth = live.depth;
  if (depth?.tooClose) add('depth', t.distance, t.tooClose, 'warn');
  else if (depth?.distance) {
    add(
      'depth',
      t.distance,
      join([
        `${formatNumber(depth.distance, lang)} m`,
        depth.coverage ? t.depthCover(Math.round(depth.coverage * 100)) : null,
      ]),
    );
  }

  // Light estimation.
  const light = live.light;
  if (light) {
    const feel = warmth(light.kelvin);
    add(
      'light',
      t.light,
      join([
        feel && light.kelvin ? `${t[feel]} (${formatNumber(light.kelvin, lang, 0)} K)` : null,
        t.levels[light.level],
      ]),
      light.level === 'dark' ? 'warn' : 'info',
    );
  }

  // Planes: the room.
  const room = live.room;
  if (room && (room.floorArea > 0 || room.tables || room.walls)) {
    add(
      'room',
      t.room,
      join([
        room.floorArea > 0 ? t.floorArea(formatNumber(room.floorArea, lang)) : null,
        room.tables ? t.tables(room.tables) : null,
        room.walls ? t.walls(room.walls) : null,
        room.ceilingHeight ? t.ceiling(formatNumber(room.ceilingHeight, lang)) : null,
      ]),
    );
  }

  // Mesh detection.
  const scan = live.roomMesh;
  if (scan?.meshes) {
    add('scan', t.scan, join([t.meshes(scan.meshes), scan.occluding ? t.occluding : null]), 'ok');
  }

  // Anchors.
  const anchors = live.anchors;
  if (anchors && (anchors.pins || anchors.saved || anchors.restored)) {
    add(
      'anchors',
      t.anchors,
      join([
        anchors.pins ? t.pins(anchors.pins) : null,
        anchors.lost ? t.lost(anchors.lost) : null,
        anchors.saved ? t.saved(anchors.saved) : null,
        anchors.restored ? t.restored(anchors.restored) : null,
      ]),
      anchors.lost ? 'warn' : 'info',
    );
  }

  // Image tracking.
  const cards = live.cards;
  if (cards && (cards.stand !== 'off' || cards.turntable !== 'off')) {
    const scale = cards.printScale;
    const wrongSize = scale !== null && scale !== undefined && Math.abs(scale - 1) > 0.1;
    add(
      'cards',
      t.cards,
      join([
        `${t.stand} ${t.cardStates[cards.stand] ?? cards.stand}`,
        `${t.turntable} ${t.cardStates[cards.turntable] ?? cards.turntable}`,
        wrongSize ? t.printed(Math.round(scale * 100)) : null,
      ]),
      wrongSize ? 'warn' : 'info',
    );
  }

  // Hand tracking.
  if (live.handsTracked) {
    const g = live.gestures ?? {};
    add(
      'hands',
      t.hands,
      join([
        t.handsTracked(live.handsTracked),
        g.twoHanded ? t.twoHands : null,
        g.menu ? t.menu : null,
      ]),
      'ok',
    );
  }

  // Input sources.
  if (live.inputs?.length) {
    const names = live.inputs.map((i) => {
      const side = t.sides[i.handedness] ?? '';
      const kind = t.kinds[i.kind] ?? i.kind;
      return lang === 'fr'
        ? join([kind, side]).replace(' · ', ' ')
        : join([side, kind]).replace(' · ', ' ');
    });
    add('inputs', t.inputs, [...new Set(names)].join(', '));
  }

  // The session.
  const s = live.session;
  if (s) {
    add(
      'session',
      t.device,
      join([
        t.devices[s.device] ?? s.device,
        s.visibility !== 'visible' ? t.paused : null,
        s.targetRate ? t.target(s.targetRate) : null,
        s.fps ? t.fps(s.fps) : null,
      ]),
      s.visibility !== 'visible' ? 'warn' : 'info',
    );
  }
  return lines;
}
