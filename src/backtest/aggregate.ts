// src/backtest/aggregate.ts — grupperede nøgletal med ærlig usikkerhed.
import type { StageScore } from './evaluate';
import { mean, median, sum, r3, bootstrapMeanCI } from './stats';

/** Grupper med færre etaper end dette markeres "for få" (støj). */
export const MIN_STAGES = 5;
/** Form-dækning: en etape har "rimelig dækning", når mindst denne andel af
 *  feltet har ≥ 3 resultater før etapen. Valgt på forhånd (2/3), ikke tunet. */
export const COVERAGE_K = 3;
export const COVERAGE_MIN = 2 / 3;
/** ...og mindst denne andel har set etapens profiltype før (covProfile).
 *  Tilføjet fordi TdF 2025's første bjergetape (E12) havde cov3 = 1, men
 *  ingen i feltet havde et bjergresultat → modellen var blind for profilen. */
export const PROFILE_COVERAGE_MIN = 1 / 3;
export const goodCoverage = (s: StageScore) => s.cov3 != null && s.cov3 >= COVERAGE_MIN && s.covProfile != null && s.covProfile >= PROFILE_COVERAGE_MIN;

export interface GroupStats {
  etaper: number;
  forFaa: boolean;
  rho: number | null;
  rhoCi: [number, number] | null;
  top10: number | null;
  medWinnerRank: number | null;
  /** regel-kr summeret over etaperne (kaptajntesten). */
  capModel: number;
  /** etape-kaptajn (max expΔ, uden GC) — sammenlignelig med regel-kr. */
  capStage: number;
  capForm: number;
  capHindsight: number;
  /** samme summer, når kun etapedelen tælles (sammenlignelig på tværs af alle etaper). */
  stageOnly: { capModel: number; capStage: number; capForm: number; capHindsight: number };
  /** etaper med fuld regel-kr / nogle ekstra dele / kun etapedelen. */
  ruleCoverage: { fuld: number; delvis: number; etapedel: number };
}

export function groupStats(rows: StageScore[]): GroupStats {
  const rhos = rows.map((r) => r.rho).filter((x): x is number => x != null);
  const ci = bootstrapMeanCI(rhos);
  const wr = rows.map((r) => r.winnerModelRank).filter((x): x is number => x != null);
  const kr = (p: StageScore['captain']) => (p && p.kr != null ? p.kr : 0);
  const sk = (p: StageScore['captain']) => (p && p.stageKr != null ? p.stageKr : 0);
  const cov = (c: StageScore['ruleCoverage']) => rows.filter((r) => r.ruleCoverage === c).length;
  return {
    etaper: rows.length,
    forFaa: rows.length < MIN_STAGES,
    rho: rhos.length ? r3(mean(rhos)) : null,
    rhoCi: ci ? [r3(ci[0])!, r3(ci[1])!] : null,
    top10: rows.length ? r3(mean(rows.map((r) => r.top10hit))) : null,
    medWinnerRank: wr.length ? median(wr) : null,
    capModel: sum(rows.map((r) => kr(r.captain))),
    capStage: sum(rows.map((r) => kr(r.stageCaptain))),
    capForm: sum(rows.map((r) => kr(r.formCaptain))),
    capHindsight: sum(rows.map((r) => kr(r.hindsight))),
    stageOnly: { capModel: sum(rows.map((r) => sk(r.captain))), capStage: sum(rows.map((r) => sk(r.stageCaptain))), capForm: sum(rows.map((r) => sk(r.formCaptain))), capHindsight: sum(rows.map((r) => sk(r.hindsightStage))) },
    ruleCoverage: { fuld: cov('fuld'), delvis: cov('delvis'), etapedel: cov('etapedel') },
  };
}

const PROFILE_ORDER = ['sprint', 'punch', 'punch_steep', 'break', 'mountain', 'itt', 'ttt'];

/** Pr. profil (fast rækkefølge) + 'ALLE'. */
export function byProfile(rows: StageScore[]): Record<string, GroupStats> {
  const out: Record<string, GroupStats> = {};
  for (const p of PROFILE_ORDER) { const g = rows.filter((r) => r.profile === p); if (g.length) out[p] = groupStats(g); }
  out.ALLE = groupStats(rows);
  return out;
}
export function byRace(rows: StageScore[]): Record<string, GroupStats> {
  const out: Record<string, GroupStats> = {};
  for (const id of [...new Set(rows.map((r) => r.raceId))]) out[id] = groupStats(rows.filter((r) => r.raceId === id));
  return out;
}
