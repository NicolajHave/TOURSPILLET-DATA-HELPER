// src/ingest/fsStore.ts — samme Store-grænseflade som GitHub-lagringen, men mod
// en lokal mappe. Bruges af `npm run import:race` (nødvejen uden Vercel-opsætning),
// så importen kører PRÆCIS samme validering og skriver samme filer som endpointet.
import { readdirSync, readFileSync, writeFileSync, mkdirSync, rmSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { gitBlobSha, type Store } from './github.js';

export function fsStore(root: string): Store {
  const bySha = new Map<string, string>();
  return {
    async tree() {
      const out = new Map<string, string>();
      const walk = (rel: string) => {
        const dir = join(root, rel);
        if (!existsSync(dir)) return;
        for (const e of readdirSync(dir, { withFileTypes: true })) {
          const p = `${rel}/${e.name}`;
          if (e.isDirectory()) walk(p);
          else if (e.isFile() && e.name.endsWith('.json')) { const c = readFileSync(join(root, p), 'utf8'); const sha = gitBlobSha(c); bySha.set(sha, c); out.set(p, sha); }
        }
      };
      walk('fixtures/pcs-history');
      return out;
    },
    async readBlob(sha) { const c = bySha.get(sha); if (c == null) throw new Error(`ukendt blob ${sha}`); return c; },
    async commit(files) {
      for (const f of files) {
        const p = join(root, f.path);
        if (f.content == null) { rmSync(p, { force: true }); continue; }
        mkdirSync(dirname(p), { recursive: true });
        writeFileSync(p, f.content);
      }
      return { sha: 'lokal' };
    },
  };
}
