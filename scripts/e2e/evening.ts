// scripts/e2e/evening.ts — ENDE-TIL-ENDE: en hel aften på to klik.
//
//   npm run e2e:evening
//
// Lokal server med handleren (src/ingest/handler.ts) + public/, GitHub i
// hukommelsen (test/ingest/fakeGithub.ts, seedet med repoets fixtures: Touren
// efter etape 18). Headless Chromium; holdet.dk og procyclingstats.com er
// FALSKE sider (syntetisk HTML/JSON, opsnappet med context.route — intet
// netværk; alt andet afvises). Bogmærkerne hentes fra indsend-siden præcis som
// brugeren får dem og "klikkes" som javascript:-links.
//
// Transport: bogmærket åbner indsend-siden i en ny fane, afleverer data med
// postMessage efter håndtryk, og indsend-siden sender til /api/ingest med
// koden fra sit eget localStorage. Koden må aldrig stå i bogmærkerne eller i
// de fremmede siders DOM — det tjekkes.
//
// Aftenen: (1) PCS-etaperesultat på etapesiden → kvittering grøn, etape 19.
//          (2) Holdet-priser på holdet.dk → kvittering grøn, etape 19.
// Testen kræver, at præcis de to rigtige filer blev committet med det rigtige
// indhold, og at aftenen tog under 2 minutter. Derudover (uden for tiden):
// rytternavn med HTML vises som tekst; nødvejen (siden afbryder forbindelsen
// til den åbnede fane → udklipsholder → "Indsæt her"); en fremmed side kan
// ikke aflevere data; og ryttertype-bogmærket på en falsk startliste.
//
// Playwright er forudinstalleret globalt — installeres IKKE i repoet.
import { createRequire } from 'node:module';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { fakeGithub, repoFixtures } from '../../test/ingest/fakeGithub';
import { holdetAfter19, stage19 } from '../../test/ingest/synthetic';
import { startLocalServer } from './localServer';
import { buildBookmarklets, OUT_FILE } from '../buildBookmarklets';
import { readFileSync } from 'node:fs';

const require = createRequire(import.meta.url);
const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const SECRET = 'e2e-hemmelig-kode-0123456789abcdefghijk';
const XSS = '<img src=x onerror="window.__xss=1">Falsk Vinder';
const ENV = { TOURSPILLET_SECRET: SECRET, GITHUB_TOKEN: 'test-token', GITHUB_REPO: 'ejer/repo' };

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!));

// ---- falske sider (passer til selektorerne i scripts/snippets/pcs-results.js) ----
function pcsStagePage(s: any): string {
  const rows = s.results.map((r: any) => `<tr><td>${r.rank}</td><td>${r.rank}</td><td><a href="rider/${r.riderSlug}">${esc(r.riderName)}</a></td><td><a href="team/${esc((r.team || 'x').toLowerCase().replace(/[^a-z]+/g, '-'))}-2026">${esc(r.team || '')}</a></td><td>4:12:03</td></tr>`).join('');
  return `<!doctype html><html><head><title>Tour de France 2026 Stage 19 results (127.9 km)</title></head><body>
  <h1>Tour de France 2026 · Stage 19</h1>
  <ul class="infolist"><li>Distance: 127.9 km</li><li>ProfileScore: 357</li><li>Vertical meters: 3572</li></ul>
  <table class="results"><thead><tr><th>Rnk</th><th>Bib</th><th>Rider</th><th>Team</th><th>Time</th></tr></thead><tbody>${rows}</tbody></table>
  </body></html>`;
}
function pcsGcPage(gcRows: Array<{ slug: string; name: string }>): string {
  const rows = gcRows.map((g, i) => `<tr><td>${i + 1}</td><td>${i + 1}</td><td><a href="rider/${g.slug}">${esc(g.name)}</a></td><td>+0:${String(i).padStart(2, '0')}</td></tr>`).join('');
  return `<!doctype html><html><head><title>GC</title></head><body><table><thead><tr><th>Rnk</th><th>Prev</th><th>Rider</th><th>Time</th></tr></thead><tbody>${rows}</tbody></table></body></html>`;
}
const FAKE_RIDERS = [
  { slug: 'falsk-klatrer', name: 'Falsk Klatrer', climber: 1274, sprint: 12 },
  { slug: 'falsk-sprinter', name: 'Falsk Sprinter', climber: 30, sprint: 2100 },
  { slug: 'falsk-hjaelper', name: 'Falsk Hjælper', climber: 200, sprint: 150 },
];
function pcsStartlistPage(): string {
  return `<!doctype html><html><body><h1>Startlist</h1><ul>${FAKE_RIDERS.map((r) => `<li><a href="rider/${r.slug}">${esc(r.name)}</a></li>`).join('')}</ul></body></html>`;
}
function pcsRiderPage(r: typeof FAKE_RIDERS[number]): string {
  return `<!doctype html><html><body><h1>${esc(r.name)}</h1>
  <div class="info">Date of birth: 4th December 1999 (26) Weight: 64 kg Height: 1.76 m</div>
  <div class="pps"><h4>Points per specialty</h4><ul><li>Specialties</li><li>1500 One day races</li><li>900 GC</li><li>300 TT</li><li>${r.sprint} Sprint</li><li>${r.climber} Climber</li><li>700 Hills</li></ul></div>
  <table class="basic"><thead><tr><th>Date</th><th>Result</th><th>GC</th><th>Race</th><th>Class</th><th>KMs</th><th>PCS</th><th>UCI</th><th>Vert. mtr</th></tr></thead><tbody>
  <tr><td>2027-06-10</td><td>3</td><td></td><td><a href="race/tour-de-suisse/2027/stage-4">Tour de Suisse | Stage 4</a></td><td>2.UWT</td><td>180.5</td><td>40</td><td>30</td><td>3,200</td></tr>
  <tr><td>2027-06-09</td><td>12</td><td></td><td><a href="race/tour-de-suisse/2027/stage-3">Tour de Suisse | Stage 3</a></td><td>2.UWT</td><td>160</td><td>5</td><td>3</td><td>1,100</td></tr>
  <tr><td>2026-09-01</td><td>1</td><td></td><td><a href="race/vuelta-a-espana/2026/stage-10">Vuelta | Stage 10</a></td><td>2.UWT</td><td>170</td><td>100</td><td>120</td><td>2,000</td></tr>
  </tbody></table></body></html>`;
}

async function main() {
  // bogmærkerne skal være bygget fra de nuværende kilder
  assert.equal(readFileSync(OUT_FILE, 'utf8'), buildBookmarklets(), 'public/bookmarklets.js er forældet — kør npm run build:bookmarklets');

  const gh = fakeGithub({ files: repoFixtures(ROOT) });
  const srv = await startLocalServer(join(ROOT, 'public'), { env: ENV, fetch: gh.fetch });
  const holdet = holdetAfter19(ROOT);
  const s19 = stage19(ROOT, { winnerName: XSS });
  const gcRows = s19.results.slice().reverse().slice(0, 25).map((r: any) => ({ slug: r.riderSlug, name: r.riderName }));

  const { chromium } = require('playwright');
  const browser = await chromium.launch();
  const context = await browser.newContext();
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  const severOpener = new Set<string>(); // sider der afbryder forbindelsen til åbnede faner
  const external: string[] = [];
  await context.route('**/*', async (route: any) => {
    const u = new URL(route.request().url());
    if (u.origin === srv.origin) return route.continue();
    const coop = severOpener.has(u.pathname) ? { 'Cross-Origin-Opener-Policy': 'same-origin' } : {};
    const html = (body: string, headers: Record<string, string> = {}) => route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body, headers: { ...headers, ...coop } });
    if (u.host === 'www.holdet.dk') return html('<!doctype html><html><head><title>Holdet (falsk)</title></head><body><h1>Tourspillet</h1></body></html>');
    if (u.host === 'nexus-app-fantasy.holdet.dk' && u.pathname === '/api/games/618/players') {
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(holdet), headers: { 'Access-Control-Allow-Origin': 'https://www.holdet.dk', 'Access-Control-Allow-Credentials': 'true' } });
    }
    if (u.host === 'evil.example') return html('<!doctype html><html><body>ond side</body></html>');
    if (u.host === 'www.procyclingstats.com') {
      if (u.pathname === '/race/tour-de-france/2026/stage-19') return html(pcsStagePage(s19));
      if (u.pathname === '/race/tour-de-france/2026/stage-19-gc') return html(pcsGcPage(gcRows));
      if (u.pathname === '/race/tour-de-france/2027/startlist') return html(pcsStartlistPage());
      const rm = u.pathname.match(/^\/rider\/([a-z-]+)$/);
      const fr = rm && FAKE_RIDERS.find((r) => r.slug === rm[1]);
      if (fr) return html(pcsRiderPage(fr));
    }
    external.push(u.href);
    return route.abort();
  });

  const errors: string[] = [];
  context.on('page', (p: any) => p.on('pageerror', (e: Error) => errors.push(`${p.url()}: ${e.message}`)));
  const page = await context.newPage();

  /** "Klik" et bogmærke: et javascript:-link på siden, klikket af brugeren. */
  const clickBookmark = async (p: any, href: string) => {
    await p.evaluate((h: string) => { const a = document.createElement('a'); a.id = '__bm'; a.href = h; a.textContent = 'bm'; document.body.appendChild(a); }, href);
    await p.click('#__bm');
  };
  /** Koden må aldrig nå en fremmed sides DOM. */
  const assertNoSecretIn = async (p: any, where: string) => {
    const dom = await p.evaluate(() => document.documentElement.outerHTML);
    assert.ok(!dom.includes(SECRET), `koden står i DOM'en på ${where}`);
  };
  const kvCount = (p: any) => p.locator('.kv').count();
  /** Klik et bogmærke og vent på (nyeste) kvittering i den åbnede indsend-fane. */
  const receiptFrom = async (p: any, href: string) => {
    const popupP = context.waitForEvent('page');
    await clickBookmark(p, href);
    const popup = await popupP;
    await popup.waitForSelector('.kv .banner h2', { timeout: 30000 });
    return readReceipt(popup);
  };
  const readReceipt = async (popup: any) => {
    const kv = popup.locator('.kv').first();
    return { popup, title: await kv.locator('.banner h2').textContent(), body: await kv.textContent(), bg: await kv.locator('.banner').evaluate((e: Element) => getComputedStyle(e).backgroundColor) };
  };
  const GREEN = 'rgb(15, 123, 62)';

  // ================= AFTENEN (tidtaget) =================
  const t0 = Date.now();
  // indsend-siden: kode → bogmærker (som brugeren gør det én gang)
  await page.goto(`${srv.origin}/indsend.html`);
  await page.waitForFunction(() => document.getElementById('status')!.className === 'ok');
  await page.fill('#secret', SECRET);
  await page.click('#save');
  await page.selectOption('#game', '618');
  const bm = {
    holdet: await page.getAttribute('#bm-holdet', 'href'),
    pcsResult: await page.getAttribute('#bm-pcsResult', 'href'),
    pcsRiders: await page.getAttribute('#bm-pcsRiders', 'href'),
  };
  for (const [k, v] of Object.entries(bm)) {
    assert.match(v ?? '', /^javascript:/, k);
    assert.ok(!decodeURIComponent(v!).includes(SECRET) && !v!.includes(SECRET), `koden står i bogmærket ${k}`);
  }
  // "Kopiér" lægger bogmærket — uden kode — i udklipsholderen
  await page.click('[data-copy="bm-holdet"]');
  const copied = await page.evaluate(() => navigator.clipboard.readText());
  assert.equal(copied, bm.holdet); assert.ok(!copied.includes(SECRET));
  const tSetup = Date.now();

  // klik 1: PCS-etaperesultat
  await page.goto('https://www.procyclingstats.com/race/tour-de-france/2026/stage-19');
  const r1 = await receiptFrom(page, bm.pcsResult!);
  assert.match(r1.title ?? '', /^Etape 19: resultat gemt, \d+ ryttere$/, r1.body);
  assert.equal(r1.bg, GREEN, r1.body);
  assert.match(r1.body ?? '', /ca\. 2 minutter/);
  assert.ok((r1.body ?? '').includes('1. <img src=x'), 'rytternavnet skal stå som tekst');
  assert.equal(await r1.popup.evaluate(() => (window as any).__xss), undefined, 'HTML fra data må ikke køre');
  assert.equal(await r1.popup.locator('.kv img').count(), 0);
  await assertNoSecretIn(page, 'PCS-siden');
  await r1.popup.close();

  // klik 2: holdet
  await page.goto('https://www.holdet.dk/');
  const r2 = await receiptFrom(page, bm.holdet!);
  assert.equal(r2.title, 'Etape 19: holdet-priser gemt, 206 ryttere', r2.body);
  assert.equal(r2.bg, GREEN, r2.body);
  await assertNoSecretIn(page, 'holdet.dk');
  await r2.popup.close();
  const tEvening = Date.now();

  // ---- præcis de rigtige stier og indhold ----
  assert.equal(gh.commits.length, 2);
  assert.deepEqual(gh.commits.map((c) => c.changes.map((x) => x.path)), [
    ['fixtures/pcs/tour-de-france-2026-stage-19.json'],
    ['fixtures/holdet/tour-de-france-2026-after-stage-19.json'],
  ]);
  assert.deepEqual(JSON.parse(gh.commits[1].changes[0].content!), holdet);
  const saved = JSON.parse(gh.commits[0].changes[0].content!);
  assert.deepEqual(saved.race, { slug: 'tour-de-france', year: 2026 });
  assert.equal(saved.stage.stageNo, 19);
  assert.equal(saved.stage.distanceKm, 127.9);
  assert.equal(saved.stage.profileScore, 357);
  assert.deepEqual(saved.results.map((r: any) => [r.rank, r.status, r.riderSlug, r.riderName, r.team]), s19.results.map((r: any) => [r.rank, 'OK', r.riderSlug, r.riderName, r.team]));
  assert.deepEqual(saved.gc, gcRows.slice(0, 10).map((g: any, i: number) => ({ rank: i + 1, name: g.name })));
  assert.equal(saved.gcSource, '/race/tour-de-france/2026/stage-19-gc');

  // ================= anden holdet-indsendelse samme aften → spørgsmål =================
  holdet.items[0].price += 10_000; // holdet nåede at opdatere en pris mere
  await page.goto('https://www.holdet.dk/');
  const q = await receiptFrom(page, bm.holdet!);
  assert.equal(q.title, 'Hvilken etape er det?', q.body);
  assert.equal(gh.commits.length, 2, 'et spørgsmål gemmer intet');
  await q.popup.locator('.kv').first().locator('button', { hasText: 'Ny udgave af etape 19' }).click();
  await q.popup.waitForFunction(() => document.querySelectorAll('.kv').length === 2);
  const q2 = await readReceipt(q.popup);
  assert.equal(q2.bg, GREEN, q2.body);
  assert.equal(gh.commits.length, 3);
  assert.deepEqual(JSON.parse(gh.files.get('fixtures/holdet/tour-de-france-2026-after-stage-19.json')!), holdet);
  await q.popup.close();

  // ================= nødvejen (uden for tiden) =================
  // siden afbryder forbindelsen til åbnede faner (COOP) → intet håndtryk →
  // bogmærket kopierer dataene (uden kode) → indsend-fanen viser "Indsæt her"
  severOpener.add('/race/tour-de-france/2026/stage-19');
  await page.goto('https://www.procyclingstats.com/race/tour-de-france/2026/stage-19');
  const popupP = context.waitForEvent('page');
  await clickBookmark(page, bm.pcsResult!);
  const fb = await popupP;
  await fb.waitForLoadState();
  await fb.waitForFunction(() => document.activeElement && document.activeElement.id === 'paste', null, { timeout: 30000 });
  assert.match(await fb.textContent('#pasteHelp') ?? '', /tillod ikke direkte aflevering/);
  await page.locator('[data-tourspillet]', { hasText: 'Indsæt dem på indsend-siden' }).waitFor({ timeout: 30000 });
  await assertNoSecretIn(page, 'PCS-siden (nødvej)');
  const clip = await page.evaluate(() => navigator.clipboard.readText());
  assert.ok(clip.includes('"tourspillet":1') && !clip.includes(SECRET), 'udklipsholderen skal have dataene uden kode');
  await fb.click('#pasteBtn');
  await fb.waitForFunction(() => (document.getElementById('paste') as HTMLTextAreaElement).value.includes('"tourspillet":1'));
  const before = await kvCount(fb);
  await fb.click('#send');
  await fb.waitForFunction((n: number) => document.querySelectorAll('.kv').length > n, before);
  assert.equal((await readReceipt(fb)).title, 'Etape 19: allerede gemt');
  await fb.close();
  assert.equal(gh.commits.length, 3, 'nødvejen må ikke committe det samme igen');
  severOpener.clear();

  // ================= en fremmed side kan ikke aflevere data =================
  const evil = await context.newPage();
  await evil.goto('https://evil.example/');
  const evP = context.waitForEvent('page');
  await evil.evaluate((u: string) => {
    const w = window.open(u, '_blank')!;
    const bad = { type: 'tourspillet-data', kind: 'pcs-riders', payload: [{ rider: { slug: 'ond', name: 'Ond' }, results: [], capturedAt: new Date().toISOString() }] };
    const t = setInterval(() => { try { w.postMessage(bad, '*'); } catch (e) { /* */ } }, 100);
    setTimeout(() => clearInterval(t), 4000);
  }, `${srv.origin}/indsend.html#modtag`);
  const evPop = await evP;
  await evPop.waitForTimeout(4500);
  assert.equal(await evPop.locator('.kv').count(), 0, 'data fra en fremmed side må ikke sendes');
  assert.equal(gh.commits.length, 3);
  await evPop.close(); await evil.close();

  // ================= ryttertyper (før næste løb; uden for tiden) =================
  await page.goto('https://www.procyclingstats.com/race/tour-de-france/2027/startlist');
  const rp = context.waitForEvent('page');
  await clickBookmark(page, bm.pcsRiders!);
  const rpop = await rp;
  await rpop.waitForSelector('.kv .banner h2', { timeout: 60000 });
  assert.equal((await readReceipt(rpop)).title, 'Ryttertyper: 3 ryttere gemt');
  assert.equal(gh.commits.length, 4);
  assert.deepEqual(gh.commits[3].changes.map((c) => c.path).sort(), FAKE_RIDERS.map((r) => `fixtures/riders/rider-${r.slug}.json`).sort());
  const rider = JSON.parse(gh.files.get('fixtures/riders/rider-falsk-klatrer.json')!);
  assert.equal(rider.rider.name, 'Falsk Klatrer');
  assert.equal(rider.rider.specialties.climber, 1274);
  assert.equal(rider.rider.specialties.sprint, 12);
  assert.equal(rider.results.length, 2, 'kun sæsonens (2027) resultater');
  assert.ok(Date.parse(rider.capturedAt) > 0, 'capturedAt (no-lookahead-vagten) skal med');
  await assertNoSecretIn(page, 'startlisten');

  assert.deepEqual(errors, [], 'sidefejl');
  assert.deepEqual(external, [], 'forsøg på at nå rigtige sider');
  await browser.close();
  await srv.close();

  const sec = (ms: number) => (ms / 1000).toFixed(1);
  console.log(`✓ Aftenen på to klik: PCS + holdet gemt og grønne på ${sec(tEvening - t0)} s (heraf indsend-side/bogmærker ${sec(tSetup - t0)} s, selve de to klik ${sec(tEvening - tSetup)} s).`);
  console.log('✓ Koden står ikke i bogmærker eller på fremmede sider; HTML i data vises som tekst; anden holdet-indsendelse giver et spørgsmål.');
  console.log('✓ Nødvejen (siden afbryder fanen → udklipsholder → "Indsæt her"), afvisning af fremmed side og ryttertype-bogmærket virker.');
  assert.ok(tEvening - t0 < 120_000, `aftenen tog ${sec(tEvening - t0)} s — porten er under 2 minutter`);
}

main().catch((e) => { console.error('✗ e2e:evening FEJLEDE:', e?.message ?? e); process.exit(1); });
