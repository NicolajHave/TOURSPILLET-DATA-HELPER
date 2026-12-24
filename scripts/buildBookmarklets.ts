// scripts/buildBookmarklets.ts — bygger bogmærkerne til public/bookmarklets.js.
//
//   npm run build:bookmarklets            → skriver public/bookmarklets.js
//   npm run build:bookmarklets -- --check → fejler hvis filen er forældet (testes i npm test)
//
// Kilder (scripts/snippets/): bookmarklet-common.js + bookmarklet-{holdet,
// pcs-result,pcs-riders,pcs-race}.js. Markøren /*@CAPTURE fil.js@*/ erstattes af
// fangst-koden mellem `// >>> CAPTURE` og `// <<< CAPTURE` i konsol-snippet'en
// (pcs-results.js / pcs-rider.js / pcs-stages.js / pcs-race.js) — så bogmærke
// og snippet deler ÉN fangst.
//
// Resultatet indeholder INGEN hemmelighed: koden har pladsholderen __CFG__,
// som public/indsend.html udskifter med {origin, gameId} i browseren (aldrig koden).
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { transformSync } from 'esbuild';
import { GAMES, DEFAULT_GAME_ID, raceLabel } from '../src/ingest/races';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const SNIP = join(ROOT, 'scripts/snippets');
export const OUT_FILE = join(ROOT, 'public/bookmarklets.js');

export function captureRegion(file: string): string {
  const src = readFileSync(join(SNIP, file), 'utf8');
  const a = src.indexOf('// >>> CAPTURE'), b = src.indexOf('// <<< CAPTURE');
  if (a < 0 || b < a) throw new Error(`${file}: mangler markørerne // >>> CAPTURE … // <<< CAPTURE`);
  return src.slice(src.indexOf('\n', a) + 1, b);
}

function bundle(main: string): string {
  const common = readFileSync(join(SNIP, 'bookmarklet-common.js'), 'utf8');
  let body = readFileSync(join(SNIP, main), 'utf8');
  body = body.replace(/\/\*@CAPTURE ([a-z-]+\.js)@\*\//g, (_m, f) => captureRegion(f));
  if (body.includes('@CAPTURE')) throw new Error(`${main}: ukendt CAPTURE-markør`);
  const src = `(function(CFG){\n${common}\n${body}\n})(__CFG__);`;
  const code = transformSync(src, { minify: true, target: 'es2020', charset: 'utf8', legalComments: 'none' }).code.trim();
  if (code.split('__CFG__').length !== 2) throw new Error(`${main}: __CFG__ skal stå præcis én gang`);
  return code;
}

export function buildBookmarklets(): string {
  const b = { holdet: bundle('bookmarklet-holdet.js'), pcsResult: bundle('bookmarklet-pcs-result.js'), pcsRiders: bundle('bookmarklet-pcs-riders.js'), pcsRace: bundle('bookmarklet-pcs-race.js') };
  const version = createHash('sha256').update(JSON.stringify(b)).digest('hex').slice(0, 10);
  // spil-listen til indsend-siden kommer fra config/races.json (al løb/år-viden ét sted)
  const games = GAMES.map((g) => ({ gameId: g.gameId, label: raceLabel(g.race, g.year) }));
  return `// GENERERET af \`npm run build:bookmarklets\` fra scripts/snippets/bookmarklet-*.js og config/races.json — redigér ikke.\n`
    + `// Ingen kode her: public/indsend.html sætter __CFG__ = {origin, gameId} i browseren.\n`
    + `window.TOURSPILLET_BOOKMARKLETS = ${JSON.stringify({ version, ...b })};\n`
    + `window.TOURSPILLET_GAMES = ${JSON.stringify({ defaultGameId: DEFAULT_GAME_ID, games })};\n`;
}

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (isMain) {
  const out = buildBookmarklets();
  if (process.argv.includes('--check')) {
    let cur = ''; try { cur = readFileSync(OUT_FILE, 'utf8'); } catch { /* mangler */ }
    if (cur !== out) { console.error('public/bookmarklets.js er forældet — kør npm run build:bookmarklets'); process.exit(1); }
    console.log('public/bookmarklets.js er opdateret ✓');
  } else {
    writeFileSync(OUT_FILE, out);
    console.log(`bogmærker → ${OUT_FILE} (${out.length} tegn)`);
  }
}
