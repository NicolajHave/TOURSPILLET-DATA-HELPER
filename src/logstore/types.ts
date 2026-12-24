import type { StateDoc } from './merge.js';

export interface StoredState { doc: unknown; version: number; updatedAt: string }
export interface HistoryEntry { version: number; savedAt: string; by: string | null }

export type PutResult =
  | { ok: true; version: number; updatedAt: string }
  | { ok: false; current: StoredState }; // version stemte ikke: en anden gemte imens

/** Hvor mange tidligere versioner der gemmes pr. nøgle (til at rulle tilbage). */
export const HISTORY_LIMIT = 50;

/** Den lille grænseflade bag api/log.ts. Hukommelses-udgave til test, Supabase-udgave i drift. */
export interface LogStore {
  /** Dokumentet for nøglen, eller null hvis intet er gemt endnu. */
  get(key: string): Promise<StoredState | null>;
  /**
   * Gem, hvis serverens version er præcis expectedVersion (0 = intet gemt endnu). Ellers { ok:false }.
   * Den nye version lægges også i historikken (de seneste HISTORY_LIMIT beholdes) — i samme transaktion.
   */
  put(key: string, doc: StateDoc, expectedVersion: number, updatedBy: string | null): Promise<PutResult>;
  /** De gemte versioner, nyeste først. */
  history(key: string): Promise<HistoryEntry[]>;
  /** Én bestemt version fra historikken, eller null. */
  getVersion(key: string, version: number): Promise<StoredState | null>;
}
