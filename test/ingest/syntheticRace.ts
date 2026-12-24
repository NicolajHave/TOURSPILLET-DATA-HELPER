// Syntetisk løb (Paris-Nice 2026, 60 opdigtede ryttere på 10 hold) til test af
// "Hent helt løb": felterne, som bogmærket afleverer dem.
export const RIDERS = Array.from({ length: 60 }, (_, i) => ({ slug: `falsk-rytter-${String.fromCharCode(97 + Math.floor(i / 26))}${String.fromCharCode(97 + (i % 26))}`, name: `FALSK Rytter ${String.fromCharCode(97 + Math.floor(i / 26))}${String.fromCharCode(97 + (i % 26))}`, team: `Hold ${String.fromCharCode(65 + (i % 10))}` }));

/** Målrækkefølgen på etape n (forskellig pr. etape). */
export const orderOf = (n: number, ttt = false) => ttt ? [...RIDERS].sort((a, b) => a.team.localeCompare(b.team)) : RIDERS.map((_, i) => RIDERS[(i * (n * 2 + 5) + n * 7) % 60]).filter((r, i, a) => a.indexOf(r) === i);
export const gcOf = (n: number) => RIDERS.map((_, i) => RIDERS[(i + n * 3) % 60]);
export const dateOfStage = (n: number) => `2026-03-${String(7 + n).padStart(2, '0')}`;

export function raceStage(n: number, o: { ttt?: boolean } = {}): any {
  const order = orderOf(o.ttt ? 0 : [0, 1, 0, 3][n] ?? n, o.ttt);
  const rows = (shift: number, points: number | null) => Array.from({ length: 12 }, (_, i) => { const r = RIDERS[(i + shift) % 60]; return { rank: i + 1, riderSlug: r.slug, name: r.name, team: r.team, ...(points != null ? { points: (12 - i) * points } : { gapSec: i * 5 }) }; });
  return {
    race: { slug: 'paris-nice', year: 2026 },
    stage: { stageNo: n, date: dateOfStage(n), distanceKm: 150, verticalM: 1000, profileScore: 40, profileScoreFinal: null, discipline: o.ttt ? 'ttt' : 'road', parcoursType: 'flat' },
    results: order.map((r, i) => ({ rank: i + 1, status: 'OK', riderSlug: r.slug, riderName: r.name, team: r.team, gapSec: i < 20 ? 0 : (i - 19) * 7 })),
    gc: gcOf(n).slice(0, 10).map((r, i) => ({ rank: i + 1, name: r.name })), gcSource: `/race/paris-nice/2026/stage-${n}-gc`,
    gcFull: gcOf(n).map((r, i) => ({ rank: i + 1, riderSlug: r.slug, name: r.name, team: r.team, gapSec: i * 4 })),
    classifications: { points: rows(10, n * 5), kom: rows(20, n * 2), youth: rows(30, null) },
    ttt: o.ttt ? Array.from({ length: 10 }, (_, i) => ({ rank: i + 1, team: `Hold ${String.fromCharCode(65 + i)}`, gapSec: i * 9 })) : null,
    combativeSlug: RIDERS[5].slug,
    sourceUrl: `https://www.procyclingstats.com/race/paris-nice/2026/stage-${n}`, capturedAt: '2026-12-24T10:00:00.000Z', diagnose: { notes: [], pages: {}, tables: {} },
  };
}
export const racePayload = (stages: any[]) => ({
  race: { slug: 'paris-nice', year: 2026 },
  overview: { stages: stages.map((s) => ({ stageNo: s.stage.stageNo, date: `${String(7 + s.stage.stageNo).padStart(2, '0')}/03`, distanceKm: 150, parcoursType: 'flat', discipline: s.stage.discipline, verticalM: null, profileScore: null })) },
  startlist: { riders: RIDERS.map((r) => ({ riderSlug: r.slug, name: r.name, team: r.team })) },
  stages, plannedStages: stages.map((s) => s.stage.stageNo), fetchedStages: stages.map((s) => s.stage.stageNo),
});
