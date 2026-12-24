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
// IKKE MED (data mangler i etapefilerne):
//   · sammenlagt placering (GC 1–10) og trøjer (kræver dagligt klassement +
//     trøjebærere — kun 4 TdF 2026-etaper har gc)
//   · sen ankomst (−3k/min, maks −90k — kræver tidsafstande; filerne har kun
//     placering) → feltet uden for top-15 står i 0 i stedet for −30..−90k
//   · mellemspurter, KOM-point undervejs, mest angrebsivrige
import { PAY_STAGE, PTS_FINISH, PTS_KR, PAY_TEAM, PAY_TTT, PEN_DNF, PEN_DNS } from '../engine/rules';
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
