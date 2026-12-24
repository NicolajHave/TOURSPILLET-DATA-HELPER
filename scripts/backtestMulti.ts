// scripts/backtestMulti.ts — FLERLØBS-BACKTEST af motoren (no-lookahead).
//
// For hvert løb og hver etape med placeringer i fixtures/pcs/ og fixtures/pcs-history/ køres motoren
// (src/engine computeBoard) UDEN viden om etapen eller noget senere:
//   · form = alle resultater (rytterfiler + etapefiler, alle løb) dateret
//     STRENGT før etapens dato (src/backtest/history.ts)
//   · felt = neutralt feltgrundlag: startlisten (etape 1's rytterliste) minus
//     udgåede på tidligere etaper; pris 0, ejerandel 0 (src/backtest/field.ts)
//   · ingen faktisk samlet stilling i FORUDSIGELSEN — klassement, trøjer og sen
//     ankomst bruges kun i målingen (regel-kr), når etapefilen har dem
// og måles mod resultatet: Spearman ρ, top-10-ramte, vinderens model-rang og
// regel-kr for kaptajnen (src/backtest/ruleKr.ts) mod en referenceregel
// ("stærkeste form") og bagklogskab.
//
// KALIBRERING (TdF 2026, hvor holdet-data findes), fire varianter:
//   A  buildWeb --as-of N-bundter + holdet-snapshot  (= npm run backtest's motor-input)
//   B  ny form-ramme + holdet-snapshot + faktisk GC
//   C  ny form-ramme + neutralt felt + faktisk GC
//   D  ny form-ramme + neutralt felt, ingen GC       (= hovedkørslen, som alle andre løb)
// A→B = form-konstruktion, B→C = pris/ejerandel/felt, C→D = samlet stilling.
// Desuden regel-kr mod den realiserede prisændring (holdet) pr. etape.
//
//   npm run backtest:multi          → tabeller + artifacts/backtest-multi.json
//   npm run backtest:multi -- --no-write   → kun tabeller
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync, mkdtempSync, rmSync, existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { prepareSnap, computeBoard, type FormSnapshot } from '../src/engine';
import { loadRiderMap } from './lib/riderMap';
import { loadDataset, racesOf, stagesOf, type StageData } from '../src/backtest/dataset';
import { buildHistoryIndex } from '../src/backtest/history';
import { predictStage, scoreStage, ruleContext, type StageScore } from '../src/backtest/evaluate';
import { fullRuleKr } from '../src/backtest/ruleKr';
import { byProfile, byRace, goodCoverage, groupStats, COVERAGE_K, COVERAGE_MIN, PROFILE_COVERAGE_MIN, MIN_STAGES, type GroupStats } from '../src/backtest/aggregate';
import { mean, pearson, spearman, r3, sum } from '../src/backtest/stats';

(globalThis as any).__ENGINE_QUIET_FUZZY = true;
const ROOT = fileURLToPath(new URL('../', import.meta.url));
const FIX = join(ROOT, 'fixtures');
const WRITE = !process.argv.includes('--no-write');
const TDF26 = 'tour-de-france-2026';
const t0 = Date.now();

const map = loadRiderMap(ROOT, 'tour-de-france', 2026);
const ds = loadDataset(join(FIX, 'pcs'), join(FIX, 'riders'), map, join(FIX, 'pcs-history'));
const ctx = (st: StageData) => ruleContext(ds, st);
const idx = buildHistoryIndex(ds);
const races = racesOf(ds);
const targets = (raceId: string) => stagesOf(ds, raceId).filter((s) => s.usable);

// ---------- hovedkørsel: alle løb, neutralt felt, ingen GC ----------
const main: StageScore[] = [];
for (const raceId of races) {
  for (const st of targets(raceId)) {
    const p = predictStage(ds, idx, st, { field: 'neutral', actualGc: false });
    main.push(scoreStage(st, p.board, p.identity.slugOfId, p.form, ctx(st)));
  }
}

// ---------- holdet-snapshots (TdF 2026) ----------
interface Snap { raw: any; price: Map<number, number> }
const snapCache = new Map<number, Snap | null>();
function loadHoldet(n: number): Snap | null {
  if (snapCache.has(n)) return snapCache.get(n)!;
  const file = join(FIX, `holdet/tour-de-france-2026-after-stage-${n}.json`);
  let s: Snap | null = null;
  if (existsSync(file)) {
    const t = readFileSync(file, 'utf8');
    if (t.trim()) { const raw = JSON.parse(t); if (Array.isArray(raw.items) && raw.items.length) s = { raw, price: new Map(raw.items.map((i: any) => [i.personId, i.price])) }; }
  }
  snapCache.set(n, s);
  return s;
}
const priorSnap = (N: number) => { let M = N - 1; while (M >= 0 && !loadHoldet(M)) M--; return M; };
const slugOfPid = new Map<number, string>();
for (const e of map?.file.riders ?? []) if (e.pcsSlug) slugOfPid.set(e.personId, e.pcsSlug);

// ---------- kalibrering A: buildWeb-bundter (som npm run backtest) ----------
const tdfStages = targets(TDF26).filter((s) => s.stageNo <= 18);
const work = mkdtempSync(join(tmpdir(), 'backtest-multi-'));
const calA: StageScore[] = [], calALegacy: StageScore[] = [];
// npm run backtest kobler PCS-navn → holdet-rytter med revisionens navnematcher
// (uden ß/ø-foldning); vi kobler via koblingstabellen (slug). For en STRENG
// paritetskontrol scorer vi også A med backtest.ts' koblingsudfald efterlignet:
// ryttere, hvis navn den gamle matcher ikke kan koble, tæller ikke med.
const legacyTokens = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z\s-]/g, ' ').split(/[\s-]+/).filter(Boolean);
const legacyKey = (s: string) => legacyTokens(s).sort().join(' ');
function legacyMatcher(raw: any) {
  const P = raw._embedded.persons;
  const R = raw.items.map((it: any) => { const p = P[it.personId]; const name = `${p.firstName} ${p.lastName}`.trim(); const t = legacyTokens(name); return { pid: it.personId as number, key: legacyKey(name), set: new Set(legacyKey(name).split(' ')), li: t.length ? t[t.length - 1] + '|' + t[0][0] : '' }; });
  const byKey = new Map<string, number>(R.map((x: any) => [x.key, x.pid]));
  return (name: string): number | null => {
    const k = legacyKey(name); if (byKey.has(k)) return byKey.get(k)!;
    const t = legacyTokens(name), set = new Set(t);
    let c = R.filter((x: any) => t.every((y) => x.set.has(y))); if (c.length === 1) return c[0].pid;
    c = R.filter((x: any) => [...x.set].every((y: any) => set.has(y))); if (c.length === 1) return c[0].pid;
    const li2 = t.length ? t[0] + '|' + t[t.length - 1][0] : '';
    c = R.filter((x: any) => x.li === li2); if (c.length === 1) return c[0].pid;
    return null;
  };
}
const legacyUnmatched: Array<{ N: number; riders: string[] }> = [];
for (const st of tdfStages) {
  const out = join(work, `E${st.stageNo}`);
  const res = spawnSync(process.execPath, [join(ROOT, 'node_modules/tsx/dist/cli.mjs'), join(ROOT, 'scripts/buildWeb.ts'), '--as-of', String(st.stageNo), '--out', out], { encoding: 'utf8' });
  if (res.status !== 0) throw new Error(`build:web --as-of ${st.stageNo} fejlede:\n${res.stdout}\n${res.stderr}`);
  const snap = prepareSnap(JSON.parse(readFileSync(join(out, 'data/form-snapshot.json'), 'utf8')) as FormSnapshot);
  const raw = JSON.parse(readFileSync(join(out, 'data/holdet-snapshot.json'), 'utf8'));
  const board = computeBoard(snap, raw, { profile: st.profile, finale: 'boulevard', excluded: new Set(), jerseys: () => ({}) });
  calA.push(scoreStage(st, board, slugOfPid, null, ctx(st)));
  const match = legacyMatcher(loadHoldet(priorSnap(st.stageNo))!.raw);
  const drop = st.results.filter((r) => { const pid = match(r.name); return pid == null || slugOfPid.get(pid) !== r.slug; }).map((r) => r.slug);
  if (drop.length) legacyUnmatched.push({ N: st.stageNo, riders: drop });
  const legacyMap = new Map([...slugOfPid].filter(([, sl]) => !drop.includes(sl)));
  calALegacy.push(scoreStage(st, board, legacyMap, null, ctx(st)));
}
rmSync(work, { recursive: true, force: true });

// ---------- kalibrering B/C (+ D = hovedkørslen) og regel-kr mod Δ ----------
const calB: StageScore[] = [], calC: StageScore[] = [];
const krVsDelta: any[] = [];
for (const st of tdfStages) {
  const M = priorSnap(st.stageNo);
  const pre = loadHoldet(M)!;
  const pB = predictStage(ds, idx, st, { field: 'holdet', holdetRaw: pre.raw, actualGc: true });
  const sB = scoreStage(st, pB.board, pB.identity.slugOfId, pB.form, ctx(st));
  calB.push(sB);
  const pC = predictStage(ds, idx, st, { field: 'neutral', actualGc: true });
  calC.push(scoreStage(st, pC.board, pC.identity.slugOfId, pC.form, ctx(st)));
  // regel-kr vs realiseret Δ (kun ét-etapes prisvinduer: after-(N−1) → after-N)
  const post = loadHoldet(st.stageNo);
  if (post && M === st.stageNo - 1) {
    const { prev, isFirst } = ctx(st);
    const { kr, coverage } = fullRuleKr(st, prev, isFirst);
    const pairs: Array<{ kr: number; stageKr: number; d: number }> = [];
    for (const [pid, a] of pre.price) {
      const slug = slugOfPid.get(pid); const b = post.price.get(pid);
      if (!slug || b == null || !kr.has(slug)) continue;
      pairs.push({ kr: kr.get(slug)!.kr, stageKr: kr.get(slug)!.stageKr, d: b - a });
    }
    const capPid = pB.board.captain?.personId;
    const capD = capPid != null && post.price.has(capPid) ? post.price.get(capPid)! - pre.price.get(capPid)! : null;
    krVsDelta.push({
      N: st.stageNo, profil: st.profile, n: pairs.length, regelKr: coverage, pearsonStageOnly: r3(pearson(pairs.map((p) => p.stageKr), pairs.map((p) => p.d))),
      pearson: r3(pearson(pairs.map((p) => p.kr), pairs.map((p) => p.d))),
      spearman: r3(spearman(pairs.map((p) => p.kr), pairs.map((p) => p.d))),
      meanResidual: Math.round(mean(pairs.map((p) => p.d - p.kr))),
      captain: sB.captain?.name ?? null, captainKr: sB.captain?.kr ?? null, captainDelta: capD,
      captainResidual: capD != null && sB.captain?.kr != null ? capD - sB.captain.kr : null,
    });
  }
}

// ---------- paritet: A mod artifacts/backtest-baseline.json ----------
const baseline = JSON.parse(readFileSync(join(ROOT, 'artifacts/backtest-baseline.json'), 'utf8'));
const parityOf = (rows: StageScore[]) => rows.map((a) => {
  const b = baseline.byStage.find((x: any) => x.N === a.stageNo);
  return {
    N: a.stageNo, profil: a.profile,
    rhoMulti: a.rho, rhoBacktest: b?.rhoRank ?? null, n: a.n, nBacktest: b?.n ?? null,
    top10: a.top10hit, top10Backtest: b?.top10hit ?? null,
    winnerRank: a.winnerModelRank, winnerRankBacktest: b?.winnerModelRank ?? null,
    captain: a.captain?.name ?? null, captainBacktest: b?.captain ?? null,
    identical: !!b && a.rho === b.rhoRank && a.n === b.n && a.top10hit === b.top10hit && a.winnerModelRank === b.winnerModelRank && (a.captain?.name ?? null) === b.captain,
  };
});
const parity = parityOf(calA), parityLegacy = parityOf(calALegacy);
const parityDiffs = parity.filter((p) => !p.identical), parityLegacyDiffs = parityLegacy.filter((p) => !p.identical);

// ---------- aggregering ----------
const outside = main.filter((r) => r.raceId !== TDF26);
const good = main.filter(goodCoverage);
const variantRow = (label: string, rows: StageScore[]) => ({ variant: label, ...pick(groupStats(rows)) });
function pick(g: GroupStats) { return { etaper: g.etaper, rho: g.rho, rhoCi: g.rhoCi, top10: g.top10, medWinnerRank: g.medWinnerRank, capModel: g.capModel, capStage: g.capStage, capForm: g.capForm, capHindsight: g.capHindsight }; }
const calByProfile = (rows: StageScore[]) => Object.fromEntries(Object.entries(byProfile(rows)).map(([k, g]) => [k, { etaper: g.etaper, rho: g.rho }]));
// etaper, hvor regel-kr ændrer sig, fordi etapefilen har flere felter end placeringen
const pickDiff = (p: StageScore['captain'], s: StageScore['captain'] = p) => ({ navn: p?.name ?? null, etapedel: s?.stageKr ?? null, regelKr: p?.kr ?? null });
const ruleDiff = main.filter((r) => r.ruleCoverage !== 'etapedel').map((r) => ({
  raceId: r.raceId, stageNo: r.stageNo, daekning: r.ruleCoverage, dele: r.ruleParts,
  fladensKaptajn: pickDiff(r.captain), etapeKaptajn: pickDiff(r.stageCaptain), staerkesteForm: pickDiff(r.formCaptain),
  bagklogskab: { ...pickDiff(r.hindsight, r.hindsightStage), etapedelNavn: r.hindsightStage?.name ?? null },
}));
const result = {
  description: 'Flerløbs-backtest (npm run backtest:multi): motoren no-lookahead pr. etape på alle løb i fixtures/pcs. Hovedkørsel = neutralt felt (startliste, pris/ejerandel 0), form fra alle resultater før etapens dato, ingen faktisk GC. Regel-kr = etapeplacering+målpoint+holdbonus/TTT-hold+udgået-straf, plus klassement, trøjer, dagens point og sen ankomst på de etaper, hvor etapefilen har felterne (ruleCoverage). Deterministisk — grundlinje ved modelændringer.',
  method: {
    rho: 'Spearman(afrundet expΔ, −placering) over feltet i etapens resultatliste; ikke-fuldførte = sidstepladsen (som scripts/backtest.ts)',
    ci: 'percentil-bootstrap (2000 træk, seedet) af ρ-gennemsnittet over etaper; intet interval ved < 2 etaper',
    forFaa: `grupper med < ${MIN_STAGES} etaper markeres forFaa`,
    coverage: `cov3 = andel af feltet med ≥ ${COVERAGE_K} resultater før etapen; covProfile = andel med ≥ 1 tidligere resultat på en profil etapens styrke læser; "god dækning" = cov3 ≥ ${r3(COVERAGE_MIN)} OG covProfile ≥ ${r3(PROFILE_COVERAGE_MIN)}`,
    captains: 'captain = fladens kaptajn (max expΔ + GC + trøjer); stageCaptain = max expΔ (etape-kanalen, det regel-kr måler); formCaptain = referencereglen; hindsight = højeste regel-kr i feltet',
    captainRef: 'referenceregel: rytteren med stærkest rå form (recency-vægtet, alle profiler) — profil-blind',
    ruleKrIncluded: ['etapeplacering 1-15', 'målpoint × 3.000 (motorens pointskala pr. profil)', 'holdbonus hold 1/2/3 (60/30/20k)', 'TTT holdplads 1-5', 'DNF −50k / DNS −100k (OTL/DSQ som DNF)'],
    ruleKrWhenPresent: ['sammenlagt 1-10 + gul trøje', 'point-/bjerg-/ungdomstrøje (udledt bærer)', 'dagens spurt-/bjergpoint (erstatter målpoint)', 'sen ankomst (−3k/min, maks −90k)', 'mest angrebsivrige', 'faktisk holdrangering på TTT'],
    ruleCoverage: 'fuld = klassement + trøjer + dagens point + sen ankomst; delvis = nogle af dem; etapedel = kun ruleKrIncluded. kr = med de dele, der findes; stageKr/stageOnly = kun etapedelen, sammenlignelig på alle etaper.',
  },
  ruleKrCoverage: { ...groupStats(main).ruleCoverage, etaperMedEkstraFelter: ruleDiff, udeladteHistorikEtaper: ds.skipped },
  stages: main,
  summary: {
    alle: { byProfile: byProfile(main), byRace: byRace(main) },
    udenTdf2026: { byProfile: byProfile(outside) },
    godDaekning: { byProfile: byProfile(good), udenTdf2026: byProfile(good.filter((r) => r.raceId !== TDF26)) },
  },
  calibrationTdf2026: {
    variants: [variantRow('A buildWeb-bundter + holdet', calA), variantRow('B ny form + holdet + GC', calB), variantRow('C ny form + neutralt + GC', calC), variantRow('D ny form + neutralt (hovedkørsel)', main.filter((r) => r.raceId === TDF26))],
    byProfile: { A: calByProfile(calA), B: calByProfile(calB), C: calByProfile(calC), D: calByProfile(main.filter((r) => r.raceId === TDF26)) },
    perStage: tdfStages.map((st, i) => ({ N: st.stageNo, profil: st.profile, A: calA[i].rho, B: calB[i].rho, C: calC[i].rho, D: main.find((r) => r.raceId === TDF26 && r.stageNo === st.stageNo)!.rho, capA: calA[i].captain?.name ?? null, capB: calB[i].captain?.name ?? null, capC: calC[i].captain?.name ?? null })),
    parityVsBacktest: {
      note: 'A kobler via koblingstabellen; npm run backtest via revisionens navnematcher. legacy = A med backtest.ts\' koblingsudfald efterlignet (skal være identisk på alle etaper).',
      identicalStages: parity.length - parityDiffs.length, of: parity.length, diffs: parityDiffs,
      legacyUnmatched, legacyIdenticalStages: parityLegacy.length - parityLegacyDiffs.length, legacyDiffs: parityLegacyDiffs,
    },
    ruleKrVsDelta: { perStage: krVsDelta, captainKrSum: sum(krVsDelta.map((r) => r.captainKr ?? 0)), captainDeltaSum: sum(krVsDelta.map((r) => r.captainDelta ?? 0)) },
  },
};

// ---------- terminal ----------
const fmtG = (g: GroupStats) => ({ etaper: g.etaper, 'ρ': g.rho, '95%-int': g.rhoCi ? `${g.rhoCi[0]}..${g.rhoCi[1]}` : '–', top10: g.top10, vinderRang: g.medWinnerRank, note: g.forFaa ? 'for få' : '' });
const table = (title: string, rec: Record<string, GroupStats>) => { console.log(`\n=== ${title} ===`); console.table(Object.fromEntries(Object.entries(rec).map(([k, g]) => [k, fmtG(g)]))); };
console.log('\n=== Pr. etape (hovedkørsel: neutralt felt, ingen GC) ===');
console.table(main.map((r) => ({ løb: r.raceId, E: r.stageNo, profil: r.profile, n: r.n, 'ρ': r.rho, top10: r.top10hit, vinder: r.winner, vRang: r.winnerModelRank, cov3: r.cov3, covP: r.covProfile, etapeKap: r.stageCaptain?.name, eKr: r.stageCaptain?.kr, kKr: r.captain?.kr, formKr: r.formCaptain?.kr, bedsteKr: r.hindsight?.kr })));
table('Pr. profil — alle løb', result.summary.alle.byProfile);
table('Pr. profil — UDEN TdF 2026', result.summary.udenTdf2026.byProfile);
table(`Pr. profil — kun god form-dækning (cov3 ≥ ${r3(COVERAGE_MIN)} og covProfile ≥ ${r3(PROFILE_COVERAGE_MIN)})`, result.summary.godDaekning.byProfile);
table(`Pr. profil — god dækning, UDEN TdF 2026`, result.summary.godDaekning.udenTdf2026);
table('Pr. løb', result.summary.alle.byRace);
console.log('\n=== Regel-kr-kaptajntest (sum over etaper; klassement/trøjer/sen ankomst kun hvor felterne findes) ===');
console.table(Object.fromEntries(Object.entries(result.summary.alle.byRace).concat([['ALLE', result.summary.alle.byProfile.ALLE]]).map(([k, g]) => [k, { etaper: g.etaper, 'fladens kaptajn': g.capModel, 'etape-kaptajn (max expΔ)': g.capStage, 'stærkeste form': g.capForm, bagklogskab: g.capHindsight, 'etape/bagklog': r3(g.capStage / g.capHindsight), 'form/bagklog': r3(g.capForm / g.capHindsight) }])));
const cov = result.ruleKrCoverage;
console.log(`\nRegel-kr-dækning: ${cov.fuld} etaper med fuld regel-kr · ${cov.delvis} delvis · ${cov.etapedel} kun etapedelen (af ${main.length}).`);
if (ruleDiff.length) console.table(ruleDiff.map((d) => ({ løb: d.raceId, E: d.stageNo, dækning: d.daekning, dele: d.dele.join('+'), 'fladens kap.': `${d.fladensKaptajn.etapedel} → ${d.fladensKaptajn.regelKr}`, 'etape-kap.': `${d.etapeKaptajn.etapedel} → ${d.etapeKaptajn.regelKr}`, 'form-kap.': `${d.staerkesteForm.etapedel} → ${d.staerkesteForm.regelKr}`, bagklogskab: `${d.bagklogskab.etapedel} → ${d.bagklogskab.regelKr}` })));
if (ds.skipped.length) console.log(`Udeladt fra fixtures/pcs-history: ${ds.skipped.join(' | ')}`);
console.log('\n=== Kalibrering TdF 2026 (E1–18) ===');
console.table(result.calibrationTdf2026.variants.map((v) => ({ variant: v.variant, etaper: v.etaper, 'ρ': v.rho, '95%-int': v.rhoCi ? `${v.rhoCi[0]}..${v.rhoCi[1]}` : '–', top10: v.top10, vinderRang: v.medWinnerRank, kapKr: v.capModel, etapeKapKr: v.capStage })));
console.table(result.calibrationTdf2026.perStage);
console.log(parityDiffs.length ? `PARITET A ↔ npm run backtest: ${parityDiffs.length} etaper afviger:` : `PARITET A ↔ npm run backtest: alle ${parity.length} etaper identiske (ρ, n, top-10, vinderrang, kaptajn) ✓`);
if (parityDiffs.length) console.table(parityDiffs.map(({ N, rhoMulti, rhoBacktest, n, nBacktest, winnerRank, winnerRankBacktest }) => ({ N, rhoMulti, rhoBacktest, n, nBacktest, winnerRank, winnerRankBacktest })));
if (legacyUnmatched.length) console.log(`  forklaring: backtest.ts' navnematcher kan ikke koble ${[...new Set(legacyUnmatched.flatMap((x) => x.riders))].join(', ')} (E${legacyUnmatched.map((x) => x.N).join(', E')}) — koblingstabellen kan.`);
console.log(parityLegacyDiffs.length ? `PARITET (backtest.ts' koblingsudfald efterlignet): ${parityLegacyDiffs.length} etaper afviger ✗` : `PARITET (backtest.ts' koblingsudfald efterlignet): alle ${parityLegacy.length} etaper identiske ✓`);
if (parityLegacyDiffs.length) { console.table(parityLegacyDiffs); process.exitCode = 1; }
console.log('\n=== Regel-kr mod realiseret prisændring (TdF 2026, ét-etapes vinduer, variant B) ===');
console.table(krVsDelta);
if (WRITE) {
  mkdirSync(join(ROOT, 'artifacts'), { recursive: true });
  const file = join(ROOT, 'artifacts/backtest-multi.json');
  writeFileSync(file, JSON.stringify(result, null, 1) + '\n');
  console.log(`\ngemt: ${file}`);
}
console.log(`(${main.length} etaper i ${races.length} løb · ${((Date.now() - t0) / 1000).toFixed(1)} s)`);
