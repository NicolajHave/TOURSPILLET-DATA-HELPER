// src/engine/evaluation.ts — post-etape-evaluering (lukker løkken: forudsagt vs
// faktisk). Flyttet 1:1 fra fladen; deles af manuel paste og auto-evaluering.
import type { Row } from './types';
import { nameKey, fuzzyKey, kr } from './names';

/** Rang-transformér (gennemsnit ved ties) og brug klassisk ρ = 1 − 6Σd²/(n(n²−1)).
 *  NB: formlen er kun eksakt uden ties (fladens valg — bevaret). */
export function spearman(a: number[], b: number[]): number | null {
  const rankOf = (arr: number[]) => {
    const idx = arr.map((v, i) => [v, i]).sort((x, y) => x[0] - y[0]);
    const rk = new Array(arr.length);
    for (let i = 0; i < idx.length;) {
      let j = i; while (j + 1 < idx.length && idx[j + 1][0] === idx[i][0]) j++;
      const avg = (i + j) / 2 + 1;
      for (let k = i; k <= j; k++) rk[idx[k][1]] = avg;
      i = j + 1;
    }
    return rk;
  };
  const ra = rankOf(a), rb = rankOf(b), n = a.length;
  if (n < 3) return null;
  let d2 = 0; for (let i = 0; i < n; i++) d2 += (ra[i] - rb[i]) ** 2;
  return 1 - (6 * d2) / (n * (n * n - 1));
}

/** Log-post som fladen gemmer i localStorage (felterne motoren bruger). */
export interface LogEntry {
  candidates?: Array<{ name: string; own?: number; price?: number | null; [k: string]: any }>;
  modelCaptain?: string | null;
  myCaptain?: string;
  myTeam?: string;
  evaluation?: any;
  realized?: any;
  [k: string]: any;
}

// KERNE: given log L + faktiske placeringer (Map nameKey→rang) + udgåede
// (Set nameKey) → beregn ρ/kaptajn-placeringer, gem på L, returnér til render.
export function stageEvalCore(L: LogEntry, actual: Map<string, number>, outNames: Set<string>) {
  const actKeys = [...actual.keys()], outKeys = [...outNames];
  const rankOf = (nm: string) => { const m = fuzzyKey(nameKey(nm), actKeys); return m ? actual.get(m)! : null; };
  const isOut = (nm: string) => !!fuzzyKey(nameKey(nm), outKeys);
  const cands = L.candidates || [];
  const withActual = cands.map((c2, i) => ({ ...c2, modelRank: i + 1, actualRank: rankOf(c2.name), wentOut: isOut(c2.name) }));
  const fin = withActual.filter((c2) => c2.actualRank != null);
  if (fin.length < 5) return null;
  const rho = spearman(fin.map((c2) => c2.modelRank), fin.map((c2) => c2.actualRank as number));
  const t10 = withActual.slice(0, 10).filter((c2) => (c2.actualRank ?? 999) <= 10).length;
  const rankTxt = (n: number | null) => (n == null ? 'DNF/udenfor' : 'plads ' + n);
  const capA = L.modelCaptain ? rankOf(L.modelCaptain) : null;
  const myCapA = L.myCaptain ? rankOf(L.myCaptain) : null;
  let winnerKey: string | null = null; for (const [k, r] of actual) if (r === 1) { winnerKey = k; break; }
  const candKeys = withActual.map((c2) => nameKey(c2.name));
  const wk = winnerKey ? fuzzyKey(winnerKey, candKeys) : null;
  const winRank = wk ? candKeys.indexOf(wk) + 1 : 0;
  const dnfTop15 = withActual.slice(0, 15).filter((c2) => c2.wentOut).map((c2) => c2.name);
  const summary = `ρ=${rho == null ? '–' : rho.toFixed(2)} · model-kaptajn ${rankTxt(capA)}`
    + (L.myCaptain ? ` · min kaptajn ${rankTxt(myCapA)}` : '')
    + ` · top10-hit ${t10}/10` + (winRank ? ` · vinder var model-#${winRank}` : '')
    + (dnfTop15.length ? ` · UDGÅET: ${dnfTop15.join(', ')}` : '');
  L.evaluation = { rho: rho == null ? null : +rho.toFixed(3), matched: fin.length, top10Hit: t10, modelCaptainRank: capA, myCaptainRank: myCapA, winnerModelRank: winRank || null, dnfTop15, evaluatedAt: new Date().toISOString().slice(0, 10) };
  return { summary, withActual, fin };
}

// ---- FACIT: realiseret holdet-værdi (de faktiske point) --------------------
// Prisændringen mellem to holdet-snapshots ER holdet-scoringen. Vi joiner
// næste-dags-snapshot (efter) mod beslutningens priser (før, gemt i loggen —
// eller det aktuelt indlæste snapshot for gamle logs uden pris) og måler:
// realiseret Δ pr. rytter, dit holds samlede vækst (kaptajn tæller dobbelt),
// og — det afgørende — om dit hold slog FELTET (ejerskabs-vægtet gns. = hvad
// den gennemsnitlige manager fik). Det er leverage i rigtige kroner.
// KERNE: given log L + efter-priser (Map nameKey→pris) + før-priser (obj
// nameKey→pris) → realiseret Δ pr. rytter, holdtotal (kaptajn×2), felt-baseline.
// Gemmer L.realized hvis store=true. `field` = sidste fallback for før-pris
// (fladen: det aktuelt beregnede felt, hvis der er ét).
// UKENDT ≠ 0: mangler før- eller efter-prisen for en rytter, er hans Δ
// UKENDT (d = null, known = false) — ikke "ingen ændring". Han tæller ikke med
// i holdtotalen, og realized.unknown lister navnene, så siden kan vise det.
// VINDUE: `win` (fra facitWindow) fortæller hvilke etaper Δ dækker. Mangler
// snapshottet efter N−1, dækker facit for N flere etaper (E8 = E7+E8) — det
// markeres i realized.window/multiStage og i summary, i stedet for stiltiende.
export interface FacitWindow { from: number; to: number; stages: number[]; multiStage: boolean }
export function facitCore(L: LogEntry, afterByKey: Map<string, number>, beforeMap: Record<string, number> | null, store: boolean, field?: Row[] | null, win?: FacitWindow | null) {
  const cands = L.candidates || [];
  const beforeOf = (nm: string) => {
    if (beforeMap) { const v = beforeMap[nameKey(nm)]; if (v != null) return v; }
    const c2 = cands.find((x) => nameKey(x.name) === nameKey(nm)); if (c2 && c2.price != null) return c2.price;
    const f = field && field.find((r) => nameKey(r.name) === nameKey(nm)); return f ? f.price : null;
  };
  const deltaOf = (nm: string) => { const a = afterByKey.get(nameKey(nm)); const b = beforeOf(nm); return (a != null && b != null) ? a - b : null; };
  let wSum = 0, wDen = 0, allSum = 0, allN = 0;
  for (const c2 of cands) { const d = deltaOf(c2.name); if (d == null) continue; allSum += d; allN++; wSum += (c2.own || 0) * d; wDen += (c2.own || 0); }
  const fieldWeighted = wDen > 0 ? wSum / wDen : 0;
  const fieldMean = allN > 0 ? allSum / allN : 0;
  const team = (L.myTeam || '').split(',').map((s) => s.trim()).filter(Boolean);
  const capN = L.myCaptain || '';
  let teamTotal = 0; const teamRows: Array<{ nm: string; d: number | null; known: boolean; isCap: boolean }> = [];
  for (const nm of team) {
    const d = deltaOf(nm); const isCap = nameKey(nm) === nameKey(capN);
    if (d != null) teamTotal += d + (isCap ? d : 0);
    teamRows.push({ nm, d, known: d != null, isCap });
  }
  // kendte efter Δ (faldende), ukendte sidst
  teamRows.sort((a, b) => (b.d ?? -Infinity) - (a.d ?? -Infinity));
  const unknown = teamRows.filter((r) => !r.known).map((r) => r.nm);
  const knownRows = teamRows.filter((r) => r.known);
  const capDelta = deltaOf(capN);
  const modelCapDelta = L.modelCaptain ? deltaOf(L.modelCaptain) : null;
  const teamPer = knownRows.length ? knownRows.reduce((s, r) => s + (r.d as number), 0) / knownRows.length : 0;
  const beatField = teamPer - fieldWeighted;
  const krOr = (d: number | null) => (d == null ? 'ukendt' : kr(d));
  const multi = !!(win && win.multiStage);
  const summary = (multi ? `⚠ DÆKKER ${win!.stages.length} ETAPER (E${win!.stages.join('+E')}): snapshot efter E${win!.to - 1} mangler · ` : '')
    + `REALISERET: mit hold ${kr(teamTotal)} kr (m. kaptajn×2) · pr. rytter ${kr(teamPer)} vs felt(ejer-vægtet) ${kr(fieldWeighted)} → ${beatField >= 0 ? 'SLOG feltet +' : 'under feltet '}${kr(beatField)}/rytter`
    + ` · min kaptajn ${capN} ${krOr(capDelta)}` + (L.modelCaptain ? ` · model-kaptajn ${L.modelCaptain} ${krOr(modelCapDelta)}` : '')
    + (unknown.length ? ` · UKENDT Δ (ingen pris): ${unknown.join(', ')}` : '');
  if (store) {
    L.realized = {
      teamTotal: Math.round(teamTotal), teamPerRider: Math.round(teamPer), fieldWeighted: Math.round(fieldWeighted), fieldMean: Math.round(fieldMean), beatFieldPerRider: Math.round(beatField), myCaptainDelta: capDelta == null ? null : Math.round(capDelta), modelCaptainDelta: modelCapDelta == null ? null : Math.round(modelCapDelta), evaluatedAt: new Date().toISOString().slice(0, 10),
      ...(unknown.length ? { unknown } : {}),
      ...(win ? { window: { from: win.from, to: win.to, stages: win.stages }, multiStage: multi } : {}),
    };
  }
  return { summary, teamRows, fieldWeighted, teamPer, beatField, unknown, window: win ?? null, multiStage: multi };
}

/** Facit-vinduet for etape N: før-snapshot = nærmeste after-M med M < N i
 *  prishistorikken. Bruger snap.facitWindows (buildWeb) når det findes, ellers
 *  samme opslag direkte på priceHistory. null = ingen før-pris. */
export function facitWindow(snap: { priceHistory?: Record<string, Record<string, number>>; facitWindows?: Record<string, FacitWindow> }, N: number): (FacitWindow & { before: Record<string, number> }) | null {
  const PH = snap.priceHistory || {};
  const w = snap.facitWindows && snap.facitWindows[N];
  if (w && PH[w.from]) return { ...w, before: PH[w.from] };
  for (let M = N - 1; M >= 0; M--) if (PH[M]) return { from: M, to: N, stages: Array.from({ length: N - M }, (_, k) => M + 1 + k), multiStage: N - M > 1, before: PH[M] };
  return null;
}
