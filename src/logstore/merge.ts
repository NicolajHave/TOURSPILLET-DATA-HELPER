// Ren flettelogik for tilstandsdokumentet. Ingen I/O. Spejles i public/logsync.js (normalizeDoc,
// materializeLog, canon) — test/logstore/client.test.ts beviser, at de to giver det samme.
//
// Dokumentet (schema 2) ejes af serveren. Klienten sender kun ÆNDRINGER i forhold til den version,
// den sidst synkede mod (baseVersion); serveren fletter dem ind (applyChanges) og stempler hver ændring
// med det nye versionsnummer (rev). Dermed afgøres "har to enheder ændret det samme?" af serverens egen
// rækkefølge, ikke af enhedernes ure:
//
//   fields: nøgle -> Cell                                   (hele værdier: hold, indstillinger …)
//   logs:   nøgle -> { posts: id -> Post, tomb: id -> Tomb } (lister af poster: beslutningsloggen)
//     Post = { c: { rev, at, i }, f: feltnavn -> Cell }      (hvert felt i posten flettes for sig)
//     Tomb = { rev, at, k }                                  (gravsten: en bevidst slettet post)
//   Cell = { v?, rev, at }  — uden v = feltet er fjernet. rev = versionen, hvor værdien sidst ændredes;
//          at = enhedens tidspunkt for ændringen, aldrig senere end serverens ur ved modtagelsen.
//   conflicts: de seneste værdier, der tabte en ægte konflikt (så intet forsvinder sporløst).
//
// Regler i applyChanges:
//   - Et felt, som ingen anden har ændret siden klientens baseVersion (cell.rev <= base), overtages.
//   - Ægte konflikt (samme felt ændret begge steder): nyeste `at` vinder, taberen gemmes i conflicts.
//   - "Svage" ændringer (enhedens første synk — ukendt alder) udfylder kun det, serveren ikke har (eller har tomt).
//   - Sletning af en post fjerner den kun, hvis ingen har ændret den senere end sletningen; ellers afvises
//     sletningen. Gravstenens tid kan aldrig ligge efter serverens ur.
//   - En ændring af en slettet post, foretaget EFTER sletningen, genopliver posten (med hele indholdet).

export interface Cell { v?: unknown; rev: number; at: string }
export interface PostRec { c: { rev: number; at: string; i: number }; f: Record<string, Cell> }
export interface Tomb { rev: number; at: string; k: string }
export interface LogCol { posts: Record<string, PostRec>; tomb: Record<string, Tomb> }
export interface Conflict { rev: number; at: string; key: string; id?: string; field?: string; value: unknown; why: string }
export interface StateDoc {
  schema: 2;
  fields: Record<string, Cell>;
  logs: Record<string, LogCol>;
  conflicts: Conflict[];
}

export interface FieldChange { v?: unknown; del?: boolean; at?: string; weak?: boolean }
export interface PostUpsert {
  /** Postens fulde indhold hos klienten (uden id-feltet). */
  post: Record<string, unknown>;
  /** Felter ændret i forhold til klientens base -> tidspunkt. Mangler = alle felter (ny post / første synk). */
  set?: Record<string, string>;
  /** Felter fjernet i forhold til klientens base -> tidspunkt. */
  unset?: Record<string, string>;
  /** Hvornår enheden første gang så posten (bruges kun til rækkefølge). */
  at?: string;
  /** Postens plads i enhedens liste (rækkefølge for poster oprettet i samme gemning). */
  i?: number;
  weak?: boolean;
}
export interface PostDelete { at?: string; k?: string }
export interface Changes {
  fields?: Record<string, FieldChange>;
  logs?: Record<string, { up?: Record<string, PostUpsert>; del?: Record<string, PostDelete> }>;
}

export const ID_FIELD = '_sid';
export const MAX_CONFLICTS = 100;
const EPOCH = '1970-01-01T00:00:00.000Z';
const BAD_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

const isObj = (x: unknown): x is Record<string, any> => !!x && typeof x === 'object' && !Array.isArray(x);
const okKey = (k: string) => !BAD_KEYS.has(k);
const okField = (k: string) => okKey(k) && k !== ID_FIELD;
const own = (o: object, k: string) => Object.prototype.hasOwnProperty.call(o, k);

export function emptyDoc(): StateDoc { return { schema: 2, fields: {}, logs: {}, conflicts: [] }; }

function ts(x: unknown): string {
  if (typeof x !== 'string' || Number.isNaN(Date.parse(x))) return EPOCH;
  return new Date(x).toISOString();
}
const isBlank = (x: unknown) => x === null || x === '' || (Array.isArray(x) && !x.length) || (isObj(x) && !Object.keys(x).length);
function rv(x: unknown): number { return typeof x === 'number' && Number.isInteger(x) && x >= 0 ? x : 0; }

/** Stabil JSON (sorterede nøgler) — bruges til sammenligning. */
export function canon(x: unknown): string {
  if (Array.isArray(x)) return '[' + x.map(canon).join(',') + ']';
  if (isObj(x)) return '{' + Object.keys(x).sort().map((k) => JSON.stringify(k) + ':' + canon(x[k])).join(',') + '}';
  return JSON.stringify(x === undefined ? null : x);
}

function normCell(c: unknown): Cell | null {
  if (!isObj(c)) return null;
  const out: Cell = { rev: rv(c.rev), at: ts(c.at) };
  if (own(c, 'v')) out.v = c.v === undefined ? null : c.v;
  return out;
}

/** Gør et vilkårligt (evt. korrupt) objekt til et gyldigt dokument. Ødelagte dele droppes enkeltvis. */
export function normalizeDoc(raw: unknown): StateDoc {
  const doc = emptyDoc();
  if (!isObj(raw) || raw.schema !== 2) return doc;
  if (isObj(raw.fields)) {
    for (const k of Object.keys(raw.fields)) {
      if (!okKey(k)) continue;
      const c = normCell(raw.fields[k]);
      if (c) doc.fields[k] = c;
    }
  }
  if (isObj(raw.logs)) {
    for (const k of Object.keys(raw.logs)) {
      const c = raw.logs[k];
      if (!okKey(k) || !isObj(c)) continue;
      const col: LogCol = { posts: {}, tomb: {} };
      if (isObj(c.posts)) {
        for (const id of Object.keys(c.posts)) {
          const p = c.posts[id];
          if (!okKey(id) || !ID_RE.test(id) || !isObj(p) || !isObj(p.f)) continue;
          const cr = isObj(p.c) ? p.c : {};
          const rec: PostRec = { c: { rev: rv(cr.rev), at: ts(cr.at), i: rv(cr.i) }, f: {} };
          for (const f of Object.keys(p.f)) {
            if (!okField(f)) continue;
            const cell = normCell(p.f[f]);
            if (cell) rec.f[f] = cell;
          }
          col.posts[id] = rec;
        }
      }
      if (isObj(c.tomb)) {
        for (const id of Object.keys(c.tomb)) {
          const t = c.tomb[id];
          if (!okKey(id) || !ID_RE.test(id) || !isObj(t) || own(col.posts, id)) continue;
          col.tomb[id] = { rev: rv(t.rev), at: ts(t.at), k: typeof t.k === 'string' ? t.k : '' };
        }
      }
      doc.logs[k] = col;
    }
  }
  if (Array.isArray(raw.conflicts)) {
    for (const x of raw.conflicts.slice(-MAX_CONFLICTS)) {
      if (!isObj(x) || typeof x.key !== 'string') continue;
      const c: Conflict = { rev: rv(x.rev), at: ts(x.at), key: x.key, value: x.value === undefined ? null : x.value, why: typeof x.why === 'string' ? x.why : '' };
      if (typeof x.id === 'string') c.id = x.id;
      if (typeof x.field === 'string') c.field = x.field;
      doc.conflicts.push(c);
    }
  }
  return doc;
}

/** Postens indhold som siden kender det (felter i gemt rækkefølge) plus id-feltet til sidst. */
export function postValue(id: string, p: PostRec): Record<string, unknown> {
  const o: Record<string, unknown> = {};
  for (const f of Object.keys(p.f)) if (own(p.f[f], 'v')) o[f] = p.f[f].v;
  o[ID_FIELD] = id;
  return o;
}

function sortKey(id: string, p: PostRec): [string, string, number, number, string] {
  const s = p.f.savedAt && typeof p.f.savedAt.v === 'string' ? p.f.savedAt.v : '';
  return [s, p.c.at, p.c.rev, p.c.i, id];
}
function cmpKey(a: (string | number)[], b: (string | number)[]): number {
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i] < b[i] ? -1 : 1;
  return 0;
}

/** De levende poster som liste — sorteret som sidens egen import (savedAt), derefter oprettelse og id. */
export function materializeLog(col: LogCol | undefined): Record<string, unknown>[] {
  if (!col) return [];
  return Object.keys(col.posts)
    .map((id) => ({ id, k: sortKey(id, col.posts[id]) }))
    .sort((a, b) => cmpKey(a.k, b.k))
    .map(({ id }) => postValue(id, col.posts[id]));
}

// ───────────── serverens fletning ─────────────

export interface ApplyResult { doc: StateDoc; changed: boolean; conflicts: number }

/**
 * Flet en klients ændringer ind i serverens dokument.
 * @param base  den version klienten byggede sine ændringer på
 * @param rev   den nye version (nuværende + 1)
 * @param now   serverens ur (ISO). Ingen tid i resultatet kommer efter den.
 */
export function applyChanges(current: unknown, changes: unknown, base: number, rev: number, now: string): ApplyResult {
  const doc = normalizeDoc(structuredCloneSafe(current));
  const nowMs = Date.parse(now);
  let changed = false, nConf = 0;
  const clamp = (x: unknown): string => {
    const t = typeof x === 'string' ? Date.parse(x) : NaN;
    return new Date(Number.isNaN(t) ? nowMs : Math.min(t, nowMs)).toISOString();
  };
  const lose = (c: Omit<Conflict, 'rev' | 'at'>) => {
    doc.conflicts.push({ rev, at: now, ...c });
    if (doc.conflicts.length > MAX_CONFLICTS) doc.conflicts.splice(0, doc.conflicts.length - MAX_CONFLICTS);
    nConf++; changed = true;
  };
  // Afgør ét felt. Returnerer den nye celle, eller null hvis den eksisterende bliver.
  const decide = (cell: Cell | undefined, has: boolean, v: unknown, at: string, weak: boolean, where: Omit<Conflict, 'rev' | 'at' | 'value' | 'why'>): Cell | null => {
    const curHas = !!cell && own(cell, 'v');
    if (curHas === has && (!has || canon(cell!.v) === canon(v))) return null; // samme værdi: intet at gøre
    const next: Cell = has ? { v, rev, at } : { rev, at };
    if (weak) {
      // udfyld kun det, serveren ikke har: feltet findes ikke, eller værdien er tom ('' / null / [] / {})
      if (has && (!cell || (curHas && isBlank(cell.v)))) return next;
      if (has) lose({ ...where, value: v, why: 'første synk: serverens værdi beholdt' });
      return null;
    }
    if (!cell || cell.rev <= base) return next;                // ingen andre har rørt feltet siden klientens base
    if (at >= cell.at) {                                       // ægte konflikt: nyeste ændring vinder
      if (curHas) lose({ ...where, value: cell.v, why: 'samtidig ændring: nyere værdi vandt' });
      return next;
    }
    if (has) lose({ ...where, value: v, why: 'samtidig ændring: nyere værdi vandt' });
    return null;
  };

  const ch = isObj(changes) ? changes : {};
  if (isObj(ch.fields)) {
    for (const key of Object.keys(ch.fields)) {
      const c = ch.fields[key];
      if (!okKey(key) || !isObj(c)) continue;
      const has = !c.del && own(c, 'v');
      if (!has && !c.del) continue;
      const n = decide(doc.fields[key], has, has ? c.v : undefined, clamp(c.at), !!c.weak, { key });
      if (n) { doc.fields[key] = n; changed = true; }
    }
  }
  if (isObj(ch.logs)) {
    for (const key of Object.keys(ch.logs)) {
      const lc = ch.logs[key];
      if (!okKey(key) || !isObj(lc)) continue;
      const col = doc.logs[key] || (doc.logs[key] = { posts: {}, tomb: {} });
      const up = isObj(lc.up) ? lc.up : {};
      for (const id of Object.keys(up)) {
        const u = up[id];
        if (!okKey(id) || !ID_RE.test(id) || !isObj(u) || !isObj(u.post)) continue;
        const post = u.post as Record<string, unknown>;
        const weak = !!u.weak;
        const created = clamp(u.at);
        const set: Record<string, string> = {};
        if (!weak && isObj(u.set)) { for (const f of Object.keys(u.set)) if (okField(f)) set[f] = clamp(u.set[f]); }
        else for (const f of Object.keys(post)) if (okField(f)) set[f] = created;
        const unset: Record<string, string> = {};
        if (!weak && isObj(u.unset)) for (const f of Object.keys(u.unset)) if (okField(f) && !own(post, f)) unset[f] = clamp(u.unset[f]);
        const fullCells = (): Record<string, Cell> => {
          const f: Record<string, Cell> = {};
          for (const name of Object.keys(post)) if (okField(name)) f[name] = { v: post[name] === undefined ? null : post[name], rev, at: set[name] || created };
          return f;
        };
        const p = col.posts[id];
        if (p) {
          for (const f of Object.keys(set)) {
            const has = own(post, f);
            const n = decide(p.f[f], has, post[f], set[f], weak, { key, id, field: f });
            if (n) { p.f[f] = n; changed = true; }
          }
          for (const f of Object.keys(unset)) {
            const n = decide(p.f[f], false, undefined, unset[f], false, { key, id, field: f });
            if (n) { p.f[f] = n; changed = true; }
          }
          continue;
        }
        const t = col.tomb[id];
        if (t) {
          const ats = [...Object.values(set), ...Object.values(unset)];
          const latest = ats.length ? ats.reduce((a, b) => (a > b ? a : b)) : created;
          if (!weak && latest > t.at) {                          // ændret efter sletningen: posten lever igen
            delete col.tomb[id];
            col.posts[id] = { c: { rev, at: created, i: rv(u.i) }, f: fullCells() };
            changed = true;
          } else {
            lose({ key, id, value: post, why: weak ? 'posten var slettet (første synk)' : 'posten var slettet senere end ændringen' });
          }
          continue;
        }
        col.posts[id] = { c: { rev, at: created, i: rv(u.i) }, f: fullCells() };
        changed = true;
      }
      const del = isObj(lc.del) ? lc.del : {};
      for (const id of Object.keys(del)) {
        const d = del[id];
        if (!okKey(id) || !ID_RE.test(id)) continue;
        const p = col.posts[id];
        if (!p) continue;
        const at = clamp(isObj(d) ? d.at : undefined);
        const cells = Object.values(p.f);
        if (cells.some((c) => c.rev > base && c.at > at)) {       // ændret senere end sletningen: sletningen afvises
          lose({ key, id, value: null, why: 'sletning afvist: posten blev ændret senere' });
          continue;
        }
        if (cells.some((c) => c.rev > base)) lose({ key, id, value: postValue(id, p), why: 'slettet trods samtidig (ældre) ændring' });
        delete col.posts[id];
        col.tomb[id] = { rev, at, k: isObj(d) && typeof d.k === 'string' ? d.k.slice(0, 2000) : '' };
        changed = true;
      }
    }
  }
  return { doc, changed, conflicts: nConf };
}

/** Et gammelt dokument gjort til en ny version (rul tilbage). Alt stemples med den nye version, så
 *  enheder, der havde ændringer undervejs, behandles som en samtidig ændring og ikke stille overskrives. */
export function restoreDoc(old: unknown, rev: number): StateDoc {
  const doc = normalizeDoc(structuredCloneSafe(old));
  for (const c of Object.values(doc.fields)) c.rev = rev;
  for (const col of Object.values(doc.logs)) {
    for (const p of Object.values(col.posts)) for (const c of Object.values(p.f)) c.rev = rev;
    for (const t of Object.values(col.tomb)) t.rev = rev;
  }
  return doc;
}

function structuredCloneSafe<T>(x: T): T {
  if (x === null || x === undefined || typeof x !== 'object') return x;
  return JSON.parse(JSON.stringify(x));
}
