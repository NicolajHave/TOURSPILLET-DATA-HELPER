// scripts/snippets/bookmarklet-holdet.js — bogmærke: holdet-priser for i aften.
// Køres på holdet.dk (logget ind) eller direkte på nexus-app-fantasy.holdet.dk.
// Åbner værktøjets indsend-fane med det samme, henter spillets rytterliste
//   https://nexus-app-fantasy.holdet.dk/api/games/{gameId}/players
// (præcis formatet i fixtures/holdet/*.json: {items,_embedded,pageInfo}) og
// afleverer den til fanen. Etapenummeret regner serveren ud (eller spørger).
// CFG.gameId sættes på indsend-siden (618 = Touren 2026). Ingen kode her.
(async () => {
  const target = TS.open(); // SYNKRONT i klikket — før noget await
  const API_HOST = 'nexus-app-fantasy.holdet.dk';
  const apiUrl = `https://${API_HOST}/api/games/${CFG.gameId}/players`;
  TS.say(`Henter holdet-priser (spil ${CFG.gameId})…`);
  let data = null, why = '';
  try {
    const sameHost = location.hostname === API_HOST;
    const resp = await fetch(sameHost ? `/api/games/${CFG.gameId}/players` : apiUrl, { credentials: sameHost ? 'same-origin' : 'include', headers: { Accept: 'application/json' } });
    if (!resp.ok) why = `holdet svarede ${resp.status}${resp.status === 401 || resp.status === 403 ? ' — er du logget ind?' : ''}`;
    else data = await resp.json();
  } catch (e) { why = 'holdet.dk tillod ikke hentningen herfra'; }
  if (data && !(Array.isArray(data.items) && data.items.length)) { why = 'svaret indeholdt ingen ryttere — er du logget ind, og er spil-nummeret rigtigt?'; data = null; }
  if (data && data.pageInfo && data.pageInfo.hasNextPage) { why = 'holdet sendte kun første side af rytterlisten'; data = null; }
  if (!data) {
    target.close();
    if (location.hostname !== API_HOST) {
      // typisk CORS/CSP: på selve data-adressen virker bogmærket altid
      TS.say(`Kunne ikke hente priserne (${why}).\n\nÅbn data-siden og tryk på bogmærket igen dér.`, 'red');
      TS.button('Åbn data-siden', () => { location.href = apiUrl; });
    } else TS.say(`Kunne ikke hente priserne: ${why}.`, 'red');
    return;
  }
  TS.say(`${data.items.length} ryttere hentet — afleverer til værktøjet…`);
  await TS.deliver(target, 'holdet', data, { gameId: CFG.gameId });
})();
