import { HISTORY_LIMIT, type HistoryEntry, type LogStore, type PutResult, type StoredState } from './types.js';
import type { StateDoc } from './merge.js';

type Mem = LogStore & { _data: Map<string, StoredState>; _history: Map<string, (StoredState & { by: string | null })[]>; failNext?: boolean };

export function createMemoryStore(): Mem {
  const data = new Map<string, StoredState>();
  const hist = new Map<string, (StoredState & { by: string | null })[]>();
  const store: Mem = {
    _data: data,
    _history: hist,
    async get(key) {
      if (store.failNext) { store.failNext = false; throw new Error('simuleret fejl'); }
      const s = data.get(key);
      return s ? structuredClone(s) : null;
    },
    async put(key, doc: StateDoc, expectedVersion, by): Promise<PutResult> {
      const cur = data.get(key);
      const curVersion = cur ? cur.version : 0;
      if (curVersion !== expectedVersion) return { ok: false, current: cur ? structuredClone(cur) : { doc: null, version: 0, updatedAt: new Date(0).toISOString() } };
      const next: StoredState = { doc: structuredClone(doc), version: curVersion + 1, updatedAt: new Date().toISOString() };
      data.set(key, next);
      const h = hist.get(key) || [];
      h.push({ ...structuredClone(next), by });
      while (h.length > HISTORY_LIMIT) h.shift();
      hist.set(key, h);
      return { ok: true, version: next.version, updatedAt: next.updatedAt };
    },
    async history(key): Promise<HistoryEntry[]> {
      return (hist.get(key) || []).map((h) => ({ version: h.version, savedAt: h.updatedAt, by: h.by })).reverse();
    },
    async getVersion(key, version) {
      const h = (hist.get(key) || []).find((x) => x.version === version);
      return h ? structuredClone({ doc: h.doc, version: h.version, updatedAt: h.updatedAt }) : null;
    },
  };
  return store;
}
