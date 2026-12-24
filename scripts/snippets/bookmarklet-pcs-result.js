// scripts/snippets/bookmarklet-pcs-result.js — bogmærke: aftenens etaperesultat.
// Køres på PCS-etapesiden (…/race/{løb}/{år}/stage-N). Åbner værktøjets
// indsend-fane med det samme. Fangsten er PRÆCIS capture() fra
// scripts/snippets/pcs-results.js (indsat af byggetrinnet ved markøren, inkl.
// GC-fangsten); i stedet for copy() afleveres resultatet til fanen. Løb, år og
// etape kommer fra sidens adresse. Ingen kode her.
(async () => {
  const target = TS.open(); // SYNKRONT i klikket — før noget await
  TS.say('Læser etaperesultatet…');
  /*@CAPTURE pcs-results.js@*/
  let cap = null;
  try { cap = await capture(); } catch (e) { cap = null; }
  if (!cap || !cap.results.length) {
    target.close();
    TS.say('Ingen resultattabel fundet. Er du på etapens resultatside på procyclingstats.com?', 'red');
    return;
  }
  const { out, results, race, stageNo, gc } = cap;
  if (!race.slug || stageNo == null) {
    target.close();
    TS.say('Kunne ikke læse løb og etape fra adressen. Åbn selve etapesiden (…/stage-12) og prøv igen.', 'red');
    return;
  }
  const top = results.filter((r) => r.rank != null).sort((a, b) => a.rank - b.rank).slice(0, 3).map((r) => `${r.rank}. ${r.riderName}`).join(' · ');
  TS.say(`Etape ${stageNo}: ${results.length} ryttere (${top})${gc ? '' : ' — uden samlet stilling'}. Afleverer…`);
  await TS.deliver(target, 'pcs-result', out, {});
})();
