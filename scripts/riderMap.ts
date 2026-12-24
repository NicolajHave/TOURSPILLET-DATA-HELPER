// scripts/riderMap.ts — (gen)opbyg koblingstabellen fixtures/rider-map/{race}-{year}.json.
//
//   npm run ridermap                         → tour-de-france 2026
//   npm run ridermap -- --race dauphine --year 2026
//   npm run ridermap -- --check              → skriv intet; exit 1 hvis tabellen er forældet/umatchet
//
// Kilder (kun lokale fixtures, ingen netværk):
//   holdet: {race}-{year}-startlist.json + alle {race}-{year}-after-stage-N.json (personId, spiller-id, navn, hold)
//   PCS:    alle {race}-{year}-stage-N.json (riderSlug, riderName) — alle startende står i etape 1
//   sæson:  fixtures/riders/rider-*.json (rider.slug, rider.name)
//
// AUTO = eksakt match (nameKey af PCS-navn eller -slug == holdet-navn; sæsonfil
// via slug eller navn). Alt andet vises som FORSLAG (den gamle fuzzy-navnematch)
// og skal bekræftes i hånden i filens "manual"-sektion:
//   "manual": { "<personId>": { "pcsSlug": "...", "riderFile": "rider-....json", "note": "hvorfor" } }
// Generatoren bevarer "manual" og lader den vinde over auto.
import { readdirSync, readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { nameKey, fuzzyKey } from '../src/engine/names';
import { riderMapPath, type RiderMapEntry, type RiderMapFile, type ManualOverride } from './lib/riderMap';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const args = process.argv.slice(2);
const argVal = (n: string) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : undefined; };
const RACE = argVal('--race') ?? 'tour-de-france';
const YEAR = Number(argVal('--year') ?? 2026);
const CHECK = args.includes('--check');

const HOLDET = join(ROOT, 'fixtures/holdet'), PCS = join(ROOT, 'fixtures/pcs'), RIDERS = join(ROOT, 'fixtures/riders');
const readJson = (p: string): any => { const raw = readFileSync(p, 'utf8'); if (!raw.trim()) return null; try { return JSON.parse(raw); } catch { return null; } };

// ---- holdet-personer (union over startliste + snapshots) ----
interface HPerson { personId: number; playerId: number | null; name: string; team: string | null; }
const holdet = new Map<number, HPerson>();
const holdetFiles = readdirSync(HOLDET).filter((f) => f === `${RACE}-${YEAR}-startlist.json` || new RegExp(`^${RACE}-${YEAR}-after-stage-\\d+\\.json$`).test(f)).sort();
for (const f of holdetFiles) {
  const j = readJson(join(HOLDET, f)); if (!j || !Array.isArray(j.items)) continue;
  const P = j._embedded?.persons || {}, T = j._embedded?.teams || {};
  for (const it of j.items) {
    const p = P[it.personId]; if (!p) continue;
    const name = `${p.firstName || ''} ${p.lastName || ''}`.trim();
    if (!holdet.has(it.personId)) holdet.set(it.personId, { personId: it.personId, playerId: it.id ?? null, name, team: T[it.teamId]?.name ?? null });
  }
}
// ---- PCS-ryttere (union over etapefiler) ----
interface PRider { slug: string; name: string; team: string | null; }
const pcs = new Map<string, PRider>();
for (const f of readdirSync(PCS).filter((x) => new RegExp(`^${RACE}-${YEAR}-stage-\\d+\\.json$`).test(x))) {
  const j = readJson(join(PCS, f)); if (!j || !Array.isArray(j.results)) continue;
  for (const r of j.results) if (r.riderSlug && !pcs.has(r.riderSlug)) pcs.set(r.riderSlug, { slug: r.riderSlug, name: r.riderName || r.riderSlug, team: r.team ?? null });
}
// ---- sæsonfiler ----
interface RFile { file: string; slug: string; name: string; }
const rfiles: RFile[] = readdirSync(RIDERS).filter((x) => /^rider-.*\.json$/.test(x)).map((file) => {
  const j = readJson(join(RIDERS, file)); return { file, slug: j?.rider?.slug ?? file.replace(/^rider-|\.json$/g, ''), name: j?.rider?.name ?? '' };
});

if (!holdet.size) { console.error(`Ingen holdet-data for ${RACE} ${YEAR} — intet at kortlægge.`); process.exit(1); }

// ---- eksisterende manual-sektion bevares ----
const outPath = riderMapPath(ROOT, RACE, YEAR);
const prev: RiderMapFile | null = existsSync(outPath) ? JSON.parse(readFileSync(outPath, 'utf8')) : null;
const manual: Record<string, ManualOverride> = prev?.manual ?? {};

// ---- auto-match: holdet ↔ PCS (kun entydige, eksakte nøgler) ----
const holdetByKey = new Map<string, number[]>();
for (const h of holdet.values()) { const k = nameKey(h.name); holdetByKey.set(k, [...(holdetByKey.get(k) || []), h.personId]); }
const pcsOf = new Map<number, string>(); // personId → slug
const usedSlug = new Set<string>();
// manual først (vinder)
for (const [pid, o] of Object.entries(manual)) if (o.pcsSlug) { pcsOf.set(Number(pid), o.pcsSlug); usedSlug.add(o.pcsSlug); }
for (const p of pcs.values()) {
  if (usedSlug.has(p.slug)) continue;
  const cands = [nameKey(p.name), nameKey(p.slug.replace(/-/g, ' '))];
  for (const k of cands) {
    const ids = holdetByKey.get(k);
    if (ids && ids.length === 1 && !pcsOf.has(ids[0]) && !(String(ids[0]) in manual && manual[String(ids[0])].pcsSlug !== undefined)) { pcsOf.set(ids[0], p.slug); usedSlug.add(p.slug); break; }
  }
}
// ---- auto-match: entry ↔ sæsonfil ----
const fileOf = new Map<number, string>();
const usedFile = new Set<string>();
for (const [pid, o] of Object.entries(manual)) if (o.riderFile !== undefined) { if (o.riderFile) { fileOf.set(Number(pid), o.riderFile); usedFile.add(o.riderFile); } }
const fileByKey = new Map<string, RFile[]>();
for (const rf of rfiles) for (const k of new Set([nameKey(rf.name), nameKey(rf.slug.replace(/-/g, ' '))])) fileByKey.set(k, [...(fileByKey.get(k) || []), rf]);
for (const h of holdet.values()) {
  if (fileOf.has(h.personId) || (String(h.personId) in manual && manual[String(h.personId)].riderFile !== undefined)) continue;
  const slug = pcsOf.get(h.personId);
  const bySlug = slug ? rfiles.filter((rf) => rf.slug === slug) : [];
  let hit: RFile | null = bySlug.length === 1 ? bySlug[0] : null;
  if (!hit) {
    const keys = [nameKey(h.name), ...(slug ? [nameKey(pcs.get(slug)!.name), nameKey(slug.replace(/-/g, ' '))] : [])];
    for (const k of keys) { const c = (fileByKey.get(k) || []).filter((rf) => !usedFile.has(rf.file)); if (c.length === 1) { hit = c[0]; break; } }
  }
  if (hit && !usedFile.has(hit.file)) { fileOf.set(h.personId, hit.file); usedFile.add(hit.file); }
}

// ---- byg entries ----
const riders: RiderMapEntry[] = [...holdet.values()].sort((a, b) => a.personId - b.personId).map((h) => {
  const o = manual[String(h.personId)];
  const slug = pcsOf.get(h.personId) ?? null;
  const p = slug ? pcs.get(slug) : undefined;
  if (slug && !p) console.warn(`ADVARSEL: manual personId ${h.personId} peger på PCS-slug "${slug}", som ikke findes i etapefilerne.`);
  const rf = fileOf.get(h.personId) ?? null;
  if (rf && !rfiles.some((x) => x.file === rf)) console.warn(`ADVARSEL: manual personId ${h.personId} peger på sæsonfil "${rf}", som ikke findes.`);
  const slugManual = !!(o && o.pcsSlug !== undefined);
  const fileManual = !!(o && o.riderFile !== undefined);
  return {
    personId: h.personId, playerId: h.playerId, holdetName: h.name, holdetTeam: h.team,
    pcsSlug: slug, pcsName: p?.name ?? null, riderFile: rf,
    match: slug ? (slugManual ? 'manual' : 'auto') : 'none',
    riderFileMatch: rf ? (fileManual ? 'manual' : 'auto') : null,
    ...(o?.note ? { note: o.note } : {}),
  } as RiderMapEntry;
});

const holdetNotOnPcs = riders.filter((e) => !e.pcsSlug && !(String(e.personId) in manual)).map((e) => `${e.personId} ${e.holdetName} (${e.holdetTeam ?? '?'})`);
const pcsWithoutHoldet = [...pcs.values()].filter((p) => !usedSlug.has(p.slug)).map((p) => `${p.slug} "${p.name}" (${p.team ?? '?'})`);
const riderFilesUnused = rfiles.filter((rf) => !usedFile.has(rf.file)).map((rf) => `${rf.file} "${rf.name}"`);

// ---- FORSLAG (den eksisterende fuzzy-navnematch) til de umatchede ----
const freeHoldet = riders.filter((e) => !e.pcsSlug && !(String(e.personId) in manual));
const freeKeys = freeHoldet.map((e) => nameKey(e.holdetName));
const proposals: string[] = [];
for (const p of pcs.values()) {
  if (usedSlug.has(p.slug)) continue;
  const k = fuzzyKey(nameKey(p.name), freeKeys) ?? fuzzyKey(nameKey(p.slug.replace(/-/g, ' ')), freeKeys);
  const e = k ? freeHoldet[freeKeys.indexOf(k)] : null;
  proposals.push(e
    ? `  "${e.personId}": { "pcsSlug": "${p.slug}", "note": "FORSLAG (fuzzy): PCS \\"${p.name}\\" ↔ holdet \\"${e.holdetName}\\" — bekræft" },`
    : `  (intet forslag) PCS ${p.slug} "${p.name}"`);
}
const fileProposals: string[] = [];
const noFileKeys = riders.filter((e) => !e.riderFile && e.pcsSlug);
for (const rf of rfiles) {
  if (usedFile.has(rf.file)) continue;
  const keys = noFileKeys.map((e) => nameKey(e.holdetName));
  const k = fuzzyKey(nameKey(rf.name), keys);
  const e = k ? noFileKeys[keys.indexOf(k)] : null;
  fileProposals.push(e ? `  "${e.personId}": { "riderFile": "${rf.file}", "note": "FORSLAG (fuzzy): sæsonfil \\"${rf.name}\\" ↔ holdet \\"${e.holdetName}\\" — bekræft" },` : `  (intet forslag) ${rf.file} "${rf.name}"`);
}

const out: RiderMapFile = {
  race: RACE, year: YEAR,
  generatedBy: 'npm run ridermap (scripts/riderMap.ts) — redigér KUN "manual"; resten regenereres',
  readme: [
    'Koblingstabel holdet ↔ PCS ↔ sæsonfil. personId = holdets rytter-id, playerId = holdets spiller-id (items[].id).',
    'match: auto = eksakt navne-/slug-match · manual = løst i hånden (se "manual") · none = står på holdet, men ikke i nogen PCS-etapefil (startede ikke).',
    'Ret en forkert kobling ved at tilføje/ændre personId under "manual" ({ "pcsSlug": ..., "riderFile": ..., "note": ... }; null = bevidst ingen) og kør npm run ridermap igen.',
    'Kun identitet — ingen resultater/udfald (no-lookahead: må bruges i as-of-byggene).',
  ],
  manual,
  riders,
  unmatched: { holdetNotOnPcs, pcsWithoutHoldet, riderFilesUnused },
};

const nAuto = riders.filter((e) => e.match === 'auto').length, nMan = riders.filter((e) => e.match === 'manual').length, nNone = riders.filter((e) => e.match === 'none').length;
const fAuto = riders.filter((e) => e.riderFileMatch === 'auto').length, fMan = riders.filter((e) => e.riderFileMatch === 'manual').length;
const nNoneMan = riders.filter((e) => e.match === 'none' && String(e.personId) in manual).length;
console.log(`Koblingstabel ${RACE} ${YEAR}: ${riders.length} holdet-ryttere · PCS: ${nAuto} auto + ${nMan} manuelt løst · ${nNone} uden PCS-rytter (startede ikke; ${nNoneMan} heraf dokumenteret i manual) · ${pcsWithoutHoldet.length} PCS-ryttere UMATCHET.`);
console.log(`Sæsonfiler: ${fAuto} auto + ${fMan} manuelt koblet · ${riderFilesUnused.length} sæsonfiler ikke koblet til en holdet-rytter.`);
if (pcsWithoutHoldet.length) { console.log('\nUMATCHEDE PCS-ryttere — forslag til "manual" (bekræft hvert ét!):'); for (const l of proposals) console.log(l); }
if (riderFilesUnused.length) { console.log('\nSæsonfiler uden kobling — forslag:'); for (const l of fileProposals) console.log(l); }

const text = JSON.stringify(out, null, 2) + '\n';
if (CHECK) {
  const cur = existsSync(outPath) ? readFileSync(outPath, 'utf8') : '';
  const stale = cur !== text;
  if (stale) console.log(`\n--check: ${outPath} er forældet i forhold til fixtures — kør npm run ridermap.`);
  process.exit(stale || pcsWithoutHoldet.length ? 1 : 0);
}
mkdirSync(dirname(outPath), { recursive: true });
writeFileSync(outPath, text);
console.log(`\n→ ${outPath}`);
