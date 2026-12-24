# Reference fra revisionen (kopi)

Kopieret fra revisionens scratch-mappe, så `npm run backtest` altid kan
sammenlignes med den. Scripts er bevaret uændret (de læser hardkodede
absolutte stier og kræver headless Chromium — de er dokumentation, ikke en
del af værktøjskæden).

- `backtestB.js` — maskerer fixtures pr. etape, kører `build:web` og fladen headless → `window._decision`
- `buildLong.js` — realiseret prisændring pr. rytter pr. snapshot-vindue (`long.json`)
- `analysisBCD.js` — ρ, top-10, vinder-rang, kaptajn-kontrafaktisk → CSV/JSON herunder
- `common.js` — fælles loader + PCS→holdet-navnematcher
- `B_backtest_by_stage.csv`, `B_backtest_by_profile.csv`, `C_captain_counterfactual.csv`, `C_captain_totals.json` — reference-tallene

`scripts/backtest.ts` gengiver dem eksakt (se `referenceDiffs` i
`artifacts/backtest-baseline.json`). Kolonnerne `evPlusGc`/`levEvFloor0`
fra `C_captain_totals.json` er alternative kaptajn-regler fra revisionen og
indgår ikke i baselinen.
