// scripts/buildWeb.ts
// Build step for the live paper-trade surface (public/index.html). Generates
// public/data/form-snapshot.json from the 2026 race results we have so far
// (Dauphiné, Suisse, and Tour de France 2026 once stages land). It precomputes
// each rider's no-lookahead form + profileFit-per-profile as-of the latest
// result, plus the value-curve coefficients. The page joins this to the daily
// holdet snapshot (pasted in-browser) by normalised name.
//
// Re-runs automatically on every Vercel deploy (vercel.json buildCommand), so as
// you upload new stage results to fixtures/pcs/ the live form refreshes.
// Kører FØRST valideringen (scripts/validateFixtures.ts) og stopper med exit 1
// ved FEJL, så en dårlig upload ikke udrulles. Ryttere kobles via
// koblingstabellen fixtures/rider-map/ (personId) før navne-fuzzy.
// Bundler også motoren (src/engine → <out>/engine.js, global `Engine`).
//
//   npm run build:web                         → public/data/*.json + public/engine.js
//   npm run build:web -- --as-of 12 --out DIR → bundt UDEN viden om etape ≥ 12
//                                               (DIR/data/*.json, DIR/engine.js, DIR/index.html)
//   (alternativt miljøvariabler BUILD_AS_OF=12 BUILD_OUT=DIR)
//
// AS-OF N (no-lookahead, til backtest): fladen ser fixtures som de så ud
// morgenen før etape N — TdF 2026-etapefiler ≥ N tømmes for results/gc (kun
// stage-metadata = preview bevares), holdet after-stage-M for M ≥ N fjernes.
// Dermed følger priceHistory, stageResults, actualGc, det bundtede
// holdet-snapshot og as-of-datoen (seneste resultatdato) automatisk med.
// Standard (uden --as-of) er adfærden uændret.
import { fileURLToPath } from 'node:url';
import { readFileSync, readdirSync, writeFileSync, mkdirSync, mkdtempSync, copyFileSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { buildSync } from 'esbuild';
import { classifyStage, type StageProfile } from '../src/lib/stageProfile';
import { mean } from '../src/lib/valueFormula';
import { nameKey } from '../src/engine/names';
import { coeffsFromArtifact } from '../src/lib/forecaster';
import { EV_BETA, WIN_PROB_GAMMA, WIN_PROB_GAMMA_BY_PROFILE, DNF_RATE_BY_PROFILE } from '../src/lib/evModel';
import { validateFixtures, formatReport } from './validateFixtures';
import { loadRiderMap, canonicalKey } from './lib/riderMap';
import { buildFormHistory } from './lib/formHistory';
import { selectActualGc } from './lib/gcGate';

const f = (rel: string) => fileURLToPath(new URL(`../${rel}`, import.meta.url));

const argv = process.argv.slice(2);
const argVal = (name: string) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : undefined; };
const asOfRaw = argVal('--as-of') ?? process.env.BUILD_AS_OF;
const AS_OF: number | null = asOfRaw != null && asOfRaw !== '' ? Number(asOfRaw) : null;
if (AS_OF != null && !(Number.isInteger(AS_OF) && AS_OF >= 1)) throw new Error(`--as-of skal være et etapenummer ≥ 1 (fik "${asOfRaw}")`);
const OUT_ROOT = resolve(argVal('--out') ?? process.env.BUILD_OUT ?? f('public'));
const DATA = join(OUT_ROOT, 'data');

// Kilde-mapper. As-of → maskeret arbejdskopi (originalerne røres aldrig).
let PCS = f('fixtures/pcs');
let HOLDET = f('fixtures/holdet');
let maskDir: string | null = null;
if (AS_OF != null) {
  maskDir = mkdtempSync(join(tmpdir(), `buildweb-asof-${AS_OF}-`));
  const mPcs = join(maskDir, 'pcs'), mHoldet = join(maskDir, 'holdet');
  mkdirSync(mPcs); mkdirSync(mHoldet);
  let masked = 0, dropped = 0;
  for (const file of readdirSync(PCS)) {
    const m = file.match(/^tour-de-france-2026-stage-(\d+)\.json$/);
    if (m && Number(m[1]) >= AS_OF) {
      const raw = readFileSync(join(PCS, file), 'utf8');
      let j: any = {}; try { j = JSON.parse(raw); } catch { /* tom fil */ }
      writeFileSync(join(mPcs, file), JSON.stringify({ race: j.race, stage: j.stage, results: [], note: `masked: as-of E${AS_OF}` }));
      masked++;
    } else copyFileSync(join(PCS, file), join(mPcs, file));
  }
  for (const file of readdirSync(HOLDET)) {
    const m = file.match(/^tour-de-france-2026-after-stage-(\d+)\.json$/);
    if (m && Number(m[1]) >= AS_OF) { dropped++; continue; }
    copyFileSync(join(HOLDET, file), join(mHoldet, file));
  }
  PCS = mPcs; HOLDET = mHoldet;
  console.log(`as-of E${AS_OF}: ${masked} TdF-etapefiler (≥ E${AS_OF}) tømt for results/gc, ${dropped} holdet-snapshots (after-stage ≥ ${AS_OF}) udeladt → ${OUT_ROOT}`);
}
// VALIDERING FØRST (scripts/validateFixtures.ts): en dårlig upload (tom fil,
// forkert tabel, hul i etaperækken, dublet-rytter) skal STOPPE builden, så
// Vercel ikke stiltiende udruller den — den forrige udrulning bliver stående.
// As-of: valideringen ser kun den maskerede arbejdskopi (no-lookahead).
{
  const rep = validateFixtures({ root: f(''), pcsDir: PCS, holdetDir: HOLDET, asOf: AS_OF });
  const txt = formatReport(rep);
  if (rep.errors) {
    console.error(`\nVALIDERING FEJLEDE — build stoppet (${rep.errors} FEJL). Ret fejlene og upload igen:${txt}`);
    if (maskDir) rmSync(maskDir, { recursive: true, force: true });
    process.exit(1);
  }
  console.log(`validering: ✓ ingen fejl · ${rep.warnings} advarsler · ${rep.known} kendte huller (npm run validate for detaljer).`);
  for (const i of rep.issues.filter((x) => x.level === 'ADVARSEL')) console.log(`  ⚠ ${i.msg}`);
}

// KOBLINGSTABELLEN (fixtures/rider-map): personId ↔ holdet-navn ↔ PCS-slug ↔
// sæsonfil. Ren identitet (ingen udfald) → samme tabel i as-of-byggene.
const riderMap = loadRiderMap(f(''), 'tour-de-france', 2026);
if (!riderMap) console.log('rider-map: ADVARSEL fixtures/rider-map/tour-de-france-2026.json mangler — ryttere kobles kun på navn (kør npm run ridermap).');

const fh = buildFormHistory(PCS, f('fixtures/riders'), riderMap);
const { races, stages, riders, riderFiles } = fh;
const cov = fh.stats;
console.log(`riders: ${riderFiles.length} sæson-filer (${cov.exact} eksakt + ${cov.fallback} fallback profiler, ${cov.dropped} classification droppet; ${cov.viaMap} koblet via koblingstabellen) + ${cov.filled} kun-fra-stage-filer + ${cov.liveFolded} live-Tour-resultater foldet ind i eksisterende ryttere.`);
for (const m of fh.fuzzyFallbacks) console.log(`rider-map: ADVARSEL ${m}`);
for (const m of fh.possibleDuplicates) console.log(`riders: ADVARSEL mulig dublet: ${m}`);
// BUILD-KONTROL: samme person som to form-ryttere = formen er delt i to.
if (fh.duplicatePersons.length) {
  console.error(`\nBUILD STOPPET: ${fh.duplicatePersons.length} person(er) optræder som flere form-ryttere:`);
  for (const d of fh.duplicatePersons) console.error(`  ${d.holdetName} (personId ${d.personId}): ${d.keys.join(' | ')}`);
  if (maskDir) rmSync(maskDir, { recursive: true, force: true });
  process.exit(1);
}
if (fh.startersWithoutSeasonFile.length) console.log(`riders: ADVARSEL ${fh.startersWithoutSeasonFile.length} startende uden sæsonfil: ${fh.startersWithoutSeasonFile.map((e) => e.holdetName).join(', ')}.`);
const asOf = new Date(fh.maxDate);
if (cov.specialties) console.log(`specialties: ${cov.specialties} ryttere med PCS-ryttertype-prior (pcs-rider v3).`);
// KENDT LÆK i as-of-mode (ikke maskeret, så backtesten matcher revisionens
// reference): rytter-filernes PCS-specialties er karriere-point PÅ HENTE-
// TIDSPUNKTET. En fil hentet efter etape N's dato kan derfor indeholde point
// fra etaper ≥ N (TdF 2026-resultatrækkerne i filen springes allerede over).
if (AS_OF != null) {
  try {
    const rt = JSON.parse(readFileSync(join(PCS, 'tour-de-france-2026-stages.json'), 'utf8'));
    const st = (rt.stages ?? []).find((x: any) => x.stageNo === AS_OF);
    const [dd, mm] = (st?.date ?? '').split(/[/.]/);
    const cutoff = dd && mm ? `2026-${mm.padStart(2, '0')}-${dd.padStart(2, '0')}` : null;
    const late = cutoff ? riderFiles.filter((file) => {
      const j = JSON.parse(readFileSync(f(`fixtures/riders/${file}`), 'utf8'));
      return j.rider?.specialties && (j.capturedAt ?? '').slice(0, 10) >= cutoff;
    }) : [];
    if (late.length) console.log(`as-of E${AS_OF}: ADVARSEL ${late.length} rytter-fil(er) m. specialties hentet ≥ ${cutoff} (${late.join(', ')}) — karriere-point kan indeholde etaper ≥ E${AS_OF}.`);
  } catch { /* ingen rute-fil */ }
}

const coeffs = coeffsFromArtifact(JSON.parse(readFileSync(f('artifacts/value-formula.json'), 'utf8')));

// TdF 2026 ROUTE (prediction target, GUARDRAIL: stages only, never results) —
// scraped overview from PCS. When present, the surface auto-fills tomorrow's
// profile + the transfer horizon (E+1..E+3) from the stage number.
let route: Array<{ stageNo: number; date: string | null; profile: StageProfile }> | null = null;
try {
  const rt = JSON.parse(readFileSync(join(PCS, 'tour-de-france-2026-stages.json'), 'utf8'));
  let merged = 0;
  route = rt.stages
    .filter((s: any) => s.stageNo != null)
    .sort((a: any, b: any) => a.stageNo - b.stageNo)
    .map((s: any) => {
      // merge per-stage info (pcs-stageinfo.js preview, or the live result scrape
      // once the stage is run — same filename) for vert/km/profileScore. Fixes the
      // hilly_flat ambiguity (break vs sprint needs vertical metres).
      let info: any = {};
      try {
        info = JSON.parse(readFileSync(join(PCS, `tour-de-france-2026-stage-${s.stageNo}.json`), 'utf8')).stage ?? {};
        if (info.verticalM != null || info.profileScore != null) merged++;
      } catch { /* no per-stage file yet */ }
      const [dd, mm] = (s.date ?? '').split(/[/.]/);
      const ps = info.profileScore ?? s.profileScore ?? undefined;
      let profile = classifyStage({
        distanceKm: info.distanceKm ?? s.distanceKm ?? 0,
        verticalM: info.verticalM ?? s.verticalM ?? 0,
        profileScore: ps,
        parcoursType: s.parcoursType ?? undefined,
        summitFinish: s.summitFinish ?? undefined, discipline: s.discipline ?? 'road',
      });
      // RUTE-forfinelse (rører ikke historik-klassifikationen): punch med høj
      // absolut hårdhed (ps>=100) = mur-finale (E2 Montjuïc: ps 137) → stejl
      // punch, hvor rene sprintere sorteres fra. Bløde punch (Vuelta-typen,
      // ps 22-25) forbliver 'punch'.
      if (profile === 'punch' && ps !== undefined && ps >= 100) profile = 'punch_steep';
      return { stageNo: s.stageNo, date: dd && mm ? `2026-${mm.padStart(2, '0')}-${dd.padStart(2, '0')}` : null, profile };
    });
  console.log(`route: ${route!.length} TdF 2026-etaper klassificeret (auto-horisont aktiv); ${merged} m. per-etape-info (vert/ps).`);
} catch { console.log('route: fixtures/pcs/tour-de-france-2026-stages.json mangler — horisont-profiler forbliver manuelle.'); }

// ÆGTE GC-stilling fra nyeste TdF-etapefil m. gc-felt (pcs-results v6+): gør
// fladens GC-indkomst/dag deterministisk (stilling × officiel tabel) i stedet
// for model-sandsynligheder. Plausibilitets-gaten (troværdig leder + leder-
// stabilitet) ligger i scripts/lib/gcGate.ts — samme regler som valideringen.
// Hver plads beriges med holdets personId + kanonisk nøgle fra koblingstabellen,
// så motoren (gcActualMap) kobler på id og ikke på navn ("Pidcock Tom" ↔
// "Thomas Pidcock").
let actualGc: Array<{ rank: number; name: string; personId: number | null; key: string | null }> | null = null;
try {
  const sel = selectActualGc(PCS, riders, riderMap);
  for (const v of sel.verdicts) if (v.status === 'afvist') console.log(`actualGc: E${v.stageNo}-gc AFVIST (${v.reason}).`);
  for (const m of sel.fuzzyNames) console.log(`actualGc: ADVARSEL GC-navn ${m} koblet via fuzzy (ikke i koblingstabellen).`);
  if (sel.accepted) {
    actualGc = sel.accepted.gc.map((g) => {
      const e = riderMap?.byNameKey.get(nameKey(g.name));
      if (riderMap && !e) console.log(`actualGc: ADVARSEL "${g.name}" (GC ${g.rank}) står ikke i koblingstabellen — motoren kobler på navn.`);
      return { rank: g.rank, name: g.name, personId: e ? e.personId : null, key: e ? canonicalKey(e) : null };
    });
    console.log(`actualGc: samlet stilling efter E${sel.accepted.stageNo} (${actualGc.length} ryttere, leder ${actualGc[0].name}; ${actualGc.filter((g) => g.personId != null).length}/${actualGc.length} koblet på personId) → deterministisk GC-kanal.`);
  } else console.log('actualGc: ingen troværdig GC-stilling — GC-kanal = model (form + klatre).');
} catch (e) { console.log('actualGc: fejl ved indlæsning — GC-kanal = model.', e); }

// Nyeste holdet-snapshot (after-stage-N) bundtes med, så fladen auto-indlæser
// det ved load — manuel paste er så kun nødvendig for at beslutte FØR
// upload/deploy (samme JSON, to veje ind).
let holdetSnapshotFile: string | null = null;
try {
  const hs = readdirSync(HOLDET)
    .map((x) => x.match(/^tour-de-france-2026-after-stage-(\d+)\.json$/))
    .filter(Boolean)
    .sort((a, b) => Number(a![1]) - Number(b![1]));
  // Vælg nyeste GYLDIGE snapshot: en tom/ufuldstændig upload (fx after-17 blev
  // 0 bytes → fladen kunne ikke auto-indlæse) skal ikke vinde over en ældre
  // hel fil. Kræv items[] med indhold; ellers prøv den næstnyeste.
  for (let k = hs.length - 1; k >= 0; k--) {
    const name = hs[k]![0];
    let ok = false;
    try { const raw = readFileSync(join(HOLDET, name), 'utf8'); ok = raw.trim().length > 0 && Array.isArray(JSON.parse(raw).items) && JSON.parse(raw).items.length > 0; } catch { ok = false; }
    if (!ok) { console.log(`holdet-snapshot: ${name} SPRINGES OVER (tom/ugyldig upload) — falder tilbage til ældre.`); continue; }
    holdetSnapshotFile = name;
    mkdirSync(DATA, { recursive: true });
    writeFileSync(join(DATA, 'holdet-snapshot.json'), readFileSync(join(HOLDET, name)));
    console.log(`holdet-snapshot: ${name} bundtet til auto-indlæsning i fladen.`);
    break;
  }
} catch { /* ingen holdet-fixtures endnu */ }

// PRISHISTORIK pr. etape (skudsikkert facit): ALLE after-stage-N-snapshots →
// { N: { nameKey: pris } }. Fladen regner realiseret Δ for etape N som
// prices[N] − prices[N−1] — helt uafhængigt af hvornår beslutningen blev
// logget (morgen/aften-sikkert; E11-buggen hvor log gemt efter etapen gav
// Δ=0 kan ikke opstå ad denne vej).
const priceHistory: Record<string, Record<string, number>> = {};
try {
  for (const file of readdirSync(HOLDET)) {
    const m = file.match(/^tour-de-france-2026-after-stage-(\d+)\.json$/);
    if (!m) continue;
    const raw = readFileSync(join(HOLDET, file), 'utf8');
    if (!raw.trim()) continue; // tom upload (fx after-17 0 bytes) → spring over
    let j; try { j = JSON.parse(raw); } catch { continue; }
    const persons = j._embedded?.persons || {};
    const mm: Record<string, number> = {};
    for (const it of j.items ?? []) { const p = persons[it.personId]; if (!p) continue; mm[nameKey(`${p.firstName || ''} ${p.lastName || ''}`)] = it.price; }
    if (Object.keys(mm).length) priceHistory[m[1]] = mm;
  }
  const ks = Object.keys(priceHistory).sort((a, b) => +a - +b);
  console.log(`priceHistory: ${ks.length} etape-snapshots indbygget (E${ks.join(', E')}) → facit sikkert morgen OG aften.`);
} catch { /* ok */ }
// FACIT-VINDUER: facit for etape N = pris(after-N) − pris(nærmeste after-M, M<N).
// Mangler after-(N−1), dækker Δ FLERE etaper (E8 = E7+E8, fordi after-7
// mangler). Det skrives eksplicit her, så fladen/motoren (facitWindow) kan
// markere det i stedet for stiltiende at kalde det "etape N".
const facitWindows: Record<string, { from: number; to: number; stages: number[]; multiStage: boolean }> = {};
{
  const ks = Object.keys(priceHistory).map(Number).sort((a, b) => a - b);
  for (let i = 1; i < ks.length; i++) {
    const from = ks[i - 1], to = ks[i];
    facitWindows[to] = { from, to, stages: Array.from({ length: to - from }, (_, k) => from + 1 + k), multiStage: to - from > 1 };
  }
  const multi = Object.values(facitWindows).filter((w) => w.multiStage);
  if (multi.length) console.log(`facitWindows: ADVARSEL ${multi.map((w) => `facit E${w.to} dækker E${w.stages.join('+E')} (after-stage-${w.to - 1} mangler)`).join('; ')} — markeres som flere-etapers.`);
}

// ETAPERESULTATER pr. etape (kompakt) → fladen kan AUTO-evaluere hver logget
// beslutning ved load (etape-evaluering: ρ + kaptajn-placeringer), ligesom
// prishistorikken driver facit uden paste. { N: { fin: [[nameKey, rang]...],
// out: [nameKey...] } }. Kun TdF 2026-etaper der er kørt.
const stageResults: Record<string, { fin: Array<[string, number]>; out: string[] }> = {};
try {
  for (const file of readdirSync(PCS)) {
    const m = file.match(/^tour-de-france-2026-stage-(\d+)\.json$/);
    if (!m) continue;
    const raw = readFileSync(join(PCS, file), 'utf8');
    if (!raw.trim()) continue;
    let j; try { j = JSON.parse(raw); } catch { continue; }
    if (!Array.isArray(j.results) || !j.results.length) continue;
    const fin: Array<[string, number]> = [], out: string[] = [];
    for (const r of j.results) {
      // koblingstabel først (slug → holdet-nøgle), så evalueringen matcher eksakt
      const e = r.riderSlug ? riderMap?.bySlug.get(r.riderSlug) : undefined;
      const key = e ? canonicalKey(e) : nameKey(r.riderName || (r.riderSlug || '').replace(/-/g, ' '));
      if (!key) continue;
      if (r.rank != null) fin.push([key, r.rank]);
      else if (['DNF', 'DNS', 'OTL', 'DSQ'].includes(r.status)) out.push(key);
    }
    if (fin.length) stageResults[m[1]] = { fin, out };
  }
  const sk = Object.keys(stageResults).sort((a, b) => +a - +b);
  console.log(`stageResults: ${sk.length} etaperesultater indbygget (E${sk.join(', E')}) → auto-evaluering ved load.`);
} catch { /* ok */ }

const out = {
  generatedAt: asOf.toISOString().slice(0, 10),
  holdetSnapshotFile,
  races,
  stageCount: stages.length,
  evBeta: EV_BETA,
  winProbGamma: WIN_PROB_GAMMA,
  winProbGammaByProfile: WIN_PROB_GAMMA_BY_PROFILE,
  dnfRateByProfile: DNF_RATE_BY_PROFILE,
  valueCoeffs: coeffs,
  route,
  actualGc,
  priceHistory,
  facitWindows,
  stageResults,
  riders,
};
mkdirSync(DATA, { recursive: true });
writeFileSync(join(DATA, 'form-snapshot.json'), JSON.stringify(out, null, 0));
console.log(`form-snapshot: ${riders.length} ryttere fra ${races.join(', ')} (${stages.length} etaper), as-of ${out.generatedAt}.`);
console.log(`gns. resultater/rytter: ${mean(riders.map((r) => r.n)).toFixed(1)}. → ${join(DATA, 'form-snapshot.json')}`);

// MOTOREN: src/engine (rene TS-moduler) → én IIFE-fil fladen indlæser.
buildSync({
  entryPoints: [f('src/engine/index.ts')], bundle: true, format: 'iife', globalName: 'Engine',
  outfile: join(OUT_ROOT, 'engine.js'), target: 'es2020', charset: 'utf8', legalComments: 'none', logLevel: 'warning',
  banner: { js: '// GENERERET af `npm run build:web` fra src/engine/ — redigér ikke (filen er gitignoreret).' },
});
console.log(`engine: src/engine → ${join(OUT_ROOT, 'engine.js')}`);
if (OUT_ROOT !== resolve(f('public'))) copyFileSync(f('public/index.html'), join(OUT_ROOT, 'index.html')); // as-of-bundtet kan serveres som side
if (maskDir) rmSync(maskDir, { recursive: true, force: true });
