// scripts/lib/riderMap.ts — KOBLINGSTABELLEN holdet ↔ PCS ↔ sæsonfil.
//
// Filen fixtures/rider-map/{race}-{year}.json er den autoritative identitet
// for et løb: holdets personId (+ spiller-id) ↔ holdet-navn ↔ PCS-slug/-navn
// ↔ evt. sæsonfil i fixtures/riders/. buildWeb, valideringen og (via
// personId i form-snapshottet) motoren bruger tabellen FØRST og falder kun
// tilbage til fuzzy-navnematch med en advarsel.
//
// Tabellen genereres af `npm run ridermap` (eksakt navnematch = "auto");
// alt andet løses i hånden i filens "manual"-sektion, som generatoren
// bevarer. NO-LOOKAHEAD: tabellen indeholder KUN identitet (ingen placeringer,
// udgåede-etaper eller andet udfald), så den kan bruges i as-of-byggene.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { nameKey } from '../../src/engine/names';

export interface RiderMapEntry {
  personId: number;
  /** holdets items[].id (spiller-id; ét pr. spil). */
  playerId: number | null;
  holdetName: string;
  holdetTeam: string | null;
  pcsSlug: string | null;
  pcsName: string | null;
  /** filnavn i fixtures/riders/ (sæson-historik), hvis der er en. */
  riderFile: string | null;
  /** auto = eksakt navne-/slug-match · manual = løst i hånden · none = ingen PCS-rytter (startede ikke). */
  match: 'auto' | 'manual' | 'none';
  /** hvordan sæsonfilen blev koblet (auto/manual), null = ingen fil. */
  riderFileMatch: 'auto' | 'manual' | null;
  note?: string;
}

export interface ManualOverride {
  pcsSlug?: string | null;
  riderFile?: string | null;
  note: string;
}

export interface RiderMapFile {
  race: string;
  year: number;
  generatedBy: string;
  readme: string[];
  manual: Record<string, ManualOverride>;
  riders: RiderMapEntry[];
  unmatched: { holdetNotOnPcs: string[]; pcsWithoutHoldet: string[]; riderFilesUnused: string[] };
}

export const riderMapPath = (root: string, race: string, year: number) => join(root, 'fixtures/rider-map', `${race}-${year}.json`);

export interface RiderMapIndex {
  file: RiderMapFile;
  byPersonId: Map<number, RiderMapEntry>;
  bySlug: Map<string, RiderMapEntry>;
  /** nameKey af holdet-navn, PCS-navn, PCS-slug og sæsonfilens navn → entry (kun entydige). */
  byNameKey: Map<string, RiderMapEntry>;
  byRiderFile: Map<string, RiderMapEntry>;
}

/** Kanonisk form-nøgle for en kortlagt rytter = holdet-navnets nameKey (det
 *  navn fladen slår op med), så fladens eksakte opslag rammer. */
export const canonicalKey = (e: RiderMapEntry) => nameKey(e.holdetName);

export function indexRiderMap(file: RiderMapFile, riderFileNames: Map<string, string> = new Map()): RiderMapIndex {
  const byPersonId = new Map<number, RiderMapEntry>(), bySlug = new Map<string, RiderMapEntry>(), byRiderFile = new Map<string, RiderMapEntry>();
  const nk = new Map<string, RiderMapEntry | null>();
  const addName = (k: string, e: RiderMapEntry) => { if (!k) return; const cur = nk.get(k); if (cur === undefined) nk.set(k, e); else if (cur !== e) nk.set(k, null); };
  for (const e of file.riders) {
    byPersonId.set(e.personId, e);
    if (e.pcsSlug) bySlug.set(e.pcsSlug, e);
    if (e.riderFile) byRiderFile.set(e.riderFile, e);
  }
  for (const e of file.riders) {
    addName(nameKey(e.holdetName), e);
    if (e.pcsName) addName(nameKey(e.pcsName), e);
    if (e.pcsSlug) addName(nameKey(e.pcsSlug.replace(/-/g, ' ')), e);
    if (e.riderFile && riderFileNames.get(e.riderFile)) addName(nameKey(riderFileNames.get(e.riderFile)!), e);
  }
  const byNameKey = new Map<string, RiderMapEntry>();
  for (const [k, e] of nk) if (e) byNameKey.set(k, e);
  return { file, byPersonId, bySlug, byNameKey, byRiderFile };
}

export function loadRiderMap(root: string, race: string, year: number, riderFileNames?: Map<string, string>): RiderMapIndex | null {
  const p = riderMapPath(root, race, year);
  if (!existsSync(p)) return null;
  return indexRiderMap(JSON.parse(readFileSync(p, 'utf8')), riderFileNames);
}

/** Navne i sæsonfilerne (filnavn → rider.name), til navne-indekset. */
export function riderFileNames(ridersDir: string, files: string[]): Map<string, string> {
  const m = new Map<string, string>();
  for (const f of files) { try { m.set(f, JSON.parse(readFileSync(join(ridersDir, f), 'utf8')).rider?.name ?? ''); } catch { /* valideres andetsteds */ } }
  return m;
}
