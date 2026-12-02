// Track A: name labels on the 3D model. When on, each visible layer (group) gets its name at the
// centre of what is visible of it, and the selected structure gets a highlighted label.
// HTML labels over the canvas (sharp text in any language, no GPU cost). The maths is plain
// functions, covered by src/scripts/tests/labels.test.mjs. Labels are hidden during AR.
import * as THREE from 'three/webgpu';

const box = new THREE.Box3();
const part = new THREE.Box3();
const ndc = new THREE.Vector3();

/**
 * Centre (world space) of the visible meshes under `object`; slicing helpers are left out.
 * @param {THREE.Object3D} object
 * @param {THREE.Vector3} [out]
 * @returns {THREE.Vector3 | null} null when nothing of it is visible
 */
export function labelAnchor(object, out = new THREE.Vector3()) {
  box.makeEmpty();
  object.updateWorldMatrix(true, true);
  object.traverseVisible((o) => {
    if (!o.isMesh || o.userData.sliceHelper) return;
    if (!o.geometry.boundingBox) o.geometry.computeBoundingBox();
    part.copy(o.geometry.boundingBox).applyMatrix4(o.matrixWorld);
    box.union(part);
  });
  if (box.isEmpty()) return null;
  // An ancestor may be hidden while traverseVisible started below it: check the whole chain.
  for (let p = object; p; p = p.parent) if (!p.visible) return null;
  return box.getCenter(out);
}

/**
 * Where a world point appears on screen, in CSS pixels from the top left.
 * @returns {{ x: number, y: number, onScreen: boolean }} onScreen is false behind the camera or
 * outside the view
 */
export function projectToScreen(point, camera, width, height) {
  ndc.copy(point).project(camera);
  const onScreen = ndc.z > -1 && ndc.z < 1 && Math.abs(ndc.x) <= 1 && Math.abs(ndc.y) <= 1;
  return { x: ((ndc.x + 1) / 2) * width, y: ((1 - ndc.y) / 2) * height, onScreen };
}

/**
 * The ids to label: every visible layer, plus the selection (marked) if it is not a layer itself.
 * @param {string[]} systems layer ids
 * @param {(system: string) => boolean} isVisible
 * @param {string | null} selected
 * @returns {{ id: string, selected: boolean }[]}
 */
export function labelTargets(systems, isVisible, selected) {
  const targets = systems.filter(isVisible).map((id) => ({ id, selected: id === selected }));
  if (selected && !systems.includes(selected)) targets.push({ id: selected, selected: true });
  return targets;
}

const LABEL_STYLE =
  'position:absolute;left:0;top:0;padding:2px 8px;border-radius:6px;font:13px system-ui,sans-serif;' +
  'white-space:nowrap;color:#e8edf5;background:rgba(15,21,32,.8);border:1px solid #2e75b6;' +
  'will-change:transform';
const SELECTED_STYLE = 'border-color:#ffb703;color:#ffb703;font-weight:600;z-index:1';

/**
 * The HTML layer that shows the labels over the canvas.
 * @param {object} options
 * @param {HTMLElement} options.container the viewer's element (positioned)
 * @param {THREE.Camera} options.camera
 */
export function createLabelLayer({ container, camera }) {
  const layer = document.createElement('div');
  layer.className = 'viewer-labels';
  layer.setAttribute('aria-hidden', 'true'); // the names are in the Layers list and Learn panel
  layer.style.cssText = 'position:absolute;inset:0;pointer-events:none;overflow:hidden';
  layer.hidden = true;
  container.append(layer);
  const nodes = new Map(); // id -> element, reused between frames
  const anchor = new THREE.Vector3();

  return {
    /**
     * Places the labels for this frame.
     * @param {{ id: string, selected: boolean }[]} targets
     * @param {(id: string) => THREE.Object3D | undefined} find
     * @param {(id: string) => string} text
     */
    update(targets, find, text) {
      const { clientWidth: w, clientHeight: h } = container;
      const used = new Set();
      for (const { id, selected } of targets) {
        const object = find(id);
        if (!object || !labelAnchor(object, anchor)) continue;
        const { x, y, onScreen } = projectToScreen(anchor, camera, w, h);
        if (!onScreen) continue;
        let node = nodes.get(id);
        if (!node) {
          node = document.createElement('div');
          nodes.set(id, node);
          layer.append(node);
        }
        node.style.cssText = LABEL_STYLE + (selected ? `;${SELECTED_STYLE}` : '');
        node.style.transform = `translate(${x}px, ${y}px) translate(-50%, -50%)`;
        node.textContent = text(id);
        node.hidden = false;
        used.add(id);
      }
      for (const [id, node] of nodes) if (!used.has(id)) node.hidden = true;
    },
    setVisible(visible) {
      layer.hidden = !visible;
    },
    /** Forgets every label (after an organ switch: other ids). */
    clear() {
      nodes.forEach((node) => node.remove());
      nodes.clear();
    },
    dispose() {
      layer.remove();
    },
  };
}
