// src/backtest/field.ts — feltgrundlaget motoren regner på.
//
// Motoren (computeBoard) tager et holdet /players-svar. Hvad den bruger det til:
//   · HVEM er i feltet: items[] minus isOut (= sandsynlighedsmassen i MC'en,
//     holdbonus-fordelingen og GC-modellen)
//   · hold (teamId) → holdbonus og TTT-holdstyrke
//   · personId + navn → kobling til form-rytteren
//   · price: KUN tiebreak i TTT-kryds-rækkefølgen (finisherOrder: punch-styrke
//     først, pris ved lighed) + perMio/transfer (ikke i ρ eller kaptajnvalg)
//   · popularity (ejerandel): KUN leverage (lev) og varians-alternativet —
//     ikke styrke, ikke expΔ, ikke kaptajnen (max evGrowth, tiebreak form)
// NEUTRALT feltgrundlag (løb uden holdet-data): startlisten = rytterne i
// etape 1's resultatliste (identitet+hold, aldrig placering), minus ryttere
// der er udgået (DNF/DNS/OTL/DSQ eller mangler) på en tidligere etape. Pris =
// 0 og ejerandel = 0 for alle. Det der dermed MANGLER: (1) TTT-tiebreak på
// pris mellem holdkammerater uden form, (2) leverage/ejerandel (ikke målt her),
// (3) holdet-snapshottets isOut for ryttere der meldes ude FØR start af en
// etape (vi ser først udgåelsen i etapens egen resultatliste).
import type { Dataset, ResultRow } from './dataset';
import { stagesOf } from './dataset';

export const OUT_STATUSES = new Set(['DNF', 'DNS', 'OTL', 'DSQ']);

export interface FieldRider { slug: string; name: string; team: string }

/** Startliste for løbet = første etape med en resultatliste (kun identitet +
 *  hold). SORTERET PÅ SLUG: resultatlistens rækkefølge ER placeringen, og
 *  motoren bryder lige styrke (fx koldstart, hvor ingen har form) på feltets
 *  rækkefølge — uden sortering lækkede etape 1's resultat ind i etape 1's
 *  forudsigelse (fanget af no-lookahead-testen). */
export function startlist(ds: Dataset, raceId: string): FieldRider[] {
  const first = stagesOf(ds, raceId).find((s) => s.results.length > 0);
  if (!first) return [];
  const bySlug = new Map<string, FieldRider>();
  for (const r of first.results) if (!bySlug.has(r.slug)) bySlug.set(r.slug, { slug: r.slug, name: r.name, team: r.team ?? '?' });
  return [...bySlug.values()].sort((a, b) => (a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0));
}

/** Feltet morgenen før etape `stageNo`: startlisten minus ryttere udgået på en
 *  TIDLIGERE etape (kun etaper < stageNo læses — no-lookahead). */
export function neutralField(ds: Dataset, raceId: string, stageNo: number): FieldRider[] {
  const sl = startlist(ds, raceId);
  const out = new Set<string>();
  for (const st of stagesOf(ds, raceId)) {
    if (st.stageNo >= stageNo) break;
    if (!st.results.length) continue;
    const listed = new Set(st.results.map((r: ResultRow) => r.slug));
    for (const r of st.results) if (OUT_STATUSES.has(r.status)) out.add(r.slug);
    // en etape med placeringer, hvor rytteren slet ikke står = ikke startet
    if (st.usable) for (const f of sl) if (!listed.has(f.slug)) out.add(f.slug);
  }
  return sl.filter((f) => !out.has(f.slug));
}

/** Holdet-lignende /players-svar for et felt (pris 0, ejerandel 0). */
export function neutralRaw(field: FieldRider[], idOf: (slug: string) => number, nameOf: (slug: string) => string) {
  const teamNames = [...new Set(field.map((f) => f.team))].sort();
  const teams: Record<number, { name: string }> = {};
  teamNames.forEach((t, i) => { teams[i + 1] = { name: t }; });
  const persons: Record<number, { firstName: string; lastName: string }> = {};
  const items = field.map((f) => {
    const personId = idOf(f.slug);
    persons[personId] = { firstName: nameOf(f.slug), lastName: '' };
    return { personId, teamId: teamNames.indexOf(f.team) + 1, price: 0, popularity: 0, isOut: false };
  });
  return { items, _embedded: { persons, teams } };
}

