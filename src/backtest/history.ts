// src/backtest/history.ts — form-historik AS-OF en dato (no-lookahead).
//
// Kilder (på tværs af ALLE løb): rytterfilernes sæsonrækker + alle etapefilers
// placeringer. Dubletter (samme rytter, samme etape i begge kilder) tælles én
// gang; rytterfilens række vinder (som buildWeb for for-løbene), undtagen TdF
// 2026, hvor rytterfil-rækkerne allerede er droppet (dataset.ts) og etapefilen
// bruges. Kun resultater dateret STRENGT FØR cutoff tæller.
//
// Forskel til buildWeb/formHistory.ts (forklarer TdF 2026-tolerancen):
//   1. etapefiler fra 2025 (TdF, Vuelta) tæller med — buildWeb læser kun 2026-løb
//   2. ryttere MED sæsonfil får også etapefil-resultater, filen ikke har
//      (buildWeb: kun den live Tour)
//   3. as-of-datoen = seneste resultatdato før cutoff (buildWeb: samme, men
//      med gulv 2026-07-03, som kun rammer TdF 2026 E1)
//   4. PCS-ryttertyper (specialties) bruges kun, hvis rytterfilen er hentet
//      før cutoff (vagten i buildWeb advarer kun — her håndhæves den)
import { form, profileFit, type Result } from '../lib/form';
import type { StageProfile } from '../lib/stageProfile';
import type { FormRider } from '../engine/types';
import type { Dataset, HistEntry } from './dataset';

export const PROFILES: StageProfile[] = ['sprint', 'punch', 'break', 'mountain', 'itt', 'ttt'];

export interface HistoryIndex {
  /** slug → alle resultater (begge kilder, dubletter fjernet), sorteret på dato. */
  bySlug: Map<string, HistEntry[]>;
  /** slug → visningsnavn (sæsonfilens navn, ellers PCS-navnet). */
  nameOf: Map<string, string>;
  /** slug → (capturedAt, specialties) fra sæsonfilen. */
  specOf: Map<string, { capturedAt: string; spec: Record<string, number | null> }>;
  /** alle slugs i datasættet (sorteret) → stabile syntetiske id'er. */
  slugs: string[];
}

export function buildHistoryIndex(ds: Dataset): HistoryIndex {
  const bySlug = new Map<string, HistEntry[]>();
  const nameOf = new Map<string, string>();
  const specOf = new Map<string, { capturedAt: string; spec: Record<string, number | null> }>();
  const seen = new Map<string, Set<string>>(); // slug → stageKeys fra rytterfilen
  const push = (e: HistEntry) => { if (!bySlug.has(e.slug)) bySlug.set(e.slug, []); bySlug.get(e.slug)!.push(e); };
  for (const rf of ds.riderFiles) {
    nameOf.set(rf.slug, rf.name);
    if (rf.spec) specOf.set(rf.slug, { capturedAt: rf.capturedAt, spec: rf.spec });
    if (!bySlug.has(rf.slug)) bySlug.set(rf.slug, []);
    const keys = seen.get(rf.slug) ?? new Set<string>();
    for (const e of rf.entries) { push(e); if (e.stageKey) keys.add(e.stageKey); }
    seen.set(rf.slug, keys);
  }
  for (const st of ds.stages) {
    if (!st.usable) continue;
    const key = `${st.race}-${st.year}-${st.stageNo}`;
    for (const r of st.results) {
      if (!nameOf.has(r.slug)) nameOf.set(r.slug, r.name);
      if (r.rank == null) continue;
      if (seen.get(r.slug)?.has(key)) continue; // står allerede i sæsonfilen
      push({ slug: r.slug, date: st.date, profile: st.histProfile, rank: r.rank, stageKey: key, source: 'stage' });
    }
  }
  for (const a of bySlug.values()) a.sort((x, y) => x.date.localeCompare(y.date));
  return { bySlug, nameOf, specOf, slugs: [...nameOf.keys()].sort() };
}

export interface RiderIdentity { personId: number; key: string; name: string }

export interface FormAsOf {
  /** seneste resultatdato før cutoff (form-ankeret), null = ingen data overhovedet. */
  asOf: string | null;
  riders: FormRider[];
  /** slug → antal resultater før cutoff (til form-dækning). */
  nBySlug: Map<string, number>;
  /** slug → antal resultater før cutoff pr. historik-profil (til profil-dækning). */
  nProfBySlug: Map<string, Record<string, number>>;
  /** slug → form-rytteren (til opslag). */
  bySlug: Map<string, FormRider>;
}

/** Form + profil-fit for alle ryttere med mindst ét resultat FØR cutoff (ISO-dato). */
export function formAsOf(idx: HistoryIndex, cutoff: string, identity: (slug: string) => RiderIdentity, opts: { specGuard: boolean } = { specGuard: true }): FormAsOf {
  const before = new Map<string, HistEntry[]>();
  let maxDate: string | null = null;
  for (const [slug, a] of idx.bySlug) {
    const b = a.filter((e) => e.date < cutoff);
    if (!b.length) continue;
    before.set(slug, b);
    const last = b[b.length - 1].date;
    if (maxDate == null || last > maxDate) maxDate = last;
  }
  const riders: FormRider[] = [], nBySlug = new Map<string, number>(), bySlug = new Map<string, FormRider>();
  const nProfBySlug = new Map<string, Record<string, number>>();
  if (maxDate == null) return { asOf: null, riders, nBySlug, nProfBySlug, bySlug };
  const asOf = new Date(maxDate);
  for (const slug of [...before.keys()].sort()) {
    const results: Result[] = before.get(slug)!.map((e) => ({ riderId: 0, date: e.date, profile: e.profile, rank: e.rank, finished: true }));
    const fit: Record<string, number> = {};
    for (const p of PROFILES) fit[p] = profileFit(results, p, asOf);
    // AFLEDT (som formHistory.ts): stejl punch = 0.6·punch + 0.4·max(mountain, break)
    fit['punch_steep'] = +(0.6 * fit['punch'] + 0.4 * Math.max(fit['mountain'], fit['break'])).toFixed(3);
    const id = identity(slug);
    const s = idx.specOf.get(slug);
    const useSpec = s && (!opts.specGuard || s.capturedAt.slice(0, 10) < cutoff);
    const r: FormRider = { key: id.key, name: id.name, form: form(results, asOf), fit, n: results.length, personId: id.personId, ...(useSpec ? { spec: s!.spec } : {}) };
    riders.push(r); nBySlug.set(slug, results.length); bySlug.set(slug, r);
    const np: Record<string, number> = {};
    for (const e of results) np[e.profile] = (np[e.profile] || 0) + 1;
    nProfBySlug.set(slug, np);
  }
  return { asOf: maxDate, riders, nBySlug, nProfBySlug, bySlug };
}
