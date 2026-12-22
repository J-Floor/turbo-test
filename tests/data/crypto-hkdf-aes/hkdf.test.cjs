const test = globalThis.it ?? require('node:test').test;
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { subtle } = crypto.webcrypto;
const hex = (bytes) => Buffer.from(bytes).toString('hex');
const secret = (usages = ['deriveBits', 'deriveKey']) => subtle.importKey('raw', new Uint8Array(22).fill(11), 'HKDF', false, usages);
const salt = Buffer.from('000102030405060708090a0b0c', 'hex');
const info = Buffer.from('f0f1f2f3f4f5f6f7f8f9', 'hex');
const params = { name: 'HKDF', hash: 'SHA-256', salt, info };

test('RFC 5869, cases 1 and 3', async () => {
  assert.equal(hex(await subtle.deriveBits(params, await secret(), 336)),
    '3cb25f25faacd57a90434f64d0362f2a2d2d0a90cf1a5a4c5db02d56ecc4c5bf34007208d5b887185865');
  const empty = { ...params, salt: new Uint8Array(0), info: new Uint8Array(0) };
  assert.equal(hex(await subtle.deriveBits(empty, await secret(), 336)),
    '8da4e775a563c18f715f802a063c5a31b8a11f5c5ee1879ec3454e5f3c738d2d9d201395faa4b61a96c8');
});
test('every hash gives what crypto.hkdfSync gives', async () => {
  for (const [hash, digest] of [['SHA-1', 'sha1'], ['SHA-256', 'sha256'], ['sha-384', 'sha384'], [{ name: 'SHA-512' }, 'sha512']]) {
    for (const bytes of [1, 20, 64, 200]) {
      const expected = crypto.hkdfSync(digest, new Uint8Array(22).fill(11), salt, info, bytes);
      assert.equal(hex(await subtle.deriveBits({ ...params, hash }, await secret(), bytes * 8)), hex(expected));
    }
  }
});
test('deriveKey makes AES and HMAC keys', async () => {
  const bits = async (length) => hex(await subtle.deriveBits(params, await secret(), length));
  for (const [algorithm, length, usages] of [
    [{ name: 'AES-GCM', length: 256 }, 256, ['encrypt', 'decrypt']], [{ name: 'AES-CBC', length: 128 }, 128, ['encrypt']],
    [{ name: 'AES-CTR', length: 192 }, 192, ['decrypt']], [{ name: 'HMAC', hash: 'SHA-256' }, 512, ['sign']],
    [{ name: 'HMAC', hash: 'SHA-512', length: 256 }, 256, ['sign', 'verify']],
  ]) {
    const key = await subtle.deriveKey(params, await secret(), algorithm, true, usages);
    assert.equal(key.algorithm.name, algorithm.name);
    assert.equal(key.algorithm.length, length);
    assert.deepEqual([...key.usages], usages);
    assert.equal(hex(await subtle.exportKey('raw', key)), await bits(length));
  }
});
test('a derived AES-GCM key seals what node:crypto opens', async () => {
  const key = await subtle.deriveKey(params, await secret(['deriveKey']), { name: 'AES-GCM', length: 256 }, false, ['encrypt']);
  const iv = new Uint8Array(12).fill(7);
  const sealed = Buffer.from(await subtle.encrypt({ name: 'AES-GCM', iv, additionalData: info }, key, Buffer.from('text')));
  const open = crypto.createDecipheriv('aes-256-gcm', Buffer.from(crypto.hkdfSync('sha256', new Uint8Array(22).fill(11), salt, info, 32)), iv);
  open.setAAD(info).setAuthTag(sealed.subarray(-16));
  assert.equal(open.update(sealed.subarray(0, -16), null, 'utf8') + open.final('utf8'), 'text');
});
test('an HKDF key is imported raw, not extractable, for deriving only', async () => {
  const key = await secret(['deriveBits']);
  assert.deepEqual([key.type, key.extractable, key.algorithm.name, [...key.usages]], ['secret', false, 'HKDF', ['deriveBits']]);
  const bytes = new Uint8Array(4);
  const imported = (...rest) => subtle.importKey('raw', bytes, { name: 'hkdf' }, ...rest);
  await assert.rejects(imported(true, ['deriveKey']), { name: 'SyntaxError', message: 'HKDF keys are not extractable' });
  await assert.rejects(imported(false, ['sign']), { name: 'SyntaxError' });
  await assert.rejects(imported(false, []), { name: 'SyntaxError' });
  await assert.rejects(subtle.importKey('spki', bytes, 'HKDF', false, ['deriveKey']), { name: 'NotSupportedError' });
});
test('lengths and parameters are checked', async () => {
  const key = await secret();
  assert.equal((await subtle.deriveBits(params, key, 0)).byteLength, 0);
  assert.equal((await subtle.deriveBits(params, key, 255 * 256)).byteLength, 8160);
  for (const length of [null, undefined, 7, 255 * 256 + 8]) await assert.rejects(subtle.deriveBits(params, key, length), { name: 'OperationError' });
  await assert.rejects(subtle.deriveBits({ ...params, info: new Uint8Array(1025) }, key, 8), { name: 'OperationError' });
  await assert.rejects(subtle.deriveBits({ ...params, hash: 'MD5' }, key, 8), { name: 'NotSupportedError' });
  for (const name of ['hash', 'salt', 'info']) {
    const { [name]: _, ...rest } = params;
    await assert.rejects(subtle.deriveBits(rest, key, 8), { name: 'TypeError', code: 'ERR_MISSING_OPTION' });
  }
  await assert.rejects(subtle.deriveBits({ ...params, salt: 'text' }, key, 8), { name: 'TypeError' });
  await assert.rejects(subtle.deriveBits(params, await secret(['deriveKey']), 8), { name: 'InvalidAccessError' });
  const other = await subtle.importKey('raw', salt, 'PBKDF2', false, ['deriveBits']);
  await assert.rejects(subtle.deriveBits(params, other, 8), { name: 'InvalidAccessError' });
});
