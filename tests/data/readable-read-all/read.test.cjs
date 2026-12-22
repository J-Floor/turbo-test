// READ is 'all' (Node before 26: a paused stream gives all it has) or 'first' (Node 26: one chunk).
const test = globalThis.it ?? require('node:test').test;
const assert = require('node:assert/strict');
const { PassThrough, Readable, Transform } = require('node:stream');
const all = (process.env.READ ?? 'all') === 'all';
const turn = () => new Promise((r) => setImmediate(r));
test('writes in one turn', () => { const p = new PassThrough(); p.write('a'); p.write('b'); p.write('c'); assert.equal(String(p.read()), all ? 'abc' : 'a'); });
test('writes in several turns', async () => { const p = new PassThrough(); p.write('a'); await turn(); p.write('b'); assert.equal(String(p.read()), all ? 'ab' : 'a'); });
test('pushes, then nothing', () => { const r = new Readable({ read() {} }); r.push('a'); r.push('b'); assert.equal(String(r.read()), all ? 'ab' : 'a'); if (all) assert.equal(r.read(), null); });
test('a transform', async () => { const t = new Transform({ transform(c, e, cb) { cb(null, String(c).toUpperCase()); } }); t.write('a'); t.write('b'); await turn(); assert.equal(String(t.read()), all ? 'AB' : 'A'); });
test('decoded text is given whole in every version', () => { const r = new Readable({ read() {}, encoding: 'utf8' }); r.push('a'); r.push('b'); assert.equal(r.read(), 'ab'); });
test('data events keep the chunks', async () => { const r = new Readable({ read() {} }), got = []; r.push('a'); r.push('b'); r.on('data', (c) => got.push(String(c))); await turn(); assert.deepEqual(got, ['a', 'b']); });
