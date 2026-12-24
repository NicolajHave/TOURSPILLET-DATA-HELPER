// Navne-matching (nameKey/fuzzyKey/matchForm) + evaluering (spearman,
// stageEvalCore, facitCore).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { nameKey, fuzzyKey, matchForm, prepareSnap, spearman, stageEvalCore, facitCore, facitWindow, type FormSnapshot } from '../../src/engine';

// ---------------- nameKey / fuzzyKey ----------------
test('nameKey: diakritik, store/små bogstaver, bindestreg og token-orden normaliseres', () => {
  assert.equal(nameKey('POGAČAR Tadej'), nameKey('Tadej Pogacar'));
  assert.equal(nameKey('del Toro Isaac'), nameKey('Isaac Del Toro'));
  assert.equal(nameKey('Derek Gee-West'), 'derek gee west');
  // ø/æ/ß/ł translittereres som PCS' slugs (før: blev til mellemrum → "ren renskjold s w")
  assert.equal(nameKey('Søren Wærenskjold'), 'soren waerenskjold');
  assert.equal(nameKey('Søren Wærenskjold'), nameKey('soren-waerenskjold'.replace(/-/g, ' ')));
  assert.equal(nameKey('TRÆEN Torstein'), nameKey('torstein traeen'));
  assert.equal(nameKey('Michał Kwiatkowski'), nameKey('michal kwiatkowski'));
  assert.equal(nameKey('Stefan Küng'), 'kung stefan');
  assert.equal(nameKey('Søren Kragh Andersen'), 'andersen kragh soren');
});

test('fuzzyKey: "PIDCOCK Tom" ↔ "Thomas Pidcock" (kortform, delte tokens + initial)', () => {
  const list = [nameKey('PIDCOCK Tom'), nameKey('VINGEGAARD Jonas'), nameKey('POGAČAR Tadej')];
  assert.equal(fuzzyKey(nameKey('Thomas Pidcock'), list), nameKey('PIDCOCK Tom'));
  // og omvendt (holdet-listen som opslag)
  assert.equal(fuzzyKey(nameKey('PIDCOCK Tom'), [nameKey('Thomas Pidcock'), nameKey('Tadej Pogacar')]), nameKey('Thomas Pidcock'));
});

test('fuzzyKey: eksakt, subset (Gee/Gee-West, mellemnavn) og entydighedskrav', () => {
  assert.equal(fuzzyKey('pogacar tadej', ['pogacar tadej', 'x y']), 'pogacar tadej');
  assert.equal(fuzzyKey(nameKey('GEE Derek'), [nameKey('Derek Gee-West'), 'jonas vingegaard']), nameKey('Derek Gee-West'));
  assert.equal(fuzzyKey(nameKey('Ion Izagirre'), [nameKey('Ion Izagirre Insausti')]), nameKey('Ion Izagirre Insausti'));
  // to mulige hits → null (hellere intet match end et forkert)
  assert.equal(fuzzyKey(nameKey('YATES'), [nameKey('Adam Yates'), nameKey('Simon Yates')]), null);
  assert.equal(fuzzyKey(nameKey('Tom Pidcock'), ['jonas vingegaard']), null);
});

test('"Großschartner" ↔ "Grossschartner": ß → ss, samme nøgle (før: to form-ryttere)', () => {
  assert.equal(nameKey('Felix Großschartner'), 'felix grossschartner');
  assert.equal(nameKey('GROSSSCHARTNER Felix'), 'felix grossschartner');
  assert.equal(fuzzyKey(nameKey('GROSSSCHARTNER Felix'), [nameKey('Felix Großschartner')]), nameKey('Felix Großschartner'));
});

test('matchForm: eksakt → subset → superset → efternavn+initial, kun entydige hits', () => {
  const snap = prepareSnap({
    riders: [
      { key: nameKey('Tom Pidcock'), name: 'Tom Pidcock', form: 1, fit: {}, n: 1 },
      { key: nameKey('Ion Izagirre Insausti'), name: 'Ion Izagirre Insausti', form: 1, fit: {}, n: 1 },
      { key: nameKey('Derek Gee'), name: 'Derek Gee', form: 1, fit: {}, n: 1 },
      { key: nameKey('Adam Yates'), name: 'Adam Yates', form: 1, fit: {}, n: 1 },
      { key: nameKey('Simon Yates'), name: 'Simon Yates', form: 1, fit: {}, n: 1 },
    ],
  } as unknown as FormSnapshot);
  assert.equal(matchForm(snap, 'Tom Pidcock')?.name, 'Tom Pidcock');            // eksakt
  assert.equal(matchForm(snap, 'Ion Izagirre')?.name, 'Ion Izagirre Insausti');  // holdet-navn ⊂ form-navn
  assert.equal(matchForm(snap, 'Derek Gee-West')?.name, 'Derek Gee');            // form-navn ⊂ holdet-navn
  assert.equal(matchForm(snap, 'Thomas Pidcock')?.name, 'Tom Pidcock');          // efternavn + initial
  assert.equal(matchForm(snap, 'Yates'), null);                                  // tvetydig
});

test('matchForm: koblingstabellens personId vinder over navnet', () => {
  (globalThis as any).__ENGINE_QUIET_FUZZY = true;
  const snap = prepareSnap({
    riders: [
      { key: nameKey('Thomas Pidcock'), name: 'Tom Pidcock', form: 1, fit: {}, n: 1, personId: 4574 },
      { key: nameKey('Tim van Dijke'), name: 'Tim van Dijke', form: 2, fit: {}, n: 1, personId: 4960 },
    ],
  } as unknown as FormSnapshot);
  assert.equal(matchForm(snap, 'helt andet navn', 4574)?.name, 'Tom Pidcock');
  assert.equal(matchForm(snap, 'Thomas Pidcock')?.name, 'Tom Pidcock');           // eksakt (kanonisk nøgle = holdet-navn)
  assert.equal(snap._fuzzy, undefined);                                           // ingen fuzzy-advarsel
  // fuzzy-fallback virker stadig, men er en ADVARSEL (efternavn+initial kan
  // ramme forkert — fx tvillingerne Tim/Mick van Dijke; derfor tabellen først)
  assert.equal(matchForm(snap, 'Tom van Dijke')?.name, 'Tim van Dijke');
  assert.equal(snap._fuzzy?.size, 1);
  assert.match([...snap._fuzzy!][0], /efternavn\+initial/);
});

// ---------------- spearman ----------------
test('spearman: perfekt, omvendt, kort input, ties', () => {
  assert.equal(spearman([1, 2, 3, 4], [10, 20, 30, 40]), 1);
  assert.equal(spearman([1, 2, 3, 4], [4, 3, 2, 1]), -1);
  assert.equal(spearman([1, 2], [1, 2]), null);
  // ties → midt-rang; NB: 1−6Σd²/(n(n²−1)) er kun eksakt uden ties (fladens valg, bevaret)
  assert.equal(spearman([1, 1, 2, 3], [1, 2, 3, 4]), 1 - (6 * 0.5) / (4 * 15));
});

// ---------------- stageEvalCore ----------------
const cands = ['A One', 'B Two', 'C Three', 'D Four', 'E Five', 'F Six', 'G Seven'].map((name, i) => ({ name, own: 0.1 * (i + 1), price: 5000000 - i * 100000 }));
test('stageEvalCore: ρ, top-10-hit, kaptajn-placeringer, vinderens model-rang, udgåede', () => {
  const L: any = { candidates: cands, modelCaptain: 'A One', myCaptain: 'C Three' };
  const actual = new Map([[nameKey('B Two'), 1], [nameKey('A One'), 2], [nameKey('C Three'), 3], [nameKey('E Five'), 12], [nameKey('F Six'), 4], [nameKey('G Seven'), 20]]);
  const r = stageEvalCore(L, actual, new Set([nameKey('D Four')]))!;
  assert.ok(r);
  assert.equal(r.fin.length, 6);
  assert.equal(L.evaluation.matched, 6);
  assert.equal(L.evaluation.top10Hit, 4); // A,B,C,F ≤ 10 (E=12, G=20, D ude)
  assert.equal(L.evaluation.modelCaptainRank, 2);
  assert.equal(L.evaluation.myCaptainRank, 3);
  assert.equal(L.evaluation.winnerModelRank, 2);
  assert.deepEqual(L.evaluation.dnfTop15, ['D Four']);
  const rho = spearman([1, 2, 3, 5, 6, 7], [2, 1, 3, 12, 4, 20])!;
  assert.equal(L.evaluation.rho, +rho.toFixed(3));
  assert.equal(r.summary, `ρ=${rho.toFixed(2)} · model-kaptajn plads 2 · min kaptajn plads 3 · top10-hit 4/10 · vinder var model-#2 · UDGÅET: D Four`);
});

test('stageEvalCore: under 5 navne-match → null (forkert etape/JSON)', () => {
  const L: any = { candidates: cands, modelCaptain: 'A One' };
  assert.equal(stageEvalCore(L, new Map([[nameKey('A One'), 1]]), new Set()), null);
  assert.equal(L.evaluation, undefined);
});

test('stageEvalCore: PCS-kortnavn findes via fuzzyKey', () => {
  const L: any = { candidates: [{ name: 'Thomas Pidcock' }, ...cands], modelCaptain: 'Thomas Pidcock' };
  const actual = new Map([[nameKey('PIDCOCK Tom'), 1], ...cands.slice(0, 5).map((c, i) => [nameKey(c.name), i + 2] as [string, number])]);
  stageEvalCore(L, actual, new Set());
  assert.equal(L.evaluation.modelCaptainRank, 1);
  assert.equal(L.evaluation.winnerModelRank, 1);
});

// ---------------- facitCore ----------------
test('facitCore: realiseret Δ, kaptajn×2, ejer-vægtet felt og beatField', () => {
  const L: any = {
    candidates: [
      { name: 'A One', own: 0.5, price: 10_000_000 },
      { name: 'B Two', own: 0.3, price: 5_000_000 },
      { name: 'C Three', own: 0.2, price: 4_000_000 },
      { name: 'D Four', own: 0.0, price: 3_000_000 },
    ],
    myTeam: 'A One, C Three', myCaptain: 'C Three', modelCaptain: 'A One',
  };
  const before = { [nameKey('A One')]: 10_000_000, [nameKey('B Two')]: 5_000_000, [nameKey('C Three')]: 4_000_000, [nameKey('D Four')]: 3_000_000 };
  const after = new Map([[nameKey('A One'), 10_200_000], [nameKey('B Two'), 4_900_000], [nameKey('C Three'), 4_300_000], [nameKey('D Four'), 3_000_000]]);
  const r = facitCore(L, after, before, true);
  // Δ: A +200k, B −100k, C +300k, D 0
  assert.deepEqual(r.teamRows, [{ nm: 'C Three', d: 300000, known: true, isCap: true }, { nm: 'A One', d: 200000, known: true, isCap: false }]);
  assert.deepEqual(r.unknown, []);
  assert.equal(r.multiStage, false);
  assert.equal(L.realized.teamTotal, 200000 + 2 * 300000);
  assert.equal(r.teamPer, 250000);
  const fw = (0.5 * 200000 + 0.3 * -100000 + 0.2 * 300000 + 0) / (0.5 + 0.3 + 0.2 + 0);
  assert.ok(Math.abs(r.fieldWeighted - fw) < 1e-6);
  assert.equal(L.realized.fieldMean, Math.round((200000 - 100000 + 300000 + 0) / 4));
  assert.ok(Math.abs(r.beatField - (250000 - fw)) < 1e-6);
  assert.equal(L.realized.myCaptainDelta, 300000);
  assert.equal(L.realized.modelCaptainDelta, 200000);
  assert.match(r.summary, /^REALISERET: mit hold 800\.000 kr \(m\. kaptajn×2\) · pr\. rytter 250\.000 vs felt\(ejer-vægtet\) 130\.000 → SLOG feltet \+120\.000\/rytter · min kaptajn C Three 300\.000 · model-kaptajn A One 200\.000$/);
});

test('facitCore: store=false gemmer intet; før-pris falder tilbage til loggens pris og derefter feltet', () => {
  const L: any = { candidates: [{ name: 'A One', own: 1, price: 1_000_000 }, { name: 'B Two', own: 0, price: null }], myTeam: 'A One, B Two', myCaptain: 'A One' };
  const after = new Map([[nameKey('A One'), 1_100_000], [nameKey('B Two'), 2_050_000]]);
  const field: any[] = [{ name: 'B Two', price: 2_000_000 }];
  const r = facitCore(L, after, null, false, field);
  assert.equal(L.realized, undefined);
  assert.deepEqual(r.teamRows.map((x) => x.d), [100000, 50000]);
  // uden felt-fallback er B's Δ UKENDT (null) — ikke "ingen ændring" (0)
  const r2 = facitCore(L, after, null, true);
  assert.deepEqual(r2.teamRows.map((x) => x.d), [100000, null]);
  assert.deepEqual(r2.teamRows.map((x) => x.known), [true, false]);
  assert.deepEqual(r2.unknown, ['B Two']);
  assert.deepEqual(L.realized.unknown, ['B Two']);
  assert.equal(L.realized.teamTotal, 200000);        // A ×2 (kaptajn); B tæller ikke med
  assert.equal(L.realized.teamPerRider, 100000);     // gns. over KENDTE ryttere
  assert.match(r2.summary, /UKENDT Δ \(ingen pris\): B Two/);
});

test('facitCore: Δ = 0 er "ingen ændring" (kendt), ikke ukendt', () => {
  const L: any = { candidates: [{ name: 'A One', own: 1, price: 1_000_000 }], myTeam: 'A One', myCaptain: 'A One' };
  const r = facitCore(L, new Map([[nameKey('A One'), 1_000_000]]), { [nameKey('A One')]: 1_000_000 }, true);
  assert.deepEqual(r.teamRows, [{ nm: 'A One', d: 0, known: true, isCap: true }]);
  assert.equal(L.realized.unknown, undefined);
});

test('facitWindow + facitCore: hul i snapshots (after-7 mangler) markeres som to-etapers facit', () => {
  const PH = { '6': { a: 100 }, '8': { a: 130 }, '9': { a: 140 } };
  // uden buildWebs facitWindows: samme opslag direkte
  const w8 = facitWindow({ priceHistory: PH }, 8)!;
  assert.deepEqual({ from: w8.from, to: w8.to, stages: w8.stages, multiStage: w8.multiStage }, { from: 6, to: 8, stages: [7, 8], multiStage: true });
  assert.equal(w8.before, PH['6']);
  const w9 = facitWindow({ priceHistory: PH, facitWindows: { '9': { from: 8, to: 9, stages: [9], multiStage: false } } }, 9)!;
  assert.equal(w9.multiStage, false);
  assert.equal(facitWindow({ priceHistory: PH }, 6), null);
  const L: any = { candidates: [{ name: 'A One', own: 1, price: 1 }], myTeam: 'A One', myCaptain: 'A One' };
  const r = facitCore(L, new Map([[nameKey('A One'), 1_300_000]]), { [nameKey('A One')]: 1_000_000 }, true, null, w8);
  assert.equal(r.multiStage, true);
  assert.match(r.summary, /^⚠ DÆKKER 2 ETAPER \(E7\+E8\): snapshot efter E7 mangler · REALISERET/);
  assert.deepEqual(L.realized.window, { from: 6, to: 8, stages: [7, 8] });
  assert.equal(L.realized.multiStage, true);
});
