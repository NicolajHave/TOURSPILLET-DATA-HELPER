// src/backtest/ruleKr.ts — REGEL-KR: den del af en rytters dagsvækst efter de
// officielle regler (docs/RULES.md, ruleset 117), der kan regnes ud fra de
// data vi har for ALLE løb (placering + status + hold pr. rytter).
//
// MED:
//   · etapeplacering 1–15 (PAY_STAGE)
//   · målpoint × 3.000 kr efter motorens pointskala pr. profil (PTS_FINISH —
//     TdF-skalaen; plads 2–15 på flade etaper er ubekræftet for 2026, se rules.ts)
//   · holdbonus: etapens 3 første FORSKELLIGE hold i mål → 60/30/20k til alle
//     holdets ryttere, der kom i mål (samme tolkning som motorens MC)
//   · TTT: holdplads 1–5 (rækkefølgen af hvert holds første rytter) → 200/150/
//     100/50/25k til alle holdets ryttere i mål; ingen individuel tabel
//   · udgået: DNF −50k, DNS −100k; OTL/DSQ regnes som DNF (−50k — antagelse)
// Det er ETAPEDELEN (stageRuleKr) og findes for alle etaper. fullRuleKr lægger
// resten til, NÅR etapefilen har felterne (fixtures/pcs-history fra "Hent helt
// løb"; TdF 2026 E14/E17/E18 har en samlet stilling, top-10):
//   · sammenlagt 1–10 + gul trøje
//   · point-/bjerg-/ungdomstrøje til BÆREREN (udledt: lederen, medmindre han
//     bærer en højere trøje — gul > point > bjerg > ungdom — så den næste)
//   · dagens faktiske spurt-/bjergpoint = klassementets point efter etapen minus
//     efter forrige etape (erstatter de skønnede målpoint)
//   · sen ankomst (−3k pr. helt minut, maks −90k; ikke på holdtidskørsel)
//   · mest angrebsivrige; holdtidskørsel efter den faktiske holdrangering
// "fuld" = klassement + trøjer + dagens point + sen ankomst er alle med.
import { PAY_STAGE, PTS_FINISH, PTS_KR, PAY_TEAM, PAY_TTT, PEN_DNF, PEN_DNS, GC_DAILY, YELLOW, JERSEY_KR } from '../engine/rules';
import type { StageData } from './dataset';

export interface RuleKr { kr: number; place: number; points: number; team: number; ttt: number; penalty: number }

const OUT_DNF = new Set(['DNF', 'OTL', 'DSQ']);

/** slug → regel-kr for alle rækker i etapens resultat. */
export function stageRuleKr(st: Pick<StageData, 'profile' | 'results'>): Map<string, RuleKr> {
  const out = new Map<string, RuleKr>();
  const fin = st.results.filter((r) => r.rank != null).sort((a, b) => a.rank! - b.rank!);
  // holdorden i mål (første rytter pr. hold)
  const teamOrder: string[] = [];
  for (const r of fin) if (r.team && !teamOrder.includes(r.team)) teamOrder.push(r.team);
  const ttt = st.profile === 'ttt';
  const pts = PTS_FINISH[st.profile] || PTS_FINISH.break;
  for (const r of st.results) {
    const v: RuleKr = { kr: 0, place: 0, points: 0, team: 0, ttt: 0, penalty: 0 };
    if (r.rank != null) {
      if (!ttt && r.rank <= 15) { v.place = PAY_STAGE[r.rank - 1]; v.points = PTS_KR * (pts[r.rank - 1] || 0); }
      const ti = r.team ? teamOrder.indexOf(r.team) : -1;
      if (ttt) v.ttt = ti >= 0 && ti < PAY_TTT.length ? PAY_TTT[ti] : 0;
      else v.team = ti >= 0 && ti < PAY_TEAM.length ? PAY_TEAM[ti] : 0;
    } else if (r.status === 'DNS') v.penalty = -PEN_DNS;
    else if (OUT_DNF.has(r.status)) v.penalty = -PEN_DNF;
    v.kr = v.place + v.points + v.team + v.ttt + v.penalty;
    out.set(r.slug, v);
  }
  return out;
}

/** docs/RULES.md §Trøjer / §Sen ankomst (findes ikke som konstanter i motoren). */
const COMBATIVE_KR = 50000, LATE_PER_MIN = 3000, LATE_MAX = 90000;

export type RulePart = 'klassement' | 'trøjer' | 'point' | 'sen ankomst' | 'angrebsivrige' | 'holdtider';
export type RuleCoverage = 'fuld' | 'delvis' | 'etapedel';
export interface FullRuleKr extends RuleKr { gc: number; jerseys: number; late: number; combative: number; /** kun etapedelen (stageRuleKr) */ stageKr: number }

type StageFor = Pick<StageData, 'profile' | 'results' | 'extra'>;

/** Point pr. rytter på dagen (spurt + bjerg), eller null hvis de ikke kan regnes ud. */
function dayPoints(st: StageFor, prev: StageFor | null, isFirst: boolean): Map<string, number> | null {
  const out = new Map<string, number>();
  for (const k of ['points', 'kom'] as const) {
    const now = st.extra?.[k], before = isFirst ? [] : prev?.extra?.[k];
    if (!now || !before || now.some((x) => x.points == null) || before.some((x) => x.points == null)) return null;
    const b = new Map(before.map((x) => [x.slug, x.points!]));
    for (const x of now) out.set(x.slug, (out.get(x.slug) ?? 0) + Math.max(0, x.points! - (b.get(x.slug) ?? 0)));
  }
  return out;
}

/** Trøjebærere ud fra stillingerne; null hvis klassementet eller en stilling mangler. */
export function jerseyWearers(st: StageFor): { green: string | null; polka: string | null; white: string | null } | null {
  const e = st.extra;
  if (!e?.gc || !e.points || !e.kom || !e.youth) return null;
  const worn = new Set([e.gc.find((g) => g.rank === 1)?.slug]);
  const next = (xs: Array<{ slug: string }>) => { const s = xs.find((x) => !worn.has(x.slug))?.slug ?? null; if (s) worn.add(s); return s; };
  return { green: next(e.points), polka: next(e.kom), white: next(e.youth) };
}

/** Hele regel-kr, så langt felterne rækker. prev = forrige etape i løbet (null hvis den mangler). */
export function fullRuleKr(st: StageFor, prev: StageFor | null, isFirst: boolean): { kr: Map<string, FullRuleKr>; parts: RulePart[]; coverage: RuleCoverage } {
  const base = stageRuleKr(st);
  const e = st.extra, ttt = st.profile === 'ttt';
  const pts = dayPoints(st, prev, isFirst), wear = jerseyWearers(st);
  const parts: RulePart[] = [];
  if (e?.gc) parts.push('klassement');
  if (wear) parts.push('trøjer');
  if (pts) parts.push('point');
  if (e?.gapSec && !ttt) parts.push('sen ankomst');
  if (e?.combative) parts.push('angrebsivrige');
  // holdnavnene skal kunne kobles til resultatlistens, ellers beholdes rækkefølgen i mål
  const tttTeams = ttt && e?.tttTeams && e.tttTeams.slice(0, 5).every((t) => st.results.some((r) => r.team === t)) ? e.tttTeams : null;
  if (tttTeams) parts.push('holdtider');
  const out = new Map<string, FullRuleKr>();
  for (const r of st.results) {
    const b = base.get(r.slug)!;
    const v: FullRuleKr = { ...b, gc: 0, jerseys: 0, late: 0, combative: 0, stageKr: b.kr };
    if (r.rank != null) { // klassement, trøjer og point gives kun til ryttere, der gennemførte
      const g = e?.gc?.find((x) => x.slug === r.slug)?.rank;
      if (g != null && g <= GC_DAILY.length) v.gc = GC_DAILY[g - 1] + (g === 1 ? YELLOW : 0);
      if (wear) v.jerseys = (wear.green === r.slug ? JERSEY_KR.green : 0) + (wear.polka === r.slug ? JERSEY_KR.polka : 0) + (wear.white === r.slug ? JERSEY_KR.white : 0);
      const gap = !ttt ? e?.gapSec?.[r.slug] : undefined;
      if (gap != null) v.late = -Math.min(LATE_MAX, LATE_PER_MIN * Math.floor(gap / 60)) || 0;
      if (tttTeams) { const i = tttTeams.indexOf(r.team ?? ''); v.ttt = i >= 0 && i < PAY_TTT.length ? PAY_TTT[i] : 0; }
    }
    if (pts) v.points = PTS_KR * (pts.get(r.slug) ?? 0);
    if (e?.combative === r.slug) v.combative = COMBATIVE_KR;
    v.kr = v.place + v.points + v.team + v.ttt + v.penalty + v.gc + v.jerseys + v.late + v.combative;
    out.set(r.slug, v);
  }
  const full = !!e?.gc && !!wear && !!pts && (ttt || !!e.gapSec);
  return { kr: out, parts, coverage: full ? 'fuld' : parts.length ? 'delvis' : 'etapedel' };
}
