// No-lookahead backtest: for hver etape N maskeres viden om etape >= N i en
// arbejdskopi (PCS-resultater/gc tømmes — stage-metadata (km/hm/ps, = preview)
// bevares; holdet-snapshots >= N slettes), build:web køres i kopien, fladen
// køres headless for etape N, og window._decision gemmes.
const { execSync } = require('child_process');
const fs = require('fs');
const http = require('http');
const path = require('path');
const { chromium } = require('playwright');
const ORIG = '/home/user/TOURSPILLET-DATA-HELPER/fixtures';
const WORK = '/tmp/claude-0/s/421864840801/scratchpad/quant/repo';
const OUTD = '/tmp/claude-0/s/421864840801/scratchpad/quant/out/B_decisions';
fs.mkdirSync(OUTD, { recursive: true });
const stagesArg = process.argv[2] ? process.argv[2].split(',').map(Number) : Array.from({ length: 18 }, (_, i) => i + 1);

function prepare(N) {
  execSync(`rm -rf ${WORK}/fixtures/pcs ${WORK}/fixtures/holdet && cp -r ${ORIG}/pcs ${ORIG}/holdet ${WORK}/fixtures/`);
  for (let s = N; s <= 21; s++) {
    const f = `${WORK}/fixtures/pcs/tour-de-france-2026-stage-${s}.json`;
    if (!fs.existsSync(f)) continue;
    const j = JSON.parse(fs.readFileSync(f, 'utf8'));
    fs.writeFileSync(f, JSON.stringify({ race: j.race, stage: j.stage, results: [], note: 'masked for backtest' }));
  }
  for (const x of fs.readdirSync(`${WORK}/fixtures/holdet`)) {
    const m = x.match(/^tour-de-france-2026-after-stage-(\d+)\.json$/);
    if (m && +m[1] >= N) fs.unlinkSync(`${WORK}/fixtures/holdet/${x}`);
  }
  fs.rmSync(`${WORK}/public/data`, { recursive: true, force: true });
  const log = execSync(`cd ${WORK} && npx tsx scripts/buildWeb.ts`, { encoding: 'utf8' });
  return log;
}

function serve(root) {
  const types = { '.html': 'text/html', '.json': 'application/json', '.js': 'text/javascript', '.css': 'text/css' };
  const srv = http.createServer((req, res) => {
    let p = decodeURIComponent(req.url.split('?')[0]); if (p.endsWith('/')) p += 'index.html';
    const fp = path.join(root, p);
    fs.readFile(fp, (e, d) => { if (e) { res.writeHead(404); res.end(); return; } res.writeHead(200, { 'Content-Type': types[path.extname(fp)] || 'application/octet-stream' }); res.end(d); });
  });
  return new Promise((r) => srv.listen(0, () => r(srv)));
}

(async () => {
  const srv = await serve(`${WORK}/public`);
  const port = srv.address().port;
  const browser = await chromium.launch();
  for (const N of stagesArg) {
    const t0 = Date.now();
    const log = prepare(N);
    const ctx = await browser.newContext();
    const page = await ctx.newPage();
    page.on('pageerror', (e) => console.log(`E${N} pageerror`, e.message));
    await page.goto(`http://localhost:${port}/index.html`);
    await page.waitForFunction(() => document.getElementById('snap').value.trim().length > 0 && document.querySelectorAll('#stagepick option').length > 5, null, { timeout: 30000 });
    await page.selectOption('#stagepick', String(N));
    const prof = await page.$eval('#profile', (e) => e.value);
    await page.click('#go');
    await page.waitForFunction(() => window._decision && window._decision.candidates && window._decision.candidates.length > 0, null, { timeout: 60000 });
    const dec = await page.evaluate(() => window._decision);
    const meta = await page.$eval('#meta', (e) => e.textContent);
    const tableTop = await page.$$eval('#tbl tbody tr', (trs) => trs.slice(0, 15).map((tr) => tr.children[1].textContent));
    const capline = await page.$eval('#capline', (e) => e.textContent);
    fs.writeFileSync(`${OUTD}/E${N}.json`, JSON.stringify({ N, profileUI: prof, meta, capline, tableTop, buildLog: log, ...dec }));
    console.log(`E${N} ${prof} cap=${dec.modelCaptain} cands=${dec.candidates.length} ${(Date.now() - t0) / 1000}s | ${meta.slice(0, 120)}`);
    await ctx.close();
  }
  await browser.close();
  srv.close();
})();
