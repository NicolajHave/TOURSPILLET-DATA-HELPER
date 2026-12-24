// scripts/validateFixtures.ts — VALIDERING AF ALLE UPLOADS I fixtures/ (fejler hårdt).
//
//   npm run validate               → læsbar rapport; exit 1 ved mindst én FEJL
//   npm run validate -- --verbose  → også INFO-linjer
//   npm run validate -- --json     → maskinlæsbar liste
//
// `npm run build:web` kører samme validering FØRST og stopper ved FEJL, så en
// dårlig upload (tom fil, forkert tabel, hul i etaperækken) ikke udrulles
// stiltiende af Vercel — den forrige udrulning bliver stående.
//
// NIVEAUER
//   FEJL      ny data er ubrugelig/forkert → build stopper. Teksten siger hvad
//             du skal gøre (oftest: upload filen igen).
//   ADVARSEL  noget mangler/er usikkert, men det byggede er stadig korrekt.
//   KENDT     et kendt historisk hul, som står i undtagelseslisten nedenfor.
//   INFO      til fejlfinding (kun med --verbose).
//
// Tjek pr. løb/år: (a) filen kan læses og er ikke tom · (b) skema for PCS-
// etapefil og holdet-snapshot · (c) etaperækken: etaperesultat N ↔ snapshot
// efter N · (d) etaperesultat: plausibelt antal ryttere, én vinder, ikke en
// kopi af en anden etape/af samlet stilling; `gc` er en samlet stilling (samme
// gate som buildWeb, scripts/lib/gcGate.ts) · (e) snapshot: samme antal ryttere
// som forrige, priser > 0, priserne er faktisk opdateret · (f) alle startende
// kan kobles via koblingstabellen (fixtures/rider-map), og ingen person er to
// form-ryttere.
//
// NO-LOOKAHEAD: buildWeb --as-of N validerer den MASKEREDE arbejdskopi (kun
// viden om etape < N), og dato-tjekket (kørt men ikke uploadet) er slået fra.
import { readdirSync, readFileSync, statSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadRiderMap, riderFileNames, type RiderMapIndex } from './lib/riderMap';
import { buildFormHistory } from './lib/formHistory';
import { selectActualGc } from './lib/gcGate';
import { nameKey } from '../src/engine/names';

export type Level = 'FEJL' | 'ADVARSEL' | 'KENDT' | 'INFO';
export interface Issue { level: Level; race: string; year: number; stage: number | null; check: string; msg: string; why?: string }

// ============================================================================
// UNDTAGELSESLISTEN — kendte, accepterede huller i HISTORISKE data.
// Reglerne slækkes IKKE; et tjek der rammer en post her vises som KENDT i
// stedet for FEJL/ADVARSEL. Ny data får aldrig en undtagelse automatisk:
// tilføj kun en post her når hullet er forstået og ikke kan rettes.
// En post der ikke længere rammer noget, vises som INFO ("kan fjernes").
// ============================================================================
interface KnownGap { race: string; year: number; stage: number; check: string; why: string }
export const KNOWN_GAPS: KnownGap[] = [
  // Holdet-snapshottet efter etape 7 blev aldrig hentet. Facit for E8 regnes
  // derfor fra after-stage-6 og dækker E7+E8 samlet (markeres i facit; backtest
  // udelader E7/E8 fra kaptajn-kr).
  { race: 'tour-de-france', year: 2026, stage: 7, check: 'snapshot-mangler', why: 'snapshot efter etape 7 blev aldrig hentet' },
  // Touren sluttede 26/7; etape 19–21 ligger kun som preview-skabeloner uden
  // resultater (og uden snapshots).
  { race: 'tour-de-france', year: 2026, stage: 19, check: 'resultat-ikke-uploadet', why: 'kun preview-skabelon, resultatet blev aldrig uploadet' },
  { race: 'tour-de-france', year: 2026, stage: 20, check: 'resultat-ikke-uploadet', why: 'kun preview-skabelon, resultatet blev aldrig uploadet' },
  { race: 'tour-de-france', year: 2026, stage: 21, check: 'resultat-ikke-uploadet', why: 'kun preview-skabelon, resultatet blev aldrig uploadet' },
  // E8: gc-fangsten er etaperesultatet/pointstillingen (leder Merlier, top-10 =
  // etapens top-10). Gaten afviser den; GC-kanalen bruger en senere stilling.
  { race: 'tour-de-france', year: 2026, stage: 8, check: 'gc-afvist', why: 'gc-fangsten var etape-/pointstillingen (leder Merlier)' },
  // E9/E15/E16: gc blev fanget forkert (E9 udbryder-orden; E15/E16 etape-
  // resultatet, Evenepoel vandt mens Pogačar var gul) og sat til null i hånden.
  { race: 'tour-de-france', year: 2026, stage: 9, check: 'gc-mangler', why: 'forkert fanget gc (udbryder-orden) nulstillet i hånden' },
  { race: 'tour-de-france', year: 2026, stage: 15, check: 'gc-mangler', why: 'forkert fanget gc (etaperesultatet) nulstillet i hånden' },
  { race: 'tour-de-france', year: 2026, stage: 16, check: 'gc-mangler', why: 'forkert fanget gc (etaperesultatet) nulstillet i hånden' },
  // Holdtidskørsel/neutraliseret etape uden individuelle placeringer (HANDOVER
  // §9: TTT parses ikke individuelt; no-result-guarden udelader dem).
  { race: 'dauphine', year: 2026, stage: 3, check: 'ingen-placeringer', why: 'holdtidskørsel (TTT)' },
  { race: 'vuelta-a-espana', year: 2025, stage: 11, check: 'ingen-placeringer', why: 'neutraliseret etape' },
];

const RACE_NAME: Record<string, string> = {
  'tour-de-france': 'Tour de France', dauphine: 'Dauphiné', 'tour-de-suisse': 'Tour de Suisse',
  'vuelta-a-espana': 'Vuelta a España', 'giro-d-italia': "Giro d'Italia",
};
const raceLabel = (race: string, year: number) => (year ? `${RACE_NAME[race] ?? race} ${year}` : race);
// PCS bruger på nogle sider et andet kanonisk løbs-slug end vores filnavn.
const RACE_SLUG_ALIAS: Record<string, string> = { 'tour-auvergne-rhone-alpes': 'dauphine' };

export interface ValidateOptions {
  root: string;
  pcsDir?: string;
  holdetDir?: string;
  ridersDir?: string;
  /** as-of-bygget: maskeret view; dato-tjekket slås fra. */
  asOf?: number | null;
  /** "i dag" til dato-tjekket (kørt men ikke uploadet); null = slå fra. */
  now?: Date | null;
}
export interface ValidateReport { issues: Issue[]; errors: number; warnings: number; known: number }

type Parsed = { ok: true; json: any } | { ok: false; why: 'tom' | 'json'; detail?: string };
function readParsed(p: string): Parsed {
  const size = statSync(p).size;
  const raw = readFileSync(p, 'utf8');
  if (size === 0 || !raw.trim()) return { ok: false, why: 'tom' };
  try { return { ok: true, json: JSON.parse(raw) }; } catch (e: any) { return { ok: false, why: 'json', detail: String(e?.message ?? e).slice(0, 80) }; }
}

export function validateFixtures(opts: ValidateOptions): ValidateReport {
  const root = opts.root;
  const PCS = opts.pcsDir ?? join(root, 'fixtures/pcs');
  const HOLDET = opts.holdetDir ?? join(root, 'fixtures/holdet');
  const RIDERS = opts.ridersDir ?? join(root, 'fixtures/riders');
  const now = opts.asOf != null ? null : (opts.now === undefined ? new Date() : opts.now);
  const issues: Issue[] = [];
  const add = (level: Level, race: string, year: number, stage: number | null, check: string, msg: string) => issues.push({ level, race, year, stage, check, msg });

  // ---------------- (a)+(b) PCS-etapefiler ----------------
  interface StageInfo { n: number; file: string; rows: number; ranked: number; allNull: boolean; preview: boolean; top10: string[]; gcTop10: string[] | null; json: any }
  const stagesBy = new Map<string, Map<number, StageInfo>>(); // "race|year" → N → info
  const stageMeta = new Map<string, any>(); // "race|year" → stages-fil
  const badFiles = new Set<string>(); // "race|year|N" (pcs) / "race|year|aN" (holdet) — allerede FEJL; ingen følgefejl i (c)
  for (const file of readdirSync(PCS).sort()) {
    if (!file.endsWith('.json')) continue;
    const mS = file.match(/^(.+)-(\d{4})-stages(?:\.seed)?\.json$/);
    const mE = file.match(/^(.+)-(\d{4})-stage-(\d+)\.json$/);
    const p = readParsed(join(PCS, file));
    const race = (mS || mE)?.[1] ?? file, year = Number((mS || mE)?.[2] ?? 0);
    const stageNo = mE ? Number(mE[3]) : null;
    const who = mE ? `Etape ${stageNo} (PCS-resultat, ${file})` : `Etapeoversigten (${file})`;
    if (!p.ok) {
      if (mE) badFiles.add(`${race}|${year}|${stageNo}`);
      add('FEJL', race, year, stageNo, 'fil-ulæselig', p.why === 'tom' ? `${who}: filen er tom (0 byte). Upload den igen.` : `${who}: filen er ikke gyldig JSON (${p.detail}). Upload den igen — kopiér hele snippet-outputtet.`);
      continue;
    }
    const j = p.json;
    if (mS) {
      if (!Array.isArray(j.stages) || !j.stages.length) add('FEJL', race, year, null, 'skema', `${who}: mangler "stages"-listen. Kør pcs-stages-snippet'en igen og upload outputtet.`);
      else stageMeta.set(`${race}|${year}`, j);
      continue;
    }
    if (!mE) { add('INFO', 'fixtures/pcs', 0, null, 'ukendt-fil', `${file}: ukendt filnavn — ignoreres af build og validering.`); continue; }
    const n = stageNo!;
    // (b) skema
    const errs: string[] = [];
    if (!Array.isArray(j.results)) errs.push('mangler "results"-listen');
    if (j.stage?.stageNo != null && Number(j.stage.stageNo) !== n) errs.push(`filen indeholder etape ${j.stage.stageNo}, men hedder etape ${n}`);
    if (j.race?.slug && (RACE_SLUG_ALIAS[j.race.slug] ?? j.race.slug) !== race) errs.push(`filen er fra løbet "${j.race.slug}", ikke "${race}"`);
    if (j.race?.year && Number(j.race.year) !== year) errs.push(`filen er fra ${j.race.year}, ikke ${year}`);
    if (Array.isArray(j.results)) {
      const bad = j.results.filter((r: any) => !r || typeof r.riderSlug !== 'string' || !r.riderSlug || !(r.rank === null || Number.isInteger(r.rank)));
      if (bad.length) errs.push(`${bad.length} resultat-rækker mangler riderSlug eller har ugyldig placering`);
    }
    if (j.gc != null && !(Array.isArray(j.gc) && j.gc.every((g: any) => g && Number.isInteger(g.rank) && typeof g.name === 'string'))) errs.push('"gc"-feltet har forkert form (forventet [{rank, name}])');
    if (errs.length) { add('FEJL', race, year, n, 'skema', `${who}: ${errs.join('; ')}. Upload den rigtige fil igen.`); badFiles.add(`${race}|${year}|${n}`); continue; }
    const rows = j.results.length, ranked = j.results.filter((r: any) => r.rank != null).length;
    const top10 = j.results.filter((r: any) => r.rank != null).sort((a: any, b: any) => a.rank - b.rank).slice(0, 10).map((r: any) => r.riderSlug);
    const info: StageInfo = { n, file, rows, ranked, allNull: rows > 0 && ranked === 0, preview: rows === 0, top10, gcTop10: Array.isArray(j.gc) && j.gc.length ? j.gc.slice(0, 10).map((g: any) => nameKey(g.name)) : null, json: j };
    const k = `${race}|${year}`;
    if (!stagesBy.has(k)) stagesBy.set(k, new Map());
    stagesBy.get(k)!.set(n, info);
  }

  // ---------------- (d) etaperesultaternes plausibilitet ----------------
  for (const [k, m] of stagesBy) {
    const [race, ys] = k.split('|'); const year = Number(ys);
    const ns = [...m.keys()].sort((a, b) => a - b);
    let prevRanked: { n: number; ranked: number } | null = null;
    for (const n of ns) {
      const s = m.get(n)!;
      const who = `Etape ${n}`;
      if (s.preview) continue;
      if (s.allNull) { add('ADVARSEL', race, year, n, 'ingen-placeringer', `${who}: resultatfilen har ${s.rows} ryttere men ingen placeringer (holdtidskørsel eller neutraliseret etape?) — etapen bruges ikke til form.`); continue; }
      const winners = s.json.results.filter((r: any) => r.rank === 1).length;
      if (winners !== 1) add('FEJL', race, year, n, 'vinder', `${who}: resultatet har ${winners === 0 ? 'ingen vinder (ingen plads 1)' : `${winners} ryttere på plads 1`}. Scrape etaperesultatet igen og upload det.`);
      if (s.rows < 50) add('FEJL', race, year, n, 'antal-ryttere', `${who}: kun ${s.rows} ryttere i resultatet — det ligner ikke et helt etaperesultat. Scrape igen og upload.`);
      if (s.ranked < 0.6 * s.rows) add('FEJL', race, year, n, 'antal-ryttere', `${who}: kun ${s.ranked} af ${s.rows} ryttere har en placering. Scrape igen og upload.`);
      if (prevRanked && prevRanked.n === n - 1) {
        if (s.rows > prevRanked.ranked + 1) add('FEJL', race, year, n, 'antal-ryttere', `${who}: ${s.rows} ryttere i resultatet, men kun ${prevRanked.ranked} kom i mål på etape ${prevRanked.n} — ryttere kan ikke komme til. Er det den rigtige etape/det rigtige løb? Upload den rigtige fil.`);
        else if (s.rows < prevRanked.ranked - 10) add('ADVARSEL', race, year, n, 'antal-ryttere', `${who}: ${s.rows} ryttere i resultatet mod ${prevRanked.ranked} i mål på etape ${prevRanked.n} — usædvanligt mange udgåede. Tjek at hele resultatlisten kom med.`);
      }
      // kopi af en anden etapes resultat (samme fil uploadet to gange)
      for (const n2 of ns) {
        if (n2 >= n) break;
        const o = m.get(n2)!; if (o.preview || o.allNull) continue;
        const same = s.top10.filter((x, i) => x === o.top10[i]).length;
        if (s.top10.length >= 10 && same >= 8) add('FEJL', race, year, n, 'kopi-af-etape', `${who}: top-10 er den samme som på etape ${n2} (${same}/10 ens pladser) — sandsynligvis samme fil uploadet to gange. Scrape etape ${n} igen og upload.`);
      }
      // etaperesultatet er den samlede stilling (omvendt fejl): sammenlign med
      // GC-stillingen fra den forrige etapefil med gc.
      const keyTop = s.json.results.filter((r: any) => r.rank != null).sort((a: any, b: any) => a.rank - b.rank).slice(0, 10).map((r: any) => nameKey(r.riderName || r.riderSlug.replace(/-/g, ' ')));
      for (let n2 = n - 1; n2 >= 1; n2--) {
        const o = m.get(n2); if (!o || !o.gcTop10) continue;
        const same = keyTop.filter((x: string, i: number) => x === o.gcTop10![i]).length;
        if (same >= 7) add('FEJL', race, year, n, 'resultat-er-gc', `${who}: etaperesultatets top-10 er næsten identisk med den samlede stilling efter etape ${n2} (${same}/10 ens pladser) — sandsynligvis er den SAMLEDE STILLING scrapet i stedet for etaperesultatet. Scrape fanen "Stage result" igen og upload.`);
        break;
      }
      prevRanked = { n, ranked: s.ranked };
    }
  }

  // ---------------- (a)+(b)+(e) holdet-snapshots ----------------
  interface SnapInfo { n: number; file: string; count: number; prices: Map<number, number>; json: any }
  const snapsBy = new Map<string, Map<number, SnapInfo>>();
  for (const file of readdirSync(HOLDET).sort()) {
    if (!file.endsWith('.json')) continue;
    const mA = file.match(/^(.+)-(\d{4})-after-stage-(\d+)\.json$/);
    const mO = file.match(/^(.+)-(\d{4})-(startlist|cartridge|schedule)\.json$/);
    const race = (mA || mO)?.[1] ?? file, year = Number((mA || mO)?.[2] ?? 0);
    const n = mA ? Number(mA[3]) : null;
    const who = mA ? `Etape ${n}: snapshot-filen (${file})` : `${file}`;
    const p = readParsed(join(HOLDET, file));
    if (!p.ok) { if (mA) badFiles.add(`${race}|${year}|a${n}`); add('FEJL', race, year, n, 'fil-ulæselig', p.why === 'tom' ? `${who} er tom (0 byte). Upload den igen.` : `${who} er ikke gyldig JSON (${p.detail}). Upload den igen — kopiér hele snippet-outputtet.`); continue; }
    if (!mA && !(mO && mO[3] === 'startlist')) continue;
    const j = p.json;
    const errs: string[] = [];
    if (!Array.isArray(j.items) || !j.items.length) errs.push('mangler "items" (ingen ryttere)');
    const persons = j._embedded?.persons;
    if (!persons || typeof persons !== 'object') errs.push('mangler "_embedded.persons" (rytternavne)');
    if (j.pageInfo?.hasNextPage) errs.push('kun første side af rytterlisten kom med (pageInfo.hasNextPage = true)');
    if (Array.isArray(j.items) && persons) {
      const bad = j.items.filter((it: any) => !it || !Number.isInteger(it.personId) || typeof it.price !== 'number');
      if (bad.length) errs.push(`${bad.length} ryttere mangler personId eller pris`);
      const noName = j.items.filter((it: any) => it && !persons[it.personId]);
      if (noName.length) errs.push(`${noName.length} ryttere har intet navn i _embedded.persons`);
    }
    if (errs.length) { if (mA) badFiles.add(`${race}|${year}|a${n}`); add('FEJL', race, year, n, 'skema', `${who}: ${errs.join('; ')}. Hent snapshottet igen og upload det.`); continue; }
    if (!mA) continue;
    const zero = j.items.filter((it: any) => !(it.price > 0));
    if (zero.length) add('FEJL', race, year, n, 'pris', `${who}: ${zero.length} ryttere har pris 0 eller mangler pris. Hent snapshottet igen, når holdet har opdateret.`);
    const k = `${race}|${year}`;
    if (!snapsBy.has(k)) snapsBy.set(k, new Map());
    snapsBy.get(k)!.set(n!, { n: n!, file, count: j.items.length, prices: new Map(j.items.map((it: any) => [it.personId, it.price])), json: j });
  }
  for (const [k, m] of snapsBy) {
    const [race, ys] = k.split('|'); const year = Number(ys);
    const ns = [...m.keys()].sort((a, b) => a - b);
    for (let i = 1; i < ns.length; i++) {
      const s = m.get(ns[i])!, o = m.get(ns[i - 1])!;
      const who = `Etape ${s.n}: snapshot-filen`;
      if (s.count !== o.count) add(s.count < 0.95 * o.count ? 'FEJL' : 'ADVARSEL', race, year, s.n, 'antal-ryttere', `${who} har ${s.count} ryttere, men snapshottet efter etape ${o.n} havde ${o.count}. ${s.count < 0.95 * o.count ? 'Listen er ufuldstændig — hent snapshottet igen og upload det.' : 'Tjek at det er det rigtige spil.'}`);
      let shared = 0, same = 0;
      for (const [pid, pr] of s.prices) { const op = o.prices.get(pid); if (op == null) continue; shared++; if (op === pr) same++; }
      if (shared < 0.9 * Math.min(s.count, o.count)) add('FEJL', race, year, s.n, 'forkert-spil', `${who}: kun ${shared} af rytterne findes også i snapshottet efter etape ${o.n} — det ligner et andet spil/løb. Upload snapshottet fra det rigtige spil.`);
      else if (shared > 0 && same === shared) add('FEJL', race, year, s.n, 'priser-uaendrede', `${who}: alle priser er identiske med snapshottet efter etape ${o.n} — holdet havde ikke opdateret endnu (eller samme fil er uploadet to gange). Hent snapshottet igen senere og upload det.`);
    }
  }

  // ---------------- (c) etaperækken: resultat N ↔ snapshot efter N ----------------
  for (const [k, snaps] of snapsBy) {
    const [race, ys] = k.split('|'); const year = Number(ys);
    const st = stagesBy.get(k) ?? new Map<number, StageInfo>();
    const hasResult = (n: number) => { const s = st.get(n); return !!s && !s.preview; };
    const sNs = [...snaps.keys()].filter((n) => n >= 1);
    const rNs = [...st.keys()].filter(hasResult);
    if (!sNs.length && !rNs.length) continue;
    const minS = sNs.length ? Math.min(...sNs) : Infinity;
    const last = Math.max(...sNs, ...rNs);
    for (let n = 1; n <= last; n++) {
      const r = hasResult(n) || badFiles.has(`${k}|${n}`), s = snaps.has(n) || badFiles.has(`${k}|a${n}`);
      if (r && !s) {
        if (n < minS) add('INFO', race, year, n, 'snapshot-mangler', `Etape ${n}: intet snapshot (snapshot-indsamlingen begyndte først efter etape ${minS - 1}).`);
        else if (n === last) add('ADVARSEL', race, year, n, 'snapshot-venter', `Etape ${n}: etaperesultatet er uploadet, men snapshottet efter etape ${n} mangler endnu. Upload det, når holdet har opdateret priserne.`);
        else add('ADVARSEL', race, year, n, 'snapshot-mangler', `Etape ${n}: snapshot efter etapen mangler (${race}-${year}-after-stage-${n}.json), men senere etaper findes. Har du det, så upload det — ellers dækker facit for etape ${n + 1} to etaper.`);
      }
      if (s && !r) {
        if (n === last) add('ADVARSEL', race, year, n, 'resultat-venter', `Etape ${n}: snapshottet er uploadet, men etaperesultatet (${race}-${year}-stage-${n}.json) mangler endnu. Upload det.`);
        else add('ADVARSEL', race, year, n, 'resultat-mangler', `Etape ${n}: etaperesultatet mangler (${race}-${year}-stage-${n}.json findes ikke eller er kun en skabelon), men senere etaper findes. Scrape og upload det.`);
      }
    }
    // dato-tjek: etaper der ER kørt (iflg. etapeoversigten) men ikke uploadet
    const meta = stageMeta.get(k);
    if (now && meta) for (const sm of meta.stages) {
      if (sm.stageNo == null || sm.stageNo <= last || hasResult(sm.stageNo)) continue;
      const [dd, mm] = String(sm.date ?? '').split(/[/.]/);
      if (!dd || !mm) continue;
      const d = new Date(Date.UTC(year, Number(mm) - 1, Number(dd)));
      if (now.getTime() - d.getTime() > 36 * 3600 * 1000) add('ADVARSEL', race, year, sm.stageNo, 'resultat-ikke-uploadet', `Etape ${sm.stageNo} blev kørt ${dd}/${mm}, men hverken etaperesultat eller snapshot er uploadet.`);
    }
  }

  // ---------------- (d) gc-feltet + (f) kobling og form-identitet ----------------
  // Kun Tour 2026 har gc-felt og koblingstabel (det kortlagte løb).
  const riderFiles = readdirSync(RIDERS).filter((x) => /^rider-.*\.json$/.test(x));
  for (const f of riderFiles) {
    const p = readParsed(join(RIDERS, f));
    if (!p.ok) add('FEJL', 'riders', 0, null, 'fil-ulæselig', `Sæsonfilen ${f} er ${p.why === 'tom' ? 'tom (0 byte)' : 'ikke gyldig JSON'}. Upload den igen.`);
    else if (!p.json.rider?.name || !Array.isArray(p.json.results)) add('FEJL', 'riders', 0, null, 'skema', `Sæsonfilen ${f} mangler rider.name eller results. Kør pcs-rider-snippet'en igen og upload.`);
  }
  const ridersOk = !issues.some((i) => i.race === 'riders' && i.level === 'FEJL');
  const MAP_RACE = 'tour-de-france', MAP_YEAR = 2026;
  let map: RiderMapIndex | null = null;
  try { map = loadRiderMap(root, MAP_RACE, MAP_YEAR, riderFileNames(RIDERS, riderFiles)); }
  catch (e: any) { add('FEJL', MAP_RACE, MAP_YEAR, null, 'koblingstabel', `Koblingstabellen fixtures/rider-map/${MAP_RACE}-${MAP_YEAR}.json kan ikke læses (${String(e?.message ?? e).slice(0, 80)}). Kør npm run ridermap.`); }
  if (!map && stagesBy.has(`${MAP_RACE}|${MAP_YEAR}`)) add('ADVARSEL', MAP_RACE, MAP_YEAR, null, 'koblingstabel', `Ingen koblingstabel (fixtures/rider-map/${MAP_RACE}-${MAP_YEAR}.json) — ryttere kobles kun på navn. Kør npm run ridermap.`);
  for (const [k] of snapsBy) { const [race, ys] = k.split('|'); if (!(race === MAP_RACE && Number(ys) === MAP_YEAR)) add('INFO', race, Number(ys), null, 'koblingstabel', `${raceLabel(race, Number(ys))}: ingen koblingstabel — tjek (f) springes over.`); }

  if (map) {
    const st = stagesBy.get(`${MAP_RACE}|${MAP_YEAR}`) ?? new Map<number, StageInfo>();
    const missing = new Map<string, { name: string; first: number }>();
    for (const [n, s] of [...st.entries()].sort((a, b) => a[0] - b[0])) for (const r of s.json.results) if (!map.bySlug.has(r.riderSlug) && !missing.has(r.riderSlug)) missing.set(r.riderSlug, { name: r.riderName || r.riderSlug, first: n });
    for (const [slug, v] of missing) add('ADVARSEL', MAP_RACE, MAP_YEAR, v.first, 'kobling', `Etape ${v.first}: rytteren "${v.name}" (${slug}) står ikke i koblingstabellen — kobles kun via navn (fuzzy). Kør npm run ridermap og løs ham i "manual".`);
    const snaps = snapsBy.get(`${MAP_RACE}|${MAP_YEAR}`) ?? new Map();
    const unknownPid = new Map<number, number>();
    for (const [n, s] of [...snaps.entries()].sort((a, b) => a[0] - b[0])) for (const pid of s.prices.keys()) if (!map.byPersonId.has(pid) && !unknownPid.has(pid)) unknownPid.set(pid, n);
    for (const [pid, n] of unknownPid) {
      const p = snaps.get(n)!.json._embedded.persons[pid];
      add('ADVARSEL', MAP_RACE, MAP_YEAR, n, 'kobling', `Snapshot efter etape ${n}: holdet-rytteren "${p?.firstName ?? ''} ${p?.lastName ?? ''}" (personId ${pid}) står ikke i koblingstabellen. Kør npm run ridermap.`);
    }
    if (ridersOk) {
      const fh = buildFormHistory(PCS, RIDERS, map, MAP_RACE);
      for (const d of fh.duplicatePersons) add('FEJL', MAP_RACE, MAP_YEAR, null, 'dublet-form', `${d.holdetName} (personId ${d.personId}) optræder som ${d.keys.length} forskellige form-ryttere (${d.keys.map((x) => `"${x}"`).join(', ')}) — formen deles i to. Ret koblingstabellen (fixtures/rider-map, "manual").`);
      for (const m of fh.fuzzyFallbacks) add('ADVARSEL', MAP_RACE, MAP_YEAR, null, 'kobling', m);
      for (const m of fh.possibleDuplicates) add('ADVARSEL', MAP_RACE, MAP_YEAR, null, 'mulig-dublet', m);
      if (fh.startersWithoutSeasonFile.length) add('ADVARSEL', MAP_RACE, MAP_YEAR, null, 'uden-saesonfil', `${fh.startersWithoutSeasonFile.length} startende uden sæsonfil i fixtures/riders (form kun fra 2026-etaper): ${fh.startersWithoutSeasonFile.map((e) => e.holdetName).join(', ')}.`);
      // gc-gaten (samme som buildWeb)
      const sel = selectActualGc(PCS, fh.riders, map);
      const resultNs = [...st.values()].filter((s) => !s.preview && !s.allNull).map((s) => s.n);
      const newest = resultNs.length ? Math.max(...resultNs) : -1;
      for (const v of sel.verdicts) {
        if (v.status === 'afvist') add('ADVARSEL', MAP_RACE, MAP_YEAR, v.stageNo, 'gc-afvist', `Etape ${v.stageNo}: "gc"-feltet ligner ikke den samlede stilling (${v.reason}), så GC-dagspenge bruger modellens skøn. Har førertrøjen reelt skiftet, er filen rigtig; ellers scrape fanen "GC" igen og upload filen.`);
        else if (v.status === 'mangler') add(v.stageNo === newest ? 'ADVARSEL' : 'INFO', MAP_RACE, MAP_YEAR, v.stageNo, 'gc-mangler', `Etape ${v.stageNo}: ingen samlet stilling i filen (${v.reason})${v.stageNo === newest ? ` — GC-dagspenge bruger ${sel.accepted ? `den ÆLDRE stilling efter etape ${sel.accepted.stageNo}` : 'modellen'}. Scrape fanen "GC" og upload filen igen.` : ' — påvirker ikke GC-kanalen (kun den nyeste godkendte stilling bruges).'}`);
        else if (v.mirrorsStage) add('INFO', MAP_RACE, MAP_YEAR, v.stageNo, 'gc-spejl', `Etape ${v.stageNo}: GC-top-10 = etapens top-10 (godkendt af gaten: ${v.reason}).`);
      }
      for (const m of sel.fuzzyNames) add('ADVARSEL', MAP_RACE, MAP_YEAR, null, 'kobling', `GC-navn ${m} koblet via fuzzy-navnematch (ikke i koblingstabellen).`);
    }
  }

  // ---------------- undtagelser ----------------
  const used = new Set<KnownGap>();
  for (const i of issues) {
    if (i.level === 'INFO' && !KNOWN_GAPS.some((g) => g.check === i.check)) continue;
    const g = KNOWN_GAPS.find((x) => x.race === i.race && x.year === i.year && x.stage === i.stage && x.check === i.check);
    if (g) { i.level = 'KENDT'; i.why = g.why; used.add(g); }
  }
  for (const g of KNOWN_GAPS) if (!used.has(g)) add('INFO', g.race, g.year, g.stage, 'undtagelse-ubrugt', `Undtagelsen "${g.check}" for etape ${g.stage} rammer ikke længere noget${opts.asOf != null ? ` (forventet i as-of E${opts.asOf})` : ' — den kan fjernes fra KNOWN_GAPS'}.`);

  return { issues, errors: issues.filter((i) => i.level === 'FEJL').length, warnings: issues.filter((i) => i.level === 'ADVARSEL').length, known: issues.filter((i) => i.level === 'KENDT').length };
}

/** Læsbar rapport (dansk, til en ikke-udvikler). */
export function formatReport(rep: ValidateReport, verbose = false): string {
  const order: Level[] = ['FEJL', 'ADVARSEL', 'KENDT', ...(verbose ? ['INFO' as Level] : [])];
  const head: Record<Level, string> = { FEJL: '✗ FEJL — skal rettes (build stoppes)', ADVARSEL: '⚠ ADVARSLER', KENDT: '· KENDTE HULLER (undtagelseslisten i scripts/validateFixtures.ts)', INFO: 'i INFO' };
  const lines: string[] = [];
  for (const lv of order) {
    const xs = rep.issues.filter((i) => i.level === lv);
    if (!xs.length) continue;
    lines.push('', head[lv]);
    xs.sort((a, b) => (a.race + a.year).localeCompare(b.race + b.year) || (a.stage ?? -1) - (b.stage ?? -1));
    for (const i of xs) lines.push(`  ${i.race === 'riders' ? 'Sæsonfiler' : raceLabel(i.race, i.year)} · ${i.msg}${i.why ? `  [kendt: ${i.why}]` : ''}`);
  }
  lines.push('', rep.errors
    ? `✗ ${rep.errors} FEJL, ${rep.warnings} advarsler, ${rep.known} kendte huller — ret fejlene ovenfor (oftest: upload filen igen).`
    : `✓ Ingen fejl · ${rep.warnings} advarsler · ${rep.known} kendte huller.`);
  return lines.join('\n');
}

// ---------------- CLI ----------------
const isMain = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (isMain) {
  const args = process.argv.slice(2);
  const root = fileURLToPath(new URL('../', import.meta.url));
  const rep = validateFixtures({ root });
  if (args.includes('--json')) console.log(JSON.stringify(rep, null, 2));
  else { console.log(`Validering af fixtures/ (${existsSync(join(root, 'fixtures')) ? 'pcs, holdet, riders, rider-map' : '?'})`); console.log(formatReport(rep, args.includes('--verbose'))); }
  process.exit(rep.errors ? 1 : 0);
}
