// scripts/snippets/bookmarklet-common.js — fælles kode for de tre bogmærker.
// Bygges ind i hvert bogmærke af scripts/buildBookmarklets.ts. CFG = {origin,
// gameId} sættes af public/indsend.html. Bogmærket kender IKKE koden
// (TOURSPILLET_SECRET) — den findes kun i værktøjets eget localStorage og i Vercel.
//
// Transport: ved klikket åbnes værktøjets indsend-side i en ny fane SYNKRONT
// (før noget await, ellers blokeres vinduet). Når data er hentet, og
// indsend-siden har sagt "klar", afleveres de med postMessage til netop det
// vindue (targetOrigin = værktøjets origin). Indsend-siden sender selv til
// /api/ingest og viser kvitteringen.
// Nødvej: kommer "klar" ikke (fx fordi siden afbryder forbindelsen til det
// åbnede vindue), kopieres dataene (uden kode) til udklipsholderen, og
// indsend-fanen viser "Indsæt her".
const TS = (() => {
  const page = CFG.origin + '/indsend.html';

  // Lille besked-boks på siden (kun textContent — ingen HTML fra data).
  let box = null;
  const say = (text, tone) => {
    if (!box) {
      box = document.createElement('div');
      box.setAttribute('data-tourspillet', '1');
      box.style.cssText = 'position:fixed;z-index:2147483647;top:12px;right:12px;max-width:min(420px,92vw);font:16px/1.4 system-ui,sans-serif;'
        + 'background:#1b1b1b;color:#fff;padding:14px 16px;border-radius:12px;box-shadow:0 6px 24px rgba(0,0,0,.35);white-space:pre-wrap';
      (document.body || document.documentElement).appendChild(box);
    }
    box.style.background = tone === 'red' ? '#b3261e' : tone === 'green' ? '#0f7b3e' : '#1b1b1b';
    box.textContent = text;
    return box;
  };
  const button = (label, onClick) => {
    const b = document.createElement('button');
    b.type = 'button'; b.textContent = label;
    b.style.cssText = 'display:block;margin-top:10px;font:inherit;font-weight:600;padding:10px 14px;border:0;border-radius:8px;background:#fff;color:#1b1b1b;cursor:pointer';
    b.addEventListener('click', onClick);
    if (!box) say('');
    box.appendChild(b);
    return b;
  };

  /** Åbn indsend-fanen NU (synkront i klikket) og lyt efter dens "klar"/"modtaget". */
  const open = (hint) => {
    let win = null;
    try { win = window.open(page + '#modtag' + (hint ? '-' + hint : ''), '_blank'); } catch (e) { win = null; }
    const state = { ready: false, ack: false };
    window.addEventListener('message', (e) => {
      if (!win || e.source !== win || e.origin !== CFG.origin) return;
      const d = e.data;
      if (d && d.type === 'tourspillet-klar') state.ready = true;
      if (d && d.type === 'tourspillet-modtaget') state.ack = true;
    });
    const wait = (key, ms) => new Promise((resolve) => {
      if (state[key]) return resolve(true);
      const t0 = Date.now();
      const check = () => {
        if (state[key]) return resolve(true);
        if (!win || win.closed || Date.now() - t0 > ms) return resolve(false);
        setTimeout(check, 150);
      };
      check();
    });
    return { win, wait, close: () => { try { if (win && !win.closed) win.close(); } catch (e) { /* ok */ } } };
  };

  const envelope = (kind, payload, extra) => JSON.stringify(Object.assign({ tourspillet: 1, kind }, extra || {}, { payload }));

  const fallback = async (kind, payload, extra, target, why) => {
    const text = envelope(kind, payload, extra);
    let copied = false;
    try { await navigator.clipboard.writeText(text); copied = true; } catch (e) { copied = false; }
    const tabOpen = !!(target && target.win && !target.win.closed);
    say(`${why}\n\n${copied ? 'Dataene er kopieret.' : 'Tryk "Kopiér data".'} Indsæt dem på indsend-siden ("Indsæt her").`, 'red');
    button('Kopiér data', async () => {
      try { await navigator.clipboard.writeText(text); say('Kopieret ✓ — indsæt på indsend-siden.', 'green'); } catch (e) { ta.focus(); ta.select(); }
    });
    if (!tabOpen) button('Åbn indsend-siden', () => window.open(page + '#indsaet', '_blank'));
    const ta = document.createElement('textarea');
    ta.value = text; ta.readOnly = true;
    ta.style.cssText = 'display:block;width:100%;height:90px;margin-top:10px;font:12px monospace;color:#000';
    box.appendChild(ta);
  };

  /** Aflevér data til indsend-fanen (efter håndtryk); ellers nødvejen. */
  const deliver = async (target, kind, payload, extra, keepBox) => {
    if (target.win && !target.win.closed && await target.wait('ready', 6000)) {
      target.win.postMessage(Object.assign({ type: 'tourspillet-data', kind }, extra || {}, { payload }), CFG.origin);
      if (await target.wait('ack', 5000)) {
        if (!keepBox) {
          say('Afleveret ✓ — se kvitteringen i værktøjets fane.', 'green');
          setTimeout(() => { if (box) { box.remove(); box = null; } }, 6000);
        }
        return true;
      }
    }
    await fallback(kind, payload, extra, target, target.win ? 'Værktøjets fane svarede ikke (siden tillod ikke direkte aflevering).' : 'Værktøjets fane kunne ikke åbnes (pop-up blokeret?).');
    return false;
  };

  return { say, button, open, deliver, fallback };
})();
