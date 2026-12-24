// Form-identitet via koblingstabellen (scripts/lib/formHistory.ts): én person
// = én form-rytter. Før tabellen delte slug≠sæsonfil-nøglen 16 Tour-ryttere i to.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildFormHistory } from '../../scripts/lib/formHistory';
import { indexRiderMap, loadRiderMap, type RiderMapFile } from '../../scripts/lib/riderMap';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const PCS = join(ROOT, 'fixtures/pcs'), RIDERS = join(ROOT, 'fixtures/riders');
const map = loadRiderMap(ROOT, 'tour-de-france', 2026)!;

test('koblingstabel: alle PCS-startende er koblet til holdet; Pidcock/Großschartner/Wærenskjold rigtigt', () => {
  const by = (pid: number) => map.byPersonId.get(pid)!;
  assert.equal(map.file.unmatched.pcsWithoutHoldet.length, 0);
  assert.equal(by(4574).pcsSlug, 'tom-pidcock');
  assert.equal(by(3750).pcsSlug, 'felix-grossschartner');
  assert.equal(by(3750).riderFile, 'rider-felix-gro-schartner.json');
  assert.equal(by(4886).pcsSlug, 'soren-waerenskjold');
  assert.equal(by(4960).pcsSlug, 'tim-van-dijke');
  assert.equal(by(46832).pcsSlug, null); // Mick van Dijke startede ikke — aldrig Tims resultater
});

test('form: ingen person som to form-ryttere; de tidligere splittede er samlet med Tour-resultater', () => {
  const fh = buildFormHistory(PCS, RIDERS, map);
  assert.deepEqual(fh.duplicatePersons, []);
  assert.deepEqual(fh.possibleDuplicates, []);
  assert.deepEqual(fh.fuzzyFallbacks, []);
  const starters = map.file.riders.filter((e) => e.pcsSlug);
  const withPid = new Map(fh.riders.filter((r) => r.personId != null).map((r) => [r.personId!, r]));
  for (const e of starters) assert.ok(withPid.has(e.personId), e.holdetName);
  // Ayuso: sæsonfilen (18 rækker til juni) + 18 Tour-etaper — før: to ryttere
  const ayuso = withPid.get(4244)!;
  assert.equal(ayuso.key, 'ayuso juan');
  assert.ok(!fh.riders.some((r) => r.key === 'ayuso juan pesquera'));
  assert.ok(ayuso.n > JSON.parse(readFileSync(join(RIDERS, 'rider-juan-ayuso.json'), 'utf8')).results.filter((r: any) => r.rowType !== 'classification').length);
});

test('form: slug mangler i tabellen → fuzzy-fallback med ADVARSEL (samles stadig)', () => {
  const file: RiderMapFile = JSON.parse(readFileSync(join(ROOT, 'fixtures/rider-map/tour-de-france-2026.json'), 'utf8'));
  file.riders = file.riders.map((e) => (e.personId === 4244 ? { ...e, pcsSlug: null } : e));
  const fh = buildFormHistory(PCS, RIDERS, indexRiderMap(file));
  assert.ok(fh.fuzzyFallbacks.some((m) => /juan-ayuso-pesquera/.test(m)));
  assert.ok(!fh.riders.some((r) => r.key === 'ayuso juan pesquera'));
});
