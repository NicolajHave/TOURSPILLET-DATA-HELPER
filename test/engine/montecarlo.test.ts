// Monte Carlo-determinisme (fast seed) + bevarings-sanity på et syntetisk felt.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  mulberry32, MC, createContext, plMonteCarlo, mcEvByProfile, tttMonteCarlo, gcProbs,
  valueOfRank, FIELD_VALUE, PAY_TTT, GC_DAILY, YELLOW, computeBoard, prepareSnap,
  type FormSnapshot, type Row,
} from '../../src/engine';

function syntheticSnap(): FormSnapshot {
  const riders = Array.from({ length: 40 }, (_, i) => ({
    key: `rider${String.fromCharCode(97 + (i % 26))}${String.fromCharCode(97 + Math.floor(i / 26))} test`,
    name: `Test Rider${String.fromCharCode(97 + (i % 26))}${String.fromCharCode(97 + Math.floor(i / 26))}`,
    form: 1 + ((i * 37) % 17) / 4,
    fit: { sprint: ((i * 13) % 11) / 5, punch: ((i * 7) % 9) / 4, punch_steep: 0.5, break: ((i * 5) % 7) / 3, mountain: ((i * 11) % 13) / 4, itt: ((i * 3) % 5) / 2, ttt: 0 },
    n: 10,
  }));
  return prepareSnap({
    generatedAt: '2026-07-01', holdetSnapshotFile: null, races: ['test'], evBeta: 0.8, winProbGamma: 1.3,
    winProbGammaByProfile: { sprint: 1.5, mountain: 2.5, punch: 2.5, punch_steep: 2.5, break: 1, itt: 2 },
    dnfRateByProfile: { mountain: 0.034, sprint: 0.01 }, route: null, actualGc: null, riders,
  } as FormSnapshot);
}
function syntheticHoldet(snap: FormSnapshot) {
  const persons: Record<number, any> = {}, teams: Record<number, any> = {};
  for (let t = 0; t < 8; t++) teams[t] = { name: `Team ${t}` };
  const items = snap.riders.map((r, i) => {
    const [first, last] = r.name.split(' ');
    persons[i + 1] = { firstName: first, lastName: last };
    return { personId: i + 1, teamId: i % 8, price: 3000000 + 250000 * (i % 20), popularity: ((i * 17) % 50) / 100, isOut: false };
  });
  return { items, _embedded: { persons, teams } };
}
const rowsOf = (snap: FormSnapshot): Row[] => snap.riders.map((r, i) => ({
  name: r.name, personId: i + 1, team: `Team ${i % 8}`, own: ((i * 17) % 50) / 100, price: 3000000 + 250000 * (i % 20),
  strength: r.form + snap.evBeta * (r.fit.sprint || 0), hasForm: true, ex: false, form: r.form, fitObj: r.fit, spec: null,
}));

test('mulberry32: fast seed → fast sekvens i [0,1)', () => {
  const a = mulberry32(MC.seed), b = mulberry32(MC.seed);
  const xs = Array.from({ length: 1000 }, () => a());
  const ys = Array.from({ length: 1000 }, () => b());
  assert.deepEqual(xs, ys);
  assert.ok(xs.every((x) => x >= 0 && x < 1));
  assert.notDeepEqual(xs.slice(0, 5), Array.from({ length: 5 }, mulberry32(MC.seed + 1)));
  // regressions-anker: de første værdier for seed 42 må aldrig ændre sig stille
  const c = mulberry32(42);
  assert.deepEqual([c(), c(), c()], [0.6011037519201636, 0.44829055899754167, 0.8524657934904099]);
});

test('MC-parametre (samples/top/seed) er uændrede', () => {
  assert.deepEqual(MC, { samples: 3000, top: 15, seed: 42 });
});

test('plMonteCarlo er deterministisk (bit-identisk mellem kørsler)', () => {
  const snap = syntheticSnap();
  const run = () => { const rows = rowsOf(snap); const ctx = createContext(snap, rows); plMonteCarlo(ctx, rows, 'sprint'); return rows.map((r) => [r.evPlace, r.sigma, r.pWin, r.pTop15]); };
  assert.deepEqual(run(), run());
});

test('plMonteCarlo: bevaring — Σ evPlace = Σ tabelværdier + (n−15)·felt, Σ pWin = 1, Σ pTop15 = 15', () => {
  const snap = syntheticSnap();
  for (const profile of ['sprint', 'mountain', 'break']) {
    const rows = rowsOf(snap); const ctx = createContext(snap, rows);
    plMonteCarlo(ctx, rows, profile);
    let table = 0; for (let p = 1; p <= 15; p++) table += valueOfRank(p, profile);
    const expect = table + (rows.length - 15) * FIELD_VALUE[profile];
    const got = rows.reduce((s, r) => s + r.evPlace!, 0);
    assert.ok(Math.abs(got - expect) < 1e-6 * Math.abs(expect), `${profile}: ${got} vs ${expect}`);
    assert.ok(Math.abs(rows.reduce((s, r) => s + r.pWin!, 0) - 1) < 1e-12);
    assert.ok(Math.abs(rows.reduce((s, r) => s + r.pTop15!, 0) - 15) < 1e-9);
    assert.ok(rows.every((r) => r.sigma! >= 0));
  }
});

test('plMonteCarlo: stærkeste rytter har højest P(sejr) og E[værdi]', () => {
  const snap = syntheticSnap();
  const rows = rowsOf(snap); const ctx = createContext(snap, rows);
  rows[7].strength = 3 * Math.max(...rows.map((r) => r.strength)); // klar favorit
  plMonteCarlo(ctx, rows, 'sprint');
  const top = rows[7];
  assert.equal(rows.reduce((a, b) => (b.pWin! > a.pWin! ? b : a)), top);
  assert.equal(rows.reduce((a, b) => (b.evPlace! > a.evPlace! ? b : a)), top);
});

test('mcEvByProfile: deterministisk og cachet pr. profil i konteksten', () => {
  const snap = syntheticSnap();
  const r1 = rowsOf(snap), r2 = rowsOf(snap);
  const c1 = createContext(snap, r1), c2 = createContext(snap, r2);
  const m1 = mcEvByProfile(c1, 'mountain'), m2 = mcEvByProfile(c2, 'mountain');
  assert.deepEqual(r1.map((r) => m1.get(r)), r2.map((r) => m2.get(r)));
  assert.equal(mcEvByProfile(c1, 'mountain'), m1); // samme Map fra cachen
});

test('tttMonteCarlo: deterministisk; holdplacering betaler alle på holdet', () => {
  const snap = syntheticSnap();
  const run = () => { const rows = rowsOf(snap); const ctx = createContext(snap, rows); tttMonteCarlo(ctx, rows); return rows; };
  const a = run(), b = run();
  assert.deepEqual(a.map((r) => [r.evPlace, r.sigma, r.pWin]), b.map((r) => [r.evPlace, r.sigma, r.pWin]));
  // Σ evPlace = Σ_holdplads PAY_TTT·holdstørrelse (5 ud af 8 hold à 5) + GC-top-10
  const total = a.reduce((s, r) => s + r.evPlace!, 0);
  const expect = PAY_TTT.reduce((s, v) => s + v * 5, 0) + GC_DAILY.reduce((s, v) => s + v, 0) + YELLOW;
  assert.ok(Math.abs(total - expect) < 1e-6 * expect, `${total} vs ${expect}`);
  assert.ok(a.every((r) => r.pTop15 === 0));
});

test('gcProbs: deterministisk; Σ = GC-tabel + gul', () => {
  const snap = syntheticSnap();
  const rows = rowsOf(snap);
  const m = gcProbs(createContext(snap, rows));
  const m2 = gcProbs(createContext(snap, rows));
  assert.deepEqual(rows.map((r) => m.get(r)), rows.map((r) => m2.get(r)));
  const total = rows.reduce((s, r) => s + m.get(r)!, 0);
  const expect = GC_DAILY.reduce((s, v) => s + v, 0) + YELLOW;
  assert.ok(Math.abs(total - expect) < 1e-6 * expect);
});

test('computeBoard: hele boardet er deterministisk for alle profiler', () => {
  const snap = syntheticSnap(); const raw = syntheticHoldet(snap);
  for (const profile of ['sprint', 'punch', 'punch_steep', 'break', 'mountain', 'itt', 'ttt']) {
    const pick = () => { const b = computeBoard(snap, raw, { profile }); return { cap: b.captain?.name, rows: b.rows.map((r) => [r.name, r.ev, r.sigma, r.lev, r.gcDay, r.twp]) }; };
    assert.deepEqual(pick(), pick(), profile);
  }
});
