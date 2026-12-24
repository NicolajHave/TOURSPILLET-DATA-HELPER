const C = require('./common');
const long = require('./out/long.json');
const D = '/tmp/claude-0/s/421864840801/scratchpad/quant/out/B_decisions';
const sum = (a) => a.reduce((x, y) => x + y, 0);
const mean = (a) => (a.length ? sum(a) / a.length : NaN);
const med = (a) => { const s = [...a].sort((x, y) => x - y); return s.length ? (s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2) : NaN; };
function ranks(a) { const idx = a.map((v, i) => [v, i]).sort((x, y) => x[0] - y[0]); const r = new Array(a.length); let i = 0; while (i < idx.length) { let j = i; while (j + 1 < idx.length && idx[j + 1][0] === idx[i][0]) j++; for (let k = i; k <= j; k++) r[idx[k][1]] = (i + j) / 2 + 1; i = j + 1; } return r; }
function pearson(x, y) { const mx = mean(x), my = mean(y); let a = 0, b = 0, c = 0; for (let i = 0; i < x.length; i++) { a += (x[i] - mx) * (y[i] - my); b += (x[i] - mx) ** 2; c += (y[i] - my) ** 2; } return a / Math.sqrt(b * c); }
const spearman = (x, y) => pearson(ranks(x), ranks(y));
const k = (n) => Math.round(n / 1000);

const Brows = [], Crows = [], Drows = [], capRows = [];
const levPool = [];
for (let N = 1; N <= 18; N++) {
  const d = JSON.parse(C.fs.readFileSync(`${D}/E${N}.json`, 'utf8'));
  const st = C.loadStage(N);
  const pre = C.loadSnap(N === 8 ? 6 : N - 1);
  const byName = new Map([...pre.values()].map((r) => [r.name, r]));
  const match = C.makeMatcher(pre);
  const actRank = new Map(); let nFin = 0;
  for (const r of st.results) { const m = match(r.riderName); if (!m) continue; if (r.rank != null) { actRank.set(m.r.personId, r.rank); nFin++; } }
  const lastPlace = nFin + 1;
  const singleWin = N !== 7 && N !== 8;
  const winRows = long.filter((r) => r.N === N && r.nStages === 1);
  const dByPid = new Map(winRows.map((r) => [r.personId, r.real]));
  const cands = d.candidates.map((c) => { const p = byName.get(c.name); return { ...c, pid: p ? p.personId : null }; }).filter((c) => c.pid != null);
  const inRace = cands.filter((c) => actRank.has(c.pid) || st.results.some((r) => { const m = match(r.riderName); return m && m.r.personId === c.pid; }));
  const evs = inRace.map((c) => c.ev);
  const actual = inRace.map((c) => (actRank.has(c.pid) ? actRank.get(c.pid) : lastPlace));
  const rhoRank = spearman(evs, actual.map((x) => -x));
  const byEv = [...inRace].sort((a, b) => b.ev - a.ev);
  const modelRank = new Map(byEv.map((c, i) => [c.pid, i + 1]));
  const actTop10 = new Set(inRace.filter((c) => actRank.get(c.pid) <= 10).map((c) => c.pid));
  const top10hit = byEv.slice(0, 10).filter((c) => actTop10.has(c.pid)).length;
  const winner = inRace.find((c) => actRank.get(c.pid) === 1);
  const cap = inRace.find((c) => c.name === d.modelCaptain) || cands.find((c) => c.name === d.modelCaptain);
  let rhoDelta = null, top10hitDelta = null, capDelta = null;
  if (singleWin) {
    const withD = inRace.filter((c) => dByPid.has(c.pid));
    rhoDelta = spearman(withD.map((c) => c.ev), withD.map((c) => dByPid.get(c.pid)));
    const dTop = new Set([...withD].sort((a, b) => dByPid.get(b.pid) - dByPid.get(a.pid)).slice(0, 10).map((c) => c.pid));
    top10hitDelta = byEv.slice(0, 10).filter((c) => dTop.has(c.pid)).length;
    capDelta = cap ? dByPid.get(cap.pid) : null;
  }
  // random baseline for top-10 hit: E = 10*10/n
  Brows.push({ N, profil: d.profile, n: inRace.length, rhoRank: +rhoRank.toFixed(3), rhoDelta: rhoDelta == null ? '' : +rhoDelta.toFixed(3), top10hit, top10hitDelta: top10hitDelta ?? '', randTop10: +(100 / inRace.length).toFixed(2), winner: winner ? winner.name : '?', winnerModelRank: winner ? modelRank.get(winner.pid) : '', captain: d.modelCaptain, captainEv: cap ? cap.ev : '', captainPlace: cap ? (actRank.get(cap.pid) ?? 'DNF/abs') : '', captainDelta: capDelta ?? '', snapshotUsed: N === 8 ? 'after-6' : `after-${N - 1}` });

  if (!singleWin) continue;
  // ---- C: hvor lå kronerne (alle ryttere i vinduet, inkl. dem modellen ikke så)
  const all = winRows.filter((r) => !r.outBefore);
  const sorted = [...all].sort((a, b) => b.real - a.real);
  const pos = sum(all.map((r) => Math.max(0, r.real)));
  const top5 = sorted.slice(0, 5);
  Crows.push({ N, profil: d.profile, sumPos: pos, top5share: +(sum(top5.map((r) => r.real)) / pos).toFixed(3), top5: top5.map((r) => `${r.name} ${k(r.real)}k (own ${(r.ownBefore * 100).toFixed(0)}%, modelrang ${modelRank.get(r.personId) ?? '-'})`).join(' ; ') });
  // kaptajn-kontrafaktisk
  const pool = inRace.filter((c) => dByPid.has(c.pid));
  const chalk = [...pool].sort((a, b) => b.own - a.own)[0];
  const best = [...pool].sort((a, b) => dByPid.get(b.pid) - dByPid.get(a.pid))[0];
  const levCap = [...pool].filter((c) => c.ev > 0).sort((a, b) => b.ev * (1 - b.own) - a.ev * (1 - a.own))[0] || cap;
  const levCapAll = [...pool].sort((a, b) => b.lev - a.lev)[0];
  // GC-inkl. kaptajn: ev + gcDay (fladen viser gcDay separat — "tie-breaker")
  const evGc = [...pool].sort((a, b) => (b.ev + b.gcDay) - (a.ev + a.gcDay))[0];
  capRows.push({ N, profil: d.profile, model: cap.name, modelKr: dByPid.get(cap.pid), chalk: chalk.name, chalkOwn: +chalk.own.toFixed(3), chalkKr: dByPid.get(chalk.pid), evGc: evGc.name, evGcKr: dByPid.get(evGc.pid), levCap: levCap.name, levCapKr: dByPid.get(levCap.pid), levCapOwn: +levCap.own.toFixed(3), best: best.name, bestKr: dByPid.get(best.pid) });
  // ---- D: leverage — blandt ev>0: spearman(own, Δ) og spearman(own, Δ − ev)
  const posEv = pool.filter((c) => c.ev > 0);
  if (posEv.length >= 8) {
    const rOwnD = spearman(posEv.map((c) => c.own), posEv.map((c) => dByPid.get(c.pid)));
    const rOwnRes = spearman(posEv.map((c) => c.own), posEv.map((c) => dByPid.get(c.pid) - c.ev));
    Drows.push({ N, profil: d.profile, nPosEv: posEv.length, rho_own_delta: +rOwnD.toFixed(3), rho_own_residual: +rOwnRes.toFixed(3) });
    for (const c of posEv) levPool.push({ N, own: c.own, ev: c.ev, delta: dByPid.get(c.pid) });
  }
}
console.table(Brows.map(({ snapshotUsed, ...x }) => x));
// gennemsnit pr profil
const byP = {};
for (const r of Brows) (byP[r.profil] = byP[r.profil] || []).push(r);
const Bprof = Object.entries(byP).map(([p, a]) => ({ profil: p, etaper: a.length, rhoRank: +mean(a.map((r) => r.rhoRank)).toFixed(3), rhoDelta: +mean(a.filter((r) => r.rhoDelta !== '').map((r) => r.rhoDelta)).toFixed(3), top10hit: +mean(a.map((r) => r.top10hit)).toFixed(2), top10hitDelta: +mean(a.filter((r) => r.top10hitDelta !== '').map((r) => r.top10hitDelta)).toFixed(2), medWinnerRank: med(a.map((r) => r.winnerModelRank)), capDeltaSum: sum(a.filter((r) => r.captainDelta !== '').map((r) => r.captainDelta)) }));
Bprof.push({ profil: 'ALLE', etaper: Brows.length, rhoRank: +mean(Brows.map((r) => r.rhoRank)).toFixed(3), rhoDelta: +mean(Brows.filter((r) => r.rhoDelta !== '').map((r) => r.rhoDelta)).toFixed(3), top10hit: +mean(Brows.map((r) => r.top10hit)).toFixed(2), top10hitDelta: +mean(Brows.filter((r) => r.top10hitDelta !== '').map((r) => r.top10hitDelta)).toFixed(2), medWinnerRank: med(Brows.map((r) => r.winnerModelRank)), capDeltaSum: sum(Brows.filter((r) => r.captainDelta !== '').map((r) => r.captainDelta)) });
console.table(Bprof);
console.table(Crows.map(({ top5, ...x }) => x));
Crows.forEach((r) => console.log('E' + r.N, r.top5));
console.table(capRows);
const tot = (f) => sum(capRows.map((r) => r[f]));
const capTot = { n: capRows.length, model: tot('modelKr'), chalk: tot('chalkKr'), evPlusGc: tot('evGcKr'), levEvFloor0: tot('levCapKr'), hindsight: tot('bestKr') };
console.log('Kaptajn-sum (16 enkelt-etape-vinduer, E7+E8 udeladt):', capTot);
// pr profil
const capByP = {};
for (const r of capRows) { const o = capByP[r.profil] = capByP[r.profil] || { n: 0, model: 0, chalk: 0, evGc: 0, lev: 0, best: 0 }; o.n++; o.model += r.modelKr; o.chalk += r.chalkKr; o.evGc += r.evGcKr; o.lev += r.levCapKr; o.best += r.bestKr; }
console.table(capByP);
console.table(Drows);
const pooled = spearman(levPool.map((x) => x.own), levPool.map((x) => x.delta));
const pooledRes = spearman(levPool.map((x) => x.own), levPool.map((x) => x.delta - x.ev));
console.log('D pooled n=', levPool.length, 'rho(own,Δ)=', pooled.toFixed(3), 'rho(own,Δ−ev)=', pooledRes.toFixed(3));
// bootstrap over etaper for lev vs ev kaptajn-difference
const diffs = capRows.map((r) => r.levCapKr - r.modelKr);
let rng = 1; const rnd = () => { rng = (rng * 16807) % 2147483647; return rng / 2147483647; };
const boots = []; for (let b = 0; b < 5000; b++) { let s = 0; for (let i = 0; i < diffs.length; i++) s += diffs[Math.floor(rnd() * diffs.length)]; boots.push(s); }
boots.sort((a, b) => a - b);
console.log('lev−ev kaptajn diff sum', sum(diffs), 'bootstrap 90% CI', boots[250], boots[4750], 'etaper lev bedre/ens/værre', diffs.filter((x) => x > 0).length, diffs.filter((x) => x === 0).length, diffs.filter((x) => x < 0).length);
const evgcD = capRows.map((r) => r.evGcKr - r.modelKr);
console.log('ev+gc − ev diff sum', sum(evgcD), 'bedre/ens/værre', evgcD.filter((x) => x > 0).length, evgcD.filter((x) => x === 0).length, evgcD.filter((x) => x < 0).length);
const csv = (rows) => [Object.keys(rows[0]).join(','), ...rows.map((r) => Object.values(r).map((v) => (typeof v === 'string' ? JSON.stringify(v) : v)).join(','))].join('\n');
C.fs.writeFileSync(C.OUT + '/B_backtest_by_stage.csv', csv(Brows));
C.fs.writeFileSync(C.OUT + '/B_backtest_by_profile.csv', csv(Bprof));
C.fs.writeFileSync(C.OUT + '/C_top5_concentration.csv', csv(Crows));
C.fs.writeFileSync(C.OUT + '/C_captain_counterfactual.csv', csv(capRows));
C.fs.writeFileSync(C.OUT + '/C_captain_totals.json', JSON.stringify({ capTot, capByP }, null, 1));
C.fs.writeFileSync(C.OUT + '/D_leverage_by_stage.csv', csv(Drows));
C.fs.writeFileSync(C.OUT + '/D_leverage_pool.csv', csv(levPool));
