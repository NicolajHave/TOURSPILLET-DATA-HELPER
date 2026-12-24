// src/ingest/handler.ts — HTTP-delen af indsendelsen (Request → Response).
//
//   GET  /api/ingest  → {"ready": true|false} — om endpointet er sat op, intet andet.
//   POST /api/ingest  → JSON {secret, kind, payload [, gameId, stage, moveFrom, force]}
//                       fra værktøjets egen indsend-side (public/indsend.html).
//                       Svar: JSON-kvittering, som indsend-siden viser.
//
// Sikkerhed: koden findes kun i værktøjets localStorage og i Vercel — aldrig i
// bogmærker eller på fremmede sider. Den kommer KUN fra kroppen (aldrig
// adressen), skal være mindst 32 tegn og sammenlignes i konstant tid. Kun
// application/json accepteres (en fremmed sides formular kan ikke sende det),
// ingen CORS-headere (andre sider kan ikke læse svaret), kroppen er begrænset,
// og svaret caches ikke. Fejl vises som dansk tekst, aldrig som stak-udskrift.
import { createHash, timingSafeEqual } from 'node:crypto';
import { githubStore, GitHubError, type Store } from './github.js';
import { processIngest, type Receipt, type IngestFields } from './process.js';
import type { GameEntry } from './races.js';

/** Vercel tillader 4,5 MB; vi stopper før. Rytter-portioner sendes under ~1,5 MB. */
export const MAX_BODY_BYTES = 4_000_000;
/** Mindste længde på TOURSPILLET_SECRET (tilfældig, se README). */
export const MIN_SECRET_LENGTH = 32;

export interface HandlerDeps {
  env: Record<string, string | undefined>;
  /** Til GitHub-kald (mockes i test). */
  fetch?: typeof fetch;
  /** Erstatter GitHub helt (test). */
  store?: Store;
  now?: () => Date;
  /** erstatter config/races.json's spil (kun test) */
  games?: GameEntry[];
}

const SEC_HEADERS: Record<string, string> = {
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'X-Frame-Options': 'DENY',
  'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'",
  'Content-Type': 'application/json; charset=utf-8',
};

export function setupStatus(env: HandlerDeps['env']): { ready: boolean; missing: string[]; repo: string | null; branch: string } {
  const missing: string[] = [];
  if (!env.TOURSPILLET_SECRET || env.TOURSPILLET_SECRET.length < MIN_SECRET_LENGTH) missing.push(`TOURSPILLET_SECRET (mindst ${MIN_SECRET_LENGTH} tilfældige tegn)`);
  if (!env.GITHUB_TOKEN) missing.push('GITHUB_TOKEN');
  const repo = env.GITHUB_REPO || (env.VERCEL_GIT_REPO_OWNER && env.VERCEL_GIT_REPO_SLUG ? `${env.VERCEL_GIT_REPO_OWNER}/${env.VERCEL_GIT_REPO_SLUG}` : null);
  if (!repo) missing.push('GITHUB_REPO');
  return { ready: missing.length === 0, missing, repo, branch: env.GITHUB_BRANCH || 'main' };
}

export function secretMatches(given: string, expected: string): boolean {
  // hash begge, så længden ikke lækker og timingSafeEqual får lige lange buffere
  const a = createHash('sha256').update(given, 'utf8').digest();
  const b = createHash('sha256').update(expected, 'utf8').digest();
  return timingSafeEqual(a, b) && given.length > 0;
}

class BodyTooLarge extends Error {}
async function readLimited(req: Request, max: number): Promise<Uint8Array> {
  const len = Number(req.headers.get('content-length') ?? '');
  if (Number.isFinite(len) && len > max) throw new BodyTooLarge();
  if (!req.body) return new Uint8Array();
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = []; let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > max) { try { await reader.cancel(); } catch { /* ok */ } throw new BodyTooLarge(); }
    chunks.push(value);
  }
  const out = new Uint8Array(total); let o = 0;
  for (const c of chunks) { out.set(c, o); o += c.byteLength; }
  return out;
}

type Fields = Record<string, string>;
function parseBody(req: Request, buf: Uint8Array): Fields | null {
  const ct = (req.headers.get('content-type') || '').toLowerCase();
  if (!ct.startsWith('application/json')) return null;
  const j = JSON.parse(new TextDecoder('utf-8').decode(buf));
  if (!j || typeof j !== 'object' || Array.isArray(j)) return null;
  const out: Fields = {};
  for (const [k, v] of Object.entries(j)) {
    if (v == null) continue;
    // payload må gerne komme som objekt/liste
    out[k] = typeof v === 'string' ? v : k === 'payload' ? JSON.stringify(v) : String(v);
  }
  return out;
}

function respond(r: Receipt): Response {
  const { httpStatus, ...rest } = r;
  return new Response(JSON.stringify({ ok: r.tone !== 'red', ...rest }), { status: httpStatus, headers: SEC_HEADERS });
}
const fail = (title: string, lines: string[], httpStatus: number): Receipt => ({ tone: 'red', httpStatus, title, lines, saved: [] });

export async function handleIngest(req: Request, deps: HandlerDeps): Promise<Response> {
  const setup = setupStatus(deps.env);
  if (req.method === 'GET' || req.method === 'HEAD') {
    return new Response(req.method === 'HEAD' ? null : JSON.stringify({ ready: setup.ready }), { status: 200, headers: SEC_HEADERS });
  }
  if (req.method !== 'POST') {
    return new Response(JSON.stringify({ error: 'Kun POST (indsendelse) og GET (status).' }), { status: 405, headers: { ...SEC_HEADERS, Allow: 'GET, POST' } });
  }
  if (!setup.ready) {
    return respond(fail('Indsendelse er ikke sat op endnu', [
      `Mangler i Vercel (Settings → Environment Variables): ${setup.missing.join(', ')}.`,
      'Se README, afsnittet "Aftenen på to klik". Indtil da: gem filerne i hånden på GitHub som før.',
    ], 503));
  }

  let fields: Fields | null;
  try {
    const buf = await readLimited(req, MAX_BODY_BYTES);
    fields = parseBody(req, buf);
  } catch (e) {
    if (e instanceof BodyTooLarge) return respond(fail('For meget data på én gang', [`Højst ${Math.round(MAX_BODY_BYTES / 1e6)} MB pr. indsendelse. Ryttertyper sendes i flere portioner.`], 413));
    return respond(fail('Indsendelsen kunne ikke læses', ['Kroppen er ikke gyldig JSON. Kør bogmærket igen.'], 400));
  }
  if (!fields) return respond(fail('Indsendelsen kunne ikke læses', ['Forventede JSON fra værktøjets indsend-side.'], 415));

  const secret = fields.secret ?? '';
  if (!secretMatches(secret, deps.env.TOURSPILLET_SECRET!)) {
    return respond(fail('Forkert kode', ['Koden på indsend-siden passer ikke til den i Vercel. Skriv den igen under "Din kode" og tryk Gem.'], 401));
  }

  const input: IngestFields = {
    kind: fields.kind ?? '', payload: fields.payload ?? '', gameId: fields.gameId,
    stage: fields.stage, moveFrom: fields.moveFrom, force: fields.force === '1' || fields.force === 'true',
  };
  let store: Store;
  try {
    store = deps.store ?? githubStore({ token: deps.env.GITHUB_TOKEN!, repo: setup.repo!, branch: setup.branch, fetch: deps.fetch });
  } catch (e) {
    return respond(fail('Indsendelse er ikke sat op rigtigt', [e instanceof GitHubError ? e.message : 'GitHub-opsætningen er ugyldig.'], 503));
  }
  try {
    const r = await processIngest(input, store, { now: deps.now ? deps.now() : new Date(), games: deps.games });
    return respond(r);
  } catch (e) {
    if (e instanceof GitHubError) {
      const why = e.status === 401 || e.status === 403 ? 'GitHub afviste nøglen (GITHUB_TOKEN). Tjek at den ikke er udløbet og har "Contents: Read and write" på repoet.'
        : e.status === 404 ? 'GitHub kender ikke repoet/grenen (tjek GITHUB_REPO og GITHUB_BRANCH, og at nøglen har adgang til repoet).'
          : `GitHub svarede ${e.status}. Prøv igen om lidt.`;
      return respond(fail('Kunne ikke gemme i GitHub', [why, 'Intet er gemt.'], 502));
    }
    console.error('ingest: uventet fejl', e instanceof Error ? e.message : 'ukendt');
    return respond(fail('Noget gik galt på serveren', ['Intet er gemt. Prøv igen; virker det stadig ikke, så gem filen i hånden på GitHub.'], 500));
  }
}
