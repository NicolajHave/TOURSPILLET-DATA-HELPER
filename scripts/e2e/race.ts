// scripts/e2e/race.ts — ENDE-TIL-ENDE for bogmærket "Hent helt løb".
//
//   npm run e2e:race
//
// Et FALSK lille løb (3 etaper: linjeløb, holdtidskørsel, linjeløb, hvor
// bjergstillingens side mangler) på en falsk procyclingstats.com i headless
// Chromium — intet netværk, alt andet afvises. Sidernes opbygning er et GÆT:
// testen beviser forløbet (stop/genoptag, portion, diagnose, download, import),
// ikke at selektorerne passer på de rigtige sider.
//
// (1) med opsætning: klik → Stop efter etape 1 → klik igen fortsætter uden at
//     hente etape 1 igen → aflevering → GUL kvittering: etape 3 mangler
//     bjergstilling; filerne i fixtures/pcs-history med diagnose.
// (2) uden opsætning i Vercel: samme klik → "Download løbet som én fil" →
//     npm run import:race → præcis de samme filer på disk.
import { createRequire } from 'node:module';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { fakeGithub, repoFixtures } from '../../test/ingest/fakeGithub';
import { raceStage, RIDERS } from '../../test/ingest/syntheticRace';
import { startLocalServer } from './localServer';
import { captureRegion } from '../buildBookmarklets';

const require = createRequire(import.meta.url);
const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const SECRET = 'e2e-hemmelig-kode-0123456789abcdefghijk';
const ENV = { TOURSPILLET_SECRET: SECRET, GITHUB_TOKEN: 'test-token', GITHUB_REPO: 'ejer/repo' };
const DATA: Record<number, any> = { 1: raceStage(1), 2: raceStage(2, { ttt: true }), 3: raceStage(3) };
const BASE = '/race/paris-nice/2026';

// ---- falske sider ----
const hms = (s: number) => `${Math.floor(s / 3600)}:${String(Math.floor(s / 60) % 60).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
const gapText = (s: number) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
const rider = (r: any) => `<a href="rider/${r.riderSlug}">${r.riderName ?? r.name}</a>`;
const team = (t: string) => `<a href="team/${t.toLowerCase().replace(/ /g, '-')}-2026">${t}</a>`;
const page = (title: string, body: string) => `<!doctype html><html><head><title>${title}</title></head><body>${body}</body></html>`;
const table = (cls: string, head: string[], rows: string[][]) => `<div class="${cls}"><table class="results"><thead><tr>${head.map((h) => `<th>${h}</th>`).join('')}</tr></thead><tbody>${rows.map((r) => `<tr>${r.map((c) => `<td>${c}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
// tid som hos kilder, der viser afstanden, ",," for samme tid og gemmer den fulde tid i et skjult felt
const timeCells = (rows: any[], total: number) => rows.map((r, i) => (i === 0 ? hms(total) : r.gapSec === rows[i - 1].gapSec ? ',,' : gapText(r.gapSec)) + `<span class="hide">${hms(total + r.gapSec)}</span>`);
const resultTable = (s: any) => { const t = timeCells(s.results, 14400); return table('tab', ['Rnk', 'Rider', 'Team', 'Bonis', 'Time'], s.results.map((r: any, i: number) => [String(r.rank), rider(r), team(r.team), i < 3 ? `${[10, 6, 4][i]}″` : '', t[i]])); };
const gcTable = (s: any) => { const t = timeCells(s.gcFull, 90000); return table('tab gc', ['Rnk', 'Prev', 'Rider', 'Team', 'Time'], s.gcFull.map((r: any, i: number) => [String(r.rank), '1', rider(r), team(r.team), t[i]])); };
const ptsTable = (cls: string, rows: any[]) => table(cls, ['Rnk', 'Prev', 'Rider', 'Team', 'Points'], rows.map((r: any) => [String(r.rank), '1', rider(r), team(r.team), String(r.points)]));
const youthTable = (rows: any[]) => { const t = timeCells(rows, 90100); return table('tab youth', ['Rnk', 'Prev', 'Rider', 'Team', 'Time'], rows.map((r: any, i: number) => [String(r.rank), '1', rider(r), team(r.team), t[i]])); };
function pcs(path: string): string | null {
  if (path === `${BASE}/stages`) return page('Stages', `<table><tbody>${[1, 2, 3].map((n) => `<tr><td>${String(7 + n).padStart(2, '0')}/03</td><td><span class="icon profile p1"></span></td><td><a href="race/paris-nice/2026/stage-${n}">Stage ${n}${n === 2 ? ' (TTT)' : ''} | A - B</a></td><td>150 km</td></tr>`).join('')}</tbody></table>`);
  if (path === `${BASE}/startlist`) return page('Startlist', [...new Set(RIDERS.map((r) => r.team))].map((t) => `<div>${team(t)}<ul>${RIDERS.filter((r) => r.team === t).map((r) => `<li><a href="rider/${r.slug}">${r.name}</a></li>`).join('')}</ul></div>`).join(''));
  const m = path.match(/\/stage-(\d)(?:-(gc|points|kom|youth))?$/);
  if (!m || !DATA[+m[1]]) return null;
  const s = DATA[+m[1]];
  const title = `Paris-Nice 2026 Stage ${m[1]}${m[1] === '2' ? ' (TTT)' : ''} (150 km)`;
  const result = m[1] === '2'
    ? table('tab', ['Rnk', 'Team', 'Time'], s.ttt.map((t: any, i: number) => [String(t.rank), team(t.team), i ? gapText(t.gapSec) : '0:28:10'])) + table('tab', ['', 'Rider'], s.results.map((r: any) => ['', rider(r) + team(r.team)]))
    : resultTable(s);
  // stillingssiderne har også etaperesultatet (som erfaret i pcs-results.js v7.5)
  if (m[2] === 'gc') return page(title, result + gcTable(s));
  if (m[2] === 'points') return page(title, result + gcTable(s) + ptsTable('tab points', s.classifications.points) + ptsTable('tab', s.classifications.kom));
  if (m[2] === 'kom') return m[1] === '3' ? null : page(title, result + gcTable(s) + ptsTable('tab', s.classifications.points) + ptsTable('tab kom', s.classifications.kom));
  if (m[2] === 'youth') return page(title, result + gcTable(s) + youthTable(s.classifications.youth));
  return page(title, `<ul><li>Date: ${s.stage.date}</li><li>Vertical meters: 1000</li><li>ProfileScore: 40</li></ul>${result}<div>Most combative: <a href="rider/${s.combativeSlug}">x</a></div>`);
}

async function main() {
  const gh = fakeGithub({ files: repoFixtures(ROOT) });
  const srv = await startLocalServer(join(ROOT, 'public'), { env: ENV, fetch: gh.fetch });
  const bare = await startLocalServer(join(ROOT, 'public'), { env: {} });
  const { chromium } = require('playwright');
  const browser = await chromium.launch();
  const context = await browser.newContext({ acceptDownloads: true });
  const hits: Array<{ path: string; at: number }> = [], external: string[] = [], errors: string[] = [];
  await context.route('**/*', async (route: any) => {
    const u = new URL(route.request().url());
    if (u.origin === srv.origin || u.origin === bare.origin) return route.continue();
    if (u.host === 'www.procyclingstats.com') {
      const nav = route.request().isNavigationRequest();
      if (!nav) hits.push({ path: u.pathname, at: Date.now() });
      const body = pcs(u.pathname);
      return route.fulfill({ status: body ? 200 : 404, contentType: 'text/html; charset=utf-8', body: body ?? 'Not found' });
    }
    external.push(u.href); return route.abort();
  });
  context.on('page', (p: any) => p.on('pageerror', (e: Error) => errors.push(`${p.url()}: ${e.message}`)));
  const pg = await context.newPage();
  const DELAY = 120;
  const bookmark = async (origin: string, secret?: string) => {
    await pg.goto(`${origin}/indsend.html`);
    if (secret) { await pg.fill('#secret', secret); await pg.click('#save'); }
    const href: string = await pg.getAttribute('#bm-pcsRace', 'href');
    assert.ok(!decodeURIComponent(href).includes(SECRET), 'koden står i bogmærket');
    const fast = decodeURIComponent(href).replace('"gameId":618', `"gameId":618,"delayMs":${DELAY}`); // kun testen: kortere pause
    assert.notEqual(fast, decodeURIComponent(href));
    return 'javascript:' + encodeURIComponent(fast.slice('javascript:'.length));
  };
  const click = async (href: string) => {
    const popup = context.waitForEvent('page');
    await pg.evaluate((h: string) => { document.getElementById('__bm')?.remove(); const a = document.createElement('a'); a.id = '__bm'; a.href = h; a.textContent = 'bm'; document.body.appendChild(a); }, href);
    await pg.click('#__bm');
    return popup;
  };
  const box = pg.locator('[data-tourspillet]');

  // ================= (1) med opsætning: stop + genoptag =================
  const bm = await bookmark(srv.origin, SECRET);
  await pg.goto(`https://www.procyclingstats.com${BASE}/stage-1`);
  const first = await click(bm);
  await box.filter({ hasText: 'etape 1 (1/3)' }).waitFor();
  await box.locator('button', { hasText: 'Stop' }).click();
  await box.filter({ hasText: 'Stoppet. 1/3 etaper hentet' }).waitFor({ timeout: 20000 });
  assert.equal(await first.locator('.kv').count(), 0, 'intet sendes ved stop');
  await first.close();
  const s1 = hits.map((h) => h.path);
  assert.deepEqual(s1, ['/stages', '/startlist', '/stage-1', '/stage-1-gc', '/stage-1-points', '/stage-1-kom', '/stage-1-youth'].map((x) => BASE + x));
  hits.length = 0;
  await pg.reload(); // også efter genindlæsning
  const popup = await click(bm);
  await popup.locator('.kv:not(.diagnose)').waitFor({ timeout: 30000 });
  assert.deepEqual(hits.map((h) => h.path), ['/stage-2', '/stage-2-gc', '/stage-2-points', '/stage-2-kom', '/stage-2-youth', '/stage-3', '/stage-3-gc', '/stage-3-points', '/stage-3-kom', '/stage-3-youth'].map((x) => BASE + x), 'genoptager uden at hente igen, én gang pr. side');
  for (let i = 1; i < hits.length; i++) assert.ok(hits[i].at - hits[i - 1].at >= DELAY - 25, 'pause mellem hentninger');
  const kv = popup.locator('.kv:not(.diagnose)');
  assert.match(await kv.getAttribute('class'), /yellow/);
  assert.equal(await kv.locator('h2').textContent(), 'Paris-Nice 2026: 3 etaper gemt — 1 mangler felter');
  assert.match(await kv.textContent(), /Etape 3: gemt, men mangler bjergstilling\./);
  assert.doesNotMatch(await kv.textContent(), /Etape [12]:/);
  const diag = popup.locator('.kv.diagnose');
  assert.match(await diag.getAttribute('class'), /yellow/);
  assert.match(await diag.textContent(), /3 af 3 etaper hentet, 2 komplette/);
  assert.match(await diag.locator('pre').textContent(), /404 .*stage-3-kom[\s\S]*\[points\] tabel \d+: 12 rækker/);
  assert.ok(!(await pg.content()).includes(SECRET));
  await box.filter({ hasText: 'Afleveret ✓' }).waitFor();
  assert.equal(await pg.evaluate(() => Object.keys(localStorage).length), 0, 'fremdriften ryddes efter aflevering');

  // ---- indholdet svarer til det falske løb ----
  assert.equal(gh.commits.length, 1);
  assert.deepEqual(gh.commits[0].changes.map((c) => c.path).sort(), ['stage-1', 'stage-2', 'stage-3', 'stages', 'startlist'].map((x) => `fixtures/pcs-history/paris-nice-2026-${x}.json`));
  const file = (x: string) => JSON.parse(gh.files.get(`fixtures/pcs-history/paris-nice-2026-${x}.json`)!);
  for (const n of [1, 3]) {
    const f = file(`stage-${n}`), d = DATA[n];
    assert.deepEqual(f.results.map((r: any) => [r.rank, r.riderSlug, r.gapSec]), d.results.map((r: any) => [r.rank, r.riderSlug, r.gapSec]));
    assert.deepEqual(f.results.slice(0, 4).map((r: any) => r.bonusSec), [10, 6, 4, undefined]);
    assert.deepEqual(f.gc, d.gc);
    assert.equal(f.stage.verticalM, 1000);
  }
  for (const n of [1, 2, 3]) {
    const f = file(`stage-${n}`), d = DATA[n];
    assert.deepEqual(f.gcFull, d.gcFull); assert.deepEqual(f.classifications.points, d.classifications.points); assert.deepEqual(f.classifications.youth, d.classifications.youth);
    assert.deepEqual(f.classifications.kom, n === 3 ? null : d.classifications.kom);
    assert.equal(f.combativeSlug, d.combativeSlug); assert.equal(f.stage.date, d.stage.date);
    assert.equal(f.diagnose.complete, n !== 3); assert.deepEqual(f.diagnose.missing, n === 3 ? ['bjergstilling'] : []);
  }
  assert.equal(file('stage-2').stage.discipline, 'ttt'); assert.deepEqual(file('stage-2').ttt, DATA[2].ttt);
  assert.equal(file('startlist').riders.length, 60); assert.equal(file('startlist').riders[0].team, 'Hold A');
  await popup.close();

  // ---- to pointtabeller, der ikke kan skelnes → hellere "mangler" end et gæt ----
  const P = DATA[1].classifications;
  const pick = (body: string) => pg.evaluate(`(() => { ${captureRegion('pcs-race.js')}; const d = new DOMParser().parseFromString(${JSON.stringify(body)}, 'text/html'); const r = RACE_PCS.parseStanding(d, 'kom'); return { first: r.rows && r.rows[0].riderSlug, note: r.note }; })()`);
  const amb: any = await pick(ptsTable('tab', P.points) + ptsTable('tab', P.kom));
  assert.equal(amb.first, null); assert.match(amb.note, /tvetydig/);
  assert.equal(((await pick(ptsTable('tab hide', P.points) + ptsTable('tab', P.kom))) as any).first, P.kom[0].riderSlug);

  // ================= (2) uden opsætning: download + import:race =================
  const bm2 = await bookmark(bare.origin);
  await pg.goto(`https://www.procyclingstats.com${BASE}/stage-3`);
  const pop2 = await click(bm2);
  await pop2.locator('.kv.diagnose').waitFor({ timeout: 30000 });
  assert.match(await pop2.locator('.kv.diagnose').textContent(), /ikke sat op i Vercel/);
  assert.equal(await pop2.locator('.kv').count(), 1, 'intet forsøg på at sende');
  const dl = pop2.waitForEvent('download');
  await pop2.click('#dlRace');
  const d = await dl;
  assert.equal(d.suggestedFilename(), 'paris-nice-2026-helt-loeb.json');
  const tmp = mkdtempSync(join(tmpdir(), 'e2e-race-'));
  const f = join(tmp, d.suggestedFilename());
  await d.saveAs(f);
  const r = spawnSync('npm', ['run', '-s', 'import:race', '--', f, '--root', tmp], { cwd: ROOT, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /GUL: Paris-Nice 2026: 3 etaper gemt — 1 mangler felter/);
  const strip = (j: any) => { delete j.capturedAt; return j; };
  for (const x of ['stage-1', 'stage-2', 'stage-3', 'stages', 'startlist']) assert.deepEqual(strip(JSON.parse(readFileSync(join(tmp, `fixtures/pcs-history/paris-nice-2026-${x}.json`), 'utf8'))), strip(file(x)), x);
  rmSync(tmp, { recursive: true, force: true });

  assert.deepEqual(errors, [], 'sidefejl'); assert.deepEqual(external, [], 'forsøg på at nå rigtige sider');
  await browser.close(); await srv.close(); await bare.close();
  console.log('✓ Helt løb (3 etaper, 17 sider): stop + genoptag uden dobbelthentning, gul diagnose for etape 3 (bjergstilling mangler), filer i fixtures/pcs-history.');
  console.log('✓ Uden opsætning: download som én fil → npm run import:race → samme filer.');
}
main().catch((e) => { console.error('✗ e2e:race FEJLEDE:', e?.stack ?? e); process.exit(1); });
