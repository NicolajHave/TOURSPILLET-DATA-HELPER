// Kandidat-boardet: kaptajnvalg, varians-alternativ, udgåede ryttere m.m.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { computeBoard, GC_DAILY, YELLOW, JERSEY_KR } from '../../src/engine';
import { syntheticSnap, syntheticHoldet } from '../helpers/synthetic';

test('kaptajn = max forventet SAMLET vækst (ev + GC + trøjer), ikke kun ev', () => {
  // faktisk GC med en svag rytter som eneste GC-betaler → ingen GC-indkomst i toppen
  const probe = syntheticSnap();
  const weak = [...computeBoard(probe, syntheticHoldet(probe), { profile: 'sprint' }).rows].sort((a, b) => a.ev! - b.ev!)[0].name;
  const snap0 = syntheticSnap({ actualGc: [{ rank: 10, name: weak }] });
  const b0 = computeBoard(snap0, syntheticHoldet(snap0), { profile: 'sprint' });
  const byEv = [...b0.rows].sort((a, b) => b.ev! - a.ev!);
  const [A, B] = byEv;
  assert.equal(b0.captain, A); // uden GC-indkomst i toppen: højeste ev
  assert.ok(A.ev! - B.ev! < 120000, 'forudsætning: gabet kan lukkes af gul trøje');
  // B fører den faktiske samlede stilling → +125k/dag i GC-kanalen
  const snap = syntheticSnap({ actualGc: [{ rank: 1, name: B.name }] });
  const b = computeBoard(snap, syntheticHoldet(snap), { profile: 'sprint' });
  assert.equal(b.captain!.name, B.name);
  const cap = b.captain!;
  assert.equal(cap.gcDay, GC_DAILY[0] + YELLOW);
  assert.ok(Math.abs(cap.evGrowth! - (cap.ev! + (1 - cap.pDnf!) * cap.gcDay!)) < 1e-6);
  // varians-alternativet måles på samme mål
  if (b.varAlt) assert.ok(b.varAlt.evGrowth! + b.varAlt.sigma! > cap.evGrowth!);
});

test('kaptajn: trøjepenge tæller med; TTT dobbelttæller ikke GC (allerede i ev)', () => {
  const snap = syntheticSnap();
  const b0 = computeBoard(snap, syntheticHoldet(snap), { profile: 'mountain' });
  const second = [...b0.rows].sort((a, b) => b.ev! - a.ev!)[1];
  const j = { green: second.name, polka: second.name, white: second.name };
  const b = computeBoard(snap, syntheticHoldet(snap), { profile: 'mountain', jerseys: () => j });
  const r = b.rows.find((x) => x.name === second.name)!;
  assert.ok(r.gcDay! >= JERSEY_KR.green + JERSEY_KR.polka + JERSEY_KR.white);
  // TTT: GC-væksten ligger i ev via kryds-rækkefølgen → evGrowth = ev uden trøjer
  const t = computeBoard(snap, syntheticHoldet(snap), { profile: 'ttt' });
  for (const x of t.rows) assert.ok(Math.abs(x.evGrowth! - x.ev!) < 1e-9, x.name);
  assert.equal(t.captain, t.rows.reduce((a, c) => (c.evGrowth! > a.evGrowth! ? c : a)));
});

// ---------------- udbrudsreglen (break) ----------------
import { breakGcLeaders, breakStrength, BREAK_GC_DAMP, BREAK_GC_LEADERS, createContext } from '../../src/engine';
import { rowsOf } from '../helpers/synthetic';

test('break: med faktisk GC holdes KUN de faktiske GC-top-10 tilbage — dæmpet, ikke nulstillet', () => {
  const base = syntheticSnap();
  const rows0 = rowsOf(base);
  // en stærk klatrer, der IKKE ligger til i klassementet (Schmid/Pidcock-typen)
  const ctx0 = createContext(base, rows0);
  const modelTop = [...breakGcLeaders(ctx0)];
  assert.equal(modelTop.length, BREAK_GC_LEADERS); // fallback uden stilling
  const outsider = modelTop[0];
  const gcNames = rows0.filter((r) => !modelTop.includes(r)).slice(0, 10).map((r) => r.name);
  const snap = syntheticSnap({ actualGc: gcNames.map((name, i) => ({ rank: i + 1, name })) });
  const rows = rowsOf(snap); const ctx = createContext(snap, rows);
  const leaders = breakGcLeaders(ctx);
  assert.deepEqual([...leaders].map((r) => r.name).sort(), [...gcNames].sort());
  const o = rows.find((r) => r.name === outsider.name)!;
  assert.equal(leaders.has(o), false);
  // outsideren har fuld styrke; en GC-rytter har præcis BREAK_GC_DAMP × fuld styrke (> 0)
  const free = createContext(snap, rows); free.gcLeadCache = new Set(); // ingen holdes tilbage
  const g = rows.filter((r) => gcNames.includes(r.name)).reduce((a, b) => (breakStrength(free, b) > breakStrength(free, a) ? b : a));
  const full = breakStrength(free, g);
  assert.ok(full > 0);
  assert.ok(breakStrength(ctx, o) > 0);
  assert.ok(Math.abs(breakStrength(ctx, g) - BREAK_GC_DAMP * full) < 1e-12);
  assert.ok(breakStrength(ctx, g) > 0);
});

test('break uden faktisk GC: fallback (model-top-12) dæmpes i stedet for at nulstilles', () => {
  const snap = syntheticSnap();
  const rows = rowsOf(snap); const ctx = createContext(snap, rows);
  for (const r of breakGcLeaders(ctx)) assert.ok(breakStrength(ctx, r) > 0, r.name);
  const b = computeBoard(snap, syntheticHoldet(snap), { profile: 'break' });
  const lead = breakGcLeaders(b.ctx);
  for (const r of b.rows) if (lead.has(r)) assert.ok(r.pWin! > 0, `${r.name} har stadig sandsynlighedsmasse`);
});

// ---------------- én fælles simulering: tabel = rådgiver = turnering ----------------
import { evOnProfile, tournamentSim, gcDayOf } from '../../src/engine';

for (const [profile, finale] of [['sprint', 'boulevard'], ['sprint', 'teknisk'], ['sprint', 'opad'], ['mountain', 'boulevard'], ['break', 'boulevard'], ['ttt', 'boulevard']]) {
  test(`fælles simulering: tabellens ev = rådgiverens evOnProfile (${profile}/${finale}, med ⚑)`, () => {
    const snap = syntheticSnap(); const raw = syntheticHoldet(snap);
    const probe = computeBoard(snap, raw, { profile, finale });
    const ex = new Set([probe.captain!.name]);
    const b = computeBoard(snap, raw, { profile, finale, excluded: ex });
    for (const r of b.rows) assert.equal(evOnProfile(b.ctx, r, profile), r.ev, r.name);
    const exRow = b.rows.find((r) => r.ex)!;
    assert.equal(exRow.pWin, 0); assert.equal(exRow.pTop15, 0);
    assert.notEqual(b.captain!.name, exRow.name);
  });
}

test('fælles simulering: turneringstjekkets kaptajn-forskel = forskel i tabellens (placering + holdbonus + GC)', () => {
  const snap = syntheticSnap(); const raw = syntheticHoldet(snap);
  const b = computeBoard(snap, raw, { profile: 'sprint', finale: 'teknisk' });
  const cnt = new Map<string, number>(); const my: string[] = [];
  for (const r of b.rows) { if (my.length === 8) break; if ((cnt.get(r.team) || 0) >= 2) continue; cnt.set(r.team, (cnt.get(r.team) || 0) + 1); my.push(r.name); }
  const res: any = tournamentSim(b.ctx, 'sprint', my, my[0]);
  const byName = new Map(b.rows.map((r) => [r.name, r]));
  const val = (nm: string) => { const r = byName.get(nm)!; return r.evPlace! + r.teamBonus! + gcDayOf(b.ctx, r); };
  const ev = new Map(res.captains.map((c: any) => [c.name, c.ev]));
  for (const nm of my.slice(1)) assert.ok(Math.abs((ev.get(my[0]) as number) - (ev.get(nm) as number) - (val(my[0]) - val(nm))) < 1e-6, nm);
});

// ---------------- udgåede ryttere på eget hold ----------------
import { adviseCore, OUT_STAGE_EV, PEN_DNS, growthOnProfile } from '../../src/engine';

test('udgåede (isOut): valgbare/sælgbare med ev = −DNS-straf, men uden for kandidatlisten og simuleringen', () => {
  const snap = syntheticSnap();
  const probe = computeBoard(snap, syntheticHoldet(snap), { profile: 'sprint' });
  const favName = probe.captain!.name;
  const favIdx = snap.riders.findIndex((r) => r.name === favName);
  const raw = syntheticHoldet(snap, [favIdx]);
  const b = computeBoard(snap, raw, { profile: 'sprint' });
  assert.equal(OUT_STAGE_EV, -PEN_DNS);
  assert.equal(b.rows.some((r) => r.name === favName), false);           // ikke kandidat
  assert.equal(b.ctx.field.some((r) => r.name === favName), false);      // ingen sandsynlighedsmasse
  const o = b.out.find((r) => r.name === favName)!;
  assert.ok(o && o.out && b.selectable.includes(o));
  assert.equal(o.ev, -100000);
  assert.equal(evOnProfile(b.ctx, o, 'mountain'), -100000);
  assert.equal(growthOnProfile(b.ctx, o, 'sprint'), -100000);
  assert.notEqual(b.captain!.name, favName);
  // Σ pWin over feltet er stadig 1 uden den udgåede
  assert.ok(Math.abs(b.rows.reduce((s, r) => s + r.pWin!, 0) - 1) < 1e-9);

  // hold med den udgåede: rådgiveren virker og anbefaler at sælge ham
  const cnt = new Map<string, number>([[o.team, 1]]); const squad = [o];
  for (const r of b.rows) { if (squad.length === 8) break; if ((cnt.get(r.team) || 0) >= 2) continue; cnt.set(r.team, (cnt.get(r.team) || 0) + 1); squad.push(r); }
  const { top } = adviseCore(b.ctx, squad, 0, ['sprint', 'mountain', 'sprint']);
  assert.equal(top[0].X, o);
  assert.ok(top.every((p) => !p.Y.out));
  // turneringstjekket accepterer holdet (8 ryttere inkl. den udgåede)
  const res: any = tournamentSim(b.ctx, 'sprint', squad.map((r) => r.name), squad[1].name);
  assert.ok(res && !res.error && res.my.length === 8);
  const capOut = res.captains.find((c: any) => c.name === favName);
  const capOther = res.captains.find((c: any) => c.name === squad[1].name);
  assert.ok(capOut.ev < capOther.ev);
});
