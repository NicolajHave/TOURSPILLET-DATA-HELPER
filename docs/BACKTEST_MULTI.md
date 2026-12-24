# Flerløbs-backtest (`npm run backtest:multi`)

Målestok for motoren (`src/engine`) på ALLE løb, vi har resultater for — ikke
kun TdF 2026, som modellens parametre er justeret på. Resultatet
`artifacts/backtest-multi.json` er deterministisk (seedet MC + seedet
bootstrap) og er grundlinjen ved modelændringer: kør før og efter, sammenlign.

Kode: `scripts/backtestMulti.ts` (orkestrering + tabeller) og de rene moduler i
`src/backtest/` (`dataset`, `history`, `field`, `evaluate`, `ruleKr`,
`aggregate`, `stats`). Test: `test/backtest/multi.test.ts`.

## Metode

**No-lookahead.** For etape N i løb L bruger motoren kun:
- form = alle resultater (rytterfiler + etapefiler, alle løb, 2024–2026)
  dateret **strengt før** etapens dato. Rytterfil-række og etapefil-række for
  samme etape tælles én gang. PCS-ryttertyper (specialties) bruges kun, hvis
  rytterfilen er hentet før etapens dato (vagten i buildWeb advarer kun; her
  håndhæves den).
- felt = startlisten (rytterne i etape 1's resultatliste — kun identitet og
  hold, sorteret på slug) minus ryttere udgået (DNF/DNS/OTL/DSQ eller
  fraværende) på en **tidligere** etape.
- samlet stilling kun i kalibreringsvarianterne og kun fra TdF 2026-etaper < N.

Testen forstyrrer alt fra etape N og frem (vendte placeringer, vendt
rækkefølge, en DNF, vendt GC, ændrede rytterfil-rækker) og kræver identisk
forudsigelse for etape N — på seks løb/etaper + holdet-tilstand. Den fangede
under udviklingen en reel læk: startlisten var i etape 1's målrækkefølge, og
motoren bryder lige styrke (koldstart) på feltets rækkefølge.

**Mål pr. etape** (samme definitioner som `npm run backtest`): Spearman ρ
mellem afrundet expΔ og placering (ikke-fuldførte = sidstepladsen),
top-10-ramte, vinderens model-rang, form-dækning (`cov3` = andel af feltet
med ≥ 3 tidligere resultater; `covProfile` = andel med ≥ 1 tidligere resultat
på en profil, etapens styrke læser). "God dækning" = cov3 ≥ 2/3 og
covProfile ≥ 1/3. Grupper med < 5 etaper markeres "for få". Interval =
percentil-bootstrap (2000 træk) af ρ-gennemsnittet over etaper.

**Regel-kr-kaptajntest.** Kaptajnens dagsvækst efter de officielle regler
(RULES.md), for den del der kan regnes ud fra vores data:
etapeplacering 1–15 + målpoint × 3.000 (motorens pointskala) + holdbonus
(hold 1/2/3 → 60/30/20k) / TTT-holdplads 1–5 + DNF −50k / DNS −100k.
Det er **etapedelen** og findes for alle etaper. Har etapefilen flere felter
(løb hentet med "Hent helt løb", `fixtures/pcs-history`), lægges resten til:
sammenlagt 1–10 + gul, point-/bjerg-/ungdomstrøje, dagens spurt-/bjergpoint
(klassementet efter etapen minus dagen før; erstatter de skønnede målpoint), sen
ankomst, mest angrebsivrige og faktisk holdrangering på holdtidskørsler.
Trøjebæreren er **udledt**: lederen, medmindre han bærer en højere trøje
(gul > point > bjerg > ungdom), så den næste. Dækning pr. etape: `fuld`
(klassement + trøjer + dagens point + sen ankomst), `delvis` eller `etapedel`;
`stageKr`/`stageOnly` i artefaktet er altid kun etapedelen og er det
sammenlignelige tal på tværs af løb. Felterne bruges kun til at **måle**, aldrig
i forudsigelsen. Kaptajner:
- *etape-kaptajn* = max expΔ (etape-kanalen — det regel-kr måler; den fair sammenligning)
- *fladens kaptajn* = max expΔ + GC + trøjer (straffes systematisk af regel-kr,
  fordi GC-indkomsten mangler: Pogačar som kaptajn på en sprintetape = 0 regel-kr)
- *referenceregel* = **stærkeste rå form uanset profil**. Begrundelse: kan
  regnes i alle løb, kræver hverken profil-klassifikation eller priser, og er
  netop det signal motoren bygger på — så forskellen måler, hvad profil-logikken
  (fit, renhed, GC-dæmpning) tilføjer oven på "tag manden i form".
- *bagklogskab* = højeste regel-kr i feltet.

## Resultat (grundlinje ved indførelsen)

Hovedkørslen (neutralt felt, ingen GC), 69 etaper i 5 løb. ρ med 95 %-interval;
top-10 = gns. ramte i modellens top-10; vinder = median model-rang.

| Profil | Alle: n | ρ | top-10 | vinder | Uden TdF 2026: n | ρ | top-10 | vinder |
|---|---|---|---|---|---|---|---|---|
| sprint | 17 | 0,31 (0,23–0,38) | 3,1 | 3 | 11 | 0,26 (0,15–0,37) | 2,2 | 4 |
| punch | 8 | 0,38 (0,22–0,52) | 3,0 | 17 | 8 | 0,38 (0,22–0,52) | 3,0 | 17 |
| mur (punch_steep) | 3 | 0,23 — for få | 3,3 | 2 | 2 | 0,17 — for få | 2,5 | 17,5 |
| udbrud | 11 | 0,36 (0,28–0,42) | 1,9 | 51 | 8 | 0,32 (0,23–0,41) | 2,1 | 45 |
| bjerg | 24 | 0,57 (0,48–0,64) | 4,6 | 8,5 | 18 | 0,53 (0,42–0,61) | 3,9 | 15 |
| enkeltstart | 5 | 0,36 (0,25–0,46) | 3,4 | 3 | 4 | 0,31 — for få | 3,3 | 13,5 |
| holdtidskørsel | 1 | 0,12 — for få | 4 | 29 | 0 | – | – | – |
| ALLE | 69 | 0,41 (0,36–0,46) | 3,4 | 11 | 51 | 0,38 (0,33–0,44) | 3,0 | 16 |

Kun god dækning: ALLE 53 etaper ρ 0,48 (0,44–0,53); uden TdF 2026 35 etaper
ρ 0,48 (0,42–0,54). Regel-kr-kaptajn (sum, 69 etaper): etape-kaptajn 10,5 mio
· fladens kaptajn 8,2 mio · stærkeste form 7,2 mio · bagklogskab 24,8 mio
(uden TdF 2026: 7,8 / 6,3 / 5,0 / 18,3 mio). Fuld tabel pr. løb/etape i
`artifacts/backtest-multi.json`.

**Dækning i dag: 0 etaper fuld regel-kr · 3 delvis · 66 kun etapedelen.** Med
klassementet fra TdF 2026 E14, E17 og E18 bliver summen 10,8 / 8,6 / 7,6 / 25,0
mio (etape-kaptajn / fladens / stærkeste form / bagklogskab); tallene ovenfor er
etapedelen og er uændrede. E8 har også et `gc`-felt, men det er en forkert tabel
uden kilde (`KNOWN_GAPS`) og tælles ikke med.

## Feltgrundlag: hvad motoren bruger holdet-snapshottet til

| Felt | Bruges til | I neutralt felt |
|---|---|---|
| `items` minus `isOut` | hvem er i feltet (MC-masse, holdbonus, GC-model) | startliste minus udgåede |
| `teamId` | holdbonus, TTT-holdstyrke | holdet fra resultatlisten |
| `personId`/navn | kobling til form | syntetisk id pr. PCS-slug (ingen navne-fuzzy) |
| `price` | KUN tiebreak i TTT-kryds-rækkefølgen + perMio/transfer | 0 |
| `popularity` | KUN leverage og varians-alternativ — ikke styrke/expΔ/kaptajn | 0 |

Mangler dermed: TTT-tiebreak på pris (holdkammerater uden form), al
leverage/ejerandel (måles ikke her), og isOut for ryttere meldt ude før
start (vi ser udgåelsen først i etapens egen liste).

## Kalibrering på TdF 2026 (E1–18)

| Variant | ρ | 95 %-int. | top-10 | vinderrang (median) |
|---|---|---|---|---|
| A buildWeb-bundter + holdet (= `npm run backtest`) | 0,495 | 0,41–0,58 | 4,50 | 3,5 |
| B ny form-ramme + holdet + faktisk GC | 0,498 | 0,41–0,58 | 4,72 | 3 |
| C ny form-ramme + neutralt felt + faktisk GC | 0,495 | 0,41–0,58 | 4,72 | 3 |
| D ny form-ramme + neutralt felt (hovedkørslen) | 0,495 | 0,41–0,58 | 4,72 | 3 |

- **Paritet A ↔ `npm run backtest`:** 15/18 etaper identiske; E1–E3 afviger
  med ≤ 0,004 i ρ og n+1, fordi backtest.ts' navnematcher ikke kan koble
  Großschartner (ß), som koblingstabellen kan. Med backtest.ts'
  koblingsudfald efterlignet er alle 18 etaper identiske (scriptet fejler,
  hvis det ikke er tilfældet).
- **A→B (form-konstruktion: 2025-etapefiler, specialties-vagt, as-of-dato):**
  ≤ 0,025 pr. etape (største: E4 0,341 → 0,364).
- **B→C (pris/ejerandel/felt):** ≤ 0,016 pr. etape, samme kaptajn alle 18
  etaper. Pris og ejerandel indgår ikke i styrke eller expΔ — tallene for løb
  uden holdet-data undervurderer IKKE modellen via det neutrale felt.
- **C→D (faktisk GC):** identisk — første godkendte stilling er efter E14, og
  den virker kun på udbrudsetaper (GC-dæmpning), der ikke kommer efter E14.
  Men: i en Tour med stilling tidligt vil break-tallene afvige.

**Regel-kr mod realiseret prisændring** (16 ét-etapes vinduer, variant B):
Pearson 0,84–0,96 pr. etape (gns. 0,91) over feltet, Spearman gns. 0,62 (halen
mangler sen ankomst: middelresidual −44..−66k på bjergetaper, ~0 på
sprintetaper (−13..+9k)). For kaptajnen fanger regel-kr 1,91 mio af de faktiske 3,98 mio
(48 %); residualet er +100–215k pr. etape = GC + gul trøje + KOM undervejs.
Regel-kr er altså en god rangering af etape-udbyttet, men et **gulv**, ikke et
estimat, for en klassementsrytters dagsvækst.

## Datakrav til et "helt løb"-scrape (brief til PCS-bogmærket)

*Bygget som bogmærket "Hent helt løb" (README). Ikke med: `jerseyWearers` direkte
fra siden (udledes) og endagsløb. Fangsten af de nye felter er endnu ikke prøvet
på rigtige PCS-sider — se diagnosen ved første løb.*

Pr. etape (én JSON pr. etape, som i dag `{race, stage, results, …}` + nedenstående):

**(a) så klassement, trøjer og sen ankomst kan regnes med i regel-kr**
1. `results[]`: `rank`, `status` (OK/DNF/DNS/OTL/DSQ), `riderSlug`, `riderName`,
   `team`, **`gapSec`** (sekunder efter vinderen, PCS' ",,"-markører opløst til
   gruppens tid) og `bonusSec`.
2. **`gc[]` efter etapen** — hele klassementet (`rank`, `riderSlug`, `gapSec`)
   fra `/stage-N-gc`, med `gcSource` = URL (gaten afviser forkerte tabeller).
3. **Trøjeklassementer efter etapen** — points, bjerg, ungdom: mindst top-3 med
   `riderSlug` (bæreren ≠ lederen, når lederen bærer gul), helst `jerseyWearers`
   {yellow, green, polka, white} direkte fra siden.
4. **Dagens point**: spurt- og bjergpoint pr. rytter på etapen (`/stage-N-points`,
   `/stage-N-kom`) → × 3.000 kr.
5. **Mest angrebsivrige** (dagens `combativeSlug`).
6. **TTT:** holdrangering (`teamRank`, `teamTimeSec`) + rytternes tider
   (Vueltaens E5 skal hentes om — filen har kun navne).
7. Etape-metadata: dato, `distanceKm`, `verticalM`, `profileScore`,
   `parcoursType`, `discipline`, `summitFinish`; og løbets **startliste**
   (`/startlist`: slug, hold) i stedet for at aflede den af etape 1.

**(b) så form kan bygges for alle ryttere 2025–2026 uden rytterfiler**
- Alle etaper i alle etapeløb **og** alle endagsløb i perioden for **hele
  feltet** (ikke kun Tour-startende): `rank`, `status`, `riderSlug`, `team` +
  metadata som i (a)7. Klassement-rækker er ikke nødvendige.
- Stabil identitet = PCS-slug; koblingstabellen skal kende slug-varianter.
- Valgfrit: specialties pr. rytter med `capturedAt` (bruges kun før-dato).

**Prioriteret løbsliste** (flest etaper af de tynde typer — udbrud, enkeltstart,
mur — med Tour-lignende felter; etapetyperne er fra hukommelsen og skal
bekræftes med løbets `/stages`-oversigt, som er billig at hente først):
1. **Giro d'Italia 2026** — 21 etaper, `stages.json` findes allerede; enkeltstart,
   mange udbrudsdage, Tour-ryttere i form maj→juli.
2. **Giro d'Italia 2025** — 21 etaper, to enkeltstarter, mange udbrud.
3. **Critérium du Dauphiné 2025** — Tour-feltet, enkeltstart + bjerg.
4. **Tour de Suisse 2025** — enkeltstart(er) + bjerg + kuperet.
5. **Itzulia Basque Country 2026** — åbningsenkeltstart, næsten kun mur-/punchetaper.
6. **Paris-Nice 2026** — kuperede/mur-finaler, udbrud, ofte en tempo.
7. **Tirreno-Adriatico 2026** — åbningsenkeltstart, mur-finaler.
8. **Tour de Romandie 2026** — prolog + enkeltstart + bjerg.
9. **Volta a Catalunya 2026** — bjerg + punch, WorldTour-felt.
10. **Tour de Pologne 2025** — punch/udbrud, august-form før Vueltaen.

Plus: hent Vuelta 2025 E5 (TTT med holdtider) og E11/E21 om, hvis PCS har
placeringer.

## Begrænsninger
- TdF 2025 starter uden form (rytterfilerne er 2026) — dens første etaper og
  første bjerg-/enkeltstartsetape (E5, E11, E12) måler koldstart. Se `cov3`/`covProfile`.
- Dauphiné/Suisse: kun Tour-startende har rytterfil → cov3 ≈ 0,6 de første dage.
- Profiler for løb uden per-etape-info (TdF 2025, Dauphiné) kommer kun fra
  PCS-ikonet (`hilly_flat_finish` uden højdemeter → sprint).
- Pointskalaen (PTS_FINISH) er TdF-skalaen og ubekræftet for 2.–15.-plads på flade etaper.
