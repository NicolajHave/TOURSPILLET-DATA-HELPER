// Bygger lang tabel: vindue (snapshot M -> N) x rytter med realiseret Δpris,
// faktisk placering pr. etape i vinduet og motor-komponenter (officielle konstanter
// kopieret 1:1 fra public/index.html).
const C = require('./common');
const PAY_STAGE = [200000, 150000, 130000, 120000, 110000, 100000, 95000, 90000, 85000, 80000, 70000, 55000, 40000, 30000, 15000];
const PTS_FINISH = {
  sprint: [50, 30, 20, 18, 16, 14, 12, 10, 8, 7, 6, 5, 4, 3, 2],
  punch: [30, 25, 22, 19, 17, 15, 13, 11, 9, 7, 6, 5, 4, 3, 2],
  punch_steep: [30, 25, 22, 19, 17, 15, 13, 11, 9, 7, 6, 5, 4, 3, 2],
  mountain: [20, 17, 15, 13, 11, 10, 9, 8, 7, 6, 5, 4, 3, 2, 1],
  break: [20, 17, 15, 13, 11, 10, 9, 8, 7, 6, 5, 4, 3, 2, 1],
  itt: [20, 17, 15, 13, 11, 10, 9, 8, 7, 6, 5, 4, 3, 2, 1],
};
const KOM_MTN = [150000, 45000, 24000];
const FIELD_VALUE = { sprint: 0, punch: -15000, punch_steep: -30000, mountain: -60000, break: -35000, itt: -12000, ttt: 0 };
const PAY_TEAM = [60000, 30000, 20000];
const PAY_TTT = [200000, 150000, 100000, 50000, 25000];
const GC_DAILY = [100000, 90000, 80000, 70000, 60000, 50000, 40000, 30000, 20000, 10000];
const YELLOW = 25000;
const TRUSTED_GC = new Set([14, 17, 18]); // E8-gc = pointstilling (afvist af buildWeb); øvrige mangler

const snaps = new Map(C.SNAPS.map((n) => [n, C.loadSnap(n)]));
const unmatched = {};
const rows = [];
for (let i = 1; i < C.SNAPS.length; i++) {
  const M = C.SNAPS[i - 1], N = C.SNAPS[i];
  const pre = snaps.get(M), post = snaps.get(N);
  const match = C.makeMatcher(pre);
  const per = new Map(); // personId -> {stages:[...]}
  for (const id of pre.keys()) per.set(id, { stages: [] });
  for (let s = M + 1; s <= N; s++) {
    const st = C.loadStage(s); const prof = C.ROUTE[s];
    const winnerTeamPcs = st.results[0]?.team;
    // TTT: holdorden = første forekomst
    const tttOrder = [];
    if (prof === 'ttt') for (const r of st.results) if (r.team && !tttOrder.includes(r.team)) tttOrder.push(r.team);
    // gc
    const gcMap = new Map();
    if (TRUSTED_GC.has(s) && Array.isArray(st.gc)) for (const g of st.gc) { const m = match(g.name); if (m) gcMap.set(m.r.personId, g.rank); }
    const seen = new Set();
    let winnerHoldetTeam = null;
    for (const r of st.results) {
      const m = match(r.riderName || r.riderSlug.replace(/-/g, ' '));
      if (!m) { (unmatched[s] = unmatched[s] || []).push(r.riderName); continue; }
      if (r.rank === 1) winnerHoldetTeam = m.r.team;
      seen.add(m.r.personId);
      const rec = { stage: s, profile: prof, rank: r.rank, status: r.status, pcsTeam: r.team, how: m.how };
      if (prof === 'ttt') {
        const tr = tttOrder.indexOf(r.team) + 1; rec.tttRank = tr;
        rec.place = tr >= 1 && tr <= 5 ? PAY_TTT[tr - 1] : 0; rec.pts = 0; rec.kom = 0; rec.field = 0;
      } else if (r.rank != null) {
        const k = r.rank;
        rec.place = k <= 15 ? PAY_STAGE[k - 1] : 0;
        rec.pts = k <= 15 ? 3000 * ((PTS_FINISH[prof] || PTS_FINISH.break)[k - 1] || 0) : 0;
        rec.kom = prof === 'mountain' && k <= 3 ? KOM_MTN[k - 1] : 0;
        rec.field = k > 15 ? (FIELD_VALUE[prof] ?? 0) : 0;
      } else {
        rec.place = 0; rec.pts = 0; rec.kom = 0; rec.field = 0;
        rec.out = r.status === 'DNS' ? -100000 : -50000; // DNF/OTL/DSQ -50k
      }
      const g = gcMap.get(m.r.personId);
      rec.gc = g && g <= 10 ? GC_DAILY[g - 1] + (g === 1 ? YELLOW : 0) : 0;
      rec.gcKnown = TRUSTED_GC.has(s);
      rec.gcRank = g || null;
      per.get(m.r.personId) && per.get(m.r.personId).stages.push(rec);
    }
    // holdbonus-proxies (holdet-hold via matchede ryttere, ikke PCS' team-felt):
    // P1 = kun vinderens hold 60k (motorens EV-antagelse)
    // P2 = hold for de 3 første DISTINKTE hold i etape-rækkefølgen 60/30/20k
    // P3 = holdklassement-proxy: sum af holdets 3 bedste placeringer (lavest vinder) 60/30/20k
    const teamOf = new Map(); const ranksByTeam = new Map(); const order = [];
    for (const [id, v] of per) { const rec = v.stages.find((x) => x.stage === s && !x.absent); if (!rec || rec.rank == null) continue; const t = pre.get(id).team; order.push([rec.rank, t]); if (!ranksByTeam.has(t)) ranksByTeam.set(t, []); ranksByTeam.get(t).push(rec.rank); }
    order.sort((a, b) => a[0] - b[0]);
    const p2 = []; for (const [, t] of order) { if (!p2.includes(t)) p2.push(t); if (p2.length === 3) break; }
    const p3 = [...ranksByTeam.entries()].filter(([, a]) => a.length >= 3).map(([t, a]) => { a.sort((x, y) => x - y); return [t, a[0] + a[1] + a[2], a[0]]; }).sort((a, b) => a[1] - b[1] || a[2] - b[2]).slice(0, 3).map((x) => x[0]);
    for (const [id, v] of per) {
      const rec = v.stages.find((x) => x.stage === s);
      const t = pre.get(id).team;
      if (rec && prof !== 'ttt') { rec.team = t === winnerHoldetTeam ? PAY_TEAM[0] : 0; rec.teamP2 = p2.includes(t) ? PAY_TEAM[p2.indexOf(t)] : 0; rec.teamP3 = p3.includes(t) ? PAY_TEAM[p3.indexOf(t)] : 0; }
      else if (rec) { rec.team = 0; rec.teamP2 = 0; rec.teamP3 = 0; }
      if (!seen.has(id)) v.stages.push({ stage: s, profile: prof, absent: true, place: 0, pts: 0, kom: 0, field: 0, team: 0, teamP2: 0, teamP3: 0, gc: 0 });
    }
  }
  for (const [id, v] of per) {
    const a = pre.get(id), b = post.get(id);
    if (!b) continue;
    const sum = (k) => v.stages.reduce((x, y) => x + (y[k] || 0), 0);
    const real = b.price - a.price;
    const comp = { place: sum('place'), pts: sum('pts'), kom: sum('kom'), field: sum('field'), team: sum('team'), out: sum('out'), gc: sum('gc') };
    const pred = Object.values(comp).reduce((x, y) => x + y, 0);
    const c_teamP2 = sum('teamP2'), c_teamP3 = sum('teamP3');
    const s0 = v.stages[v.stages.length - 1];
    rows.push({
      window: `${M}-${N}`, M, N, nStages: N - M, profile: N - M === 1 ? C.ROUTE[N] : v.stages.map((x) => x.profile).join('+'),
      personId: id, name: a.name, team: a.team, priceBefore: a.price, priceAfter: b.price, real,
      ownBefore: a.own, outBefore: a.isOut, outAfter: b.isOut,
      ranks: v.stages.map((x) => (x.absent ? 'abs' : x.rank == null ? x.status : x.rank)).join('|'),
      lastRank: s0.absent ? null : s0.rank, status: s0.absent ? 'ABS' : s0.status,
      gcKnown: v.stages.every((x) => x.gcKnown), gcRank: s0.gcRank ?? null,
      ...Object.fromEntries(Object.entries(comp).map(([k, x]) => ['c_' + k, x])), pred, resid: real - pred, c_teamP2, c_teamP3,
    });
  }
}
C.fs.mkdirSync(C.OUT, { recursive: true });
C.fs.writeFileSync(C.OUT + '/long.json', JSON.stringify(rows));
const cols = Object.keys(rows[0]);
C.fs.writeFileSync(C.OUT + '/A_long_rider_window.csv', [cols.join(','), ...rows.map((r) => cols.map((c) => JSON.stringify(r[c] ?? '')).join(','))].join('\n'));
console.log('rows', rows.length, 'unmatched', JSON.stringify(Object.fromEntries(Object.entries(unmatched).map(([k, v]) => [k, v.length]))));
console.log('unmatched names (unik):', [...new Set(Object.values(unmatched).flat())].join('; '));
