// src/engine/index.ts — motoren bag fladen (public/index.html), uden DOM.
// Bundles til public/engine.js (global `Engine`) af `npm run build:web`, og
// importeres direkte i node af backtest/test.
export * from './types';
export * from './rules';
export * from './names';
export * from './context';
export * from './strength';
export * from './montecarlo';
export * from './gc';
export * from './transfer';
export * from './tournament';
export * from './evaluation';
export * from './board';
