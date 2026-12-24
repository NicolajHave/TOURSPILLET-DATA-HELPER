// src/engine/montecarlo.ts — Plackett-Luce Monte-Carlo.
// Værdikurven er KONVEKS (exp-henfald), så E[værdi(plads)] ≠ værdi(E[plads]):
// deterministisk "plads 4 → værdi af plads 4" undervurderer ryttere med bred
// udfaldsfordeling. MC giver ærlige niveauer + σ (spredning) + P(sejr).
// Vægte = kalibreret styrke^γ (γ MLE-fittet på etapevindere), IKKE
// forecasterens ukalibrerede wForm/wFit/wArch-defaults.
//
// ÉN FÆLLES SIMULERING (bølge 2): tabel, rådgiver/udsyn og turneringstjek
// brugte hver sin MC (3000 træk seed 42 / 1500 træk seed+7 / egne træk), så
// samme rytter kunne afvige op til ~7.000 kr mellem flader. Nu er der én
// simulering pr. (profil, finale) i konteksten (stageSim), med fælles
// tilfældige tal (samme seed for alle profiler) og flere træk. Trækkene
// gemmes, så turneringstjekket genbruger PRÆCIS de samme udfald.
// ⚑-udelukkede ryttere har vægt 0 (ingen sandsynlighedsmasse).
import type { EngineContext, Row } from './types';
import { MC, mulberry32, gammaFor } from './context';
import { FIELD_VALUE, valueOfRank, PAY_TTT, PAY_TEAM, GC_DAILY, YELLOW } from './rules';
import { stageStrengths, tttTeamStrength, TTT_SURVIVORS } from './strength';

/** Simuleringsparametre. 10.000 træk: ±~1.500 kr MC-støj på en topfavorit
 *  (σ≈150k/√10⁴), og første beregning i siden holdes under ~300 ms. */
export const SIM = { samples: 10000, top: MC.top, seed: MC.seed };

// HOLDBONUS (RULES.md §Holdbonus): hold 1/2/3 på etapen → 60/30/20k til ALLE
// holdets aktive ryttere. Revisionens datagennemgang: i praksis = de tre første
// FORSKELLIGE hold i mål. Tælles derfor direkte i hvert MC-træk: første, anden
// og tredje forskellige hold i den trukne rækkefølge.
export interface TeamPlaces { /** E[holdbonus] i kr pr. hold */ bonus: Map<string, number>; /** P(hold = etapens hold 1) */ p1: Map<string, number>; }
/** Tæller-objekt: kald pick(team) i placeringsorden pr. træk, end() efter hvert træk. */
export function teamPlaceCounter() {
  const c = new Map<string, number[]>();
  let t1: string | null = null, t2: string | null = null, k = 0;
  return {
    pick(team: string) {
      if (k >= 3 || team === t1 || team === t2) return;
      if (!c.has(team)) c.set(team, [0, 0, 0]);
      c.get(team)![k]++;
      if (k === 0) t1 = team; else if (k === 1) t2 = team;
      k++;
    },
    end() { t1 = null; t2 = null; k = 0; },
    result(S: number): TeamPlaces {
      const bonus = new Map<string, number>(), p1 = new Map<string, number>();
      for (const [t, v] of c) { bonus.set(t, (v[0] * PAY_TEAM[0] + v[1] * PAY_TEAM[1] + v[2] * PAY_TEAM[2]) / S); p1.set(t, v[0] / S); }
      return { bonus, p1 };
    },
  };
}

/** Én simulering af en etape. Normale etaper: draws[s·top + pos−1] = feltindeks
 *  på plads pos i træk s. TTT: draws[s·5 + p] = holdindeks (i teams) på holdplads p+1. */
export interface StageSim {
  profile: string;
  finale: string;
  S: number;
  top: number;
  rows: Row[];                 // feltet i simuleringens indeksorden
  index: Map<Row, number>;
  strength: Map<Row, number>;  // styrke før ⚑ (vises i tabellen)
  draws: Int32Array;
  evPlace: Float64Array;       // E[placerings-/TTT-værdi]
  sigma: Float64Array;
  pWin: Float64Array;          // TTT: P(rytterens hold vinder)
  pTop15: Float64Array;
  team: TeamPlaces;            // holdbonus-fordelingen (TTT: tom)
  ttt?: { teams: string[]; members: Map<string, Row[]> };
}

const simKey = (profile: string, finale: string) => profile + '|' + (profile === 'sprint' ? finale : 'boulevard');

/** Den fælles simulering for (profil, finale) — cachet i konteksten. */
export function stageSim(ctx: EngineContext, profile: string, finale = 'boulevard'): StageSim {
  if (!ctx.simCache) ctx.simCache = new Map();
  const key = simKey(profile, finale);
  const hit = ctx.simCache.get(key);
  if (hit) return hit;
  const sim = profile === 'ttt' ? simTtt(ctx) : simPl(ctx, profile, profile === 'sprint' ? finale : 'boulevard');
  ctx.simCache.set(key, sim);
  return sim;
}

function simPl(ctx: EngineContext, profile: string, finale: string): StageSim {
  const rows = [...ctx.field], n = rows.length;
  const strength = stageStrengths(ctx, profile, finale);
  const g = gammaFor(ctx, profile);
  const w = new Float64Array(n);
  rows.forEach((r, i) => { w[i] = r.ex ? 0 : Math.pow(Math.max(0, strength.get(r)!), g); });
  const S = SIM.samples, TOP = Math.min(SIM.top, n), vField = FIELD_VALUE[profile] ?? 0;
  const vals = Array.from({ length: TOP }, (_, p) => valueOfRank(p + 1, profile));
  const draws = new Int32Array(S * TOP);
  const placedV = new Float64Array(n), placedSq = new Float64Array(n), wins = new Float64Array(n), top15 = new Float64Array(n), inTop = new Float64Array(n);
  const placed = new Uint8Array(n);
  const rng = mulberry32(SIM.seed);
  const tc = teamPlaceCounter();
  let wTot = 0; for (let k = 0; k < n; k++) wTot += w[k];
  for (let t = 0; t < S; t++) {
    placed.fill(0);
    let total = wTot;
    for (let pos = 1; pos <= TOP; pos++) {
      let x = rng() * total, ch = -1;
      for (let k = 0; k < n; k++) { if (placed[k]) continue; x -= w[k]; if (x <= 0 && w[k] > 0) { ch = k; break; } }
      // flydetals-rest eller kun vægt-0 tilbage: første uplacerede med vægt, ellers første uplacerede
      if (ch < 0) for (let k = n - 1; k >= 0; k--) if (!placed[k] && w[k] > 0) { ch = k; break; }
      if (ch < 0) for (let k = 0; k < n; k++) if (!placed[k]) { ch = k; break; }
      placed[ch] = 1; total -= w[ch];
      draws[t * TOP + pos - 1] = ch;
      const v = vals[pos - 1];
      placedV[ch] += v; placedSq[ch] += v * v; inTop[ch]++;
      if (pos === 1) wins[ch]++;
      if (pos <= 15) top15[ch]++;   // → etapebonus-kanalen (BANK)
      tc.pick(rows[ch].team);
    }
    tc.end();
  }
  const evPlace = new Float64Array(n), sigma = new Float64Array(n), pWin = new Float64Array(n), pTop15 = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const out = S - inTop[i]; // træk uden for top-TOP → felt-værdi (sen ankomst)
    const sum = placedV[i] + out * vField, sq = placedSq[i] + out * vField * vField;
    const mean = sum / S;
    evPlace[i] = mean;
    sigma[i] = Math.sqrt(Math.max(0, sq / S - mean * mean));
    pWin[i] = wins[i] / S;
    pTop15[i] = top15[i] / S;
  }
  return { profile, finale, S, top: TOP, rows, index: new Map(rows.map((r, i) => [r, i])), strength, draws, evPlace, sigma, pWin, pTop15, team: tc.result(S) };
}

// TTT efter OFFICIELLE regler (docs/RULES.md): ingen individuel etapetabel —
// hold 1-5 betaler 200k/150k/100k/50k/25k til ALLE holdets ryttere. Tiden
// registreres på FØRSTE rytter fra hvert hold → GC efter etapen ordnes efter
// kryds-rækkefølgen (afslutteren forrest pr. hold) → vinderholdet besætter
// GC-toppen og høster sammenlagt-vækst SAMME aften. MC over holdordenen
// (PL, tempo-motor^γ) fanger begge kanaler + σ.
function simTtt(ctx: EngineContext): StageSim {
  const rows = [...ctx.field], n = rows.length;
  const index = new Map(rows.map((r, i) => [r, i]));
  const T = tttTeamStrength(ctx);
  const teams = [...T.strength.keys()];
  const g = gammaFor(ctx, 'ttt');
  const w = teams.map((t) => Math.pow(Math.max(0, T.strength.get(t)!), g));
  const members = T.sorted; // afslutter-orden (punch), uden ⚑-ryttere
  const S = SIM.samples, NP = Math.min(5, teams.length);
  const draws = new Int32Array(S * NP);
  const sum = new Float64Array(n), sumSq = new Float64Array(n), gain = new Float64Array(n);
  const winT = new Map<string, number>(teams.map((t) => [t, 0]));
  const rng = mulberry32(SIM.seed + 2);
  const placed = new Uint8Array(teams.length);
  const touched: number[] = [];
  for (let s = 0; s < S; s++) {
    placed.fill(0); let total = w.reduce((a, b) => a + b, 0);
    for (let p = 0; p < NP; p++) {
      let x = rng() * total, ch = -1;
      for (let k = 0; k < teams.length; k++) { if (placed[k]) continue; x -= w[k]; if (x <= 0) { ch = k; break; } }
      if (ch < 0) for (let k = 0; k < teams.length; k++) if (!placed[k]) { ch = k; break; }
      placed[ch] = 1; total -= w[ch]; draws[s * NP + p] = ch;
    }
    if (NP) winT.set(teams[draws[s * NP]], winT.get(teams[draws[s * NP]])! + 1);
    tttGain(draws, s, NP, teams, members, index, gain, touched);
    for (const i of touched) { sum[i] += gain[i]; sumSq[i] += gain[i] * gain[i]; gain[i] = 0; }
    touched.length = 0;
  }
  const evPlace = new Float64Array(n), sigma = new Float64Array(n), pWin = new Float64Array(n), pTop15 = new Float64Array(n);
  rows.forEach((r, i) => {
    const mean = sum[i] / S;
    evPlace[i] = mean;
    sigma[i] = Math.sqrt(Math.max(0, sumSq[i] / S - mean * mean));
    pWin[i] = r.ex ? 0 : (winT.get(r.team) || 0) / S; // P(HOLDET vinder TTT)
    pTop15[i] = 0; // ingen individuel etapeplacering på TTT → ingen etapebonus
  });
  const strength = new Map(rows.map((r) => [r, r.strength]));
  return { profile: 'ttt', finale: 'boulevard', S, top: NP, rows, index, strength, draws, evPlace, sigma, pWin, pTop15, team: { bonus: new Map(), p1: new Map() }, ttt: { teams, members } };
}

/** TTT-gevinst i træk s: holdplads → PAY_TTT til alle; GC-toppen = holdenes
 *  ~4 overlevere i kryds-rækkefølge (motorerne taber 30-90 sek.). */
export function tttGain(draws: Int32Array, s: number, NP: number, teams: string[], members: Map<string, Row[]>, index: Map<Row, number>, gain: Float64Array, touched: number[]): void {
  for (let p = 0; p < NP; p++) {
    for (const m of members.get(teams[draws[s * NP + p]])!) { const i = index.get(m)!; if (gain[i] === 0) touched.push(i); gain[i] += PAY_TTT[p]; }
  }
  let gcRank = 1;
  outer: for (let p = 0; p < NP; p++) {
    for (const m of members.get(teams[draws[s * NP + p]])!.slice(0, TTT_SURVIVORS)) {
      if (gcRank > 10) break outer;
      const i = index.get(m)!; if (gain[i] === 0) touched.push(i);
      gain[i] += GC_DAILY[gcRank - 1] + (gcRank === 1 ? YELLOW : 0);
      gcRank++;
    }
  }
}

/** E[holdbonus] (hold 1/2/3 fra den fælles simulering) for et hold på en profil. */
export function teamBonusOn(ctx: EngineContext, team: string, profile: string, finale = 'boulevard'): number {
  if (profile === 'ttt') return 0; // TTT: holdkanalen ER payouten (PAY_TTT)
  return stageSim(ctx, profile, finale).team.bonus.get(team) || 0;
}
