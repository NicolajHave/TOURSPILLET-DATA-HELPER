// Regeltabellerne i src/engine/rules.ts mod docs/RULES.md (ruleset 117) +
// valueOfRank/rankForValue. Hvor motoren afviger fra RULES.md, dokumenterer
// testen NUVÆRENDE adfærd og er markeret TODO — rettes i næste bølge, hvor
// testen så skal vendes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  PAY_STAGE, PTS_FINISH, PTS_KR, KOM_MTN, FIELD_VALUE, PAY_TEAM, DNF_PEN, PEN_DNF, PEN_DNS, OUT_STAGE_EV, PAY_TTT,
  GC_DAILY, YELLOW, ETAPEBONUS, JERSEY_KR, RS, valueOfRank, rankForValue,
} from '../../src/engine';

const PROFILES = ['sprint', 'punch', 'punch_steep', 'mountain', 'break', 'itt', 'ttt'];
const STAGE_PROFILES = PROFILES.filter((p) => p !== 'ttt'); // profiler med individuel etapetabel

test('etapeplacering = RULES.md §Etapeplacering (1-15, 16+ = 0)', () => {
  assert.deepEqual(PAY_STAGE, [200000, 150000, 130000, 120000, 110000, 100000, 95000, 90000, 85000, 80000, 70000, 55000, 40000, 30000, 15000]);
});

test('etapebonus (bank) = RULES.md §Etapebonus — indeks = antal af mine 8 i top-15', () => {
  assert.deepEqual(ETAPEBONUS, [0, 4000, 8000, 15000, 35000, 65000, 120000, 220000, 400000]);
});

test('GC-tabel + førertrøje = RULES.md §Sammenlagt/§Trøjer', () => {
  assert.deepEqual(GC_DAILY, [100000, 90000, 80000, 70000, 60000, 50000, 40000, 30000, 20000, 10000]);
  assert.equal(YELLOW, 25000);
  assert.equal(GC_DAILY[0] + YELLOW, 125000); // "Gul fører = 125.000/dag"
});

test('trøjer: point 25k · bjerg 25k · ungdom 15k', () => {
  assert.deepEqual(JERSEY_KR, { green: 25000, polka: 25000, white: 15000 });
  // TODO(RULES.md §Trøjer): "Mest angrebsivrige 50.000" er IKKE modelleret.
  assert.equal('combative' in JERSEY_KR, false);
});

test('TTT-holdtabel og holdbonus = RULES.md §TTT/§Holdbonus', () => {
  assert.deepEqual(PAY_TTT, [200000, 150000, 100000, 50000, 25000]);
  assert.deepEqual(PAY_TEAM, [60000, 30000, 20000]);
});

test('spurt-/bjergpoint: 3.000 kr pr. point', () => {
  assert.equal(PTS_KR, 3000);
});

test('RULES.md §Spurt-/bjergpoint: flade etaper giver 70 point til vinderen ved målstregen', () => {
  assert.equal(PTS_FINISH.sprint[0], 70);
  assert.equal(valueOfRank(1, 'sprint'), 200000 + 70 * 3000);
  // TODO(RULES.md): plads 2–15 er ubekræftet for 2026 — den gamle skala står uændret.
  assert.deepEqual(PTS_FINISH.sprint.slice(1), [30, 20, 18, 16, 14, 12, 10, 8, 7, 6, 5, 4, 3, 2]);
});

test('DNF/DNS: blended straf 75k (RULES.md: DNF −50k, DNS −100k)', () => {
  assert.equal(PEN_DNF, 50000);
  assert.equal(PEN_DNS, 100000);
  assert.equal(DNF_PEN, (50000 + 100000) / 2);
  // udgået rytter stiller ikke til start → DNS-straf pr. etape (set i holdet-data: −100k/etape)
  assert.equal(OUT_STAGE_EV, -100000);
});

test('sen ankomst: felt-værdien (plads > 15) ligger inden for reglernes loft [−90k, 0]', () => {
  for (const p of PROFILES) {
    assert.ok(FIELD_VALUE[p] <= 0 && FIELD_VALUE[p] >= -90000, p);
  }
});

test('finans: transfergebyr 1 %, bankrente 0,5 % pr. runde', () => {
  assert.deepEqual(RS, { transferFee: 0.01, interestRate: 0.005 });
});

// ---------------- valueOfRank ----------------
const EXPECT: Record<string, { r1: number; r15: number; r16: number }> = {
  sprint:      { r1: 200000 + 3000 * 70, r15: 15000 + 3000 * 2, r16: 0 },
  punch:       { r1: 200000 + 3000 * 30, r15: 15000 + 3000 * 2, r16: -15000 },
  punch_steep: { r1: 200000 + 3000 * 30, r15: 15000 + 3000 * 2, r16: -30000 },
  mountain:    { r1: 200000 + 3000 * 20 + 150000, r15: 15000 + 3000 * 1, r16: -60000 },
  break:       { r1: 200000 + 3000 * 20, r15: 15000 + 3000 * 1, r16: -35000 },
  itt:         { r1: 200000 + 3000 * 20, r15: 15000 + 3000 * 1, r16: -12000 },
  // RULES.md §TTT: "Ingen individuel etapeplacerings-tabel på TTT" → 0 overalt
  // (betalingen er holdplacering + GC i TTT-simuleringen).
  ttt:         { r1: 0, r15: 0, r16: 0 },
};

for (const p of PROFILES) {
  test(`valueOfRank hjørner: ${p} (rang 1, 15, 16)`, () => {
    assert.equal(valueOfRank(1, p), EXPECT[p].r1);
    assert.equal(valueOfRank(15, p), EXPECT[p].r15);
    assert.equal(valueOfRank(16, p), EXPECT[p].r16);
    assert.equal(valueOfRank(999, p), FIELD_VALUE[p]);
    assert.equal(valueOfRank(0, p), FIELD_VALUE[p]); // rang < 1 = felt
  });
}

test('valueOfRank afrunder rangen (MC-/forventede pladser)', () => {
  assert.equal(valueOfRank(1.4, 'sprint'), valueOfRank(1, 'sprint'));
  assert.equal(valueOfRank(14.6, 'sprint'), valueOfRank(15, 'sprint'));
  assert.equal(valueOfRank(15.5, 'sprint'), FIELD_VALUE.sprint); // runder til 16
});

test('bjerg: KOM-undervejs-tillæg kun på plads 1-3 (kalibreret, ikke i RULES.md)', () => {
  assert.deepEqual(KOM_MTN, [150000, 45000, 24000]);
  assert.equal(valueOfRank(2, 'mountain'), 150000 + 3000 * 17 + 45000);
  assert.equal(valueOfRank(3, 'mountain'), 130000 + 3000 * 15 + 24000);
  assert.equal(valueOfRank(4, 'mountain'), 120000 + 3000 * 13);
});

test('ukendt profil → break-pointskala, felt 0', () => {
  assert.equal(valueOfRank(1, 'xyz'), 200000 + 3000 * 20);
  assert.equal(valueOfRank(16, 'xyz'), 0);
});

test('valueOfRank er strengt faldende over 1-15 for alle profiler (forudsætning for inversen)', () => {
  for (const p of STAGE_PROFILES) for (let r = 1; r < 15; r++) assert.ok(valueOfRank(r, p) > valueOfRank(r + 1, p), `${p} ${r}`);
});

// ---------------- rankForValue (invers) ----------------
for (const p of STAGE_PROFILES) {
  test(`rankForValue er invers af valueOfRank: ${p}`, () => {
    for (let r = 1; r <= 15; r++) assert.equal(rankForValue(valueOfRank(r, p), p), r);
    // mellem to pladser → dårligste plads der stadig når målet
    for (let r = 1; r < 15; r++) assert.equal(rankForValue(valueOfRank(r + 1, p) + 1, p), r);
    // over vinder-værdien → 1 (kan kun nås ved sejr — og ikke engang dét)
    assert.equal(rankForValue(valueOfRank(1, p) + 1, p), 1);
    // ≤ felt-værdi → "kan ikke tabe"
    assert.equal(rankForValue(FIELD_VALUE[p], p), Infinity);
    assert.equal(rankForValue(FIELD_VALUE[p] - 1, p), Infinity);
  });
}

test('rankForValue: mål lige over felt-værdi kræver top-15 (plads 15)', () => {
  assert.equal(rankForValue(FIELD_VALUE.mountain + 1, 'mountain'), 15);
  assert.equal(rankForValue(1, 'sprint'), 15);
});

test('TTT: ingen individuel etapepræmie; rankForValue oversætter til HOLDplacering (PAY_TTT)', () => {
  for (const r of [1, 2, 5, 15, 16]) assert.equal(valueOfRank(r, 'ttt'), 0);
  assert.equal(rankForValue(0, 'ttt'), Infinity);
  assert.equal(rankForValue(25000, 'ttt'), 5);
  assert.equal(rankForValue(100001, 'ttt'), 2);
  assert.equal(rankForValue(200000, 'ttt'), 1);
  assert.equal(rankForValue(250000, 'ttt'), 1);
});
