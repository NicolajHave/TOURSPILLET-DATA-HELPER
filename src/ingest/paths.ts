// src/ingest/paths.ts — stier bygges KUN her, KUN af validerede felter, og kun
// under fixtures/holdet/, fixtures/pcs/, fixtures/pcs-history/ og fixtures/riders/.
import { RACES } from './races.js';
import { RIDER_SLUG_RE } from './validate.js';

export const DIRS = { holdet: 'fixtures/holdet', pcs: 'fixtures/pcs', history: 'fixtures/pcs-history', riders: 'fixtures/riders' } as const;

export class PathError extends Error {}

export function isYear(y: unknown): y is number { return typeof y === 'number' && Number.isInteger(y) && y >= 2000 && y <= 2099; }
export function isStageNo(n: unknown): n is number { return typeof n === 'number' && Number.isInteger(n) && n >= 0 && n <= 30; }
/** "12" → 12; alt andet (fx "1/../x", "12.5", " 3", "-1") → null. */
export function parseStageField(v: unknown): number | null {
  if (typeof v !== 'string' || !/^\d{1,2}$/.test(v)) return null;
  const n = Number(v);
  return isStageNo(n) ? n : null;
}

function guard(dir: string, file: string): string {
  if (!/^[a-z0-9-]+\.json$/.test(file)) throw new PathError(`ugyldigt filnavn: ${file}`);
  return `${dir}/${file}`;
}
function raceOk(race: string) {
  if (!Object.prototype.hasOwnProperty.call(RACES, race) || !/^[a-z0-9-]+$/.test(race)) throw new PathError(`ukendt løb: ${race}`);
}

export function snapshotPath(race: string, year: number, n: number): string {
  raceOk(race);
  if (!isYear(year)) throw new PathError('ugyldigt år');
  if (!isStageNo(n)) throw new PathError('ugyldigt etapenummer');
  return guard(DIRS.holdet, `${race}-${year}-after-stage-${n}.json`);
}
export function stagePath(race: string, year: number, n: number): string {
  raceOk(race);
  if (!isYear(year)) throw new PathError('ugyldigt år');
  if (!isStageNo(n)) throw new PathError('ugyldigt etapenummer');
  return guard(DIRS.pcs, `${race}-${year}-stage-${n}.json`);
}
export function riderPath(slug: string): string {
  if (typeof slug !== 'string' || slug.length > 80 || !RIDER_SLUG_RE.test(slug)) throw new PathError('ugyldigt rytter-slug');
  return guard(DIRS.riders, `rider-${slug}.json`);
}

/** Helt løb (backtest-data): fixtures/pcs-history/{løb}-{år}-{stage-N|stages|startlist}.json */
export function historyPath(race: string, year: number, what: number | 'stages' | 'startlist'): string {
  raceOk(race);
  if (!isYear(year)) throw new PathError('ugyldigt år');
  if (typeof what === 'number' && !isStageNo(what)) throw new PathError('ugyldigt etapenummer');
  return guard(DIRS.history, `${race}-${year}-${typeof what === 'number' ? `stage-${what}` : what}.json`);
}
