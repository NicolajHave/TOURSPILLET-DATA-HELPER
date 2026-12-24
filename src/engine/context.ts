// src/engine/context.ts — kontekst-objektet der erstatter fladens globale
// tilstand (SNAP, window._field, _twpCache/_evCache/_tttCache/_gcCache/
// _gcLeadCache/_gcActual/_profMc) + seedet RNG og γ/DNF-opslag.
import type { EngineContext, FormSnapshot, Row } from './types';

export function createContext(snap: FormSnapshot, field: Row[], jerseys: () => Record<string, string> = () => ({})): EngineContext {
  return { snap, field, jerseys, twpCache: null, evCache: null, tttCache: null, gcCache: null, gcLeadCache: null, gcActual: undefined, profMc: null };
}

// --- Plackett-Luce Monte-Carlo (spejler src/lib/forecaster.ts' mekanik) -----
// Seeded (mulberry32) → deterministisk og reproducerbar i loggen.
export const MC = { samples: 3000, top: 15, seed: 42 }; // top-15 = betalingsgrænsen (officiel tabel)

export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// γ pr. profil (MLE på etapevindere): bjerg/punch er favorit-dominerede (2.5),
// break er lotteri (1), sprint midt imellem (1.5). Poolet γ som fallback.
export const gammaFor = (ctx: EngineContext, profile: string): number =>
  (ctx.snap.winProbGammaByProfile && ctx.snap.winProbGammaByProfile[profile]) || ctx.snap.winProbGamma || 1;
// Empirisk DNF/DNS-hazard pr. etape (calibrate:dnf): bjerg 3,4 %, resten <1,2 %.
export const dnfFor = (ctx: EngineContext, profile: string): number =>
  (ctx.snap.dnfRateByProfile && ctx.snap.dnfRateByProfile[profile]) || 0;
