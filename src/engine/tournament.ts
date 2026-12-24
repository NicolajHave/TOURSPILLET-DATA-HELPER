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
// holdbonus = hold 1/2/3 (de tre første forskellige hold i mål, 60/30/20k);
// GC/dag som konstant.
import type { EngineContext, Row } from './types';
import { MC, mulberry32 } from './context';
import { FIELD_VALUE, valueOfRank, PAY_TEAM, ETAPEBONUS, OUT_STAGE_EV } from './rules';
import { stageSim, tttGain, SIM } from './montecarlo';
import { gcDayOf } from './gc';

// Etape-udfaldene er PRÆCIS trækkene fra den fælles simulering (stageSim) —
// samme vægte, ⚑-udelukkelse, finale og holdbonus som tabel og rådgiver.
export const OPP_N = 200, TSAMPLES = SIM.samples;

export interface CaptainStat { name: string; isChosen: boolean; pct: number; top10: number; bot25: number; ev: number; }
export interface TournamentResult { profile: string; my: Row[]; myCap: Row; oppEv: number; captains: CaptainStat[]; }

/** @param profile den profil der står i etapeprofil-vælgeren NÅR tjekket køres. */
export function tournamentSim(ctx: EngineContext, profile: string, myNames: string[], myCapName: string): TournamentResult | { error: string } | null {
  const ttt = profile === 'ttt';
  const sim = stageSim(ctx, profile, profile === ctx.profile ? ctx.finale || 'boulevard' : 'boulevard');
  const rows = sim.rows;
  rows.forEach((r, i) => { r._ti = i; });
  const n = rows.length;
  // udgåede (ctx.out) kan stå på mit hold: fast DNS-straf, ingen sandsynlighedsmasse
  const findMine = (nm: string) => rows.find((r) => r.name === nm) || (ctx.out || []).find((r) => r.name === nm);
  const my = myNames.map(findMine).filter(Boolean) as Row[];
  const myCap = (myCapName && findMine(myCapName)) || my[0];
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

  // per-sample delta-generator: genafspiller træk s fra den fælles simulering
  const delta = new Float64Array(n); const top15 = new Uint8Array(n);
  let drawSample: (s: number) => void;
  if (ttt) {
    const { teams, members } = sim.ttt!;
    const touched: number[] = [];
    drawSample = (s) => {
      delta.fill(0); top15.fill(0);
      tttGain(sim.draws, s, sim.top, teams, members, sim.index, delta, touched);
      touched.length = 0;
    };
  } else {
    const vField = FIELD_VALUE[profile] ?? 0, TOP = sim.top;
    const vals = Array.from({ length: TOP }, (_, p) => valueOfRank(p + 1, profile));
    drawSample = (s) => {
      top15.fill(0); delta.fill(vField);
      const tPlace: string[] = []; // etapens hold 1/2/3 = de tre første FORSKELLIGE hold i mål
      for (let pos = 1; pos <= TOP; pos++) {
        const ch = sim.draws[s * TOP + pos - 1];
        delta[ch] = vals[pos - 1];
        if (tPlace.length < 3 && !tPlace.includes(rows[ch].team)) tPlace.push(rows[ch].team);
        if (pos <= 15) top15[ch] = 1;
      }
      for (let k = 0; k < n; k++) { const ti = tPlace.indexOf(rows[k].team); if (ti >= 0) delta[k] += PAY_TEAM[ti]; }
    };
  }

  const dv = (r: Row) => (r.out ? OUT_STAGE_EV : delta[r._ti!]);
  const t15of = (r: Row) => (r.out ? 0 : top15[r._ti!]);
  const squadTotal = (sq: Row[], cap: Row) => {
    let s = 0, t15 = 0;
    for (const r of sq) { s += delta[r._ti!]; t15 += top15[r._ti!]; }
    return s + delta[cap._ti!] + (ETAPEBONUS[t15] || 0);
  };

  // metrics pr. kaptajn-valg (næsten gratis: base + kaptajn-delta pr. sample)
  const capStats = my.map(() => ({ pctSum: 0, top10: 0, bot25: 0, evSum: 0 }));
  const myGc = my.reduce((s, r) => s + (ttt || r.out ? 0 : gcDayOf(ctx, r)), 0);
  let oppEvSum = 0;
  for (let t = 0; t < sim.S; t++) {
    drawSample(t);
    const oppTotals = opps.map((o) => squadTotal(o.squad, o.cap) + gcConst(o.squad, o.cap)).sort((a, b) => a - b);
    oppEvSum += oppTotals.reduce((a, b) => a + b, 0) / OPP_N;
    let base = 0, t15 = 0;
    for (const r of my) { base += dv(r); t15 += t15of(r); }
    base += (ETAPEBONUS[t15] || 0) + myGc;
    my.forEach((capR, ci) => {
      const tot = base + dv(capR) + (ttt || capR.out ? 0 : gcDayOf(ctx, capR));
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
    oppEv: oppEvSum / sim.S,
    captains: my.map((r, ci) => ({
      name: r.name, isChosen: r === myCap,
      pct: capStats[ci].pctSum / sim.S,
      top10: capStats[ci].top10 / sim.S,
      bot25: capStats[ci].bot25 / sim.S,
      ev: capStats[ci].evSum / sim.S,
    })).sort((a, b) => b.top10 - a.top10 || b.pct - a.pct),
  };
}
