// Helt løb ("Hent helt løb"): modtagelse, valideringsgrænse og backtestens brug
// af de nye felter. Syntetisk løb; intet hentes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, cpSync, rmSync, existsSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { processIngest } from '../../src/ingest/process';
import { fsStore } from '../../src/ingest/fsStore';
import { validateFixtures, formatReport } from '../../scripts/validateFixtures';
import { loadDataset, type StageData } from '../../src/backtest/dataset';
import { fullRuleKr, stageRuleKr } from '../../src/backtest/ruleKr';
import { ruleContext } from '../../src/backtest/evaluate';
import { raceStage, racePayload } from './syntheticRace';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const tmp = () => mkdtempSync(join(tmpdir(), 'race-test-'));
const send = (root: string, payload: any, force = false) => processIngest({ kind: 'pcs-race', payload: JSON.stringify(payload), force }, fsStore(root));
const H = 'fixtures/pcs-history';

test('komplet løb → grøn; filer i pcs-history; igen = allerede gemt', async () => {
  const root = tmp();
  const p = racePayload([raceStage(1), raceStage(2, { ttt: true }), raceStage(3)]);
  const r = await send(root, p);
  assert.equal(r.tone, 'green', JSON.stringify(r));
  assert.deepEqual(r.saved.sort(), [`${H}/paris-nice-2026-stage-1.json`, `${H}/paris-nice-2026-stage-2.json`, `${H}/paris-nice-2026-stage-3.json`, `${H}/paris-nice-2026-stages.json`, `${H}/paris-nice-2026-startlist.json`]);
  const again = await send(root, p);
  assert.deepEqual(again.saved, []); assert.match(again.title, /allerede gemt/);
  rmSync(root, { recursive: true });
});

test('hvert manglende felt gør kvitteringen gul og nævnes — også når bogmærket påstår "komplet"', async () => {
  const cases: Array<[string, (s: any) => void]> = [
    ['tidsafstande', (s) => s.results.forEach((r: any) => delete r.gapSec)],
    ['klassement', (s) => { s.gcFull = null; }],
    ['pointstilling', (s) => { s.classifications.points = null; }],
    ['bjergstilling', (s) => { s.classifications.kom = []; }],
    ['ungdomsstilling', (s) => { delete s.classifications.youth; }],
    ['pointstilling', (s) => { s.classifications.points.forEach((r: any) => delete r.points); }],
    ['mest angrebsivrige', (s) => { s.combativeSlug = null; }],
    ['dato', (s) => { s.stage.date = '2025-03-08'; }], // forkert år → udeladt
  ];
  for (const [what, breakIt] of cases) {
    const root = tmp(); const s = raceStage(1); breakIt(s); s.diagnose = { complete: true, missing: [] };
    const r = await send(root, racePayload([s]));
    assert.equal(r.tone, 'yellow', what); assert.match(r.lines.join('\n'), new RegExp(`mangler ${what}`));
    const saved = JSON.parse(readFileSync(join(root, H, 'paris-nice-2026-stage-1.json'), 'utf8'));
    assert.deepEqual(saved.diagnose.missing, [what]); assert.equal(saved.diagnose.complete, false);
    rmSync(root, { recursive: true });
  }
  const root = tmp(); const t = raceStage(2, { ttt: true }); t.ttt = null;
  assert.match((await send(root, racePayload([t]))).lines.join('\n'), /mangler holdtider/);
  rmSync(root, { recursive: true });
});

test('samme tabel som både point- og bjergstilling → begge mangler', async () => {
  const root = tmp(); const s = raceStage(1); s.classifications.kom = s.classifications.points;
  const r = await send(root, racePayload([s]));
  assert.equal(r.tone, 'yellow'); assert.match(r.lines.join('\n'), /mangler pointstilling, bjergstilling/);
  rmSync(root, { recursive: true });
});

test('etape uden resultat gemmes ikke; ikke-hentede etaper nævnes', async () => {
  const root = tmp(); const e = raceStage(2); e.results = [];
  const p = { ...racePayload([raceStage(1), e]), plannedStages: [1, 2, 3], fetchedStages: [1, 2] };
  const r = await send(root, p);
  assert.equal(r.tone, 'yellow');
  assert.match(r.lines.join('\n'), /Etape 2: ingen resultater fundet/); assert.match(r.lines.join('\n'), /etape 3 mangler/);
  assert.ok(!existsSync(join(root, H, 'paris-nice-2026-stage-2.json')));
  rmSync(root, { recursive: true });
});

test('ukendt løb/år, holdet-spil og sti-tricks afvises; en ringere udgave overskriver ikke', async () => {
  const root = tmp();
  for (const race of [{ slug: 'paris-nice', year: 1999 }, { slug: 'ukendt', year: 2026 }, { slug: 'tour-de-france', year: 2026 }, { slug: '../../x', year: 2026 }, { slug: 'paris-nice', year: '2026/..' }]) {
    const r = await send(root, { ...racePayload([raceStage(1)]), race });
    assert.equal(r.tone, 'red', JSON.stringify(race)); assert.deepEqual(r.saved, []);
  }
  await send(root, racePayload([raceStage(1)]));
  const poor = raceStage(1); poor.gcFull = null;
  const r = await send(root, { race: poor.race, stages: [poor] });
  assert.equal(r.tone, 'red'); assert.equal(r.canForce, true);
  assert.equal((await send(root, { race: poor.race, stages: [poor] }, true)).tone, 'yellow');
  rmSync(root, { recursive: true });
});

test('grænsen: ufuldstændigt/ødelagt historisk løb stopper ikke buildet — en fejl i det aktuelle spil gør', () => {
  const root = tmp(); const hist = join(root, 'hist'), pcs = join(root, 'pcs'); mkdirSync(hist);
  writeFileSync(join(hist, 'paris-nice-2026-stage-1.json'), ''); // tom
  const few = raceStage(3); few.results = few.results.slice(0, 5);
  writeFileSync(join(hist, 'paris-nice-2026-stage-3.json'), JSON.stringify(few));
  writeFileSync(join(hist, 'tour-de-france-2026-stage-18.json'), JSON.stringify({ results: [] }));
  const now = new Date('2026-12-24T12:00:00Z');
  const base = validateFixtures({ root: ROOT, historyDir: join(root, 'findes-ikke'), now });
  const a = validateFixtures({ root: ROOT, historyDir: hist, now });
  assert.equal(a.errors, 0, formatReport(a));
  assert.equal(a.warnings - base.warnings, 3);
  cpSync(join(ROOT, 'fixtures/pcs'), pcs, { recursive: true });
  writeFileSync(join(pcs, 'tour-de-france-2026-stage-18.json'), '');
  assert.ok(validateFixtures({ root: ROOT, pcsDir: pcs, historyDir: hist, now }).errors > 0);
  // backtesten udelader dem og lader fixtures/pcs gælde for holdet-spillet
  const ds = loadDataset(join(ROOT, 'fixtures/pcs'), join(ROOT, 'fixtures/riders'), null, hist);
  assert.equal(ds.skipped.length, 3); assert.ok(!ds.stages.some((s) => s.raceId === 'paris-nice-2026'));
  assert.ok(ds.stages.find((s) => s.raceId === 'tour-de-france-2026' && s.stageNo === 18)!.usable);
  rmSync(root, { recursive: true });
});

test('build:web læser ikke fixtures/pcs-history', () => {
  for (const f of ['scripts/buildWeb.ts', 'scripts/lib/formHistory.ts', 'src/lib/raceData.ts']) assert.doesNotMatch(readFileSync(join(ROOT, f), 'utf8'), /pcs-history/);
});

test('backtesten: importeret løb → datoer, holdtidskørsel og fuld regel-kr', async () => {
  const root = tmp();
  await send(root, racePayload([raceStage(1), raceStage(2, { ttt: true }), raceStage(3)]));
  const ds = loadDataset(join(ROOT, 'fixtures/pcs'), join(ROOT, 'fixtures/riders'), null, join(root, H));
  const st = ds.stages.filter((s) => s.raceId === 'paris-nice-2026');
  assert.deepEqual(st.map((s) => [s.stageNo, s.date, s.usable]), [[1, '2026-03-08', true], [2, '2026-03-09', true], [3, '2026-03-10', true]]);
  assert.equal(st[1].profile, 'ttt');
  for (const s of st) { const c = ruleContext(ds, s); assert.equal(fullRuleKr(s, c.prev, c.isFirst).coverage, 'fuld', `E${s.stageNo}`); }
  assert.equal(fullRuleKr(st[2], null, false).coverage, 'delvis'); // uden E2's stilling kan dagens point ikke regnes
  rmSync(root, { recursive: true });
});

test('fuld regel-kr: hånd-regnet etape', () => {
  const res = [['a', 'X', 1, 0], ['b', 'Y', 2, 59], ['c', 'Z', 3, 60], ['d', 'X', 4, 3 * 3600]].map(([slug, team, rank, gap]) => ({ slug, name: slug, team, rank, status: 'OK', gap })) as any[];
  const mk = (points: any, kom: any): Pick<StageData, 'profile' | 'results' | 'extra'> => ({
    profile: 'mountain', results: [...res, { slug: 'e', name: 'e', team: 'Y', rank: null, status: 'DNF' }],
    extra: { gapSec: Object.fromEntries(res.map((r) => [r.slug, r.gap])), gc: [{ rank: 1, slug: 'a' }, { rank: 2, slug: 'b' }], points, kom, youth: [{ slug: 'a' }, { slug: 'c' }], tttTeams: null, combative: 'd' },
  });
  const prev = mk([{ slug: 'b', points: 30 }], [{ slug: 'a', points: 5 }]);
  const now = mk([{ slug: 'a', points: 40 }, { slug: 'b', points: 38 }], [{ slug: 'a', points: 15 }, { slug: 'b', points: 2 }]);
  const { kr, coverage } = fullRuleKr(now, prev, false);
  assert.equal(coverage, 'fuld');
  assert.equal(kr.get('a')!.kr, 200000 + 60000 + 3000 * (40 + 10) + 100000 + 25000);            // gul; grøn/bjerg går videre
  assert.equal(kr.get('b')!.kr, 150000 + 30000 + 3000 * (8 + 2) + 90000 + 25000);               // nr. 2 i point bærer grøn (59 s = ingen straf)
  assert.equal(kr.get('c')!.kr, 130000 + 20000 + 15000 - 3000);                                 // hvid; 1 helt minut
  assert.equal(kr.get('d')!.kr, 120000 + 60000 - 90000 + 50000);                                // loft; mest angrebsivrige
  assert.equal(kr.get('e')!.kr, -50000);
  assert.deepEqual([...kr].map(([s, v]) => [s, v.stageKr]), [...stageRuleKr(now)].map(([s, v]) => [s, v.kr]));
});

test('nuværende etaper: kun TdF 2026 E14/E17/E18 har ekstra felter (E8 er en forkert tabel)', () => {
  const ds = loadDataset(join(ROOT, 'fixtures/pcs'), join(ROOT, 'fixtures/riders'), null);
  assert.deepEqual(ds.stages.filter((s) => s.extra).map((s) => `${s.raceId} E${s.stageNo}`), [14, 17, 18].map((n) => `tour-de-france-2026 E${n}`));
});

test('npm run import:race: samme filer som endpointet; exit 1 ved afvist', () => {
  const root = tmp(); const f = join(root, 'loeb.json');
  const run = (x: any) => { writeFileSync(f, JSON.stringify(x)); return spawnSync(process.execPath, [join(ROOT, 'node_modules/tsx/dist/cli.mjs'), join(ROOT, 'scripts/importRace.ts'), f, '--root', root], { encoding: 'utf8' }); };
  const ok = run({ tourspillet: 1, kind: 'pcs-race', payload: racePayload([raceStage(1)]) });
  assert.equal(ok.status, 0, ok.stdout + ok.stderr); assert.match(ok.stdout, /GRØN/);
  assert.ok(existsSync(join(root, H, 'paris-nice-2026-stage-1.json')));
  assert.equal(run({ tourspillet: 1, kind: 'holdet', payload: {} }).status, 1);
  rmSync(root, { recursive: true });
});
