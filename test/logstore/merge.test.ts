import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applyChanges, normalizeDoc, materializeLog, restoreDoc, emptyDoc, canon, MAX_CONFLICTS } from '../../src/logstore/merge.js';

const NOW = '2026-07-10T12:00:00.000Z';
const at = (min: number) => new Date(Date.parse(NOW) + min * 60e3).toISOString();
const ap = (doc: unknown, changes: unknown, base: number, rev: number) => applyChanges(doc, changes, base, rev, NOW).doc;
const up = (id: string, post: object, extra: object = {}) => ({ logs: { l: { up: { [id]: { post, ...extra } } } } });
const posts = (d: any) => materializeLog(d.logs.l);

test('felt ændret kun ét sted siden base overtages, uanset ur', () => {
  let d = ap(null, { fields: { k: { v: 1, at: at(-60) } } }, 0, 1);
  d = ap(d, { fields: { k: { v: 2, at: '1999-01-01T00:00:00.000Z' } } }, 1, 2); // ur der går forkert: ligegyldigt, ingen konflikt
  assert.equal(d.fields.k.v, 2);
  assert.equal(d.fields.k.rev, 2);
});

test('ægte konflikt: nyeste vinder, taberen gemmes i conflicts; ligestilling = senest modtaget', () => {
  let d = ap(null, { fields: { k: { v: 'a', at: at(-60) } } }, 0, 1);
  d = ap(d, { fields: { k: { v: 'b', at: at(-5) } } }, 1, 2);
  d = ap(d, { fields: { k: { v: 'c', at: at(-10) } } }, 1, 3); // ældre ændring, samme base → taber
  assert.equal(d.fields.k.v, 'b');
  assert.deepEqual(d.conflicts.map((c) => c.value), ['c']);
  d = ap(d, { fields: { k: { v: 'd', at: at(-5) } } }, 1, 4); // samme tid → senest modtaget
  assert.equal(d.fields.k.v, 'd');
});

test('post: felter flettes enkeltvis; fjernet felt; ny post får alle felter', () => {
  let d = ap(null, up('p1', { a: 1, b: 2, c: 3 }, { at: at(-60) }), 0, 1);
  d = ap(d, up('p1', { a: 1, b: 20 }, { set: { b: at(-5) }, unset: { c: at(-5) } }), 1, 2);
  d = ap(d, up('p1', { a: 10, b: 2, c: 3 }, { set: { a: at(-4) } }), 1, 3);
  assert.deepEqual(posts(d), [{ a: 10, b: 20, _sid: 'p1' }]);
});

test('svag ændring (første synk) udfylder kun tomme/manglende felter', () => {
  let d = ap(null, up('p1', { a: 1, b: '', c: null }), 0, 1);
  d = ap(d, up('p1', { a: 2, b: 'udfyldt', c: 5, d: 'ny' }, { weak: true }), 0, 2);
  assert.deepEqual(posts(d), [{ a: 1, b: 'udfyldt', c: 5, d: 'ny', _sid: 'p1' }]);
  assert.equal(d.conflicts[0].value, 2);
  d = ap(d, { fields: { u: { v: 'server', at: at(-1) } } }, 2, 3);
  d = ap(d, { fields: { u: { v: 'enhed', at: at(0), weak: true } } }, 0, 4);
  assert.equal(d.fields.u.v, 'server');
});

test('sletning: gravsten med serverens tid; gammel enhed genopliver ikke; senere ændring gør', () => {
  let d = ap(null, up('p1', { a: 1 }, { at: at(-60) }), 0, 1);
  d = ap(d, { logs: { l: { del: { p1: { at: '2099-01-01T00:00:00.000Z', k: 'nøgle' } } } } }, 1, 2);
  assert.deepEqual(d.logs.l.tomb.p1, { rev: 2, at: NOW, k: 'nøgle' });
  const stale = ap(d, up('p1', { a: 1 }, { weak: true }), 0, 3);
  assert.deepEqual(posts(stale), []);
  const older = ap(d, up('p1', { a: 5 }, { set: { a: at(-30) } }), 1, 3);
  assert.deepEqual(posts(older), []);
  // (serverens ur er nu gået videre)
  const later = applyChanges(d, up('p1', { a: 7, b: 1 }, { set: { b: at(5) } }), 1, 3, at(10)).doc;
  assert.deepEqual(posts(later), [{ a: 7, b: 1, _sid: 'p1' }]);
  assert.equal(later.logs.l.tomb.p1, undefined);
});

test('sletning afvises, hvis posten er ændret senere end sletningen (samtidigt)', () => {
  let d = ap(null, up('p1', { a: 1 }), 0, 1);
  d = ap(d, up('p1', { a: 2 }, { set: { a: at(-1) } }), 1, 2);
  const d2 = ap(d, { logs: { l: { del: { p1: { at: at(-2) } } } } }, 1, 3);
  assert.deepEqual(posts(d2), [{ a: 2, _sid: 'p1' }]);
  const d3 = ap(d, { logs: { l: { del: { p1: { at: at(-2) } } } } }, 2, 3); // klienten kendte rettelsen
  assert.deepEqual(posts(d3), []);
});

test('rækkefølge: som sidens import (savedAt), derefter oprettelse; feltrækkefølge bevares', () => {
  let d = ap(null, { logs: { l: { up: {
    pb: { post: { savedAt: '2026-07-02', z: 1, a: 2 }, at: at(-1), i: 0 },
    pa: { post: { savedAt: '2026-07-01', y: 1 }, at: at(-1), i: 1 },
    pc: { post: { savedAt: '2026-07-02', x: 1 }, at: at(-2), i: 2 },
  } } } }, 0, 1);
  assert.deepEqual(posts(d).map((p: any) => p._sid), ['pa', 'pc', 'pb']);
  assert.deepEqual(Object.keys(posts(d)[2]), ['savedAt', 'z', 'a', '_sid']);
  d = ap(d, up('pb', { savedAt: '2026-07-02', z: 1, a: 3, n: 1 }, { set: { a: at(0), n: at(0) } }), 1, 2);
  assert.deepEqual(Object.keys(posts(d)[2]), ['savedAt', 'z', 'a', 'n', '_sid']);
});

test('conflicts holdes under loftet', () => {
  let d: any = ap(null, { fields: { k: { v: 0, at: at(0) } } }, 0, 1);
  for (let i = 0; i < MAX_CONFLICTS + 20; i++) d = ap(d, { fields: { k: { v: i + 1, at: at(-100) } } }, 0, i + 2);
  assert.equal(d.conflicts.length, MAX_CONFLICTS);
});

test('rul tilbage stempler alt som ny version', () => {
  const d = ap(null, up('p1', { a: 1 }), 0, 1);
  const r = restoreDoc(d, 9);
  assert.equal(r.logs.l.posts.p1.f.a.rev, 9);
  assert.deepEqual(posts(r), posts(d));
});

test('korrupt dokument: ødelagte dele droppes, resten bevares, intet kaster', () => {
  for (const bad of [null, 42, 'tekst', [], { fields: 7, logs: 'x' }, { schema: 1, logs: { l: 5 } }, { schema: 2, logs: { l: 5 } }]) {
    assert.deepEqual(normalizeDoc(bad), emptyDoc());
  }
  const mixed = {
    schema: 2,
    fields: { ok: { v: 1, rev: 1, at: at(0) }, broken: 'x', ['__proto__']: { v: 1 } },
    logs: { l: { posts: { pgood: { c: { rev: 1, at: at(0), i: 0 }, f: { a: { v: 1, rev: 1, at: at(0) }, _sid: { v: 'x' } } }, 'bad id': { f: {} }, pbad: 'x' }, tomb: { pt: { at: 'ikke-en-dato' } } } },
  };
  const n = normalizeDoc(JSON.parse(JSON.stringify(mixed)));
  assert.deepEqual(Object.keys(n.fields), ['ok']);
  assert.deepEqual(Object.keys(n.logs.l.posts), ['pgood']);
  assert.deepEqual(Object.keys(n.logs.l.posts.pgood.f), ['a']);
  assert.equal(n.logs.l.tomb.pt.at, '1970-01-01T00:00:00.000Z');
  assert.doesNotThrow(() => applyChanges(mixed, { logs: 5, fields: [1] }, 0, 2, NOW));
});

test('canon er uafhængig af nøgleorden', () => {
  assert.equal(canon({ b: 1, a: [{ d: 1, c: 2 }] }), canon({ a: [{ c: 2, d: 1 }], b: 1 }));
});
