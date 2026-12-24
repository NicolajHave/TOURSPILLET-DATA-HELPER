// Valideringen af fixtures/ (scripts/validateFixtures.ts): nuværende data
// bygger grønt, og hver af årets kendte upload-fejl fanges som FEJL.
// Fejlene simuleres på en midlertidig KOPI af fixtures (rådata røres ikke).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, cpSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { validateFixtures, formatReport, type ValidateReport } from '../../scripts/validateFixtures';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const NOW = new Date('2026-12-24T12:00:00Z');

function withCopy(mutate: (pcs: string, holdet: string) => void): ValidateReport {
  const dir = mkdtempSync(join(tmpdir(), 'validate-test-'));
  const pcs = join(dir, 'pcs'), holdet = join(dir, 'holdet');
  cpSync(join(ROOT, 'fixtures/pcs'), pcs, { recursive: true });
  cpSync(join(ROOT, 'fixtures/holdet'), holdet, { recursive: true });
  try { mutate(pcs, holdet); return validateFixtures({ root: ROOT, pcsDir: pcs, holdetDir: holdet, now: NOW }); }
  finally { rmSync(dir, { recursive: true, force: true }); }
}
const rd = (p: string) => JSON.parse(readFileSync(p, 'utf8'));
const errs = (r: ValidateReport) => r.issues.filter((i) => i.level === 'FEJL');

test('nuværende fixtures: ingen FEJL; de kendte huller står som KENDT', () => {
  const r = validateFixtures({ root: ROOT, now: NOW });
  assert.equal(r.errors, 0, formatReport(r));
  const known = r.issues.filter((i) => i.level === 'KENDT').map((i) => `${i.check}:${i.stage}`);
  for (const k of ['snapshot-mangler:7', 'resultat-ikke-uploadet:19', 'resultat-ikke-uploadet:20', 'resultat-ikke-uploadet:21', 'gc-afvist:8', 'gc-mangler:9', 'gc-mangler:15', 'gc-mangler:16']) assert.ok(known.includes(k), k);
});

test('0-byte snapshot → FEJL med etapenummer og "upload igen"', () => {
  const r = withCopy((_p, h) => writeFileSync(join(h, 'tour-de-france-2026-after-stage-17.json'), ''));
  const e = errs(r);
  assert.equal(e.length, 1, formatReport(r));
  assert.match(e[0].msg, /^Etape 17: snapshot-filen .* er tom \(0 byte\)\. Upload den igen\.$/);
});

test('samme etaperesultat uploadet to gange → FEJL', () => {
  const r = withCopy((p) => { const a = rd(join(p, 'tour-de-france-2026-stage-16.json')); const b = rd(join(p, 'tour-de-france-2026-stage-17.json')); b.results = a.results.slice(0, 164); writeFileSync(join(p, 'tour-de-france-2026-stage-17.json'), JSON.stringify(b)); });
  assert.ok(errs(r).some((i) => i.check === 'kopi-af-etape' && i.stage === 17), formatReport(r));
});

test('samlet stilling scrapet som etaperesultat → FEJL', () => {
  const r = withCopy((p) => {
    const e17 = rd(join(p, 'tour-de-france-2026-stage-17.json')); const e18 = rd(join(p, 'tour-de-france-2026-stage-18.json'));
    // E18's "resultat" = GC efter E17 (navne i samme rækkefølge), resten uændret
    const top = e17.gc.map((g: any, i: number) => ({ ...(e18.results.find((r: any) => r.riderName.toLowerCase().includes(g.name.split(' ')[0].toLowerCase())) ?? {}), rank: i + 1, riderName: g.name }));
    e18.results = [...top, ...e18.results.slice(10).map((r: any, i: number) => ({ ...r, rank: r.rank == null ? null : 11 + i }))];
    writeFileSync(join(p, 'tour-de-france-2026-stage-18.json'), JSON.stringify(e18));
  });
  assert.ok(errs(r).some((i) => i.check === 'resultat-er-gc' && i.stage === 18), formatReport(r));
});

test('gc-feltet er en kopi af etaperesultatet (ny leder = etapevinder) → ADVARSEL (build stopper ikke: trøjen kan reelt have skiftet)', () => {
  const r = withCopy((p) => { const e = rd(join(p, 'tour-de-france-2026-stage-18.json')); e.gc = e.results.slice(0, 10).map((x: any) => ({ rank: x.rank, name: x.riderName })); writeFileSync(join(p, 'tour-de-france-2026-stage-18.json'), JSON.stringify(e)); });
  assert.ok(r.issues.some((i) => i.level === 'ADVARSEL' && i.check === 'gc-afvist' && i.stage === 18), formatReport(r));
  assert.equal(r.errors, 0, formatReport(r));
});

test('hul i etaperækken: snapshot efter 12 mangler → ADVARSEL (kan ikke hentes bagudrettet); nyeste uden snapshot → ADVARSEL', () => {
  const r = withCopy((_p, h) => rmSync(join(h, 'tour-de-france-2026-after-stage-12.json')));
  assert.ok(r.issues.some((i) => i.level === 'ADVARSEL' && i.check === 'snapshot-mangler' && i.stage === 12), formatReport(r));
  assert.equal(r.errors, 0, formatReport(r));
  const r2 = withCopy((_p, h) => rmSync(join(h, 'tour-de-france-2026-after-stage-18.json')));
  assert.equal(r2.errors, 0, formatReport(r2));
  assert.ok(r2.issues.some((i) => i.level === 'ADVARSEL' && i.check === 'snapshot-venter' && i.stage === 18));
});

test('snapshot med uændrede priser (hentet før holdet opdaterede) → FEJL', () => {
  const r = withCopy((_p, h) => writeFileSync(join(h, 'tour-de-france-2026-after-stage-18.json'), readFileSync(join(h, 'tour-de-france-2026-after-stage-17.json'))));
  assert.ok(errs(r).some((i) => i.check === 'priser-uaendrede' && i.stage === 18), formatReport(r));
});

test('rytter der ikke står i koblingstabellen → ADVARSEL (fuzzy-fallback), ikke tavshed', () => {
  const r = withCopy((p) => { const e = rd(join(p, 'tour-de-france-2026-stage-18.json')); e.results[5].riderSlug = 'helt-ny-rytter'; writeFileSync(join(p, 'tour-de-france-2026-stage-18.json'), JSON.stringify(e)); });
  assert.ok(r.issues.some((i) => i.level === 'ADVARSEL' && i.check === 'kobling' && /helt-ny-rytter/.test(i.msg)), formatReport(r));
});

test('as-of: maskeret view validerer uden viden om etape ≥ N og uden dato-tjek', () => {
  const r = withCopy((p, h) => {
    for (let n = 12; n <= 21; n++) {
      const f = join(p, `tour-de-france-2026-stage-${n}.json`); const j = rd(f);
      writeFileSync(f, JSON.stringify({ race: j.race, stage: j.stage, results: [], note: 'masked' }));
      rmSync(join(h, `tour-de-france-2026-after-stage-${n}.json`), { force: true });
    }
  });
  const rAsOf = validateFixtures({ root: ROOT, asOf: 12 }); // (kun for at sikre at as-of-flaget slår dato-tjekket fra)
  assert.equal(rAsOf.issues.some((i) => i.check === 'resultat-ikke-uploadet' && i.level !== 'INFO'), false);
  assert.equal(r.errors, 0, formatReport(r));
});
