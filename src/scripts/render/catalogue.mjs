// Track A: the list of organs the app can show, and loading each organ only when it is asked for.
// Follows the data contract v2.0 draft (docs/DATA_CONTRACT.md): one GLB per organ, named after the
// organ id, and one organs.json record per organ root, recognised by `organ` equal to its own `id`.
// Plain functions, no GPU: covered by src/scripts/tests/catalogue.test.mjs.

const ORGAN_ID = /^[a-z0-9_]{1,64}$/; // same rule as every other id (snake_case)
const MODELS_FOLDER = 'assets/models/';

// organs.json v1.0 has no organ records: everything in it is the heart.
const V1_ORGANS = [{ id: 'heart', name: { en: 'Heart', fr: 'Cœur' } }];

/** @param {unknown} id */
export const isOrganId = (id) => typeof id === 'string' && ORGAN_ID.test(id);

/**
 * The organs listed in organs.json, in file order.
 * @param {Record<string, { id: string, organ?: string, name?: object }>} meta organs.json by id
 * @returns {{ id: string, name: object }[]}
 */
export function organCatalogue(meta = {}) {
  const records = Object.values(meta);
  if (!records.some((r) => r.organ !== undefined)) return V1_ORGANS.map((o) => ({ ...o }));
  return records
    .filter((r) => r.organ === r.id && isOrganId(r.id))
    .map((r) => ({ id: r.id, name: r.name ?? { en: r.id, fr: r.id } }));
}

/**
 * Where an organ's model is: `assets/models/<id>.glb`.
 * @param {string} id organ id
 */
export function organModelUrl(id) {
  if (!isOrganId(id)) throw new TypeError(`Not an organ id: ${JSON.stringify(id)}`);
  return `${MODELS_FOLDER}${id}.glb`;
}

/**
 * Loads each organ once and keeps it: showing it again is instant and needs no network.
 * Two requests for the same organ share one download. A failed download is forgotten, so the
 * next request tries again.
 * @param {(id: string, onProgress?: (ratio: number) => void) => Promise<object>} load
 */
export function createOrganCache(load) {
  const entries = new Map(); // id -> Promise of the organ's root object

  return {
    /**
     * @param {string} id
     * @param {(ratio: number) => void} [onProgress] only called by the request that downloads
     */
    get(id, onProgress) {
      if (!isOrganId(id)) return Promise.reject(new TypeError(`Not an organ id: ${id}`));
      let entry = entries.get(id);
      if (!entry) {
        entry = Promise.resolve()
          .then(() => load(id, onProgress))
          .catch((error) => {
            entries.delete(id);
            throw error;
          });
        entries.set(id, entry);
      }
      return entry;
    },
    /** Stores an organ that was loaded somewhere else (the first one, loaded by main.mjs). */
    set(id, organ) {
      if (isOrganId(id)) entries.set(id, Promise.resolve(organ));
    },
    has: (id) => entries.has(id),
  };
}
