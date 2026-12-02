// Track C: quiz progress saved on the device (localStorage), per organ: best score, sessions
// played, and the questions missed last time (for "Retry the ones I missed").
// Storage can be missing or blocked (private mode): then progress only lasts until the page closes.

const KEY = 'hav.quiz.v1';

function memoryStorage() {
  const data = new Map();
  return {
    getItem: (k) => (data.has(k) ? data.get(k) : null),
    setItem: (k, v) => data.set(k, String(v)),
  };
}

function defaultStorage() {
  try {
    return globalThis.localStorage ?? memoryStorage();
  } catch {
    return memoryStorage();
  }
}

/**
 * @param {{ getItem(k: string): string | null, setItem(k: string, v: string): void }} [storage]
 */
export function createProgress(storage = defaultStorage()) {
  let fallback = null; // used once the real storage fails

  function read() {
    try {
      const data = JSON.parse((fallback ?? storage).getItem(KEY) ?? '{}');
      return data && typeof data === 'object' && !Array.isArray(data) ? data : {};
    } catch {
      return {};
    }
  }

  function write(data) {
    try {
      (fallback ?? storage).setItem(KEY, JSON.stringify(data));
    } catch {
      fallback ??= memoryStorage();
      fallback.setItem(KEY, JSON.stringify(data));
    }
  }

  const keyOf = (organ) => organ || 'all';

  return {
    /** @returns {{ best: number | null, bestOf: number | null, played: number, missed: string[] }} */
    get(organ) {
      const entry = read()[keyOf(organ)] ?? {};
      return {
        best: Number.isInteger(entry.best) ? entry.best : null,
        bestOf: Number.isInteger(entry.bestOf) ? entry.bestOf : null,
        played: Number.isInteger(entry.played) ? entry.played : 0,
        missed: Array.isArray(entry.missed)
          ? entry.missed.filter((id) => typeof id === 'string')
          : [],
      };
    },
    /**
     * Records a finished session. Best scores are compared as a share of the questions asked:
     * 9 / 10 (90 %) does not beat 5 / 5 (100 %). A retry of missed questions (`countsForBest`
     * false) updates the missed list but not the best score.
     * @returns {{ newBest: boolean }}
     */
    record(organ, { score, total, missed, countsForBest = true }) {
      const data = read();
      const key = keyOf(organ);
      const entry = data[key] ?? {};
      const before = Number.isInteger(entry.best) && entry.bestOf ? entry.best / entry.bestOf : -1;
      const newBest = countsForBest && total > 0 && score / total > before;
      data[key] = {
        best: newBest ? score : entry.best,
        bestOf: newBest ? total : entry.bestOf,
        played: (Number.isInteger(entry.played) ? entry.played : 0) + 1,
        missed: missed.slice(0, 50),
      };
      write(data);
      return { newBest };
    },
  };
}
