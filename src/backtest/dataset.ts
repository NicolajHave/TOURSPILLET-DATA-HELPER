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
import { nameKey } from '../engine/names';
import { isGameRace } from '../ingest/races';
import { pcsStageSchemaErrors, summarizeStage, checkStageResult, prevRankedBefore, type StageSummary } from '../ingest/validate';

export interface ResultRow { slug: string; name: string; team: string | null; rank: number | null; status: string }

/** Ekstra felter fra et "helt løb"-scrape (fixtures/pcs-history). Bruges KUN til
 *  at måle (regel-kr), aldrig til forudsigelsen. null = feltet findes ikke. */
export interface StageExtra {
  /** sekunder efter vinderen pr. rytter. */
  gapSec: Record<string, number> | null;
  /** samlet stilling efter etapen: rang + slug (mindst top-10). */
  gc: Array<{ rank: number; slug: string }> | null;
  /** stillinger efter etapen i rangorden (point = samlede point i klassementet). */
  points: Array<{ slug: string; points: number | null }> | null;
  kom: Array<{ slug: string; points: number | null }> | null;
  youth: Array<{ slug: string }> | null;
  tttTeams: string[] | null;
  combative: string | null;
}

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
  extra: StageExtra | null;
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
  /** etaper i fixtures/pcs-history, der ikke kunne bruges (og hvorfor). */
  skipped: string[];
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

/** Ekstra felter for en etapefil. Den gamle top-10 (`gc`: rang + navn) bruges kun,
 *  når den er hentet fra etapens egen -gc-side uden spejl-advarsel; TdF 2026 E8's
 *  gc uden kilde er en forkert tabel (KNOWN_GAPS) og tælles IKKE med. */
export function stageExtraOf(j: any, race: string, year: number, n: number): StageExtra | null {
  if (!j) return null;
  const res: any[] = Array.isArray(j.results) ? j.results : [];
  const gaps = res.filter((r) => r.rank != null && typeof r.gapSec === 'number');
  const ranked = res.filter((r) => r.rank != null).length;
  let gc: StageExtra['gc'] = null;
  if (Array.isArray(j.gcFull) && j.gcFull.length >= 10) gc = j.gcFull.map((g: any) => ({ rank: g.rank, slug: g.riderSlug }));
  else if (Array.isArray(j.gc) && j.gc.length >= 10 && new RegExp(`^/race/[a-z0-9-]+/${year}/stage-${n}-gc$`).test(String(j.gcSource ?? ''))) {
    const byKey = new Map(res.map((r) => [nameKey(r.riderName ?? ''), r.riderSlug]));
    const xs = j.gc.map((g: any) => ({ rank: g.rank, slug: byKey.get(nameKey(g.name)) }));
    if (xs.every((x: any) => x.slug)) gc = xs;
  }
  const cls = (xs: any) => (Array.isArray(xs) && xs.length ? [...xs].sort((a, b) => a.rank - b.rank).map((x: any) => ({ slug: x.riderSlug, points: typeof x.points === 'number' ? x.points : null })) : null);
  const e: StageExtra = {
    gapSec: ranked && gaps.length >= 0.8 * ranked ? Object.fromEntries(gaps.map((r) => [r.riderSlug, r.gapSec])) : null,
    gc, points: cls(j.classifications?.points), kom: cls(j.classifications?.kom), youth: cls(j.classifications?.youth),
    tttTeams: Array.isArray(j.ttt) && j.ttt.length ? [...j.ttt].sort((a: any, b: any) => a.rank - b.rank).map((t: any) => t.team) : null,
    combative: j.combativeSlug ?? null,
  };
  return Object.values(e).some((v) => v != null) ? e : null;
}

/** Etapefiler + oversigter fra fixtures/pcs-history. Kun etaper, der består de
 *  samme plausibilitetsregler som indsendelsen OG har en dato, tages med — en
 *  etape uden dato kan ikke placeres i tiden uden risiko for at se fremtiden. */
function loadHistory(dir: string, skipped: string[]) {
  const races = new Map<string, { race: string; year: number; meta: Map<number, any>; stages: Map<number, any> }>();
  if (!existsSync(dir)) return races;
  const get = (race: string, year: number) => { const k = `${race}-${year}`; if (!races.has(k)) races.set(k, { race, year, meta: new Map(), stages: new Map() }); return races.get(k)!; };
  for (const file of readdirSync(dir).sort()) {
    const mS = file.match(/^(.+)-(\d{4})-stages\.json$/), mE = file.match(/^(.+)-(\d{4})-stage-(\d+)\.json$/);
    if (!mS && !mE) continue;
    if (isGameRace((mS || mE)![1], Number((mS || mE)![2]))) { skipped.push(`${file}: løbet er et holdet-spil — fixtures/pcs gælder`); continue; }
    const j = readJson(join(dir, file));
    if (!j) { skipped.push(`${file}: kan ikke læses`); continue; }
    const r = get((mS || mE)![1], Number((mS || mE)![2]));
    if (mS) { for (const s of Array.isArray(j.stages) ? j.stages : []) if (s?.stageNo != null) r.meta.set(s.stageNo, s); } else r.stages.set(Number(mE![3]), j);
  }
  for (const r of races.values()) {
    const ok: StageSummary[] = [];
    for (const n of [...r.stages.keys()].sort((a, b) => a - b)) {
      const j = r.stages.get(n), id = `${r.race}-${r.year} E${n}`;
      const drop = (why: string) => { skipped.push(`${id}: ${why}`); r.stages.delete(n); };
      const errs = pcsStageSchemaErrors(j, r.race, r.year, n);
      if (errs.length) { drop(errs.join('; ')); continue; }
      const date = String(j.stage?.date ?? isoDate(r.meta.get(n)?.date, r.year) ?? '');
      if (!date.startsWith(`${r.year}-`)) { drop('ingen dato'); continue; }
      const s = summarizeStage(n, j);
      const bad = s.preview ? [] : checkStageResult(s, ok, prevRankedBefore(ok, n)).filter((i) => i.level === 'FEJL');
      if (bad.length) { drop(bad[0].msg); continue; }
      ok.push(s);
    }
    // etapefilen ved bedst selv, om det var en tidskørsel; oversigten har ikonet
    for (const [n, j] of r.stages) {
      const m = r.meta.get(n) ?? {};
      r.meta.set(n, { ...m, stageNo: n, date: m.date ?? null, isoDate: j.stage.date ?? isoDate(m.date, r.year), distanceKm: m.distanceKm ?? j.stage.distanceKm, parcoursType: m.parcoursType ?? j.stage.parcoursType, discipline: j.stage.discipline ?? m.discipline ?? 'road' });
    }
  }
  return races;
}

/** Indlæs alle løb med {løb}-{år}-stages.json + etapefiler + rytterfiler. Kun
 *  etapefiler med det kanoniske navn {løb}-{år}-stage-N.json læses (som
 *  loadRace) — Vueltaens "-TTT"/"-NORESULT"-filer er bevidst udeladt.
 *  historyDir (fixtures/pcs-history): hele løb hentet med "Hent helt løb"; findes
 *  en etape begge steder, bruges den rigere fra historyDir. */
export function loadDataset(pcsDir: string, ridersDir: string, map: MapLike | null, historyDir?: string): Dataset {
  const stages: StageData[] = [];
  const skipped: string[] = [];
  const history = historyDir ? loadHistory(historyDir, skipped) : new Map<string, never>() as ReturnType<typeof loadHistory>;
  const profileIndex = new Map<string, StageProfile>(); // historik-profil for rytterfil-rækker (stages-filens ikon)
  const overviews: Array<{ fileRace: string; race: string; year: number; metas: any[] }> = [];
  for (const file of readdirSync(pcsDir).sort()) {
    const m = file.match(/^(.+)-(\d{4})-stages\.json$/);
    if (!m) continue;
    const rt = readJson(join(pcsDir, file));
    if (!rt) continue;
    overviews.push({ fileRace: m[1], race: rt.race?.slug ?? m[1], year: Number(m[2]), metas: [...(rt.stages ?? [])] });
  }
  for (const h of history.values()) {
    const o = overviews.find((x) => x.fileRace === h.race && x.year === h.year);
    if (!o) { overviews.push({ fileRace: h.race, race: h.race, year: h.year, metas: [...h.meta.values()] }); continue; }
    for (const [n, meta] of h.meta) {
      const i = o.metas.findIndex((x) => x.stageNo === n);
      if (i < 0) o.metas.push(meta); else if (h.stages.has(n)) o.metas[i] = { ...o.metas[i], isoDate: meta.isoDate, discipline: meta.discipline, parcoursType: o.metas[i].parcoursType ?? meta.parcoursType };
    }
  }
  for (const { fileRace, race, year, metas } of overviews) {
    const hist = history.get(`${fileRace}-${year}`);
    for (const s of metas) {
      if (s.stageNo == null) continue;
      profileIndex.set(`${race}-${year}-${s.stageNo}`, classifyStage({
        distanceKm: s.distanceKm ?? 0, verticalM: s.verticalM ?? 0, profileScore: s.profileScore ?? undefined,
        parcoursType: s.parcoursType ?? undefined, summitFinish: s.summitFinish ?? undefined, discipline: s.discipline ?? 'road',
      }));
      const sf = `${fileRace}-${year}-stage-${s.stageNo}.json`;
      const j = hist?.stages.get(s.stageNo) ?? (existsSync(join(pcsDir, sf)) ? readJson(join(pcsDir, sf)) : null);
      const info = j?.stage ?? {};
      const results: ResultRow[] = (Array.isArray(j?.results) ? j.results : []).map((r: any) => ({
        slug: r.riderSlug, name: r.riderName ?? r.riderSlug, team: r.team ?? null, rank: r.rank ?? null, status: String(r.status ?? ''),
      })).filter((r: ResultRow) => r.slug);
      stages.push({
        raceId: `${fileRace}-${year}`, race: fileRace, year, stageNo: s.stageNo,
        date: s.isoDate ?? isoDate(s.date, year) ?? `${year}-07-01`,
        profile: classifyRouteStage(s, info),
        histProfile: histProfileOf(s, j?.stage),
        file: j ? sf : null, results, usable: results.some((r) => r.rank != null),
        raw: j ? { results: j.results ?? [], gc: j.gc, gcSource: j.gcSource } : null,
        extra: stageExtraOf(j, fileRace, year, s.stageNo),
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
  return { stages, riderFiles, map, skipped };
}

/** Løbene i datasættet med mindst én etape med placeringer. */
export function racesOf(ds: Dataset): string[] {
  const seen: string[] = [];
  for (const s of ds.stages) if (s.usable && !seen.includes(s.raceId)) seen.push(s.raceId);
  return seen;
}
export const stagesOf = (ds: Dataset, raceId: string) => ds.stages.filter((s) => s.raceId === raceId).sort((a, b) => a.stageNo - b.stageNo);
