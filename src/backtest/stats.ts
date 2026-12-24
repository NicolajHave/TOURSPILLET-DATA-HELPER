// src/backtest/stats.ts — statistik til flerløbs-backtesten.
// ranks/pearson/spearman er SAMME definition som scripts/backtest.ts
// (revisionens analysisBCD.js: Spearman = Pearson på midt-rang), så ρ-tallene
// er direkte sammenlignelige med `npm run backtest`.
import { mulberry32 } from '../engine/context';

export const sum = (a: number[]) => a.reduce((x, y) => x + y, 0);
export const mean = (a: number[]) => (a.length ? sum(a) / a.length : NaN);
export const median = (a: number[]) => {
  const s = [...a].sort((x, y) => x - y);
  return s.length ? (s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2) : NaN;
};
export function ranks(a: number[]): number[] {
  const idx = a.map((v, i) => [v, i]).sort((x, y) => x[0] - y[0]);
  const r = new Array(a.length);
  let i = 0;
  while (i < idx.length) {
    let j = i;
    while (j + 1 < idx.length && idx[j + 1][0] === idx[i][0]) j++;
    for (let k = i; k <= j; k++) r[idx[k][1]] = (i + j) / 2 + 1;
    i = j + 1;
  }
  return r;
}
export function pearson(x: number[], y: number[]): number {
  const mx = mean(x), my = mean(y);
  let a = 0, b = 0, c = 0;
  for (let i = 0; i < x.length; i++) { a += (x[i] - mx) * (y[i] - my); b += (x[i] - mx) ** 2; c += (y[i] - my) ** 2; }
  return a / Math.sqrt(b * c);
}
export const spearman = (x: number[], y: number[]) => pearson(ranks(x), ranks(y));
/** 3 decimaler (som backtest.ts); NaN/±∞ → null, så JSON er stabil. */
export const r3 = (x: number): number | null => (Number.isFinite(x) ? +x.toFixed(3) : null);

/** Percentil-bootstrap af gennemsnittet over ETAPER (resampling med
 *  tilbagelægning, seedet → deterministisk). n < 2 giver intet interval. */
export function bootstrapMeanCI(xs: number[], B = 2000, seed = 20260704, alpha = 0.05): [number, number] | null {
  const v = xs.filter((x) => Number.isFinite(x));
  if (v.length < 2) return null;
  const rng = mulberry32(seed);
  const means = new Float64Array(B);
  for (let b = 0; b < B; b++) {
    let s = 0;
    for (let i = 0; i < v.length; i++) s += v[Math.floor(rng() * v.length)];
    means[b] = s / v.length;
  }
  means.sort();
  const lo = means[Math.floor((alpha / 2) * (B - 1))], hi = means[Math.ceil((1 - alpha / 2) * (B - 1))];
  return [lo, hi];
}
