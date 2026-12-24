// src/engine/names.ts — navne-normalisering og -matching (flyttet 1:1 fra fladen).
import type { FormRider, FormSnapshot } from './types';

// (kept in sync with src/lib: nameKey)
export function tokensOf(s: string): string[] {
  return s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
    .replace(/[^a-z\s-]/g, ' ').split(/[\s-]+/).filter(Boolean);
}
export function nameKey(s: string): string { return tokensOf(s).sort().join(' '); }

export const kr = (n: number) => Math.round(n).toLocaleString('da-DK');

/** Læg opslags-indekserne på form-snapshottet (byKey + _R), som fladen gør ved load. */
export function prepareSnap<T extends FormSnapshot>(s: T): T {
  s.byKey = {}; for (const r of s.riders) s.byKey[r.key] = r;
  s._R = s.riders.map((r) => { const t = tokensOf(r.name); return { r, set: new Set(r.key.split(' ')), li: t.length ? t[t.length - 1] + '|' + t[0][0] : '' }; });
  return s;
}

/** Robust holdet-name -> form-rider match. holdet and PCS disagree on nicknames
 *  (Thomas/Tom Pidcock), surname additions (Gee/Gee-West) and middle names
 *  (Ion Izagirre / Ion Izagirre Insausti). Try exact, then subset both ways,
 *  then last-name + first-initial — each requiring a UNIQUE hit. */
export function matchForm(snap: FormSnapshot, name: string): FormRider | null {
  const k = nameKey(name);
  if (snap.byKey![k]) return snap.byKey![k];
  const t = tokensOf(name), set = new Set(t);
  let c = snap._R!.filter((x) => t.every((y) => x.set.has(y))); if (c.length === 1) return c[0].r;
  c = snap._R!.filter((x) => [...x.set].every((y) => set.has(y))); if (c.length === 1) return c[0].r;
  const li = t.length ? t[t.length - 1] + '|' + t[0][0] : '';
  c = snap._R!.filter((x) => x.li === li); if (c.length === 1) return c[0].r;
  return null;
}

// FUZZY-opslag (E13-bugfix, delt af manuel + auto): PCS bruger kortformer
// ("PIDCOCK Tom") hvor holdet skriver fuldt navn ("Thomas Pidcock"). Trappe:
// eksakt → token-subset → delte tokens + initial-match på resten. Entydigt ellers null.
export function fuzzyKey(k: string, list: string[]): string | null {
  if (list.includes(k)) return k;
  const t = k.split(' ');
  const hits = list.filter((a) => {
    const at = a.split(' ');
    if (at.every((x) => t.includes(x)) || t.every((x) => at.includes(x))) return true;
    const shared = at.filter((x) => t.includes(x));
    if (!shared.length) return false;
    const restA = at.filter((x) => !t.includes(x)), restT = t.filter((x) => !at.includes(x));
    return restA.length === restT.length && restA.every((x, i) => restT[i] && x[0] === restT[i][0]);
  });
  return hits.length === 1 ? hits[0] : null;
}
