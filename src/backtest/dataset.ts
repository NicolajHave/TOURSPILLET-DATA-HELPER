// src/backtest/dataset.ts — alle løb/etaper/rytterfiler vi HAR, i hukommelsen.
//
// Flerløbs-backtesten (scripts/backtestMulti.ts) arbejder på ét Dataset, så
// no-lookahead kan bevises i en test: forstyr resultaterne af etape N og
// senere i datasættet → modellens output for etape N må ikke ændre sig.
//
// IDENTITET = PCS-slug. Rytterfilernes egne slugs er afledt af navnet og
// afviger for 17 ryttere fra PCS' slug (juan-ayuso ↔ juan-ayuso-pesquera) —
// koblingstabellen (fixtures/rider-map) giver den rigtige; ellers filens slug.
//
// To profiler pr. etape:
//   profile     = RUTE-profilen (forudsigelsesmålet; classifyRouteStage — samme
//                 som buildWeb's rute for TdF 2026, inkl. punch_steep)
//   histProfile = profilen etapens resultat får i FORM-historikken (samme
//                 regel som src/lib/raceData.ts loadRace med profileScore, som
//                 scripts/lib/formHistory.ts bruger)
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { classifyStage, classifyRouteStage, type StageProfile } from '../lib/stageProfile';

export interface ResultRow { slug: string; name: string; team: string | null; rank: number | null; status: string }

export interface StageData {
  raceId: string;            // fx 'tour-de-france-2026'
  race: string;
  year: number;
  stageNo: number;
  date: string;              // ISO (fra {løb}-{år}-stages.json)
  profile: StageProfile;     // rute-profil (mål)
  histProfile: StageProfile; // profil i form-historikken
  file: string | null;       // etapefilens navn (null = ingen fil)
  results: ResultRow[];      // [] = intet resultat
  usable: boolean;           // mindst én placering (TTT uden placeringer / neutraliseret = false)
  /** rå etapefil (kun det gaten for samlet stilling læser: results/gc/gcSource). */
  raw: { results: any[]; gc?: any; gcSource?: any } | null;
}

export interface HistEntry {
  slug: string;
  date: string;
  profile: StageProfile;
  rank: number;
  /** '{løb-alias}-{år}-{etape}' for etaperækker (dublet-nøgle), ellers null. */
  stageKey: string | null;
  source: 'rider' | 'stage';
}

export interface RiderFileRec {
  file: string;
  slug: string;
  name: string;
  capturedAt: string;
  spec: Record<string, number | null> | null;
  entries: HistEntry[];
}

/** Minimal koblingstabel-grænseflade (scripts/lib/riderMap.ts RiderMapIndex). */
export interface MapLike {
  bySlug: Map<string, { personId: number; holdetName: string; pcsSlug: string | null }>;
  byNameKey: Map<string, { personId: number; holdetName: string; pcsSlug: string | null }>;
  byRiderFile: Map<string, { personId: number; holdetName: string; pcsSlug: string | null }>;
}

export interface Dataset {
  stages: StageData[];       // sorteret: dato, løb, etape
  riderFiles: RiderFileRec[];
  map: MapLike | null;
}

// Rytter-sidernes løbs-slug ↔ vores etapefilers (samme som formHistory.ts).
export const SLUG_ALIAS: Record<string, string> = { 'tour-auvergne-rhone-alpes': 'dauphine' };
export const stageKeyOf = (race: string, year: number, stageNo: number) => `${SLUG_ALIAS[race] ?? race}-${year}-${stageNo}`;
export const isoDate = (ddmm: string | null | undefined, year: number): string | null => {
  const [dd, mm] = (ddmm ?? '').split(/[/.]/);
  return dd && mm ? `${year}-${mm.padStart(2, '0')}-${dd.padStart(2, '0')}` : null;
};

/** Historik-profil for en etapefil — 1:1 med loadRace(preferProfileScore=true). */
export function histProfileOf(meta: any, stageInfo: any): StageProfile {
  const ps = stageInfo?.profileScore ?? null;
  return classifyStage(ps != null
    ? { distanceKm: stageInfo?.distanceKm ?? 0, verticalM: stageInfo?.verticalM ?? 0, profileScore: ps, discipline: meta.discipline ?? 'road' }
    : { distanceKm: 0, verticalM: meta.verticalM ?? 0, profileScore: meta.profileScore ?? undefined, parcoursType: meta.parcoursType ?? undefined, summitFinish: meta.summitFinish ?? undefined, discipline: meta.discipline ?? 'road' });
}

const readJson = (p: string): any => { try { const t = readFileSync(p, 'utf8'); return t.trim() ? JSON.parse(t) : null; } catch { return null; } };

/** Indlæs alle løb med {løb}-{år}-stages.json + etapefiler + rytterfiler. Kun
 *  etapefiler med det kanoniske navn {løb}-{år}-stage-N.json læses (som
 *  loadRace) — Vueltaens "-TTT"/"-NORESULT"-filer er bevidst udeladt. */
export function loadDataset(pcsDir: string, ridersDir: string, map: MapLike | null): Dataset {
  const stages: StageData[] = [];
  const profileIndex = new Map<string, StageProfile>(); // historik-profil for rytterfil-rækker (stages-filens ikon)
  for (const file of readdirSync(pcsDir).sort()) {
    const m = file.match(/^(.+)-(\d{4})-stages\.json$/);
    if (!m) continue;
    const rt = readJson(join(pcsDir, file));
    if (!rt) continue;
    const race = rt.race?.slug ?? m[1], year = Number(m[2]);
    for (const s of rt.stages ?? []) {
      if (s.stageNo == null) continue;
      profileIndex.set(`${race}-${year}-${s.stageNo}`, classifyStage({
        distanceKm: s.distanceKm ?? 0, verticalM: s.verticalM ?? 0, profileScore: s.profileScore ?? undefined,
        parcoursType: s.parcoursType ?? undefined, summitFinish: s.summitFinish ?? undefined, discipline: s.discipline ?? 'road',
      }));
      const sf = `${m[1]}-${year}-stage-${s.stageNo}.json`;
      const j = existsSync(join(pcsDir, sf)) ? readJson(join(pcsDir, sf)) : null;
      const info = j?.stage ?? {};
      const results: ResultRow[] = (Array.isArray(j?.results) ? j.results : []).map((r: any) => ({
        slug: r.riderSlug, name: r.riderName ?? r.riderSlug, team: r.team ?? null, rank: r.rank ?? null, status: String(r.status ?? ''),
      })).filter((r: ResultRow) => r.slug);
      stages.push({
        raceId: `${m[1]}-${year}`, race: m[1], year, stageNo: s.stageNo,
        date: isoDate(s.date, year) ?? `${year}-07-01`,
        profile: classifyRouteStage(s, info),
        histProfile: histProfileOf(s, j?.stage),
        file: j ? sf : null, results, usable: results.some((r) => r.rank != null),
        raw: j ? { results: j.results ?? [], gc: j.gc, gcSource: j.gcSource } : null,
      });
    }
  }
  stages.sort((a, b) => a.date.localeCompare(b.date) || a.raceId.localeCompare(b.raceId) || a.stageNo - b.stageNo);

  const riderFiles: RiderFileRec[] = [];
  for (const file of readdirSync(ridersDir).filter((x) => /^rider-.*\.json$/.test(x)).sort()) {
    const j = readJson(join(ridersDir, file));
    if (!j?.rider) continue;
    const e = map?.byRiderFile.get(file);
    const slug = e?.pcsSlug ?? j.rider.slug;
    const entries: HistEntry[] = [];
    for (const r of j.results ?? []) {
      // som formHistory.ts: klassement-rækker dropper (dobbelttælling), DNF o.l. har ingen placering
      if (r.rowType === 'classification' || !r.date || r.rank == null) continue;
      // TdF 2026 foldes ALTID ind fra etapefilerne (re-scrapede filer har Tour-rækker)
      if (r.raceSlug === 'tour-de-france' && r.year === 2026) continue;
      const alias = SLUG_ALIAS[r.raceSlug] ?? r.raceSlug;
      const exact = r.stageNo != null ? profileIndex.get(`${alias}-${r.year}-${r.stageNo}`) : undefined;
      const profile = exact ?? classifyStage({ distanceKm: r.distanceKm ?? 0, verticalM: r.verticalM ?? 0, discipline: r.discipline ?? 'road' });
      entries.push({ slug, date: r.date, profile, rank: r.rank, stageKey: r.rowType === 'stage' && r.stageNo != null ? stageKeyOf(r.raceSlug, r.year, r.stageNo) : null, source: 'rider' });
    }
    const sp = j.rider.specialties;
    riderFiles.push({
      file, slug, name: j.rider.name ?? slug, capturedAt: String(j.capturedAt ?? ''),
      spec: sp ? { spr: sp.sprint ?? null, clm: sp.climber ?? null, hll: sp.hills ?? null, gc: sp.gc ?? null, tt: sp.tt ?? null, odr: sp.oneday ?? null, kg: j.rider.weightKg ?? null, born: j.rider.birthYear ?? null } : null,
      entries,
    });
  }
  return { stages, riderFiles, map };
}

/** Løbene i datasættet med mindst én etape med placeringer. */
export function racesOf(ds: Dataset): string[] {
  const seen: string[] = [];
  for (const s of ds.stages) if (s.usable && !seen.includes(s.raceId)) seen.push(s.raceId);
  return seen;
}
export const stagesOf = (ds: Dataset, raceId: string) => ds.stages.filter((s) => s.raceId === raceId).sort((a, b) => a.stageNo - b.stageNo);
