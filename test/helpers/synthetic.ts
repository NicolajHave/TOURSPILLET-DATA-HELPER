// Syntetisk felt (40 ryttere, 8 hold) delt af motor-testene.
import { prepareSnap, type FormSnapshot, type Row } from '../../src/engine';

export function syntheticSnap(extra: Partial<FormSnapshot> = {}): FormSnapshot {
  const riders = Array.from({ length: 40 }, (_, i) => ({
    key: `rider${String.fromCharCode(97 + (i % 26))}${String.fromCharCode(97 + Math.floor(i / 26))} test`,
    name: `Test Rider${String.fromCharCode(97 + (i % 26))}${String.fromCharCode(97 + Math.floor(i / 26))}`,
    form: 1 + ((i * 37) % 17) / 4,
    fit: { sprint: ((i * 13) % 11) / 5, punch: ((i * 7) % 9) / 4, punch_steep: 0.5, break: ((i * 5) % 7) / 3, mountain: ((i * 11) % 13) / 4, itt: ((i * 3) % 5) / 2, ttt: 0 },
    n: 10,
  }));
  return prepareSnap({
    generatedAt: '2026-07-01', holdetSnapshotFile: null, races: ['test'], evBeta: 0.8, winProbGamma: 1.3,
    winProbGammaByProfile: { sprint: 1.5, mountain: 2.5, punch: 2.5, punch_steep: 2.5, break: 1, itt: 2 },
    dnfRateByProfile: { mountain: 0.034, sprint: 0.01 }, route: null, actualGc: null, riders, ...extra,
  } as FormSnapshot);
}
export function syntheticHoldet(snap: FormSnapshot, out: number[] = []) {
  const persons: Record<number, any> = {}, teams: Record<number, any> = {};
  for (let t = 0; t < 8; t++) teams[t] = { name: `Team ${t}` };
  const items = snap.riders.map((r, i) => {
    const [first, last] = r.name.split(' ');
    persons[i + 1] = { firstName: first, lastName: last };
    return { personId: i + 1, teamId: i % 8, price: 3000000 + 250000 * (i % 20), popularity: ((i * 17) % 50) / 100, isOut: out.includes(i) };
  });
  return { items, _embedded: { persons, teams } };
}
export const rowsOf = (snap: FormSnapshot): Row[] => snap.riders.map((r, i) => ({
  name: r.name, personId: i + 1, team: `Team ${i % 8}`, own: ((i * 17) % 50) / 100, price: 3000000 + 250000 * (i % 20),
  strength: r.form + snap.evBeta * (r.fit.sprint || 0), hasForm: true, ex: false, form: r.form, fitObj: r.fit, spec: null,
}));
