import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createLogHandler, STATE_KEY } from '../../src/logstore/handler.js';
import { createMemoryStore } from '../../src/logstore/memory.js';
import { createSupabaseStore } from '../../src/logstore/supabase.js';
import { materializeLog } from '../../src/logstore/merge.js';

const ENV = { TOURSPILLET_SECRET: 'hemmelig-kode', SUPABASE_URL: 'http://x', SUPABASE_SERVICE_ROLE_KEY: 'k' };
const URL_ = 'http://localhost/api/log';
const auth = (s = 'hemmelig-kode') => ({ authorization: 'Bearer ' + s });
const NOW = new Date('2026-07-10T12:00:00.000Z');
const at = (min: number) => new Date(NOW.getTime() + min * 60e3).toISOString();
const setF = (n: number, when = at(-1)) => ({ fields: { f: { v: n, at: when } } });
const put = (body: unknown, headers: Record<string, string> = auth()) =>
  new Request(URL_, { method: 'PUT', headers: { 'content-type': 'application/json', ...headers }, body: typeof body === 'string' ? body : JSON.stringify(body) });
const get = (q = '') => new Request(URL_ + q, { headers: auth() });

function setup(env: Record<string, string | undefined> = ENV, maxBodyBytes?: number) {
  const store = createMemoryStore();
  let now = NOW;
  return { store, h: createLogHandler({ env, getStore: () => store, maxBodyBytes, now: () => now }), setNow: (d: Date) => { now = d; } };
}
const log = (store: ReturnType<typeof createMemoryStore>) => materializeLog((store._data.get(STATE_KEY)!.doc as any).logs.paperTrades);

test('503 med liste over manglende variabler (også uden hemmelighed i kaldet)', async () => {
  const { h } = setup({ SUPABASE_URL: 'http://x' });
  for (const req of [new Request(URL_), new Request(URL_, { headers: auth() }), put({ baseVersion: 0, changes: setF(1) })]) {
    const r = await h(req);
    assert.equal(r.status, 503);
    const j = await r.json();
    assert.equal(j.configured, false);
    assert.deepEqual(j.missing, ['TOURSPILLET_SECRET', 'SUPABASE_SERVICE_ROLE_KEY']);
    assert.match(j.message, /ikke sat op/);
    assert.ok(!JSON.stringify(j).includes('http://x'));
  }
});

test('GET uden hemmelighed afslører kun configured:true', async () => {
  const { h, store } = setup();
  await h(put({ baseVersion: 0, changes: setF(1) }));
  const r = await h(new Request(URL_));
  assert.equal(r.status, 200);
  assert.deepEqual(await r.json(), { configured: true });
  assert.equal(r.headers.get('cache-control'), 'no-store');
  assert.equal(store._data.size, 1);
});

test('forkert hemmelighed = 401 (GET, historik og PUT); PUT uden hemmelighed = 401; ændrer intet', async () => {
  const { h, store } = setup();
  assert.equal((await h(new Request(URL_, { headers: auth('forkert') }))).status, 401);
  assert.equal((await h(new Request(URL_ + '?history=1', { headers: auth('forkert') }))).status, 401);
  assert.equal((await h(new Request(URL_, { headers: { authorization: 'Basic abc' } }))).status, 401);
  assert.equal((await h(put({ baseVersion: 0, changes: setF(1) }, auth('forkert')))).status, 401);
  assert.equal((await h(put({ baseVersion: 0, changes: setF(1) }, {}))).status, 401);
  assert.equal((await h(put({ restoreVersion: 1 }, {}))).status, 401);
  assert.equal(store._data.size, 0);
});

test('200: tom server, gem, hent; serveren fletter selv og svarer med dokumentet; ?known sparer overførslen', async () => {
  const { h } = setup();
  let r = await h(get());
  assert.deepEqual(await r.json(), { configured: true, version: 0, doc: null, updatedAt: null });
  r = await h(put({ baseVersion: 0, changes: setF(1), device: 'telefon' }));
  assert.equal(r.status, 200);
  let j = await r.json();
  assert.equal(j.version, 1);
  assert.deepEqual(j.doc.fields.f, { v: 1, rev: 1, at: at(-1) });
  r = await h(get());
  j = await r.json();
  assert.equal(j.version, 1);
  assert.equal(j.doc.fields.f.v, 1);
  assert.deepEqual(await (await h(get('?known=1'))).json(), { configured: true, version: 1, unchanged: true, updatedAt: j.updatedAt });
  assert.ok((await (await h(get('?known=0'))).json()).doc);
  // samme værdi igen = ingen ny version
  r = await h(put({ baseVersion: 1, changes: setF(1) }));
  assert.equal((await r.json()).version, 1);
  r = await h(put({ baseVersion: 1, changes: setF(2) }));
  assert.equal((await r.json()).version, 2);
});

test('gammel base er ikke en fejl: serveren fletter (ikke-overlappende felter bevares begge)', async () => {
  const { h, store } = setup();
  await h(put({ baseVersion: 0, changes: { logs: { paperTrades: { up: { pa1: { post: { stage: '1', outcome: '' }, at: at(-10) } } } } } }));
  // computer (base 1) tilføjer myRank
  await h(put({ baseVersion: 1, changes: { logs: { paperTrades: { up: { pa1: { post: { stage: '1', outcome: '', myRank: 5 }, set: { myRank: at(-5) } } } } } } }));
  // telefon (stadig base 1) tilføjer realized og udfald — senere
  const r = await h(put({ baseVersion: 1, changes: { logs: { paperTrades: { up: { pa1: { post: { stage: '1', outcome: 'x', realized: { t: 1 } }, set: { outcome: at(-1), realized: at(-1) } } } } } } }));
  assert.equal(r.status, 200);
  assert.deepEqual(log(store), [{ stage: '1', outcome: 'x', myRank: 5, realized: { t: 1 }, _sid: 'pa1' }]);
});

test('409 reset, hvis klienten kender en nyere version end serveren (fx nulstillet database)', async () => {
  const { h } = setup();
  await h(put({ baseVersion: 0, changes: setF(1) }));
  const r = await h(put({ baseVersion: 5, changes: setF(2) }));
  assert.equal(r.status, 409);
  assert.equal((await r.json()).reset, true);
});

test('for stor krop = 413 (både erklæret og uden content-length), intet gemmes', async () => {
  const { h, store } = setup(ENV, 1000);
  const big = { baseVersion: 0, changes: { fields: { f: { v: 'x'.repeat(5000), at: at(0) } } } };
  assert.equal((await h(put(big))).status, 413);
  const stream = new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode(JSON.stringify(big))); c.close(); } });
  const r = await h(new Request(URL_, { method: 'PUT', headers: auth(), body: stream, duplex: 'half' } as RequestInit));
  assert.equal(r.status, 413);
  assert.equal(store._data.size, 0);
});

test('ugyldig krop = 400 (også det gamle format med et helt dokument); forkert metode = 405', async () => {
  const { h, store } = setup();
  assert.equal((await h(put('ikke json'))).status, 400);
  assert.equal((await h(put([1]))).status, 400);
  assert.equal((await h(put({ baseVersion: -1, changes: {} }))).status, 400);
  assert.equal((await h(put({ baseVersion: 'x', changes: {} }))).status, 400);
  assert.equal((await h(put({ baseVersion: 0, changes: [1] }))).status, 400);
  assert.equal((await h(put({ baseVersion: 0, doc: { schema: 1, fields: {}, logs: {} } }))).status, 400);
  assert.equal(store._data.size, 0);
  const r = await h(new Request(URL_, { method: 'DELETE', headers: auth() }));
  assert.equal(r.status, 405);
});

test('ødelagte dele af en ændring ignoreres; resten gemmes', async () => {
  const { h, store } = setup();
  await h(put({ baseVersion: 0, changes: {
    fields: { a: 'x', ['__proto__']: { v: 1 }, b: { v: 1, at: 'ugyldig' } },
    logs: { paperTrades: { up: { 'ugyldigt id': { post: { a: 1 } }, pok1: { post: 5 }, pok2: { post: { a: 1, _sid: 'snyd', ['__proto__']: 1 } } }, del: 7 } },
  } }));
  const stored = store._data.get(STATE_KEY)!.doc as any;
  assert.deepEqual(Object.keys(stored.fields), ['b']);
  assert.equal(stored.fields.b.at, NOW.toISOString()); // ugyldigt tidspunkt = serverens ur
  assert.deepEqual(log(store), [{ a: 1, _sid: 'pok2' }]);
});

test('ondsindet PUT med fremtidsdaterede gravsten: tider begrænses til serverens ur, senere ændring genopliver', async () => {
  const { h, store, setNow } = setup();
  await h(put({ baseVersion: 0, changes: { logs: { paperTrades: { up: { pa1: { post: { stage: '1' } }, pa2: { post: { stage: '2' } } } } } } }));
  const r = await h(put({ baseVersion: 1, changes: { logs: { paperTrades: { del: { pa1: { at: '2099-01-01T00:00:00.000Z' }, pa2: { at: '2099-01-01T00:00:00.000Z' } } } }, fields: { f: { v: 1, at: '2099-01-01T00:00:00.000Z' } } } }));
  assert.equal(r.status, 200);
  const doc = store._data.get(STATE_KEY)!.doc as any;
  assert.equal(doc.logs.paperTrades.tomb.pa1.at, NOW.toISOString());
  assert.equal(doc.fields.f.at, NOW.toISOString());
  assert.deepEqual(log(store), []);
  // en enhed, der ikke har set sletningen, retter post 1 et minut senere → den lever igen, med hele indholdet
  setNow(new Date(NOW.getTime() + 60e3));
  await h(put({ baseVersion: 1, changes: { logs: { paperTrades: { up: { pa1: { post: { stage: '1', outcome: 'rettet' }, set: { outcome: at(1) } } } } } } }));
  assert.deepEqual(log(store), [{ stage: '1', outcome: 'rettet', _sid: 'pa1' }]);
  // men en gammel enhed, der bare stadig HAR post 2 (eller ændrede den FØR sletningen), genopliver den ikke
  await h(put({ baseVersion: 1, changes: { logs: { paperTrades: { up: { pa2: { post: { stage: '2', outcome: 'gammel' }, set: { outcome: at(-30) } } } } } } }));
  assert.deepEqual(log(store).map((p: any) => p._sid), ['pa1']);
  assert.ok((store._data.get(STATE_KEY)!.doc as any).conflicts.some((c: any) => c.id === 'pa2'), 'den afviste ændring gemmes i conflicts');
});

test('en sletning udsletter ikke en post, der er ændret senere end sletningen', async () => {
  const { h, store } = setup();
  await h(put({ baseVersion: 0, changes: { logs: { paperTrades: { up: { pa1: { post: { stage: '1' }, at: at(-60) } } } } } }));
  await h(put({ baseVersion: 1, changes: { logs: { paperTrades: { up: { pa1: { post: { stage: '1', outcome: 'ny' }, set: { outcome: at(-5) } } } } } } }));
  // en enhed (base 1) sletter — men dens sletning skete FØR rettelsen
  await h(put({ baseVersion: 1, changes: { logs: { paperTrades: { del: { pa1: { at: at(-10) } } } } } }));
  assert.deepEqual(log(store), [{ stage: '1', outcome: 'ny', _sid: 'pa1' }]);
  // en sletning efter rettelsen virker
  await h(put({ baseVersion: 1, changes: { logs: { paperTrades: { del: { pa1: { at: at(-1) } } } } } }));
  assert.deepEqual(log(store), []);
});

test('historik: efter 3 gemninger findes alle 3 versioner, og der kan rulles tilbage', async () => {
  const { h, store } = setup();
  for (let i = 1; i <= 3; i++) assert.equal((await h(put({ baseVersion: i - 1, changes: setF(i, at(i - 10)) }))).status, 200);
  const hist = await (await h(get('?history=1'))).json();
  assert.deepEqual(hist.versions.map((v: any) => v.version), [3, 2, 1]);
  assert.equal(store._history.get(STATE_KEY)!.length, 3);
  const r = await h(put({ restoreVersion: 1, device: 'mig' }));
  assert.equal(r.status, 200);
  const j = await r.json();
  assert.equal(j.version, 4);
  assert.equal(j.doc.fields.f.v, 1);
  assert.equal(j.doc.fields.f.rev, 4); // stemplet som ny ændring
  assert.equal((await h(put({ restoreVersion: 99 }))).status, 404);
  // højst 50 gemmes
  for (let i = 5; i <= 60; i++) await h(put({ baseVersion: i - 1, changes: setF(i, at(-1)) }));
  const all = (await (await h(get('?history=1'))).json()).versions;
  assert.equal(all.length, 50);
  assert.equal(all[0].version, 60);
});

test('gemt dokument i ukendt format overskrives aldrig', async () => {
  const { h, store } = setup();
  store._data.set(STATE_KEY, { doc: { schema: 1, fields: {}, logs: { paperTrades: { entries: { x: {} } } } }, version: 3, updatedAt: NOW.toISOString() });
  assert.equal((await h(put({ baseVersion: 3, changes: setF(1) }))).status, 500);
  assert.equal((await h(get())).status, 500);
  assert.equal(store._data.get(STATE_KEY)!.version, 3);
});

test('samtidige gemninger: compare-and-set fletter igen i stedet for at overskrive', async () => {
  const { h, store } = setup();
  await h(put({ baseVersion: 0, changes: setF(1) }));
  const realPut = store.put.bind(store);
  let first = true;
  store.put = async (k, d, v, by) => {
    if (first) { first = false; await realPut(k, { ...(store._data.get(k)!.doc as any), fields: { ...(store._data.get(k)!.doc as any).fields, g: { v: 'anden', rev: 2, at: at(-1) } } }, v, 'anden'); }
    return realPut(k, d, v, by);
  };
  const r = await h(put({ baseVersion: 1, changes: { fields: { h: { v: 'min', at: at(-1) } } } }));
  assert.equal(r.status, 200);
  const doc = store._data.get(STATE_KEY)!.doc as any;
  assert.equal(doc.fields.g.v, 'anden');
  assert.equal(doc.fields.h.v, 'min');
});

test('lagerfejl = 500 uden stak eller interne detaljer', async () => {
  const { h, store } = setup();
  store.failNext = true;
  const orig = console.error; console.error = () => {};
  try {
    const r = await h(get());
    assert.equal(r.status, 500);
    const t = await r.text();
    assert.ok(!/simuleret|at |\.ts/.test(t), t);
  } finally { console.error = orig; }
});

test('Supabase-lageret: gemmer som tekst via én databasefunktion (CAS + historik), læser historik', async () => {
  const calls: any[] = [];
  const row = { data: '{"schema":2,"fields":{"b":{"v":1,"rev":1,"at":"x"},"a":{"v":2,"rev":1,"at":"x"}},"logs":{},"conflicts":[]}', version: 1, updated_at: 't' };
  const q = (table: string) => {
    const b: any = { _t: table, _f: [] as any[] };
    b.select = () => b; b.eq = (c: string, v: unknown) => { b._f.push([c, v]); return b; }; b.order = () => b; b.limit = () => b;
    b.maybeSingle = async () => { calls.push(['get', table, b._f]); return { data: table === 'app_state' ? row : { ...row, saved_at: 's' }, error: null }; };
    b.then = (res: any) => res({ data: [{ version: 1, saved_at: 's', saved_by: 'mig' }], error: null });
    return b;
  };
  let rpcResult: number | null = 2;
  const fake = { from: q, rpc: async (fn: string, args: any) => { calls.push(['rpc', fn, args]); return { data: rpcResult, error: null }; } };
  const s = createSupabaseStore('u', 'k', fake);
  const g = await s.get(STATE_KEY);
  assert.deepEqual(Object.keys((g!.doc as any).fields), ['b', 'a']); // rækkefølgen bevaret (tekst, ikke jsonb)
  const p = await s.put(STATE_KEY, { schema: 2, fields: {}, logs: {}, conflicts: [] }, 1, 'mig');
  assert.deepEqual(p, { ok: true, version: 2, updatedAt: (p as any).updatedAt });
  const rpc = calls.find((c) => c[0] === 'rpc');
  assert.equal(rpc[1], 'app_state_put');
  assert.equal(typeof rpc[2].p_data, 'string');
  assert.equal(rpc[2].p_expected, 1);
  rpcResult = null; // en anden nåede først
  assert.equal((await s.put(STATE_KEY, { schema: 2, fields: {}, logs: {}, conflicts: [] }, 1, 'mig')).ok, false);
  assert.deepEqual(await s.history(STATE_KEY), [{ version: 1, savedAt: 's', by: 'mig' }]);
  assert.equal((await s.getVersion(STATE_KEY, 1))!.version, 1);
});
