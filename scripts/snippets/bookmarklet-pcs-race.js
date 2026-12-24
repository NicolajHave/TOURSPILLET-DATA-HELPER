// scripts/snippets/bookmarklet-pcs-race.js — bogmærke: HENT HELT LØB (afsluttet
// etapeløb til flerløbs-backtesten, docs/BACKTEST_MULTI.md).
// Køres på en hvilken som helst PCS-side for løbet (…/race/{løb}/{år}/…).
// Åbner værktøjets indsend-fane med det samme (venter), og henter så fra samme
// domæne, ÉN side ad gangen med pause (CFG.delayMs, standard 1 s):
//   etapeoversigten (/stages) · startlisten (/startlist) · pr. etape:
//   etapesiden + -gc + -points + -kom + -youth.
// Fangsten: etaperesultat + GC-top-10 = capture() fra pcs-results.js (uændret,
// gennemprøvet), oversigten = captureStages() fra pcs-stages.js (uændret), og
// de ekstra felter = RACE_PCS fra pcs-race.js (UPRØVET mod rigtige sider —
// derfor en diagnose pr. etape: hvad blev fundet, hvad mangler, sidens tabeller).
// Fremdriften gemmes i denne browser (localStorage på procyclingstats.com), så
// "Stop" + nyt klik fortsætter, hvor den slap. Til sidst afleveres alt til
// indsend-fanen (postMessage), som sender i portioner. Ingen kode her.
(async () => {
  if (window.__tourspilletRace) { TS.say('"Hent helt løb" kører allerede i denne fane.'); return; }
  const target = TS.open('loeb'); // SYNKRONT i klikket — før noget await
  const m = location.pathname.match(/\/race\/([a-z0-9-]+)\/(\d{4})/);
  if (!m) { target.close(); TS.say('Kør bogmærket på en side for et løb på procyclingstats.com (adressen skal indeholde /race/løb/år).', 'red'); return; }
  window.__tourspilletRace = true;
  const slug = m[1], year = +m[2];
  const base = `/race/${slug}/${year}`;
  const KEY = `tourspillet-helt-loeb:${slug}:${year}`;
  const delayMs = CFG.delayMs || 1000;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  /*@CAPTURE pcs-race.js@*/

  // ---------- genoptag ----------
  let state = null;
  try { state = JSON.parse(localStorage.getItem(KEY) || 'null'); } catch (e) { state = null; }
  const resumed = !!(state && state.v === 1 && state.stages);
  if (!resumed) state = { v: 1, race: { slug, year }, overview: null, startlist: null, stages: {}, startedAt: new Date().toISOString() };
  let persist = true;
  const save = () => { if (!persist) return; try { localStorage.setItem(KEY, JSON.stringify(state)); } catch (e) { persist = false; } };

  // ---------- hentning: én side ad gangen, med pause ----------
  let last = 0, fetches = 0, stop = false, restart = false;
  const get = async (path) => {
    const wait = last + delayMs - Date.now();
    if (wait > 0) await sleep(wait);
    last = Date.now(); fetches++;
    try {
      const r = await fetch(path, { credentials: 'same-origin' });
      return { ok: r.ok, status: r.status, text: r.ok ? await r.text() : '' };
    } catch (e) { return { ok: false, status: 0, text: '' }; }
  };
  const parse = (html) => new DOMParser().parseFromString(html, 'text/html');
  const fakeLoc = (path) => ({ pathname: path, search: '', href: location.origin + path });
  // capture() fra pcs-results.js på en HENTET side: document/location/fetch gives som lokale navne
  const captureResult = async (doc, path, fetchFn) => {
    const document = doc, location = fakeLoc(path), fetch = fetchFn;
    /*@CAPTURE pcs-results.js@*/
    return capture();
  };
  const captureOverview = (doc, path) => {
    /*@CAPTURE pcs-stages.js@*/
    return captureStages(doc, fakeLoc(path));
  };

  // ---------- fremdrift ----------
  const box = TS.say('Hent helt løb: starter…');
  const line = document.createElement('div');
  box.textContent = ''; box.appendChild(line);
  const setLine = (t) => { line.textContent = t; };
  const stopBtn = TS.button('Stop', () => { stop = true; stopBtn.disabled = true; stopBtn.textContent = 'Stopper efter denne etape…'; });
  if (resumed) {
    setLine(`Fortsætter, hvor du slap (${Object.keys(state.stages).length} etaper hentet tidligere).`);
    TS.button('Start forfra i stedet', () => { try { localStorage.removeItem(KEY); } catch (e) { /* */ } stop = true; restart = true; persist = false; setLine('Det gemte er slettet. Tryk på bogmærket igen for at starte forfra.'); });
  }

  // ---------- 1. etapeoversigt + startliste ----------
  if (!state.overview) {
    setLine(`${slug} ${year}: henter etapeoversigten…`);
    const r = await get(`${base}/stages`);
    let ov = null, tables = [];
    if (r.ok) { const d = parse(r.text); tables = RACE_PCS.tableInventory(d); try { ov = captureOverview(d, `${base}/stages`); } catch (e) { ov = null; } if (d.querySelector(`a[href*="${year}/prologue"]`) && ov && !ov.stages.some((s) => s.stageNo === 0)) ov.stages.unshift({ stageNo: 0, date: null, distanceKm: null, parcoursType: null, discipline: 'itt', verticalM: null, profileScore: null }); }
    state.overview = { stages: ov ? ov.stages : [], status: r.status, tables };
    save();
  }
  if (!state.startlist && !stop) {
    setLine(`${slug} ${year}: henter startlisten…`);
    const r = await get(`${base}/startlist`);
    state.startlist = { riders: r.ok ? RACE_PCS.parseStartlist(parse(r.text)) : [], status: r.status };
    save();
  }
  let list = (state.overview && state.overview.stages) || [];
  if (!list.length) {
    // nødløsning: etape-links på den side, bogmærket blev kørt på
    const ns = [...new Set([...document.querySelectorAll(`a[href*="${base}/stage-"]`)].map((a) => +((a.getAttribute('href') || '').match(/stage-(\d+)/) || [])[1]).filter((n) => n >= 1 && n <= 30))].sort((a, b) => a - b);
    list = ns.map((n) => ({ stageNo: n, date: null, discipline: 'road' }));
    if (state.overview) state.overview.fallback = 'etape-links fra siden (oversigten gav ingen etaper)';
  }
  if (!list.length) {
    window.__tourspilletRace = false; target.close(); stopBtn.remove();
    TS.say(`Fandt ingen etaper for ${slug} ${year} (etapeoversigten svarede ${state.overview ? state.overview.status : '?'}). Åbn løbets etapeoversigt på PCS og prøv igen.`, 'red');
    return;
  }

  // ---------- 2. pr. etape ----------
  const isoOf = (ddmm) => { const x = String(ddmm || '').split(/[/.]/); return x.length >= 2 && x[0] && x[1] ? `${year}-${x[1].padStart(2, '0')}-${x[0].padStart(2, '0')}` : null; };
  const doStage = async (st) => {
    const N = st.stageNo;
    const sp = N === 0 ? `${base}/prologue` : `${base}/stage-${N}`;
    const pages = {}, tables = {}, notes = [];
    const cache = {};
    const cached = async (u) => { if (!cache[u]) { cache[u] = await get(u); pages[u] = cache[u].status; } return cache[u]; };
    const r = await cached(sp);
    const out = { race: { slug, year }, stage: { stageNo: N }, results: [], gc: null, gcSource: null };
    if (r.ok) {
      const doc = parse(r.text);
      tables.etape = RACE_PCS.tableInventory(doc);
      const shim = async (u) => { const x = await cached(u); return { ok: x.ok, status: x.status, text: async () => x.text }; };
      let cap = null;
      try { cap = await captureResult(doc, sp, shim); } catch (e) { notes.push('etaperesultat-fangst fejlede: ' + (e && e.message || e)); }
      if (cap) Object.assign(out, cap.out, { sourceUrl: location.origin + sp });
      const isTTT = st.discipline === 'ttt' || /team time trial|\bTTT\b/i.test(doc.title || '');
      const own = RACE_PCS.parseDate(doc), ovd = isoOf(st.date);
      out.stage.date = ovd || own; // oversigtens dato er den gennemprøvede
      if (own && ovd && own !== ovd) notes.push(`⚠ etapesiden siger dato ${own}, oversigten ${ovd}`);
      out.stage.discipline = isTTT ? 'ttt' : (st.discipline || null);
      out.stage.parcoursType = st.parcoursType || null;
      if (out.stage.distanceKm == null && st.distanceKm != null) out.stage.distanceKm = st.distanceKm;
      const g = RACE_PCS.parseGaps(doc);
      for (const row of out.results) { const x = g.bySlug[row.riderSlug]; if (x) Object.assign(row, x); }
      notes.push(g.note);
      if (isTTT) out.ttt = RACE_PCS.parseTeamTimes(doc);
      out.combativeSlug = RACE_PCS.parseCombative(doc);
      // stillinger efter etapen
      const resTop3 = out.results.filter((x) => x.rank != null).sort((a, b) => a.rank - b.rank).slice(0, 3).map((x) => x.riderSlug).join('|');
      const cls = {};
      for (const kind of ['gc', 'points', 'kom', 'youth']) {
        const u = kind === 'gc' && out.gcSource && /^\/race\//.test(out.gcSource) ? out.gcSource.split(' ')[0] : `${sp}-${kind}`;
        const x = await cached(u);
        if (!x.ok) { cls[kind] = { rows: null, note: `${u} svarede ${x.status}` }; notes.push(cls[kind].note); continue; }
        const d = parse(x.text);
        tables[kind] = RACE_PCS.tableInventory(d);
        const avoid = [resTop3]; for (const c of Object.values(cls)) if (c.rows && c.top3) avoid.push(c.top3); // aldrig samme tabel som to stillinger
        cls[kind] = RACE_PCS.parseStanding(d, kind, kind === 'gc' ? { matchNames: (out.gc || []).map((y) => y.name) } : { avoidTop3: avoid });
        notes.push(`${kind}: ${cls[kind].note}`);
      }
      out.gcFull = cls.gc.rows;
      out.classifications = { points: cls.points.rows, kom: cls.kom.rows, youth: cls.youth.rows };
      if (Object.values(cls).some((c) => c.ambiguous)) notes.push('⚠ mindst én stilling var tvetydig — tjek tabellerne');
    } else notes.push(`etapesiden ${sp} svarede ${r.status}`);
    // diagnose (serveren regner "mangler" ud igen — dette er til visning og fejlfinding)
    const ranked = out.results.filter((x) => x.rank != null).length;
    const isTTT = out.stage.discipline === 'ttt';
    const found = {
      ryttere: out.results.length, placeret: ranked,
      tidsafstande: out.results.filter((x) => typeof x.gapSec === 'number').length,
      klassement: out.gcFull ? out.gcFull.length : 0,
      point: out.classifications && out.classifications.points ? out.classifications.points.length : 0,
      bjerg: out.classifications && out.classifications.kom ? out.classifications.kom.length : 0,
      ungdom: out.classifications && out.classifications.youth ? out.classifications.youth.length : 0,
      holdtider: out.ttt ? out.ttt.length : 0,
      angrebsivrige: !!out.combativeSlug, dato: !!out.stage.date,
    };
    const missing = [];
    if (!ranked && !(isTTT && found.holdtider)) missing.push('resultat');
    if (!isTTT && ranked && found.tidsafstande < 0.8 * ranked) missing.push('tidsafstande');
    if (found.klassement < 10) missing.push('klassement');
    if (!found.point) missing.push('pointstilling');
    if (!found.bjerg) missing.push('bjergstilling');
    if (!found.ungdom) missing.push('ungdomsstilling');
    if (isTTT && !found.holdtider) missing.push('holdtider');
    if (!found.angrebsivrige) missing.push('mest angrebsivrige');
    if (!found.dato) missing.push('dato');
    out.diagnose = { complete: !missing.length, found, missing, notes, pages, tables };
    return out;
  };

  const todo = list.filter((s) => !state.stages[s.stageNo]);
  const t0 = Date.now(); let k = 0;
  for (const st of todo) {
    if (stop) break;
    k++;
    const left = Math.round(((todo.length - k + 1) * 5 * delayMs) / 60000 * 10) / 10;
    setLine(`${slug} ${year}: etape ${st.stageNo} (${list.length - todo.length + k}/${list.length}) · ${fetches} sider hentet · ca. ${left} min tilbage. Lad fanen være åben.`);
    state.stages[st.stageNo] = await doStage(st);
    save();
  }
  stopBtn.remove();
  window.__tourspilletRace = false;
  if (restart) { target.close(); TS.say('Det gemte er slettet. Tryk på bogmærket igen for at starte forfra.'); return; }
  const stages = Object.values(state.stages).sort((a, b) => a.stage.stageNo - b.stage.stageNo);
  const payload = { race: { slug, year }, overview: state.overview, startlist: state.startlist, stages, plannedStages: list.map((s) => s.stageNo), fetchedStages: stages.map((s) => s.stage.stageNo), capturedAt: new Date().toISOString() };
  const incomplete = stages.filter((s) => !s.diagnose.complete).length;
  const summary = `${stages.length}/${list.length} etaper hentet (${fetches} sider på ${Math.round((Date.now() - t0) / 1000)} s)${incomplete ? ` · ${incomplete} mangler felter (se diagnosen i værktøjets fane)` : ''}.`;
  const sendIt = async () => {
    TS.say(`${summary}\nAfleverer til værktøjet…`);
    if (await TS.deliver(target, 'pcs-race', payload, {})) { try { localStorage.removeItem(KEY); } catch (e) { /* */ } }
  };
  if (stop && stages.length < list.length) {
    TS.say(`Stoppet. ${summary}\n${persist ? 'Det hentede er gemt i denne browser — tryk på bogmærket igen for at fortsætte, hvor du slap.' : 'OBS: kunne ikke gemme fremdriften (for lidt plads) — send det hentede nu.'}`);
    TS.button('Send det hentede nu', sendIt);
    return;
  }
  await sendIt();
})();
