// Developer panel to exercise the viewer API: backend, raw ids, test controls.
// Shown only with ?dev in the URL; users get the real interface in scripts/ui/.
import { createPlaceholderBody } from '../render/placeholder.mjs';

/** @param {Awaited<ReturnType<typeof import('../render/index.mjs').createViewer>>} viewer */
export function mountDevPanel(viewer) {
  const panel = document.createElement('div');
  panel.style.cssText =
    'position:fixed;bottom:12px;left:12px;padding:12px 14px;background:rgba(15,21,32,.85);border:1px solid #2e75b6;border-radius:8px;font-size:14px;min-width:190px';

  const backend = document.createElement('div');
  backend.id = 'backend';
  backend.textContent = `Renderer: ${viewer.backend}`;
  backend.style.fontWeight = '600';
  panel.append(backend);

  panel.append(createOrganSection(viewer));

  // The layers depend on the organ: rebuilt after every organ switch.
  const layers = document.createElement('div');
  layers.id = 'layers';
  panel.append(layers);
  const showLayers = () => layers.replaceChildren(...viewer.systems().map(layerRow));
  showLayers();
  viewer.onModelChange(showLayers);

  function layerRow(system) {
    const label = document.createElement('label');
    label.style.cssText = 'display:block;margin-top:6px;cursor:pointer';
    const box = document.createElement('input');
    box.type = 'checkbox';
    box.checked = viewer.isSystemVisible(system);
    box.dataset.system = system;
    box.addEventListener('change', () => viewer.setSystemVisible(system, box.checked));
    // Selects the whole layer as a group, as the data contract allows (for example all valves).
    const pick = document.createElement('button');
    pick.textContent = 'select';
    pick.dataset.selectGroup = system;
    pick.style.cssText = 'margin-left:6px;font-size:11px;padding:0 4px';
    pick.addEventListener('click', (e) => {
      e.preventDefault(); // the button sits inside the label: do not toggle the checkbox
      viewer.select(system);
    });
    label.append(box, ` ${system}`, pick);
    return label;
  }

  const selected = document.createElement('div');
  selected.id = 'selected';
  selected.style.marginTop = '10px';
  selected.textContent = 'Selected: none';
  panel.append(selected);
  viewer.onSelect((id) => (selected.textContent = `Selected: ${id ?? 'none'}`));

  const reset = document.createElement('button');
  reset.textContent = 'Reset view';
  reset.style.marginTop = '10px';
  reset.addEventListener('click', () => viewer.resetView());
  panel.append(reset);

  panel.append(createSliceSection(viewer));
  panel.append(createARSection(viewer));
  viewer.onARChange((active) => {
    panel.style.display = active ? 'none' : 'block';
  });

  document.body.append(panel);
}

// Switches the organ on screen: the organs of organs.json, plus the stand-in body for testing.
function createOrganSection(viewer) {
  const section = document.createElement('div');
  section.style.marginTop = '8px';
  const select = document.createElement('select');
  select.id = 'organ';
  const options = [...viewer.organs().map((o) => [o.id, o.name.en]), ['', 'Placeholder body']];
  for (const [value, text] of options) {
    const option = document.createElement('option');
    option.value = value;
    option.textContent = `Organ: ${text}`;
    select.append(option);
  }
  select.value = viewer.getModelId() ?? '';
  const status = document.createElement('div');
  status.style.fontSize = '12px';

  let placeholder = null; // made once, then reused like a cached organ
  select.addEventListener('change', async () => {
    if (!select.value) {
      placeholder ??= createPlaceholderBody();
      viewer.setModel(placeholder);
      return;
    }
    status.textContent = 'Loading…';
    const shown = await viewer.showOrgan(select.value, {
      onProgress: (r) => (status.textContent = `Loading… ${Math.round(r * 100)} %`),
    });
    status.textContent = shown ? '' : `Could not show "${select.value}"`;
    if (!shown) select.value = viewer.getModelId() ?? '';
  });
  // Keep the menu right when the organ changes some other way (a link, the console).
  viewer.onModelChange((id) => (select.value = id ?? ''));

  section.append(select, status);
  return section;
}

// Cuts the model with a plane to show the inside (for example the chambers of the heart).
function createSliceSection(viewer) {
  const section = document.createElement('div');
  section.id = 'slice';
  section.style.marginTop = '10px';

  const axis = document.createElement('select');
  axis.id = 'slice-axis';
  for (const [value, text] of [
    ['', 'Slice: off'],
    ['z', 'Slice: front-back'],
    ['x', 'Slice: left-right'],
    ['y', 'Slice: top-bottom'],
  ]) {
    const option = document.createElement('option');
    option.value = value;
    option.textContent = text;
    axis.append(option);
  }

  const position = document.createElement('input');
  position.id = 'slice-position';
  position.type = 'range';
  position.min = '0';
  position.max = '100';
  position.value = '50';
  position.style.cssText = 'display:block;width:100%;margin-top:6px';

  const flipLabel = document.createElement('label');
  flipLabel.style.cssText = 'display:block;margin-top:4px;cursor:pointer';
  const flip = document.createElement('input');
  flip.id = 'slice-flip';
  flip.type = 'checkbox';
  flipLabel.append(flip, ' keep the other side');

  function apply() {
    const on = Boolean(axis.value);
    position.disabled = !on;
    flip.disabled = !on;
    if (!on) return viewer.clearSlice();
    viewer.setSlice({
      axis: axis.value,
      position: Number(position.value) / 100,
      flip: flip.checked,
    });
  }
  axis.addEventListener('change', apply);
  // A new organ starts without a cut: show that in the menu.
  viewer.onModelChange(() => {
    axis.value = '';
    apply();
  });
  position.addEventListener('input', apply);
  flip.addEventListener('change', apply);
  apply();

  section.append(axis, position, flipLabel);
  return section;
}

function createARSection(viewer) {
  const section = document.createElement('div');
  section.style.marginTop = '10px';
  if (!viewer.arSupported) {
    section.id = 'ar-status';
    section.textContent = 'AR: not available here';
    return section;
  }

  // Shown over the camera image during the session.
  const overlay = document.createElement('div');
  overlay.id = 'ar-overlay';
  overlay.style.cssText =
    'display:none;position:fixed;top:0;left:0;z-index:2147483647;padding:12px;font-size:16px;text-shadow:0 1px 2px #000';
  const hint = document.createElement('div');
  hint.textContent =
    'Point at a surface and tap to place. Tap again to move. Drag to turn, pinch to resize.';

  // Choose what is placed without leaving AR: the whole organ, one of its groups, or the
  // structure that was selected before entering AR.
  const choice = document.createElement('select');
  choice.id = 'ar-choice';
  choice.style.cssText = 'display:block;margin-top:10px;font-size:16px';
  const fillChoice = (selected) => {
    const ids = viewer.systems();
    if (selected && !ids.includes(selected)) ids.unshift(selected);
    const entries = [['', 'Whole organ'], ...ids.map((id) => [id, id])];
    choice.replaceChildren(
      ...entries.map(([value, text]) => {
        const option = document.createElement('option');
        option.value = value;
        option.textContent = `Place: ${text}`;
        return option;
      }),
    );
  };
  choice.addEventListener('beforexrselect', (e) => e.preventDefault());
  choice.addEventListener('change', () => viewer.select(choice.value || null));

  const exit = document.createElement('button');
  exit.textContent = 'Exit AR';
  exit.style.marginTop = '10px';
  // Without this, tapping the button would also place the organ.
  exit.addEventListener('beforexrselect', (e) => e.preventDefault());
  exit.addEventListener('click', () => viewer.exitAR());
  overlay.append(hint, choice, exit);
  document.body.append(overlay);

  const enter = document.createElement('button');
  enter.id = 'enter-ar';
  enter.textContent = 'Enter AR';
  const status = document.createElement('div');
  enter.addEventListener('click', () => {
    status.textContent = '';
    viewer.enterAR({ overlay }).catch((error) => {
      status.textContent = `AR failed: ${error.message}`;
    });
  });
  viewer.onARChange((active) => {
    overlay.style.display = active ? 'block' : 'none';
    if (!active) return;
    const selected = viewer.getViewState().selection;
    fillChoice(selected); // the groups of the organ on screen now
    choice.value = selected ?? '';
  });
  section.append(enter, status);
  return section;
}
