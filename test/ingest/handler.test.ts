// Indsendelses-endpointet (src/ingest/handler.ts) med GitHub i hukommelsen
// (test/ingest/fakeGithub.ts), seedet med repoets egne fixtures (Touren efter
// etape 18; etape 19–21 er skabeloner).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { handleIngest, MAX_BODY_BYTES } from '../../src/ingest/handler';
import type { GameEntry } from '../../src/ingest/races';
import { fakeGithub, repoFixtures, type FakeGithub } from './fakeGithub';
import { holdetAfter19, stage19 } from './synthetic';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const SEED = repoFixtures(ROOT);
const SECRET = 'hemmelig-kode-0123456789-abcdefghij';
const ENV = { TOURSPILLET_SECRET: SECRET, GITHUB_TOKEN: 'test-token', GITHUB_REPO: 'ejer/repo' };
const NOW = () => new Date('2026-07-24T19:00:00Z');
const TOUR = 'tour-de-france-2026';

function setup(env: Record<string, string | undefined> = ENV, files = SEED, games?: GameEntry[]) {
  const gh = fakeGithub({ files });
  const call = (body: BodyInit | null, headers: Record<string, string> = {}, method = 'POST') =>
    handleIngest(new Request('https://tool.example/api/ingest', { method, body, headers }), { env, fetch: gh.fetch, now: NOW, games });
  const json = (fields: Record<string, unknown>) => call(JSON.stringify(fields), { 'Content-Type': 'application/json' });
  return { gh, call, json };
}
const send = (j: (f: Record<string, unknown>) => Promise<Response>, kind: string, payload: unknown, extra: Record<string, unknown> = {}) =>
  j({ secret: SECRET, kind, payload: typeof payload === 'string' ? payload : JSON.stringify(payload), ...extra });
const body = async (r: Response) => r.json() as Promise<any>;
const committedPaths = (gh: FakeGithub) => gh.commits.flatMap((c) => c.changes.map((x) => x.path));
const rd = (p: string) => JSON.parse(SEED.get(p)!);
const withoutRace = (prefix: string) => new Map([...SEED].filter(([k]) => !(k.includes(`/${prefix}-stage-`) || k.includes(`/${prefix}-after-stage-`))));

test('GET svarer kun om endpointet er sat op; kort kode = ikke sat op', async () => {
  assert.deepEqual(await (await setup().call(null, {}, 'GET')).json(), { ready: true });
  assert.deepEqual(await (await setup({}).call(null, {}, 'GET')).json(), { ready: false });
  assert.deepEqual(await (await setup({ ...ENV, TOURSPILLET_SECRET: 'kort' }).call(null, {}, 'GET')).json(), { ready: false });
  assert.equal((await setup().call(null, {}, 'PUT')).status, 405);
});

test('manglende opsætning → 503 med dansk forklaring, ingen stak-udskrift', async () => {
  const r = await setup({ TOURSPILLET_SECRET: 'x' }).json({ secret: 'x', kind: 'holdet', payload: '{}' });
  assert.equal(r.status, 503);
  const b = await body(r);
  assert.equal(b.title, 'Indsendelse er ikke sat op endnu');
  assert.match(b.lines.join(' '), /TOURSPILLET_SECRET \(mindst 32/);
  assert.match(b.lines.join(' '), /GITHUB_TOKEN/);
  assert.doesNotMatch(JSON.stringify(b), /at .*\.ts:\d+/);
});

test('repo fra Vercels systemvariabler når GITHUB_REPO mangler', async () => {
  const a = await setup({ TOURSPILLET_SECRET: SECRET, GITHUB_TOKEN: 't', VERCEL_GIT_REPO_OWNER: 'ejer', VERCEL_GIT_REPO_SLUG: 'repo' }).call(null, {}, 'GET');
  assert.deepEqual(await a.json(), { ready: true });
});

test('forkert kode → 401, intet læst eller gemt; formular-POST (fremmed side) → 415', async () => {
  const { gh, json, call } = setup();
  const r = await json({ secret: 'forkert', kind: 'holdet', gameId: '618', payload: JSON.stringify(holdetAfter19(ROOT)) });
  assert.equal(r.status, 401);
  assert.equal((await body(r)).title, 'Forkert kode');
  assert.equal((await json({ kind: 'holdet', payload: '{}' })).status, 401);
  const form = new URLSearchParams({ secret: SECRET, kind: 'holdet', gameId: '618', payload: '{}' });
  assert.equal((await call(form.toString(), { 'Content-Type': 'application/x-www-form-urlencoded' })).status, 415);
  assert.equal((await call(JSON.stringify({ secret: SECRET }), { 'Content-Type': 'text/plain' })).status, 415);
  assert.equal(gh.calls.length, 0);
});

test('svaret er altid JSON med nosniff og no-store (ingen HTML-kvittering længere)', async () => {
  const r = await send(setup().json, 'pcs-result', stage19(ROOT, { winnerName: '<script>alert(1)</script>' }));
  assert.match(r.headers.get('content-type')!, /^application\/json/);
  assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(r.headers.get('cache-control'), 'no-store');
  const b = await body(r);
  assert.match(b.lines[0], /<script>alert\(1\)<\/script>/); // rå tekst i JSON; indsend-siden viser den som tekst
});

test('aftenen: PCS først, så holdet → begge grønne, etape 19 udledt; igen = "allerede gemt"', async () => {
  const { gh, json } = setup();
  const p = await body(await send(json, 'pcs-result', stage19(ROOT)));
  assert.equal(p.tone, 'green', JSON.stringify(p));
  assert.match(p.title, /^Etape 19: resultat gemt, \d+ ryttere$/);
  const h = await body(await send(json, 'holdet', holdetAfter19(ROOT), { gameId: '618' }));
  assert.equal(h.tone, 'green', JSON.stringify(h));
  assert.equal(h.stage, 19);
  assert.equal(h.title, 'Etape 19: holdet-priser gemt, 206 ryttere');
  assert.match(h.lines.join(' '), /regnet ud: 19/);
  assert.match(h.lines.join(' '), /ca\. 2 minutter/);
  assert.deepEqual(committedPaths(gh), [`fixtures/pcs/${TOUR}-stage-19.json`, `fixtures/holdet/${TOUR}-after-stage-19.json`]);
  assert.deepEqual(JSON.parse(gh.files.get(`fixtures/holdet/${TOUR}-after-stage-19.json`)!), holdetAfter19(ROOT));
  const again = await body(await send(json, 'holdet', holdetAfter19(ROOT), { gameId: '618' }));
  assert.equal(again.tone, 'green'); assert.match(again.title, /allerede gemt/);
  const again2 = await body(await send(json, 'pcs-result', { ...stage19(ROOT), capturedAt: '2026-07-24T19:30:00.000Z' }));
  assert.match(again2.title, /allerede gemt/);
  assert.equal(gh.commits.length, 2);
});

test('etapenummer (a): anden holdet-indsendelse samme aften → spørgsmål, ikke stiltiende N+1', async () => {
  const { gh, json } = setup();
  await send(json, 'pcs-result', stage19(ROOT));
  await send(json, 'holdet', holdetAfter19(ROOT), { gameId: '618' });
  const v2 = holdetAfter19(ROOT); v2.items[1].price += 7_000; // holdet opdaterede resten af priserne
  const q = await body(await send(json, 'holdet', v2, { gameId: '618' }));
  assert.equal(q.tone, 'yellow', JSON.stringify(q));
  assert.equal(q.title, 'Hvilken etape er det?');
  assert.match(q.question.text, /ny udgave af etape 19.*efter etape 20/);
  assert.deepEqual(q.question.choices.map((c: any) => [c.stage, !!c.force]), [[19, true], [20, false]]);
  assert.equal(gh.commits.length, 2);
  // "efter etape 20" uden resultat for 20 → rødt, ikke et gæt
  const after20 = await body(await send(json, 'holdet', v2, { gameId: '618', stage: '20' }));
  assert.equal(after20.tone, 'red'); assert.match(after20.title, /etape 20 er ikke gemt endnu/);
  // "ny udgave af 19" → erstatter
  const repl = await body(await send(json, 'holdet', v2, { gameId: '618', stage: '19', force: '1' }));
  assert.equal(repl.tone, 'green', JSON.stringify(repl));
  assert.deepEqual(gh.commits.at(-1)!.changes.map((c) => c.path), [`fixtures/holdet/${TOUR}-after-stage-19.json`]);
  // også uden ny etape: holdet først (snapshot 18 = resultat 18) → spørgsmål
  const { json: j2, gh: g2 } = setup();
  const q2 = await body(await send(j2, 'holdet', holdetAfter19(ROOT), { gameId: '618' }));
  assert.equal(q2.title, 'Hvilken etape er det?'); assert.equal(g2.commits.length, 0);
});

test('etapenummer (b): første snapshot før PCS-resultatet gemmes ikke som etape 0 af sig selv', async () => {
  const { gh, json } = setup(ENV, withoutRace(TOUR));
  const q = await body(await send(json, 'holdet', holdetAfter19(ROOT), { gameId: '618' }));
  assert.equal(q.tone, 'yellow'); assert.equal(q.title, 'Hvilken etape er det?');
  assert.deepEqual(q.question.choices, [{ label: 'Ja, priserne før løbet (etape 0)', stage: 0 }]);
  assert.equal(gh.commits.length, 0);
  // etape 1-resultatet kommer → snapshot bliver etape 1
  assert.equal((await body(await send(json, 'pcs-result', rd(`fixtures/pcs/${TOUR}-stage-1.json`)))).saved.length, 1); // gul: etape 1 har ingen samlet stilling
  const h = await body(await send(json, 'holdet', holdetAfter19(ROOT), { gameId: '618' }));
  assert.equal(h.tone, 'green', JSON.stringify(h)); assert.equal(h.stage, 1);
  // eget valg "før løbet" virker også
  const { json: j3 } = setup(ENV, withoutRace(TOUR));
  const pre = await body(await send(j3, 'holdet', holdetAfter19(ROOT), { gameId: '618', stage: '0' }));
  assert.equal(pre.tone, 'green'); assert.equal(pre.stage, 0);
});

test('etapenummer (c): løb med prolog — etape 0 er prologen, ikke "før løbet"', async () => {
  const games = [{ gameId: 700, race: 'giro-d-italia', year: 2026, firstStage: 0 }];
  const { gh, json } = setup(ENV, SEED, games);
  const first = await body(await send(json, 'holdet', holdetAfter19(ROOT), { gameId: '700' }));
  assert.equal(first.tone, 'red'); assert.match(first.title, /prologens resultat/);
  const pre = await body(await send(json, 'holdet', holdetAfter19(ROOT), { gameId: '700', stage: '0' }));
  assert.equal(pre.tone, 'red', 'etape 0 må ikke bruges som "før løbet" i et prolog-løb');
  const prolog = { ...rd(`fixtures/pcs/${TOUR}-stage-1.json`), race: { slug: 'giro-d-italia', year: 2026 } };
  prolog.stage = { ...prolog.stage, stageNo: 0 };
  assert.equal((await body(await send(json, 'pcs-result', prolog))).saved.length, 1);
  const h = await body(await send(json, 'holdet', holdetAfter19(ROOT), { gameId: '700' }));
  assert.equal(h.tone, 'green', JSON.stringify(h)); assert.equal(h.stage, 0);
  assert.deepEqual(gh.commits.at(-1)!.changes.map((c) => c.path), ['fixtures/holdet/giro-d-italia-2026-after-stage-0.json']);
});

test('holdet: priserne er de samme som seneste snapshot → gul, intet gemt', async () => {
  const { gh, json } = setup();
  const j = rd(`fixtures/holdet/${TOUR}-after-stage-18.json`);
  j.items = j.items.map((it: any) => ({ ...it, popularity: (it.popularity ?? 0) + 0.001 }));
  const b = await body(await send(json, 'holdet', j, { gameId: '618' }));
  assert.equal(b.tone, 'yellow');
  assert.equal(b.title, 'Holdet har ikke opdateret priserne endnu');
  assert.equal(gh.commits.length, 0);
});

test('holdet: ret etapenummeret → filen flyttes i ét commit; "Overskriv alligevel" efter flytning beholder moveFrom', async () => {
  const { gh, json } = setup();
  await send(json, 'pcs-result', stage19(ROOT));
  await send(json, 'holdet', holdetAfter19(ROOT), { gameId: '618' }); // gemt som 19
  // flyt til 18, hvor der ligger andre data → rød med force
  const r = await body(await send(json, 'holdet', holdetAfter19(ROOT), { gameId: '618', stage: '18', moveFrom: '19' }));
  assert.equal(r.tone, 'red'); assert.equal(r.canForce, true);
  // indsend-siden sender SAMME felter + force (moveFrom med)
  const f = await body(await send(json, 'holdet', holdetAfter19(ROOT), { gameId: '618', stage: '18', moveFrom: '19', force: '1' }));
  assert.equal(f.tone, 'green', JSON.stringify(f));
  assert.deepEqual(gh.commits.at(-1)!.changes.map((c) => [c.path, c.content === null]), [
    [`fixtures/holdet/${TOUR}-after-stage-19.json`, true],
    [`fixtures/holdet/${TOUR}-after-stage-18.json`, false],
  ]);
  assert.ok(!gh.files.has(`fixtures/holdet/${TOUR}-after-stage-19.json`), 'samme data må ikke ligge under to etaper');
});

test('fremtidigt sæt: etape 3 overskrevet med afkortet liste, mens etape 4 findes → rød (buildet ville stoppe)', async () => {
  const { gh, json } = setup();
  const e3 = rd(`fixtures/pcs/${TOUR}-stage-3.json`);
  const short = { ...e3, results: e3.results.filter((r: any) => r.rank != null).slice(0, 120) };
  const b = await body(await send(json, 'pcs-result', short, { force: '1' }));
  assert.equal(b.tone, 'red', JSON.stringify(b));
  assert.match(b.lines.join(' '), /^Etape 4: .*kun 120 kom i mål på etape 3/);
  assert.match(b.lines.join(' '), /buildet ville stoppe/);
  assert.equal(gh.commits.length, 0);
});

test('holdet: ukendt spil og ødelagt snapshot afvises', async () => {
  const { gh, json } = setup();
  await send(json, 'pcs-result', stage19(ROOT));
  assert.equal((await body(await send(json, 'holdet', holdetAfter19(ROOT), { gameId: '999' }))).title, 'Ukendt holdet-spil');
  const half = holdetAfter19(ROOT); half.items = half.items.slice(0, 20);
  assert.equal((await body(await send(json, 'holdet', half, { gameId: '618' }))).tone, 'red');
  const zero = holdetAfter19(ROOT); zero.items[0].price = 0;
  assert.match((await body(await send(json, 'holdet', zero, { gameId: '618' }))).lines.join(' '), /pris 0/);
  assert.equal(gh.commits.length, 1);
});

test('PCS-resultat: andet indhold → rød + force; den samlede stilling som etaperesultat → rød', async () => {
  const { gh, json } = setup();
  await send(json, 'pcs-result', stage19(ROOT));
  const other = stage19(ROOT); [other.results[0].rank, other.results[1].rank] = [2, 1];
  const c = await body(await send(json, 'pcs-result', other));
  assert.equal(c.tone, 'red'); assert.equal(c.canForce, true);
  assert.equal((await body(await send(json, 'pcs-result', other, { force: '1' }))).tone, 'green');
  const e18 = rd(`fixtures/pcs/${TOUR}-stage-18.json`);
  const gcAs = stage19(ROOT);
  gcAs.results = gcAs.results.map((r: any, i: number) => (i < 10 ? { ...r, riderName: e18.gc[i].name } : r));
  const b = await body(await send(json, 'pcs-result', gcAs, { force: '1' }));
  assert.equal(b.tone, 'red'); assert.match(b.lines.join(' '), /SAMLEDE STILLING/);
  assert.equal(gh.commits.length, 2);
});

test('PCS-resultat: etapen og løbet læses fra payloaden; sti-manipulation afvises', async () => {
  const { gh, json } = setup();
  for (const bad of [
    { race: { slug: '../../.github/workflows/x', year: 2026 } },
    { race: { slug: 'tour-de-france', year: '2026/../../x' } },
    { race: { slug: 'tour-de-france', year: 20266 } },
    { stage: { stageNo: '19/../../x' } },
    { stage: { stageNo: 99 } },
    { stage: { stageNo: null } },
  ]) {
    const b = await body(await send(json, 'pcs-result', { ...stage19(ROOT), ...bad }));
    assert.equal(b.tone, 'red', JSON.stringify(bad));
  }
  const b = await body(await send(json, 'pcs-result', stage19(ROOT), { stage: '3' }));
  assert.deepEqual(b.saved, [`fixtures/pcs/${TOUR}-stage-19.json`]);
  for (const st of ['1/../../x', '19.5', '-1', '31', ' 3']) {
    const h = await body(await send(json, 'holdet', holdetAfter19(ROOT), { gameId: '618', stage: st }));
    assert.equal(h.tone, 'red', st);
  }
  assert.ok(gh.commits.every((c) => c.changes.every((x) => /^fixtures\/(holdet|pcs|riders)\/[a-z0-9-]+\.json$/.test(x.path))));
});

test('for stor krop → 413', async () => {
  const { gh, call } = setup();
  const r = await call('{"payload":"' + 'a'.repeat(MAX_BODY_BYTES + 10) + '"}', { 'Content-Type': 'application/json' });
  assert.equal(r.status, 413);
  assert.match((await body(r)).title, /For meget data/);
  const stream = new ReadableStream({ start(c) { for (let i = 0; i < 5; i++) c.enqueue(new Uint8Array(MAX_BODY_BYTES / 4)); c.close(); } });
  const r2 = await handleIngest(new Request('https://tool.example/api/ingest', { method: 'POST', body: stream, headers: { 'Content-Type': 'application/json' }, duplex: 'half' } as any), { env: ENV, fetch: gh.fetch });
  assert.equal(r2.status, 413);
  assert.equal(gh.calls.length, 0);
});

test('ryttertyper: én portion = ét commit via tree-API; ugyldige springes over; igen = uændret', async () => {
  const { gh, json } = setup();
  const yates = rd('fixtures/riders/rider-adam-yates.json');
  const riders = [
    { ...yates, capturedAt: '2026-07-01T10:00:00.000Z' },
    { rider: { slug: 'ny-rytter', name: 'Ny Rytter', specialties: { climber: 10 } }, results: [], sourceUrl: 'x', capturedAt: '2026-07-01T10:00:00.000Z' },
    { rider: { slug: '../../hack', name: 'Hack' }, results: [], capturedAt: '2026-07-01T10:00:00.000Z' },
    { rider: { slug: 'uden-tid', name: 'Uden Tid' }, results: [] },
  ];
  const b = await body(await send(json, 'pcs-riders', riders));
  assert.equal(b.tone, 'yellow', JSON.stringify(b));
  assert.equal(gh.commits.length, 1);
  assert.deepEqual(committedPaths(gh).sort(), ['fixtures/riders/rider-adam-yates.json', 'fixtures/riders/rider-ny-rytter.json']);
  assert.match(b.lines.join(' '), /2 sprunget over/);
  assert.ok(!gh.calls.some((c) => c.includes('/contents/')), 'ingen Contents-listing');
  const again = await body(await send(json, 'pcs-riders', riders.slice(0, 2)));
  assert.match(again.title, /allerede gemt/);
  assert.equal(gh.commits.length, 1);
});

test('GitHub afviser nøglen → rød med forklaring, intet gemt', async () => {
  const r = await send(setup({ ...ENV, GITHUB_TOKEN: 'forkert-token' }).json, 'pcs-result', stage19(ROOT));
  assert.equal(r.status, 502);
  assert.match((await body(r)).lines.join(' '), /GITHUB_TOKEN/);
});

test('api/ingest.ts eksporterer en fetch-handler', async () => {
  const mod = await import('../../api/ingest');
  assert.equal(typeof mod.default.fetch, 'function');
  assert.ok(readFileSync(join(ROOT, 'api/ingest.ts'), 'utf8').includes('handleIngest'));
});
