// scripts/backtest.ts — FAST BACKTEST af fladens motor (no-lookahead).
//
// For hver etape N (standard 1–18):
//   1. build:web --as-of N → bundt UDEN viden om etape ≥ N (morgenen før N)
//   2. motoren (src/engine) køres direkte i node på bundtet, med rutens profil
//      for N — præcis som fladen gør efter "vælg etape → Beregn" (ingen ⚑,
//      ingen trøje-input, finale = boulevard)
//   3. måles mod faktisk etaperesultat (fixtures/pcs) og realiseret
//      prisændring (holdet after-N minus nærmeste tidligere snapshot):
//      Spearman ρ (model-expΔ vs placering og vs Δ), top-10-ramte, vinderens
//      model-rang og kaptajn-kr for (a) modellens kaptajn, (b) den mest ejede
//      rytter, (c) bagklogskab (bedste Δ). Kaptajn-kr tælles kun for etaper
//      med ét-etapes prisvindue (E7/E8 udelades: after-stage-7 mangler).
//
// Metrikkerne er porteret 1:1 fra revisionens reference-scripts
// (artifacts/backtest-reference/: analysisBCD.js, common.js, buildLong.js) —
// inkl. dens Spearman (Pearson på midt-rang) og dens PCS→holdet-navnematcher.
// Resultatet sammenlignes automatisk med reference-tallene.
//
//   npm run backtest                    → tabeller + artifacts/backtest-baseline.json
//   npm run backtest -- --stages 3,5,14 → kun udvalgte etaper (gemmer ikke baseline)
//   npm run backtest -- --keep          → behold as-of-bundterne i artifacts/backtest-work/
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync, mkdirSync, mkdtempSync, rmSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { prepareSnap, computeBoard, decisionRecord, type FormSnapshot } from '../src/engine';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const FIX = join(ROOT, 'fixtures');
const REF = join(ROOT, 'artifacts/backtest-reference');
const args = process.argv.slice(2);
const argVal = (n: string) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : undefined; };
const STAGES = argVal('--stages') ? argVal('--stages')!.split(',').map(Number) : Array.from({ length: 18 }, (_, i) => i + 1);
const KEEP = args.includes('--keep');
const FULL = !argVal('--stages');

// ---------- reference-loader (porteret fra common.js) ----------
function tokensOf(s: string) {
  return s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
    .replace(/[^a-z\s-]/g, ' ').split(/[\s-]+/).filter(Boolean);
}
const nameKey = (s: string) => tokensOf(s).sort().join(' ');
interface SnapRow { personId: number; name: string; key: string; team: string; price: number; own: number; isOut: boolean; }
const snapCache = new Map<number, Map<number, SnapRow> | null>();
function loadSnap(n: number): Map<number, SnapRow> | null {
  if (snapCache.has(n)) return snapCache.get(n)!;
  const file = join(FIX, `holdet/tour-de-france-2026-after-stage-${n}.json`);
  let m: Map<number, SnapRow> | null = null;
  if (existsSync(file)) {
    const raw = readFileSync(file, 'utf8');
    if (raw.trim()) {
      const j = JSON.parse(raw); const P = j._embedded.persons, T = j._embedded.teams;
      m = new Map();
      for (const it of j.items) {
        const p = P[it.personId]; const name = `${p.firstName} ${p.lastName}`.trim();
        m.set(it.personId, { personId: it.personId, name, key: nameKey(name), team: T[it.teamId]?.name || '', price: it.price, own: it.popularity, isOut: it.isOut });
      }
    }
  }
  snapCache.set(n, m);
  return m;
}
const loadStage = (n: number) => JSON.parse(readFileSync(join(FIX, `pcs/tour-de-france-2026-stage-${n}.json`), 'utf8'));
// PCS -> holdet personId matcher (eksakt, subset begge veje, efternavn+initial)
function makeMatcher(snap: Map<number, SnapRow>) {
  const R = [...snap.values()].map((r) => { const t = tokensOf(r.name); return { r, set: new Set(r.key.split(' ')), li: t.length ? t[t.length - 1] + '|' + t[0][0] : '' }; });
  const byKey = new Map(R.map((x) => [x.r.key, x.r]));
  return (name: string): { r: SnapRow; how: string } | null => {
    const k = nameKey(name); if (byKey.has(k)) return { r: byKey.get(k)!, how: 'exact' };
    const t = tokensOf(name), set = new Set(t);
    let c = R.filter((x) => t.every((y) => x.set.has(y))); if (c.length === 1) return { r: c[0].r, how: 'subset' };
    c = R.filter((x) => [...x.set].every((y) => set.has(y))); if (c.length === 1) return { r: c[0].r, how: 'superset' };
    // PCS-navne er "EFTERNAVN Fornavn": prøv første token som efternavn + initial af sidste
    const li2 = t.length ? t[0] + '|' + t[t.length - 1][0] : '';
    c = R.filter((x) => x.li === li2); if (c.length === 1) return { r: c[0].r, how: 'lastinit' };
    return null;
  };
}
// ---------- statistik (som analysisBCD.js) ----------
const sum = (a: number[]) => a.reduce((x, y) => x + y, 0);
const mean = (a: number[]) => (a.length ? sum(a) / a.length : NaN);
const med = (a: number[]) => { const s = [...a].sort((x, y) => x - y); return s.length ? (s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2) : NaN; };
function ranks(a: number[]) { const idx = a.map((v, i) => [v, i]).sort((x, y) => x[0] - y[0]); const r = new Array(a.length); let i = 0; while (i < idx.length) { let j = i; while (j + 1 < idx.length && idx[j + 1][0] === idx[i][0]) j++; for (let k = i; k <= j; k++) r[idx[k][1]] = (i + j) / 2 + 1; i = j + 1; } return r; }
function pearson(x: number[], y: number[]) { const mx = mean(x), my = mean(y); let a = 0, b = 0, c = 0; for (let i = 0; i < x.length; i++) { a += (x[i] - mx) * (y[i] - my); b += (x[i] - mx) ** 2; c += (y[i] - my) ** 2; } return a / Math.sqrt(b * c); }
const spearman = (x: number[], y: number[]) => pearson(ranks(x), ranks(y));
const r3 = (x: number) => +x.toFixed(3);

// ---------- as-of-bundt + motor ----------
const workRoot = KEEP ? join(ROOT, 'artifacts/backtest-work') : mkdtempSync(join(tmpdir(), 'backtest-'));
function decisionAsOf(N: number) {
  const out = join(workRoot, `E${N}`);
  const res = spawnSync(process.execPath, [join(ROOT, 'node_modules/tsx/dist/cli.mjs'), join(ROOT, 'scripts/buildWeb.ts'), '--as-of', String(N), '--out', out], { encoding: 'utf8' });
  if (res.status !== 0) throw new Error(`build:web --as-of ${N} fejlede:\n${res.stdout}\n${res.stderr}`);
  const snap = prepareSnap(JSON.parse(readFileSync(join(out, 'data/form-snapshot.json'), 'utf8')) as FormSnapshot);
  const raw = JSON.parse(readFileSync(join(out, 'data/holdet-snapshot.json'), 'utf8'));
  const st = (snap.route || []).find((s) => s.stageNo === N);
  if (!st) throw new Error(`E${N} findes ikke i ruten`);
  const board = computeBoard(snap, raw, { profile: st.profile, finale: 'boulevard', excluded: new Set(), jerseys: () => ({}) });
  return { snap, holdetFile: snap.holdetSnapshotFile as string, buildLog: res.stdout, ...decisionRecord(board) };
}

// ---------- kør ----------
const byStage: any[] = [], captains: any[] = [];
for (const N of STAGES) {
  const t0 = Date.now();
  const d = decisionAsOf(N);
  const st = loadStage(N);
  // "før"-snapshot = nærmeste tidligere (= det bundtede holdet-snapshot)
  let M = N - 1; while (M >= 0 && !loadSnap(M)) M--;
  const pre = loadSnap(M)!;
  const post = loadSnap(N);
  const span = post ? N - M : null; // antal etaper prisvinduet dækker
  const singleWin = span === 1;
  const byName = new Map([...pre.values()].map((r) => [r.name, r]));
  const match = makeMatcher(pre);
  const actRank = new Map<number, number>(); let nFin = 0;
  for (const r of st.results) { const m = match(r.riderName); if (!m) continue; if (r.rank != null) { actRank.set(m.r.personId, r.rank); nFin++; } }
  const lastPlace = nFin + 1;
  // realiseret Δ = pris efter N − pris i før-snapshottet (pr. personId)
  const dByPid = new Map<number, number>();
  if (post) for (const [id, a] of pre) { const b = post.get(id); if (b) dByPid.set(id, b.price - a.price); }
  const cands = d.candidates.map((c) => { const p = byName.get(c.name); return { ...c, pid: p ? p.personId : null }; }).filter((c) => c.pid != null) as Array<(typeof d.candidates)[number] & { pid: number }>;
  const inRace = cands.filter((c) => actRank.has(c.pid) || st.results.some((r: any) => { const m = match(r.riderName); return m && m.r.personId === c.pid; }));
  const evs = inRace.map((c) => c.ev);
  const actual = inRace.map((c) => (actRank.has(c.pid) ? actRank.get(c.pid)! : lastPlace));
  const rhoRank = spearman(evs, actual.map((x) => -x));
  const byEv = [...inRace].sort((a, b) => b.ev - a.ev);
  const modelRank = new Map(byEv.map((c, i) => [c.pid, i + 1]));
  const actTop10 = new Set(inRace.filter((c) => (actRank.get(c.pid) ?? Infinity) <= 10).map((c) => c.pid));
  const top10hit = byEv.slice(0, 10).filter((c) => actTop10.has(c.pid)).length;
  const winner = inRace.find((c) => actRank.get(c.pid) === 1);
  const cap = inRace.find((c) => c.name === d.modelCaptain) || cands.find((c) => c.name === d.modelCaptain);
  let rhoDelta: number | null = null, top10hitDelta: number | null = null, capDelta: number | null = null;
  if (singleWin) {
    const withD = inRace.filter((c) => dByPid.has(c.pid));
    rhoDelta = spearman(withD.map((c) => c.ev), withD.map((c) => dByPid.get(c.pid)!));
    const dTop = new Set([...withD].sort((a, b) => dByPid.get(b.pid)! - dByPid.get(a.pid)!).slice(0, 10).map((c) => c.pid));
    top10hitDelta = byEv.slice(0, 10).filter((c) => dTop.has(c.pid)).length;
    capDelta = cap ? dByPid.get(cap.pid) ?? null : null;
  }
  const row = {
    N, profil: d.profile, n: inRace.length, rhoRank: r3(rhoRank), rhoDelta: rhoDelta == null ? null : r3(rhoDelta),
    top10hit, top10hitDelta, randTop10: +(100 / inRace.length).toFixed(2),
    winner: winner ? winner.name : null, winnerModelRank: winner ? modelRank.get(winner.pid)! : null,
    captain: d.modelCaptain, captainEv: cap ? cap.ev : null, captainPlace: cap ? (actRank.get(cap.pid) ?? 'DNF/abs') : null, captainDelta: capDelta,
    snapshotUsed: `after-${M}`, priceWindow: span == null ? null : `after-${M}→after-${N}`, asOf: d.snap.generatedAt,
  };
  byStage.push(row);
  if (singleWin) {
    const pool = inRace.filter((c) => dByPid.has(c.pid));
    const chalk = [...pool].sort((a, b) => b.own - a.own)[0];
    const best = [...pool].sort((a, b) => dByPid.get(b.pid)! - dByPid.get(a.pid)!)[0];
    captains.push({
      N, profil: d.profile,
      model: cap!.name, modelKr: dByPid.get(cap!.pid)!,
      chalk: chalk.name, chalkOwn: r3(chalk.own), chalkKr: dByPid.get(chalk.pid)!,
      best: best.name, bestKr: dByPid.get(best.pid)!,
    });
  }
  console.log(`E${N} ${d.profile} as-of ${d.snap.generatedAt} (${d.holdetFile}) kaptajn=${d.modelCaptain} ρ=${row.rhoRank} · ${((Date.now() - t0) / 1000).toFixed(1)}s`);
}
if (!KEEP) rmSync(workRoot, { recursive: true, force: true });

// ---------- tabeller ----------
console.log('\n=== Pr. etape ===');
console.table(byStage.map(({ snapshotUsed, priceWindow, asOf, ...x }) => x));
const groups = new Map<string, any[]>();
for (const r of byStage) { if (!groups.has(r.profil)) groups.set(r.profil, []); groups.get(r.profil)!.push(r); }
const profRow = (profil: string, a: any[]) => ({
  profil, etaper: a.length, rhoRank: r3(mean(a.map((r) => r.rhoRank))),
  rhoDelta: r3(mean(a.filter((r) => r.rhoDelta != null).map((r) => r.rhoDelta))),
  top10hit: +mean(a.map((r) => r.top10hit)).toFixed(2),
  top10hitDelta: +mean(a.filter((r) => r.top10hitDelta != null).map((r) => r.top10hitDelta)).toFixed(2),
  medWinnerRank: med(a.filter((r) => r.winnerModelRank != null).map((r) => r.winnerModelRank)),
  capDeltaSum: sum(a.filter((r) => r.captainDelta != null).map((r) => r.captainDelta)),
});
const byProfile = [...groups.entries()].map(([p, a]) => profRow(p, a));
byProfile.push(profRow('ALLE', byStage));
console.log('\n=== Pr. profil ===');
console.table(byProfile);
console.log('\n=== Kaptajn-kontrafaktisk (kr, ét-etapes prisvinduer) ===');
console.table(captains);
const capTot = { n: captains.length, model: sum(captains.map((r) => r.modelKr)), chalk: sum(captains.map((r) => r.chalkKr)), hindsight: sum(captains.map((r) => r.bestKr)) };
const capByProfile: Record<string, { n: number; model: number; chalk: number; hindsight: number }> = {};
for (const r of captains) { const o = capByProfile[r.profil] ||= { n: 0, model: 0, chalk: 0, hindsight: 0 }; o.n++; o.model += r.modelKr; o.chalk += r.chalkKr; o.hindsight += r.bestKr; }
console.table(capByProfile);
const omitted = byStage.filter((r) => !captains.some((c) => c.N === r.N)).map((r) => `E${r.N}`);
console.log(`Kaptajn-sum over ${capTot.n} etaper${omitted.length ? ` (udeladt: ${omitted.join(', ')} — intet ét-etapes prisvindue)` : ''}: model ${capTot.model.toLocaleString('da-DK')} · mest ejede ${capTot.chalk.toLocaleString('da-DK')} · bagklogskab ${capTot.hindsight.toLocaleString('da-DK')}`);

// ---------- sammenligning med revisionens reference ----------
const refDiffs: string[] = [];
if (existsSync(join(REF, 'B_backtest_by_stage.csv'))) {
  const lines = readFileSync(join(REF, 'B_backtest_by_stage.csv'), 'utf8').trim().split('\n');
  const head = lines[0].split(',');
  const refRows = lines.slice(1).map((l) => { const v = l.match(/("[^"]*"|[^,]*)(,|$)/g)!.map((x) => x.replace(/,$/, '').replace(/^"|"$/g, '')); return Object.fromEntries(head.map((h, i) => [h, v[i]])); });
  for (const r of byStage) {
    const ref = refRows.find((x) => +x.N === r.N); if (!ref) continue;
    for (const k of ['profil', 'n', 'rhoRank', 'rhoDelta', 'top10hit', 'top10hitDelta', 'winner', 'winnerModelRank', 'captain', 'captainEv', 'captainPlace', 'captainDelta']) {
      const mine = r[k] == null ? '' : String(r[k]);
      if (mine !== ref[k]) refDiffs.push(`E${r.N}.${k}: backtest ${mine} ≠ reference ${ref[k]}`);
    }
  }
  if (FULL && existsSync(join(REF, 'C_captain_totals.json'))) {
    const rt = JSON.parse(readFileSync(join(REF, 'C_captain_totals.json'), 'utf8')).capTot;
    for (const [k, rk] of [['n', 'n'], ['model', 'model'], ['chalk', 'chalk'], ['hindsight', 'hindsight']] as const) {
      if ((capTot as any)[k] !== rt[rk]) refDiffs.push(`kaptajn-sum ${k}: backtest ${(capTot as any)[k]} ≠ reference ${rt[rk]}`);
    }
  }
  console.log(refDiffs.length ? `\nREFERENCE: ${refDiffs.length} afvigelser\n  ${refDiffs.join('\n  ')}` : '\nREFERENCE: alle sammenlignede felter identiske med artifacts/backtest-reference/ ✓');
}

if (FULL) {
  const file = join(ROOT, 'artifacts/backtest-baseline.json');
  mkdirSync(join(ROOT, 'artifacts'), { recursive: true });
  writeFileSync(file, JSON.stringify({
    description: 'Bølge-1-baseline: fladens motor (src/engine) kørt no-lookahead pr. etape (build:web --as-of N). Kaptajn-kr = realiseret prisændring for ét-etapes vinduer.',
    stages: STAGES, byStage, byProfile, captains, captainTotals: capTot, captainByProfile: capByProfile, referenceDiffs: refDiffs,
  }, null, 1) + '\n');
  console.log(`\nbaseline gemt: ${file}`);
}
