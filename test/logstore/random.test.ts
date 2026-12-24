// Tilfældighedstest: tre simulerede enheder (hver sin kopi af logsync.js i en vm-sandkasse med eget
// localStorage og eget, forkert gående ur) mod det rigtige endpoint. Netværket leverer forespørgsler i
// tilfældig rækkefølge, så synk, rettelser imens og samtidige gemninger blandes. Til sidst skal alle være
// enige, og ingen post, som ikke er slettet med vilje, må mangle.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runInNewContext } from 'node:vm';
import { webcrypto } from 'node:crypto';
import { createLogHandler, STATE_KEY } from '../../src/logstore/handler.js';
import { createMemoryStore } from '../../src/logstore/memory.js';
import { materializeLog, canon } from '../../src/logstore/merge.js';
import { SRC } from './harness.js';

const SECRET = 's';
const ENV = { TOURSPILLET_SECRET: SECRET, SUPABASE_URL: 'x', SUPABASE_SERVICE_ROLE_KEY: 'y' };

function makeDevice(name: string, skewMs: number, net: { queue: (() => Promise<void>)[]; failRate: number }, handler: (r: Request) => Promise<Response>) {
  class Storage {
    _m = new Map<string, string>();
    getItem(k: string) { return this._m.has(k) ? this._m.get(k)! : null; }
    setItem(k: string, v: string) { this._m.set(String(k), String(v)); }
    removeItem(k: string) { this._m.delete(k); }
    clear() { this._m.clear(); }
  }
  const sb: any = {
    console, Storage, crypto: webcrypto, JSON, Math, Date, Promise, Uint8Array,
    setTimeout: () => 0, clearTimeout: () => {}, setInterval: () => 0, clearInterval: () => {},
  };
  sb.window = sb;
  sb.localStorage = new Storage();
  sb.fetch = (url: string, opt: any) => new Promise((resolve, reject) => {
    net.queue.push(async () => {
      if (Math.random() < net.failRate) { reject(new Error('netfejl')); return; } // tabt forbindelse
      const r = await handler(new Request('http://localhost' + url, { method: opt.method, headers: opt.headers, body: opt.body }));
      const t = await r.text();
      resolve({ status: r.status, text: async () => t });
    });
  });
  runInNewContext(SRC, sb);
  sb.localStorage.setItem('tourspilletSecret', SECRET);
  sb.LogSync.init({ keys: ['paperTrades', 'uiPrefs'], logKeys: ['paperTrades'], debounceMs: 0, pullIntervalMs: 0, now: () => new Date(Date.now() + skewMs) });
  const ls = sb.localStorage as Storage;
  return {
    name, sb,
    log: (): any[] => { try { return JSON.parse(ls.getItem('paperTrades') || '[]'); } catch { return []; } },
    write: (L: any[]) => ls.setItem('paperTrades', JSON.stringify(L)),
    prefs: (v: unknown) => ls.setItem('uiPrefs', JSON.stringify(v)),
    get: (k: string) => ls.getItem(k),
    flush: (): Promise<boolean> => sb.LogSync.flush(),
  };
}

async function drain(net: { queue: (() => Promise<void>)[] }, pending: Promise<unknown>[], rnd: () => number) {
  let settled = false;
  Promise.all(pending).then(() => { settled = true; });
  for (let guard = 0; guard < 10000 && (!settled || net.queue.length); guard++) {
    if (net.queue.length) { const i = Math.floor(rnd() * net.queue.length); await net.queue.splice(i, 1)[0](); }
    else await new Promise((r) => setImmediate(r));
  }
}

test('tilfældig rækkefølge af tilføj/ret/slet/synk på tre enheder: alle ender enige, intet utilsigtet tab', async () => {
  for (let seedN = 1; seedN <= 25; seedN++) {
    let seed = seedN * 7919;
    const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
    const pick = <T>(a: T[]) => a[Math.floor(rnd() * a.length)];
    const realRandom = Math.random; Math.random = rnd;
    try {
      const store = createMemoryStore();
      const handler = createLogHandler({ env: ENV, getStore: () => store });
      const net = { queue: [] as (() => Promise<void>)[], failRate: 0.05 };
      const devs = [makeDevice('pc', 0, net, handler), makeDevice('tlf', -9 * 60e3, net, handler), makeDevice('tablet', 26 * 3600e3, net, handler)];
      const created = new Set<string>(), deleted = new Set<string>();
      let n = 0;
      const pending: Promise<unknown>[] = [];
      for (let step = 0; step < 120; step++) {
        const d = pick(devs), op = rnd();
        if (op < 0.2) {
          const L = d.log(); n++;
          L.push({ savedAt: '2026-07-' + String(1 + (n % 20)).padStart(2, '0'), stage: 'E' + n, profile: 'flat', modelCaptain: 'M', myTeam: 'A, B', myCaptain: 'A', candidates: [{ n }], outcome: '' });
          d.write(L);
          const id = d.log().find((p) => p.stage === 'E' + n)?._sid;
          assert.ok(id, 'ny post fik ikke id');
          created.add(id);
        } else if (op < 0.5) {
          const L = d.log(); if (!L.length) continue;
          const p = pick(L), f = pick(['outcome', 'myRank', 'myCaptain', 'realized', 'eveningSavedAt']);
          if (rnd() < 0.15) delete p[f]; else p[f] = f === 'realized' ? { t: Math.floor(rnd() * 100) } : d.name + step;
          d.write(L);
        } else if (op < 0.6) {
          const L = d.log(); if (!L.length) continue;
          const i = Math.floor(rnd() * L.length);
          deleted.add(L[i]._sid); L.splice(i, 1); d.write(L);
        } else if (op < 0.65) {
          d.prefs({ bank: d.name + step });
        } else if (op < 0.85) {
          pending.push(d.flush());
        } else {
          for (let k = Math.floor(rnd() * 3); k >= 0 && net.queue.length; k--) await net.queue.splice(Math.floor(rnd() * net.queue.length), 1)[0]();
        }
      }
      await drain(net, pending, rnd);
      // ro på: alle synker, til ingen har mere at sende
      for (let round = 0; round < 4; round++) for (const d of devs) await drain(net, [d.flush()], rnd);
      net.failRate = 0; // til sidst: stabilt net
      for (let round = 0; round < 2; round++) for (const d of devs) await drain(net, [d.flush()], rnd);

      const server = materializeLog((store._data.get(STATE_KEY)?.doc as any)?.logs?.paperTrades);
      const ref = canon(server);
      for (const d of devs) {
        assert.equal(canon(d.log()), ref, `seed ${seedN}: ${d.name} er ikke enig med serveren`);
        assert.equal(d.get('uiPrefs'), devs[0].get('uiPrefs'), `seed ${seedN}: uiPrefs uenig`);
        assert.equal(d.sb.LogSync.status().state, 'synced', `seed ${seedN}: ${d.name} ${JSON.stringify(d.sb.LogSync.status())} ${JSON.stringify(d.sb.LogSync._internal.pending())}`);
      }
      const ids = server.map((p: any) => p._sid);
      assert.equal(new Set(ids).size, ids.length, `seed ${seedN}: dublet-id`);
      for (const id of created) if (!deleted.has(id)) assert.ok(ids.includes(id), `seed ${seedN}: post ${id} forsvandt uden at være slettet`);
    } finally { Math.random = realRandom; }
  }
});
