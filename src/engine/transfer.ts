// src/engine/transfer.ts — transfer-evaluator + hold-rådgiver-kernen
// (flyttet 1:1 fra fladen; mirrors src/lib/transferEvaluator.ts).
import type { EngineContext, Row } from './types';
import { FIELD_VALUE, DNF_PEN, OUT_STAGE_EV, RS, DECAY, ETAPEBONUS, rankForValue } from './rules';
import { stageSim } from './montecarlo';
import { gcDayOf, jerseyKr } from './gc';
import { dnfFor } from './context';

/** expΔ fra brutto placering+holdbonus: DNF/DNS-hazard (empirisk pr. profil),
 *  straf = blended DNF/DNS (officielt −50k/−100k). Samme formel i board og rådgiver. */
export function stageEv(gross: number, pDnf: number): number {
  return (1 - pDnf) * gross + pDnf * (-DNF_PEN);
}

/** Finalen for et ben: dagens finale (ctx.finale) gælder kun dagens profil på
 *  1. ben; senere ben antages boulevard (ingen ruteanalyse endnu). */
const legFinale = (ctx: EngineContext, profile: string, i: number) => (i === 0 && profile === ctx.profile ? ctx.finale || 'boulevard' : 'boulevard');

/** expΔ for én rytter på én profil fra den FÆLLES simulering (stageSim) —
 *  identisk med kandidat-tabellens r.ev for samme (profil, finale).
 *  finale udeladt → dagens finale hvis profilen er dagens, ellers boulevard.
 *  (memo-cache ctx.evCache bruges af rådgiverens 1000+ evalueringer) */
export function evOnProfile(ctx: EngineContext, rider: Row, profile: string, finale?: string): number {
  if (rider.out) return OUT_STAGE_EV; // udgået: DNS-straffen, ingen sandsynlighedsmasse
  const fin = finale ?? legFinale(ctx, profile, 0);
  const ck = ctx.evCache && rider.name + '|' + profile + '|' + fin;
  if (ctx.evCache && ctx.evCache.has(ck as string)) return ctx.evCache.get(ck as string)!;
  const sim = stageSim(ctx, profile, fin);
  const i = sim.index.get(rider);
  const place = i == null ? (profile === 'ttt' ? 0 : FIELD_VALUE[profile] ?? 0) : sim.evPlace[i];
  const team = profile === 'ttt' ? 0 : (sim.team.bonus.get(rider.team) || 0);
  const ev = stageEv(place + team, dnfFor(ctx, profile));
  if (ctx.evCache) ctx.evCache.set(ck as string, ev);
  return ev;
}

/** Forventet SAMLET vækst for én rytter på ét ben af horisonten: etape-EV
 *  (evOnProfile) + GC- og trøjeindkomst (gcDayOf; på TTT ligger GC allerede i
 *  etape-EV → kun trøjer), vægtet med P(fuldfører). GC/trøjer antages
 *  konstante over horisonten (dagens stilling/bærere). Uden dette leddet kunne
 *  "sælg GC-lederen, køb billig rytter" vinde på renten af frigjort kontant. */
export function growthOnProfile(ctx: EngineContext, rider: Row, profile: string, finale?: string): number {
  if (rider.out) return OUT_STAGE_EV; // udgået: ingen GC/trøjer
  const gc = profile === 'ttt' ? jerseyKr(ctx, rider.name) : gcDayOf(ctx, rider);
  return evOnProfile(ctx, rider, profile, finale) + (1 - dnfFor(ctx, profile)) * gc;
}

// "Lav tillid"-flaget (confidence < 0,6) er fjernet: confidence = 0,85^i når
// først under 0,6 ved 5. ben, og horisonten er højst 3 etaper → kunne aldrig
// udløses. confidence (0,85^i) beholdes som informativ diskonteringsvægt.
export interface Horizon { H: number; netGain: number; leverageAdjusted: number; confidence: number; requiredRank: number; requiredAvgDeltaY: number; }

/** Core swap math — mirrors src/lib/transferEvaluator.ts (parity-verified). */
export function transferHorizons(ctx: EngineContext, X: Row, Y: Row, profiles: string[]) {
  const legs = profiles.map((p, i) => ({ profile: p, finale: legFinale(ctx, p, i), evX: growthOnProfile(ctx, X, p, legFinale(ctx, p, i)), evY: growthOnProfile(ctx, Y, p, legFinale(ctx, p, i)) }));
  const fee = Math.round(Y.price * RS.transferFee);
  const freedCash = X.price - Y.price;
  let grossDisc = 0, keepDisc = 0, sumDisc = 0, levGross = 0, gcYDisc = 0;
  const horizons: Horizon[] = [];
  legs.forEach((leg, i) => {
    const w = Math.pow(DECAY, i);
    grossDisc += w * (leg.evY - leg.evX);
    keepDisc += w * leg.evX;
    sumDisc += w;
    gcYDisc += w * (leg.evY - evOnProfile(ctx, Y, leg.profile, leg.finale)); // Y's GC/trøje-del (kræver ingen placering)
    levGross += w * (leg.evY * (1 - Y.own) - leg.evX * (1 - X.own));
    const H = i + 1;
    const interestAdj = freedCash * RS.interestRate * H;
    const netGain = grossDisc - fee + interestAdj;
    const leverageAdjusted = levGross - fee + interestAdj;
    const confidence = Math.pow(DECAY, i);
    const requiredAvgDeltaY = (fee - interestAdj + keepDisc) / sumDisc;
    // "Sikkerhed": hvilken etapeplacering Y skal snitte — Y's egen GC-/trøje-
    // indkomst kommer uden placering og trækkes fra målet.
    const requiredRank = rankForValue(requiredAvgDeltaY - gcYDisc / sumDisc, legs[0].profile);
    horizons.push({ H, netGain, leverageAdjusted, confidence, requiredRank, requiredAvgDeltaY });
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
 *  sorteret efter bedste horisonts netGain. */
export function adviseCore(ctx: EngineContext, squad: Row[], bank: number, profiles: string[]) {
  const teamCount = new Map<string, number>();
  squad.forEach((r) => teamCount.set(r.team, (teamCount.get(r.team) || 0) + 1));

  ctx.evCache = new Map();
  const baseBonus = expEtapebonus(squad);
  const proposals: Proposal[] = [];
  for (const X of squad) {
    for (const Y of ctx.field) {
      if (squad.includes(Y) || Y.ex || Y.out) continue;              // ⚑/udgået = kan ikke købes
      if (Y.price > X.price + bank) continue;                         // budget
      const cnt = (teamCount.get(Y.team) || 0) - (X.team === Y.team ? 1 : 0);
      if (cnt >= 2) continue;                                         // max 2 pr. rigtigt hold
      const t = transferHorizons(ctx, X, Y, profiles);
      const best = t.horizons.reduce((a, b) => (b.netGain > a.netGain ? b : a));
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
