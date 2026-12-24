# Tourspillet Data Helper

Beslutningsværktøj til holdet.dk Tourspillet — bygget til **absolut topplacering**,
dvs. leverage/variance-optimering frem for ren forventet-værdi. Alt i TypeScript.

## Datakilder
- **Holdet** (pris, point, ejerandel, navne, regler) — ét request:
  `GET https://nexus-app-fantasy.holdet.dk/api/games/{gameId}/players`
  Regler i `GET /api/cartridges/{slug}` → `_embedded.rulesets`
  (transferFee 0.01, interestRate 0.005, salaryCap 50M, captainBonusAssets 1).
- **PCS** (resultater + etapeprofiler) — browser-snippet (solution A), da PCS
  blokerer datacenter-kald. Se `docs/PCS_BACKFILL.md`.

## Struktur
- `supabase/migrations/` — skema (holdet-ingest + PCS-resultater), schema `tourspillet`
- `src/lib/ruleset.ts` — regelmotor (gebyr, rente, kaptajnsbonus, leverage-score)
- `src/lib/parseSnapshot.ts` — holdet /players-svar → normaliserede rækker
- `src/lib/stageProfile.ts` — etapeklassifikator + arketype-vægte
- `src/lib/form.ts` — recency-vægtet form + profil-fit (no-lookahead)
- `src/lib/parsePcsExport.ts` — PCS-snippet-output → DB-rækker + klassifikation
- `scripts/snippets/` — browser-snippets (holdet + PCS)
- `src/engine/` — fladens motor (DOM-fri, bundles til `public/engine.js`)
- `scripts/prove*.ts` — valideringsscripts (`npm run prove`, `npm run prove:slice1`)
- `scripts/ingestPcs.ts` — lokal ingest af PCS-filer (`npm run ingest:pcs`)

## Kom i gang
```bash
npm install
cp .env.example .env.local   # udfyld Supabase-værdier
npm run prove                # holdet-pipeline på Dauphiné-fixture
npm run prove:slice1         # etapeklassifikator + form
```

## Fladen, motoren og målestokken
Den live beslutningsflade er `public/index.html` (kun UI). Motoren bag den
ligger som rene TypeScript-moduler uden DOM i `src/engine/` (regler,
styrke, Monte Carlo, GC/trøjer, transfer/rådgiver, turneringstjek,
evaluering) og bundles til `public/engine.js`. `public/engine.js` og
`public/data/*.json` er byggeartefakter (gitignoreret) — Vercel bygger dem.

```bash
npm run validate              # tjek alle uploads i fixtures/ (exit 1 ved FEJL)
npm run ridermap              # regenerér koblingstabellen holdet ↔ PCS ↔ sæsonfil
npm run build:web             # validering + public/data/*.json + public/engine.js
npm run build:web -- --as-of 12 --out /tmp/e12   # bundt UDEN viden om etape ≥ 12
npm test                      # enhedstest af motoren (node:test via tsx)
npm run backtest              # no-lookahead backtest E1-18 → artifacts/backtest-baseline.json
npm run backtest:multi        # flerløbs-backtest (69 etaper, 5 løb) → artifacts/backtest-multi.json
npm run golden:check          # paritet: fladen headless mod artifacts/golden/golden.json
npm run golden:capture        # (gen)optag gyldent facit — kun bevidst, efter modelændring
```
- **validate** (`npm run validate`, `-- --verbose` for INFO) tjekker alle
  uploads i `fixtures/`: tomme/ugyldige filer, skema, etaperækken (resultat N
  ↔ snapshot efter N), plausibelt etaperesultat (vinder, antal ryttere, ikke
  kopi af en anden etape eller af samlet stilling), at `gc` er en samlet
  stilling (samme gate som buildWeb), snapshots (antal, priser > 0, priser
  faktisk opdateret) og at alle startende kan kobles. **FEJL** stopper
  `build:web` (Vercel udruller da ikke); **ADVARSEL** gør ikke; kendte
  historiske huller står i undtagelseslisten `KNOWN_GAPS` i
  `scripts/validateFixtures.ts` og vises som **KENDT**. CI
  (`.github/workflows/validate.yml`) kører validate + test + prove ved push/PR.
- **ridermap** (`npm run ridermap`) regenererer koblingstabellen
  `fixtures/rider-map/tour-de-france-2026.json` (holdet `personId`/spiller-id ↔
  holdet-navn ↔ PCS-slug ↔ sæsonfil) og viser umatchede med forslag. Eksakte
  match er `auto`; resten løses i hånden i filens `"manual"`-sektion (bevares
  ved regenerering). buildWeb og motoren kobler på tabellen først og falder kun
  tilbage til navne-fuzzy med en advarsel. `-- --check` skriver intet og fejler
  hvis tabellen er forældet.
- **as-of N** tømmer TdF 2026-etapefiler ≥ N for resultater/GC og udelader
  holdet-snapshots after-stage ≥ N (maskeret arbejdskopi; fixtures røres ikke).
  Kendt rest-læk: rytter-filernes PCS-specialties er hentet på et fast
  tidspunkt (build:web advarer).
- **backtest** måler pr. etape ρ (model-expΔ mod placering og mod realiseret
  prisændring), top-10-ramte, vinderens model-rang og kaptajn-kr for model /
  mest ejede / bagklogskab, og sammenligner med revisionens reference i
  `artifacts/backtest-reference/`.
- **golden** kræver `npm run build:web` først og Playwright (globalt
  installeret). Facittet er bundet til fixtures på optagelsestidspunktet:
  nye uploads ændrer tallene, så kør `golden:check` før og efter en
  omstrukturering mod samme data.

### Fladens to tilstande (morgen og aften)
Siden vælger selv visning ved åbning; omskifteren øverst (Morgen/Aften) overstyrer.
- **Aften** vises, når den seneste gemte beslutning (højeste etape i loggen) har
  facit (etaperesultat og/eller priser efter etapen) og aftenen endnu ikke er
  afsluttet med «Gem og eksportér». Kortet «Etape X lukket» viser kaptajnens
  placering og gevinst, holdets samlede gevinst, beslutningen mod modellen og
  mod feltet, og felter til egen placering og samlede værdi (gemmes på
  log-posten som `myRank`/`myValue`; `eveningSavedAt` markerer afsluttet aften).
  Ukendt prisændring vises som «ukendt», og facit over flere etaper markeres.
- **Morgen** ellers: kortet «Dagens svar» med etape, anbefalet kaptajn,
  varians-alternativ, bedste skifte (eller «Behold holdet») og «Gem beslutning».
  Snapshot, etapetype, finale, prisloft og trøjer ligger under «Avanceret»;
  log, eksport og import under «Log og eksport».
- Holdet vælges i ét søgefelt (gemmes i `myTeamPicks` som før). Tal ændres
  ikke af visningen: `npm run golden:check` beviser det.

## Aftenen på to klik
Efter etapen: tryk først på bogmærket **PCS-etaperesultat** på etapens side på
procyclingstats.com, og så på **Holdet-priser** på holdet.dk. Hvert klik åbner
værktøjets indsend-side i en ny fane med en kvittering — **grøn** (gemt, eller
allerede gemt, og buildet stopper ikke), **gul** (fx "holdet har ikke opdateret
priserne endnu", eller et spørgsmål om etapenummeret) eller **rød** (afvist,
med grunden; intet gemt). Det gemte ligger i GitHub, og værktøjet er
opdateret ca. 2 minutter efter.

- **Etapenummeret** for holdet-priserne regnes ud fra det nyeste gemte
  etaperesultat — derfor PCS først. Kan det ikke afgøres sikkert (fx anden
  holdet-indsendelse samme aften), spørger kvitteringen: "ny udgave af etape N
  eller efter etape N+1?". Det kan også rettes i kvitteringen bagefter.
- **Bogmærkerne** laves på `/indsend.html`: skriv koden, tryk Gem, og træk
  knapperne op i bogmærkelinjen. Bogmærkerne indeholder **ikke** koden, så de
  skal ikke laves om, hvis koden skiftes (kun hvis du skifter holdet-spil).
- **Sådan sendes data:** bogmærket åbner indsend-siden og afleverer dataene
  direkte til den. Indsend-siden sender dem med koden fra din browser. Koden
  kommer aldrig ind på holdet.dk eller procyclingstats.com.
- **Nødvej:** tillader siden ikke direkte aflevering, kopierer bogmærket
  dataene (uden koden), og indsend-fanen viser "Indsæt her". Indsæt og tryk Send.
- **PCS-ryttertyper** bruges kun før et nyt løb (på startlisten; ca. 1 rytter
  pr. sekund, sendes i portioner). Hentetidspunktet gemmes pr. rytter, så
  backtesten kan se, om en ryttertype er hentet efter en etape.
- Teknik: `api/ingest.ts` (Vercel Function, kun JSON) → `src/ingest/`
  (validering med de samme regler som `npm run validate`, kørt på løbets
  fremtidige filer før commit; ét commit pr. indsendelse via GitHub's API).
  Løb og holdet-spil står i `config/races.json` (`firstStage: 0` for løb med
  prolog). Bogmærkerne bygges med `npm run build:bookmarklets` (→
  `public/bookmarklets.js`) fra `scripts/snippets/bookmarklet-*.js`, der
  genbruger fangsten i `pcs-results.js`/`pcs-rider.js`. `npm run e2e:evening`
  kører en hel aften i headless Chromium mod falske sider og GitHub i
  hukommelsen.
- **Natlig kontrol** (`.github/workflows/nightly.yml`): hver morgen kl. 05:17
  UTC kører `npm run validate -- --nightly`. Mangler en kørt etape (og står den
  ikke i `KNOWN_GAPS`), fejler kørslen, og GitHub sender dig en mail.

### Én gang i Vercel (ejeren)
1. **Lav en tilfældig kode på mindst 32 tegn** (kortere afvises):
   `openssl rand -hex 32`
2. **Lav en GitHub-nøgle med mindst mulige rettigheder:** GitHub → Settings →
   Developer settings → Personal access tokens → **Fine-grained tokens** →
   Generate new token. *Repository access:* **Only select repositories** → kun
   dette repo. *Permissions → Repository permissions:* **Contents: Read and
   write** (Metadata: Read-only kommer automatisk) — intet andet. Sæt en
   udløbsdato, og skriv den i kalenderen.
3. **Vercel → projektet → Settings → Environment Variables** (Production):
   - `TOURSPILLET_SECRET` = koden fra trin 1
   - `GITHUB_TOKEN` = nøglen fra trin 2

   Repoet findes selv via Vercels Git-kobling; ellers sæt også `GITHUB_REPO`
   (`ejer/repo`). Grenen er `main` (ændres med `GITHUB_BRANCH`).
4. **Redeploy** (Deployments → ⋯ → Redeploy), åbn `/indsend.html`: statuslinjen
   skal sige "Indsendelse er klar ✓". Skriv koden, tryk Gem, og træk
   bogmærkerne op.

Koden står kun i Vercel og i din browser (indsend-siden) — aldrig i repoet,
i bogmærkerne eller på andre sider.

## Hent et helt løb til backtesten
Bogmærket **Hent helt løb** henter et afsluttet etapeløb fra PCS: oversigt,
startliste og 5 sider pr. etape (resultat, klassement, point, bjerg, ungdom), én
side ad gangen, ca. 1 i sekundet. 8 etaper = 42 sider (ca. 1 min), 21 etaper =
107 sider (ca. 2 min) plus svartid.

1. Åbn `/indsend.html`, og træk **Hent helt løb** op i bogmærkelinjen (én gang).
2. Gå til en side for løbet på procyclingstats.com (fx en etape), og tryk på
   bogmærket. Lad begge faner være åbne. **Stop** gemmer fremdriften; tryk på
   bogmærket igen for at fortsætte.
3. *Er indsendelse sat op i Vercel:* data sendes selv, og kvitteringen kommer.
   *Er den ikke:* tryk **Download løbet som én fil**, læg filen i repoet, og kør
   `npm run import:race -- <fil>`. Samme kontrol, samme filer. Commit
   `fixtures/pcs-history/`.
4. Læs diagnosen. **Grøn** = alle felter fundet på alle etaper. **Gul** = gemt,
   men den nævner, hvad der mangler. Er noget gult, så tryk "Kopiér diagnosen" —
   den viser, hvilke tabeller siderne havde, så fangsten kan rettes.
5. `npm run backtest:multi` tager løbet med.

Løb, der kan hentes, står i `historyRaces` i `config/races.json`
(`stagesUnverified` = etapeantallet er ikke bekræftet). `build:web` læser aldrig
`fixtures/pcs-history`, så et ufuldstændigt løb kan ikke stoppe eller ændre
værktøjet; `npm run validate` giver højst advarsler for det. Test:
`npm run e2e:race`.

## Flerløbs-backtest (`npm run backtest:multi`)
Motoren no-lookahead på **alle** løb i `fixtures/pcs/` (TdF 2025, Vuelta 2025,
Dauphiné 2026, Suisse 2026, TdF 2026 — 69 etaper), ikke kun det løb modellen er
tunet på. Form = alle resultater (rytterfiler + etapefiler) dateret før etapen;
felt = startlisten minus udgåede (neutralt: pris/ejerandel 0 — de indgår ikke i
styrke/expΔ). Måler pr. etape/profil/løb: Spearman ρ med bootstrap-interval
("for få" ved < 5 etaper), top-10, vinderens model-rang, form-dækning, og en
regel-kr-kaptajntest (etapeplacering + point + holdbonus + udgået-straf; UDEN
klassement, trøjer og sen ankomst — data mangler) mod referencen "stærkeste
form" og bagklogskab. Kalibrerer mod `npm run backtest` på TdF 2026 (paritet
kontrolleres automatisk). Resultat: `artifacts/backtest-multi.json`
(deterministisk grundlinje — kør før/efter en modelændring). Metode, tal,
begrænsninger og datakrav til et "helt løb"-scrape: `docs/BACKTEST_MULTI.md`.

## Database
Schema `tourspillet` i Supabase-projektet loge19 (`aypygqcwycpufpwqtxnl`).
11 tabeller: teams, riders, games, game_players, rounds, snapshots, my_squad,
races, race_stages, results, rider_links.

## Status
- [x] Holdet-ingest: skema + regelmotor + parser (bevist på rigtige data)
- [x] Slice 1: etapeklassifikator + form (7/7 + valideret) + PCS-skema
- [x] PCS-transport: solution A (browser-snippet) + ingest
- [ ] Backfill TdF 2025 (manuel, se docs/PCS_BACKFILL.md)
- [ ] Slice 4: backtest-motor TdF 2025
- [ ] Slice 2+3: schedule/deadlines + daglig import-side
- [ ] Tour-gameId korrektion ved spilåbning

## Loggen på alle enheder
Beslutningsloggen, dit hold og dine indstillinger ligger som udgangspunkt kun i
browserens localStorage. Ryddes browserdata, eller skifter du mellem telefon og
computer, er loggen væk eller forskellig. Derfor kan den også gemmes i
Supabase — og er så den samme overalt. Siden virker stadig uden net og uden
opsætning: localStorage er altid den primære kilde, synk sker i baggrunden.

- `api/log.ts` (Vercel Function, `GET`/`PUT`) — logik i `src/logstore/` bag en lille
  lager-grænseflade (hukommelse til test, Supabase i drift).
- `supabase/migrations/0002_app_state.sql` — tabellerne `tourspillet.app_state`
  (ét dokument pr. nøgle) og `app_state_history` (de seneste 50 versioner) med row
  level security slået til og **ingen policies**: kun serveren (service-rollen) kan
  læse og skrive. Browseren taler aldrig direkte med databasen.
- `public/logsync.js` — klienten (`window.LogSync`); integrationsvejledning og API
  står øverst i filen.
- Test: `npm test` (flet, endpoint, tilfældighedstest med tre enheder og rigtige
  browsere i headless Chromium).

Sådan undgås tab:
- Hver logpost får et fast id (feltet `_sid`, som siden ignorerer), så en rettelse af
  fx kaptajnen er en rettelse — ikke "slet + ny".
- Enheden sender kun det, den selv har ændret siden sidste synk, felt for felt.
  Serveren fletter: har to enheder ændret hver sit felt i samme post, bevares
  begge. Kun hvis det SAMME felt er ændret begge steder, vinder den nyeste — og den
  anden værdi gemmes i dokumentets `conflicts`.
- Det, du gemmer, mens en synk er i gang, lægges oven på svaret og sendes bagefter.
- En slettet post kommer ikke tilbage fra en gammel enhed, men er den rettet efter
  sletningen, lever den igen. Serveren godtager ingen tidsstempler efter sit eget ur.
- Første synk på en enhed (eller efter ryddet browser) udfylder kun det, serveren
  ikke har; ved uenighed vinder serverens værdi, enhedens gemmes i `logsyncBackup`.
- **Rul tilbage:** `GET /api/log?history=1` viser de seneste 50 versioner;
  `PUT /api/log` med `{"restoreVersion": N}` gør version N til den nyeste (begge med
  koden som `Authorization: Bearer …`).

**Det skal du selv gøre** (intet af det er gjort eller kørt for dig):
1. Gennemgå og kør migrationen `supabase/migrations/0002_app_state.sql` på projektet
   (SQL-editoren eller `supabase db push`). Den opretter to tabeller og funktionen
   `tourspillet.app_state_put` og kan køres igen uden skade. Tjek at schemaet `tourspillet` er
   under *Project Settings → Data API → Exposed schemas*.
2. I Vercel (Project Settings → Environment Variables) tilføj
   `SUPABASE_URL` og `SUPABASE_SERVICE_ROLE_KEY` (service-rollens nøgle — aldrig i
   browseren, aldrig i repoet) og `TOURSPILLET_SECRET` (en lang tilfældig kode).
   Genudrul bagefter.
3. `TOURSPILLET_SECRET` er den samme kode, som indsendelses-endpointet
   (`api/ingest.ts`) bruger; del den, opret den ikke to gange. Indtil den er sat,
   svarer `/api/log` 503 med en liste over det, der mangler, og siden bruger kun localStorage.
4. På hver enhed: gem koden i browseren under localStorage-nøglen
   `tourspilletSecret` (sættes under «Indsend data» — ikke i `index.html`). Uden den er
   synk slået fra, og statuslinjen siger «Kun gemt i denne browser · slå synk til under «Indsend data»».
5. `index.html` skal kobles på `LogSync` (tre linjer, se toppen af `public/logsync.js`).
