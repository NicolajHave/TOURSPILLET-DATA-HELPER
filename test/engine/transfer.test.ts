// transferHorizons/expEtapebonus — gebyr-, rente- og diskonteringsmatematikken.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createContext, transferHorizons, evOnProfile, growthOnProfile, expEtapebonus, ETAPEBONUS, RS, DECAY, type FormSnapshot, type Row } from '../../src/engine';

const snap = { evBeta: 0.8, winProbGamma: 1.3, winProbGammaByProfile: { sprint: 1.5, mountain: 2.5 }, riders: [] } as unknown as FormSnapshot;
const mk = (name: string, team: string, form: number, price: number, own: number): Row => ({
  name, personId: 0, team, own, price, strength: form, hasForm: true, ex: false, form, fitObj: { sprint: form / 2, mountain: 3 - form / 2 }, spec: null,
});
const field = Array.from({ length: 30 }, (_, i) => mk(`R${i}`, `T${i % 6}`, 0.5 + i / 10, 2_000_000 + i * 300_000, (i % 7) / 10));

test('transferHorizons: gebyr 1 % af Y, rente 0,5 %/etape på frigjort kontant, diskontering 0,85^i', () => {
  const ctx = createContext(snap, field);
  const X = field[25], Y = field[10];
  const profiles = ['sprint', 'mountain', 'sprint'];
  const t = transferHorizons(ctx, X, Y, profiles);
  assert.equal(t.fee, Math.round(Y.price * RS.transferFee));
  assert.equal(t.freedCash, X.price - Y.price);
  let gross = 0;
  t.legs.forEach((leg, i) => {
    assert.equal(leg.evX, growthOnProfile(ctx, X, leg.profile)); // etape-EV + GC/trøjer
    gross += Math.pow(DECAY, i) * (leg.evY - leg.evX);
    const h = t.horizons[i];
    assert.equal(h.H, i + 1);
    assert.ok(Math.abs(h.netGain - (gross - t.fee + t.freedCash * RS.interestRate * (i + 1))) < 1e-6);
    assert.equal(h.confidence, Math.pow(DECAY, i));
    assert.equal('flagged' in h, false); // "lav tillid"-flaget kunne aldrig udløses (0,85² > 0,6) → fjernet
  });
});

test('expEtapebonus: Poisson-binomial over P(top-15) → bank-tabellen', () => {
  const sq = (p: number) => Array.from({ length: 8 }, () => ({ pTop15: p }) as Row);
  assert.equal(expEtapebonus(sq(0)), 0);
  assert.equal(expEtapebonus(sq(1)), ETAPEBONUS[8]);
  // én sikker + resten 0 → præcis 1 i top-15
  assert.equal(expEtapebonus([{ pTop15: 1 } as Row, ...sq(0).slice(1)]), ETAPEBONUS[1]);
  // p = 0,5 for alle: E = Σ C(8,k)/256 · bonus[k]
  const C = [1, 8, 28, 56, 70, 56, 28, 8, 1];
  const e = C.reduce((s, c, k) => s + (c / 256) * ETAPEBONUS[k], 0);
  assert.ok(Math.abs(expEtapebonus(sq(0.5)) - e) < 1e-9);
});

// ---------------- rådgiver: GC- og trøjeindkomst pr. ben ----------------
import { computeBoard, adviseCore, gcDayOf, dnfFor } from '../../src/engine';
import { syntheticSnap, syntheticHoldet } from '../helpers/synthetic';

function gcLeaderSetup() {
  const base = syntheticSnap();
  // GC-lederen = feltets bedste klatrer; dyr (15 mio) som Pogačar-typen
  const leaderIdx = base.riders.reduce((bi, r, i, a) => (r.form + 0.8 * r.fit.mountain > a[bi].form + 0.8 * a[bi].fit.mountain ? i : bi), 0);
  const leader = base.riders[leaderIdx];
  const snap = syntheticSnap({ actualGc: [{ rank: 1, name: leader.name }, { rank: 2, name: base.riders[(leaderIdx + 1) % 40].name }] });
  const raw = syntheticHoldet(snap);
  raw.items[leaderIdx].price = 15_000_000;
  const board = computeBoard(snap, raw, { profile: 'sprint' });
  const L = board.rows.find((r) => r.name === leader.name)!;
  // resten af holdet: 7 ryttere fra andre hold end lederens, max 2 pr. hold
  const cnt = new Map<string, number>([[L.team, 1]]);
  const squad = [L];
  for (const r of board.rows) {
    if (squad.length === 8) break;
    if (r === L || (cnt.get(r.team) || 0) >= 2) continue;
    cnt.set(r.team, (cnt.get(r.team) || 0) + 1); squad.push(r);
  }
  return { board, L, squad };
}

test('rådgiver: sælg GC-lederen over sprint–sprint–udbrud er IKKE bedste skifte (GC-indkomst tæller pr. ben)', () => {
  const { board, L, squad } = gcLeaderSetup();
  assert.ok(gcDayOf(board.ctx, L) >= 125000);
  const { top } = adviseCore(board.ctx, squad, 2_000_000, ['sprint', 'sprint', 'break']);
  assert.ok(top.length > 0);
  assert.notEqual(top[0].X, L, `bedste skifte sælger GC-lederen: ${top[0].X.name} → ${top[0].Y.name} (+${Math.round(top[0].best.netGain)})`);
  // og ethvert salg af lederen bærer hans tabte GC-indkomst i benene
  const t = transferHorizons(board.ctx, L, top[0].Y, ['sprint', 'sprint', 'break']);
  for (const leg of t.legs) {
    const gc = gcDayOf(board.ctx, L);
    assert.ok(Math.abs(leg.evX - (evOnProfile(board.ctx, L, leg.profile) + (1 - dnfFor(board.ctx, leg.profile)) * gc)) < 1e-6);
  }
});
