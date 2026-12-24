// src/engine/board.ts — kandidat-boardet: beregningsdelen af fladens compute()
// (flyttet 1:1; rendering/DOM bliver i public/index.html).
import type { EngineContext, FormSnapshot, Row } from './types';
import { createContext, dnfFor } from './context';
import { matchForm } from './names';
import { valueOfRank, TEAM_KR, DNF_PEN } from './rules';
import { strengthOn, tttTeamStrength, teamWinProb, tttEngine } from './strength';
import { plMonteCarlo, tttMonteCarlo } from './montecarlo';
import { gcDayOf } from './gc';

export interface BoardOptions {
  profile: string;
  /** sprint-finale: 'boulevard' | 'teknisk' | 'opad' (kun brugt på sprint). */
  finale?: string;
  /** ⚑-udelukkede rytternavne. */
  excluded?: Set<string>;
  /** trøjebærere {green, polka, white}; læses ved hvert opslag. */
  jerseys?: () => Record<string, string>;
}

export interface Board {
  ctx: EngineContext;
  rows: Row[];
  profile: string;
  ttt: boolean;
  lowConf: boolean;
  eligible: Row[];
  captain: Row | null;
  varAlt: Row | null;
}

/** holdet /players-svar + form-snapshot → fuldt beregnet kandidat-felt. */
export function computeBoard(snap: FormSnapshot, raw: any, opts: BoardOptions): Board {
  const persons = raw._embedded?.persons || {}, teams = raw._embedded?.teams || {};
  const profile = opts.profile, beta = snap.evBeta;
  const excluded = opts.excluded || new Set<string>();

  const rows: Row[] = (raw.items || []).filter((i: any) => !i.isOut).map((i: any) => {
    const p = persons[i.personId] || {}; const name = `${p.firstName || ''} ${p.lastName || ''}`.trim();
    const m = matchForm(snap, name);
    const strength = m ? (m.form + beta * (m.fit[profile] || 0)) : 0;
    return { name, personId: i.personId, team: teams[i.teamId]?.name || '', own: i.popularity ?? 0, price: i.price, strength, hasForm: !!m, ex: excluded.has(name), form: m ? m.form : 0, fitObj: m ? m.fit : null, spec: m ? (m.spec || null) : null };
  });
  // field + caches SKAL sættes før sort/EV-loop (teamWinProb + TTT-hold læser feltet)
  const ctx = createContext(snap, rows, opts.jerseys);
  // Profil-styrke fra den fælles kilde (break: GC-demotion+specialist;
  // mountain: sprinter-renhed). Skal ske EFTER feltet er sat
  // (breakGcLeaders læser hele feltet).
  if (profile === 'break' || profile === 'mountain') rows.forEach((r) => { r.strength = strengthOn(ctx, r, profile); });
  // FINALE-TYPE (fundamental-input, kun sprint): teknisk bykerne → tog/
  // positionering vægtes op (sum af 2 stærkeste holdkammeraters sprint-styrke
  // × 0,2 — E5-backtest viste at en GENEREL togvægt skader, så den aktiveres
  // KUN når ruteanalysen siger teknisk finale); opad-drag → 30 % punch-evne
  // blandes ind. Boulevard = ren tophastighed (uændret).
  const finale = opts.finale || 'boulevard';
  if (profile === 'sprint' && finale !== 'boulevard') {
    if (finale === 'teknisk') {
      const byTeam = new Map<string, number[]>();
      rows.forEach((r) => { if (!byTeam.has(r.team)) byTeam.set(r.team, []); byTeam.get(r.team)!.push(r.strength); });
      byTeam.forEach((v) => v.sort((a, b) => b - a));
      rows.forEach((r) => {
        const others = [...byTeam.get(r.team)!];
        others.splice(others.indexOf(r.strength), 1); // fjern rytterens egen (pre-modifier) styrke
        r.strength += 0.2 * ((others[0] || 0) + (others[1] || 0));
      });
    } else if (finale === 'opad') {
      rows.forEach((r) => { if (r.fitObj) r.strength = r.form + beta * (0.7 * (r.fitObj.sprint || 0) + 0.3 * (r.fitObj.punch || 0)); });
    }
  }
  const ttt = profile === 'ttt';
  if (ttt) {
    // TTT: predRank = forventet GC-plads efter etapen (kryds-rækkefølge:
    // holdorden × dyreste-forrest). Payout via tttMonteCarlo (officielle regler).
    const T = tttTeamStrength(ctx);
    rows.forEach((r) => { r.predRank = T.riderRank.get(r) || 999; r.teamRank = T.rank.get(r.team) || 99; });
    rows.sort((a, b) => a.predRank! - b.predRank!);
    tttMonteCarlo(ctx, rows);
  } else {
    rows.sort((a, b) => b.strength - a.strength);
    plMonteCarlo(ctx, rows, profile); // sætter evPlace/sigma/pWin/pTop15
  }
  rows.forEach((r, idx) => {
    if (!ttt) r.predRank = idx + 1;
    r.fitP = ttt ? 0 : (r.fitObj ? (r.fitObj[profile] || 0) : 0);
    r.twp = teamWinProb(ctx, r.team, profile);
    r.evDet = valueOfRank(r.predRank!, profile) + TEAM_KR * r.twp;
    // DNF-hazard (empirisk pr. profil); straf = blended DNF/DNS (officielt −50k/−100k).
    // Holdbonus (60/30/20k ≈ 110k·P) gælder kun normale etaper — TTT'ens holdkanal ER payouten.
    r.pDnf = dnfFor(ctx, profile);
    const gross = ttt ? r.evPlace! : r.evPlace! + TEAM_KR * r.twp;
    r.ev = (1 - r.pDnf) * gross + r.pDnf * (-DNF_PEN);
    // Leverage for ALLE (også negativ expΔ): ev·(1−ejer) = din forventede
    // bevægelse RELATIVT til feltet. Negativ expΔ × høj ejerandel ≈ 0 (feltet
    // taber det samme som dig); negativ × lav ejerandel = ægte relativt tab.
    r.lev = r.ev * (1 - r.own);
    r.perMio = r.price > 0 ? r.ev / (r.price / 1e6) : 0;
    r.gcDay = gcDayOf(ctx, r);
  });
  const eligible = rows.filter((r) => !r.ex);
  // Ved lige expΔ: på TTT foretræk holdets tempo-motor (Ganna-typen), ellers form.
  // TODO(bølge 2): kaptajnvalget ignorerer GC-indkomsten (gcDay), selv om
  // kaptajnbonus = vækst×1 inkl. GC-vækst (RULES.md §Kaptajnbonus).
  const capBetter = (b: Row, a: Row) => b.ev! > a.ev! || (b.ev === a.ev && (ttt ? tttEngine(ctx, b) > tttEngine(ctx, a) : b.form > a.form));
  const captain = eligible.length ? eligible.reduce((a, b) => (capBetter(b, a) ? b : a), eligible[0]) : null;

  const lowConf = profile === 'break' || profile === 'itt' || profile === 'ttt';
  // Varians-alternativ: blandt top-8 på expΔ, den med størst upside (ev+σ) og
  // LAVERE ejerskab end kaptajnen — #1-af-30k-spillet er varians ved lige EV.
  let varAlt: Row | null = null;
  if (captain && !ttt) {
    const top8 = [...eligible].sort((a, b) => b.ev! - a.ev!).slice(0, 8).filter((r) => r !== captain);
    const cand = top8.filter((r) => r.own < captain.own || captain.own === 0).sort((a, b) => (b.ev! + b.sigma!) - (a.ev! + a.sigma!))[0];
    if (cand && cand.ev! + cand.sigma! > captain.ev!) varAlt = cand;
  }
  return { ctx, rows, profile, ttt, lowConf, eligible, captain, varAlt };
}

/** Beslutnings-snapshottet fladen logger (window._decision) — afrundet. */
export function decisionRecord(board: Board) {
  const { rows, profile, lowConf, captain } = board;
  const exNames = rows.filter((r) => r.ex).map((r) => r.name);
  return {
    profile, lowConfidence: lowConf, modelCaptain: captain ? captain.name : null, excluded: exNames,
    candidates: rows.map((r) => ({ name: r.name, own: +(r.own).toFixed(4), price: r.price, ev: Math.round(r.ev!), sigma: Math.round(r.sigma || 0), pWin: +(r.pWin || 0).toFixed(3), gcDay: Math.round(r.gcDay || 0), lev: r.lev === -Infinity ? null : Math.round(r.lev!), hasForm: r.hasForm, excluded: r.ex })),
  };
}
