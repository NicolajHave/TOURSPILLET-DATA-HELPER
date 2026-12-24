// scripts/lib/gcGate.ts — PLAUSIBILITETS-GATEN for etapefilernes `gc`-felt
// (flyttet fra buildWeb, så buildWeb OG `npm run validate` bruger præcis
// samme regler — de findes kun her).
//
// Snippet'ens GC-fangst kan gribe den forkerte tabel (E8 fangede etape-/
// pointstillingen, E9 udbryder-orden; E15/E16 etaperesultatet). Regler:
//   1. Den fangede GC-LEDER skal være en troværdig sammenlagt-kandidat efter
//      modellens egen klatre+form-styrke (top-6), og ≥ 2 af GC-top-5 skal
//      genfindes i modellens GC-top-15.
//   2. LEDER-STABILITET: gul trøje skifter sjældent. Er den fangede leder =
//      etapens vinder OG ≠ forrige godkendte GC-leder, er det næsten altid
//      etaperesultatet (E15/E16: Evenepoel vandt, Pogačar stadig gul).
// NB: "GC-top-10 == etapens top-10" er IKKE i sig selv en afvisning — efter
// E14 var de faktisk identiske (bekræftet med gcSource=stage-14-gc), og en
// tidligere spejl-regel skød den ægte stilling ned. Spejlet rapporteres kun.
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { nameKey } from '../../src/engine/names';
import { EV_BETA } from '../../src/lib/evModel';
import { canonicalKey, type RiderMapIndex } from './riderMap';

export interface GcVerdict {
  stageNo: number;
  file: string;
  status: 'godkendt' | 'afvist' | 'mangler';
  reason: string;
  leaderName: string | null;
  /** GC-top-10 står i præcis samme rækkefølge som etapens top-10 (kun info). */
  mirrorsStage: boolean;
  gc: Array<{ rank: number; name: string }> | null;
}

export interface GcSelection {
  verdicts: GcVerdict[];
  accepted: { stageNo: number; gc: Array<{ rank: number; name: string }> } | null;
  /** gc-navne der kun kunne kobles via fuzzy (ikke i tabellen) — ADVARSEL. */
  fuzzyNames: string[];
}

interface ModelRider { key: string; form: number; fit: Record<string, number> }

/** TdF 2026-etapefilerne i pcsDir (filnavn-orden efter etapenummer) → gaten. */
export function selectActualGc(pcsDir: string, riders: ModelRider[], map: RiderMapIndex | null): GcSelection {
  const files: GcStageFile[] = [];
  const stageFiles = readdirSync(pcsDir)
    .map((x) => x.match(/^tour-de-france-2026-stage-(\d+)\.json$/))
    .filter(Boolean)
    .sort((a, b) => Number(a![1]) - Number(b![1]));
  for (const sf of stageFiles) {
    let j: any; try { j = JSON.parse(readFileSync(join(pcsDir, sf![0]), 'utf8')); } catch { continue; }
    files.push({ stageNo: Number(sf![1]), file: sf![0], json: j });
  }
  return selectActualGcFrom(files, riders, map);
}

/** Én etapefil til gaten (allerede parset). */
export interface GcStageFile { stageNo: number; file: string; json: any }

/** Selve gaten på allerede indlæste etapefiler (stigende etapenummer). Delt af
 *  buildWeb/valideringen (via selectActualGc) og backtest:multi (som kun giver
 *  etaper FØR den forudsagte — no-lookahead). */
export function selectActualGcFrom(files: GcStageFile[], riders: ModelRider[], map: RiderMapIndex | null): GcSelection {
  const gcStrengthKeys = riders
    .map((r) => ({ key: r.key, s: r.form + EV_BETA * (0.7 * (r.fit['mountain'] || 0) + 0.3 * (r.fit['itt'] || 0)) }))
    .sort((a, b) => b.s - a.s)
    .map((x) => x.key);
  const modelTop = (n: number) => new Set(gcStrengthKeys.slice(0, n));
  const riderKeySet = new Set(riders.map((r) => r.key));
  const fuzzyNames: string[] = [];
  // navn → form-nøgle: koblingstabel (PCS-/holdet-navn) først, så eksakt, så
  // den gamle token-delmængde-fallback (med advarsel).
  const matchKey = (name: string): string | null => {
    const k = nameKey(name);
    const e = map?.byNameKey.get(k);
    if (e && riderKeySet.has(canonicalKey(e))) return canonicalKey(e);
    if (riderKeySet.has(k)) return k;
    const toks = k.split(' ');
    const hit = riders.find((r) => { const rk = r.key.split(' '); return rk.every((t) => toks.includes(t)) || toks.every((t) => rk.includes(t)); });
    if (hit && map) fuzzyNames.push(`"${name}" → "${hit.key}"`);
    return hit ? hit.key : null;
  };
  const top6 = modelTop(6), top15 = modelTop(15);
  let acceptedLeaderKey: string | null = null;
  let accepted: GcSelection['accepted'] = null;
  const verdicts: GcVerdict[] = [];
  for (const sf of files) {
    const j = sf.json;
    const stageNo = sf.stageNo;
    const hasResults = Array.isArray(j.results) && j.results.some((r: any) => r.rank != null);
    if (!Array.isArray(j.gc) || !j.gc.length) {
      if (hasResults) verdicts.push({ stageNo, file: sf.file, status: 'mangler', reason: j.gcSource ? String(j.gcSource) : (('gc' in j) ? 'gc = null' : 'ingen gc-felt (ældre snippet)'), leaderName: null, mirrorsStage: false, gc: null });
      continue;
    }
    const leaderKey = matchKey(j.gc[0].name);
    const overlap = j.gc.slice(0, 5).map((g: any) => matchKey(g.name)).filter((k: string | null) => k && top15.has(k)).length;
    const winnerKey = Array.isArray(j.results) && j.results[0] ? matchKey(j.results[0].riderName || '') : null;
    const stageTop = (j.results || []).filter((r: any) => r.rank != null).sort((a: any, b: any) => a.rank - b.rank).slice(0, 10).map((r: any) => nameKey(r.riderName || ''));
    const gcTop = j.gc.slice(0, 10).map((g: any) => nameKey(g.name));
    const mirrorsStage = gcTop.length >= 5 && gcTop.every((k: string, i: number) => k === stageTop[i]);
    const looksLikeStageResult = leaderKey != null && winnerKey != null && leaderKey === winnerKey && acceptedLeaderKey != null && leaderKey !== acceptedLeaderKey;
    const base = { stageNo, file: sf.file, leaderName: j.gc[0].name, mirrorsStage, gc: j.gc };
    if (!leaderKey || !top6.has(leaderKey) || overlap < 2) {
      verdicts.push({ ...base, status: 'afvist', reason: `leder "${j.gc[0].name}" er ikke en troværdig GC-leder (${overlap}/5 af top-5 blandt modellens GC-favoritter)` });
      continue;
    }
    if (looksLikeStageResult) {
      verdicts.push({ ...base, status: 'afvist', reason: `leder "${j.gc[0].name}" = etapens vinder OG ≠ forrige GC-leder → snippet fangede etaperesultatet, ikke stillingen` });
      continue;
    }
    verdicts.push({ ...base, status: 'godkendt', reason: `leder ${j.gc[0].name}, ${overlap}/5 overlap${mirrorsStage ? ' (top-10 = etapens top-10; tilladt — se E14)' : ''}` });
    accepted = { stageNo, gc: j.gc }; acceptedLeaderKey = leaderKey;
  }
  return { verdicts, accepted, fuzzyNames };
}
