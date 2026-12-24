// src/engine/rules.ts
// OFFICIEL VÆRDIMOTOR (ruleset 117, docs/RULES.md) — regelkonstanter og
// placerings→kr-funktionerne. Flyttet 1:1 fra public/index.html (bølge 1:
// adfærdsbevarende — afvigelser fra RULES.md er bevidst IKKE rettet her, se
// TODO-markeringer og test/engine/rules.test.ts).
//
// Vækst = etapetabel + spurt-/bjergpoint(×3k) + GC-tabel + trøjer + holdbonus
// − sen ankomst (−3k/min, maks −90k). Facit-dekomponering bekræfter 1:1
// (Kooij E5: 200k + 60k hold + 70 pt×3k = +470k ✓ · Pogačar E4: ~GC 80k
// − ~15 min ≈ +34k ✓). Erstatter den empiriske eksponentialkurve fra
// Dauphiné (hvis bjerg-baseline −67,5k netop VAR sen ankomst-straffen).
import type { Profile } from './types';

export const PAY_STAGE = [200000, 150000, 130000, 120000, 110000, 100000, 95000, 90000, 85000, 80000, 70000, 55000, 40000, 30000, 15000];
// Spurt-/bjergpoint: 3.000 kr/pt. Finish-point efter TdF-skala pr. etapetype
// (flad 70/30/20…, punch 30/25/22…, bjerg/break/itt 20/17/15…). Mellemspurter
// og KOM-point undervejs er IKKE modelleret (typisk udbruddet, lille bias).
// RULES.md §Spurt-/bjergpoint: "NYT 2026: helt flade etaper giver 70 point ved
// målstregen" → sprint-vinderen = 70.
// TODO(RULES.md): placering 2–15 på flade etaper er UBEKRÆFTET for 2026 —
// reglerne nævner kun vinderens 70; resten står på den gamle skala (30/20/…).
export const PTS_FINISH: Record<string, number[]> = {
  sprint:      [70, 30, 20, 18, 16, 14, 12, 10, 8, 7, 6, 5, 4, 3, 2],
  punch:       [30, 25, 22, 19, 17, 15, 13, 11, 9, 7, 6, 5, 4, 3, 2],
  punch_steep: [30, 25, 22, 19, 17, 15, 13, 11, 9, 7, 6, 5, 4, 3, 2],
  mountain:    [20, 17, 15, 13, 11, 10, 9, 8, 7, 6, 5, 4, 3, 2, 1],
  break:       [20, 17, 15, 13, 11, 10, 9, 8, 7, 6, 5, 4, 3, 2, 1],
  itt:         [20, 17, 15, 13, 11, 10, 9, 8, 7, 6, 5, 4, 3, 2, 1],
};
export const PTS_KR = 3000;
// KOM-point UNDERVEJS på bjergdage (går overvejende til etapens top — de kører
// forrest over toppene). Kalibreret på E6-facit-residualer: Pogačar ~+170k,
// Vingegaard ~+45k u-forklaret af tabel+GC+trøjer+hold. n=1 → revideres løbende.
export const KOM_MTN = [150000, 45000, 24000];
// Felt-værdi (plads >15) = forventet sen ankomst-straf. Kalibreret på
// realiserede TdF-facit (median uden for top-15): E5 sprint 0 · E2 steep −33k
// · E4 break −36k · E3 bjerg −60k (p10 = −90k = reglernes loft, bekræftet).
export const FIELD_VALUE: Record<string, number> = { sprint: 0, punch: -15000, punch_steep: -30000, mountain: -60000, break: -35000, itt: -12000, ttt: 0 };
// Holdbonus: etapens hold 1/2/3 → 60/30/20k til ALLE holdets aktive ryttere.
// EV-kanal: hold 1/2/3 tælles direkte i MC-trækkene (de tre første FORSKELLIGE
// hold i mål) — se teamPlaceCounter i montecarlo.ts.
export const PAY_TEAM = [60000, 30000, 20000];
// OFFICIELLE regler (docs/RULES.md): DNF −50k, DNS −100k → blended hazard-straf
// (~50/50 i data). Værdiformlens −100k-spike var DNS-events.
export const PEN_DNF = 50000, PEN_DNS = 100000;
export const DNF_PEN = (PEN_DNF + PEN_DNS) / 2;
// UDGÅET rytter (holdet isOut) stiller ikke til start → DNS-straffen HVER etape
// (bekræftet i holdet-snapshots: udgåede falder præcis 100.000 pr. etape).
export const OUT_STAGE_EV = -PEN_DNS;
// Officielle TTT- og GC-tabeller (docs/RULES.md):
export const PAY_TTT = [200000, 150000, 100000, 50000, 25000];        // hold 1-5, ALLE ryttere
export const GC_DAILY = [100000, 90000, 80000, 70000, 60000, 50000, 40000, 30000, 20000, 10000];
export const YELLOW = 25000;                                          // + førertrøjen/dag
// Etapebonus (BANK): antal af DINE 8 i etapens top-15 → indskud (superlineær!)
export const ETAPEBONUS = [0, 4000, 8000, 15000, 35000, 65000, 120000, 220000, 400000];
// Trøje-indkomst (officielt: point 25k · bjerg 25k · ungdom 15k pr. dag; gul
// er i GC-kanalen). TODO(RULES.md §Trøjer): "Mest angrebsivrige 50.000" er
// ikke modelleret.
export const JERSEY_KR = { green: 25000, polka: 25000, white: 15000 };
// Transfer-regler (ruleset): gebyr 1 % af købsprisen, rente 0,5 %/etape.
export const RS = { transferFee: 0.01, interestRate: 0.005 };
export const DECAY = 0.85;

export function valueOfRank(rank: number, profile: Profile | string): number {
  // TTT (RULES.md §TTT): INGEN individuel etapeplacerings-tabel — betalingen er
  // holdplacering (PAY_TTT) + GC efter kryds-rækkefølgen (TTT-simuleringen).
  if (profile === 'ttt') return 0;
  const r = Math.round(rank);
  if (r >= 1 && r <= 15) return PAY_STAGE[r - 1] + PTS_KR * ((PTS_FINISH[profile] || PTS_FINISH.break)[r - 1] || 0)
    + (profile === 'mountain' && r <= 3 ? KOM_MTN[r - 1] : 0);
  return FIELD_VALUE[profile] ?? 0;
}

// Invers af den officielle tabel: dårligste plads hvis værdi stadig når målet.
// target ≤ felt-værdien → Infinity ("kan ikke tabe"); over vinder-værdien → 1.
// TTT: målet oversættes til HOLDplacering via PAY_TTT (1-5; >5 betaler 0).
export function rankForValue(target: number, profile: Profile | string): number {
  if (profile === 'ttt') {
    if (target <= 0) return Infinity;
    for (let r = PAY_TTT.length; r >= 1; r--) if (PAY_TTT[r - 1] >= target) return r;
    return 1;
  }
  if (target <= (FIELD_VALUE[profile] ?? 0)) return Infinity;
  for (let r = 15; r >= 1; r--) if (valueOfRank(r, profile) >= target) return r;
  return 1;
}
