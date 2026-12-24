// De rene pr.-fil-regler (src/ingest/validate.ts) og stibyggeren (paths.ts).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  parseJsonText, pcsStageSchemaErrors, summarizeStage, checkStageResult, prevRankedBefore,
  snapshotSchemaErrors, snapshotPriceIssues, summarizeSnapshot, compareSnapshots, riderFileError,
} from '../../src/ingest/validate';
import { snapshotPath, stagePath, riderPath, parseStageField, PathError } from '../../src/ingest/paths';
import { knownRaceSlug, gameById } from '../../src/ingest/races';
import { stage19 } from './synthetic';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const rd = (p: string) => JSON.parse(readFileSync(join(ROOT, p), 'utf8'));

test('parseJsonText: tom, ugyldig, gyldig', () => {
  assert.deepEqual(parseJsonText('  '), { ok: false, why: 'tom' });
  assert.equal(parseJsonText('{x').ok, false);
  assert.deepEqual(parseJsonText('{"a":1}'), { ok: true, json: { a: 1 } });
});

test('PCS-skema: forkert etape/løb/år og dårlige rækker', () => {
  const j = rd('fixtures/pcs/tour-de-france-2026-stage-18.json');
  assert.deepEqual(pcsStageSchemaErrors(j, 'tour-de-france', 2026, 18), []);
  assert.match(pcsStageSchemaErrors(j, 'tour-de-france', 2026, 17).join(), /indeholder etape 18/);
  assert.match(pcsStageSchemaErrors(j, 'dauphine', 2026, 18).join(), /fra løbet/);
  assert.match(pcsStageSchemaErrors({ ...j, results: [{ rank: 1 }] }, 'tour-de-france', 2026, 18).join(), /mangler riderSlug/);
  assert.deepEqual(pcsStageSchemaErrors(rd('fixtures/pcs/dauphine-2026-stage-2.json'), 'dauphine', 2026, 2), []); // PCS-alias
  assert.deepEqual(pcsStageSchemaErrors(null, 'x', 2026, 1), ['indholdet er ikke et JSON-objekt']);
});

test('etaperesultat: grøn syntetisk etape 19; kopi af etape 18 og samlet stilling fanges', () => {
  const earlier = [17, 18].map((n) => summarizeStage(n, rd(`fixtures/pcs/tour-de-france-2026-stage-${n}.json`)));
  const ok = summarizeStage(19, stage19(ROOT));
  assert.deepEqual(checkStageResult(ok, earlier, prevRankedBefore(earlier, 19)), []);
  const copy = summarizeStage(19, { ...rd('fixtures/pcs/tour-de-france-2026-stage-18.json'), stage: { stageNo: 19 } });
  assert.ok(checkStageResult(copy, earlier, prevRankedBefore(earlier, 19)).some((i) => i.check === 'kopi-af-etape'));
  const e18 = rd('fixtures/pcs/tour-de-france-2026-stage-18.json');
  const gcAs = stage19(ROOT); gcAs.results = gcAs.results.map((r: any, i: number) => (i < 10 ? { ...r, riderName: e18.gc[i].name } : r));
  assert.ok(checkStageResult(summarizeStage(19, gcAs), earlier, null).some((i) => i.check === 'resultat-er-gc'));
  const few = stage19(ROOT); few.results = few.results.slice(0, 20);
  assert.ok(checkStageResult(summarizeStage(19, few), earlier, null).some((i) => i.check === 'antal-ryttere' && i.level === 'FEJL'));
});

test('snapshot: skema, priser og uændrede priser', () => {
  const a = rd('fixtures/holdet/tour-de-france-2026-after-stage-17.json');
  const b = rd('fixtures/holdet/tour-de-france-2026-after-stage-18.json');
  assert.deepEqual(snapshotSchemaErrors(b), []);
  assert.match(snapshotSchemaErrors({ ...b, pageInfo: { hasNextPage: true } }).join(), /første side/);
  assert.match(snapshotSchemaErrors({ ...b, items: b.items.slice(0, 10) }).join(), /10 ryttere/);
  assert.deepEqual(snapshotPriceIssues(b, 'x'), []);
  assert.equal(snapshotPriceIssues({ items: [{ price: 99_000_000 }] }, 'x')[0].check, 'pris');
  assert.deepEqual(compareSnapshots(summarizeSnapshot(18, b), summarizeSnapshot(17, a)), []);
  assert.equal(compareSnapshots(summarizeSnapshot(19, b), summarizeSnapshot(18, b))[0].check, 'priser-uaendrede');
});

test('rytterfil', () => {
  assert.equal(riderFileError(rd('fixtures/riders/rider-adam-yates.json')), null);
  assert.ok(riderFileError({ rider: {} }));
});

test('stier: kun kendte løb, fire-cifret år, etape 0–30, sikre slugs', () => {
  assert.equal(snapshotPath('tour-de-france', 2026, 12), 'fixtures/holdet/tour-de-france-2026-after-stage-12.json');
  assert.equal(stagePath('dauphine', 2026, 0), 'fixtures/pcs/dauphine-2026-stage-0.json');
  assert.equal(riderPath('tadej-pogacar'), 'fixtures/riders/rider-tadej-pogacar.json');
  assert.throws(() => stagePath('../x', 2026, 1), PathError);
  assert.throws(() => stagePath('constructor', 2026, 1), PathError);
  assert.throws(() => stagePath('tour-de-france', 20266, 1), PathError);
  assert.throws(() => stagePath('tour-de-france', 2026, 31), PathError);
  assert.throws(() => stagePath('tour-de-france', 2026, 1.5), PathError);
  for (const s of ['../a', 'A', 'a/b', 'a..b', '', 'a'.repeat(81)]) assert.throws(() => riderPath(s), PathError, s);
  assert.equal(parseStageField('7'), 7);
  for (const s of ['7a', '1/../2', '', '100', '-1']) assert.equal(parseStageField(s), null, s);
  assert.equal(knownRaceSlug('tour-auvergne-rhone-alpes'), 'dauphine');
  assert.equal(knownRaceSlug('__proto__'), null);
  assert.deepEqual(gameById(618), { gameId: 618, race: 'tour-de-france', year: 2026, firstStage: 1 });
});
