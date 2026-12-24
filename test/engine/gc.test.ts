// GC-kanalen: ægte stilling (snap.actualGc) → felt-rækker.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createContext, gcActualMap, gcRowFor, GC_DAILY, YELLOW, type FormSnapshot, type Row } from '../../src/engine';

(globalThis as any).__ENGINE_QUIET_FUZZY = true;
const row = (name: string, personId: number): Row => ({ name, personId, team: 't', own: 0, price: 1, strength: 0, hasForm: true, ex: false, form: 0, fitObj: null, spec: null });
const field = [row('Tadej Pogacar', 1), row('Remco Evenepoel', 2), row('Thomas Pidcock', 4574), row('Tim van Dijke', 4960), row('Adam Yates', 5), row('Simon Yates', 6)];
const snap = (gc: any[]) => ({ evBeta: 1, winProbGamma: 1, riders: [], actualGc: gc } as unknown as FormSnapshot);

test('gcActualMap: "Pidcock Tom" (GC 8) ↔ "Thomas Pidcock" uden personId → fuzzy-navnematch, ikke 0 kr', () => {
  const s = snap([{ rank: 1, name: 'Pogačar Tadej' }, { rank: 8, name: 'Pidcock Tom' }]);
  const ctx = createContext(s, field);
  const m = gcActualMap(ctx)!;
  assert.equal(m.get(field[0]), GC_DAILY[0] + YELLOW);
  assert.equal(m.get(field[2]), GC_DAILY[7]); // 30.000 kr — før: 0 (token-delmængde fandt ham ikke)
  assert.ok([...(s._fuzzy ?? [])].some((x) => /Pidcock Tom/.test(x))); // fallback = advarsel
});

test('gcActualMap: personId fra koblingstabellen vinder (ingen navne-gæt, ingen advarsel)', () => {
  const s = snap([{ rank: 2, name: 'Evenepoel Remco', personId: 2 }, { rank: 8, name: 'Pidcock Tom', personId: 4574 }]);
  const ctx = createContext(s, field);
  const m = gcActualMap(ctx)!;
  assert.equal(m.get(field[1]), GC_DAILY[1]);
  assert.equal(m.get(field[2]), GC_DAILY[7]);
  assert.equal(s._fuzzy, undefined);
});

test('gcRowFor: kendt personId uden for feltet → null (gætter ikke på navnet)', () => {
  const ctx = createContext(snap([]), field);
  assert.equal(gcRowFor(ctx, { name: 'Tim van Dijke', personId: 46832 }), null); // Mick (startede ikke) ≠ Tim
  assert.equal(gcRowFor(ctx, { name: 'Yates' }), null); // tvetydig → intet match
  assert.equal(gcRowFor(ctx, { name: 'Simon Yates' }), field[5]);
});
