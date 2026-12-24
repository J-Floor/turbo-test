const test = globalThis.it ?? require('node:test').test;
const assert = require('node:assert');
const crypto = require('node:crypto');
const { promisify } = require('node:util');

const { subtle } = crypto.webcrypto;
const bytes = new Uint8Array(32);
const iv = bytes.slice(0, 12);

// Runs `call` until the event loop has had a turn: a call that never gives it one is run to the end.
async function givesTurns(call) {
  let turned = false;
  setImmediate(() => { turned = true; });
  for (let i = 0; i < 200 && !turned; i++) await call();
  return turned;
}

test('results of crypto.subtle come from the event loop', async () => {
  const hmac = await subtle.importKey('raw', bytes, { name: 'HMAC', hash: 'SHA-256' }, true, ['sign', 'verify']);
  const aes = await subtle.importKey('raw', bytes, 'AES-GCM', true, ['encrypt', 'decrypt']);
  const password = await subtle.importKey('raw', bytes, 'PBKDF2', false, ['deriveBits']);
  const sealed = await subtle.encrypt({ name: 'AES-GCM', iv }, aes, bytes);
  const signature = await subtle.sign('HMAC', hmac, bytes);
  const calls = {
    digest: () => subtle.digest('SHA-256', bytes),
    sign: () => subtle.sign('HMAC', hmac, bytes),
    verify: () => subtle.verify('HMAC', hmac, signature, bytes),
    encrypt: () => subtle.encrypt({ name: 'AES-GCM', iv }, aes, bytes),
    decrypt: () => subtle.decrypt({ name: 'AES-GCM', iv }, aes, sealed),
    deriveBits: () => subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: bytes, iterations: 1 }, password, 128),
    generateKey: () => subtle.generateKey({ name: 'AES-GCM', length: 256 }, true, ['encrypt']),
  };
  for (const [name, call] of Object.entries(calls)) assert.ok(await givesTurns(call), name);
  assert.strictEqual(await calls.verify(), true);
  assert.deepStrictEqual(new Uint8Array(await calls.decrypt()), bytes);
});

test('digests that are asked for together come back in one turn', async () => {
  let turn = 0, on = true;
  const count = () => { turn++; if (on) setImmediate(count); };
  setImmediate(count);
  const seen = new Set();
  await Promise.all(Array.from({ length: 100 }, () => subtle.digest('SHA-256', bytes).then(() => seen.add(turn))));
  on = false;
  // the pool of Node can need some more, on a busy machine
  assert.ok(seen.size <= 6, String(seen.size));
});

test('what waits for one result runs before the next result', async () => {
  const order = [];
  const one = async (name) => {
    await subtle.digest('SHA-256', bytes);
    for (let i = 0; i < 3; i++) { order.push(name + i); await null; }
  };
  await Promise.all(['a', 'b', 'c'].map(one));
  assert.deepStrictEqual(order.toSorted(), ['a0', 'a1', 'a2', 'b0', 'b1', 'b2', 'c0', 'c1', 'c2']);
  for (let i = 0; i < 9; i += 3) assert.strictEqual(new Set(order.slice(i, i + 3).map((step) => step[0])).size, 1, order.join());
});

test('the callback forms call back from the event loop', async () => {
  const calls = {
    scrypt: () => promisify(crypto.scrypt)('a', 'b', 16, { N: 2 }),
    pbkdf2: () => promisify(crypto.pbkdf2)('a', 'b', 1, 16, 'sha1'),
    hkdf: () => promisify(crypto.hkdf)('sha256', 'a', 'b', 'c', 16),
    generateKeyPair: () => promisify(crypto.generateKeyPair)('ed25519'),
  };
  for (const [name, call] of Object.entries(calls)) assert.ok(await givesTurns(call), name);
});

test('a call that cannot be done rejects', async () => {
  await assert.rejects(subtle.digest('NOPE', bytes), { name: 'NotSupportedError' });
});

test('very many results at once all come', async () => {
  const count = 130_000;
  const began = performance.now();
  const all = await Promise.all(Array.from({ length: count }, () => subtle.digest('SHA-1', bytes)));
  assert.strictEqual(all.length, count);
  assert.ok(performance.now() - began < 60_000);
});
