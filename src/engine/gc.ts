// src/engine/gc.ts — GC-kanalen + trøjer (flyttet 1:1 fra fladen).
// SYNLIG men IKKE i expΔ/leverage på normale etaper.
// OFFICIELLE regler (docs/RULES.md): sammenlagt placering betaler HVER etape —
// GC 1-10 → 100k/90k/…/10k, + 25k/dag for førertrøjen. Det er den største
// kanal over 21 dage (fx GC1 = 125k/dag ≈ 2,6M over touren). Beløbene er nu
// eksakte; USIKKERHEDEN ligger i P(GC-plads) (model). Derfor stadig egen
// kolonne som tie-breaker, ikke blandet ind i det kalibrerede expΔ.
// gcStrength = form + β·(0.7·fit_mountain + 0.3·fit_itt); P(plads) via PL-MC.
import type { EngineContext, Row } from './types';
import { MC, mulberry32, gammaFor } from './context';
import { GC_DAILY, YELLOW, JERSEY_KR } from './rules';
import { nameKey, fuzzyKey, warnFuzzy } from './names';

export function gcProbs(ctx: EngineContext): Map<Row, number> {
  if (ctx.gcCache) return ctx.gcCache;
  const rows = ctx.field, beta = ctx.snap.evBeta, n = rows.length;
  const g = gammaFor(ctx, 'mountain'); // GC er favorit-domineret som bjerg
  const w = rows.map((r) => {
    const gcFit = r.fitObj ? 0.7 * (r.fitObj.mountain || 0) + 0.3 * (r.fitObj.itt || 0) : 0;
    return Math.pow(Math.max(0, r.form + beta * gcFit), g);
  });
  const SAMPLES = 2000, TOP = Math.min(10, n);
  const sum = new Array(n).fill(0);
  const rng = mulberry32(MC.seed + 1);
  const placed = new Array(n);
  for (let t = 0; t < SAMPLES; t++) {
    placed.fill(false);
    let total = 0; for (let k = 0; k < n; k++) total += w[k];
    for (let pos = 1; pos <= TOP; pos++) {
      let r = rng() * total, chosen = -1;
      for (let k = 0; k < n; k++) { if (placed[k]) continue; r -= w[k]; if (r <= 0) { chosen = k; break; } }
      if (chosen < 0) for (let k = 0; k < n; k++) if (!placed[k]) { chosen = k; break; }
      placed[chosen] = true; total -= w[chosen];
      sum[chosen] += GC_DAILY[pos - 1] + (pos === 1 ? YELLOW : 0);
    }
  }
  ctx.gcCache = new Map();
  rows.forEach((r, i) => ctx.gcCache!.set(r, sum[i] / SAMPLES));
  return ctx.gcCache;
}

// ÆGTE GC-stilling (snippet v6 → buildWeb → snap.actualGc): når den findes, er
// GC-kanalen deterministisk (dagens faktiske top-10 betaler tabellen) i stedet
// for modellens PL-sandsynligheder. Ryttere uden for top-10 → 0.
export function gcActualMap(ctx: EngineContext): Map<Row, number> | null {
  if (ctx.gcActual !== undefined) return ctx.gcActual;
  if (!ctx.snap.actualGc || !ctx.snap.actualGc.length) { ctx.gcActual = null; return null; }
  const map = new Map<Row, number>();
  ctx.gcActual = map;
  for (const g of ctx.snap.actualGc) {
    if (!g.rank || g.rank > 10) continue;
    const row = gcRowFor(ctx, g);
    if (row) map.set(row, GC_DAILY[g.rank - 1] + (g.rank === 1 ? YELLOW : 0));
  }
  return map;
}

/** GC-plads → felt-række. Koblingstabellen først (personId, sat af buildWeb),
 *  så eksakt navnenøgle, og til sidst den fælles fuzzy-navnematch (fuzzyKey:
 *  delmængde begge veje + initial-match, kræver ENTYDIGT hit) med advarsel.
 *  Den gamle rene token-delmængde ramte ikke "Pidcock Tom" ↔ "Thomas Pidcock"
 *  (nr. 8 samlet fik 0 kr i GC-dagspenge). */
export function gcRowFor(ctx: EngineContext, g: { name: string; personId?: number | null; key?: string | null }): Row | null {
  // kendt personId: kun den rytter (er han ikke i feltet, er der intet match — ingen navne-gæt)
  if (g.personId != null) return ctx.field.find((x) => x.personId === g.personId) ?? null;
  const keys = ctx.field.map((r) => nameKey(r.name));
  const k = g.key ?? nameKey(g.name);
  const exact = keys.indexOf(k);
  if (exact >= 0) return ctx.field[exact];
  const fk = fuzzyKey(nameKey(g.name), keys);
  if (!fk) return null;
  const row = ctx.field[keys.indexOf(fk)];
  warnFuzzy(ctx.snap, `gcActualMap: GC-navn "${g.name}" → "${row.name}" via fuzzy-navnematch (ikke koblet på personId)`);
  return row;
}

// Trøje-indkomst (officielt: point 25k · bjerg 25k · ungdom 15k pr. dag; gul
// er i GC-kanalen). Manuel fundamental-input — bærerne kommer fra ctx.jerseys().
export function jerseyKr(ctx: EngineContext, name: string): number {
  const j = ctx.jerseys(); let s = 0;
  if (j.green === name) s += JERSEY_KR.green;
  if (j.polka === name) s += JERSEY_KR.polka;
  if (j.white === name) s += JERSEY_KR.white;
  return s;
}

export const gcDayOf = (ctx: EngineContext, r: Row): number =>
  (jerseyKr(ctx, r.name)) + ((() => { const a = gcActualMap(ctx); return a ? (a.get(r) || 0) : (gcProbs(ctx).get(r) || 0); })());
