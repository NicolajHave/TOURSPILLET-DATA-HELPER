/*!
 * logsync.js — gem loggen uden for browseren, så den er ens på telefon og computer.
 * Almindelig JS, ingen afhængigheder, intet byggetrin. Ejes af log-synk-laget; index.html skal kun kobles på.
 *
 * ── INTEGRATION (tre linjer i index.html, EFTER sidens egen kode, så localStorage-hjælperne findes) ──
 *
 *   <div id="logsync-status"></div>                       <!-- 1) et sted til statuslinjen, fx under loggen -->
 *   <script src="logsync.js"></script>
 *   <script>LogSync.init({ keys: ['paperTrades','myTeamPicks','excludedRiders','jerseyHolders','stateMeta','uiPrefs'],
 *            logKeys: ['paperTrades'],
 *            onRemoteChange: function (changedKeys) { renderLogs(); },
 *            mount: document.getElementById('logsync-status') });</script>
 *
 * Det er det hele. Siden skriver stadig til localStorage som før; LogSync opdager selv, når en synkroniseret
 * nøgle ændres (den pakker setItem/removeItem ind), og gemmer i baggrunden. onRemoteChange kaldes, når en
 * anden enhed har ændret noget, og localStorage allerede er opdateret — siden skal bare tegne sig selv igen.
 *
 * ── SÅDAN VIRKER DET ──
 *   Hver logpost får et fast id i feltet «_sid» første gang LogSync ser den (siden ignorerer feltet; det
 *   følger med i eksport, og sidens dubletkontrol ved import bruger det ikke). Posten bevarer id'et, også når
 *   kaptajn, hold eller udfald rettes. Poster uden id (fx fra en gammel eksportfil) genkendes på sidens egen
 *   dubletnøgle, hvis de svarer til en kendt post.
 *   Enheden husker, hvordan dokumentet så ud, da den sidst synkede (kun kontrolsummer), og sender KUN det,
 *   der er ændret siden — felt for felt. Serveren fletter selv: har ingen anden ændret det samme felt, vinder
 *   ændringen bare; har to enheder ændret samme felt, vinder den nyeste, og den anden værdi gemmes i
 *   dokumentets «conflicts». Svaret flettes tilbage i localStorage i ét synkront skridt, og det, siden har
 *   gemt, MENS synken ventede på nettet, lægges ovenpå — det sendes med næste synk.
 *   En slettet post genopstår ikke fra en gammel enhed. Er den rettet EFTER sletningen, lever den igen.
 *
 * ── HVILKE NØGLER ──
 *   paperTrades     beslutningsloggen (det der gik tabt sidste år). Flettes pr. post og pr. felt.
 *                   Mangler nøglen helt (ryddet browser), betyder det "ingen oplysning", ikke "alt slettet".
 *                   Kan værdien ikke læses (ødelagt), røres den ikke, og intet slettes på serveren.
 *   myTeamPicks     dit hold (trin 4) — samme hold på alle enheder.
 *   excludedRiders  ⚑-listen, jerseyHolders  trøjebærerne, stateMeta  noten om hvornår de blev sat.
 *   uiPrefs         indeholder banksaldoen, som du ellers skriver ind igen på hver enhed (sortering følger med).
 *   IKKE med: tourspilletSecret (koden må aldrig ligge på serveren), lastExport (gælder KUN denne enheds
 *   download), logsyncState/logsyncBackup (synk-lagerets eget bogholderi) og alt rent midlertidigt.
 *
 * ── API ──
 *   LogSync.init({ keys, logKeys?, onRemoteChange?, mount?, endpoint?, autoPush?, postKey?, debounceMs?, ... })
 *       keys           liste af localStorage-nøgler der synkroniseres
 *       logKeys        hvilke af dem der er lister af poster (flettes pr. post). Standard ['paperTrades']
 *       onRemoteChange fn(changedKeys) — se ovenfor (kan også tilføjes senere)
 *       mount          et element der får statuslinjen (kan også kaldes senere)
 *       endpoint       standard '/api/log'
 *       autoPush       standard true (opdager selv ændringer)
 *       postKey        fn(post) -> tekst; standard = sidens egen dubletkontrol (samme som logKey i index.html)
 *       debounceMs     standard 1500; pullIntervalMs standard 120000 (0 = aldrig)
 *       Returnerer LogSync. Starter en synk med det samme (hvis koden findes).
 *   LogSync.onRemoteChange(fn)      tilføj lytter
 *   LogSync.push()  -> Promise      "noget er ændret lokalt": samler kald i ~1,5 s og gemmer så.
 *   LogSync.flush() -> Promise      synk NU (uden forsinkelse)
 *   LogSync.pull()  -> Promise      hent og flet NU (gemmer også lokale ændringer, hvis der er nogen)
 *   LogSync.status() -> { state, lastSyncedAt, message }
 *       state: 'off' (ingen kode), 'synced', 'pending' (gemmer/afventer), 'offline', 'error',
 *              'not-configured' (serveren er ikke sat op); lastSyncedAt: ISO-tekst eller null
 *   LogSync.onStatusChange(fn)      fn(status) ved hver ændring
 *   LogSync.mount(element)          tegn statuslinjen (aria-live) i elementet
 *
 * Koden læses fra localStorage-nøglen «tourspilletSecret» (sættes på siden «Indsend data»). Mangler den, er
 * synk slået fra, og siden virker som før — localStorage er altid den primære kilde.
 *
 * Første gang en enhed synker (eller hvis dens bogholderi er væk), ved den ikke, hvor gamle dens egne data
 * er. Derfor udfylder de kun det, serveren ikke har; afviger en værdi, vinder serverens (enhedens egen gemmes
 * i localStorage-nøglen logsyncBackup og i dokumentets «conflicts»). Ingen post fjernes ved første synk.
 */
(function (root) {
  'use strict';

  // ───────────── kerne (spejl af src/logstore/merge.ts — holdes ens af test/logstore/client.test.ts) ─────────────
  var EPOCH = '1970-01-01T00:00:00.000Z';
  var BAD = { '__proto__': 1, 'constructor': 1, 'prototype': 1 };
  var ID_FIELD = '_sid', MAX_CONFLICTS = 100, ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
  function isObj(x) { return !!x && typeof x === 'object' && !Array.isArray(x); }
  function own(o, k) { return Object.prototype.hasOwnProperty.call(o, k); }
  function okKey(k) { return !own(BAD, k); }
  function okField(k) { return okKey(k) && k !== ID_FIELD; }
  function ts(x) { return (typeof x !== 'string' || isNaN(Date.parse(x))) ? EPOCH : new Date(x).toISOString(); }
  function rv(x) { return (typeof x === 'number' && Math.floor(x) === x && x >= 0) ? x : 0; }
  function canon(x) {
    if (Array.isArray(x)) return '[' + x.map(canon).join(',') + ']';
    if (isObj(x)) return '{' + Object.keys(x).sort().map(function (k) { return JSON.stringify(k) + ':' + canon(x[k]); }).join(',') + '}';
    return JSON.stringify(x === undefined ? null : x);
  }
  function emptyDoc() { return { schema: 2, fields: {}, logs: {}, conflicts: [] }; }
  function normCell(c) {
    if (!isObj(c)) return null;
    var out = { rev: rv(c.rev), at: ts(c.at) };
    if (own(c, 'v')) out.v = c.v === undefined ? null : c.v;
    return out;
  }
  function normalizeDoc(raw) {
    var doc = emptyDoc();
    if (!isObj(raw) || raw.schema !== 2) return doc;
    if (isObj(raw.fields)) Object.keys(raw.fields).forEach(function (k) {
      if (!okKey(k)) return;
      var c = normCell(raw.fields[k]);
      if (c) doc.fields[k] = c;
    });
    if (isObj(raw.logs)) Object.keys(raw.logs).forEach(function (k) {
      var c = raw.logs[k];
      if (!okKey(k) || !isObj(c)) return;
      var col = { posts: {}, tomb: {} };
      if (isObj(c.posts)) Object.keys(c.posts).forEach(function (id) {
        var p = c.posts[id];
        if (!okKey(id) || !ID_RE.test(id) || !isObj(p) || !isObj(p.f)) return;
        var cr = isObj(p.c) ? p.c : {};
        var rec = { c: { rev: rv(cr.rev), at: ts(cr.at), i: rv(cr.i) }, f: {} };
        Object.keys(p.f).forEach(function (f) {
          if (!okField(f)) return;
          var cell = normCell(p.f[f]);
          if (cell) rec.f[f] = cell;
        });
        col.posts[id] = rec;
      });
      if (isObj(c.tomb)) Object.keys(c.tomb).forEach(function (id) {
        var t = c.tomb[id];
        if (!okKey(id) || !ID_RE.test(id) || !isObj(t) || own(col.posts, id)) return;
        col.tomb[id] = { rev: rv(t.rev), at: ts(t.at), k: typeof t.k === 'string' ? t.k : '' };
      });
      doc.logs[k] = col;
    });
    if (Array.isArray(raw.conflicts)) raw.conflicts.slice(-MAX_CONFLICTS).forEach(function (x) {
      if (!isObj(x) || typeof x.key !== 'string') return;
      var c = { rev: rv(x.rev), at: ts(x.at), key: x.key, value: x.value === undefined ? null : x.value, why: typeof x.why === 'string' ? x.why : '' };
      if (typeof x.id === 'string') c.id = x.id;
      if (typeof x.field === 'string') c.field = x.field;
      doc.conflicts.push(c);
    });
    return doc;
  }
  function postValue(id, p) {
    var o = {};
    Object.keys(p.f).forEach(function (f) { if (own(p.f[f], 'v')) o[f] = p.f[f].v; });
    o[ID_FIELD] = id;
    return o;
  }
  function sortKey(id, p) {
    var s = p.f.savedAt && typeof p.f.savedAt.v === 'string' ? p.f.savedAt.v : '';
    return [s, p.c.at, p.c.rev, p.c.i, id];
  }
  function cmpKey(a, b) { for (var i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i] < b[i] ? -1 : 1; return 0; }
  function materializeLog(col) {
    if (!col) return [];
    return Object.keys(col.posts)
      .map(function (id) { return { id: id, k: sortKey(id, col.posts[id]) }; })
      .sort(function (a, b) { return cmpKey(a.k, b.k); })
      .map(function (x) { return postValue(x.id, col.posts[x.id]); });
  }

  // ───────────── klientens egne hjælpere ─────────────
  // Samme dubletkontrol som logKey i index.html (import af logfil): dato, etape, profil, kaptajner, hold, kandidat-hash.
  function defaultPostKey(l) {
    var h = 5381, c = JSON.stringify(l.candidates || []);
    for (var i = 0; i < c.length; i++) h = ((h * 33) ^ c.charCodeAt(i)) >>> 0;
    return [l.savedAt, l.stage, l.profile, l.modelCaptain, l.myTeam, l.myCaptain, (l.candidates || []).length, h].join('|');
  }
  // Kontrolsum af en værdi (to uafhængige 32-bit-summer + længde) — så enheden kan huske "sådan så det ud
  // ved sidste synk" uden at gemme hele loggen en gang til i localStorage.
  var GONE = '-';
  function sum(x) {
    var s = canon(x), h1 = 0x811c9dc5, h2 = 5381;
    for (var i = 0; i < s.length; i++) { var c = s.charCodeAt(i); h1 = Math.imul(h1 ^ c, 16777619); h2 = (Math.imul(h2, 33) ^ c) | 0; }
    return (h1 >>> 0).toString(36) + '.' + (h2 >>> 0).toString(36) + '.' + s.length.toString(36);
  }
  function newId() {
    var s = 'p', a = null;
    try { a = root.crypto.getRandomValues(new Uint8Array(12)); } catch (e) { a = null; }
    for (var i = 0; i < 12; i++) s += ((a ? a[i] : Math.floor(Math.random() * 256)) % 36).toString(36);
    return s + Date.now().toString(36);
  }
  function validId(x) { return typeof x === 'string' && /^p[0-9a-z]{6,40}$/.test(x); }
  function strip(p) { var o = {}; Object.keys(p).forEach(function (k) { if (k !== ID_FIELD) o[k] = p[k]; }); return o; }
  function withId(p, id) { var o = strip(p); o[ID_FIELD] = id; return o; }
  function keysOf(o) { return o ? Object.keys(o) : []; }
  function isEmpty(o) { for (var k in o) if (own(o, k)) return false; return true; }

  // ───────────── tilstand ─────────────
  var STATE_KEY = 'logsyncState', BACKUP_KEY = 'logsyncBackup', SECRET_KEY = 'tourspilletSecret';
  var OFF_TEXT = 'Kun gemt i denne browser · slå synk til under «Indsend data»';
  var cfg = null;
  var status = { state: 'off', lastSyncedAt: null, message: '' };
  var statusListeners = [], remoteListeners = [], mounts = [];
  var timer = null, retryTimer = null, intervalTimer = null, retryN = 0;
  var running = null, rerun = false, applying = 0, patched = false, startedEvents = false;

  function ls() { try { return root.localStorage; } catch (e) { return null; } }
  function lsGet(k) { try { return ls().getItem(k); } catch (e) { return null; } }
  function lsSet(k, v) { applying++; try { ls().setItem(k, v); return true; } catch (e) { return false; } finally { applying--; } }
  function lsDel(k) { applying++; try { ls().removeItem(k); return true; } catch (e) { return false; } finally { applying--; } }
  function nowIso() { return (cfg && cfg.now ? cfg.now() : new Date()).toISOString(); }
  function readSecret() {
    var s = lsGet(cfg ? cfg.secretKey : SECRET_KEY);
    if (!s) return '';
    s = s.trim();
    if (s.charAt(0) === '"') { try { s = String(JSON.parse(s)); } catch (e) { /* brug som den er */ } }
    return s;
  }
  function freshState(deviceId) {
    return { v: 2, deviceId: deviceId || ('enhed-' + newId().slice(1, 7)), everSynced: false, lastSyncedAt: null, version: 0, base: { fields: {}, logs: {} }, pend: { fields: {}, logs: {} } };
  }
  // Bogholderiet. Er det ødelagt eller i et gammelt format, starter enheden forfra som "første synk" —
  // det mister intet (første synk fjerner aldrig noget), det betyder bare, at serveren vinder ved tvivl.
  function loadState() {
    var s = null;
    try { s = JSON.parse(lsGet(STATE_KEY)); } catch (e) { s = null; }
    if (!isObj(s) || s.v !== 2 || !isObj(s.base) || !isObj(s.pend) || !isObj(s.base.fields) || !isObj(s.base.logs) || !isObj(s.pend.fields) || !isObj(s.pend.logs)) {
      return freshState(isObj(s) && typeof s.deviceId === 'string' ? s.deviceId : null);
    }
    s.everSynced = !!s.everSynced;
    s.version = rv(s.version);
    s.lastSyncedAt = typeof s.lastSyncedAt === 'string' ? s.lastSyncedAt : null;
    return s;
  }
  function saveState(s) { return lsSet(STATE_KEY, JSON.stringify(s)); }

  function setStatus(state, message) {
    status = { state: state, lastSyncedAt: status.lastSyncedAt, message: message || '' };
    notifyStatus();
  }
  function notifyStatus() {
    var snap = LogSync.status();
    statusListeners.slice().forEach(function (f) { try { f(snap); } catch (e) { /* ignorer */ } });
    mounts.forEach(renderMount);
  }

  // ───────────── statuslinje ─────────────
  function ago(iso) {
    var s = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 1000));
    if (s < 60) return 'lige nu';
    var m = Math.round(s / 60);
    if (m < 60) return 'for ' + m + ' min siden';
    var h = Math.round(m / 60);
    if (h < 24) return 'for ' + h + (h === 1 ? ' time' : ' timer') + ' siden';
    var d = Math.round(h / 24);
    return 'for ' + d + (d === 1 ? ' dag' : ' dage') + ' siden';
  }
  function statusText() {
    switch (status.state) {
      case 'synced': return 'Gemt på alle enheder' + (status.lastSyncedAt ? ' · ' + ago(status.lastSyncedAt) : '');
      case 'pending': return retryN === 0 ? 'Gemmer …' : 'Ikke gemt endnu — prøver igen';
      case 'offline': return 'Ikke gemt endnu — prøver igen (ingen forbindelse)';
      case 'error': return 'Ikke gemt endnu — prøver igen' + (status.message ? ' · ' + status.message : '');
      case 'not-configured': return 'Kun gemt i denne browser · serveren er ikke sat op endnu';
      default: return OFF_TEXT;
    }
  }
  function renderMount(el) {
    if (!el) return;
    var t = statusText();
    if (el.textContent !== t) el.textContent = t;
    el.setAttribute('data-state', status.state);
  }
  function mount(el) {
    if (!el) return LogSync;
    el.setAttribute('role', 'status');
    el.setAttribute('aria-live', 'polite');
    if (!el.style.fontSize) { el.style.fontSize = '.85em'; el.style.opacity = '.8'; }
    if (mounts.indexOf(el) < 0) mounts.push(el);
    renderMount(el);
    if (!mount._t) mount._t = setInterval(function () { mounts.forEach(renderMount); }, 30000);
    return LogSync;
  }

  // ───────────── se på localStorage ─────────────
  // observe(): læs de synkroniserede nøgler, giv nye poster et id (skrives straks tilbage), og noter
  // hvornår hver afvigelse fra sidste synk første gang blev set. Alt synkront — siden kan ikke nå at
  // skrive imens. Returnerer et "billede" af den lokale tilstand.
  //   opts.server: serverens dokument (kun ved første synk) — poster uden id matches også mod det.
  function observe(state, opts) {
    var now = nowIso(), view = { fields: {}, logs: {} }, server = opts && opts.server;
    cfg.keys.forEach(function (key) {
      var raw = lsGet(key), isLog = cfg.logKeys.indexOf(key) >= 0, parsed;
      if (raw == null) { (isLog ? view.logs : view.fields)[key] = { st: 'missing' }; }
      else {
        try { parsed = JSON.parse(raw); } catch (e) { parsed = undefined; }
        if (parsed === undefined) (isLog ? view.logs : view.fields)[key] = { st: 'bad' };
        else if (!isLog) view.fields[key] = { st: 'ok', value: parsed };
        else if (!Array.isArray(parsed) || parsed.some(function (p) { return !isObj(p); })) view.logs[key] = { st: 'bad' };
        else view.logs[key] = { st: 'ok', list: assignIds(state, key, parsed, server) };
      }
    });
    stamp(state, view, now);
    saveState(state);
    return view;
  }
  function assignIds(state, key, arr, server) {
    var seen = {}, need = [];
    arr.forEach(function (p, i) { var s = p[ID_FIELD]; if (validId(s) && !seen[s]) seen[s] = 1; else need.push(i); });
    if (need.length) {
      // Kendte poster, som ikke er i listen lige nu, kan genkendes på sidens dubletnøgle (fx en post, der er
      // blevet overskrevet af en gammel eksportfil uden id). Ellers får posten et nyt id.
      var cand = {}, add = function (id, k) { if (!seen[id] && k) (cand[k] || (cand[k] = [])).push(id); };
      var b = state.base.logs[key] || {};
      Object.keys(b).forEach(function (id) { add(id, b[id].k); });
      var sc = server && server.logs[key];
      if (sc) {
        Object.keys(sc.posts).forEach(function (id) { if (!b[id]) add(id, cfg.postKey(strip(postValue(id, sc.posts[id])))); });
        Object.keys(sc.tomb).forEach(function (id) { if (!b[id]) add(id, sc.tomb[id].k); });
      }
      need.forEach(function (i) {
        var k = cfg.postKey(strip(arr[i])), q = cand[k], id = null;
        while (q && q.length && !id) { var c = q.shift(); if (!seen[c]) id = c; }
        if (!id) id = newId();
        seen[id] = 1;
        arr[i] = withId(arr[i], id);
      });
      if (!lsSet(key, JSON.stringify(arr))) throw new Error('lager-fuldt');
    }
    return arr.map(function (p) { return { id: p[ID_FIELD], post: p }; });
  }
  function stamp(state, view, now) {
    var base = state.base, pend = state.pend;
    Object.keys(view.fields).forEach(function (key) {
      var v = view.fields[key];
      if (v.st === 'bad') return;
      var bh = base.fields[key], h = v.st === 'ok' ? sum(v.value) : GONE;
      if (bh === undefined && v.st === 'missing') { delete pend.fields[key]; return; }
      if (bh === h) { delete pend.fields[key]; return; }
      var p = pend.fields[key];
      if (!p || p.h !== h) pend.fields[key] = { at: now, h: h };
    });
    Object.keys(view.logs).forEach(function (key) {
      var v = view.logs[key];
      if (v.st !== 'ok') return;
      var b = base.logs[key] || {}, pl = pend.logs[key] || (pend.logs[key] = {}), here = {};
      v.list.forEach(function (x) {
        here[x.id] = 1;
        var bp = b[x.id], pp = pl[x.id] || { f: {} };
        delete pp.del;
        if (!pp.f) pp.f = {};
        if (!bp && !pp.at) pp.at = now;
        var names = {};
        Object.keys(x.post).forEach(function (f) { if (f !== ID_FIELD) names[f] = 1; });
        keysOf(bp && bp.f).forEach(function (f) { names[f] = 1; });
        keysOf(pp.f).forEach(function (f) { names[f] = 1; }); // også gamle noter, så de ryddes op
        Object.keys(names).forEach(function (f) {
          var h = own(x.post, f) ? sum(x.post[f]) : GONE;
          if (bp && (own(bp.f, f) ? bp.f[f] : GONE) === h) { delete pp.f[f]; return; }
          if (!bp && h === GONE) { delete pp.f[f]; return; }
          if (!pp.f[f] || pp.f[f].h !== h) pp.f[f] = { at: now, h: h };
        });
        if (bp && isEmpty(pp.f)) delete pl[x.id]; else pl[x.id] = pp;
      });
      Object.keys(b).forEach(function (id) { if (!here[id]) pl[id] = { del: (pl[id] && pl[id].del) || now, f: {} }; });
      Object.keys(pl).forEach(function (id) { if (!here[id] && !b[id]) delete pl[id]; });
    });
  }

  // Ændringer i forhold til sidste synk, som serveren skal have.
  function changesOf(state, view, weak) {
    var out = { fields: {}, logs: {} }, any = false, base = state.base, pend = state.pend, now = nowIso();
    Object.keys(view.fields).forEach(function (key) {
      var v = view.fields[key], p = pend.fields[key];
      if (v.st === 'bad' || !p) return;
      if (v.st === 'missing') { if (!weak && base.fields[key] !== undefined && base.fields[key] !== GONE) { out.fields[key] = { del: true, at: p.at }; any = true; } return; }
      out.fields[key] = weak ? { v: v.value, at: p.at, weak: true } : { v: v.value, at: p.at };
      any = true;
    });
    Object.keys(view.logs).forEach(function (key) {
      var v = view.logs[key];
      if (v.st !== 'ok') return;
      var b = base.logs[key] || {}, pl = pend.logs[key] || {}, up = {}, del = {}, n = 0;
      v.list.forEach(function (x, i) {
        var bp = b[x.id], pp = pl[x.id];
        if (bp && !pp) return;
        var u = { post: strip(x.post), at: (pp && pp.at) || now, i: i };
        if (weak) u.weak = true;
        else if (bp) {
          var set = {}, unset = {};
          Object.keys(pp.f).forEach(function (f) { if (own(x.post, f)) set[f] = pp.f[f].at; else unset[f] = pp.f[f].at; });
          if (isEmpty(set) && isEmpty(unset)) return;
          u.set = set; if (!isEmpty(unset)) u.unset = unset;
        }
        up[x.id] = u; n++;
      });
      if (!weak) Object.keys(pl).forEach(function (id) { if (pl[id].del && b[id]) { del[id] = { at: pl[id].del, k: b[id].k }; n++; } });
      if (n) { out.logs[key] = {}; if (!isEmpty(up)) out.logs[key].up = up; if (!isEmpty(del)) out.logs[key].del = del; any = true; }
    });
    return any ? out : null;
  }

  // ───────────── serverens svar ind i localStorage ─────────────
  // Ét synkront skridt: læs localStorage igen, tag serverens udgave af alt det, der IKKE er ændret lokalt,
  // mens synken ventede, og læg det, der er ændret imens, ovenpå. Så kan ingen lokal ændring gå tabt.
  function absorb(state, sent, doc, version) {
    var now = observe(state), changed = [], oldBase = state.base;
    cfg.keys.forEach(function (key) {
      if (cfg.logKeys.indexOf(key) >= 0) { if (absorbLog(key, sent.logs[key], now.logs[key], doc.logs[key], oldBase.logs[key] || {})) changed.push(key); }
      else if (absorbField(key, sent.fields[key], now.fields[key], doc.fields[key])) changed.push(key);
    });
    // ny base = serverens dokument
    var nb = { fields: {}, logs: {} };
    Object.keys(doc.fields).forEach(function (k) { nb.fields[k] = own(doc.fields[k], 'v') ? sum(doc.fields[k].v) : GONE; });
    Object.keys(doc.logs).forEach(function (k) {
      var col = doc.logs[k], m = nb.logs[k] = {};
      Object.keys(col.posts).forEach(function (id) {
        var p = col.posts[id], f = {};
        Object.keys(p.f).forEach(function (n) { if (own(p.f[n], 'v')) f[n] = sum(p.f[n].v); });
        m[id] = { k: cfg.postKey(strip(postValue(id, p))), f: f };
      });
    });
    state.base = nb; state.version = version; state.everSynced = true; state.lastSyncedAt = nowIso();
    observe(state); // stempler igen mod den nye base (det, der stadig afviger, sendes næste gang)
    return changed;
  }
  function sameField(a, b) {
    if (!a || !b || a.st !== b.st) return false;
    return a.st !== 'ok' || canon(a.value) === canon(b.value);
  }
  function absorbField(key, sent, cur, cell) {
    if (!cur || cur.st === 'bad' || !cell) return false;
    if (!sameField(sent, cur)) return false;              // ændret lokalt imens: lokal værdi bliver (sendes næste gang)
    if (own(cell, 'v')) {
      if (cur.st === 'ok' && canon(cur.value) === canon(cell.v)) return false;
      return lsSet(key, JSON.stringify(cell.v));
    }
    if (cur.st === 'missing') return false;
    return lsDel(key);
  }
  function absorbLog(key, sent, cur, col, oldBase) {
    if (!cur || cur.st === 'bad') return false;           // ødelagt: rør den ikke
    var serverList = materializeLog(col), tomb = (col && col.tomb) || {};
    var result;
    if (cur.st === 'missing') {
      if (!serverList.length) return false;                // ingen oplysning lokalt og intet på serveren
      result = serverList;
    } else {
      var sentMap = {}, curMap = {}, inServer = {};
      if (sent && sent.st === 'ok') sent.list.forEach(function (x) { sentMap[x.id] = x.post; });
      cur.list.forEach(function (x) { curMap[x.id] = x.post; });
      result = [];
      serverList.forEach(function (sp) {
        var id = sp[ID_FIELD]; inServer[id] = 1;
        var c = curMap[id], s = sentMap[id];
        if (!c) { if (!s) result.push(sp); return; }       // ikke lokalt: ny fra serveren (eller slettet her imens)
        if (s && canon(c) === canon(s)) { result.push(sp); return; } // uændret imens: serverens udgave
        if (!s) { result.push(c); return; }                // kom til lokalt imens
        var m = strip(sp), names = {};                     // ændret imens: lokale feltændringer ovenpå
        Object.keys(c).forEach(function (f) { names[f] = 1; });
        Object.keys(s).forEach(function (f) { names[f] = 1; });
        Object.keys(names).forEach(function (f) {
          if (f === ID_FIELD) return;
          var hc = own(c, f), hs = own(s, f);
          if (hc === hs && (!hc || canon(c[f]) === canon(s[f]))) return;
          if (hc) m[f] = c[f]; else delete m[f];
        });
        result.push(withId(m, id));
      });
      cur.list.forEach(function (x) {
        if (inServer[x.id]) return;
        var s = sentMap[x.id];
        // Serveren har den ikke. Fjern den kun, hvis serveren bevidst har fjernet den (gravsten, eller den var
        // kendt af serveren før), og den ikke er rørt lokalt imens. Ellers bliver den og sendes igen.
        var gone = !!tomb[x.id] || !!oldBase[x.id];
        if (gone && s && canon(s) === canon(x.post)) return;
        result.push(x.post);
      });
    }
    var raw = lsGet(key), curParsed = null;
    try { curParsed = JSON.parse(raw); } catch (e) { curParsed = null; }
    if (raw != null && canon(curParsed) === canon(result)) return false;
    if (!lsSet(key, JSON.stringify(result))) throw new Error('lager-fuldt');
    return true;
  }

  // ───────────── netværk ─────────────
  function call(method, body, query) {
    var f = cfg.fetch || root.fetch.bind(root);
    var ctl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    var to = ctl ? setTimeout(function () { ctl.abort(); }, 20000) : null;
    var opt = { method: method, cache: 'no-store', headers: { authorization: 'Bearer ' + readSecret() } };
    if (body) { opt.body = JSON.stringify(body); opt.headers['content-type'] = 'application/json'; }
    if (ctl) opt.signal = ctl.signal;
    return f(cfg.endpoint + (query || ''), opt).then(function (r) {
      return r.text().then(function (t) { var j = null; try { j = JSON.parse(t); } catch (e) { /* ikke JSON */ } return { status: r.status, json: j }; });
    }).finally(function () { if (to) clearTimeout(to); });
  }

  function fail(state, message, retry) {
    status = { state: state, lastSyncedAt: status.lastSyncedAt, message: message || '' };
    notifyStatus();
    if (retry) scheduleRetry();
    return false;
  }
  function scheduleRetry() {
    if (retryTimer) return;
    retryN++;
    var wait = Math.min(300000, 5000 * Math.pow(3, Math.min(retryN - 1, 4)));
    retryTimer = setTimeout(function () { retryTimer = null; run(); }, wait);
  }
  // Fælles fejlhåndtering af et svar. Returnerer null hvis svaret er brugbart, ellers resultatet af fail().
  function bad(r) {
    if (r.status === 503 && r.json && r.json.configured === false) return fail('not-configured', r.json.message || 'Serveren er ikke sat op.', false);
    if (r.status === 401) return fail('error', 'Koden passer ikke', false);
    if (r.status === 413) return fail('error', 'Loggen er for stor til at blive gemt', false);
    return fail('error', 'Serveren svarede uventet (' + r.status + ')', true);
  }
  function notifyRemote(changed) {
    if (changed.length) remoteListeners.slice().forEach(function (f) { try { f(changed); } catch (e) { /* ignorer */ } });
  }
  function backupFirstSync(view, server) {
    var backup = {};
    Object.keys(view.fields).forEach(function (k) {
      var v = view.fields[k], c = server.fields[k];
      if (v.st === 'ok' && c && own(c, 'v') && canon(c.v) !== canon(v.value)) backup[k] = v.value;
    });
    if (isEmpty(backup)) return;
    var old = {};
    try { old = JSON.parse(lsGet(BACKUP_KEY)) || {}; } catch (e) { old = {}; }
    if (!isObj(old)) old = {};
    Object.keys(backup).forEach(function (k) { old[k] = backup[k]; });
    lsSet(BACKUP_KEY, JSON.stringify(old));
  }

  async function runOnce() {
    if (!readSecret()) { setStatus('off', ''); return false; }
    if (status.state !== 'pending') setStatus('pending', '');
    for (var attempt = 0; attempt < 6; attempt++) {
      var state = loadState(), view, changes, r, server = null, version;
      try {
        if (!state.everSynced) {
          // Første synk: hent først, så egne poster uden id kan genkendes, og serveren vinder ved tvivl.
          try { r = await call('GET'); } catch (e) { return fail('offline', 'Ingen forbindelse', true); }
          if (r.status !== 200 || !r.json || r.json.version === undefined) return bad(r);
          server = normalizeDoc(r.json.doc); version = rv(r.json.version);
          state = loadState();
          if (state.everSynced) continue;                    // en anden fane nåede det imens
          view = observe(state, { server: server });
          backupFirstSync(view, server);
          changes = changesOf(state, view, true);
          if (!changes) { var ch = absorb(state, view, server, version); saveState(state); notifyRemote(ch); if (done()) break; continue; }
        } else {
          view = observe(state);
          changes = changesOf(state, view, false);
          if (!changes) {
            // Intet at sende: spørg kun "er der nyt?" — medmindre loggen mangler lokalt (ryddet), så hentes alt.
            var needAll = cfg.logKeys.some(function (k) { return view.logs[k] && view.logs[k].st === 'missing' && !isEmpty(state.base.logs[k] || {}); });
            try { r = await call('GET', null, needAll ? '' : '?known=' + state.version); } catch (e) { return fail('offline', 'Ingen forbindelse', true); }
            if (r.status !== 200 || !r.json || r.json.version === undefined) return bad(r);
            if (r.json.unchanged && rv(r.json.version) === state.version) { if (done()) break; continue; }
            if (rv(r.json.version) < state.version) { resetState(); continue; } // serveren er nulstillet: send alt igen
            state = loadState();
            var ch = absorb(state, view, normalizeDoc(r.json.doc), rv(r.json.version)); saveState(state); notifyRemote(ch);
            if (done()) break;
            continue;
          }
        }
        var base = server ? version : state.version;
        try { r = await call('PUT', { baseVersion: base, changes: changes, device: state.deviceId }); } catch (e) { return fail('offline', 'Ingen forbindelse', true); }
        if (r.status === 409 && r.json && r.json.reset) { resetState(); continue; }
        if (r.status === 409) continue;                        // serveren var optaget: prøv igen
        if (r.status !== 200 || !r.json || r.json.version === undefined) return bad(r);
        state = loadState();
        var ch = absorb(state, view, normalizeDoc(r.json.doc), rv(r.json.version)); saveState(state); notifyRemote(ch);
        if (done()) break;                                     // ellers: der kom noget til imens — send det
      } catch (e) {
        if (e && e.message === 'lager-fuldt') return fail('error', 'Browserens lager er fuldt — download loggen', false);
        throw e;
      }
    }
    var st = loadState();
    var left = st.everSynced ? changesOf(st, observe(st), false) : true;
    if (left) return fail('error', 'Kunne ikke blive færdig — prøver igen', true);
    retryN = 0; if (retryTimer) { clearTimeout(retryTimer); retryTimer = null; }
    status = { state: 'synced', lastSyncedAt: st.lastSyncedAt, message: '' };
    notifyStatus();
    return true;
  }
  // Er der intet tilbage at sende?
  function done() { var st = loadState(); return st.everSynced && !changesOf(st, observe(st), false); }
  function resetState() { var s = loadState(); var f = freshState(s.deviceId); saveState(f); }

  function run() {
    if (!cfg) return Promise.resolve(false);
    if (running) { rerun = true; return running; }
    running = runOnce().catch(function () { return fail('error', 'Uventet fejl', true); }).then(function (ok) {
      running = null;
      if (rerun) { rerun = false; return run(); }
      return ok;
    });
    return running;
  }

  // Kaldes synkront, når siden skriver en synkroniseret nøgle: giv nye poster id og noter tidspunktet.
  function noteLocalChange() {
    if (!cfg || !readSecret()) return;
    try { observe(loadState()); } catch (e) { /* fx fuldt lager: prøves igen ved næste synk */ }
  }

  // ───────────── offentligt API ─────────────
  var LogSync = {
    init: function (opts) {
      opts = opts || {};
      cfg = {
        keys: (opts.keys || []).slice(), logKeys: opts.logKeys || ['paperTrades'], endpoint: opts.endpoint || '/api/log',
        postKey: opts.postKey || defaultPostKey, autoPush: opts.autoPush !== false, debounceMs: opts.debounceMs == null ? 1500 : opts.debounceMs,
        pullIntervalMs: opts.pullIntervalMs == null ? 120000 : opts.pullIntervalMs, fetch: opts.fetch, now: opts.now, secretKey: opts.secretKey || SECRET_KEY,
      };
      if (opts.onRemoteChange) remoteListeners.push(opts.onRemoteChange);
      if (opts.mount) mount(opts.mount);
      var st = loadState(); status.lastSyncedAt = st.lastSyncedAt;
      if (cfg.autoPush && !patched && root.Storage && root.Storage.prototype) {
        patched = true;
        var P = root.Storage.prototype, set = P.setItem, del = P.removeItem;
        var hook = function (store, k) { if (!applying && cfg && store === ls() && cfg.keys.indexOf(String(k)) >= 0) { noteLocalChange(); LogSync.push(); } };
        P.setItem = function (k) { var r = set.apply(this, arguments); hook(this, k); return r; };
        P.removeItem = function (k) { var r = del.apply(this, arguments); hook(this, k); return r; };
      }
      if (!startedEvents && root.addEventListener) {
        startedEvents = true;
        root.addEventListener('online', function () { if (cfg) run(); });
        root.addEventListener('storage', function (e) { if (cfg && e && cfg.keys.indexOf(e.key) >= 0) LogSync.push(); }); // anden fane
        if (root.document) root.document.addEventListener('visibilitychange', function () { if (cfg && root.document.visibilityState === 'visible' && readSecret()) run(); });
      }
      if (intervalTimer) clearInterval(intervalTimer);
      if (cfg.pullIntervalMs > 0) intervalTimer = setInterval(function () { if (!root.document || root.document.visibilityState !== 'hidden') { if (readSecret() && !running) run(); } }, cfg.pullIntervalMs);
      if (!readSecret()) setStatus('off', ''); else run();
      return LogSync;
    },
    push: function () {
      if (!cfg) return Promise.resolve(false);
      if (!readSecret()) { setStatus('off', ''); return Promise.resolve(false); }
      if (status.state !== 'pending') setStatus('pending', '');
      return new Promise(function (resolve) {
        if (timer) clearTimeout(timer);
        timer = setTimeout(function () { timer = null; run().then(resolve); }, cfg.debounceMs);
      });
    },
    flush: function () { if (timer) { clearTimeout(timer); timer = null; } return run(); },
    pull: function () { return run(); },
    status: function () { return { state: status.state, lastSyncedAt: status.lastSyncedAt, message: status.message }; },
    onRemoteChange: function (fn) { if (typeof fn === 'function') remoteListeners.push(fn); return LogSync; },
    onStatusChange: function (fn) { if (typeof fn === 'function') statusListeners.push(fn); return LogSync; },
    mount: mount,
    _internal: { normalizeDoc: normalizeDoc, materializeLog: materializeLog, canon: canon, defaultPostKey: defaultPostKey, sum: sum,
      pending: function () { var st = loadState(); return st.everSynced ? changesOf(st, observe(st), false) : 'aldrig synket'; } },
  };
  root.LogSync = LogSync;
})(typeof window !== 'undefined' ? window : globalThis);
