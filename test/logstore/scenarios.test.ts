// De fire fejl fra gennemgangen, kørt som rigtige enheder (headless Chromium) mod det rigtige endpoint.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chromium, startServer, device, post, ENV, SECRET } from './harness.js';

const browserTest = chromium ? test : test.skip;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

browserTest('1) en post gemt MENS en synk venter på serveren, går ikke tabt', async () => {
  const srv = await startServer(ENV); const browser = await chromium.launch();
  try {
    const A = await device(browser, srv.url);
    await A.set('paperTrades', [post(1)]); await A.flush();
    srv.delayMs = 400;
    await A.startFlush();               // fx: fanen bliver synlig igen → synk starter
    await sleep(150);
    await A.edit('L.push(' + JSON.stringify(post(2)) + ')'); // brugeren trykker «Gem» med det samme
    await A.awaitFlush();
    srv.delayMs = 0;
    await A.flush();
    assert.deepEqual((await A.plain()).map((p: any) => p.stage), ['1', '2']);
    const B = await device(browser, srv.url); await B.flush();
    assert.deepEqual((await B.plain()).map((p: any) => p.stage), ['1', '2']);
    await A.ctx.close(); await B.ctx.close();
  } finally { await browser.close(); srv.close(); }
});

browserTest('2) to enheder tilføjer hver sine felter til samme post: begge sæt bevares', async () => {
  const srv = await startServer(ENV); const browser = await chromium.launch();
  try {
    const pc = await device(browser, srv.url), phone = await device(browser, srv.url);
    await pc.set('paperTrades', [post(1)]); await pc.flush(); await phone.flush();
    // aften på computeren
    await pc.edit("L[0].myRank = 1234; L[0].myValue = 51000000; L[0].eveningSavedAt = '2026-07-01T21:00:00.000Z';");
    await pc.flush();
    // næste morgen: telefonen har ikke synket; siden auto-evaluerer på den gamle kopi
    await sleep(20);
    await phone.edit("L[0].realized = { teamTotal: 1200000 }; if (!L[0].outcome) L[0].outcome = 'auto';");
    await phone.flush(); await pc.flush();
    for (const d of [pc, phone]) {
      const [p] = await d.plain();
      assert.equal(p.myRank, 1234);
      assert.equal(p.myValue, 51000000);
      assert.equal(p.eveningSavedAt, '2026-07-01T21:00:00.000Z');
      assert.deepEqual(p.realized, { teamTotal: 1200000 });
      assert.equal(p.outcome, 'auto');
      assert.equal((await d.log()).length, 1);
    }
    await pc.ctx.close(); await phone.ctx.close();
  } finally { await browser.close(); srv.close(); }
});

browserTest('3) ondsindet PUT med gravsten i år 2099: senere ændring genopliver posten, intet fremtidsdateret gemmes, kan rulles tilbage', async () => {
  const srv = await startServer(ENV); const browser = await chromium.launch();
  try {
    const A = await device(browser, srv.url), B = await device(browser, srv.url);
    await A.set('paperTrades', [post(1), post(2)]); await A.flush(); await B.flush();
    // angriberen (eller en fejl) kender koden og sender sletninger dateret 2099 — i både gammelt og nyt format
    const g = await (await fetch(srv.url + '/api/log', { headers: { authorization: 'Bearer ' + SECRET } })).json();
    const FUT = '2099-01-01T00:00:00.000Z';
    const col = g.doc.logs.paperTrades;
    const ids = Object.keys(col.posts || col.entries || {});
    const evilDoc = JSON.parse(JSON.stringify(g.doc));
    if (evilDoc.logs.paperTrades.entries) { evilDoc.logs.paperTrades.entries = {}; for (const k of ids) evilDoc.logs.paperTrades.tombstones[k] = FUT; }
    const del: any = {}; for (const k of ids) del[k] = { at: FUT };
    const r = await fetch(srv.url + '/api/log', {
      method: 'PUT', headers: { authorization: 'Bearer ' + SECRET, 'content-type': 'application/json' },
      body: JSON.stringify({ baseVersion: g.version, doc: evilDoc, changes: { logs: { paperTrades: { del } } }, device: 'ond' }),
    });
    assert.equal(r.status, 200);
    // intet tidsstempel i det gemte dokument ligger mere end 5 min foran serverens ur
    const stored = JSON.stringify(srv.store._data.get('tourspillet-log')!.doc);
    for (const m of stored.match(/\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?Z/g) || []) assert.ok(Date.parse(m) <= Date.now() + 5 * 60e3, 'fremtidsdateret: ' + m);

    // A har ikke synket siden og retter post 1 bagefter → posten skal leve
    await sleep(20);
    await A.edit("L[0].outcome = 'rettet efter sletningen';");
    await A.flush(); await B.flush();
    for (const d of [A, B]) {
      const L = await d.plain();
      assert.deepEqual(L.map((p: any) => p.stage), ['1']);
      assert.equal(L[0].outcome, 'rettet efter sletningen');
    }
    // fejlen kan rulles tilbage: versionen før angrebet ligger i historikken
    const h = await (await fetch(srv.url + '/api/log?history=1', { headers: { authorization: 'Bearer ' + SECRET } })).json();
    assert.ok(Array.isArray(h.versions) && h.versions.some((v: any) => v.version === g.version), 'historik mangler');
    const rr = await fetch(srv.url + '/api/log', {
      method: 'PUT', headers: { authorization: 'Bearer ' + SECRET, 'content-type': 'application/json' },
      body: JSON.stringify({ restoreVersion: g.version }),
    });
    assert.equal(rr.status, 200);
    await A.flush(); await B.flush();
    for (const d of [A, B]) assert.deepEqual((await d.plain()).map((p: any) => p.stage), ['1', '2']);
    // A's rettelse var ikke med i den gamle version — men den findes stadig i historikken
    await A.ctx.close(); await B.ctx.close();
  } finally { await browser.close(); srv.close(); }
});

browserTest('4) ret kaptajnen på én enhed og udfaldet på en anden: stadig ÉN post med begge ændringer', async () => {
  const srv = await startServer(ENV); const browser = await chromium.launch();
  try {
    const A = await device(browser, srv.url), B = await device(browser, srv.url);
    await A.set('paperTrades', [post(1)]); await A.flush(); await B.flush();
    await A.edit("L[0].myCaptain = 'B';"); await A.flush();
    await sleep(20);
    await B.edit("L[0].outcome = 'vundet';"); await B.flush(); await A.flush();
    for (const d of [A, B]) {
      const L = await d.plain();
      assert.equal(L.length, 1, JSON.stringify(L));
      assert.equal(L[0].myCaptain, 'B');
      assert.equal(L[0].outcome, 'vundet');
    }
    await A.ctx.close(); await B.ctx.close();
  } finally { await browser.close(); srv.close(); }
});
