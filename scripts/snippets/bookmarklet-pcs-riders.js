// scripts/snippets/bookmarklet-pcs-riders.js — bogmærke: ryttertyper for hele
// startlisten. Bruges FØR næste løb (ryttertyper hentet efter et løb er
// lookahead i backtest — derfor sendes hentetidspunktet `capturedAt` med pr.
// rytter, og buildWeb --as-of advarer om filer hentet efter etapen).
//
// Køres på PCS-startlisten (…/race/{løb}/{år}/startlist). Henter rytternes
// sider fra samme domæne ÉN AD GANGEN med pause (ca. 1 pr. sekund), viser
// fremdrift og kan afbrydes. Udtrækket er PRÆCIS captureRider() fra
// scripts/snippets/pcs-rider.js (indsat ved markøren). Værktøjets indsend-fane
// åbnes med det samme og venter; til sidst afleveres alle ryttere dertil, og
// den sender dem i portioner. Ingen kode her.
(async () => {
  if (window.__tourspilletRiders) { TS.say('Ryttertype-hentningen kører allerede i denne fane.'); return; }
  const target = TS.open('ryttere'); // SYNKRONT i klikket — før noget await
  window.__tourspilletRiders = true;
  /*@CAPTURE pcs-rider.js@*/
  const delayMs = CFG.delayMs != null ? CFG.delayMs : 1000;
  const ym = location.pathname.match(/\/race\/[^/]+\/(\d{4})/);
  const season = CFG.season || (ym ? ym[1] : String(new Date().getFullYear()));
  const slugs = [];
  for (const a of document.querySelectorAll('a[href*="rider/"]')) {
    const slug = ((a.getAttribute('href') || '').split(/rider\/?/)[1] || '').split(/[/?#&]/)[0];
    if (/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug) && !slugs.includes(slug)) slugs.push(slug);
  }
  if (!slugs.length) { window.__tourspilletRiders = false; target.close(); TS.say('Ingen ryttere fundet. Kør bogmærket på løbets startliste på procyclingstats.com.', 'red'); return; }

  let stop = false;
  const got = [], failed = [];
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const status = TS.say('');
  const line = document.createElement('div');
  status.appendChild(line);
  const stopBtn = TS.button('Afbryd', () => { stop = true; stopBtn.disabled = true; stopBtn.textContent = 'Afbryder…'; });
  for (let i = 0; i < slugs.length && !stop; i++) {
    const t0 = Date.now();
    const url = `/rider/${slugs[i]}`;
    line.textContent = `Ryttertyper (${season}): ${i + 1}/${slugs.length} — ${slugs[i]}\n${got.length} hentet${failed.length ? `, ${failed.length} fejlet` : ''}. Lad fanen være åben.`;
    try {
      const resp = await fetch(url);
      if (!resp.ok) throw new Error(String(resp.status));
      const html = await resp.text();
      const doc = new DOMParser().parseFromString(html, 'text/html');
      const out = await captureRider(doc, url, location.origin + url, async (u) => (u === url ? html : null));
      if (!out) throw new Error('ingen resultattabel');
      out.results = out.results.filter((r) => !r.date || r.date.slice(0, 4) === season);
      got.push(out);
    } catch (e) { failed.push(`${slugs[i]} (${e && e.message || e})`); }
    const wait = delayMs - (Date.now() - t0);
    if (wait > 0 && i < slugs.length - 1) await sleep(wait);
  }
  stopBtn.remove();
  window.__tourspilletRiders = false;
  if (!got.length) { target.close(); TS.say(`Ingen ryttere kunne hentes.${failed.length ? `\nFejlet: ${failed.slice(0, 5).join(', ')}` : ''}`, 'red'); return; }

  TS.say(`${got.length} ryttere hentet${stop ? ' (afbrudt)' : ''}${failed.length ? `, ${failed.length} fejlet: ${failed.slice(0, 5).join(', ')}${failed.length > 5 ? ' …' : ''}` : ''}.\nAfleverer til værktøjet (det sender i portioner)…`);
  await TS.deliver(target, 'pcs-riders', got, {});
})();
