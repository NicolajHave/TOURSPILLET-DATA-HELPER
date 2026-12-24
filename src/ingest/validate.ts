// src/ingest/validate.ts — DE RENE PR.-FIL-REGLER for uploads (uden filsystem).
//
// Ét sæt regler, to brugere:
//   - scripts/validateFixtures.ts (npm run validate / build:web) læser filerne
//     fra disk og kalder funktionerne her pr. fil/par af filer.
//   - indsendelses-endpointet (api/ingest.ts → src/ingest/process.ts) kalder de
//     SAMME funktioner på payloaden, før noget gemmes.
// Teksterne er de samme, som validateFixtures altid har skrevet.
import { nameKey } from '../engine/names.js';
import { RACE_SLUG_ALIAS } from './races.js';

export type RuleLevel = 'FEJL' | 'ADVARSEL';
export interface RuleIssue { level: RuleLevel; check: string; msg: string }

// ---------------------------------------------------------------- JSON-tekst
export type Parsed = { ok: true; json: any } | { ok: false; why: 'tom' | 'json'; detail?: string };
export function parseJsonText(raw: string): Parsed {
  if (!raw || !raw.trim()) return { ok: false, why: 'tom' };
  try { return { ok: true, json: JSON.parse(raw) }; } catch (e: any) { return { ok: false, why: 'json', detail: String(e?.message ?? e).slice(0, 80) }; }
}

// ---------------------------------------------------------------- PCS-etaperesultat
/** Skema-fejl for en PCS-etapefil, der skal hedde {race}-{year}-stage-{n}. */
export function pcsStageSchemaErrors(j: any, race: string, year: number, n: number): string[] {
  const errs: string[] = [];
  if (!j || typeof j !== 'object' || Array.isArray(j)) return ['indholdet er ikke et JSON-objekt'];
  if (!Array.isArray(j.results)) errs.push('mangler "results"-listen');
  if (j.stage?.stageNo != null && Number(j.stage.stageNo) !== n) errs.push(`filen indeholder etape ${j.stage.stageNo}, men hedder etape ${n}`);
  if (j.race?.slug && (RACE_SLUG_ALIAS[j.race.slug] ?? j.race.slug) !== race) errs.push(`filen er fra løbet "${j.race.slug}", ikke "${race}"`);
  if (j.race?.year && Number(j.race.year) !== year) errs.push(`filen er fra ${j.race.year}, ikke ${year}`);
  if (Array.isArray(j.results)) {
    const bad = j.results.filter((r: any) => !r || typeof r.riderSlug !== 'string' || !r.riderSlug || !(r.rank === null || Number.isInteger(r.rank)));
    if (bad.length) errs.push(`${bad.length} resultat-rækker mangler riderSlug eller har ugyldig placering`);
  }
  if (j.gc != null && !(Array.isArray(j.gc) && j.gc.every((g: any) => g && Number.isInteger(g.rank) && typeof g.name === 'string'))) errs.push('"gc"-feltet har forkert form (forventet [{rank, name}])');
  return errs;
}

export interface StageSummary {
  n: number; rows: number; ranked: number; allNull: boolean; preview: boolean; winners: number;
  /** top-10 riderSlugs efter placering */
  top10: string[];
  /** top-10 som navne-nøgler (til sammenligning med gc) */
  keyTop: string[];
  /** gc-feltets top-10 som navne-nøgler, eller null */
  gcTop10: string[] | null;
}
/** Kræver at pcsStageSchemaErrors var tom. */
export function summarizeStage(n: number, j: any): StageSummary {
  const rows = j.results.length;
  const rankedRows = j.results.filter((r: any) => r.rank != null).sort((a: any, b: any) => a.rank - b.rank);
  return {
    n, rows, ranked: rankedRows.length, allNull: rows > 0 && rankedRows.length === 0, preview: rows === 0,
    winners: j.results.filter((r: any) => r.rank === 1).length,
    top10: rankedRows.slice(0, 10).map((r: any) => r.riderSlug),
    keyTop: rankedRows.slice(0, 10).map((r: any) => nameKey(r.riderName || r.riderSlug.replace(/-/g, ' '))),
    gcTop10: Array.isArray(j.gc) && j.gc.length ? j.gc.slice(0, 10).map((g: any) => nameKey(g.name)) : null,
  };
}

/** Forrige etape med placeringer (samme regel som valideringens løkke): skabeloner og etaper uden placeringer springes over. */
export function prevRankedBefore(earlier: StageSummary[], n: number): { n: number; ranked: number } | null {
  let prev: { n: number; ranked: number } | null = null;
  for (const s of [...earlier].filter((x) => x.n < n).sort((a, b) => a.n - b.n)) {
    if (s.preview || s.allNull) continue;
    prev = { n: s.n, ranked: s.ranked };
  }
  return prev;
}

/**
 * Plausibilitet for ét etaperesultat mod løbets tidligere etaper (alle < n,
 * inkl. skabeloner). Skabeloner (ingen rækker) giver ingen fund.
 */
export function checkStageResult(s: StageSummary, earlier: StageSummary[], prevRanked: { n: number; ranked: number } | null): RuleIssue[] {
  const out: RuleIssue[] = [];
  const add = (level: RuleLevel, check: string, msg: string) => out.push({ level, check, msg });
  const n = s.n, who = `Etape ${n}`;
  if (s.preview) return out;
  if (s.allNull) { add('ADVARSEL', 'ingen-placeringer', `${who}: resultatfilen har ${s.rows} ryttere men ingen placeringer (holdtidskørsel eller neutraliseret etape?) — etapen bruges ikke til form.`); return out; }
  if (s.winners !== 1) add('FEJL', 'vinder', `${who}: resultatet har ${s.winners === 0 ? 'ingen vinder (ingen plads 1)' : `${s.winners} ryttere på plads 1`}. Scrape etaperesultatet igen og upload det.`);
  if (s.rows < 50) add('FEJL', 'antal-ryttere', `${who}: kun ${s.rows} ryttere i resultatet — det ligner ikke et helt etaperesultat. Scrape igen og upload.`);
  if (s.ranked < 0.6 * s.rows) add('FEJL', 'antal-ryttere', `${who}: kun ${s.ranked} af ${s.rows} ryttere har en placering. Scrape igen og upload.`);
  if (prevRanked && prevRanked.n === n - 1) {
    if (s.rows > prevRanked.ranked + 1) add('FEJL', 'antal-ryttere', `${who}: ${s.rows} ryttere i resultatet, men kun ${prevRanked.ranked} kom i mål på etape ${prevRanked.n} — ryttere kan ikke komme til. Er det den rigtige etape/det rigtige løb? Upload den rigtige fil.`);
    else if (s.rows < prevRanked.ranked - 10) add('ADVARSEL', 'antal-ryttere', `${who}: ${s.rows} ryttere i resultatet mod ${prevRanked.ranked} i mål på etape ${prevRanked.n} — usædvanligt mange udgåede. Tjek at hele resultatlisten kom med.`);
  }
  const before = [...earlier].filter((x) => x.n < n).sort((a, b) => a.n - b.n);
  // kopi af en anden etapes resultat (samme fil uploadet to gange)
  for (const o of before) {
    if (o.preview || o.allNull) continue;
    const same = s.top10.filter((x, i) => x === o.top10[i]).length;
    if (s.top10.length >= 10 && same >= 8) add('FEJL', 'kopi-af-etape', `${who}: top-10 er den samme som på etape ${o.n} (${same}/10 ens pladser) — sandsynligvis samme fil uploadet to gange. Scrape etape ${n} igen og upload.`);
  }
  // etaperesultatet er den samlede stilling: sammenlign med GC-stillingen fra
  // den nærmeste forrige etapefil med gc.
  for (const o of [...before].reverse()) {
    if (o.n < 1 || !o.gcTop10) continue;
    const same = s.keyTop.filter((x, i) => x === o.gcTop10![i]).length;
    if (same >= 7) add('FEJL', 'resultat-er-gc', `${who}: etaperesultatets top-10 er næsten identisk med den samlede stilling efter etape ${o.n} (${same}/10 ens pladser) — sandsynligvis er den SAMLEDE STILLING scrapet i stedet for etaperesultatet. Scrape fanen "Stage result" igen og upload.`);
    break;
  }
  return out;
}

// ---------------------------------------------------------------- holdet-snapshot
/** Plausible grænser for et holdet-spil (Dauphiné 163, Touren 206 ryttere; priser 0,7–22 mio.). */
export const SNAPSHOT_MIN_RIDERS = 50;
export const SNAPSHOT_MAX_RIDERS = 400;
export const PRICE_MIN = 10_000;
export const PRICE_MAX = 50_000_000;

export function snapshotSchemaErrors(j: any): string[] {
  const errs: string[] = [];
  if (!j || typeof j !== 'object' || Array.isArray(j)) return ['indholdet er ikke et JSON-objekt'];
  if (!Array.isArray(j.items) || !j.items.length) errs.push('mangler "items" (ingen ryttere)');
  const persons = j._embedded?.persons;
  if (!persons || typeof persons !== 'object') errs.push('mangler "_embedded.persons" (rytternavne)');
  if (j.pageInfo?.hasNextPage) errs.push('kun første side af rytterlisten kom med (pageInfo.hasNextPage = true)');
  if (Array.isArray(j.items) && persons && typeof persons === 'object') {
    const bad = j.items.filter((it: any) => !it || !Number.isInteger(it.personId) || typeof it.price !== 'number');
    if (bad.length) errs.push(`${bad.length} ryttere mangler personId eller pris`);
    const noName = j.items.filter((it: any) => it && !persons[it.personId]);
    if (noName.length) errs.push(`${noName.length} ryttere har intet navn i _embedded.persons`);
  }
  if (Array.isArray(j.items) && j.items.length && (j.items.length < SNAPSHOT_MIN_RIDERS || j.items.length > SNAPSHOT_MAX_RIDERS)) errs.push(`${j.items.length} ryttere — et holdet-spil har normalt ${SNAPSHOT_MIN_RIDERS}–${SNAPSHOT_MAX_RIDERS}`);
  return errs;
}

/** Pris-fund for et snapshot (kræver tomt skema-resultat). `who` = "Etape N: snapshot-filen (…)". */
export function snapshotPriceIssues(j: any, who: string): RuleIssue[] {
  const out: RuleIssue[] = [];
  const zero = j.items.filter((it: any) => !(it.price > 0));
  if (zero.length) out.push({ level: 'FEJL', check: 'pris', msg: `${who}: ${zero.length} ryttere har pris 0 eller mangler pris. Hent snapshottet igen, når holdet har opdateret.` });
  const odd = j.items.filter((it: any) => it.price > 0 && (it.price < PRICE_MIN || it.price > PRICE_MAX));
  if (odd.length) out.push({ level: 'FEJL', check: 'pris', msg: `${who}: ${odd.length} ryttere har en urealistisk pris (under ${PRICE_MIN.toLocaleString('da-DK')} eller over ${PRICE_MAX.toLocaleString('da-DK')} kr.). Er det det rigtige spil? Hent snapshottet igen.` });
  return out;
}

export interface SnapSummary { n: number; count: number; prices: Map<number, number> }
export function summarizeSnapshot(n: number, j: any): SnapSummary {
  return { n, count: j.items.length, prices: new Map(j.items.map((it: any) => [it.personId, it.price])) };
}

/** Snapshot s mod det forrige snapshot o (samme løb). */
export function compareSnapshots(s: SnapSummary, o: SnapSummary): RuleIssue[] {
  const out: RuleIssue[] = [];
  const who = `Etape ${s.n}: snapshot-filen`;
  if (s.count !== o.count) {
    const bad = s.count < 0.95 * o.count;
    out.push({ level: bad ? 'FEJL' : 'ADVARSEL', check: 'antal-ryttere', msg: `${who} har ${s.count} ryttere, men snapshottet efter etape ${o.n} havde ${o.count}. ${bad ? 'Listen er ufuldstændig — hent snapshottet igen og upload det.' : 'Tjek at det er det rigtige spil.'}` });
  }
  let shared = 0, same = 0;
  for (const [pid, pr] of s.prices) { const op = o.prices.get(pid); if (op == null) continue; shared++; if (op === pr) same++; }
  if (shared < 0.9 * Math.min(s.count, o.count)) out.push({ level: 'FEJL', check: 'forkert-spil', msg: `${who}: kun ${shared} af rytterne findes også i snapshottet efter etape ${o.n} — det ligner et andet spil/løb. Upload snapshottet fra det rigtige spil.` });
  else if (shared > 0 && same === shared) out.push({ level: 'FEJL', check: 'priser-uaendrede', msg: `${who}: alle priser er identiske med snapshottet efter etape ${o.n} — holdet havde ikke opdateret endnu (eller samme fil er uploadet to gange). Hent snapshottet igen senere og upload det.` });
  return out;
}

// ---------------------------------------------------------------- PCS-rytterfil
/** null = ok; ellers kort grund. */
export function riderFileError(j: any): string | null {
  if (!j || typeof j !== 'object' || Array.isArray(j)) return 'indholdet er ikke et JSON-objekt';
  if (!j.rider?.name || !Array.isArray(j.results)) return 'mangler rider.name eller results';
  return null;
}
/** Gyldigt rytter-slug (bruges i filnavnet rider-{slug}.json). */
export const RIDER_SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

// ---------------------------------------------------------------- hele løbet (fremtidigt sæt)
export interface RaceIssue extends RuleIssue { stage: number | null }

/**
 * De samme regler som valideringen kører pr. løb (skema, etaperesultaternes
 * plausibilitet i rækkefølge, snapshots og nabo-snapshots) — på ét løbs filer
 * i hukommelsen. Indsendelsen kører den på sættet SOM DET VIL SE UD efter
 * commit'et, så en ændring, der får en anden etapes tjek til at fejle (fx en
 * afkortet etape 3, mens etape 4 findes), også stoppes. Parsed.ok=false =
 * ulæselig fil (FEJL, som i build).
 */
export function validateRaceSet(race: string, year: number, stages: Map<number, Parsed>, snaps: Map<number, Parsed>): RaceIssue[] {
  const out: RaceIssue[] = [];
  const add = (stage: number | null, i: RuleIssue) => out.push({ ...i, stage });
  const good: StageSummary[] = [];
  for (const n of [...stages.keys()].sort((a, b) => a - b)) {
    const p = stages.get(n)!;
    if (!p.ok) { add(n, { level: 'FEJL', check: 'fil-ulæselig', msg: `Etape ${n} (PCS-resultat): filen er ${p.why === 'tom' ? 'tom' : 'ikke gyldig JSON'}.` }); continue; }
    const errs = pcsStageSchemaErrors(p.json, race, year, n);
    if (errs.length) { add(n, { level: 'FEJL', check: 'skema', msg: `Etape ${n} (PCS-resultat): ${errs.join('; ')}.` }); continue; }
    good.push(summarizeStage(n, p.json));
  }
  let prevRanked: { n: number; ranked: number } | null = null;
  for (const s of good) {
    if (s.preview) continue;
    for (const i of checkStageResult(s, good.filter((x) => x.n < s.n), prevRanked)) add(s.n, i);
    if (s.allNull) continue;
    prevRanked = { n: s.n, ranked: s.ranked };
  }
  const goodSnaps: SnapSummary[] = [];
  for (const n of [...snaps.keys()].sort((a, b) => a - b)) {
    const p = snaps.get(n)!;
    const who = `Etape ${n}: snapshottet`;
    if (!p.ok) { add(n, { level: 'FEJL', check: 'fil-ulæselig', msg: `${who} er ${p.why === 'tom' ? 'tomt' : 'ikke gyldig JSON'}.` }); continue; }
    const errs = snapshotSchemaErrors(p.json);
    if (errs.length) { add(n, { level: 'FEJL', check: 'skema', msg: `${who}: ${errs.join('; ')}.` }); continue; }
    for (const i of snapshotPriceIssues(p.json, who)) add(n, i);
    goodSnaps.push(summarizeSnapshot(n, p.json));
  }
  for (let i = 1; i < goodSnaps.length; i++) for (const x of compareSnapshots(goodSnaps[i], goodSnaps[i - 1])) add(goodSnaps[i].n, x);
  return out;
}

/** Fund i `after`, der ikke fandtes i `before` (samme tjek, etape og tekst). */
export function newIssues(before: RaceIssue[], after: RaceIssue[]): RaceIssue[] {
  const key = (i: RaceIssue) => `${i.level}|${i.check}|${i.stage}|${i.msg}`;
  const old = new Set(before.map(key));
  return after.filter((i) => !old.has(key(i)));
}
