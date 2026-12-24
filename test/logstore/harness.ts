// Fælles testopstilling: en lille HTTP-server med det rigtige endpoint (hukommelseslager) og
// "enheder" = hver sin headless Chromium-kontekst med logsync.js indlæst.
import { createRequire } from 'node:module';
import { createServer, type Server } from 'node:http';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createLogHandler } from '../../src/logstore/handler.js';
import { createMemoryStore } from '../../src/logstore/memory.js';

const require = createRequire(import.meta.url);
export const SRC = readFileSync(fileURLToPath(new URL('../../public/logsync.js', import.meta.url)), 'utf8');

export let chromium: any = null;
try { chromium = require('playwright').chromium; } catch { /* Playwright mangler: browser-testene springes over */ }

const PAGE = '<!doctype html><meta charset=utf-8><title>t</title><div id=s></div><script src="/logsync.js"></script>';
export const KEYS = ['paperTrades', 'myTeamPicks', 'excludedRiders', 'uiPrefs'];
export const SECRET = 'testkode';
export const ENV = { TOURSPILLET_SECRET: SECRET, SUPABASE_URL: 'x', SUPABASE_SERVICE_ROLE_KEY: 'y' };

export interface TestServer {
  url: string; close: () => void; store: ReturnType<typeof createMemoryStore>;
  /** Forsinkelse (ms) på svar fra /api/log — til at ramme vinduet mens en synk er i gang. */
  delayMs: number;
  /** Antal kald til /api/log, pr. metode. */
  calls: { GET: number; PUT: number };
}

export function startServer(env: Record<string, string | undefined>): Promise<TestServer> {
  const store = createMemoryStore();
  const handle = createLogHandler({ env, getStore: () => store });
  const t: TestServer = { url: '', close: () => {}, store, delayMs: 0, calls: { GET: 0, PUT: 0 } };
  const srv: Server = createServer(async (req, res) => {
    const u = new URL(req.url || '/', 'http://localhost');
    if (u.pathname === '/api/log') {
      const chunks: Buffer[] = []; for await (const c of req) chunks.push(c as Buffer);
      const body = chunks.length ? Buffer.concat(chunks) : undefined;
      const headers: Record<string, string> = {}; for (const [k, v] of Object.entries(req.headers)) if (typeof v === 'string') headers[k] = v;
      if (req.method === 'GET' || req.method === 'PUT') t.calls[req.method]++;
      if (t.delayMs) await new Promise((r) => setTimeout(r, t.delayMs));
      const r = await handle(new Request('http://localhost' + u.pathname + u.search, { method: req.method, headers, body: req.method === 'GET' ? undefined : body }));
      res.writeHead(r.status, Object.fromEntries(r.headers)); res.end(Buffer.from(await r.arrayBuffer())); return;
    }
    if (u.pathname === '/logsync.js') { res.writeHead(200, { 'content-type': 'text/javascript' }); res.end(readFileSync(fileURLToPath(new URL('../../public/logsync.js', import.meta.url)), 'utf8')); return; }
    res.writeHead(200, { 'content-type': 'text/html' }); res.end(PAGE);
  });
  return new Promise((r) => srv.listen(0, '127.0.0.1', () => {
    t.url = 'http://127.0.0.1:' + (srv.address() as any).port;
    t.close = () => srv.close();
    r(t);
  }));
}

export const post = (n: number, extra: object = {}) => ({ savedAt: '2026-07-0' + n, stage: String(n), profile: 'flat', modelCaptain: 'M', myTeam: 'A, B', myCaptain: 'A', candidates: [{ n }], outcome: '', ...extra });
/** Posten uden synk-lagets id-felt (så tests kan sammenligne indhold). */
export const strip = (p: any) => { const { _sid, ...rest } = p; return rest; };

export async function device(browser: any, url: string, secret: string | null = SECRET, init: { beforeInit?: (page: any) => Promise<void> } = {}) {
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  await page.addInitScript('window.__name = (f) => f'); // tsx/esbuild injicerer __name i funktioner, som evalueres i siden
  await page.goto(url + '/');
  if (secret) await page.evaluate((s: string) => localStorage.setItem('tourspilletSecret', s), secret);
  if (init.beforeInit) await init.beforeInit(page);
  await page.evaluate((keys: string[]) => {
    (window as any).remote = [];
    (window as any).LogSync.init({ keys, debounceMs: 20, pullIntervalMs: 0, onRemoteChange: (k: string[]) => (window as any).remote.push(k), mount: document.getElementById('s') });
  }, KEYS);
  const api = {
    ctx, page,
    flush: () => page.evaluate(() => (window as any).LogSync.flush()),
    /** Start en synk uden at vente på den. */
    startFlush: () => page.evaluate(() => { (window as any).__p = (window as any).LogSync.flush(); }),
    awaitFlush: () => page.evaluate(() => (window as any).__p),
    status: () => page.evaluate(() => (window as any).LogSync.status()),
    text: () => page.evaluate(() => document.getElementById('s')!.textContent),
    log: () => page.evaluate(() => JSON.parse(localStorage.getItem('paperTrades') || '[]')),
    plain: async () => ((await api.log()) as any[]).map(strip),
    set: (k: string, v: unknown) => page.evaluate(([k, v]: [string, unknown]) => localStorage.setItem(k, JSON.stringify(v)), [k, v]),
    setRaw: (k: string, v: string) => page.evaluate(([k, v]: [string, string]) => localStorage.setItem(k, v), [k, v]),
    raw: (k: string) => page.evaluate((k: string) => localStorage.getItem(k), k),
    get: (k: string) => page.evaluate((k: string) => { const r = localStorage.getItem(k); return r === null ? null : JSON.parse(r); }, k),
    /** Som siden gør: læs listen, ret den, skriv den tilbage. */
    edit: (fn: string) => page.evaluate((fn: string) => {
      const L = JSON.parse(localStorage.getItem('paperTrades') || '[]');
      // eslint-disable-next-line no-new-func
      new Function('L', fn)(L);
      localStorage.setItem('paperTrades', JSON.stringify(L));
    }, fn),
    remote: () => page.evaluate(() => (window as any).remote),
  };
  return api;
}
