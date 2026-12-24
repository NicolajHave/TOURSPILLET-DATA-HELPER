// src/engine/tournament.ts — 🏆 TURNERINGS-SIM: mit hold vs feltet (flyttet 1:1).
// Målet er #1 af 30.000 — det afgøres af FORDELINGEN af HELE mit holds udbytte
// relativt til feltets, ikke af summen af per-rytter-EV'er. Vi simulerer etapen
// (samme PL-kerne) og udregner pr. udfald mit holds total (placeringsværdi +
// vinderholds-bonus + GC/dag + kaptajn×2 + etapebonus) mod OPP_N modstander-
// hold trukket ∝ de ÆGTE ejerandele (chalk-feltet, kaptajn = mest ejede).
// KORRELATION kommer gratis: holdkammerater scorer i SAMME udfald — stacking
// øger varians (turnerings-upside), hvilket per-rytter-EV aldrig kunne se.
// Ærlige begrænsninger (vises i UI): modstandere er ejerskabs-vægtede træk
// (ikke rigtige holdkombinationer m. budget/max-2-regler); DNF ikke i sim;
// holdbonus kun vinderholdet (60k, empirisk bekræftet); GC/dag som konstant.
import type { EngineContext, Row } from './types';
import { MC, mulberry32, gammaFor } from './context';
import { FIELD_VALUE, valueOfRank, PAY_TEAM, PAY_TTT, GC_DAILY, YELLOW, ETAPEBONUS } from './rules';
import { tttTeamStrength, TTT_SURVIVORS } from './strength';
import { gcDayOf } from './gc';

export const OPP_N = 200, TSAMPLES = 1500;

export interface CaptainStat { name: string; isChosen: boolean; pct: number; top10: number; bot25: number; ev: number; }
export interface TournamentResult { profile: string; my: Row[]; myCap: Row; oppEv: number; captains: CaptainStat[]; }

/** @param profile den profil der står i etapeprofil-vælgeren NÅR tjekket køres. */
export function tournamentSim(ctx: EngineContext, profile: string, myNames: string[], myCapName: string): TournamentResult | { error: string } | null {
  const rows = ctx.field;
  const ttt = profile === 'ttt';
  rows.forEach((r, i) => { r._ti = i; });
  const n = rows.length;
  const my = myNames.map((nm) => rows.find((r) => r.name === nm)).filter(Boolean) as Row[];
  const myCap = rows.find((r) => r.name === myCapName) || my[0];
  if (my.length !== 8 || !myCap) return null;

  // modstander-hold: vægtet uden tilbagelægning ∝ ejerskab (chalk-feltet)
  const pool = rows.filter((r) => r.own > 0);
  if (pool.length < 30) return { error: `kun ${pool.length} ryttere med ejerskab — snapshot uden ejerandele?` };
  const rng = mulberry32(MC.seed + 3);
  const opps: Array<{ squad: Row[]; cap: Row }> = [];
  for (let k = 0; k < OPP_N; k++) {
    const idx = new Set<number>(); const squad: Row[] = [];
    for (let p = 0; p < 8; p++) {
      let tot = 0; for (let i = 0; i < pool.length; i++) if (!idx.has(i)) tot += pool[i].own;
      let x = rng() * tot, ch = -1;
      for (let i = 0; i < pool.length; i++) { if (idx.has(i)) continue; x -= pool[i].own; if (x <= 0) { ch = i; break; } }
      if (ch < 0) for (let i = 0; i < pool.length; i++) if (!idx.has(i)) { ch = i; break; }
      idx.add(ch); squad.push(pool[ch]);
    }
    opps.push({ squad, cap: squad.reduce((a, b) => (b.own > a.own ? b : a), squad[0]) });
  }

  // GC/dag som konstant pr. hold (kaptajnens tæller dobbelt); ikke på ttt
  // (dér ER GC-væksten i selve samplen via kryds-rækkefølgen).
  const gcConst = (sq: Row[], cap: Row) => ttt ? 0 : sq.reduce((s, r) => s + gcDayOf(ctx, r), 0) + gcDayOf(ctx, cap);

  // per-sample delta-generator
  const delta = new Float64Array(n); const top15 = new Uint8Array(n);
  let drawSample: () => void;
  if (ttt) {
    const T = tttTeamStrength(ctx); const teams = [...T.strength.keys()];
    const gT = gammaFor(ctx, 'ttt');
    const wT = teams.map((t) => Math.pow(Math.max(0, T.strength.get(t)!), gT));
    const members = T.sorted; // afslutter-orden (punch), delt med tttTeamStrength
    drawSample = () => {
      delta.fill(0); top15.fill(0);
      const placed = new Set<number>(); let tot = wT.reduce((a, b) => a + b, 0);
      const order: string[] = [];
      for (let p = 0; p < Math.min(5, teams.length); p++) {
        let x = rng() * tot, ch = -1;
        for (let k = 0; k < teams.length; k++) { if (placed.has(k)) continue; x -= wT[k]; if (x <= 0) { ch = k; break; } }
        if (ch < 0) for (let k = 0; k < teams.length; k++) if (!placed.has(k)) { ch = k; break; }
        placed.add(ch); tot -= wT[ch]; order.push(teams[ch]);
      }
      order.forEach((t, p) => { for (const m of members.get(t)!) delta[m._ti!] += PAY_TTT[p]; });
      let gcRank = 1;
      outer: for (const t of order) for (const m of members.get(t)!.slice(0, TTT_SURVIVORS)) {
        if (gcRank > 10) break outer;
        delta[m._ti!] += GC_DAILY[gcRank - 1] + (gcRank === 1 ? YELLOW : 0); gcRank++;
      }
    };
  } else {
    const g = gammaFor(ctx, profile);
    const w = rows.map((r) => Math.pow(Math.max(0, r.strength), g));
    const vField = FIELD_VALUE[profile] ?? 0;
    const TOP = Math.min(MC.top, n); const placed = new Array(n);
    drawSample = () => {
      top15.fill(0); placed.fill(false);
      let tot = 0; for (let k = 0; k < n; k++) tot += w[k];
      let winnerTeam: string | null = null;
      for (let pos = 1; pos <= TOP; pos++) {
        let x = rng() * tot, ch = -1;
        for (let k = 0; k < n; k++) { if (placed[k]) continue; x -= w[k]; if (x <= 0) { ch = k; break; } }
        if (ch < 0) for (let k = 0; k < n; k++) if (!placed[k]) { ch = k; break; }
        placed[ch] = true; tot -= w[ch];
        delta[ch] = valueOfRank(pos, profile);
        if (pos === 1) winnerTeam = rows[ch].team;
        if (pos <= 15) top15[ch] = 1;
      }
      for (let k = 0; k < n; k++) { if (!placed[k]) delta[k] = vField; if (rows[k].team === winnerTeam) delta[k] += PAY_TEAM[0]; }
    };
  }

  const squadTotal = (sq: Row[], cap: Row) => {
    let s = 0, t15 = 0;
    for (const r of sq) { s += delta[r._ti!]; t15 += top15[r._ti!]; }
    return s + delta[cap._ti!] + (ETAPEBONUS[t15] || 0);
  };

  // metrics pr. kaptajn-valg (næsten gratis: base + kaptajn-delta pr. sample)
  const capStats = my.map(() => ({ pctSum: 0, top10: 0, bot25: 0, evSum: 0 }));
  const myGc = my.reduce((s, r) => s + (ttt ? 0 : gcDayOf(ctx, r)), 0);
  let oppEvSum = 0;
  for (let t = 0; t < TSAMPLES; t++) {
    drawSample();
    const oppTotals = opps.map((o) => squadTotal(o.squad, o.cap) + gcConst(o.squad, o.cap)).sort((a, b) => a - b);
    oppEvSum += oppTotals.reduce((a, b) => a + b, 0) / OPP_N;
    let base = 0, t15 = 0;
    for (const r of my) { base += delta[r._ti!]; t15 += top15[r._ti!]; }
    base += (ETAPEBONUS[t15] || 0) + myGc;
    my.forEach((capR, ci) => {
      const tot = base + delta[capR._ti!] + (ttt ? 0 : gcDayOf(ctx, capR));
      // percentil via binær søgning i sorterede modstander-totaler
      let lo = 0, hi = OPP_N;
      while (lo < hi) { const mid = (lo + hi) >> 1; if (oppTotals[mid] < tot) lo = mid + 1; else hi = mid; }
      const pct = lo / OPP_N;
      const st = capStats[ci];
      st.pctSum += pct; st.evSum += tot;
      if (pct >= 0.9) st.top10++;
      if (pct <= 0.25) st.bot25++;
    });
  }
  return {
    profile, my, myCap,
    oppEv: oppEvSum / TSAMPLES,
    captains: my.map((r, ci) => ({
      name: r.name, isChosen: r === myCap,
      pct: capStats[ci].pctSum / TSAMPLES,
      top10: capStats[ci].top10 / TSAMPLES,
      bot25: capStats[ci].bot25 / TSAMPLES,
      ev: capStats[ci].evSum / TSAMPLES,
    })).sort((a, b) => b.top10 - a.top10 || b.pct - a.pct),
  };
}
