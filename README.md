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
