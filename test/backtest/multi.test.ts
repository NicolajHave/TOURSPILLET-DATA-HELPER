// Flerløbs-backtesten (src/backtest): no-lookahead-bevis + regel-kr, felt,
// form-historik og statistik.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadRiderMap } from '../../scripts/lib/riderMap';
import { loadRace } from '../../src/lib/raceData';
import { loadDataset, type Dataset, type StageData } from '../../src/backtest/dataset';
import { buildHistoryIndex, formAsOf } from '../../src/backtest/history';
import { predictStage, scoreStage, type PredictOptions } from '../../src/backtest/evaluate';
import { neutralField, startlist } from '../../src/backtest/field';
import { stageRuleKr } from '../../src/backtest/ruleKr';
import { spearman, bootstrapMeanCI, mean } from '../../src/backtest/stats';
import { groupStats, goodCoverage } from '../../src/backtest/aggregate';

(globalThis as any).__ENGINE_QUIET_FUZZY = true;
const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const map = loadRiderMap(ROOT, 'tour-de-france', 2026);
const DS = loadDataset(join(ROOT, 'fixtures/pcs'), join(ROOT, 'fixtures/riders'), map);
const IDX = buildHistoryIndex(DS);
const stageOf = (ds: Dataset, raceId: string, n: number) => ds.stages.find((s) => s.raceId === raceId && s.stageNo === n)!;

/** Forstyr ALT, der ligger på eller efter målet: etaper i samme løb med
 *  etapenummer ≥ N og alle etaper (alle løb) dateret ≥ målets dato får
 *  vendt placeringerne, vendt rækkefølgen, en rytter meldt DNF og samlet
 *  stilling vendt; rytterfil-rækker dateret ≥ datoen får ny placering. */
function perturbFrom(ds: Dataset, target: StageData): Dataset {
  const c: Dataset = structuredClone({ stages: ds.stages, riderFiles: ds.riderFiles }) as any;
  c.map = ds.map;
  for (const st of c.stages) {
    if (!((st.raceId === target.raceId && st.stageNo >= target.stageNo) || st.date >= target.date)) continue;
    const ranked = st.results.filter((r) => r.rank != null);
    const n = ranked.length;
    for (const r of ranked) r.rank = n + 1 - r.rank!;
    st.results.reverse();
    if (st.results.length > 3) { st.results[1].rank = null; st.results[1].status = 'DNF'; }
    if (st.raw && Array.isArray(st.raw.gc)) st.raw.gc = [...st.raw.gc].reverse().map((g: any, i: number) => ({ ...g, rank: i + 1 }));
  }
  for (const rf of c.riderFiles) for (const e of rf.entries) if (e.date >= target.date) e.rank = (e.rank % 7) + 1;
  return c;
}

const fingerprint = (p: ReturnType<typeof predictStage>) => ({
  asOf: p.form.asOf,
  captain: p.board.captain?.name ?? null,
  rows: p.board.rows.map((r) => [r.personId, Math.round(r.ev!), Math.round(r.evGrowth!), +r.strength.toFixed(6)]),
});

const CASES: Array<[string, number, PredictOptions]> = [
  ['tour-de-france-2025', 1, { field: 'neutral', actualGc: false }],   // koldstart (fangede rækkefølge-lækken)
  ['tour-de-france-2025', 12, { field: 'neutral', actualGc: false }],
  ['vuelta-a-espana-2025', 10, { field: 'neutral', actualGc: false }],
  ['dauphine-2026', 6, { field: 'neutral', actualGc: false }],
  ['tour-de-suisse-2026', 4, { field: 'neutral', actualGc: false }],
  ['tour-de-france-2026', 15, { field: 'neutral', actualGc: true }],   // faktisk GC fra E14
];

for (const [raceId, n, opts] of CASES) {
  test(`no-lookahead: ${raceId} E${n} — forstyrrede resultater fra E${n} og frem ændrer ikke forudsigelsen`, () => {
    const st = stageOf(DS, raceId, n);
    const base = predictStage(DS, IDX, st, opts);
    const ds2 = perturbFrom(DS, st);
    const st2 = stageOf(ds2, raceId, n);
    const pert = predictStage(ds2, buildHistoryIndex(ds2), st2, opts);
    assert.deepEqual(fingerprint(pert), fingerprint(base));
    // forstyrrelsen er reel: målingen (som læser resultatet) ændrer sig
    const s1 = scoreStage(st, base.board, base.identity.slugOfId, base.form);
    const s2 = scoreStage(st2, pert.board, pert.identity.slugOfId, pert.form);
    assert.notDeepEqual([s2.rho, s2.winner], [s1.rho, s1.winner]);
  });
}

test('no-lookahead: holdet-felt (TdF 2026 E9, snapshot after-8) — samme bevis', () => {
  const raw = JSON.parse(readFileSync(join(ROOT, 'fixtures/holdet/tour-de-france-2026-after-stage-8.json'), 'utf8'));
  const st = stageOf(DS, 'tour-de-france-2026', 9);
  const base = predictStage(DS, IDX, st, { field: 'holdet', holdetRaw: raw, actualGc: true });
  const ds2 = perturbFrom(DS, st);
  const pert = predictStage(ds2, buildHistoryIndex(ds2), stageOf(ds2, 'tour-de-france-2026', 9), { field: 'holdet', holdetRaw: raw, actualGc: true });
  assert.deepEqual(fingerprint(pert), fingerprint(base));
});

test('form-historik: kun resultater FØR cutoff; rytterfil og etapefil tælles én gang', () => {
  const st = stageOf(DS, 'tour-de-france-2026', 6);
  const id = (slug: string) => ({ personId: 1, key: slug, name: slug });
  const f = formAsOf(IDX, st.date, id);
  assert.ok(f.asOf! < st.date);
  for (const a of IDX.bySlug.values()) {
    const keys = a.filter((e) => e.stageKey).map((e) => `${e.slug}|${e.stageKey}`);
    assert.equal(new Set(keys).size, keys.length, 'dublet-etape i historikken');
  }
  // Pogačar: n = hans resultater dateret < E6
  const pog = IDX.bySlug.get('tadej-pogacar')!;
  assert.equal(f.nBySlug.get('tadej-pogacar'), pog.filter((e) => e.date < st.date).length);
  // koldstart: intet før TdF 2025 E1 på nær enkelte 2025-rækker i rytterfilerne
  const cold = formAsOf(IDX, stageOf(DS, 'tour-de-france-2025', 1).date, id);
  assert.ok(cold.riders.length < 20, `koldstart: ${cold.riders.length} ryttere med form`);
});

test('form-historik: PCS-ryttertyper kun fra rytterfiler hentet før cutoff', () => {
  const [slug, s] = [...IDX.specOf.entries()][0];
  const id = (x: string) => ({ personId: 1, key: x, name: x });
  const day = s.capturedAt.slice(0, 10);
  const before = formAsOf(IDX, day, id).bySlug.get(slug);
  const after = formAsOf(IDX, '2027-01-01', id).bySlug.get(slug);
  assert.equal(before?.spec, undefined);
  assert.ok(after?.spec);
  assert.ok(formAsOf(IDX, day, id, { specGuard: false }).bySlug.get(slug)?.spec);
});

test('historik-profil = loadRace (samme regel som buildWeb-formen)', () => {
  for (const [race, year] of [['tour-de-france', 2025], ['vuelta-a-espana', 2025], ['tour-de-france', 2026], ['dauphine', 2026], ['tour-de-suisse', 2026]] as const) {
    for (const rec of loadRace(join(ROOT, 'fixtures/pcs'), race, race, year, true)) {
      const st = stageOf(DS, `${race}-${year}`, rec.stageNo);
      assert.equal(st.histProfile, rec.profile, `${race}-${year} E${rec.stageNo}`);
      assert.equal(st.date, rec.date);
    }
  }
  assert.equal(stageOf(DS, 'tour-de-france-2026', 1).profile, 'ttt');
  assert.equal(stageOf(DS, 'tour-de-france-2026', 2).profile, 'punch_steep');
});

test('neutralt felt: startliste sorteret på slug (ikke resultatorden); udgåede på tidligere etaper fjernes', () => {
  const sl = startlist(DS, 'dauphine-2026');
  assert.deepEqual(sl.map((r) => r.slug), [...sl.map((r) => r.slug)].sort());
  const e7 = neutralField(DS, 'dauphine-2026', 7).map((r) => r.slug);
  const e1 = neutralField(DS, 'dauphine-2026', 1).map((r) => r.slug);
  assert.equal(e1.length, sl.length);
  for (const st of DS.stages.filter((s) => s.raceId === 'dauphine-2026' && s.stageNo < 7)) {
    for (const r of st.results) if (['DNF', 'DNS', 'OTL'].includes(r.status)) assert.ok(!e7.includes(r.slug), r.slug);
  }
  // etape 7's egne DNS'er er IKKE fjernet (dem kender man ikke morgenen før)
  const dns7 = stageOf(DS, 'dauphine-2026', 7).results.filter((r) => r.status === 'DNS').map((r) => r.slug);
  assert.ok(dns7.length > 0 && dns7.every((s) => e7.includes(s)));
});

test('regel-kr: placering + målpoint + holdbonus, udgået-straf, TTT-holdplads', () => {
  const sprint = { profile: 'sprint' as const, results: [
    { slug: 'a', name: 'A', team: 'X', rank: 1, status: 'OK' },
    { slug: 'b', name: 'B', team: 'X', rank: 2, status: 'OK' },
    { slug: 'c', name: 'C', team: 'Y', rank: 3, status: 'OK' },
    { slug: 'd', name: 'D', team: 'Z', rank: 16, status: 'OK' },
    { slug: 'e', name: 'E', team: 'W', rank: 17, status: 'OK' },
    { slug: 'f', name: 'F', team: 'X', rank: null, status: 'DNF' },
    { slug: 'g', name: 'G', team: 'Y', rank: null, status: 'DNS' },
  ] };
  const kr = stageRuleKr(sprint);
  assert.equal(kr.get('a')!.kr, 200000 + 70 * 3000 + 60000); // Kooij E5-dekomponeringen: 470k
  assert.equal(kr.get('b')!.kr, 150000 + 30 * 3000 + 60000);
  assert.equal(kr.get('c')!.kr, 130000 + 20 * 3000 + 30000);
  assert.equal(kr.get('d')!.kr, 20000);                       // hold 3 (Z), uden for top-15
  assert.equal(kr.get('e')!.kr, 0);
  assert.equal(kr.get('f')!.kr, -50000);                      // DNF får ikke holdbonus
  assert.equal(kr.get('g')!.kr, -100000);
  const ttt = stageRuleKr({ profile: 'ttt', results: [
    { slug: 'a', name: 'A', team: 'X', rank: 1, status: 'OK' }, { slug: 'b', name: 'B', team: 'Y', rank: 2, status: 'OK' },
    { slug: 'c', name: 'C', team: 'X', rank: 3, status: 'OK' }, { slug: 'd', name: 'D', team: 'Z', rank: 4, status: 'OK' },
  ] });
  assert.deepEqual(['a', 'b', 'c', 'd'].map((s) => ttt.get(s)!.kr), [200000, 150000, 200000, 100000]);
});

test('regel-kr på TdF 2026 E1 (TTT) = realiseret prisændring for vinderholdet', () => {
  const st = stageOf(DS, 'tour-de-france-2026', 1);
  const kr = stageRuleKr(st);
  assert.equal(kr.get('jonas-vingegaard')!.kr, 200000);
});

test('statistik: Spearman med midt-rang; bootstrap deterministisk og omkring gennemsnittet', () => {
  assert.equal(spearman([1, 2, 3, 4], [10, 20, 30, 40]), 1);
  assert.ok(Math.abs(spearman([1, 1, 2], [1, 2, 3]) - 0.866) < 1e-3);
  const xs = [0.1, 0.5, 0.3, 0.7, 0.4, 0.6];
  const a = bootstrapMeanCI(xs)!, b = bootstrapMeanCI(xs)!;
  assert.deepEqual(a, b);
  assert.ok(a[0] < mean(xs) && mean(xs) < a[1]);
  assert.equal(bootstrapMeanCI([0.5]), null);
});

test('aggregering: < 5 etaper = for få; dækningsfilter', () => {
  const st = stageOf(DS, 'tour-de-france-2025', 2);
  const p = predictStage(DS, IDX, st, { field: 'neutral', actualGc: false });
  const s = scoreStage(st, p.board, p.identity.slugOfId, p.form);
  assert.ok(s.cov3! < 0.1);          // TdF 2025 E2: næsten ingen har 3 resultater endnu
  assert.equal(goodCoverage(s), false);
  const g = groupStats([s, s, s]);
  assert.equal(g.forFaa, true);
  assert.equal(g.etaper, 3);
});
