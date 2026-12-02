# Data pipeline (Track B)

Turns the raw datasets into the GLB files the app loads: **one GLB per organ** (`heart.glb`, `lungs.glb`),
in the frame and naming defined in [`docs/DATA_CONTRACT.md`](../docs/DATA_CONTRACT.md) (version 2.0).

```
raw meshes ─► load + place in app frame ─► clean ─► decimate ─► finish ─► group ─► GLB + build-report-<organ>.json
             (sources.py)                  (mesh_ops.py)                  (build.py)
```

| Step | What it does |
|------|--------------|
| load | BodyParts3D: union of the OBJ element files of one or more FMA concepts (minus `exclude_fma`). HRA: chosen nodes of a GLB. |
| place | BodyParts3D: mm → m, Z-up → Y-up, body bounding-box centre → origin. HRA: the organ is fitted onto BodyParts3D concepts (ICP, rotation + uniform scale + translation): the whole organ by default (heart), or only some of its nodes with `register_with` (lungs: HRA bronchi onto BodyParts3D bronchi); the same transform is used for every part of that organ. |
| clean | weld duplicate vertices, drop degenerate and duplicate faces, drop unused vertices, drop fragments smaller than `min_component_faces`; `fill_holes` closes small holes. |
| decimate | quadric decimation (`fast-simplification`) down to `max_faces`. |
| finish | weld vertices closer than 0.01 mm (unless that would open a closed mesh), consistent winding (outward normals when watertight), fresh smooth unit normals. |
| group | node tree `organ → group → structure`; node name = `id`; root `extras.kind = "organ"`; one PBR material per structure, named `id`. |
| export | one GLB per organ, provenance in node `extras`, attributions in `asset.copyright`. |

## Setup

Python 3.11+.

```sh
python -m venv .venv
.venv/Scripts/python -m pip install -r data/pipeline/requirements.txt   # Windows
# .venv/bin/python -m pip install -r data/pipeline/requirements.txt    # macOS/Linux
```

Raw data goes in `data/raw/`. Only the two HRA hearts are in Git; download the rest with the commands
and checksums in `docs/DATA_SOURCES.md` ("Downloading the raw data"), which also gives the licences:

```
data/raw/bodyparts3d/   https://dbarchive.biosciencedbc.jp/en/bodyparts3d/download.html
    partof_element_parts.txt, partof_parts_list_e.txt
    partof_BP3D_4.0_obj_99/          (unzipped partof_BP3D_4.0_obj_99.zip)
data/raw/hra/           https://humanatlas.io/3d-reference-library
    3d-vh-m-heart.glb                https://cdn.humanatlas.io/digital-objects/ref-organ/heart-male/latest/assets/3d-vh-m-heart.glb
    3d-vh-m-lung.glb  (not in Git)   https://cdn.humanatlas.io/digital-objects/ref-organ/lung-male/latest/assets/3d-vh-m-lung.glb
```

## Run

```sh
.venv/Scripts/python data/pipeline/build.py --config data/pipeline/config/heart.json
.venv/Scripts/python data/pipeline/build.py --config data/pipeline/config/lungs.json
.venv/Scripts/python data/pipeline/check_glb.py data/out/heart.glb data/out/lungs.glb
```

After copying a GLB to `src/assets/models/` or editing `src/assets/data/organs.json`:

```sh
python data/pipeline/validate_content.py --strict   # every GLB in src/assets/models/ + organs.json + quiz.json
```

Output goes to `data/out/` (ignored). Copy accepted GLBs to `src/assets/models/`
and add their sources to `ATTRIBUTIONS.md` in the same PR.

`check_glb.py` checks what the app relies on: well-formed GLB, normals present and
unit length, accessor bounds, valid indices, snake_case unique node names, licence
and attribution on every mesh node. Also run the
[Khronos glTF-Validator](https://github.khronos.org/glTF-Validator/) before merging assets.

## Config format

One config per organ (`config/heart.json`, `config/lungs.json`). Excerpt:

```jsonc
{
  "name": "lungs-v1",
  "defaults": { "max_faces": 5000, "min_component_faces": 0 },
  "systems": [ { "id": "lungs" } ],                 // the organ: one GLB, lungs.glb (root node "lungs")
  "structures": [                                   // parents before children
    { "id": "lobes", "system": "lungs", "label": "Lung lobes" },            // group node, no mesh
    { "id": "left_lower_lobe", "system": "lungs", "parent": "lobes",
      "label": "Left lower lobe", "color": "#cc7e88", "fill_holes": true,  // close small source holes
      "source": { "type": "hra", "file": "3d-vh-m-lung.glb",
                  "nodes": ["VH_M_left_superior_bronchopulmonary_segment", "..."],
                  "register_to": ["FMA26661", "FMA26662", "FMA7395", "FMA7396"],   // BodyParts3D bronchi
                  "register_with": ["VH_M_left_apical_bronchus", "..."] } },       // fit only these HRA nodes
    { "id": "right_pulmonary_artery", "system": "heart", "parent": "great_vessels",
      "source": { "type": "bp3d", "fma": ["FMA50872"], "exclude_fma": ["FMA67994"] } },  // (heart.json)
    { "id": "inferior_vena_cava", "system": "heart", "parent": "great_vessels",
      "clip_y": [0.3706, null],                                            // cut below y = 0.3706 m, capped
      "source": { "type": "bp3d", "fma": ["FMA10951"] } }
  ]
}
```

- `systems`: the organ(s) of the file; each becomes one GLB named after its id.
- `id`: lower snake_case, unique across **all organs**, equals the GLB node name and the `organs.json` id.
- `label`: for the build report only; display names live in `organs.json`.
- `max_faces`: decimation target. Closed meshes stay closed, so the result can be a bit above the target.
- `min_component_faces`: drop loose fragments smaller than this (default 0 = keep all).
- `fill_holes`: close small holes left in the source surface (so the mesh is closed and gets a filled cut).
- `clip_y`: `[min, max]` in metres in the body frame (`null` = no cut); cuts are capped.
- `register_to` / `register_with` (HRA): BodyParts3D concepts to fit onto / HRA nodes used for the fit
  (default: the whole HRA organ).
- `double_sided`: set for thin sheets and tubes (valves, bronchi) that have no closed inside.
- `origin` (optional, not used since contract v2): `{ "bp3d_centre_of": ["FMA..."] }` moves the origin to
  those concepts' centre instead of the body centre.
- Find FMA ids in `data/raw/bodyparts3d/partof_parts_list_e.txt`.

## Frame

App frame (all GLBs, data contract v2): metres, **+Y up, +Z anterior (the body faces +Z), +X = subject's left**,
origin = centre of the BodyParts3D whole-body bounding box (`BP3D_BODY_CENTRE_MM` in `sources.py`;
recompute with `build.py --body-centre`), the same for every organ, so organs loaded together fit
together. The soles of the feet are at y ≈ −0.86 m; the heart's centre is at about (−0.022, 0.446, −0.023) m.
