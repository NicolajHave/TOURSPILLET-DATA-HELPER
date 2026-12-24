// src/backtest/evaluate.ts — kør motoren på én etape UDEN viden om etapen
// eller noget senere, og mål den mod det faktiske resultat.
//
// predictStage læser KUN: form-historik dateret < etapens dato, feltet
// (startliste minus udgåede på tidligere etaper — eller et holdet-snapshot
// fra før etapen), og (valgfrit, kun TdF 2026) samlet stilling fra etapefiler
// med lavere etapenummer. Etapens egen resultatliste bruges ALDRIG her.
// scoreStage er det eneste sted, etapens resultat læses.
import { prepareSnap, computeBoard, nameKey, type Board, type FormSnapshot, type Row } from '../engine';
import { EV_BETA, WIN_PROB_GAMMA, WIN_PROB_GAMMA_BY_PROFILE, DNF_RATE_BY_PROFILE } from '../lib/evModel';
import { selectActualGcFrom, type GcStageFile } from '../../scripts/lib/gcGate';
import type { RiderMapIndex } from '../../scripts/lib/riderMap';
import type { Dataset, StageData } from './dataset';
import { stagesOf } from './dataset';
import { formAsOf, type FormAsOf, type HistoryIndex, type RiderIdentity } from './history';
import { neutralField, neutralRaw } from './field';
import { fullRuleKr, type FullRuleKr, type RuleCoverage, type RulePart } from './ruleKr';
import { spearman, r3 } from './stats';

/** Syntetiske person-id'er for ryttere uden holdet-id (stabile: sorteret slug-indeks). */
export const SYN_ID_BASE = 10_000_000;

export type FieldMode = 'neutral' | 'holdet';

export interface Identity {
  of: (slug: string) => RiderIdentity;
  slugOfId: Map<number, string>;
}

/** Identitet pr. slug. holdet-tilstand: koblingstabellens personId (holdet-
 *  snapshottets id); ellers syntetisk id. Nøgle/navn = holdet-navnet for
 *  kortlagte ryttere (samme kanoniske nøgle som buildWeb), ellers PCS-navnet. */
export function makeIdentity(ds: Dataset, idx: HistoryIndex, mode: FieldMode): Identity {
  const synIdx = new Map(idx.slugs.map((s, i) => [s, i]));
  const cache = new Map<string, RiderIdentity>();
  const slugOfId = new Map<number, string>();
  const of = (slug: string): RiderIdentity => {
    const hit = cache.get(slug);
    if (hit) return hit;
    const e = ds.map?.bySlug.get(slug);
    const name = e ? e.holdetName : (idx.nameOf.get(slug) ?? slug.replace(/-/g, ' '));
    const personId = mode === 'holdet' && e ? e.personId : SYN_ID_BASE + (synIdx.get(slug) ?? synIdx.size + cache.size);
    const id = { personId, key: nameKey(name), name };
    cache.set(slug, id); slugOfId.set(personId, slug);
    return id;
  };
  for (const s of idx.slugs) of(s);
  return { of, slugOfId };
}

export interface Prediction {
  stage: StageData;
  board: Board;
  form: FormAsOf;
  identity: Identity;
  raw: any;
  /** etapen hvis samlede stilling blev brugt (kun TdF 2026, actualGc=true). */
  gcFromStage: number | null;
}

export interface PredictOptions {
  field: FieldMode;
  /** holdet-snapshot (kræves for field='holdet'). */
  holdetRaw?: any;
  /** brug faktisk samlet stilling fra tidligere TdF 2026-etaper (som buildWeb). */
  actualGc: boolean;
  /** PCS-ryttertyper kun fra rytterfiler hentet før etapens dato. */
  specGuard?: boolean;
}

export function predictStage(ds: Dataset, idx: HistoryIndex, stage: StageData, opts: PredictOptions): Prediction {
  const identity = makeIdentity(ds, idx, opts.field);
  const form = formAsOf(idx, stage.date, identity.of, { specGuard: opts.specGuard ?? true });
  let raw: any;
  if (opts.field === 'holdet') {
    if (!opts.holdetRaw) throw new Error('field=holdet kræver holdetRaw');
    raw = opts.holdetRaw;
  } else {
    raw = neutralRaw(neutralField(ds, stage.raceId, stage.stageNo), (s) => identity.of(s).personId, (s) => identity.of(s).name);
  }
  let actualGc: FormSnapshot['actualGc'] = null, gcFromStage: number | null = null;
  if (opts.actualGc && stage.raceId === 'tour-de-france-2026') {
    const files: GcStageFile[] = stagesOf(ds, stage.raceId)
      .filter((s) => s.stageNo < stage.stageNo && s.raw && s.file)
      .map((s) => ({ stageNo: s.stageNo, file: s.file!, json: s.raw }));
    const sel = selectActualGcFrom(files, form.riders, ds.map as unknown as RiderMapIndex);
    if (sel.accepted) {
      gcFromStage = sel.accepted.stageNo;
      actualGc = sel.accepted.gc.map((g) => {
        const e = ds.map?.byNameKey.get(nameKey(g.name));
        return { rank: g.rank, name: g.name, personId: e && e.pcsSlug ? identity.of(e.pcsSlug).personId : null, key: e ? nameKey(e.holdetName) : null };
      });
    }
  }
  const snap = prepareSnap({
    generatedAt: form.asOf ?? stage.date, holdetSnapshotFile: null, races: [], evBeta: EV_BETA,
    winProbGamma: WIN_PROB_GAMMA, winProbGammaByProfile: WIN_PROB_GAMMA_BY_PROFILE, dnfRateByProfile: DNF_RATE_BY_PROFILE,
    route: null, actualGc, riders: form.riders,
  } as FormSnapshot);
  // Neutral: identitet er ENTYDIG via id → ingen navne-fuzzy (en rytter uden
  // historik må ikke arve en navnefælles rytters form).
  if (opts.field === 'neutral') { snap.byKey = {}; snap._R = []; }
  const board = computeBoard(snap, raw, { profile: stage.profile, finale: 'boulevard', excluded: new Set(), jerseys: () => ({}) });
  return { stage, board, form, identity, raw, gcFromStage };
}

/** Hvilke historik-profiler motorens styrke på en profil læser (strength.ts:
 *  break = bjerg+break-blend, punch_steep = punch+max(bjerg, break), TTT =
 *  holdets ITT-motorer). */
export const PROFILE_INPUTS: Record<string, string[]> = {
  sprint: ['sprint'], punch: ['punch'], punch_steep: ['punch', 'mountain', 'break'], break: ['mountain', 'break'],
  mountain: ['mountain'], itt: ['itt'], ttt: ['itt'],
};

/** kr = regel-kr med de dele, etapen har felter til; stageKr = kun etapedelen (findes altid). */
export interface CaptainPick { name: string; slug: string | null; kr: number | null; stageKr: number | null; place: number | string | null }

export interface StageScore {
  raceId: string;
  stageNo: number;
  date: string;
  profile: string;
  n: number;
  rho: number | null;
  top10hit: number;
  randTop10: number | null;
  winner: string | null;
  winnerModelRank: number | null;
  /** andel af feltet (i mål-listen) med ≥1 hhv. ≥3 resultater før etapen. */
  cov1: number | null;
  cov3: number | null;
  /** andel af feltet med ≥1 tidligere resultat på en profil, etapens styrke
   *  bygger på (PROFILE_INPUTS) — 0 = modellen er blind for profilen. */
  covProfile: number | null;
  /** fladens kaptajn: max forventet SAMLET vækst (expΔ + GC + trøjer). */
  captain: CaptainPick | null;
  /** etape-kaptajn: max expΔ (uden GC) — det regel-kr faktisk måler. */
  stageCaptain: CaptainPick | null;
  formCaptain: CaptainPick | null;
  hindsight: CaptainPick | null;
  /** højeste regel-kr i feltet, når kun etapedelen tælles. */
  hindsightStage: CaptainPick | null;
  /** hvor meget af regel-kr etapens felter rækker til. */
  ruleCoverage: RuleCoverage;
  ruleParts: RulePart[];
}

/** Forrige etape i løbet til dagens point: E(N−1), eller null hvis den mangler. */
export function ruleContext(ds: Dataset, st: StageData): { prev: StageData | null; isFirst: boolean } {
  const all = stagesOf(ds, st.raceId);
  return { prev: all.find((s) => s.stageNo === st.stageNo - 1) ?? null, isFirst: all[0]?.stageNo === st.stageNo && st.stageNo <= 1 };
}

const pickOf = (row: Row | null | undefined, slugOf: (r: Row) => string | null, kr: Map<string, FullRuleKr>, rankOf: Map<string, number | null>, statusOf: Map<string, string>): CaptainPick | null => {
  if (!row) return null;
  const slug = slugOf(row);
  const v = slug ? kr.get(slug) : undefined;
  const rk = slug ? rankOf.get(slug) : undefined;
  return { name: row.name, slug, kr: v ? v.kr : null, stageKr: v ? v.stageKr : null, place: rk != null ? rk : slug && statusOf.has(slug) ? statusOf.get(slug)! : null };
};

/** Mål én forudsigelse mod etapens faktiske resultat (samme definitioner som
 *  scripts/backtest.ts: ev = afrundet expΔ, ikke-fuldførte = sidstepladsen,
 *  ρ = Spearman(ev, −placering)). `knownIds` = id'erne i feltgrundlaget (til
 *  backtest.ts' nFin: placerede ryttere, der kan kobles). */
export function scoreStage(stage: StageData, board: Board, slugOfId: Map<number, string>, form: FormAsOf | null, ctx: { prev: StageData | null; isFirst: boolean } = { prev: null, isFirst: false }): StageScore {
  const slugOf = (r: Row) => slugOfId.get(r.personId) ?? null;
  const rankOf = new Map<string, number | null>(), statusOf = new Map<string, string>();
  for (const r of stage.results) { rankOf.set(r.slug, r.rank); statusOf.set(r.slug, r.status); }
  const known = new Set([...board.rows, ...board.out].map(slugOf).filter(Boolean) as string[]);
  let nFin = 0; for (const r of stage.results) if (r.rank != null && known.has(r.slug)) nFin++;
  const lastPlace = nFin + 1;
  const inRace = board.rows.filter((r) => { const s = slugOf(r); return s != null && rankOf.has(s); });
  const ev = (r: Row) => Math.round(r.ev!);
  const act = (r: Row) => rankOf.get(slugOf(r)!) ?? lastPlace;
  const rho = inRace.length > 1 ? r3(spearman(inRace.map(ev), inRace.map((r) => -act(r)))) : null;
  const byEv = [...inRace].sort((a, b) => ev(b) - ev(a));
  const top10 = new Set(inRace.filter((r) => (rankOf.get(slugOf(r)!) ?? Infinity) <= 10));
  const top10hit = byEv.slice(0, 10).filter((r) => top10.has(r)).length;
  const winner = inRace.find((r) => rankOf.get(slugOf(r)!) === 1) ?? null;
  const { kr, coverage, parts } = fullRuleKr(stage, ctx.prev, ctx.isFirst);
  const krOf = (r: Row) => kr.get(slugOf(r)!)?.kr ?? -Infinity;
  const hind = inRace.length ? inRace.reduce((a, b) => (krOf(b) > krOf(a) ? b : a), inRace[0]) : null;
  const stageKrOf = (r: Row) => kr.get(slugOf(r)!)?.stageKr ?? -Infinity;
  const hindStage = inRace.length ? inRace.reduce((a, b) => (stageKrOf(b) > stageKrOf(a) ? b : a), inRace[0]) : null;
  // REFERENCE: stærkeste rå form uanset profil (ved lighed: boardets rækkefølge)
  const elig = board.eligible;
  const formCap = elig.length ? elig.reduce((a, b) => (b.form > a.form ? b : a), elig[0]) : null;
  // ETAPE-kaptajn: max expΔ (ved lighed: form, så boardets rækkefølge)
  const stageCap = elig.length ? elig.reduce((a, b) => (b.ev! > a.ev! || (b.ev === a.ev && b.form > a.form) ? b : a), elig[0]) : null;
  let cov1: number | null = null, cov3: number | null = null, covProfile: number | null = null;
  if (form && inRace.length) {
    const ns = inRace.map((r) => form.nBySlug.get(slugOf(r)!) ?? 0);
    cov1 = r3(ns.filter((x) => x >= 1).length / ns.length);
    cov3 = r3(ns.filter((x) => x >= 3).length / ns.length);
    const inputs = PROFILE_INPUTS[stage.profile] ?? [stage.profile];
    const np = inRace.map((r) => { const m = form.nProfBySlug.get(slugOf(r)!) ?? {}; return inputs.reduce((s, p) => s + (m[p] || 0), 0); });
    covProfile = r3(np.filter((x) => x >= 1).length / np.length);
  }
  return {
    raceId: stage.raceId, stageNo: stage.stageNo, date: stage.date, profile: stage.profile,
    n: inRace.length, rho, top10hit, randTop10: inRace.length ? r3(100 / inRace.length) : null,
    winner: winner ? winner.name : null, winnerModelRank: winner ? byEv.indexOf(winner) + 1 : null,
    cov1, cov3, covProfile,
    captain: pickOf(board.captain, slugOf, kr, rankOf, statusOf),
    stageCaptain: pickOf(stageCap, slugOf, kr, rankOf, statusOf),
    formCaptain: pickOf(formCap, slugOf, kr, rankOf, statusOf),
    hindsight: pickOf(hind, slugOf, kr, rankOf, statusOf),
    hindsightStage: pickOf(hindStage, slugOf, kr, rankOf, statusOf),
    ruleCoverage: coverage, ruleParts: parts,
  };
}
