// scripts/golden/capture.ts
// GYLDENT FACIT for fladen (public/index.html): kører den byggede side headless
// og gemmer motorens output som JSON, så en omstrukturering kan bevises
// adfærdsbevarende (diff = 0).
//
// Dækker:
//   - kandidat-tabellen for ALLE 21 TdF-etaper med rutens profil (alle ryttere
//     i fuld præcision fra window._field + top-50-tabellens HTML, «Dagens svar»,
//     advarsler, udsyn og window._decision)
//   - transfer-evaluator, hold-rådgiver ("Find bedste skifter") og turnerings-
//     tjek for et FAST hold på 8 på fire etaper af forskellig type
//   - beslutningslog → auto-evaluering ved reload (stageEvalCore + facitCore),
//     manuel etape-evaluering og facit (evalValue) + aftenkortet «Etape X lukket»
//
// Siden har to visninger (morgen/aften) og foldede «Avanceret»-sektioner; scriptet
// vælger visning med #mode-morning/#mode-evening og folder alle <details> ud,
// så de faste id'er kan betjenes. Holdet vælges via søgefeltet (#teamsearch).
//
// Forudsætning: `npm run build:web` (siden læser public/data/*.json + engine.js).
//
//   npm run golden:capture            → skriver artifacts/golden/golden.json
//   npm run golden:check              → kører igen og diff'er mod den gemte fil
//   tsx scripts/golden/capture.ts --out <fil> | --check <fil>
//
// Playwright er forudinstalleret globalt (NODE_PATH) — installeres IKKE i repoet.
import { createRequire } from 'node:module';
import { createServer } from 'node:http';
import { readFile, writeFileSync, readFileSync, mkdirSync } from 'node:fs';
import { join, extname, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const PUBLIC = join(ROOT, 'public');
const DEFAULT_OUT = join(ROOT, 'artifacts/golden/golden.json');

// Fast hold (alle aktive i det bundtede after-18-snapshot) + kaptajn/bank.
const TEAM = ['Tadej Pogacar', 'Paul Seixas', 'Remco Evenepoel', 'Jasper Philipsen', 'Isaac Del Toro', 'Mads Pedersen', 'Richard Carapaz', 'Thomas Pidcock'];
const MY_CAPTAIN = 'Remco Evenepoel';
const BANK = '500000';
const TRANSFER = { sell: 'Mads Pedersen', buy: 'Olav Kooij' };
// fire etaper af forskellig type: TTT, break, sprint, mountain
const ADVISOR_STAGES = [1, 4, 5, 14];
const LOG_STAGE = 5;

function serve(root: string): Promise<{ port: number; close: () => void }> {
  const types: Record<string, string> = { '.html': 'text/html', '.json': 'application/json', '.js': 'text/javascript', '.css': 'text/css' };
  const srv = createServer((req, res) => {
    let p = decodeURIComponent((req.url || '/').split('?')[0]);
    if (p.endsWith('/')) p += 'index.html';
    const fp = join(root, p);
    readFile(fp, (e, d) => {
      if (e) { res.writeHead(404); res.end(); return; }
      res.writeHead(200, { 'Content-Type': types[extname(fp)] || 'application/octet-stream' });
      res.end(d);
    });
  });
  return new Promise((r) => srv.listen(0, '127.0.0.1', () => r({ port: (srv.address() as any).port, close: () => srv.close() })));
}

const ROW_FIELDS = ['name', 'personId', 'team', 'own', 'price', 'strength', 'hasForm', 'ex', 'form', 'predRank', 'teamRank', 'fitP', 'twp', 'evDet', 'pDnf', 'evPlace', 'sigma', 'pWin', 'pTop15', 'ev', 'lev', 'perMio', 'gcDay'];
const stripDates = (s: string) => s.replace(/\d{4}-\d{2}-\d{2}/g, '<dato>');

async function capture(): Promise<any> {
  const { chromium } = require('playwright');
  const srv = await serve(PUBLIC);
  const browser = await chromium.launch();
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  const errors: string[] = [];
  page.on('pageerror', (e: Error) => errors.push(e.message));
  const url = `http://127.0.0.1:${srv.port}/index.html`;
  const ready = async () => {
    await page.goto(url);
    await page.waitForFunction(() => (document.getElementById('snap') as HTMLTextAreaElement).value.trim().length > 0
      && document.querySelectorAll('#stagepick option').length > 5, null, { timeout: 30000 });
  };
  // vælg visning (klik på omskifteren) og fold alle sektioner ud
  const prep = async (mode: 'morning' | 'evening') => {
    await page.click(`#mode-${mode}`);
    await page.evaluate(() => document.querySelectorAll('details').forEach((d) => { (d as HTMLDetailsElement).open = true; }));
  };
  await ready();
  await prep('morning');
  const out: any = { meta: await page.$eval('#meta', (e: Element) => e.textContent), stages: {}, advisor: {}, log: {} };

  const html = (sel: string) => page.$eval(sel, (e: Element) => e.innerHTML);
  const text = (sel: string) => page.$eval(sel, (e: Element) => e.textContent);
  const selectStage = async (N: number) => {
    await page.selectOption('#stagepick', String(N));
    await page.click('#go');
  };

  for (let N = 1; N <= 21; N++) {
    await selectStage(N);
    const rec: any = {
      profile: await page.$eval('#profile', (e: any) => e.value),
      horizon: await page.evaluate(() => ['h1', 'h2', 'h3'].map((id) => (document.getElementById(id) as HTMLSelectElement).value)),
      rows: await page.evaluate((F: string[]) => (window as any)._field.map((r: any) => Object.fromEntries(F.map((k) => [k, r[k] === undefined ? '__undef' : r[k]]))), ROW_FIELDS),
      decision: await page.evaluate(() => (window as any)._decision),
      table: await html('#tbl tbody'),
      today: await html('#today'),
      breakwarn: await html('#breakwarn'),
      exline: await text('#exline'),
      status: await text('#status'),
      outlook: await html('#outlook'),
    };
    out.stages[N] = rec;
    console.log(`E${N} ${rec.profile} kaptajn=${rec.decision.modelCaptain} (${rec.rows.length} ryttere)`);
  }

  // fast hold via søgefeltet (skriv navn → Enter) + bank + kaptajn
  for (const name of TEAM) {
    await page.fill('#teamsearch', name);
    await page.press('#teamsearch', 'Enter');
  }
  const picked = await page.evaluate(() => JSON.parse(localStorage.getItem('myTeamPicks') || '[]'));
  if (JSON.stringify(picked) !== JSON.stringify(TEAM)) throw new Error('holdet blev ikke valgt korrekt: ' + JSON.stringify(picked));
  await page.fill('#advbank', BANK);
  for (const N of ADVISOR_STAGES) {
    await selectStage(N);
    await page.selectOption('#mycaptain', MY_CAPTAIN);
    // transfer-evaluator
    await page.fill('#sellX', TRANSFER.sell);
    await page.fill('#buyY', TRANSFER.buy);
    await page.click('#evalgo');
    const transfer = { html: await html('#tout'), status: await text('#tstatus'), last: await page.evaluate(() => (window as any)._lastTransfer) };
    // rådgiver
    await page.click('#advgo');
    const advisor = { html: await html('#advout'), status: await text('#advstatus'), top3: await page.evaluate(() => (window as any)._advice) };
    // turneringstjek (asynkron via setTimeout)
    await page.evaluate(() => { (window as any)._tournamentRes = null; });
    await page.click('#tourgo');
    await page.waitForFunction(() => (window as any)._tournamentRes && /^OK/.test(document.getElementById('tourstatus')!.textContent || ''), null, { timeout: 60000 });
    const tournament = {
      html: await html('#tourout'),
      result: await page.evaluate(() => { const r = (window as any)._tournamentRes; return { profile: r.profile, oppEv: r.oppEv, myCap: r.myCap.name, my: r.my.map((x: any) => x.name), captains: r.captains }; }),
      summary: await page.evaluate(() => (window as any)._tournament),
    };
    out.advisor[N] = { profile: await page.$eval('#profile', (e: any) => e.value), transfer, advisor, tournament };
    console.log(`rådgiver E${N}: ${advisor.status}`);
  }

  // beslutningslog for én etape → manuel etape-eval + facit → reload → auto-eval
  await selectStage(LOG_STAGE);
  await page.selectOption('#mycaptain', MY_CAPTAIN);
  await page.click('#savelog');
  await prep('evening');
  const stageJson = readFileSync(join(ROOT, `fixtures/pcs/tour-de-france-2026-stage-${LOG_STAGE}.json`), 'utf8');
  await page.fill('#stageresult', stageJson);
  await page.click('#evalstage');
  out.log.evalStage = { html: await html('#evalout'), status: await text('#evalstatus') };
  await page.click('#evalvalue');
  out.log.evalValue = { html: await html('#valueout'), status: await text('#valuestatus') };
  // ny post uden evaluering → reload → autoEvaluateLogs()
  await page.evaluate(() => {
    const L = JSON.parse(localStorage.getItem('paperTrades') || '[]');
    const fresh = JSON.parse(JSON.stringify(L[0])); delete fresh.evaluation; delete fresh.realized; fresh.outcome = '';
    L.push(fresh); localStorage.setItem('paperTrades', JSON.stringify(L));
  });
  await ready();
  out.log.mode = await page.evaluate(() => (document.getElementById('view-evening') as HTMLElement).hidden ? 'morning' : 'evening');
  out.log.evening = { title: await text('#closed-h'), html: stripDates(await html('#closed')) };
  out.log.banner = await html('#autoevalbanner');
  out.log.table = stripDates(await html('#logtbl tbody'));
  out.log.paperTrades = await page.evaluate(() => {
    const L = JSON.parse(localStorage.getItem('paperTrades') || '[]');
    for (const l of L) { delete l.savedAt; if (l.evaluation) delete l.evaluation.evaluatedAt; if (l.realized) delete l.realized.evaluatedAt; }
    return L;
  });
  out.pageErrors = errors;
  await browser.close();
  srv.close();
  return out;
}

function diff(a: any, b: any, path: string, acc: string[]) {
  if (acc.length > 40) return;
  if (typeof a !== typeof b || Array.isArray(a) !== Array.isArray(b) || (a === null) !== (b === null)) { acc.push(`${path}: ${JSON.stringify(a)?.slice(0, 120)} ≠ ${JSON.stringify(b)?.slice(0, 120)}`); return; }
  if (a && typeof a === 'object') {
    const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
    for (const k of keys) diff(a[k], b[k], `${path}.${k}`, acc);
    return;
  }
  if (!Object.is(a, b)) acc.push(`${path}: ${JSON.stringify(a)?.slice(0, 200)} ≠ ${JSON.stringify(b)?.slice(0, 200)}`);
}

const args = process.argv.slice(2);
const checkIdx = args.indexOf('--check');
const outIdx = args.indexOf('--out');
const result = await capture();
if (result.pageErrors.length) console.log('SIDEFEJL:', result.pageErrors);
if (checkIdx >= 0) {
  const file = args[checkIdx + 1] || DEFAULT_OUT;
  const golden = JSON.parse(readFileSync(file, 'utf8'));
  const acc: string[] = [];
  diff(golden, JSON.parse(JSON.stringify(result)), '$', acc);
  if (acc.length) { console.log(`PARITET FEJLET: ${acc.length}${acc.length > 40 ? '+' : ''} afvigelser mod ${file}`); acc.forEach((x) => console.log('  ' + x)); process.exit(1); }
  console.log(`PARITET OK: diff = 0 mod ${file}`);
} else {
  const file = outIdx >= 0 ? args[outIdx + 1] : DEFAULT_OUT;
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(result));
  console.log(`gyldent facit skrevet: ${file}`);
}
