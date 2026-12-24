// transferHorizons/expEtapebonus — gebyr-, rente- og diskonteringsmatematikken.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createContext, transferHorizons, evOnProfile, expEtapebonus, ETAPEBONUS, RS, DECAY, type FormSnapshot, type Row } from '../../src/engine';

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
    assert.equal(leg.evX, evOnProfile(ctx, X, leg.profile));
    gross += Math.pow(DECAY, i) * (leg.evY - leg.evX);
    const h = t.horizons[i];
    assert.equal(h.H, i + 1);
    assert.ok(Math.abs(h.netGain - (gross - t.fee + t.freedCash * RS.interestRate * (i + 1))) < 1e-6);
    assert.equal(h.flagged, Math.pow(DECAY, i) < 0.6);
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
