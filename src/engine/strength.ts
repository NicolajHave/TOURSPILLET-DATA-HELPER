// src/engine/strength.ts — profil-styrke (flyttet 1:1 fra fladen).
import type { EngineContext, Row, TttStrength } from './types';
import { gammaFor } from './context';
import { gcActualMap } from './gc';

// --- BREAK-score: GC-demotion + blandet specialist-vægt ----------------------
// REALISERET E4-facit (efter-3 → efter-4, holdet-priser — IKKE PCS-tabellen,
// som viste sig at være GC-stillingen): udbruddet tog hele værdien (Pedersen
// +513k, Simmons +366k, Vacek +322k, Træen +248k, Quinn +221k), mens
// GC-stjernerne SAD OP og kun fik GC-indkomst (Pogačar +34k, Vingegaard +24k,
// Evenepoel +4k, Del Toro −6k). Derfor: (1) top-12 GC-ledere (bjerg-styrke)
// demoteres til bunke på break — deres GC-kanal vises separat i +GC-kolonnen;
// (2) resten rangeres 0.6·bjerg + 0.4·break-fit. Backtest mod det RIGTIGE
// E4-etaperesultat (as-of 6/7): INGEN variant forudsiger udbruddets
// sammensætning (bedste = denne: 1/10, ρ≈0.07; ren break-fit/punch-blend/ren
// form alle ≤0/10) — Pedersen/Simmons/Frigo var usynlige for alle boards.
// Boardet svarer altså på "hvem KAN betale hvis han kommer med", ikke "hvem
// kommer med" → break er og bliver LAV-TILLID (⚠): spar transfers, og
// kaptajn-valget er GC-flooren (stabil GC-dobling) vs. billet i lotteriet.
//
// BØLGE 2 (revision): den gamle regel satte modellens 12 bedste klatrere til
// vægt 0 — listen ramte ryttere, der faktisk scorede fra udbrud (Schmid,
// Pidcock, Johannessen). Nu: (a) med FAKTISK samlet stilling (snap.actualGc)
// holdes kun de ryttere tilbage, der reelt ligger til i klassementet = GC-
// top-10 (de pladser der betaler GC-penge, RULES.md §Sammenlagt — dem har
// feltet/holdene grund til at kontrollere); (b) uden stilling falder vi
// tilbage på modellens top-12 klatrere. I begge tilfælde DÆMPES styrken med
// BREAK_GC_DAMP i stedet for at nulstilles.
// Faktoren er valgt ud fra princip, IKKE tunet på backtesten (kun 3
// udbrudsetaper i 2026-data): ½ = det uinformerede midtpunkt mellem "fri som
// alle andre" (1) og "holdes helt tilbage" (0). GC-rytterne KAN vinde en
// udbrudsdag (fx fra favoritgruppen), men sjældnere end deres styrke tilsiger.
// break-γ = 1 → faktoren virker 1:1 på PL-vægten.
export const BREAK_GC_LEADERS = 12;   // kun fallback (ingen faktisk stilling)
export const BREAK_GC_DAMP = 0.5;
export function breakGcLeaders(ctx: EngineContext): Set<Row> {
  if (ctx.gcLeadCache) return ctx.gcLeadCache;
  const actual = gcActualMap(ctx); // rækker i faktisk GC-top-10 (= de GC-betalende pladser, navne-matchet)
  if (actual && actual.size) {
    ctx.gcLeadCache = new Set([...actual.keys()]);
    return ctx.gcLeadCache;
  }
  const beta = ctx.snap.evBeta;
  const mtn = (r: Row) => r.form + beta * ((r.fitObj && r.fitObj.mountain) || 0);
  ctx.gcLeadCache = new Set([...ctx.field].sort((a, b) => mtn(b) - mtn(a)).slice(0, BREAK_GC_LEADERS));
  return ctx.gcLeadCache;
}
// BJERG-renhed (Pedersen-fixet): sprinter-domineret profil får form-leddet
// dæmpet med mtn/(mtn+sprintfit) — grøntrøje-form må ikke floate en sprinter
// til top-15 på en 4000 hm-dag. Backtest: E6 ρ 0,60→0,69 · E10 7/10→8/10,
// ρ 0,62→0,73 (ingen forværring af toppen).
export function mtnStrength(ctx: EngineContext, r: Row): number {
  if (!r.hasForm) return 0;
  const beta = ctx.snap.evBeta, f: Record<string, number> = r.fitObj || {};
  const mtn = f.mountain || 0;
  // PCS-SPECIALTIES som prior når de findes (pcs-rider v3): karriere-point
  // klatrer vs sprint er et renere ryttertype-signal end vores fits (som kan
  // være forurenet af fallback-klassificerede etaper). Ellers fit-baseret.
  const sp = r.spec;
  const purity = (sp && (sp.clm || sp.spr))
    ? (sp.clm || 0) / ((sp.clm || 0) + (sp.spr || 0) + 1e-9)
    : mtn / (mtn + (f.sprint || 0) + 1e-9);
  return r.form * purity + beta * mtn;
}
// Én kilde til profil-styrke (bruges af kandidat-board, holdbonus OG
// rådgiver/udsyn/turnering via stageSim — så alle flader er konsistente).
export function strengthOn(ctx: EngineContext, r: Row, profile: string): number {
  if (!r.hasForm) return 0;
  if (profile === 'break') return breakStrength(ctx, r);
  if (profile === 'mountain') return mtnStrength(ctx, r);
  return r.form + ctx.snap.evBeta * ((r.fitObj && r.fitObj[profile]) || 0);
}
// FINALE-TYPE (fundamental-input, kun sprint): teknisk bykerne → tog/
// positionering vægtes op (sum af 2 stærkeste holdkammeraters sprint-styrke
// × 0,2 — E5-backtest viste at en GENEREL togvægt skader, så den aktiveres
// KUN når ruteanalysen siger teknisk finale); opad-drag → 30 % punch-evne
// blandes ind. Boulevard = ren tophastighed (uændret).
/** Styrke pr. rytter i feltet på (profil, finale) — ÉN kilde for tabel,
 *  rådgiver og turneringstjek (finale bruges kun på sprint). */
export function stageStrengths(ctx: EngineContext, profile: string, finale = 'boulevard'): Map<Row, number> {
  const rows = ctx.field, beta = ctx.snap.evBeta;
  const m = new Map<Row, number>(rows.map((r) => [r, strengthOn(ctx, r, profile)]));
  if (profile === 'sprint' && finale === 'teknisk') {
    const byTeam = new Map<string, number[]>();
    rows.forEach((r) => { if (!byTeam.has(r.team)) byTeam.set(r.team, []); byTeam.get(r.team)!.push(m.get(r)!); });
    byTeam.forEach((v) => v.sort((a, b) => b - a));
    const base = new Map(m);
    rows.forEach((r) => {
      const others = [...byTeam.get(r.team)!];
      others.splice(others.indexOf(base.get(r)!), 1); // fjern rytterens egen (pre-modifier) styrke
      m.set(r, base.get(r)! + 0.2 * ((others[0] || 0) + (others[1] || 0)));
    });
  } else if (profile === 'sprint' && finale === 'opad') {
    rows.forEach((r) => { if (r.fitObj) m.set(r, r.form + beta * (0.7 * (r.fitObj.sprint || 0) + 0.3 * (r.fitObj.punch || 0))); });
  }
  return m;
}
// GC-leder → styrke × BREAK_GC_DAMP (se breakGcLeaders).
// FORM×RENHED (E9-bugfix): rå form lod Merlier toppe break-boardet efter to
// SPRINT-sejre (form 6,0 — og hans klatre-blend er forurenet af fallback-
// klassificerede kuperede etaper, så et fit-gate kan ikke skille ham fra ægte
// break-typer). Form-leddet vægtes derfor med profil-RENHED: blend/(blend+
// sprintfit). Merlier ~0,24 (form tæller kvart), Jegat ~0,84 (næsten fuld).
// E4-backtest: ρ 0,07→0,14; koster Vacek-hittet (sprinter-typer KAN gå i
// udbrud på lav-vert-dage — kendt trade-off, break er stadig ⚠ lotteri).
export function breakStrength(ctx: EngineContext, r: Row): number {
  if (!r.hasForm) return 0;
  const beta = ctx.snap.evBeta, f: Record<string, number> = r.fitObj || {};
  const blend = 0.6 * (f.mountain || 0) + 0.4 * (f.break || 0);
  // PCS-specialties-prior når den findes (klatrer+hills vs sprint) — se mtnStrength.
  const sp = r.spec;
  const specBlend = sp ? 0.6 * (sp.clm || 0) + 0.4 * (sp.hll || 0) : 0;
  const purity = (sp && (specBlend || sp.spr))
    ? specBlend / (specBlend + (sp.spr || 0) + 1e-9)
    : blend / (blend + (f.sprint || 0) + 1e-9);
  const v = r.form * purity + beta * blend;
  return breakGcLeaders(ctx).has(r) ? BREAK_GC_DAMP * v : v;
}

// --- TTT (holdtempo) scoring -------------------------------------------------
// En TTT er et HOLDresultat: holdet kører samlet, og individuel profil-fit er
// meningsløs (straffede fx Pogačar til plads 103 fordi han ikke tilfældigvis
// havde kørt en TTT i 2026). Vi rangerer i stedet HOLD efter deres tempo-motor
// (gns. af holdets TTT_ENGINES stærkeste ITT-motorer).
// HOLDET-REGEL: tiden registreres på FØRSTE rytter fra hvert hold over stregen
// — så holdene bærer stjernen frem, og han krydser først. Indenfor holdet
// forudsiger vi derfor rækkefølgen efter holdet-pris (spillets egen leder-proxy;
// Pogačar 17M krydser før Politt 3M), tiebreak form. Hver rytter får sin egen
// forudsagte plads: hold 1's leder = plads 1, hold 1's nr. 2 = plads 2, osv.
export const TTT_ENGINES = 5;
export const tttEngine = (ctx: EngineContext, r: Row) => r.form + ctx.snap.evBeta * ((r.fitObj && r.fitObj.itt) || 0);
// Kryds-rækkefølgen indenfor holdet: AFSLUTTEREN krydser først — kaptajnen
// afleveres i bunden af målbakken og spurter til toppen, mens motorerne
// (Ganna-typen) brændes af på stigningerne. Proxy = holdets bedste PUNCH-
// styrke (form + β·punch-fit), tiebreak pris. Valideret mod holdenes egne
// udmeldinger til E1 2026: rammer Pogačar/UAE, Vingegaard/Visma,
// Pedersen/Lidl, Evenepoel/RBH, Baudin/EF (pris-proxyen pegede fejlagtigt
// på motoren Ganna hos INEOS).
export const finisherStrength = (ctx: EngineContext, r: Row) => r.form + ctx.snap.evBeta * ((r.fitObj && r.fitObj.punch) || 0);
export const finisherOrder = (ctx: EngineContext) => (a: Row, b: Row) => finisherStrength(ctx, b) - finisherStrength(ctx, a) || (b.price || 0) - (a.price || 0);
// Kun de første SURVIVORS pr. hold overlever stigningerne og tæller i
// GC-toppen — de tunge motorer taber 30-90 sek. og interleaves IKKE.
// (Auvergne/ekspert-konsensus: holdene får ~4 mand med over Montjuic-finaler.)
export const TTT_SURVIVORS = 4;
export function tttTeamStrength(ctx: EngineContext): TttStrength {
  if (ctx.tttCache) return ctx.tttCache;
  const byTeam = new Map<string, Row[]>();
  // ⚑-udelukkede ryttere kører ikke → ingen tempo-bidrag, ingen GC-plads/payout.
  for (const r of ctx.field) { if (r.ex) continue; if (!byTeam.has(r.team)) byTeam.set(r.team, []); byTeam.get(r.team)!.push(r); }
  const strength = new Map<string, number>(), sorted = new Map<string, Row[]>();
  for (const [t, arr] of byTeam) {
    const eng = arr.map((r) => tttEngine(ctx, r)).sort((a, b) => b - a).slice(0, TTT_ENGINES);
    strength.set(t, eng.reduce((s, v) => s + v, 0) / Math.max(eng.length, 1));
    sorted.set(t, [...arr].sort(finisherOrder(ctx)));
  }
  const orderedTeams = [...strength.entries()].sort((a, b) => b[1] - a[1]).map(([t]) => t);
  const rank = new Map<string, number>(), riderRank = new Map<Row, number>();
  orderedTeams.forEach((t, i) => rank.set(t, i + 1));
  // GC-orden: hvert holds 4 overlevere (afslutter-orden) FØR næste holds —
  // derefter alle de afbrændte motorer i samme holdorden.
  let pos = 1;
  for (const t of orderedTeams) sorted.get(t)!.slice(0, TTT_SURVIVORS).forEach((r) => riderRank.set(r, pos++));
  for (const t of orderedTeams) sorted.get(t)!.slice(TTT_SURVIVORS).forEach((r) => riderRank.set(r, pos++));
  ctx.tttCache = { strength, rank, riderRank, sorted };
  return ctx.tttCache;
}
