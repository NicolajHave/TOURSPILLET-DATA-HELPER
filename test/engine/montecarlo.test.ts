// Monte Carlo-determinisme (fast seed) + bevarings-sanity på et syntetisk felt.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  mulberry32, MC, SIM, createContext, stageSim, gcProbs,
  valueOfRank, FIELD_VALUE, PAY_TTT, GC_DAILY, YELLOW, computeBoard,
} from '../../src/engine';
import { syntheticSnap, syntheticHoldet, rowsOf } from '../helpers/synthetic';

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

test('MC-parametre: gc-MC uændret (3000/15/42); fælles etape-simulering 10.000 træk, samme seed', () => {
  assert.deepEqual(MC, { samples: 3000, top: 15, seed: 42 });
  assert.deepEqual(SIM, { samples: 10000, top: 15, seed: 42 });
});

const simOf = (profile: string, finale = 'boulevard') => { const snap = syntheticSnap(); const rows = rowsOf(snap); const ctx = createContext(snap, rows); return { ctx, rows, sim: stageSim(ctx, profile, finale) }; };

test('stageSim er deterministisk (bit-identisk mellem kørsler) og cachet pr. (profil, finale)', () => {
  const a = simOf('sprint'), b = simOf('sprint');
  assert.deepEqual([...a.sim.evPlace], [...b.sim.evPlace]);
  assert.deepEqual([...a.sim.draws], [...b.sim.draws]);
  assert.equal(stageSim(a.ctx, 'sprint'), a.sim);
  assert.notEqual(stageSim(a.ctx, 'sprint', 'teknisk'), a.sim);
  assert.equal(stageSim(a.ctx, 'mountain', 'teknisk'), stageSim(a.ctx, 'mountain')); // finale kun på sprint
});

test('stageSim: bevaring — Σ evPlace = Σ tabelværdier + (n−15)·felt, Σ pWin = 1, Σ pTop15 = 15', () => {
  for (const profile of ['sprint', 'mountain', 'break']) {
    const { sim, rows } = simOf(profile);
    let table = 0; for (let p = 1; p <= 15; p++) table += valueOfRank(p, profile);
    const expect = table + (rows.length - 15) * FIELD_VALUE[profile];
    const got = sim.evPlace.reduce((s, v) => s + v, 0);
    assert.ok(Math.abs(got - expect) < 1e-6 * Math.abs(expect), `${profile}: ${got} vs ${expect}`);
    assert.ok(Math.abs(sim.pWin.reduce((s, v) => s + v, 0) - 1) < 1e-12);
    assert.ok(Math.abs(sim.pTop15.reduce((s, v) => s + v, 0) - 15) < 1e-9);
    assert.ok(sim.sigma.every((v) => v >= 0));
  }
});

test('stageSim: stærkeste rytter har højest P(sejr) og E[værdi]', () => {
  const snap = syntheticSnap();
  snap.riders[7].form = 30; // klar favorit
  const rows = rowsOf(snap); const ctx = createContext(snap, rows);
  const sim = stageSim(ctx, 'sprint');
  const i = sim.index.get(rows[7])!;
  assert.equal(sim.pWin.indexOf(Math.max(...sim.pWin)), i);
  assert.equal(sim.evPlace.indexOf(Math.max(...sim.evPlace)), i);
});

test('stageSim: ⚑-udelukket rytter tager ingen sandsynlighedsmasse', () => {
  const snap = syntheticSnap(); const rows = rowsOf(snap);
  const fav = rows.reduce((a, b) => (b.strength > a.strength ? b : a));
  fav.ex = true;
  const ctx = createContext(snap, rows);
  const sim = stageSim(ctx, 'sprint');
  const i = sim.index.get(fav)!;
  assert.equal(sim.pWin[i], 0); assert.equal(sim.pTop15[i], 0);
  assert.equal(sim.evPlace[i], FIELD_VALUE.sprint);
  assert.ok(![...sim.draws].includes(i));
});

test('TTT-simulering: deterministisk; holdplacering betaler alle på holdet', () => {
  const a = simOf('ttt'), b = simOf('ttt');
  assert.deepEqual([...a.sim.evPlace, ...a.sim.sigma, ...a.sim.pWin], [...b.sim.evPlace, ...b.sim.sigma, ...b.sim.pWin]);
  // Σ evPlace = Σ_holdplads PAY_TTT·holdstørrelse (5 ud af 8 hold à 5) + GC-top-10
  const total = a.sim.evPlace.reduce((s, v) => s + v, 0);
  const expect = PAY_TTT.reduce((s, v) => s + v * 5, 0) + GC_DAILY.reduce((s, v) => s + v, 0) + YELLOW;
  assert.ok(Math.abs(total - expect) < 1e-6 * expect, `${total} vs ${expect}`);
  assert.ok(a.sim.pTop15.every((v) => v === 0));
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

// ---------------- holdbonus: hold 1/2/3 talt i trækkene ----------------
import { teamPlaceCounter, teamBonusOn, PAY_TEAM } from '../../src/engine';

test('teamPlaceCounter: første, anden og tredje FORSKELLIGE hold i rækkefølgen', () => {
  const tc = teamPlaceCounter();
  for (const t of ['A', 'A', 'B', 'A', 'C', 'D']) tc.pick(t);
  tc.end();
  for (const t of ['B', 'C', 'C', 'B', 'A']) tc.pick(t);
  tc.end();
  const r = tc.result(2);
  assert.equal(r.bonus.get('A'), (PAY_TEAM[0] + PAY_TEAM[2]) / 2);
  assert.equal(r.bonus.get('B'), (PAY_TEAM[1] + PAY_TEAM[0]) / 2);
  assert.equal(r.bonus.get('C'), (PAY_TEAM[2] + PAY_TEAM[1]) / 2);
  assert.equal(r.bonus.get('D'), undefined);
  assert.equal(r.p1.get('A'), 0.5);
});

test('holdbonus: Σ_hold E[bonus] = 60k+30k+20k pr. etape; board, rådgiver og turnering bruger samme kanal', () => {
  const snap = syntheticSnap(); const raw = syntheticHoldet(snap);
  for (const profile of ['sprint', 'mountain', 'break']) {
    const b = computeBoard(snap, raw, { profile });
    const teams = [...new Set(b.rows.map((r) => r.team))];
    const tot = teams.reduce((s, t) => s + b.rows.find((r) => r.team === t)!.teamBonus!, 0);
    assert.ok(Math.abs(tot - (PAY_TEAM[0] + PAY_TEAM[1] + PAY_TEAM[2])) < 1e-6, `${profile}: ${tot}`);
    // rådgiver-kanalen summerer også til 110k
    const adv = teams.reduce((s, t) => s + teamBonusOn(b.ctx, t, profile), 0);
    assert.ok(Math.abs(adv - 110000) < 1e-6);
  }
  const t = computeBoard(snap, raw, { profile: 'ttt' });
  assert.ok(t.rows.every((r) => r.teamBonus === 0)); // TTT: ingen holdbonus oven i PAY_TTT
});
