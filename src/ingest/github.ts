// src/ingest/github.ts — lagring af indsendte filer i GitHub-repoet via REST API.
//
// Læsning: ÉT kald til tree-API'et (hele grenens filliste med blob-sha, også
// mapper med over 1.000 filer som fixtures/riders) + blobs hentet parallelt
// efter sha (blobs ændrer sig aldrig → de huskes mellem kald i samme instans).
// Skrivning: Git Data API — ét commit med ALLE filerne fra én indsendelse
// (ref → commit → tree med indlejret indhold → commit → flyt ref). Flytningen
// af grenen er ikke tvunget (force: false); rykker grenen sig imens, prøves
// én gang mere fra den nye spids.
import { createHash } from 'node:crypto';

export interface Store {
  /** Alle filer på grenen: sti → blob-sha (hentes én gang pr. Store). */
  tree(): Promise<Map<string, string>>;
  /** Rå tekst for en blob. */
  readBlob(sha: string): Promise<string>;
  /** Ét commit med alle filerne (content null = slet filen). */
  commit(files: Array<{ path: string; content: string | null }>, message: string): Promise<{ sha: string }>;
}

export interface GitHubConfig { token: string; repo: string; branch: string; fetch?: typeof fetch; apiBase?: string }

export class GitHubError extends Error {
  constructor(public status: number, message: string) { super(message); }
}

/** Git's blob-sha for et indhold (samme som tree-API'ets `sha`) — bruges til at se "uændret" uden at læse filen. */
export function gitBlobSha(content: string): string {
  const buf = Buffer.from(content, 'utf8');
  return createHash('sha1').update(`blob ${buf.length}\0`).update(buf).digest('hex');
}

/** Filer i en mappe (direkte børn) ud fra tree-listen. */
export function listDir(tree: Map<string, string>, dir: string): Array<{ name: string; path: string; sha: string }> {
  const out: Array<{ name: string; path: string; sha: string }> = [];
  for (const [path, sha] of tree) {
    if (!path.startsWith(dir + '/')) continue;
    const name = path.slice(dir.length + 1);
    if (!name.includes('/')) out.push({ name, path, sha });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

const REPO_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const BRANCH_RE = /^[A-Za-z0-9._/-]+$/;
// blob-cache på tværs af kald i samme funktions-instans (sha → indhold er uforanderligt)
const BLOB_CACHE = new Map<string, string>();
let blobCacheBytes = 0;
const BLOB_CACHE_MAX = 30_000_000;

export function githubStore(cfg: GitHubConfig): Store {
  if (!REPO_RE.test(cfg.repo)) throw new GitHubError(0, 'GITHUB_REPO skal have formen ejer/repo');
  if (!BRANCH_RE.test(cfg.branch) || cfg.branch.includes('..')) throw new GitHubError(0, 'GITHUB_BRANCH er ugyldig');
  const f = cfg.fetch ?? fetch;
  const base = `${cfg.apiBase ?? 'https://api.github.com'}/repos/${cfg.repo}`;
  const headers = (accept = 'application/vnd.github+json') => ({
    Authorization: `Bearer ${cfg.token}`, Accept: accept, 'X-GitHub-Api-Version': '2022-11-28', 'User-Agent': 'tourspillet-ingest',
  });
  const call = (method: string, path: string, body?: unknown, accept?: string) =>
    f(`${base}${path}`, { method, headers: { ...headers(accept), ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const json = async (method: string, path: string, body?: unknown) => {
    const res = await call(method, path, body);
    if (!res.ok) throw new GitHubError(res.status, `GitHub svarede ${res.status} på ${method} ${path.split('?')[0]}`);
    return res.json() as Promise<any>;
  };
  const ref = `heads/${cfg.branch}`;
  let treeP: Promise<Map<string, string>> | null = null;
  return {
    tree() {
      treeP ??= (async () => {
        const t = await json('GET', `/git/trees/${encodeURIComponent(cfg.branch)}?recursive=1`);
        if (t.truncated) throw new GitHubError(0, 'Repoets filliste er for stor til tree-API\'et (truncated)');
        return new Map<string, string>((t.tree as any[]).filter((e) => e.type === 'blob').map((e) => [e.path, e.sha]));
      })();
      return treeP;
    },
    async readBlob(sha) {
      const hit = BLOB_CACHE.get(sha);
      if (hit != null) return hit;
      const res = await call('GET', `/git/blobs/${encodeURIComponent(sha)}`, undefined, 'application/vnd.github.raw+json');
      if (!res.ok) throw new GitHubError(res.status, `GitHub svarede ${res.status} på en fil (blob)`);
      const text = await res.text();
      if (blobCacheBytes + text.length < BLOB_CACHE_MAX) { BLOB_CACHE.set(sha, text); blobCacheBytes += text.length; }
      return text;
    },
    async commit(files, message) {
      for (let attempt = 0; ; attempt++) {
        const head = await json('GET', `/git/ref/${ref}`);
        const parent = head.object.sha as string;
        const parentCommit = await json('GET', `/git/commits/${parent}`);
        const tree = await json('POST', '/git/trees', {
          base_tree: parentCommit.tree.sha,
          tree: files.map((x) => (x.content === null
            ? { path: x.path, mode: '100644', type: 'blob', sha: null }
            : { path: x.path, mode: '100644', type: 'blob', content: x.content })),
        });
        const commit = await json('POST', '/git/commits', { message, tree: tree.sha, parents: [parent] });
        const res = await call('PATCH', `/git/refs/${ref}`, { sha: commit.sha, force: false });
        if (res.ok) { treeP = null; return { sha: commit.sha }; }
        if (res.status === 422 && attempt === 0) continue; // grenen rykkede sig imens → prøv igen
        throw new GitHubError(res.status, `GitHub svarede ${res.status} ved opdatering af grenen ${cfg.branch}`);
      }
    },
  };
}
