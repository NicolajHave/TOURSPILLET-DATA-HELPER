// test/ingest/fakeGithub.ts — GitHub's REST API i hukommelsen (kun de kald
// src/ingest/github.ts bruger: tree, blobs, ref, commits, trees, refs), som en
// fetch-funktion. Ingen netværk.
// Bruges af test/ingest/*.test.ts og scripts/e2e/evening.ts.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { gitBlobSha } from '../../src/ingest/github';

export interface FakeCommit { sha: string; message: string; changes: Array<{ path: string; content: string | null }> }
export interface FakeGithub {
  fetch: typeof fetch;
  files: Map<string, string>;
  commits: FakeCommit[];
  calls: string[];
}

/** fixtures/{holdet,pcs,riders} fra repoet som startindhold. */
export function repoFixtures(root: string, dirs = ['fixtures/holdet', 'fixtures/pcs', 'fixtures/riders']): Map<string, string> {
  const m = new Map<string, string>();
  for (const d of dirs) for (const f of readdirSync(join(root, d))) m.set(`${d}/${f}`, readFileSync(join(root, d, f), 'utf8'));
  return m;
}

export function fakeGithub(opts: { files: Map<string, string>; repo?: string; branch?: string; token?: string }): FakeGithub {
  const repo = opts.repo ?? 'ejer/repo', branch = opts.branch ?? 'main', token = opts.token ?? 'test-token';
  const files = new Map(opts.files);
  const commits: FakeCommit[] = [];
  const calls: string[] = [];
  let head = 'c0';
  const trees = new Map<string, { base: string; entries: any[] }>();
  const blobs = new Map<string, string>();
  const pendingCommits = new Map<string, { message: string; tree: string; parent: string }>();
  let seq = 0;
  const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

  const f = async (input: any, init: any = {}) => {
    const url = new URL(typeof input === 'string' ? input : input.url);
    const method = (init.method ?? 'GET').toUpperCase();
    calls.push(`${method} ${url.pathname}`);
    const h = new Headers(init.headers);
    if (url.host !== 'api.github.com') throw new Error(`fakeGithub: uventet vært ${url.host}`);
    if (h.get('authorization') !== `Bearer ${token}`) return json(401, { message: 'Bad credentials' });
    const prefix = `/repos/${repo}`;
    if (!url.pathname.startsWith(prefix)) return json(404, { message: 'Not Found' });
    const p = url.pathname.slice(prefix.length);
    const body = init.body ? JSON.parse(init.body) : null;

    if (method === 'GET' && p.startsWith('/git/trees/')) {
      if (decodeURIComponent(p.slice('/git/trees/'.length)) !== branch || url.searchParams.get('recursive') !== '1') return json(404, { message: 'Not Found' });
      return json(200, { sha: `tree-${head}`, truncated: false, tree: [...files.keys()].sort().map((k) => { const sha = gitBlobSha(files.get(k)!); blobs.set(sha, files.get(k)!); return { path: k, mode: '100644', type: 'blob', sha }; }) });
    }
    if (method === 'GET' && p.startsWith('/git/blobs/')) {
      const c = blobs.get(p.slice('/git/blobs/'.length));
      if (c == null) return json(404, { message: 'Not Found' });
      if ((h.get('accept') || '').includes('raw')) return new Response(c, { status: 200 });
      return json(200, { content: Buffer.from(c).toString('base64'), encoding: 'base64' });
    }
    if (method === 'GET' && p === `/git/ref/heads/${branch}`) return json(200, { object: { sha: head } });
    if (method === 'GET' && p.startsWith('/git/commits/')) return json(200, { sha: p.split('/').pop(), tree: { sha: `tree-${p.split('/').pop()}` } });
    if (method === 'POST' && p === '/git/trees') {
      const sha = `t${++seq}`; trees.set(sha, { base: body.base_tree, entries: body.tree }); return json(201, { sha });
    }
    if (method === 'POST' && p === '/git/commits') {
      const sha = `c${++seq}`; pendingCommits.set(sha, { message: body.message, tree: body.tree, parent: body.parents[0] }); return json(201, { sha });
    }
    if (method === 'PATCH' && p === `/git/refs/heads/${branch}`) {
      const c = pendingCommits.get(body.sha);
      if (!c) return json(422, { message: 'Object does not exist' });
      if (c.parent !== head) return json(422, { message: 'Update is not a fast forward' });
      const t = trees.get(c.tree)!;
      if (t.base !== `tree-${head}`) return json(422, { message: 'base tree mismatch' });
      const changes: FakeCommit['changes'] = [];
      for (const e of t.entries) {
        if (e.sha === null) { files.delete(e.path); changes.push({ path: e.path, content: null }); }
        else { files.set(e.path, e.content); changes.push({ path: e.path, content: e.content }); }
      }
      head = body.sha;
      commits.push({ sha: body.sha, message: c.message, changes });
      return json(200, { object: { sha: head } });
    }
    return json(404, { message: `fakeGithub: ukendt kald ${method} ${p}` });
  };
  return { fetch: f as typeof fetch, files, commits, calls };
}
