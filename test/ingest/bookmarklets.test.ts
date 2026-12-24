// Bogmærkerne (public/bookmarklets.js) er bygget fra de nuværende kilder,
// deler fangst-koden med konsol-snippets'ene og indeholder ingen hemmelighed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { buildBookmarklets, captureRegion, OUT_FILE } from '../../scripts/buildBookmarklets';

test('public/bookmarklets.js er opdateret (ellers: npm run build:bookmarklets)', () => {
  assert.equal(readFileSync(OUT_FILE, 'utf8'), buildBookmarklets());
});

test('bogmærkerne er gyldig JS med én __CFG__-pladsholder, uden kode og uden formular-POST', () => {
  const w: any = {};
  new Function('window', readFileSync(OUT_FILE, 'utf8'))(w);
  for (const k of ['holdet', 'pcsResult', 'pcsRiders', 'pcsRace']) {
    const code: string = w.TOURSPILLET_BOOKMARKLETS[k];
    assert.equal(code.split('__CFG__').length, 2, k);
    assert.doesNotThrow(() => new Function(code.replace('__CFG__', () => JSON.stringify({ origin: 'https://x', gameId: 618 }))), k);
    // koden (TOURSPILLET_SECRET) må aldrig i bogmærker eller fremmede siders DOM: ingen formularer, ingen kode-felter
    assert.doesNotMatch(code, /secret|createElement\(["']form["']\)|\.submit\(/i, k);
    assert.match(code, /postMessage/, k);
  }
  assert.deepEqual(w.TOURSPILLET_GAMES.games.map((g: any) => g.gameId), [618, 622]);
});

test('fangst-koden findes i konsol-snippets og deles med bogmærkerne', () => {
  assert.match(captureRegion('pcs-results.js'), /const capture = async \(\) =>/);
  assert.match(captureRegion('pcs-stages.js'), /const captureStages = \(document, location\) =>/);
  assert.match(captureRegion('pcs-race.js'), /const RACE_PCS =/);
  assert.match(captureRegion('pcs-rider.js'), /const captureRider = async \(doc, pathname, href, fetchText\) =>/);
});
