// src/engine/transfer.ts — transfer-evaluator + hold-rådgiver-kernen
// (flyttet 1:1 fra fladen; mirrors src/lib/transferEvaluator.ts).
import type { EngineContext, Row } from './types';
import { FIELD_VALUE, PAY_TTT, GC_DAILY, YELLOW, TEAM_KR, RS, DECAY, LOWCONF, ETAPEBONUS, rankForValue } from './rules';
import { tttTeamStrength, teamWinProb } from './strength';
import { mcEvByProfile } from './montecarlo';

/** EV for one rider on one profile: MC-forventet placeringsværdi + forventet
 *  holdbonus. (memo-cache ctx.evCache used by the squad advisor's 1000+ evaluations) */
export function evOnProfile(ctx: EngineContext, rider: Row, profile: string): number {
  const ck = ctx.evCache && rider.name + '|' + profile;
  if (ctx.evCache && ctx.evCache.has(ck as string)) return ctx.evCache.get(ck as string)!;
  let ev: number;
  if (profile === 'ttt') {
    // TTT (officielle regler): holdplacering betaler alle på holdet; GC-vækst
    // efter kryds-rækkefølge. Deterministisk approx til horisont-brug.
    const T = tttTeamStrength(ctx);
    const tr = T.rank.get(rider.team) || 99, rr = T.riderRank.get(rider) || 999;
    ev = (tr <= 5 ? PAY_TTT[tr - 1] : 0) + (rr <= 10 ? GC_DAILY[rr - 1] + (rr === 1 ? YELLOW : 0) : 0);
  } else {
    ev = (mcEvByProfile(ctx, profile).get(rider) ?? (FIELD_VALUE[profile] ?? 0)) + TEAM_KR * teamWinProb(ctx, rider.team, profile);
  }
  if (ctx.evCache) ctx.evCache.set(ck as string, ev);
  return ev;
}

export interface Horizon { H: number; netGain: number; leverageAdjusted: number; confidence: number; flagged: boolean; requiredRank: number; requiredAvgDeltaY: number; }

/** Core swap math — mirrors src/lib/transferEvaluator.ts (parity-verified). */
export function transferHorizons(ctx: EngineContext, X: Row, Y: Row, profiles: string[]) {
  const legs = profiles.map((p) => ({ profile: p, evX: evOnProfile(ctx, X, p), evY: evOnProfile(ctx, Y, p) }));
  const fee = Math.round(Y.price * RS.transferFee);
  const freedCash = X.price - Y.price;
  let grossDisc = 0, keepDisc = 0, sumDisc = 0, levGross = 0;
  const horizons: Horizon[] = [];
  legs.forEach((leg, i) => {
    const w = Math.pow(DECAY, i);
    grossDisc += w * (leg.evY - leg.evX);
    keepDisc += w * leg.evX;
    sumDisc += w;
    levGross += w * (leg.evY * (1 - Y.own) - leg.evX * (1 - X.own));
    const H = i + 1;
    const interestAdj = freedCash * RS.interestRate * H;
    const netGain = grossDisc - fee + interestAdj;
    const leverageAdjusted = levGross - fee + interestAdj;
    const confidence = Math.pow(DECAY, i);
    const requiredAvgDeltaY = (fee - interestAdj + keepDisc) / sumDisc;
    const requiredRank = rankForValue(requiredAvgDeltaY, legs[0].profile);
    horizons.push({ H, netGain, leverageAdjusted, confidence, flagged: confidence < LOWCONF, requiredRank, requiredAvgDeltaY });
  });
  return { legs, fee, freedCash, horizons };
}

// Etapebonus (BANK, officielle regler): antal af dine 8 i etapens top-15 →
// 4k/8k/15k/35k/65k/120k/220k/400k. SUPERLINEÆR → belønner koncentration på
// etapetypen. E[bonus] via Poisson-binomial-DP over P(top-15) pr. rytter
// (uafhængighedsantagelse; pTop15 fra MC'en på den VALGTE etapes profil).
export function expEtapebonus(squad: Row[]): number {
  let dp = [1];
  for (const r of squad) {
    const p = r.pTop15 || 0;
    const nd = new Array(dp.length + 1).fill(0);
    dp.forEach((v, k) => { nd[k] += v * (1 - p); nd[k + 1] += v * p; });
    dp = nd;
  }
  return dp.reduce((s, v, k) => s + v * (ETAPEBONUS[k] || 0), 0);
}

export interface Proposal { X: Row; Y: Row; best: Horizon; dBonus: number; today: number; }

/** Squad advisor (greedy single-swap): alle lovlige 1-skifter fra holdet,
 *  sorteret efter bedste ikke-flagede horisonts netGain. */
export function adviseCore(ctx: EngineContext, squad: Row[], bank: number, profiles: string[]) {
  const teamCount = new Map<string, number>();
  squad.forEach((r) => teamCount.set(r.team, (teamCount.get(r.team) || 0) + 1));

  ctx.evCache = new Map();
  const baseBonus = expEtapebonus(squad);
  const proposals: Proposal[] = [];
  for (const X of squad) {
    for (const Y of ctx.field) {
      if (squad.includes(Y) || Y.ex) continue;                       // ⚑ = kan ikke købes
      if (Y.price > X.price + bank) continue;                         // budget
      const cnt = (teamCount.get(Y.team) || 0) - (X.team === Y.team ? 1 : 0);
      if (cnt >= 2) continue;                                         // max 2 pr. rigtigt hold
      const t = transferHorizons(ctx, X, Y, profiles);
      const ok = t.horizons.filter((h) => !h.flagged);
      const best = (ok.length ? ok : t.horizons).reduce((a, b) => (b.netGain > a.netGain ? b : a));
      const dBonus = expEtapebonus(squad.map((m) => (m === X ? Y : m))) - baseBonus;
      // "i dag" = køb minus sælg ALENE på dagens etape (horisontens 1. ben).
      // Negativ = skiftet er til de KOMMENDE etaper → timing-rådet "vent".
      const today = t.legs.length ? t.legs[0].evY - t.legs[0].evX : 0;
      proposals.push({ X, Y, best, dBonus, today });
    }
  }
  ctx.evCache = null;
  proposals.sort((a, b) => b.best.netGain - a.best.netGain);
  const top = proposals.slice(0, 10);
  return { proposals, top, baseBonus };
}
