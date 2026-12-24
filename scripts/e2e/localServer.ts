// scripts/e2e/localServer.ts — kører indsendelses-handleren lokalt (Node http →
// web Request → handleIngest → Response) og serverer public/ statisk, så siden
// og endpointet ligger på samme domæne som på Vercel.
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { readFile } from 'node:fs';
import { join, extname, normalize } from 'node:path';
import { Readable } from 'node:stream';
import { handleIngest, type HandlerDeps } from '../../src/ingest/handler';

const TYPES: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.json': 'application/json', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css' };

async function toResponse(res: ServerResponse, r: Response) {
  const headers: Record<string, string> = {};
  r.headers.forEach((v, k) => { headers[k] = v; });
  res.writeHead(r.status, headers);
  res.end(Buffer.from(await r.arrayBuffer()));
}

export function startLocalServer(publicDir: string, deps: HandlerDeps): Promise<{ port: number; origin: string; close: () => Promise<void> }> {
  const srv = createServer(async (req: IncomingMessage, res: ServerResponse) => {
    const url = new URL(req.url || '/', `http://${req.headers.host}`);
    if (url.pathname === '/api/ingest') {
      const headers = new Headers();
      for (const [k, v] of Object.entries(req.headers)) if (typeof v === 'string') headers.set(k, v);
      const hasBody = req.method !== 'GET' && req.method !== 'HEAD';
      const request = new Request(url, { method: req.method, headers, body: hasBody ? (Readable.toWeb(req) as any) : undefined, duplex: 'half' } as any);
      try { await toResponse(res, await handleIngest(request, deps)); } catch (e) { res.writeHead(500); res.end(String(e)); }
      return;
    }
    let p = decodeURIComponent(url.pathname);
    if (p.endsWith('/')) p += 'index.html';
    const fp = normalize(join(publicDir, p));
    if (!fp.startsWith(normalize(publicDir))) { res.writeHead(403); res.end(); return; }
    readFile(fp, (e, d) => {
      if (e) { res.writeHead(404); res.end(); return; }
      res.writeHead(200, { 'Content-Type': TYPES[extname(fp)] || 'application/octet-stream' });
      res.end(d);
    });
  });
  return new Promise((resolve) => srv.listen(0, '127.0.0.1', () => {
    const port = (srv.address() as any).port;
    resolve({ port, origin: `http://127.0.0.1:${port}`, close: () => new Promise((r) => srv.close(() => r())) });
  }));
}
