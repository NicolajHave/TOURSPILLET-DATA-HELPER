// Den natlige kontrol (npm run validate -- --nightly): en kørt etape, der
// mangler og ikke står i KNOWN_GAPS, er FEJL; nuværende data støjer ikke.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, cpSync, rmSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { validateFixtures, formatReport } from '../../scripts/validateFixtures';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const NIGHTLY = { strictDates: true, dateGraceHours: 28 };

test('nuværende fixtures: ingen FEJL i natlig tilstand (kendte huller er KENDT)', () => {
  const r = validateFixtures({ root: ROOT, now: new Date('2026-12-24T05:17:00Z'), ...NIGHTLY });
  assert.equal(r.errors, 0, formatReport(r));
});

test('en kørt etape uden data → FEJL om natten, kun ADVARSEL i almindelig validering', () => {
  const dir = mkdtempSync(join(tmpdir(), 'nightly-'));
  try {
    const pcs = join(dir, 'pcs'), holdet = join(dir, 'holdet');
    cpSync(join(ROOT, 'fixtures/pcs'), pcs, { recursive: true });
    cpSync(join(ROOT, 'fixtures/holdet'), holdet, { recursive: true });
    // etape 18 (kørt 23/07): resultatet er kun en skabelon, snapshottet mangler
    rmSync(join(holdet, 'tour-de-france-2026-after-stage-18.json'));
    const e18 = JSON.parse(readFileSync(join(pcs, 'tour-de-france-2026-stage-18.json'), 'utf8'));
    writeFileSync(join(pcs, 'tour-de-france-2026-stage-18.json'), JSON.stringify({ race: e18.race, stage: e18.stage, results: [] }));
    const now = new Date('2026-07-24T05:17:00Z'); // morgenen efter
    const night = validateFixtures({ root: ROOT, pcsDir: pcs, holdetDir: holdet, now, ...NIGHTLY });
    assert.ok(night.issues.some((i) => i.level === 'FEJL' && i.check === 'resultat-ikke-uploadet' && i.stage === 18), formatReport(night));
    const day = validateFixtures({ root: ROOT, pcsDir: pcs, holdetDir: holdet, now });
    assert.equal(day.errors, 0, formatReport(day));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
