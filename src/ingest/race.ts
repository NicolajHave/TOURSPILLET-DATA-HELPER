// src/ingest/race.ts — modtagelse af et HELT LØB ("Hent helt løb"-bogmærket)
// til flerløbs-backtesten. Skriver til fixtures/pcs-history/ (IKKE fixtures/pcs/):
// historiske løb uden holdet-data er backtest-data, ikke produktionsdata — de
// indgår ikke i build:web's form og kan ikke vælte buildet.
//
// Filer (samme format som fixtures/pcs/, nye felter valgfrie):
//   {løb}-{år}-stage-N.json  {race, stage, results[+gapSec,bonusSec], gc, gcSource,
//                             gcFull?, classifications?{points,kom,youth}, ttt?,
//                             combativeSlug?, diagnose}
//   {løb}-{år}-stages.json   {race, stages} (etapeoversigten, som pcs-stages.js)
//   {løb}-{år}-startlist.json {race, riders[{riderSlug,name,team}]}
//
// GRØN kun hvis hver etape i portionen er gemt OG komplet. Mangler et felt, er
// kvitteringen gul med præcis hvad der mangler. Diagnosen gemmes i filen.
import { historyRace, isGameRace, knownRaceSlug, raceLabel } from './races.js';
import { pcsStageSchemaErrors, summarizeStage, checkStageResult, prevRankedBefore, parseJsonText, RIDER_SLUG_RE, type StageSummary } from './validate.js';
import { historyPath, isStageNo, isYear, DIRS } from './paths.js';
import { gitBlobSha, listDir, type Store } from './github.js';
import type { Receipt } from './process.js';

const red = (title: string, lines: string[] = [], httpStatus = 422): Receipt => ({ tone: 'red', httpStatus, title, lines, saved: [], kind: 'pcs-race' });
const DEPLOY_NOTE = 'Filerne er backtest-data (fixtures/pcs-history/) og påvirker ikke værktøjets tal. Kør npm run backtest:multi for at bruge dem.';

const isSlug = (s: unknown): s is string => typeof s === 'string' && s.length <= 80 && RIDER_SLUG_RE.test(s);
const str = (s: unknown, max = 80): string | null => (typeof s === 'string' && s.trim() ? s.trim().slice(0, max) : null);
const sec = (v: unknown, max: number): number | null => (typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= max ? Math.round(v) : null);
const int = (v: unknown, lo: number, hi: number): number | null => (typeof v === 'number' && Number.isInteger(v) && v >= lo && v <= hi ? v : null);

/** Hvad der mangler for, at en etape er "komplet" (samme regler som bogmærkets diagnose). */
export function stageMissing(j: any): string[] {
  const res: any[] = Array.isArray(j?.results) ? j.results : [];
  const ranked = res.filter((r) => r.rank != null).length;
  const ttt = j?.stage?.discipline === 'ttt';
  const tttN = Array.isArray(j?.ttt) ? j.ttt.length : 0;
  const m: string[] = [];
  if (!ranked && !(ttt && tttN)) m.push('resultat');
  if (!ttt && ranked && res.filter((r) => typeof r.gapSec === 'number').length < 0.8 * ranked) m.push('tidsafstande');
  if (!Array.isArray(j?.gcFull) || j.gcFull.length < 10) m.push('klassement');
  if (!j?.classifications?.points?.length) m.push('pointstilling');
  if (!j?.classifications?.kom?.length) m.push('bjergstilling');
  if (!j?.classifications?.youth?.length) m.push('ungdomsstilling');
  if (ttt && !tttN) m.push('holdtider');
  if (!j?.combativeSlug) m.push('mest angrebsivrige');
  if (!j?.stage?.date) m.push('dato');
  return m;
}

const standing = (xs: unknown, withPoints: boolean) => {
  if (!Array.isArray(xs)) return null;
  const out = xs.map((r: any) => {
    const rank = int(r?.rank, 1, 400);
    if (rank == null || !isSlug(r?.riderSlug)) return null;
    const o: any = { rank, riderSlug: r.riderSlug, name: str(r.name) ?? r.riderSlug, team: str(r.team) };
    if (withPoints) o.points = int(r.points, 0, 2000);
    else o.gapSec = sec(r.gapSec, 400 * 3600);
    return o;
  }).filter(Boolean);
  return out.length ? out.slice(0, 400) : null;
};

/** Behold kun kendte felter i kendt form; ugyldige valgfrie felter droppes (med en note). */
export function sanitizeRaceStage(j: any, race: string, year: number): { stage: any; notes: string[] } {
  const notes: string[] = [];
  const n = j?.stage?.stageNo;
  const st = j?.stage ?? {};
  const DISC = ['road', 'itt', 'ttt'];
  const out: any = {
    race: { slug: race, year },
    stage: {
      stageNo: n,
      date: typeof st.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(st.date) ? st.date : null,
      distanceKm: typeof st.distanceKm === 'number' && st.distanceKm > 0 && st.distanceKm < 400 ? st.distanceKm : null,
      verticalM: int(st.verticalM, 0, 10000), profileScore: int(st.profileScore, 0, 1000), profileScoreFinal: int(st.profileScoreFinal, 0, 1000),
      discipline: DISC.includes(st.discipline) ? st.discipline : null,
      parcoursType: str(st.parcoursType, 40),
    },
    results: (Array.isArray(j?.results) ? j.results : []).slice(0, 400).map((r: any) => {
      const o: any = { rank: r?.rank ?? null, status: str(r?.status, 10) ?? 'OK', riderSlug: r?.riderSlug, riderName: str(r?.riderName) ?? r?.riderSlug, team: str(r?.team) };
      const g = sec(r?.gapSec, 4 * 3600); if (g != null) o.gapSec = g;
      const b = sec(r?.bonusSec, 60); if (b != null) o.bonusSec = b;
      return o;
    }),
    gc: Array.isArray(j?.gc) ? j.gc.filter((g: any) => g && Number.isInteger(g.rank) && typeof g.name === 'string').slice(0, 10).map((g: any) => ({ rank: g.rank, name: g.name.slice(0, 80) })) : null,
    gcSource: str(j?.gcSource, 200),
    gcFull: standing(j?.gcFull, false),
    classifications: { points: standing(j?.classifications?.points, true), kom: standing(j?.classifications?.kom, true), youth: standing(j?.classifications?.youth, false) },
    ttt: Array.isArray(j?.ttt) ? j.ttt.map((t: any) => (int(t?.rank, 1, 40) != null && str(t?.team) ? { rank: t.rank, team: str(t.team), gapSec: sec(t.gapSec, 3600) } : null)).filter(Boolean) : null,
    combativeSlug: isSlug(j?.combativeSlug) ? j.combativeSlug : null,
    sourceUrl: str(j?.sourceUrl, 300),
    capturedAt: str(j?.capturedAt, 40),
  };
  // en point-/bjergstilling uden point eller identisk med den anden er en forkert tabel
  for (const k of ['points', 'kom'] as const) if (out.classifications[k]?.some((r: any) => r.points == null)) { out.classifications[k] = null; notes.push(`${k === 'points' ? 'pointstillingen' : 'bjergstillingen'} havde ingen point og er udeladt`); }
  if (out.classifications.points && JSON.stringify(out.classifications.points) === JSON.stringify(out.classifications.kom)) { out.classifications.points = out.classifications.kom = null; notes.push('point- og bjergstillingen var den samme tabel — begge udeladt'); }
  if (out.gc && !out.gc.length) out.gc = null;
  if (out.ttt && !out.ttt.length) out.ttt = null;
  if (j?.gcFull != null && !out.gcFull) notes.push('klassementet havde forkert form og er udeladt');
  // diagnosen (fra bogmærket) gemmes — begrænset i størrelse; "mangler" regnes ud her
  let diag: any = j?.diagnose && typeof j.diagnose === 'object' ? j.diagnose : {};
  const diagText = JSON.stringify(diag);
  if (diagText.length > 60_000) diag = { found: diag.found, notes: diag.notes, note: 'tabel-oversigten var for stor og er udeladt' };
  const missing = stageMissing(out);
  out.diagnose = { ...diag, complete: missing.length === 0, missing };
  return { stage: out, notes };
}

export async function ingestRace(j: any, store: Store, force: boolean): Promise<Receipt> {
  if (!j || typeof j !== 'object' || !Array.isArray(j.stages)) return red('Data kan ikke bruges', ['Indholdet er ikke et helt løb fra "Hent helt løb"-bogmærket.'], 400);
  const race = knownRaceSlug(j.race?.slug);
  const year = j.race?.year;
  if (!race || !isYear(year)) return red('Ukendt løb', [`Løbet "${String(j.race?.slug ?? '?').slice(0, 60)} ${String(year ?? '')}" står ikke i config/races.json.`], 400);
  const label = raceLabel(race, year);
  if (isGameRace(race, year)) return red(`${label} er et holdet-spil`, ['Det aktuelle spil sendes med de almindelige bogmærker (PCS-etaperesultat og Holdet-priser), ikke som helt løb.'], 400);
  const entry = historyRace(race, year);
  if (!entry) return red(`${label} står ikke på listen over historiske løb`, [`Tilføj {"race": "${race}", "year": ${year}, "stages": …} under "historyRaces" i config/races.json, og send igen.`], 400);

  const tree = await store.tree();
  const existing = new Map(listDir(tree, DIRS.history).map((e) => [e.path, e.sha]));
  const readExisting = async (path: string) => { const sha = existing.get(path); if (!sha) return null; const p = parseJsonText(await store.readBlob(sha)); return p.ok ? p.json : null; };

  const files: Array<{ path: string; content: string }> = [];
  const put = (path: string, obj: any) => {
    const content = JSON.stringify(obj, null, 1) + '\n';
    if (existing.get(path) !== gitBlobSha(content)) files.push({ path, content });
  };
  const lines: string[] = [];
  const warn: string[] = [];
  // etapeoversigt + startliste (kun hvis de kom med)
  const ov = Array.isArray(j.overview?.stages) ? j.overview.stages.filter((s: any) => isStageNo(s?.stageNo)).slice(0, 31) : [];
  if (ov.length) put(historyPath(race, year, 'stages'), { race: { slug: race, year }, stages: ov.map((s: any) => ({ stageNo: s.stageNo, date: str(s.date, 10), distanceKm: typeof s.distanceKm === 'number' ? s.distanceKm : null, parcoursType: str(s.parcoursType, 40), discipline: ['road', 'itt', 'ttt'].includes(s.discipline) ? s.discipline : 'road', verticalM: int(s.verticalM, 0, 10000), profileScore: int(s.profileScore, 0, 1000) })) });
  else if (j.overview) warn.push('Etapeoversigten kom ikke med (siden gav ingen etaper) — etapernes profil bygger så kun på etapesiderne.');
  const sl = Array.isArray(j.startlist?.riders) ? j.startlist.riders.filter((r: any) => isSlug(r?.riderSlug)).slice(0, 400) : [];
  if (sl.length) put(historyPath(race, year, 'startlist'), { race: { slug: race, year }, riders: sl.map((r: any) => ({ riderSlug: r.riderSlug, name: str(r.name) ?? r.riderSlug, team: str(r.team) })) });
  else if (j.startlist) warn.push('Startlisten kom ikke med.');

  // etaper: tidligere (gemte) etaper bruges til plausibilitet
  const earlier: StageSummary[] = [];
  const dateOf = new Map<number, string>(); // etape → dato (gemte + nye), se datotjekket nedenfor
  await Promise.all(listDir(tree, DIRS.history).map(async (e) => {
    const mm = e.name.match(new RegExp(`^${race}-${year}-stage-(\\d+)\\.json$`));
    if (!mm) return;
    const n = Number(mm[1]), x = await readExisting(e.path);
    if (!x || pcsStageSchemaErrors(x, race, year, n).length) return;
    earlier.push(summarizeStage(n, x));
    if (x.stage?.date) dateOf.set(n, x.stage.date);
  }));
  const incoming = [...j.stages].filter((s) => s && typeof s === 'object').sort((a, b) => (a.stage?.stageNo ?? 99) - (b.stage?.stageNo ?? 99));
  // datoerne skal ligge i løbsåret og stige med etapenummeret — en forkert dato
  // ville lade backtesten se resultater, den ikke måtte kende (no-lookahead)
  let complete = 0, savedStages = 0;
  const maxStage = entry.stagesUnverified ? 30 : entry.stages;
  for (const raw of incoming) {
    const n = raw.stage?.stageNo;
    if (!isStageNo(n) || n > maxStage || (n === 0 && entry.firstStage !== 0 && !entry.stagesUnverified)) { lines.push(`Etape ${String(n)}: ugyldigt etapenummer for ${label} (1–${entry.stages}${entry.firstStage === 0 ? ' + prolog' : ''}) — sprunget over.`); continue; }
    if (n > entry.stages) warn.push(`Etape ${n}: ${label} har ifølge config ${entry.stages} etaper (ubekræftet) — ret "stages" i config/races.json, hvis PCS har flere.`);
    const { stage, notes } = sanitizeRaceStage(raw, race, year);
    const d: string | null = stage.stage.date;
    dateOf.delete(n);
    if (d) {
      const clash = !d.startsWith(`${year}-`) || Number.isNaN(Date.parse(d)) || [...dateOf].some(([m, x]) => (m < n ? x > d : x < d));
      if (clash) { stage.stage.date = null; stage.diagnose.missing = stageMissing(stage); stage.diagnose.complete = false; warn.push(`Etape ${n}: datoen ${d} passer ikke med løbsåret/etaperækken og er udeladt.`); }
      else dateOf.set(n, d);
    }
    const errs = pcsStageSchemaErrors(stage, race, year, n);
    if (stage.results.some((r: any) => !isSlug(r.riderSlug))) errs.push('ugyldige rytter-navne i adresserne');
    if (errs.length) { lines.push(`Etape ${n}: kan ikke bruges (${errs.join('; ')}) — ikke gemt.`); continue; }
    const s = summarizeStage(n, stage);
    if (s.preview) { lines.push(`Etape ${n}: ingen resultater fundet (${stage.diagnose.notes?.slice?.(0, 2).join('; ') || 'se diagnosen'}) — ikke gemt.`); continue; }
    const others = earlier.filter((x) => x.n !== n);
    const issues = checkStageResult(s, others.filter((x) => x.n < n), prevRankedBefore(others, n));
    const bad = issues.filter((i) => i.level === 'FEJL');
    if (bad.length) { lines.push(`Etape ${n}: afvist — ${bad.map((i) => i.msg.replace(/^Etape \d+[^:]*: /, '')).join(' ')}`); continue; }
    for (const i of issues) warn.push(i.msg);
    const path = historyPath(race, year, n);
    const old = existing.has(path) ? await readExisting(path) : null;
    if (old && !force) {
      const oldMissing = stageMissing(old).length, newMissing = stage.diagnose.missing.length;
      if (newMissing > oldMissing) { lines.push(`Etape ${n}: den gemte udgave er mere komplet (mangler ${oldMissing} felter mod ${newMissing}) — ikke overskrevet. Tryk "Overskriv alligevel" for at erstatte den.`); continue; }
    }
    put(path, stage);
    earlier.splice(0, earlier.length, ...others, s);
    savedStages++;
    if (stage.diagnose.complete) complete++;
    else lines.push(`Etape ${n}: gemt, men mangler ${stage.diagnose.missing.join(', ')}.`);
    for (const x of notes) warn.push(`Etape ${n}: ${x}.`);
  }
  const fetched = new Set(Array.isArray(j.fetchedStages) ? j.fetchedStages : incoming.map((x) => x.stage?.stageNo));
  const notFetched = (Array.isArray(j.plannedStages) ? j.plannedStages : []).filter((n: any) => isStageNo(n) && !fetched.has(n));
  if (notFetched.length) warn.push(`Løbet er ikke hentet færdigt: etape ${notFetched.join(', ')} mangler. Tryk på bogmærket igen på PCS for at hente resten.`);

  if (!savedStages && !files.length) return { ...red(`${label}: intet gemt`, [...lines, ...warn]), canForce: lines.some((l) => l.includes('Overskriv alligevel')) };
  const portion = j.portion && Number.isInteger(j.portion.i) && Number.isInteger(j.portion.n) ? ` (portion ${j.portion.i} af ${j.portion.n})` : '';
  const commit = files.length ? await store.commit(files, `PCS: ${label} — helt løb${portion}, ${savedStages} etaper til backtesten`) : null;
  const allGood = savedStages === incoming.length && complete === savedStages && !warn.length && !lines.length;
  return {
    tone: allGood ? 'green' : 'yellow', httpStatus: 200,
    title: `${label}${portion}: ${savedStages} etaper ${files.length ? 'gemt' : 'allerede gemt'}${complete === savedStages ? (savedStages ? ', alle komplette' : '') : ` — ${savedStages - complete} mangler felter`}`,
    lines: [...lines, ...warn, ...(files.length ? [DEPLOY_NOTE] : ['Intet nyt at gemme (filerne var uændrede).'])],
    saved: files.map((f) => f.path), commit: commit?.sha, kind: 'pcs-race',
    canForce: lines.some((l) => l.includes('Overskriv alligevel')),
  };
}
