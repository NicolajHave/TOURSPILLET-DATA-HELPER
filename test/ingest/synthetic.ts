// test/ingest/synthetic.ts — syntetiske "aftenens data" bygget af repoets
// fixtures (Touren efter etape 18): et nyt holdet-snapshot med ændrede priser og
// et etaperesultat for etape 19, der består valideringen.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

export function holdetAfter19(root: string): any {
  const j = JSON.parse(readFileSync(join(root, 'fixtures/holdet/tour-de-france-2026-after-stage-18.json'), 'utf8'));
  // priserne flytter sig (deterministisk): hver 3. rytter +50k, hver 5. −20k
  j.items = j.items.map((it: any, i: number) => ({ ...it, price: it.price + (i % 3 === 0 ? 50_000 : 0) - (i % 5 === 0 ? 20_000 : 0) }));
  return j;
}

/** Etape 19: E18's finishere i omvendt rækkefølge (så top-10 hverken er en kopi eller GC). */
export function stage19(root: string, opts: { winnerName?: string } = {}): any {
  const e18 = JSON.parse(readFileSync(join(root, 'fixtures/pcs/tour-de-france-2026-stage-18.json'), 'utf8'));
  const fin = e18.results.filter((r: any) => r.rank != null).reverse();
  const results = fin.map((r: any, i: number) => ({ ...r, rank: i + 1, status: 'OK' }));
  if (opts.winnerName) results[0] = { ...results[0], riderName: opts.winnerName };
  return {
    race: { slug: 'tour-de-france', year: 2026 },
    stage: { stageNo: 19, distanceKm: 127.9, verticalM: 3572, profileScore: 357, profileScoreFinal: null },
    results,
    gc: e18.gc,
    gcSource: '/race/tour-de-france/2026/stage-19-gc',
    sourceUrl: 'https://www.procyclingstats.com/race/tour-de-france/2026/stage-19',
    capturedAt: '2026-07-24T18:00:00.000Z',
  };
}
