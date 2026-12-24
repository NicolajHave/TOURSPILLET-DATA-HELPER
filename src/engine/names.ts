// src/engine/names.ts — navne-normalisering og -matching (flyttet 1:1 fra fladen).
import type { FormRider, FormSnapshot } from './types';

// Bogstaver som NFD IKKE splitter i grundbogstav + accent (ø, æ, ß, ł, …).
// Uden denne tabel blev de til mellemrum: "Wærenskjold" → "w renskjold",
// "Großschartner" → "gro schartner" — og matchede aldrig PCS-slugs som
// "soren-waerenskjold"/"felix-grossschartner". Translitterationen følger
// PCS' egne slugs (æ→ae, ø→o, ß→ss, ł→l).
const FOLD: Record<string, string> = {
  'ß': 'ss', 'ẞ': 'ss', 'æ': 'ae', 'Æ': 'ae', 'ø': 'o', 'Ø': 'o', 'œ': 'oe', 'Œ': 'oe',
  'ł': 'l', 'Ł': 'l', 'đ': 'd', 'Đ': 'd', 'ð': 'd', 'Ð': 'd', 'þ': 'th', 'Þ': 'th', 'ı': 'i',
};
/** Accent- og specialtegn-fri, små bogstaver (før tokenisering). */
export function foldName(s: string): string {
  return s.replace(/[ßẞæÆøØœŒłŁđĐðÐþÞı]/g, (c) => FOLD[c] ?? c)
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
}

// (src/lib/valueFormula.ts' nameKey bruger samme foldName)
export function tokensOf(s: string): string[] {
  return foldName(s).replace(/[^a-z\s-]/g, ' ').split(/[\s-]+/).filter(Boolean);
}
export function nameKey(s: string): string { return tokensOf(s).sort().join(' '); }

export const kr = (n: number) => Math.round(n).toLocaleString('da-DK');

/** Læg opslags-indekserne på form-snapshottet (byKey + _R), som fladen gør ved load. */
export function prepareSnap<T extends FormSnapshot>(s: T): T {
  s.byKey = {}; for (const r of s.riders) s.byKey[r.key] = r;
  // Koblingstabellen (fixtures/rider-map) har givet form-rytterne holdets
  // personId i buildWeb → opslag på id først, navn kun som fallback.
  s.byPersonId = {}; for (const r of s.riders) if (r.personId != null) s.byPersonId[r.personId] = r;
  s._R = s.riders.map((r) => { const t = tokensOf(r.name); return { r, set: new Set(r.key.split(' ')), li: t.length ? t[t.length - 1] + '|' + t[0][0] : '' }; });
  return s;
}

/** Robust holdet-name -> form-rider match. holdet and PCS disagree on nicknames
 *  (Thomas/Tom Pidcock), surname additions (Gee/Gee-West) and middle names
 *  (Ion Izagirre / Ion Izagirre Insausti). Try exact, then subset both ways,
 *  then last-name + first-initial — each requiring a UNIQUE hit. */
export function matchForm(snap: FormSnapshot, name: string, personId?: number | null): FormRider | null {
  if (personId != null && snap.byPersonId && snap.byPersonId[personId]) return snap.byPersonId[personId];
  const k = nameKey(name);
  if (snap.byKey![k]) return snap.byKey![k];
  const t = tokensOf(name), set = new Set(t);
  const hit = (r: FormRider, how: string) => { warnFuzzy(snap, `matchForm: "${name}" → form-rytter "${r.name}" via ${how} (ikke i koblingstabellen)`); return r; };
  let c = snap._R!.filter((x) => t.every((y) => x.set.has(y))); if (c.length === 1) return hit(c[0].r, 'token-delmængde');
  c = snap._R!.filter((x) => [...x.set].every((y) => set.has(y))); if (c.length === 1) return hit(c[0].r, 'token-overmængde');
  const li = t.length ? t[t.length - 1] + '|' + t[0][0] : '';
  c = snap._R!.filter((x) => x.li === li); if (c.length === 1) return hit(c[0].r, 'efternavn+initial');
  return null;
}

/** Fuzzy-fallback er en ADVARSEL: koblingstabellen burde have dækket rytteren.
 *  Hver besked logges én gang pr. snapshot (snap._fuzzy) + console.warn. */
export function warnFuzzy(snap: { _fuzzy?: Set<string> } | null | undefined, msg: string): void {
  if (!snap) return;
  if (!snap._fuzzy) snap._fuzzy = new Set<string>();
  if (snap._fuzzy.has(msg)) return;
  snap._fuzzy.add(msg);
  if (typeof console !== 'undefined' && !(globalThis as any).__ENGINE_QUIET_FUZZY) console.warn(`[navnematch] ${msg}`);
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
