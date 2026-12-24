// src/engine/montecarlo.ts — Plackett-Luce Monte-Carlo (flyttet 1:1 fra fladen).
// Værdikurven er KONVEKS (exp-henfald), så E[værdi(plads)] ≠ værdi(E[plads]):
// deterministisk "plads 4 → værdi af plads 4" undervurderer ryttere med bred
// udfaldsfordeling. MC giver ærlige niveauer + σ (spredning) + P(sejr).
// Vægte = kalibreret styrke^γ — SAMME model som teamWinProb (γ MLE-fittet på
// etapevindere), IKKE forecasterens ukalibrerede wForm/wFit/wArch-defaults.
import type { EngineContext, Row } from './types';
import { MC, mulberry32, gammaFor } from './context';
import { FIELD_VALUE, valueOfRank, PAY_TTT, GC_DAILY, YELLOW } from './rules';
import { strengthOn, tttTeamStrength, TTT_SURVIVORS } from './strength';

/** Sætter evPlace/sigma/pWin/pTop15 på hver række (vægt = r.strength^γ). */
export function plMonteCarlo(ctx: EngineContext, rows: Row[], profile: string): void {
  const g = gammaFor(ctx, profile);
  const w = rows.map((r) => Math.pow(Math.max(0, r.strength), g));
  const n = rows.length, TOP = Math.min(MC.top, n);
  const vField = FIELD_VALUE[profile] ?? 0;
  const sum = new Array(n).fill(0), sumSq = new Array(n).fill(0), wins = new Array(n).fill(0), top15 = new Array(n).fill(0);
  const rng = mulberry32(MC.seed);
  const placed = new Array(n);
  for (let t = 0; t < MC.samples; t++) {
    placed.fill(false);
    let total = 0; for (let k = 0; k < n; k++) total += w[k];
    for (let pos = 1; pos <= TOP; pos++) {
      let r = rng() * total, chosen = -1;
      for (let k = 0; k < n; k++) { if (placed[k]) continue; r -= w[k]; if (r <= 0) { chosen = k; break; } }
      if (chosen < 0) for (let k = 0; k < n; k++) if (!placed[k]) { chosen = k; break; }
      placed[chosen] = true; total -= w[chosen];
      const v = valueOfRank(pos, profile);
      sum[chosen] += v; sumSq[chosen] += v * v;
      if (pos === 1) wins[chosen]++;
      if (pos <= 15) top15[chosen]++;   // → etapebonus-kanalen (BANK)
    }
    for (let k = 0; k < n; k++) if (!placed[k]) { sum[k] += vField; sumSq[k] += vField * vField; }
  }
  rows.forEach((r, i) => {
    const mean = sum[i] / MC.samples;
    r.evPlace = mean;
    r.sigma = Math.sqrt(Math.max(0, sumSq[i] / MC.samples - mean * mean));
    r.pWin = wins[i] / MC.samples;
    r.pTop15 = top15[i] / MC.samples;
  });
}

// TTT efter OFFICIELLE regler (docs/RULES.md): ingen individuel etapetabel —
// hold 1-5 betaler 200k/150k/100k/50k/25k til ALLE holdets ryttere. Tiden
// registreres på FØRSTE rytter fra hvert hold → GC efter etapen ordnes efter
// kryds-rækkefølgen (dyreste/lederen forrest pr. hold) → vinderholdet besætter
// GC 1-8 og høster sammenlagt-vækst 100k..30k (+25k gul til nr. 1) SAMME aften.
// MC over holdordenen (PL, tempo-motor^γ) fanger begge kanaler + σ.
export function tttMonteCarlo(ctx: EngineContext, rows: Row[]): void {
  const T = tttTeamStrength(ctx);
  const teams = [...T.strength.keys()];
  const g = gammaFor(ctx, 'ttt');
  const w = teams.map((t) => Math.pow(Math.max(0, T.strength.get(t)!), g));
  const members = T.sorted; // afslutter-orden (punch), delt med tttTeamStrength
  const sum = new Map<Row, number>(rows.map((r) => [r, 0])), sumSq = new Map<Row, number>(rows.map((r) => [r, 0]));
  const winT = new Map<string, number>(teams.map((t) => [t, 0]));
  const rng = mulberry32(MC.seed + 2);
  for (let s = 0; s < MC.samples; s++) {
    const placed = new Set<number>(); let total = w.reduce((a, b) => a + b, 0);
    const order: string[] = [];
    for (let pos = 0; pos < Math.min(5, teams.length); pos++) {
      let r = rng() * total, chosen = -1;
      for (let k = 0; k < teams.length; k++) { if (placed.has(k)) continue; r -= w[k]; if (r <= 0) { chosen = k; break; } }
      if (chosen < 0) for (let k = 0; k < teams.length; k++) if (!placed.has(k)) { chosen = k; break; }
      placed.add(chosen); total -= w[chosen]; order.push(teams[chosen]);
    }
    if (order.length) winT.set(order[0], winT.get(order[0])! + 1);
    const gain = new Map<Row, number>();
    order.forEach((t, p) => { for (const m of members.get(t)!) gain.set(m, (gain.get(m) || 0) + PAY_TTT[p]); });
    // GC-toppen: kun holdets ~4 overlevere tæller (motorerne taber 30-90 sek.)
    let gcRank = 1;
    outer: for (const t of order) {
      for (const m of members.get(t)!.slice(0, TTT_SURVIVORS)) {
        if (gcRank > 10) break outer;
        gain.set(m, (gain.get(m) || 0) + GC_DAILY[gcRank - 1] + (gcRank === 1 ? YELLOW : 0));
        gcRank++;
      }
    }
    for (const r of rows) { const v = gain.get(r) || 0; sum.set(r, sum.get(r)! + v); sumSq.set(r, sumSq.get(r)! + v * v); }
  }
  rows.forEach((r) => {
    const mean = sum.get(r)! / MC.samples;
    r.evPlace = mean;
    r.sigma = Math.sqrt(Math.max(0, sumSq.get(r)! / MC.samples - mean * mean));
    r.pWin = (winT.get(r.team) || 0) / MC.samples; // P(HOLDET vinder TTT)
    r.pTop15 = 0; // ingen individuel etapeplacering på TTT → ingen etapebonus
  });
}

// MC-forventet placeringsværdi pr. rytter for EN profil (Carapaz-fixet):
// den gamle deterministiske "rank = plads i styrkeorden → tabelopslag" faldt
// af klippen ved plads 15 — en rytter som model-#24 blev værdisat som ren
// gruppetto (−60k) selvom han har reel sandsynlighedsmasse i top-5/KOM.
// Derfor: "skift Carapaz → Kirsch kan ikke tabe"-absurditeten. Nu samme
// PL-MC som kandidat-tabellen (1500 samples, delt seed) → E[værdi] respekterer
// konveksiteten. Cache pr. profil; nulstilles ved Beregn (= ny kontekst).
export function mcEvByProfile(ctx: EngineContext, profile: string): Map<Row, number> {
  if (!ctx.profMc) ctx.profMc = new Map();
  if (ctx.profMc.has(profile)) return ctx.profMc.get(profile)!;
  const rows = ctx.field;
  const g = gammaFor(ctx, profile);
  const w = rows.map((r) => Math.pow(Math.max(0, strengthOn(ctx, r, profile)), g));
  const n = rows.length, TOP = Math.min(15, n), vField = FIELD_VALUE[profile] ?? 0;
  const S = 1500;
  const sum = new Float64Array(n);
  const rng = mulberry32(MC.seed + 7);
  const placed = new Array(n);
  for (let t = 0; t < S; t++) {
    placed.fill(false);
    let total = 0; for (let k = 0; k < n; k++) total += w[k];
    for (let pos = 1; pos <= TOP; pos++) {
      let x = rng() * total, ch = -1;
      for (let k = 0; k < n; k++) { if (placed[k]) continue; x -= w[k]; if (x <= 0) { ch = k; break; } }
      if (ch < 0) for (let k = 0; k < n; k++) if (!placed[k]) { ch = k; break; }
      placed[ch] = true; total -= w[ch];
      sum[ch] += valueOfRank(pos, profile);
    }
    for (let k = 0; k < n; k++) if (!placed[k]) sum[k] += vField;
  }
  const m = new Map<Row, number>(); rows.forEach((r, i) => m.set(r, sum[i] / S));
  ctx.profMc.set(profile, m);
  return m;
}
