import { createHash, timingSafeEqual } from 'node:crypto';
import { applyChanges, normalizeDoc, restoreDoc } from './merge.js';
import type { LogStore } from './types.js';

// Selve endpointet som en ren funktion Request -> Response, så det kan testes uden Vercel.
// api/log.ts kobler den på miljøvariabler og Supabase.

export const STATE_KEY = 'tourspillet-log';
// Loggen indeholder alle kandidatrækker pr. beslutning og kan blive stor. 4 MB ligger under Vercels egen
// grænse for forespørgsler (4,5 MB), så vi svarer selv med en forståelig fejl i stedet for en rå platformfejl.
export const MAX_BODY_BYTES = 4 * 1024 * 1024;

export const REQUIRED_ENV = ['TOURSPILLET_SECRET', 'SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY'] as const;

export interface HandlerDeps {
  env: Record<string, string | undefined>;
  /** Kaldes først når alt er sat op. */
  getStore: () => LogStore;
  maxBodyBytes?: number;
  /** Serverens ur (til test). */
  now?: () => Date;
}

const isKnownDoc = (d: unknown) => d === null || d === undefined || (typeof d === 'object' && !Array.isArray(d) && (d as any).schema === 2);

const json = (status: number, body: unknown, extra: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...extra },
  });

function sameSecret(given: string, expected: string): boolean {
  // Hash begge først, så længderne er ens og sammenligningen tager samme tid uanset indhold.
  const a = createHash('sha256').update(given).digest();
  const b = createHash('sha256').update(expected).digest();
  return timingSafeEqual(a, b);
}

async function readBody(req: Request, max: number): Promise<string | 'too-big'> {
  const declared = Number(req.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > max) return 'too-big';
  if (!req.body) return '';
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > max) { try { await reader.cancel(); } catch { /* ignorer */ } return 'too-big'; }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString('utf8');
}

export function createLogHandler(deps: HandlerDeps): (req: Request) => Promise<Response> {
  const max = deps.maxBodyBytes ?? MAX_BODY_BYTES;
  return async (req: Request): Promise<Response> => {
    try {
      const missing = REQUIRED_ENV.filter((k) => !deps.env[k]);
      if (missing.length) {
        return json(503, {
          configured: false, missing,
          message: 'Gemning på tværs af enheder er ikke sat op endnu. Mangler: ' + missing.join(', ') + '.',
        });
      }
      if (req.method !== 'GET' && req.method !== 'PUT') {
        return json(405, { error: 'Kun GET og PUT er tilladt.' }, { allow: 'GET, PUT' });
      }

      const auth = req.headers.get('authorization');
      if (auth === null && req.method === 'GET') return json(200, { configured: true }); // afslører kun, at det er sat op
      const m = auth && /^Bearer (.+)$/.exec(auth);
      if (!m || !sameSecret(m[1], deps.env.TOURSPILLET_SECRET as string)) {
        return json(401, { error: 'Forkert eller manglende kode.' });
      }

      const store = deps.getStore();
      const url = new URL(req.url, 'http://localhost');
      const now = deps.now ? deps.now() : new Date();

      if (req.method === 'GET') {
        if (url.searchParams.has('history')) {
          return json(200, { configured: true, versions: await store.history(STATE_KEY) });
        }
        const s = await store.get(STATE_KEY);
        if (!s) return json(200, { configured: true, version: 0, doc: null, updatedAt: null });
        if (!isKnownDoc(s.doc)) return json(500, { error: 'Det gemte dokument har et ukendt format.' });
        const known = Number(url.searchParams.get('known'));
        if (url.searchParams.has('known') && known === s.version) return json(200, { configured: true, version: s.version, unchanged: true, updatedAt: s.updatedAt });
        return json(200, { configured: true, version: s.version, doc: normalizeDoc(s.doc), updatedAt: s.updatedAt });
      }

      // PUT
      const text = await readBody(req, max);
      if (text === 'too-big') return json(413, { error: 'Loggen er for stor til at blive gemt (over ' + Math.round(max / 1048576) + ' MB).' });
      let body: any;
      try { body = JSON.parse(text); } catch { return json(400, { error: 'Kroppen er ikke gyldig JSON.' }); }
      if (!body || typeof body !== 'object' || Array.isArray(body)) return json(400, { error: 'Forventede et objekt.' });
      const device = typeof body.device === 'string' ? body.device.replace(/[^\w .:@-]/g, '').slice(0, 64) || null : null;
      const restore = Number.isInteger(body.restoreVersion) && body.restoreVersion >= 1;
      if (!restore && (!Number.isInteger(body.baseVersion) || body.baseVersion < 0
        || !body.changes || typeof body.changes !== 'object' || Array.isArray(body.changes))) {
        return json(400, { error: 'Forventede { baseVersion: heltal, changes: objekt } eller { restoreVersion: heltal }.' });
      }

      let old: Awaited<ReturnType<typeof store.getVersion>> = null;
      if (restore) {
        old = await store.getVersion(STATE_KEY, body.restoreVersion);
        if (!old) return json(404, { error: 'Version ' + body.restoreVersion + ' findes ikke i historikken.' });
      }

      // Serveren fletter selv. Gemningen er compare-and-set; kom en anden enhed imellem, flettes der igen.
      for (let attempt = 0; attempt < 5; attempt++) {
        const cur = await store.get(STATE_KEY);
        const curVersion = cur ? cur.version : 0;
        if (!restore && cur && !isKnownDoc(cur.doc)) {
          // Aldrig skriv hen over noget, vi ikke forstår (fx et ødelagt eller fremmed format).
          return json(500, { error: 'Det gemte dokument har et ukendt format. Intet er ændret.' });
        }
        let doc;
        if (restore) {
          doc = restoreDoc(old!.doc, curVersion + 1);
        } else {
          if (body.baseVersion > curVersion) {
            // Klienten kender en nyere version end serveren har (fx nulstillet database): den skal sende alt igen.
            return json(409, { configured: true, reset: true, version: curVersion, message: 'Serveren har ikke den version, enheden kender. Send alt igen.' });
          }
          const r = applyChanges(cur ? cur.doc : null, body.changes, body.baseVersion, curVersion + 1, now.toISOString());
          if (!r.changed) return json(200, { configured: true, version: curVersion, doc: normalizeDoc(cur ? cur.doc : null), updatedAt: cur ? cur.updatedAt : null });
          doc = r.doc;
        }
        const p = await store.put(STATE_KEY, doc, curVersion, device);
        if (p.ok) return json(200, { configured: true, version: p.version, doc, updatedAt: p.updatedAt });
      }
      return json(409, { configured: true, retry: true, message: 'Serveren var optaget. Prøv igen.' });
    } catch (e) {
      console.error('[api/log]', e instanceof Error ? e.message : 'ukendt fejl'); // aldrig stak i svaret
      return json(500, { error: 'Noget gik galt på serveren. Prøv igen om lidt.' });
    }
  };
}
