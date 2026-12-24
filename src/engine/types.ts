// src/engine/types.ts — fælles typer for motoren (ingen DOM).

export type Profile = 'sprint' | 'punch' | 'punch_steep' | 'break' | 'mountain' | 'itt' | 'ttt';

export interface FormRider {
  key: string;
  name: string;
  form: number;
  fit: Record<string, number>;
  n: number;
  spec?: Record<string, number | null>;
}

/** public/data/form-snapshot.json (+ indekser lagt på af prepareSnap). */
export interface FormSnapshot {
  generatedAt: string;
  holdetSnapshotFile: string | null;
  races: string[];
  evBeta: number;
  winProbGamma: number;
  winProbGammaByProfile?: Record<string, number>;
  dnfRateByProfile?: Record<string, number>;
  route: Array<{ stageNo: number; date: string | null; profile: Profile }> | null;
  actualGc: Array<{ rank: number; name: string }> | null;
  priceHistory?: Record<string, Record<string, number>>;
  stageResults?: Record<string, { fin: Array<[string, number]>; out: string[] }>;
  riders: FormRider[];
  // indekser (prepareSnap)
  byKey?: Record<string, FormRider>;
  _R?: Array<{ r: FormRider; set: Set<string>; li: string }>;
  [k: string]: any;
}

/** Én kandidat-række (holdet-rytter joinet mod form). Felterne udfyldes
 *  løbende af computeBoard — samme objektform som fladen altid har brugt. */
export interface Row {
  name: string;
  personId: number;
  team: string;
  own: number;
  price: number;
  strength: number;
  hasForm: boolean;
  ex: boolean;
  form: number;
  fitObj: Record<string, number> | null;
  spec: Record<string, number | null> | null;
  predRank?: number;
  teamRank?: number;
  fitP?: number;
  twp?: number;
  evDet?: number;
  pDnf?: number;
  evPlace?: number;
  sigma?: number;
  pWin?: number;
  pTop15?: number;
  ev?: number;
  lev?: number;
  perMio?: number;
  gcDay?: number;
  _ti?: number;
  [k: string]: any;
}

/** Al tilstand motoren tidligere læste globalt (SNAP, window._field og
 *  modul-caches). Ét objekt pr. "Beregn"; caches nulstilles ved at lave et nyt. */
export interface EngineContext {
  snap: FormSnapshot;
  field: Row[];
  /** trøjebærere {green, polka, white} — læses ved hvert opslag (fladen: localStorage). */
  jerseys: () => Record<string, string>;
  twpCache: Map<string, Map<string, number>> | null;
  evCache: Map<string, number> | null;
  tttCache: TttStrength | null;
  gcCache: Map<Row, number> | null;
  gcLeadCache: Set<Row> | null;
  gcActual: Map<Row, number> | null | undefined;
  profMc: Map<string, Map<Row, number>> | null;
}

export interface TttStrength {
  strength: Map<string, number>;
  rank: Map<string, number>;
  riderRank: Map<Row, number>;
  sorted: Map<string, Row[]>;
}
