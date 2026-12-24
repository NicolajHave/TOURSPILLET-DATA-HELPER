import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { fileURLToPath } from 'node:url';
import { normalizeDoc, materializeLog, canon } from '../../src/logstore/merge.js';
import { chromium, startServer, device, post, strip, ENV, SECRET, SRC } from './harness.js';

// ───── paritet: klientens kerne = serverens (TypeScript) ─────
test('klientens flette-kerne (normalizeDoc, materializeLog, canon) giver samme resultat som serverens', () => {
  const sandbox: any = { console };
  sandbox.window = sandbox;
  runInNewContext(SRC, sandbox);
  const I = sandbox.LogSync._internal;
  let seed = 7; const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
  const pick = <T>(a: T[]) => a[Math.floor(rnd() * a.length)];
  const T = () => pick([new Date(Date.UTC(2026, 6, 1, 12, 0, Math.floor(rnd() * 5))).toISOString(), 'ugyldig', 5, undefined]);
  const cell = () => { const c: any = { rev: pick([0, 1, 2, -1, 1.5, 'x']), at: T() }; if (rnd() < 0.8) c.v = pick([1, 'a', null, { b: [1, 2] }, [3]]); return c; };
  const mk = () => {
    const posts: any = {}, tomb: any = {};
    for (let i = 0; i < 6; i++) {
      const id = pick(['pa', 'pb', 'pc', 'pd', '__proto__', 'ugyldigt id']);
      if (rnd() < 0.7) {
        const f: any = {}; for (const n of ['savedAt', 'stage', 'outcome', '_sid', 'realized']) if (rnd() < 0.7) f[n] = n === 'savedAt' && rnd() < 0.7 ? { v: pick(['2026-07-01', '2026-07-02']), rev: 1, at: T() } : cell();
        posts[id] = rnd() < 0.9 ? { c: { rev: pick([1, 2, 3]), at: T(), i: pick([0, 1, 2]) }, f } : 'ødelagt';
      } else tomb[id] = { rev: pick([1, 2]), at: T(), k: pick(['k', 5]) };
    }
    const fields: any = {}; if (rnd() < 0.8) fields.f = cell();
    return { schema: pick([2, 2, 2, 1]), fields, logs: { l: { posts, tomb } }, conflicts: rnd() < 0.5 ? [{ key: 'l', value: 1, rev: 1, at: T(), why: 'x' }, 7] : 'x' };
  };
  for (let i = 0; i < 300; i++) {
    const d = JSON.parse(JSON.stringify(mk()));
    const a = JSON.parse(JSON.stringify(I.normalizeDoc(d)));
    assert.deepEqual(a, normalizeDoc(d));
    const ma = JSON.stringify(I.materializeLog(I.normalizeDoc(d).logs.l));
    assert.equal(ma, JSON.stringify(materializeLog(normalizeDoc(d).logs.l))); // også nøglernes rækkefølge
    assert.equal(I.canon(d), canon(d));
  }
  // samme dubletnøgle som logKey i index.html
  const html = readFileSync(fileURLToPath(new URL('../../public/index.html', import.meta.url)), 'utf8');
  const m = /const logKey = \(l\) => \{([\s\S]*?)\n\};/.exec(html);
  assert.ok(m, 'logKey ikke fundet i index.html');
  const pageKey = runInNewContext('(l) => {' + m![1] + '\n}');
  const p = { savedAt: '2026-07-05', stage: '5', profile: 'sprint', modelCaptain: 'X', myTeam: 'A, B', myCaptain: 'A', candidates: [{ n: 1 }, { n: 2 }], outcome: 'x' };
  assert.equal(I.defaultPostKey(p), pageKey(p));
  assert.equal(pageKey({ ...p, _sid: 'pabcdef12' }), pageKey(p)); // id-feltet påvirker ikke sidens dubletkontrol
});

const browserTest = chromium ? test : test.skip;

browserTest('gem på enhed A, åbn enhed B og se posten', async () => {
  const srv = await startServer(ENV); const browser = await chromium.launch();
  try {
    const A = await device(browser, srv.url);
    await A.flush();
    await A.set('paperTrades', [post(1)]); await A.set('myTeamPicks', ['Pogacar']);
    assert.equal((await A.flush()), true);
    assert.equal((await A.status()).state, 'synced');
    assert.match((await A.text())!, /^Gemt på alle enheder · lige nu$/);
    const [a1] = await A.log();
    assert.match(a1._sid, /^p[0-9a-z]+$/); // posten har fået et fast id
    const B = await device(browser, srv.url);
    await B.flush();
    assert.deepEqual(await B.log(), await A.log());
    assert.deepEqual(await B.plain(), [post(1)]);
    assert.deepEqual(Object.keys(await B.log().then((l: any[]) => l[0])), [...Object.keys(post(1)), '_sid']); // sidens feltrækkefølge bevaret
    assert.deepEqual(await B.get('myTeamPicks'), ['Pogacar']);
    assert.deepEqual((await B.remote()).flat().sort(), ['myTeamPicks', 'paperTrades']);
    await A.ctx.close(); await B.ctx.close();
  } finally { await browser.close(); srv.close(); }
});

browserTest('offline på A, gem, online igen: flettet med B; sletning dukker ikke op igen', async () => {
  const srv = await startServer(ENV); const browser = await chromium.launch();
  try {
    const A = await device(browser, srv.url), B = await device(browser, srv.url);
    await A.set('paperTrades', [post(1)]); await A.flush(); await B.flush();
    assert.deepEqual(await B.plain(), [post(1)]);

    await A.ctx.setOffline(true);
    await A.edit('L.push(' + JSON.stringify(post(2)) + ')');  // gemt offline
    assert.equal(await A.flush(), false);
    assert.equal((await A.status()).state, 'offline');
    assert.match((await A.text())!, /^Ikke gemt endnu — prøver igen/);

    await B.edit("L[0].outcome = 'vundet'; L.push(" + JSON.stringify(post(3)) + ')'); // B ændrer post 1 og tilføjer post 3
    assert.equal(await B.flush(), true);

    await A.ctx.setOffline(false);
    assert.equal(await A.flush(), true);
    const a = await A.plain();
    assert.deepEqual(a.map((p: any) => p.stage), ['1', '2', '3']);
    assert.equal(a.find((p: any) => p.stage === '1').outcome, 'vundet');
    await B.flush();
    assert.deepEqual(await B.log(), await A.log());
    assert.equal((await A.status()).state, 'synced');

    // B sletter post 2 bevidst; A (har den stadig) henter og får den fjernet, og den kommer ikke tilbage
    await B.edit("L.splice(L.findIndex((p) => p.stage === '2'), 1);");
    await B.flush(); await A.flush(); await B.flush(); await A.flush();
    assert.deepEqual((await A.plain()).map((p: any) => p.stage), ['1', '3']);
    assert.deepEqual((await B.plain()).map((p: any) => p.stage), ['1', '3']);
    await A.ctx.close(); await B.ctx.close();
  } finally { await browser.close(); srv.close(); }
});

browserTest('ryddet browser mister intet: tom enhed henter loggen; manglende nøgle = ingen oplysning, ikke "slet alt"', async () => {
  const srv = await startServer(ENV); const browser = await chromium.launch();
  try {
    const A = await device(browser, srv.url);
    await A.set('paperTrades', [post(1), post(2)]); await A.flush();
    const C = await device(browser, srv.url); // helt ny browser, intet lokalt, ingen log-nøgle
    await C.flush();
    assert.equal((await C.log() as any[]).length, 2);
    await A.page.evaluate(() => { localStorage.removeItem('paperTrades'); }); // A's log-nøgle forsvinder (ikke tømt med vilje)
    await A.flush();
    assert.equal((await A.log() as any[]).length, 2); // genskabt fra serveren
    // også hvis HELE bogholderiet er væk (ryddet browser) — og serveren mister intet
    await A.page.evaluate(() => { localStorage.clear(); localStorage.setItem('tourspilletSecret', 'testkode'); });
    await A.flush();
    assert.equal((await A.log() as any[]).length, 2);
    await C.flush();
    assert.equal((await C.log() as any[]).length, 2);
    await A.ctx.close(); await C.ctx.close();
  } finally { await browser.close(); srv.close(); }
});

browserTest('uden kode: synk slået fra (fast tekst); forkert kode (401): fejl; server ikke sat op (503): not-configured', async () => {
  const srv = await startServer(ENV); const browser = await chromium.launch();
  const bare = await startServer({});
  try {
    const off = await device(browser, srv.url, null);
    assert.equal((await off.status()).state, 'off');
    assert.equal(await off.text(), 'Kun gemt i denne browser · slå synk til under «Indsend data»');
    await off.set('paperTrades', [post(1)]);
    assert.equal(srv.store._data.size, 0);
    assert.deepEqual(await off.log(), [post(1)]); // siden virker som før — og posten er ikke rørt

    const wrong = await device(browser, srv.url, 'forkert');
    await wrong.set('paperTrades', [post(1)]);
    assert.equal(await wrong.flush(), false);
    assert.equal((await wrong.status()).state, 'error');
    assert.match((await wrong.text())!, /Ikke gemt endnu.*Koden passer ikke/);
    assert.deepEqual(await wrong.plain(), [post(1)]); // lokal log uberørt

    const nc = await device(browser, bare.url);
    await nc.set('paperTrades', [post(1)]);
    assert.equal(await nc.flush(), false);
    assert.equal((await nc.status()).state, 'not-configured');
    assert.match((await nc.text())!, /Kun gemt i denne browser · serveren er ikke sat op/);
    assert.deepEqual(await nc.plain(), [post(1)]);
    await off.ctx.close(); await wrong.ctx.close(); await nc.ctx.close();
  } finally { await browser.close(); srv.close(); bare.close(); }
});

browserTest('første synk: serverens indstilling vinder, enhedens egen gemmes som sikkerhedskopi', async () => {
  const srv = await startServer(ENV); const browser = await chromium.launch();
  try {
    const A = await device(browser, srv.url);
    await A.set('uiPrefs', { bank: '500000' }); await A.flush();
    const B = await device(browser, srv.url, null);
    await B.set('uiPrefs', { bank: '0' }); // standardværdi skrevet af siden ved åbning
    await B.page.evaluate((s: string) => localStorage.setItem('tourspilletSecret', s), SECRET);
    await B.flush();
    assert.deepEqual(await B.get('uiPrefs'), { bank: '500000' });
    assert.deepEqual(await B.get('logsyncBackup'), { uiPrefs: { bank: '0' } });
    // bagefter er B en almindelig enhed: dens ændring vinder
    await B.set('uiPrefs', { bank: '750000' }); await B.flush(); await A.flush();
    assert.deepEqual(await A.get('uiPrefs'), { bank: '750000' });
    await A.ctx.close(); await B.ctx.close();
  } finally { await browser.close(); srv.close(); }
});

browserTest('første synk på ny enhed med eksisterende lokal log: alt lægges sammen, ingen dubletter, intet tabt', async () => {
  const srv = await startServer(ENV); const browser = await chromium.launch();
  try {
    const A = await device(browser, srv.url);
    await A.set('paperTrades', [post(1), post(2)]); await A.flush();
    // C har brugt siden uden synk: post 2 er den samme (fx importeret fra en fil), post 3 er ny,
    // og post 1 har et felt og et udfyldt udfald, som serveren ikke har
    const C = await device(browser, srv.url, null);
    await C.set('paperTrades', [post(1, { myRank: 77, outcome: 'noteret' }), post(2), post(3)]);
    await C.page.evaluate((s: string) => localStorage.setItem('tourspilletSecret', s), SECRET);
    await C.flush(); await A.flush();
    for (const d of [A, C]) {
      const L = await d.plain();
      assert.deepEqual(L.map((p: any) => p.stage), ['1', '2', '3']);
      assert.equal(L[0].myRank, 77);
      assert.equal(L[0].outcome, 'noteret');
    }
    assert.deepEqual(await A.log(), await C.log());
    await A.ctx.close(); await C.ctx.close();
  } finally { await browser.close(); srv.close(); }
});

browserTest('korrupt localStorage-værdi: røres ikke, sletter intet på serveren; andre nøgler synker stadig', async () => {
  const srv = await startServer(ENV); const browser = await chromium.launch();
  try {
    const A = await device(browser, srv.url);
    await A.set('paperTrades', [post(1), post(2)]); await A.flush();
    await A.setRaw('paperTrades', '[{"savedAt": "2026-07-01", ødelagt');
    await A.set('myTeamPicks', ['Vingegaard']);
    assert.equal(await A.flush(), true);
    assert.equal(await A.raw('paperTrades'), '[{"savedAt": "2026-07-01", ødelagt'); // uberørt — brugeren kan selv downloade den
    const B = await device(browser, srv.url); await B.flush();
    assert.deepEqual((await B.plain()).map((p: any) => p.stage), ['1', '2']);
    assert.deepEqual(await B.get('myTeamPicks'), ['Vingegaard']);
    // ødelagt bogholderi hos B: B starter forfra uden at miste eller slette noget
    await B.setRaw('logsyncState', '{ikke json');
    await B.edit("L[0].outcome = 'efter nulstilling';");
    await B.flush(); await B.flush();
    assert.deepEqual((await B.plain()).map((p: any) => p.stage), ['1', '2']);
    assert.equal((await B.plain())[0].outcome, 'efter nulstilling'); // tomt felt på serveren udfyldes
    const C = await device(browser, srv.url); await C.flush();
    assert.deepEqual((await C.plain()).map((p: any) => p.stage), ['1', '2']);
    await A.ctx.close(); await B.ctx.close(); await C.ctx.close();
  } finally { await browser.close(); srv.close(); }
});

browserTest('sidens import af en gammel eksportfil uden id: genkendes, ingen dublet; overskrivning tæller som rettelse', async () => {
  const srv = await startServer(ENV); const browser = await chromium.launch();
  try {
    const A = await device(browser, srv.url), B = await device(browser, srv.url);
    await A.set('paperTrades', [post(1), post(2)]); await A.flush(); await B.flush();
    // som sidens import med «OK = overskriv»: posten udskiftes med filens udgave (uden _sid, andet udfald)
    await A.edit("L[0] = " + JSON.stringify(post(1, { outcome: 'fra fil' })) + ";");
    await A.flush(); await B.flush();
    for (const d of [A, B]) {
      const L = await d.plain();
      assert.deepEqual(L.map((p: any) => p.stage), ['1', '2']);
      assert.equal(L[0].outcome, 'fra fil');
    }
    // eksport → import af samme fil: sidens sammenligning (JSON.stringify) ser posterne som ens
    const exported = JSON.stringify(await A.log());
    assert.equal(JSON.stringify(JSON.parse(exported)), JSON.stringify(await A.log()));
    await A.ctx.close(); await B.ctx.close();
  } finally { await browser.close(); srv.close(); }
});

// strip bruges af harness-brugere; hold import aktiv
void strip;
