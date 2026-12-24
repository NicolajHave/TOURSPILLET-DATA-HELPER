// scripts/snippets/pcs-race.js (v1) — fangst af de EKSTRA felter til et helt
// løb (flerløbs-backtesten, docs/BACKTEST_MULTI.md "Datakrav"): tidsafstande og
// bonussekunder, fuldt klassement, trøjeklassementer (point/bjerg/ungdom),
// holdtider ved holdtidskørsel, mest angrebsivrige, dato og startliste.
//
// ADVARSEL: alt herunder er SKREVET UDEN at have set PCS' sider. Derfor:
//   · tabeller findes på INDHOLD (rytter-/hold-links) og kolonneoverskrifter,
//     aldrig på position;
//   · hvert felt er valgfrit — findes det ikke, bliver det null, og det står i
//     diagnosen (tableInventory), så første rigtige forsøg kan rette selektorerne.
// Det gennemprøvede (etaperesultat + GC-top-10) kommer fra capture() i
// pcs-results.js og etapeoversigten fra captureStages() i pcs-stages.js.
//
// Bruges af "Hent helt løb"-bogmærket (scripts/snippets/bookmarklet-pcs-race.js,
// bygget af scripts/buildBookmarklets.ts). Kør filen i konsollen på en PCS-side
// for at se, hvad fangsten finder på netop den side (intet sendes).
(() => {
  // >>> CAPTURE (genbruges uændret af bogmærket — ret kun her)
  const RACE_PCS = (() => {
    const clean = (s) => String(s || '').replace(/\s+/g, ' ').trim();
    // synlig tekst: PCS skjuler ofte ekstra værdier (fx den fulde tid) i skjulte spans
    const visibleText = (el) => {
      if (!el) return '';
      const c = el.cloneNode(true);
      for (const h of c.querySelectorAll('.hide, .hidden, [hidden], [style*="display:none"], [style*="display: none"]')) h.remove();
      return clean(c.textContent);
    };
    const slugOf = (a, kind) => ((a.getAttribute('href') || '').split(kind === 'team' ? /team\/?/ : /rider\/?/)[1] || '').split(/[/?#&]/)[0];
    const headCells = (t) => {
      const tr = t.querySelector('thead tr') || t.querySelector('tr');
      return tr ? [...tr.children].map((c) => clean(c.textContent)) : [];
    };
    const bodyRows = (t) => [...t.querySelectorAll('tbody tr')].filter((tr) => tr.querySelector('td'));
    const col = (head, re) => head.findIndex((h) => re.test(h));

    /** Oversigt over sidens tabeller (til diagnosen). */
    const tableInventory = (doc) => [...doc.querySelectorAll('table')].map((t, i) => ({
      i,
      head: headCells(t).filter(Boolean).slice(0, 14).join(' | ').slice(0, 160),
      rows: bodyRows(t).length,
      riders: t.querySelectorAll('a[href*="rider/"]').length,
      teams: t.querySelectorAll('a[href*="team/"]').length,
      where: (() => { const p = t.closest('[class], [id]'); return p ? clean(`${p.tagName.toLowerCase()}${p.id ? '#' + p.id : ''}.${String(p.className || '').split(/\s+/).slice(0, 3).join('.')}`).slice(0, 60) : ''; })(),
    })).filter((x) => x.rows > 0);

    /** "4:12:03" / "0:12" / "+0:12" / "12" → sekunder; ",," / "s.t." / "" → null (= samme tid som rækken før). */
    const parseTime = (txt) => {
      const t = clean(txt).replace(/^\+/, '');
      if (!t || /^(,,|s\.?t\.?|-)$/i.test(t)) return null;
      const m = t.match(/(\d+):(\d{1,2})(?::(\d{1,2}))?/);
      if (m) return m[3] != null ? (+m[1]) * 3600 + (+m[2]) * 60 + (+m[3]) : (+m[1]) * 60 + (+m[2]);
      if (/^\d+$/.test(t)) return +t;
      return null;
    };
    const timeCell = (tr, idx) => {
      if (idx >= 0 && tr.children[idx]) return visibleText(tr.children[idx]);
      // ingen "Time"-overskrift: sidste celle med et tidsformat
      const cells = [...tr.children].map(visibleText).filter((x) => /\d+:\d{2}|^,,$/.test(x));
      return cells.length ? cells[cells.length - 1] : '';
    };

    /** Største tabel med rytter-links uden 'Prev' (= etaperesultatet, samme idé som capture()). */
    const resultTable = (doc) => {
      const ts = [...doc.querySelectorAll('table')].map((t) => ({ t, n: t.querySelectorAll('a[href*="rider/"]').length, head: headCells(t) })).filter((x) => x.n > 0);
      if (!ts.length) return null;
      const maxN = Math.max(...ts.map((x) => x.n));
      const big = ts.filter((x) => x.n >= Math.min(20, maxN) && x.n >= maxN * 0.5);
      return (big.find((x) => !x.head.some((h) => /^prev$/i.test(h))) || big[0]).t;
    };

    /** Tidsafstand (gapSec) og bonussekunder (bonusSec) pr. rytter i etaperesultatet. */
    const parseGaps = (doc) => {
      const t = resultTable(doc);
      if (!t) return { bySlug: {}, note: 'ingen resultattabel' };
      const head = headCells(t);
      const iTime = col(head, /^time$/i), iBon = col(head, /^bon/i);
      const bySlug = {};
      let winner = null, prev = null, n = 0, back = 0;
      for (const tr of bodyRows(t)) {
        const a = tr.querySelector('a[href*="rider/"]');
        if (!a) continue;
        const lead = clean(tr.children[0] && tr.children[0].textContent);
        if (!/^\d+$/.test(lead)) continue; // DNF o.l. har ingen tid
        let v = parseTime(timeCell(tr, iTime));
        let gap;
        if (winner == null) { winner = v; gap = 0; } // vinderens celle = samlet tid
        else if (v == null) gap = prev; // ",," = samme tid som rækken før
        else gap = v >= winner ? v - winner : v; // samlet tid eller afstand
        if (gap == null) continue;
        if (prev != null && gap < prev) back++;
        prev = gap;
        const row = { gapSec: Math.max(0, gap) };
        if (iBon >= 0) { const b = (visibleText(tr.children[iBon]).match(/\d+/) || [])[0]; if (b) row.bonusSec = +b; }
        bySlug[slugOf(a, 'rider')] = row;
        n++;
      }
      // afstanden vokser med placeringen; gør den ikke, er det en forkert kolonne
      if (back > 3) return { bySlug: {}, n: 0, note: `tidskolonnen er ikke stigende (${back} brud) — forkastet` };
      return { bySlug, n, note: `tid fra kolonne ${iTime >= 0 ? `"${head[iTime]}"` : '(ingen "Time" — sidste tidscelle)'}${iBon >= 0 ? `, bonus fra "${head[iBon]}"` : ''}` };
    };

    /** Rækker fra en stillingstabel. kind: 'gc' | 'youth' (tid) eller 'points' | 'kom' (point). */
    const standingRows = (t, kind) => {
      const head = headCells(t);
      const iTime = col(head, /^time$/i);
      const iPts = col(head, /^(pnt|pts|points?)$/i);
      const out = [];
      let lead = null, prev = null;
      for (const tr of bodyRows(t)) {
        const a = tr.querySelector('a[href*="rider/"]');
        const rk = clean(tr.children[0] && tr.children[0].textContent);
        if (!a || !/^\d+$/.test(rk)) continue;
        const teamA = tr.querySelector('a[href*="team/"]');
        const r = { rank: +rk, riderSlug: slugOf(a, 'rider'), name: clean(a.textContent), team: teamA ? clean(teamA.textContent) : null };
        if (kind === 'points' || kind === 'kom') {
          const cell = iPts >= 0 ? visibleText(tr.children[iPts]) : '';
          const p = (cell.match(/^\d+/) || [])[0];
          r.points = p != null ? +p : null;
        } else {
          let v = parseTime(timeCell(tr, iTime));
          if (lead == null) { lead = v; r.gapSec = 0; } else { const g = v == null ? prev : lead != null && v >= lead ? v - lead : v; r.gapSec = g; }
          prev = r.gapSec;
        }
        out.push(r);
      }
      return out;
    };
    const KIND_WORDS = { gc: /\bgc\b|general|overall/i, points: /points?|sprint|green/i, kom: /\bkom\b|mountain|climb|polka/i, youth: /youth|young|white/i };
    const isStanding = (t) => headCells(t).some((h) => /^prev$/i.test(h));
    /** Find stillingen af typen `kind` på en hentet side. `avoidTop3` = top-3-navne, der IKKE må vælges (etaperesultatet o.l.). */
    const normName = (x) => clean(x).toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z ]/g, '').split(/\s+/).filter(Boolean).sort().join(' ');
    const parseStanding = (doc, kind, opts) => {
      const o = opts || {};
      const want = (o.matchNames || []).slice(0, 3).map(normName).join('|');
      const cands = [...doc.querySelectorAll('table')].filter((t) => t.querySelectorAll('a[href*="rider/"]').length >= 3);
      const scored = cands.map((t) => {
        const rows = standingRows(t, kind);
        // kontekst = klasser/id på tabellen og 3 niveauer op + overskriften lige før.
        // IKKE tabellens egen tekst: kolonnen "Points" findes i både point- og bjergstillingen
        const up = [t]; while (up.length < 4 && up[up.length - 1].parentElement && up[up.length - 1].parentElement !== doc.body) up.push(up[up.length - 1].parentElement);
        const before = up.slice(0, 2).map((e) => e.previousElementSibling).filter((e) => e && !e.querySelector('table') && !/^table$/i.test(e.tagName) && clean(e.textContent).length <= 60);
        const ctx = [...up.map((e) => `${e.id || ''} ${e.className || ''}`), ...before.map((e) => clean(e.textContent))].join(' ');
        const hidden = up.some((e) => /(^|\s)(hide|hidden)(\s|$)/i.test(e.className || '')); // skjult fane = en anden stilling end sidens egen
        const top3 = rows.slice(0, 3).map((r) => r.riderSlug).join('|');
        const hasPts = rows.some((r) => r.points != null);
        let score = 0;
        if (isStanding(t)) score += 2;
        if (hidden) score -= 1;
        if (KIND_WORDS[kind].test(ctx)) score += 3;
        if ((kind === 'points' || kind === 'kom') && hasPts) score += 2;
        if ((kind === 'gc' || kind === 'youth') && rows.some((r) => r.gapSec > 0)) score += 1;
        if (o.avoidTop3 && o.avoidTop3.includes(top3)) score -= 10;
        if (want && rows.slice(0, 3).map((r) => normName(r.name)).join('|') === want) score += 10;
        return { t, rows, score, top3 };
      }).filter((x) => x.rows.length >= 3).sort((a, b) => b.score - a.score);
      if (!scored.length) return { rows: null, note: `ingen stillingstabel (${kind})`, ambiguous: false };
      const best = scored[0];
      const ambiguous = scored.length > 1 && scored[1].score === best.score && scored[1].top3 !== best.top3;
      // hellere "mangler" (gul) end en forkert tabel: tvetydig, uden point/tid, eller
      // et klassement, der ikke svarer til capture()'s top-10 → ingen rækker
      const valueOk = kind === 'points' || kind === 'kom' ? best.rows.every((r) => r.points != null) : best.rows.some((r) => r.gapSec > 0);
      const matchOk = !want || best.rows.slice(0, 3).map((r) => normName(r.name)).join('|') === want;
      const ok = best.score >= 0 && !ambiguous && valueOk && matchOk;
      return { rows: ok ? best.rows : null, note: `${scored.length} kandidater, valgt score ${best.score}${ambiguous ? ' ⚠ tvetydig' : ''}${!valueOk ? ' ⚠ ingen point/tid i tabellen' : ''}${!matchOk ? ' ⚠ svarer ikke til GC-top-3' : ''}${ok ? '' : ' → forkastet'}`, ambiguous, top3: best.top3 };
    };

    /** Holdtidskørsel: holdrangering med tider (tabel med hold-links og tider). */
    const parseTeamTimes = (doc) => {
      let best = null;
      for (const t of doc.querySelectorAll('table')) {
        const head = headCells(t);
        const iTime = col(head, /^time$/i);
        const rows = [];
        for (const tr of bodyRows(t)) {
          const ta = tr.querySelector('a[href*="team/"]');
          const rk = clean(tr.children[0] && tr.children[0].textContent);
          if (!ta || tr.querySelector('a[href*="rider/"]') || !/^\d+$/.test(rk)) continue;
          rows.push({ rank: +rk, team: clean(ta.textContent), timeText: timeCell(tr, iTime) });
        }
        if (rows.length >= 3 && (!best || rows.length > best.length)) best = rows;
      }
      if (!best) return null;
      let lead = null, prev = null;
      return best.map((r) => {
        const v = parseTime(r.timeText);
        let g;
        if (lead == null) { lead = v; g = 0; } else g = v == null ? prev : lead != null && v >= lead ? v - lead : v;
        prev = g;
        return { rank: r.rank, team: r.team, gapSec: g };
      });
    };

    /** Mest angrebsivrige: rytter-link nær teksten "combativ". */
    const parseCombative = (doc) => {
      const els = [...doc.querySelectorAll('li, div, p, span, tr')].filter((e) => /combativ/i.test(e.textContent || '') && (e.textContent || '').length < 300);
      els.sort((a, b) => (a.textContent || '').length - (b.textContent || '').length);
      for (const e of els) {
        const a = e.querySelector('a[href*="rider/"]') || (e.nextElementSibling && e.nextElementSibling.querySelector && e.nextElementSibling.querySelector('a[href*="rider/"]'));
        if (a) return slugOf(a, 'rider');
      }
      return null;
    };

    const MONTHS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
    /** Etapens dato som ISO (yyyy-mm-dd) fra sidens tekst. */
    const parseDate = (doc) => {
      const txt = clean(doc.body ? doc.body.textContent : '');
      const iso = txt.match(/Date:?\s*(20\d\d-\d\d-\d\d)/i);
      if (iso) return iso[1];
      const m = txt.match(/Date:?\s*(\d{1,2})(?:st|nd|rd|th)?\s+([A-Za-z]{3})[a-z]*\s+(20\d\d)/i);
      if (m && MONTHS[m[2].toLowerCase()]) return `${m[3]}-${String(MONTHS[m[2].toLowerCase()]).padStart(2, '0')}-${m[1].padStart(2, '0')}`;
      return null;
    };

    /** Startlisten: rytter-links i dokument-orden; holdet = seneste hold-link før rytteren. */
    const parseStartlist = (doc) => {
      const out = [], seen = new Set();
      let team = null;
      for (const a of doc.querySelectorAll('a[href*="team/"], a[href*="rider/"]')) {
        const href = a.getAttribute('href') || '';
        if (/team\//.test(href) && !/rider\//.test(href)) { const t = clean(a.textContent); if (t) team = t; continue; }
        const slug = slugOf(a, 'rider');
        if (!slug || seen.has(slug)) continue;
        seen.add(slug);
        out.push({ riderSlug: slug, name: clean(a.textContent), team });
      }
      return out;
    };

    return { tableInventory, parseTime, parseGaps, parseStanding, parseTeamTimes, parseCombative, parseDate, parseStartlist, standingRows, resultTable };
  })();
  // <<< CAPTURE
  const inv = RACE_PCS.tableInventory(document);
  console.log('Tabeller på siden (send til Claude, hvis "Hent helt løb" mangler felter):');
  console.table(inv);
  const gaps = RACE_PCS.parseGaps(document);
  console.log(`Tidsafstande: ${gaps.n ?? 0} ryttere (${gaps.note}).`);
  for (const k of ['gc', 'points', 'kom', 'youth']) {
    const s = RACE_PCS.parseStanding(document, k);
    console.log(`${k}: ${s.rows ? s.rows.length + ' rækker, top-3 ' + s.rows.slice(0, 3).map((r) => r.name).join(' · ') : '—'} (${s.note})`);
  }
  const ttt = RACE_PCS.parseTeamTimes(document);
  console.log(`Holdtider: ${ttt ? ttt.length + ' hold' : '—'} · Angrebsivrige: ${RACE_PCS.parseCombative(document) || '—'} · Dato: ${RACE_PCS.parseDate(document) || '—'}`);
})();
