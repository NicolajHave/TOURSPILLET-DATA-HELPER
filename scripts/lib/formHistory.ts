// scripts/lib/formHistory.ts — form-historik pr. rytter (flyttet fra buildWeb,
// så buildWeb og valideringen bygger PRÆCIS samme form-ryttere).
//
// IDENTITET: en rytter = én form-nøgle. Før koblingstabellen blev nøglen
// taget fra navnet i hver kilde for sig: sæsonfilen ("Juan Ayuso" → "ayuso
// juan") og etapefilernes PCS-slug ("juan-ayuso-pesquera" → "ayuso juan
// pesquera"). PCS' slugs bærer ofte 2. efternavn (Ayuso Pesquera, Skjelmose
// Jensen, Cort Nielsen, Valgren Andersen, Castrillo Zapater, Balderstone
// Roumens, Azparren Irurzun) eller anden stavning (Gee vs. Gee-West,
// kelland-brien vs. O'Brien, grossschartner vs. Großschartner) → SAMME person
// blev til to form-ryttere: sæsonfilen uden Tour-resultater + en "kun-fra-
// stage-filer"-rytter med Dauphiné/Suisse dobbelttalt og Touren. Nu: slug →
// koblingstabel → holdets personId → én kanonisk nøgle (holdet-navnet).
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { form, profileFit, type Result } from '../../src/lib/form';
import { classifyStage, type StageProfile } from '../../src/lib/stageProfile';
import { loadRace, type StageRec } from '../../src/lib/raceData';
import { nameKey } from '../../src/engine/names';
import { canonicalKey, type RiderMapIndex, type RiderMapEntry } from './riderMap';

export const PROFILES: StageProfile[] = ['sprint', 'punch', 'break', 'mountain', 'itt', 'ttt'];
// PCS serves some races under a different canonical slug on rider pages than on
// the race overview. Map rider-row slug -> our stages-file slug for exact lookup.
const SLUG_ALIAS: Record<string, string> = { 'tour-auvergne-rhone-alpes': 'dauphine' };

export interface FormRiderOut {
  key: string; name: string; form: number; fit: Record<string, number>; n: number;
  personId?: number;
  spec?: Record<string, number | null>;
}

export interface FormHistory {
  races: string[];
  stages: StageRec[];
  riders: FormRiderOut[];
  riderFiles: string[];
  maxDate: string;
  stats: { exact: number; fallback: number; dropped: number; filled: number; liveFolded: number; specialties: number; viaMap: number };
  /** fuzzy-fallbacks (slug ikke i koblingstabellen) — ADVARSEL. */
  fuzzyFallbacks: string[];
  /** samme personId på to form-ryttere — FEJL (skal være tom). */
  duplicatePersons: Array<{ personId: number; holdetName: string; keys: string[] }>;
  /** mulige dubletter (fuzzy-heuristik) — ADVARSEL. */
  possibleDuplicates: string[];
  /** startende (i tabellen m. PCS-slug) uden sæsonfil — ADVARSEL. */
  startersWithoutSeasonFile: RiderMapEntry[];
}

export function buildFormHistory(pcsDir: string, ridersDir: string, map: RiderMapIndex | null, mapRace = 'tour-de-france'): FormHistory {
  // discover 2026 races that have a stages file
  const races = readdirSync(pcsDir).map((x) => x.match(/^(.+)-2026-stages\.json$/)).filter(Boolean).map((m) => m![1]);
  const stages = races.flatMap((slug) => loadRace(pcsDir, slug, slug, 2026, true));
  stages.sort((a, b) => a.date.localeCompare(b.date) || a.stageNo - b.stageNo);

  // EXACT-profile index from every stages-file we have: raceSlug-year-stageNo -> profile.
  const profileIndex = new Map<string, StageProfile>();
  for (const file of readdirSync(pcsDir)) {
    const m = file.match(/^(.+)-(\d{4})-stages\.json$/);
    if (!m) continue;
    const rt = JSON.parse(readFileSync(join(pcsDir, file), 'utf8'));
    for (const s of rt.stages ?? []) {
      if (s.stageNo == null) continue;
      profileIndex.set(`${rt.race?.slug ?? m[1]}-${m[2]}-${s.stageNo}`, classifyStage({
        distanceKm: s.distanceKm ?? 0, verticalM: s.verticalM ?? 0, profileScore: s.profileScore ?? undefined,
        parcoursType: s.parcoursType ?? undefined, summitFinish: s.summitFinish ?? undefined, discipline: s.discipline ?? 'road',
      }));
    }
  }

  const history = new Map<string, Result[]>();
  const rawNameByKey = new Map<string, string>();
  const personIdByKey = new Map<string, number>();
  const keysByPerson = new Map<number, Set<string>>();
  const notePerson = (key: string, e: RiderMapEntry | undefined) => {
    if (!e) return;
    personIdByKey.set(key, e.personId);
    if (!keysByPerson.has(e.personId)) keysByPerson.set(e.personId, new Set());
    keysByPerson.get(e.personId)!.add(key);
  };

  // PRIMARY history source: rider season files (whole-season, per rider). Profile
  // per row = exact stages-file lookup, else vert/km/profileScore fallback. Drop
  // classification rows (standings, would double-count the stage finishes).
  const riderFiles = readdirSync(ridersDir).filter((x) => /^rider-.*\.json$/.test(x));
  const cov = { exact: 0, fallback: 0, dropped: 0 };
  let viaMap = 0;
  // PCS-SPECIALTIES pr. rytter (pcs-rider v3): ryttertype-prior til renheds-
  // dæmpningen. Kun til stede for re-scrapede ryttere.
  const specByKey = new Map<string, Record<string, number | null>>();
  for (const file of riderFiles) {
    const j = JSON.parse(readFileSync(join(ridersDir, file), 'utf8'));
    const entry = map?.byRiderFile.get(file);
    const key = entry ? canonicalKey(entry) : nameKey(j.rider.name);
    if (entry) viaMap++;
    notePerson(key, entry);
    rawNameByKey.set(key, j.rider.name);
    if (!history.has(key)) history.set(key, []);
    if (j.rider.specialties) {
      const s = j.rider.specialties;
      specByKey.set(key, { spr: s.sprint ?? null, clm: s.climber ?? null, hll: s.hills ?? null, gc: s.gc ?? null, tt: s.tt ?? null, odr: s.oneday ?? null, kg: j.rider.weightKg ?? null, born: j.rider.birthYear ?? null });
    }
    for (const r of j.results ?? []) {
      if (r.rowType === 'classification' || !r.date || r.rank == null) { if (r.rowType === 'classification') cov.dropped++; continue; }
      // DEDUPE-GUARD: re-scrapede rytterfiler (midt i Touren) indeholder nu
      // tour-de-france-2026-rækker — dem folder vi ALTID ind fra etape-filerne.
      if (r.raceSlug === 'tour-de-france' && r.year === 2026) continue;
      const slug = SLUG_ALIAS[r.raceSlug] ?? r.raceSlug;
      const exact = r.stageNo != null ? profileIndex.get(`${slug}-${r.year}-${r.stageNo}`) : undefined;
      const profile = exact ?? classifyStage({ distanceKm: r.distanceKm ?? 0, verticalM: r.verticalM ?? 0, discipline: r.discipline ?? 'road' });
      exact ? cov.exact++ : cov.fallback++;
      history.get(key)!.push({ riderId: 0, date: r.date, profile, rank: r.rank, finished: true });
    }
  }
  // Keys der stammer fra en rytter-fil (sæson-historik til juni). Rytter-filerne
  // er hentet FØR Touren, så tour-de-france-2026-etaperne er IKKE i dem → de kan
  // foldes ind uden dobbelttælling. Dauphiné/Suisse/Giro er derimod allerede i
  // filerne, så dem må vi ikke tilføje igen.
  const filedKeys = new Set(history.keys());
  const filedList = [...filedKeys];
  const fuzzyFallbacks: string[] = [];
  const fuzzySeen = new Map<string, string>();
  // slug → form-nøgle: koblingstabel først; ellers slug-navnet; ellers en
  // STRENG fuzzy-fallback mod sæsonfilerne (token-delmængde begge veje,
  // entydigt — IKKE initial-reglen, der fx ville gøre "kevin-vermaerke" til
  // Kévin Vauquelin) med advarsel. Kun-fra-etapefiler-ryttere fra for-løbene
  // (ikke i Touren) får ingen advarsel, når intet matcher.
  const keyOfSlug = (slug: string, race: string): string => {
    const e = map?.bySlug.get(slug);
    if (e) { const k = canonicalKey(e); notePerson(k, e); return k; }
    const k0 = nameKey(slug.replace(/-/g, ' '));
    if (filedKeys.has(k0) || !map) return k0;
    if (fuzzySeen.has(slug)) return fuzzySeen.get(slug)!;
    const fk = subsetKey(k0, filedList);
    fuzzySeen.set(slug, fk ?? k0);
    if (fk) fuzzyFallbacks.push(`PCS-slug "${slug}" (${race}) er ikke i koblingstabellen — koblet til sæsonfil-rytter "${rawNameByKey.get(fk)}" via navne-delmængde`);
    else if (race === mapRace) fuzzyFallbacks.push(`PCS-slug "${slug}" er ikke i koblingstabellen og matcher ingen sæsonfil — egen form-rytter`);
    return fk ?? k0;
  };
  // SECONDARY: 2026 stage results. For ryttere UDEN sæson-fil: alle etaper
  // (cold-start). For ryttere MED fil: KUN den live Tour (E1+).
  let filled = 0, liveFolded = 0;
  for (const st of stages) {
    for (const fin of st.finishers) {
      const key = keyOfSlug(fin.slug, st.race);
      if (filedKeys.has(key)) {
        if (st.race !== 'tour-de-france') continue; // for-løb ligger allerede i filen
        liveFolded++;
      } else {
        if (!rawNameByKey.has(key)) { rawNameByKey.set(key, fin.slug); filled++; }
        if (!history.has(key)) history.set(key, []);
      }
      history.get(key)!.push({ riderId: 0, date: st.date, profile: st.profile, rank: fin.rank, finished: true });
    }
  }

  // as-of = SENESTE resultatdato i data (dynamisk!).
  let maxDate = '2026-07-03';
  for (const results of history.values()) for (const r of results) if (r.date > maxDate) maxDate = r.date;
  const asOf = new Date(maxDate);

  const riders: FormRiderOut[] = [...history.entries()].map(([key, results]) => {
    const fit: Record<string, number> = {};
    for (const p of PROFILES) fit[p] = profileFit(results, p, asOf);
    // AFLEDT: stejl punch (mur-finale) = 0.6·punch + 0.4·max(mountain, break).
    fit['punch_steep'] = +(0.6 * fit['punch'] + 0.4 * Math.max(fit['mountain'], fit['break'])).toFixed(3);
    const spec = specByKey.get(key);
    const personId = personIdByKey.get(key);
    return { key, name: rawNameByKey.get(key)!, form: form(results, asOf), fit, n: results.length, ...(personId != null ? { personId } : {}), ...(spec ? { spec } : {}) };
  });

  // KONTROL: samme person som to form-ryttere. (a) via koblingstabellen
  // (samme personId under to nøgler); (b) en ikke-kortlagt form-rytter hvis
  // navn entydigt er en kortlagt rytters navn.
  const duplicatePersons: FormHistory['duplicatePersons'] = [];
  for (const [pid, keys] of keysByPerson) if (keys.size > 1) duplicatePersons.push({ personId: pid, holdetName: map!.byPersonId.get(pid)!.holdetName, keys: [...keys] });
  if (map) for (const r of riders) {
    if (r.personId != null) continue;
    const e = map.byNameKey.get(r.key);
    if (e && e.pcsSlug) duplicatePersons.push({ personId: e.personId, holdetName: e.holdetName, keys: [canonicalKey(e), r.key] });
  }
  // (c) heuristik → kun ADVARSEL: ikke-kortlagt form-rytter hvis navn entydigt
  // er en token-del-/overmængde af en kortlagt rytters (fx et slug med 2. efternavn fra et
  // for-løb, som tabellen ikke kender).
  const possibleDuplicates: string[] = [];
  if (map) {
    const mappedKeys = riders.filter((r) => r.personId != null).map((r) => r.key);
    for (const r of riders) {
      if (r.personId != null || duplicatePersons.some((d) => d.keys.includes(r.key))) continue;
      const fk = subsetKey(r.key, mappedKeys);
      if (fk) possibleDuplicates.push(`form-rytteren "${r.name}" (kun fra etapefiler, ${r.n} resultater) ligner "${rawNameByKey.get(fk)}" — samme person? Tilføj slug'et i koblingstabellen, hvis ja.`);
    }
  }
  const startersWithoutSeasonFile = map ? map.file.riders.filter((e) => e.pcsSlug && !e.riderFile) : [];

  return {
    races, stages, riders, riderFiles, maxDate, fuzzyFallbacks, duplicatePersons, possibleDuplicates, startersWithoutSeasonFile,
    stats: { ...cov, filled, liveFolded, specialties: specByKey.size, viaMap },
  };
}

/** Entydigt hit hvor den ene nøgles tokens er en delmængde af den andens
 *  ("ayuso juan pesquera" ↔ "ayuso juan"). Strengere end fuzzyKey (ingen
 *  initial-regel) — bruges hvor et forkert match ville flette to personers form. */
export function subsetKey(k: string, list: string[]): string | null {
  const t = k.split(' ');
  const hits = list.filter((a) => { if (a === k) return true; const at = a.split(' '); return at.every((x) => t.includes(x)) || t.every((x) => at.includes(x)); });
  return hits.length === 1 ? hits[0] : null;
}
