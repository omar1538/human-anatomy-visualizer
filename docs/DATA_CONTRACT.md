# Data contract (Track B -> Tracks A and C)

Defined in Week 1, changed only through a PR reviewed by all three.

> **Status: final, version 2.0 (2026-12-01): several organs (heart, lungs).** Approved by Tracks A and C.
> Version 1.0 (2026-11-17) was heart-only; what changed is listed under "Versions" at the end.
> Any change (new id, renamed id, new field, new axis convention) needs a new version and a PR reviewed by all three tracks.

## Mesh file (GLB)

- **One GLB per organ**: `src/assets/models/<organ>.glb`, today `heart.glb` and `lungs.glb`. Each file stays
  under the CI's 5 MB limit and can be loaded on its own (the app shows one organ at a time and can
  switch: `viewer.setModel`). Light versions for phones, when they exist: `<organ>-light.glb`, same nodes and ids.
- Every selectable structure is a named node whose name equals the `id` in `organs.json`.
- Units: metres. Axes: **+Y up, +Z anterior (the body faces +Z, i.e. towards a default
  Three.js camera), +X = the subject's left** (glTF convention). Each organ sits as in the body (the heart's
  apex points down, forward and to the left).
- Origin: **centre of the BodyParts3D whole-body bounding box, the same for every organ**, so that two
  GLBs loaded together put each organ in its real place, without any offset. The heart is centred at about
  (−0.022, 0.446, −0.023) m and the lungs around it; the app frames the loaded organ's bounding box, so
  the origin is not where the camera looks. (v1.0 put the origin at the centre of the heart.)
- Each mesh has `POSITION`, `NORMAL` (unit length) and indices. No textures, no UVs, no vertex colours.

### Node tree

```
heart                                   (root = organ, extras.kind = "organ")
├── chambers                            (group, extras.kind = "group")
│   ├── left_ventricle, right_ventricle, left_atrium, right_atrium,
│   └── interventricular_septum, papillary_muscles
├── valves
│   └── mitral_valve, tricuspid_valve, aortic_valve, pulmonary_valve
├── coronary_arteries
│   └── left_main_coronary_artery, anterior_interventricular_artery, circumflex_artery, right_coronary_artery
├── cardiac_veins
│   └── coronary_sinus, great_cardiac_vein, middle_cardiac_vein, small_cardiac_vein, other_cardiac_veins
└── great_vessels
    └── ascending_aorta, aortic_arch, descending_aorta, pulmonary_trunk,
        right_pulmonary_artery, left_pulmonary_artery, right_pulmonary_veins, left_pulmonary_veins,
        superior_vena_cava, inferior_vena_cava
```

```
lungs                                   (root = organ, extras.kind = "organ")
├── lobes                               (group)
│   └── right_upper_lobe, right_middle_lobe, right_lower_lobe, left_upper_lobe, left_lower_lobe
└── bronchi
    └── right_bronchi, left_bronchi     (lobar and segmental bronchi of each side)
```

- The root id is the organ id. The groups are the **layers** the UI shows and hides.
- Nodes carry no transform (identity); geometry is already in the body frame.
- Group nodes are selectable too: a click selects one structure; a group is selected by its id
  (`selectById('valves')`, Learn mode links), which highlights all its structures.

### Ids

- Lower snake_case, `[a-z0-9_]`, **unique across all GLBs** (no two organs use the same id): `left_ventricle`, `right_upper_lobe`.
  (Three.js renames nodes containing spaces, dots, colons or brackets; snake_case survives unchanged and is safe in URLs.)
- Ids are stable: lesson links and quiz progress store them. Renaming an id is a contract change.

### Materials

- One PBR material per mesh, named like the node, with a base colour per structure
  (metallic 0, roughness 0.6). Usual teaching colours: arteries and oxygenated blood red, veins and the
  pulmonary arteries blue, valves pale. Track A may replace materials at runtime (highlight, x-ray).
- Thin sheets and tubes with no closed inside (valves, bronchi) have `doubleSided: true`.
- Closed (watertight) meshes: in `heart.glb` all except `right_atrium`, `aortic_valve`, `papillary_muscles`
  (holes in the source, to be repaired); in `lungs.glb` the five lobes (the bronchi are open tubes).
  `build-report-<organ>.json` lists `watertight` per structure; a filled cut needs a closed mesh.
- Vertices closer than 0.01 mm are welded by the pipeline, so the app's closed-mesh check (which compares
  positions at that resolution) agrees with the pipeline.

### Provenance in the GLB

- `asset.copyright`: attribution lines of every source used in the file.
- Each mesh node's `extras`: `dataset`, `licence`, `attribution`, and source ids (`fma` for BodyParts3D,
  `nodes` for HRA, plus `registered_to_fma`, `registration_mean_error_mm` and, when only some HRA nodes
  were used for the fit, `registered_with_nodes`, for the fitted HRA parts; `clipped_y_m` for cut vessels).
- Root node's `extras`: `{ "kind": "organ" }`; group nodes: `{ "kind": "group" }`.

## `src/assets/data/organs.json`

One file for all organs. Array of records: one per **organ** (GLB root), per **group** and per **structure**
(45 today: 36 for the heart, 11 for the lungs).
Every text the user reads is `{ "en": "...", "fr": "..." }`, both filled in.

Required fields:

- `id`: unique string, equals the GLB node name
- `name`: `{ "en", "fr" }`
- `organ`: the organ (GLB root) the record belongs to: `"heart"` or `"lungs"`. An organ's record has its own id.
- `system`: the group (layer) id: `chambers`, `valves`, `coronary_arteries`, `cardiac_veins`, `great_vessels`;
  `lobes`, `bronchi`. A group's record, and an organ's record, has its own id as `system`.
- `source`: `"HRA"` or `"BodyParts3D"` (a group or an organ: the sources of its structures, joined with `" + "`)
- `licence`: as in the node's `extras.licence` (`"CC BY 4.0"`)

Content fields, written by the team in its own words (required once the content is done, see `--strict` below):

- `function`: `{ "en", "fr" }` short explanation
- `location`: `{ "en", "fr" }` short text
- `facts`: array of `{ "en", "fr" }`, short

Optional fields:

- `fma`: Foundational Model of Anatomy ids from the GLB extras, e.g. `["FMA50872"]` (BodyParts3D structures only)
- `status`: `"draft"` (written, not checked) or `"reviewed"` (checked in the accuracy review)

Example:

```json
{
  "id": "left_ventricle",
  "name": { "en": "Left ventricle", "fr": "Ventricule gauche" },
  "organ": "heart",
  "system": "chambers",
  "function": {
    "en": "Receives oxygen-rich blood ...",
    "fr": "Reçoit le sang riche en oxygène ..."
  },
  "location": {
    "en": "Lower left and back part of the heart ...",
    "fr": "Partie inférieure gauche ..."
  },
  "facts": [{ "en": "Its wall is the thickest ...", "fr": "Sa paroi est la plus épaisse ..." }],
  "source": "HRA",
  "licence": "CC BY 4.0",
  "status": "draft"
}
```

`data_pipeline/validate_content.py` (standard library only) checks `organs.json` against **every GLB in
`src/assets/models/`**: every organ, group and structure node has a record and vice versa, ids are unique
across GLBs, required fields, both languages, and that `organ`, `system`, `source`, `licence` and `fma`
agree with the GLBs. Missing content is a warning; with `--strict`
(from Week 4, when all content is due) it is an error.

## `src/assets/data/quiz.json`

Array of questions (bank v1: 71 questions). Fields:

- `id`: unique, lower snake_case (quiz progress stores it)
- `type`: `find-it` | `name-it` | `mcq` (see below)
- `organId`: the organ or group the question is about (an `organs.json` id), for filtering and progress per structure
- `difficulty`: `1` (basic), `2`, `3` (detailed)
- `prompt`, `explanation`: `{ "en", "fr" }`. The explanation is shown after the answer, right or wrong
- `choices`, `answer`: depend on the type
- `status` (optional): `"draft"` or `"reviewed"`, as in `organs.json`

| `type`    | The user…                                                    | `choices`                                         | `answer`                               |
| --------- | ------------------------------------------------------------ | ------------------------------------------------- | -------------------------------------- |
| `find-it` | clicks a structure in the 3D view ("Click the mitral valve") | `[]`                                              | the id of the structure to click       |
| `name-it` | sees a structure highlighted (`organId`) and picks its name  | 4 organ ids; show their `name` from `organs.json` | the right id (one of `choices`)        |
| `mcq`     | answers a question on function or circulation                | 4 texts `{ "en", "fr" }`                          | index of the right choice (`0` to `3`) |

Choices are already in random order; the app may shuffle them again.

```json
[
  {
    "id": "find_mitral",
    "type": "find-it",
    "organId": "mitral_valve",
    "difficulty": 2,
    "prompt": { "en": "Click the mitral valve.", "fr": "Cliquez sur la valve mitrale." },
    "choices": [],
    "answer": "mitral_valve",
    "explanation": {
      "en": "The mitral valve lies between ...",
      "fr": "La valve mitrale se situe entre ..."
    },
    "status": "draft"
  },
  {
    "id": "name_mitral",
    "type": "name-it",
    "organId": "mitral_valve",
    "difficulty": 2,
    "prompt": {
      "en": "Which structure is highlighted?",
      "fr": "Quelle est la structure en surbrillance ?"
    },
    "choices": ["aortic_valve", "mitral_valve", "pulmonary_valve", "tricuspid_valve"],
    "answer": "mitral_valve",
    "explanation": { "en": "...", "fr": "..." },
    "status": "draft"
  },
  {
    "id": "mcq_mitral_leaflets",
    "type": "mcq",
    "organId": "mitral_valve",
    "difficulty": 1,
    "prompt": {
      "en": "How many leaflets does the mitral valve have?",
      "fr": "Combien de valvules possède la valve mitrale ?"
    },
    "choices": [
      { "en": "Three", "fr": "Trois" },
      { "en": "Two", "fr": "Deux" },
      { "en": "Four", "fr": "Quatre" },
      { "en": "One", "fr": "Une" }
    ],
    "answer": 1,
    "explanation": { "en": "...", "fr": "..." },
    "status": "draft"
  }
]
```

`validate_content.py` also checks `quiz.json`: ids, types, that every organ id exists, that `answer`
matches `choices`, both languages, and (with `--strict`) at least 60 questions and at least one question
about every structure.

## Versions

| Version | Date       | Change                                                                                                                                                                                                   |
| ------- | ---------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1.0     | 2026-11-17 | Final. GLB frame, node tree, ids and materials (draft since Week 1) are confirmed by the code of Tracks A and C; `organs.json` (Week 3) and `quiz.json` with the `mcq` type and bilingual texts (Week 4) |
| 2.0     | 2026-12-01 | Several organs, approved by Tracks A and C: one GLB per organ (`heart.glb`, `lungs.glb`); origin at the BodyParts3D body centre for every organ (was the heart centre); root node `extras.kind = "organ"` (was `"system"`); ids unique across GLBs; `organ` field and one record per organ in `organs.json`; vertices closer than 0.01 mm welded |
