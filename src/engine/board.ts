// src/engine/board.ts — kandidat-boardet: beregningsdelen af fladens compute()
// (flyttet 1:1; rendering/DOM bliver i public/index.html).
import type { EngineContext, FormSnapshot, Row } from './types';
import { createContext, dnfFor } from './context';
import { matchForm } from './names';
import { OUT_STAGE_EV } from './rules';
import { stageStrengths, tttTeamStrength, tttEngine } from './strength';
import { stageSim } from './montecarlo';
import { stageEv } from './transfer';
import { gcDayOf, jerseyKr } from './gc';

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
  /** udgåede ryttere (isOut): valgbare/sælgbare i hold/rådgiver, ikke kandidater. */
  out: Row[];
  /** alle ryttere man kan have på holdet = rows + out. */
  selectable: Row[];
}

/** holdet /players-svar + form-snapshot → fuldt beregnet kandidat-felt. */
export function computeBoard(snap: FormSnapshot, raw: any, opts: BoardOptions): Board {
  const persons = raw._embedded?.persons || {}, teams = raw._embedded?.teams || {};
  const profile = opts.profile, beta = snap.evBeta;
  const excluded = opts.excluded || new Set<string>();

  const toRow = (i: any): Row => {
    const p = persons[i.personId] || {}; const name = `${p.firstName || ''} ${p.lastName || ''}`.trim();
    const m = matchForm(snap, name, i.personId);
    const strength = m ? (m.form + beta * (m.fit[profile] || 0)) : 0;
    return { name, personId: i.personId, team: teams[i.teamId]?.name || '', own: i.popularity ?? 0, price: i.price, strength, hasForm: !!m, ex: excluded.has(name), form: m ? m.form : 0, fitObj: m ? m.fit : null, spec: m ? (m.spec || null) : null };
  };
  const items = raw.items || [];
  const rows: Row[] = items.filter((i: any) => !i.isOut).map(toRow);
  // UDGÅEDE (isOut): beholdes som valgbare/sælgbare (ellers kan en manager med
  // en udgået rytter ikke vælge 8, og rådgiveren blokeres netop når et skifte er
  // nødvendigt) — men UDEN for feltet: ingen sandsynlighedsmasse, ikke kandidat.
  // Forventet vækst = 0 − DNS-straffen pr. etape (RULES.md §Sen ankomst/udgået).
  const out: Row[] = items.filter((i: any) => i.isOut).map((i: any) => Object.assign(toRow(i), {
    out: true, strength: 0, evPlace: 0, sigma: 0, pWin: 0, pTop15: 0, teamBonus: 0, twp: 0, pDnf: 0,
    ev: OUT_STAGE_EV, evGrowth: OUT_STAGE_EV, gcDay: 0, lev: OUT_STAGE_EV * (1 - (i.popularity ?? 0)),
  }));
  // field + caches SKAL sættes før sort/EV-loop (TTT-hold + GC læser feltet)
  const ctx = createContext(snap, rows, opts.jerseys);
  ctx.out = out;
  // Profil-styrke fra den fælles kilde (stageStrengths: break = GC-dæmpning +
  // specialist; mountain = sprinter-renhed; sprint = finale-type). Skal ske
  // EFTER feltet er sat (breakGcLeaders/teknisk finale læser hele feltet).
  const finale = opts.finale || 'boulevard';
  ctx.profile = profile; ctx.finale = finale;
  const ttt = profile === 'ttt';
  if (!ttt) { const st = stageStrengths(ctx, profile, finale); rows.forEach((r) => { r.strength = st.get(r)!; }); }
  if (ttt) {
    // TTT: predRank = forventet GC-plads efter etapen (kryds-rækkefølge:
    // holdorden × afslutter-forrest). Payout via den fælles TTT-simulering.
    const T = tttTeamStrength(ctx);
    rows.forEach((r) => { r.predRank = T.riderRank.get(r) || 999; r.teamRank = T.rank.get(r.team) || 99; });
    rows.sort((a, b) => a.predRank! - b.predRank!);
  } else {
    rows.sort((a, b) => b.strength - a.strength);
  }
  // ÉN fælles simulering (samme som rådgiver/udsyn/turneringstjek bruger).
  const sim = stageSim(ctx, profile, finale);
  rows.forEach((r) => {
    const i = sim.index.get(r)!;
    r.evPlace = sim.evPlace[i]; r.sigma = sim.sigma[i]; r.pWin = sim.pWin[i]; r.pTop15 = sim.pTop15[i];
    r.teamBonus = ttt ? 0 : (sim.team.bonus.get(r.team) || 0);  // TTT: holdkanalen ER payouten
    r.twp = ttt ? r.pWin : (sim.team.p1.get(r.team) || 0);
  });
  rows.forEach((r, idx) => {
    if (!ttt) r.predRank = idx + 1;
    r.fitP = ttt ? 0 : (r.fitObj ? (r.fitObj[profile] || 0) : 0);
    // DNF-hazard (empirisk pr. profil); straf = blended DNF/DNS (officielt −50k/−100k).
    // Holdbonus (hold 1/2/3 → 60/30/20k, talt i MC-trækkene) gælder kun normale etaper.
    r.pDnf = dnfFor(ctx, profile);
    r.ev = stageEv(r.evPlace! + r.teamBonus!, r.pDnf);
    // Leverage for ALLE (også negativ expΔ): ev·(1−ejer) = din forventede
    // bevægelse RELATIVT til feltet. Negativ expΔ × høj ejerandel ≈ 0 (feltet
    // taber det samme som dig); negativ × lav ejerandel = ægte relativt tab.
    r.lev = r.ev * (1 - r.own);
    r.perMio = r.price > 0 ? r.ev / (r.price / 1e6) : 0;
    r.gcDay = gcDayOf(ctx, r);
    // Forventet SAMLET dagsvækst (RULES.md §Kaptajnbonus: bonus = vækst×1 inkl.
    // GC og trøjer). ev = placering + holdbonus (DNF-vægtet) og indeholder IKKE
    // GC/trøjer på normale etaper → læg gcDay (GC + trøjer) til. På TTT ligger
    // GC-væksten allerede i ev (kryds-rækkefølgen i TTT-simuleringen) → kun trøjer.
    // GC/trøjer forudsætter at rytteren fuldfører → ×(1−pDnf).
    r.evGrowth = r.ev + (1 - r.pDnf) * (ttt ? jerseyKr(ctx, r.name) : r.gcDay);
  });
  const eligible = rows.filter((r) => !r.ex);
  // Kaptajn = max forventet SAMLET vækst (evGrowth = expΔ + GC + trøjer),
  // fordi kaptajnbonus = rytterens vækst×1 (RULES.md §Kaptajnbonus).
  // Ved lige vækst: på TTT foretræk holdets tempo-motor (Ganna-typen), ellers form.
  const capBetter = (b: Row, a: Row) => b.evGrowth! > a.evGrowth! || (b.evGrowth === a.evGrowth && (ttt ? tttEngine(ctx, b) > tttEngine(ctx, a) : b.form > a.form));
  const captain = eligible.length ? eligible.reduce((a, b) => (capBetter(b, a) ? b : a), eligible[0]) : null;

  const lowConf = profile === 'break' || profile === 'itt' || profile === 'ttt';
  // Varians-alternativ: blandt top-8 på samlet vækst, den med størst upside
  // (vækst+σ) og LAVERE ejerskab end kaptajnen — #1-af-30k-spillet er varians
  // ved lige EV. Samme mål som kaptajnvalget (evGrowth).
  let varAlt: Row | null = null;
  if (captain && !ttt) {
    const top8 = [...eligible].sort((a, b) => b.evGrowth! - a.evGrowth!).slice(0, 8).filter((r) => r !== captain);
    const cand = top8.filter((r) => r.own < captain.own || captain.own === 0).sort((a, b) => (b.evGrowth! + b.sigma!) - (a.evGrowth! + a.sigma!))[0];
    if (cand && cand.evGrowth! + cand.sigma! > captain.evGrowth!) varAlt = cand;
  }
  return { ctx, rows, profile, ttt, lowConf, eligible, captain, varAlt, out, selectable: [...rows, ...out] };
}

/** Beslutnings-snapshottet fladen logger (window._decision) — afrundet. */
export function decisionRecord(board: Board) {
  const { rows, profile, lowConf, captain } = board;
  const exNames = rows.filter((r) => r.ex).map((r) => r.name);
  return {
    profile, lowConfidence: lowConf, modelCaptain: captain ? captain.name : null, excluded: exNames,
    candidates: rows.map((r) => ({ name: r.name, own: +(r.own).toFixed(4), price: r.price, ev: Math.round(r.ev!), sigma: Math.round(r.sigma || 0), pWin: +(r.pWin || 0).toFixed(3), gcDay: Math.round(r.gcDay || 0), evGrowth: Math.round(r.evGrowth || 0), lev: r.lev === -Infinity ? null : Math.round(r.lev!), hasForm: r.hasForm, excluded: r.ex })),
  };
}
