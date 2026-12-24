// src/ingest/process.ts — selve indsendelsen: valider → sammenlign med det
// gemte → kør løbets regler på det FREMTIDIGE sæt → ét commit → kvittering.
// Ingen HTTP her (det ligger i handler.ts), og alt GitHub-arbejde går gennem
// Store (src/ingest/github.ts).
//
// GRØN betyder: gemt (eller allerede gemt), og buildet (npm run build:web)
// stopper ikke på løbets filer. Et etapenummer gættes aldrig grønt: er det
// tvetydigt, spørger kvitteringen.
import { gameById as configGame, knownRaceSlug, raceLabel, type GameEntry } from './races.js';
import {
  parseJsonText, pcsStageSchemaErrors, summarizeStage, snapshotSchemaErrors, snapshotPriceIssues,
  summarizeSnapshot, compareSnapshots, riderFileError, validateRaceSet, newIssues,
  type Parsed, type RaceIssue,
} from './validate.js';
import { snapshotPath, stagePath, riderPath, parseStageField, isYear, isStageNo, DIRS, PathError } from './paths.js';
import { gitBlobSha, listDir, type Store } from './github.js';
import { ingestRace } from './race.js';

export type Kind = 'holdet' | 'pcs-result' | 'pcs-riders' | 'pcs-race';
export const KINDS: Kind[] = ['holdet', 'pcs-result', 'pcs-riders', 'pcs-race'];

export interface IngestFields {
  kind: string;
  payload: string;
  gameId?: string;
  stage?: string;
  /** holdet: flyt et netop gemt snapshot fra denne etape (rettelse af etapenummer). */
  moveFrom?: string;
  force?: boolean;
}

export type Tone = 'green' | 'yellow' | 'red';
export interface Choice { label: string; stage: number; force?: boolean }
export interface Receipt {
  tone: Tone;
  httpStatus: number;
  title: string;
  lines: string[];
  /** stier der blev committet (tom hvis intet gemt) */
  saved: string[];
  commit?: string;
  /** vis "Overskriv alligevel" (samme indsendelse igen + force) */
  canForce?: boolean;
  /** holdet: det etapenummer filen er/ville blive gemt under — kan rettes */
  stage?: number;
  /** holdet: snapshottet ER gemt under `stage` (en rettelse flytter det) */
  stageSaved?: boolean;
  /** holdet: etapenummeret er tvetydigt — vælg (intet gemt endnu) */
  question?: { text: string; choices: Choice[] };
  kind?: Kind;
}

const red = (title: string, lines: string[] = [], httpStatus = 422, extra: Partial<Receipt> = {}): Receipt => ({ tone: 'red', httpStatus, title, lines, saved: [], ...extra });
const DEPLOY_NOTE = 'Værktøjet er opdateret om ca. 2 minutter (Vercel bygger siden igen).';
const nf = (n: number) => n.toLocaleString('da-DK');

export interface ProcessOptions { now?: Date; /** erstatter config/races.json's spil (kun test) */ games?: GameEntry[] }

export async function processIngest(f: IngestFields, store: Store, opts: ProcessOptions = {}): Promise<Receipt> {
  const now = opts.now ?? new Date();
  const gameById = (id: number) => (opts.games ? opts.games.find((g) => g.gameId === id) ?? null : configGame(id));
  if (!KINDS.includes(f.kind as Kind)) return red('Ukendt type indsendelse', ['Feltet "kind" skal være holdet, pcs-result, pcs-riders eller pcs-race.'], 400);
  const p = parseJsonText(f.payload ?? '');
  if (!p.ok) return red('Data kunne ikke læses', [p.why === 'tom' ? 'Der kom ingen data med. Kør bogmærket igen.' : `Det er ikke gyldig JSON (${p.detail}). Kør bogmærket igen, eller kopiér hele teksten.`], 400);
  try {
    if (f.kind === 'holdet') return await ingestHoldet(p.json, f, store, gameById);
    if (f.kind === 'pcs-result') return await ingestStage(p.json, f, store);
    if (f.kind === 'pcs-race') return await ingestRace(p.json, store, !!f.force);
    return await ingestRiders(p.json, store, now);
  } catch (e) {
    if (e instanceof PathError) return red('Ugyldigt løb eller etape', [e.message], 400);
    throw e;
  }
}

// ======================================================================== løbets filer
interface RaceFile { path: string; sha: string; parsed: Parsed }
interface RaceSet { stages: Map<number, RaceFile>; snaps: Map<number, RaceFile> }

/** Alle etape- og snapshotfiler for ét løb: én tree-liste + parallelle blob-hentninger. */
async function loadRace(store: Store, race: string, year: number): Promise<RaceSet> {
  const tree = await store.tree();
  const sRe = new RegExp(`^${race}-${year}-stage-(\\d+)\\.json$`), aRe = new RegExp(`^${race}-${year}-after-stage-(\\d+)\\.json$`);
  const jobs: Array<Promise<void>> = [];
  const set: RaceSet = { stages: new Map(), snaps: new Map() };
  const take = (dir: string, re: RegExp, into: Map<number, RaceFile>) => {
    for (const e of listDir(tree, dir)) {
      const m = e.name.match(re); if (!m) continue;
      jobs.push(store.readBlob(e.sha).then((raw) => { into.set(Number(m[1]), { path: e.path, sha: e.sha, parsed: parseJsonText(raw) }); }));
    }
  };
  take(DIRS.pcs, sRe, set.stages);
  take(DIRS.holdet, aRe, set.snaps);
  await Promise.all(jobs);
  return set;
}
const parsedMap = (m: Map<number, RaceFile>) => new Map([...m].map(([n, f]) => [n, f.parsed]));

/** Løbets regler før og efter ændringen. Kun NYE fejl stopper indsendelsen; gamle fejl gør kvitteringen gul. */
function forwardCheck(race: string, year: number, before: RaceSet, after: { stages: Map<number, Parsed>; snaps: Map<number, Parsed> }) {
  const b = validateRaceSet(race, year, parsedMap(before.stages), parsedMap(before.snaps));
  const a = validateRaceSet(race, year, after.stages, after.snaps);
  const fresh = newIssues(b, a);
  return {
    newErrors: fresh.filter((i) => i.level === 'FEJL'),
    newWarnings: fresh.filter((i) => i.level === 'ADVARSEL'),
    oldErrors: a.filter((i) => i.level === 'FEJL' && !fresh.includes(i)),
  };
}
const oldErrorLines = (xs: RaceIssue[]) => xs.length ? [`OBS: buildet stopper stadig på en ældre fejl i løbets filer, som denne indsendelse ikke har lavet: ${xs.slice(0, 3).map((i) => i.msg).join(' | ')}`] : [];
const hasResults = (f: RaceFile | undefined) => !!f && f.parsed.ok && Array.isArray(f.parsed.json?.results) && f.parsed.json.results.length > 0;

// ======================================================================== holdet
async function ingestHoldet(j: any, f: IngestFields, store: Store, gameById: (id: number) => GameEntry | null): Promise<Receipt> {
  const gameId = Number(f.gameId);
  const game = /^\d{1,6}$/.test(String(f.gameId ?? '')) ? gameById(gameId) : null;
  if (!game) return red('Ukendt holdet-spil', [`Spil-nummeret (gameId) "${f.gameId ?? ''}" står ikke i config/races.json. Ret bogmærkets spil-nummer, eller tilføj spillet i filen.`], 400);
  const { race, year } = game;
  const firstStage = game.firstStage ?? 1;
  const label = raceLabel(race, year);
  const schema = snapshotSchemaErrors(j);
  if (schema.length) return red('Holdet-data kan ikke bruges', [`${label}: ${schema.join('; ')}.`, 'Kør bogmærket igen, mens du er logget ind på holdet.dk.']);

  const content = JSON.stringify(j);
  const R = await loadRace(store, race, year);
  const snapJson = (n: number) => { const x = R.snaps.get(n); return x && x.parsed.ok ? x.parsed.json : null; };
  const sameAs = (n: number) => { const x = R.snaps.get(n); return !!x && (x.sha === gitBlobSha(content) || (x.parsed.ok && JSON.stringify(x.parsed.json) === content)); };
  const base = { stage: undefined as number | undefined, kind: 'holdet' as Kind };

  // præcis de samme data allerede gemt (bogmærket trykket to gange)?
  if (f.moveFrom == null || f.moveFrom === '') {
    for (const n of [...R.snaps.keys()].sort((a, b) => b - a)) if (sameAs(n)) {
      return { tone: 'green', httpStatus: 200, title: `Etape ${n}: allerede gemt`, lines: [`Præcis de samme holdet-data ligger allerede som snapshot efter etape ${n} (${label}). Intet ændret.`], saved: [], stage: n, stageSaved: true, kind: 'holdet' };
    }
  }

  const resNs = [...R.stages.keys()].filter((n) => hasResults(R.stages.get(n)));
  const maxRes = resNs.length ? Math.max(...resNs) : null;
  const snapNs = [...R.snaps.keys()];
  const maxSnap = snapNs.length ? Math.max(...snapNs) : null;
  const preRaceOk = firstStage >= 1; // etape 0 = "før løbet" findes kun uden prolog
  const resultFirst = (n: number) => red(`Etaperesultatet for etape ${n} er ikke gemt endnu`, [
    `Holdet-priserne gemmes efter et etaperesultat, så etapenummeret kan tjekkes. Send først PCS-etaperesultatet for etape ${n} (bogmærket på etapens side), og send så holdet-priserne igen.`,
    'Intet gemt.',
  ], 409, { ...base, stage: n });

  let N: number;
  const lines: string[] = [];
  if (f.stage != null && f.stage !== '') {
    const s = parseStageField(f.stage);
    if (s == null) return red('Ugyldigt etapenummer', [`"${f.stage}" er ikke et etapenummer (0–30).`], 400);
    if (s === 0 && preRaceOk) { /* priser før løbet: altid tilladt som eget valg */ }
    else if (maxRes == null || s > maxRes) return resultFirst(s);
    N = s;
    lines.push(N === 0 && preRaceOk ? 'Gemt som priserne før løbet (etape 0), som du valgte.' : `Gemt under etape ${N}, som du valgte.`);
  } else if (maxRes == null) {
    // intet etaperesultat endnu: enten priserne før løbet, eller PCS mangler
    if (!preRaceOk) return red('Send prologens resultat først', [`${label} starter med en prolog (etape 0). Send prologens PCS-resultat først, og send så holdet-priserne igen.`, 'Intet gemt.'], 409, base);
    const first = firstStage;
    return {
      tone: 'yellow', httpStatus: 200, title: 'Hvilken etape er det?', saved: [], kind: 'holdet',
      lines: [`Der er ikke gemt noget etaperesultat for ${label} endnu. Intet gemt.`],
      question: { text: `Er det priserne før løbet? Ellers send først PCS-etaperesultatet for etape ${first}, og send så igen.`, choices: [{ label: 'Ja, priserne før løbet (etape 0)', stage: 0 }] },
    };
  } else if (maxSnap == null || maxSnap < maxRes) {
    N = maxRes; // entydigt: snapshot efter det nyeste etaperesultat
    lines.push(`Etapenummeret er regnet ud: ${N} (nyeste etaperesultat er etape ${maxRes}; seneste gemte snapshot er ${maxSnap == null ? 'ingen' : `efter etape ${maxSnap}`}).`);
    if (maxSnap != null && maxSnap < maxRes - 1) lines.push(`OBS: snapshot efter etape ${maxSnap + 1}${maxRes - 1 > maxSnap + 1 ? `–${maxRes - 1}` : ''} mangler — facit for etape ${N} dækker så flere etaper.`);
  } else if (maxSnap > maxRes) {
    return resultFirst(maxSnap);
  } else {
    // seneste snapshot svarer allerede til nyeste resultat → spørg, gæt ikke
    const prev = snapJson(maxSnap);
    if (prev && !snapshotSchemaErrors(prev).length && compareSnapshots(summarizeSnapshot(maxSnap + 1, j), summarizeSnapshot(maxSnap, prev)).some((i) => i.check === 'priser-uaendrede')) {
      return { tone: 'yellow', httpStatus: 200, title: 'Holdet har ikke opdateret priserne endnu', lines: [`Alle priser er de samme som i snapshottet efter etape ${maxSnap}. Intet gemt. Prøv igen om lidt (holdet opdaterer typisk et par timer efter målstregen).`], saved: [], kind: 'holdet' };
    }
    return {
      tone: 'yellow', httpStatus: 200, title: 'Hvilken etape er det?', saved: [], kind: 'holdet',
      lines: [`Snapshottet efter etape ${maxSnap} er allerede gemt, og nyeste etaperesultat er også etape ${maxRes}. Intet gemt.`],
      question: {
        text: `Er det en ny udgave af etape ${maxSnap} (fx fordi holdet først havde opdateret en del af priserne), eller priserne efter etape ${maxSnap + 1}? Efter etape ${maxSnap + 1} kræver, at etaperesultatet for etape ${maxSnap + 1} er sendt først.`,
        choices: [{ label: `Ny udgave af etape ${maxSnap} (erstat)`, stage: maxSnap, force: true }, { label: `Efter etape ${maxSnap + 1}`, stage: maxSnap + 1 }],
      },
    };
  }
  base.stage = N;
  const path = snapshotPath(race, year, N);
  const files: Array<{ path: string; content: string | null }> = [];
  const afterSnaps = parsedMap(R.snaps);

  // rettelse af etapenummer: flyt et netop gemt snapshot (kun hvis det ER dette indhold)
  let movedFrom: number | null = null;
  if (f.moveFrom != null && f.moveFrom !== '') {
    const from = parseStageField(f.moveFrom);
    if (from == null) return red('Ugyldigt etapenummer', [`"${f.moveFrom}" er ikke et etapenummer.`], 400);
    if (from !== N) {
      if (!sameAs(from)) return red('Kan ikke flytte snapshottet', [`Snapshottet efter etape ${from} er ikke det samme som disse data, så det flyttes ikke. Intet ændret.`], 409, base);
      files.push({ path: snapshotPath(race, year, from), content: null });
      afterSnaps.delete(from);
      movedFrom = from;
    }
  }

  // fil findes allerede under N?
  if (R.snaps.has(N) && N !== movedFrom) {
    if (sameAs(N)) return { tone: 'green', httpStatus: 200, title: `Etape ${N}: allerede gemt`, lines: [`Præcis de samme data ligger allerede som snapshot efter etape ${N}.`], saved: [], stage: N, stageSaved: true, kind: 'holdet' };
    if (!f.force) return red(`Etape ${N}: der ligger allerede andre holdet-data`, [...lines, `Filen ${path} findes med et andet indhold. Er du sikker på, at disse data skal erstatte den, så tryk "Overskriv alligevel" — ellers ret etapenummeret.`], 409, { ...base, canForce: true });
    lines.push('Det tidligere snapshot for etapen er erstattet.');
  }

  // priser + forrige snapshot (samme tjek som build) — uændrede priser er gult, ikke rødt
  const prevNs = [...afterSnaps.keys()].filter((n) => n < N).sort((a, b) => b - a);
  const prev = prevNs.length ? snapJson(prevNs[0]) : null;
  if (prev && !snapshotSchemaErrors(prev).length && compareSnapshots(summarizeSnapshot(N, j), summarizeSnapshot(prevNs[0], prev)).some((i) => i.check === 'priser-uaendrede')) {
    return { tone: 'yellow', httpStatus: 200, title: 'Holdet har ikke opdateret priserne endnu', lines: [`Alle priser er de samme som i snapshottet efter etape ${prevNs[0]}. Intet gemt. Prøv igen om lidt.`], saved: [], stage: N, stageSaved: false, kind: 'holdet' };
  }
  const own = snapshotPriceIssues(j, `Etape ${N}: snapshottet`).filter((i) => i.level === 'FEJL');
  if (own.length) return red(`Etape ${N}: holdet-data afvist`, [...own.map((i) => i.msg), 'Intet gemt.'], 422, base);

  // løbets regler på det fremtidige sæt (begge retninger)
  afterSnaps.set(N, { ok: true, json: j });
  const fc = forwardCheck(race, year, R, { stages: parsedMap(R.stages), snaps: afterSnaps });
  if (fc.newErrors.length) return red(`Etape ${N}: holdet-data afvist`, [...fc.newErrors.map((i) => i.msg), 'Intet gemt — buildet ville stoppe.'], 422, base);

  files.push({ path, content });
  const commit = await store.commit(files, `Holdet: ${label} efter etape ${N}${movedFrom != null ? ` (flyttet fra etape ${movedFrom})` : ''}`);
  const warn = [...fc.newWarnings.map((i) => i.msg), ...oldErrorLines(fc.oldErrors)];
  return {
    tone: warn.length ? 'yellow' : 'green', httpStatus: 200,
    title: `Etape ${N}: holdet-priser gemt, ${j.items.length} ryttere`,
    lines: [`${label}.`, ...lines, ...(movedFrom != null ? [`Snapshottet er flyttet fra etape ${movedFrom} til etape ${N}.`] : []), ...warn, DEPLOY_NOTE],
    saved: files.map((x) => x.path), commit: commit.sha, stage: N, stageSaved: true, kind: 'holdet',
  };
}

// ======================================================================== PCS-etaperesultat
const VOLATILE = new Set(['capturedAt', 'sourceUrl']);
const sameStageContent = (a: any, b: any) => JSON.stringify(a, (k, v) => (VOLATILE.has(k) ? undefined : v)) === JSON.stringify(b, (k, v) => (VOLATILE.has(k) ? undefined : v));

async function ingestStage(j: any, f: IngestFields, store: Store): Promise<Receipt> {
  if (!j || typeof j !== 'object' || Array.isArray(j)) return red('PCS-data kan ikke bruges', ['Indholdet er ikke et etaperesultat fra PCS-bogmærket.'], 400);
  const race = knownRaceSlug(j.race?.slug);
  if (!race) return red('Ukendt løb', [`Løbet "${String(j.race?.slug ?? '(mangler)').slice(0, 80)}" står ikke i config/races.json. Kør bogmærket på en etapeside fra et kendt løb, eller tilføj løbet i filen.`], 400);
  const year = j.race?.year;
  if (typeof year !== 'number' || !isYear(year)) return red('Ukendt år', ['Året mangler eller er ugyldigt i dataene. Kør bogmærket på selve etapesiden (adressen skal indeholde år og etape).'], 400);
  const n = j.stage?.stageNo;
  if (!isStageNo(n)) return red('Etapenummeret mangler', ['Bogmærket kunne ikke læse etapenummeret fra adressen. Kør det på selve etapesiden (…/stage-12), ikke på løbets forside eller stillingen.'], 400);
  const label = raceLabel(race, year);
  const schema = pcsStageSchemaErrors(j, race, year, n);
  if (schema.length) return red(`Etape ${n}: PCS-data kan ikke bruges`, [`${label}: ${schema.join('; ')}.`, 'Scrape etapesiden igen.']);
  const s = summarizeStage(n, j);
  if (s.preview) return red(`Etape ${n}: ingen resultater på siden`, ['Resultatlisten er tom — er etapen kørt, og er du på fanen med etaperesultatet?']);

  const path = stagePath(race, year, n);
  const R = await loadRace(store, race, year);
  const existing = R.stages.get(n);
  const lines: string[] = [];
  if (hasResults(existing)) {
    if (sameStageContent(existing!.parsed.ok ? existing!.parsed.json : null, j)) return { tone: 'green', httpStatus: 200, title: `Etape ${n}: allerede gemt`, lines: [`Det samme etaperesultat ligger allerede i ${path}. Intet ændret.`], saved: [], kind: 'pcs-result' };
    if (!f.force) return red(`Etape ${n}: der ligger allerede et andet resultat`, [`${label}: filen ${path} findes med et andet indhold. Tryk "Overskriv alligevel", hvis det nye er det rigtige (fx rettet resultat).`], 409, { canForce: true, kind: 'pcs-result' });
    lines.push('Det tidligere gemte resultat er overskrevet.');
  } else if (existing) lines.push('Erstatter etapens skabelon (uden resultater).');

  // løbets regler på det fremtidige sæt: denne etape mod de tidligere OG de senere mod denne
  const afterStages = parsedMap(R.stages); afterStages.set(n, { ok: true, json: j });
  const fc = forwardCheck(race, year, R, { stages: afterStages, snaps: parsedMap(R.snaps) });
  if (fc.newErrors.length) return red(`Etape ${n}: resultatet afvist`, [...fc.newErrors.map((i) => i.msg), 'Intet gemt — buildet ville stoppe.'], 422, { kind: 'pcs-result' });
  const warns = [...fc.newWarnings.map((i) => i.msg), ...oldErrorLines(fc.oldErrors)];
  if (!Array.isArray(j.gc) || !j.gc.length) warns.push(`Den samlede stilling kom ikke med (${String(j.gcSource ?? 'ukendt grund').slice(0, 120)}) — GC bruger modellens skøn. Kør evt. bogmærket igen senere.`);

  const top3 = j.results.filter((r: any) => r.rank != null).sort((a: any, b: any) => a.rank - b.rank).slice(0, 3).map((r: any) => `${r.rank}. ${r.riderName || r.riderSlug}`).join(' · ');
  const commit = await store.commit([{ path, content: JSON.stringify(j, null, 2) + '\n' }], `PCS: ${label} etape ${n} — resultat`);
  return {
    tone: warns.length ? 'yellow' : 'green', httpStatus: 200,
    title: `Etape ${n}: resultat gemt, ${s.rows} ryttere`,
    lines: [`${label}. Top-3: ${top3}.`, ...(j.gc?.length ? [`Samlet stilling med: ${j.gc[0].name} fører.`] : []), ...lines, ...warns, DEPLOY_NOTE],
    saved: [path], commit: commit.sha, kind: 'pcs-result',
  };
}

// ======================================================================== PCS-ryttertyper
export const MAX_RIDERS_PER_POST = 250;

async function ingestRiders(j: any, store: Store, now: Date): Promise<Receipt> {
  const arr: any[] | null = Array.isArray(j) ? j : Array.isArray(j?.riders) ? j.riders : null;
  if (!arr || !arr.length) return red('Ingen ryttere i dataene', ['Forventede en liste af rytterfiler fra ryttertype-bogmærket.'], 400);
  if (arr.length > MAX_RIDERS_PER_POST) return red('For mange ryttere i én portion', [`${arr.length} ryttere — højst ${MAX_RIDERS_PER_POST} pr. indsendelse.`], 413);
  const skipped: string[] = [];
  const good = new Map<string, any>();
  for (const r of arr) {
    const err = riderFileError(r);
    const slug = r?.rider?.slug;
    const name = String(r?.rider?.name ?? slug ?? '?').slice(0, 80);
    const ts = Date.parse(r?.capturedAt ?? '');
    let path: string | null = null;
    try { path = riderPath(slug); } catch { /* nedenfor */ }
    if (err) skipped.push(`${name}: ${err}`);
    else if (!path) skipped.push(`${name}: ugyldigt rytter-navn i adressen`);
    // capturedAt er no-lookahead-vagten (buildWeb as-of advarer om ryttertyper hentet efter etapen) — skal med og være plausibel
    else if (!Number.isFinite(ts) || ts > now.getTime() + 24 * 3600 * 1000) skipped.push(`${name}: mangler gyldigt hentetidspunkt (capturedAt)`);
    else if (good.has(path)) skipped.push(`${name}: optræder to gange`);
    else good.set(path, r);
  }
  if (!good.size) return red('Ingen ryttere kunne gemmes', skipped.slice(0, 20));
  // tree-API: hele mappen uanset størrelse (Contents-listing stopper ved 1.000 filer)
  const existing = new Map(listDir(await store.tree(), DIRS.riders).map((e) => [e.path, e.sha]));
  let fresh = 0, updated = 0, same = 0;
  const files: Array<{ path: string; content: string }> = [];
  for (const [path, r] of good) {
    const content = JSON.stringify(r, null, 2) + '\n';
    const old = existing.get(path);
    if (old === gitBlobSha(content)) { same++; continue; }
    old ? updated++ : fresh++;
    files.push({ path, content });
  }
  const skipLines = skipped.length ? [`${skipped.length} sprunget over:`, ...skipped.slice(0, 20), ...(skipped.length > 20 ? [`… og ${skipped.length - 20} til.`] : [])] : [];
  if (!files.length) return { tone: skipped.length ? 'yellow' : 'green', httpStatus: 200, title: `Ryttertyper: alle ${same} var allerede gemt`, lines: ['Intet ændret.', ...skipLines], saved: [], kind: 'pcs-riders' };
  const commit = await store.commit(files, `PCS: ryttertyper for ${files.length} ryttere (${fresh} nye, ${updated} opdateret)`);
  return {
    tone: skipped.length ? 'yellow' : 'green', httpStatus: 200,
    title: `Ryttertyper: ${files.length} ryttere gemt`,
    lines: [`${nf(fresh)} nye, ${nf(updated)} opdateret, ${nf(same)} uændrede.`, ...skipLines, DEPLOY_NOTE],
    saved: files.map((x) => x.path), commit: commit.sha, kind: 'pcs-riders',
  };
}
