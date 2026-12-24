// scripts/importRace.ts — læg et helt løb ind fra den fil, indsend-siden lader
// dig downloade ("Download løbet som én fil"). Nødvejen, når /api/ingest ikke er
// sat op i Vercel. Samme validering og samme filer som endpointet (src/ingest/race.ts).
//
//   npm run import:race -- <fil.json> [--force] [--root <mappe>]
//
// Skriver til fixtures/pcs-history/ — commit filerne bagefter. Exit 1 ved rød.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { processIngest } from '../src/ingest/process';
import { fsStore } from '../src/ingest/fsStore';

const args = process.argv.slice(2);
const ri = args.indexOf('--root');
const root = ri >= 0 ? resolve(args[ri + 1]) : fileURLToPath(new URL('../', import.meta.url));
const file = args.find((a, i) => !a.startsWith('--') && !(ri >= 0 && i === ri + 1));
if (!file) { console.error('Brug: npm run import:race -- <fil.json> [--force] [--root <mappe>]'); process.exit(1); }

let j: any;
try { j = JSON.parse(readFileSync(file, 'utf8')); } catch (e: any) { console.error(`✗ ${file} kan ikke læses som JSON (${e?.message ?? e}).`); process.exit(1); }
if (j?.tourspillet === 1 && j.kind !== 'pcs-race') { console.error(`✗ Filen er en "${j.kind}"-indsendelse, ikke et helt løb.`); process.exit(1); }
const payload = j?.tourspillet === 1 ? j.payload : j;
const r = await processIngest({ kind: 'pcs-race', payload: JSON.stringify(payload), force: args.includes('--force') }, fsStore(root));
console.log(`${{ green: '✓ GRØN', yellow: '! GUL', red: '✗ RØD' }[r.tone]}: ${r.title}`);
for (const l of r.lines) console.log(`  ${l}`);
if (r.saved.length) console.log(`Skrevet:\n${r.saved.map((p) => `  ${p}`).join('\n')}`);
process.exit(r.tone === 'red' ? 1 : 0);
