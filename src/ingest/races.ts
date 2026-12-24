// src/ingest/races.ts — opslag i config/races.json (al løb/år-viden ligger dér).
// Bruges af indsendelses-endpointet (api/ingest.ts) og af scripts/validateFixtures.ts.
// NB: relative imports med .js-endelse, så filen også kører uændret som
// Vercel Function (Node ESM kræver endelser; tsx forstår begge dele).
import config from '../../config/races.json' with { type: 'json' };

/** firstStage: 0 = løbet starter med prolog (etape 0); 1 = etape 0 betyder "før løbet". */
export interface GameEntry { gameId: number; race: string; year: number; firstStage: number }
export interface RaceEntry { name: string; stages: number; pcsSlugs?: string[] }

export const GAMES: GameEntry[] = config.games;
export const RACES: Record<string, RaceEntry> = config.races;
export const DEFAULT_GAME_ID: number = config.defaultGameId;

/** Løbsnavn til visning ("Tour de France"). Ukendt løb → slug. */
export const RACE_NAME: Record<string, string> = Object.fromEntries(Object.entries(RACES).map(([k, v]) => [k, v.name]));

/** PCS-slug → vores filnavns-slug (fx tour-auvergne-rhone-alpes → dauphine). */
export const RACE_SLUG_ALIAS: Record<string, string> = Object.fromEntries(
  Object.entries(RACES).flatMap(([k, v]) => (v.pcsSlugs ?? []).map((s) => [s, k])),
);

export function gameById(gameId: number): GameEntry | null {
  return GAMES.find((g) => g.gameId === gameId) ?? null;
}

/** PCS' løbs-slug fra payloaden → kendt filnavns-slug, ellers null (ukendt løb afvises). */
export function knownRaceSlug(pcsSlug: unknown): string | null {
  if (typeof pcsSlug !== 'string') return null;
  const s = RACE_SLUG_ALIAS[pcsSlug] ?? pcsSlug;
  return Object.prototype.hasOwnProperty.call(RACES, s) ? s : null;
}

export const raceLabel = (race: string, year: number) => (year ? `${RACE_NAME[race] ?? race} ${year}` : race);
