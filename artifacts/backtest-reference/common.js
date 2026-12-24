// Fælles loader: holdet-snapshots + PCS-etaper -> lang tabel (etape x rytter)
const fs = require('fs');
const path = require('path');
const ROOT = '/home/user/TOURSPILLET-DATA-HELPER/fixtures'; // KUN læsning
const OUT = '/tmp/claude-0/s/421864840801/scratchpad/quant/out';

function tokensOf(s) {
  return s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
    .replace(/[^a-z\s-]/g, ' ').split(/[\s-]+/).filter(Boolean);
}
const nameKey = (s) => tokensOf(s).sort().join(' ');

const ROUTE = { 1: 'ttt', 2: 'punch_steep', 3: 'mountain', 4: 'break', 5: 'sprint', 6: 'mountain', 7: 'sprint', 8: 'sprint', 9: 'break', 10: 'mountain', 11: 'sprint', 12: 'sprint', 13: 'break', 14: 'mountain', 15: 'mountain', 16: 'itt', 17: 'sprint', 18: 'mountain' };

const SNAPS = [0, 1, 2, 3, 4, 5, 6, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18];
function loadSnap(n) {
  const j = JSON.parse(fs.readFileSync(`${ROOT}/holdet/tour-de-france-2026-after-stage-${n}.json`, 'utf8'));
  const P = j._embedded.persons, T = j._embedded.teams;
  const m = new Map();
  for (const it of j.items) {
    const p = P[it.personId]; const name = `${p.firstName} ${p.lastName}`.trim();
    m.set(it.personId, { personId: it.personId, name, key: nameKey(name), team: T[it.teamId]?.name || '', price: it.price, own: it.popularity, isOut: it.isOut });
  }
  return m;
}
function loadStage(n) {
  const raw = fs.readFileSync(`${ROOT}/pcs/tour-de-france-2026-stage-${n}.json`, 'utf8');
  return JSON.parse(raw);
}
// PCS -> holdet personId matcher (samme logik som matchForm: eksakt, subset begge veje, efternavn+initial)
function makeMatcher(snap) {
  const R = [...snap.values()].map((r) => { const t = tokensOf(r.name); return { r, set: new Set(r.key.split(' ')), li: t.length ? t[t.length - 1] + '|' + t[0][0] : '' }; });
  const byKey = new Map(R.map((x) => [x.r.key, x.r]));
  return (name) => {
    const k = nameKey(name); if (byKey.has(k)) return { r: byKey.get(k), how: 'exact' };
    const t = tokensOf(name), set = new Set(t);
    let c = R.filter((x) => t.every((y) => x.set.has(y))); if (c.length === 1) return { r: c[0].r, how: 'subset' };
    c = R.filter((x) => [...x.set].every((y) => set.has(y))); if (c.length === 1) return { r: c[0].r, how: 'superset' };
    // PCS-navne er "EFTERNAVN Fornavn": prøv første token som efternavn + initial af sidste
    const li2 = t.length ? t[0] + '|' + t[t.length - 1][0] : '';
    c = R.filter((x) => x.li === li2); if (c.length === 1) return { r: c[0].r, how: 'lastinit' };
    return null;
  };
}
module.exports = { fs, path, ROOT, OUT, tokensOf, nameKey, ROUTE, SNAPS, loadSnap, loadStage, makeMatcher };
