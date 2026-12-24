const test = globalThis.it ?? require('node:test').test;
const assert = require('node:assert');
const crypto = require('node:crypto');
const { Readable } = require('node:stream');
const { pipeline } = require('node:stream/promises');

// Vectors made by Node 24 with keys that exist only here.
const bytes = (text) => Buffer.from(text, 'base64url');
const message = Buffer.from('made up');
const rsaKey = crypto.createPrivateKey({ format: 'jwk', key: { kty: 'RSA', n: 'k2posTGE8fr0xcfff7KWWeUZc16j2gP0WRhaSLjGnwf01s8hFlf7QOcOXd9dL2KV5qKjuJxPF3BKLF25Nvp2Z5MIe72yRfnkqNLZgnBkXRtrVewAMNiAEDqYYg-v8dngSIFFVNOhBAtYYoFEHA_7jb'
  + 'BLkwrhmkRsmD4CYVaR5Rs', e: 'AQAB', d: 'XM5R6LP_OYQ_k0BY4YDiDOghlLNRPlDdBTZCqKPDT51ns9CkyPdM07hjIBAeD1Xmf1OG9RNa66ui1rmOgCFAZtHaDZ_l3grkAFH_HsqjHw5kF3xHBU9i28S8EG8y-sM-ueLGjtUb3c-TxngyYBvRf_'
  + 'UCQhZS2TzAQvwoR1ki9fk', p: 'xCoPX_DlFpR3NihHHg-d5qzsDXptcPFNbSm4CT_UjvJVaFP4yLx8BkTg_gAv7dQO3C2PCAqlT3x_lUfeOtmUVw', q: 'wGGzFOJeiBqSSAuC80NYN5WrApmIt8b7GBaeSliMl2F_wUlCAnmLR99Xt9BeyGSprmwdHJodwVYgzzolYjQa3Q', dp: 'k5Nw7aS1ND-NT9kNZ7gn-pqtG5a3LvjaXv27znmO19vIFSzXRW1HgQ_glDZf2HRomYxMxqf7pcjr0sq2jV-TEQ', dq: 'nyVzZvho6UDJ-E2Fk8YHSVxH7suiPR2fhGrZoXklPOnMLNJ0h-WSYe-R-h6m-jHD6OXJI2se6Fxeoe9hE581BQ', qi: 's9TqGAMAncXYTDTFZFmjskwL5gDvvA0_W4IsDZo-N3HWHVuibh1AG0TCpCislJySMsERg1KZM0oCAoWhkXHKXg' } });
const made = {
  oaep: 'Au6Z4FdYvJycJEuaXeH_jQPmqaXrp75CXoBSOLfk8HZSxGL3F6f2laVQR-e_HzCykDpYoXLgeUzRwJ24Frp0rpQA3LmZuxL_wk_MUSVtR-vx2jl4Cg8osNkVFWpHBL9KOjlXWyN2lS2PmTNSTuczvU'
  + 'HDPF6SDJxmPO-IzxFfiAw',
  v15: 'JY2vjao-Ecaub9j_6Y9JFd9kK-b-TgqtGfBfFo8uI0lyFoztIowbNWjz4DTBvgTSKpmMxvAnxf8zV1LCgDzFy5K1wqN_UqqDTeIYNTvwN-tIGliRamByid_WYJdSlBfYyWvJ70XrSCeGXArHyGcE8f'
  + '3FxUKg5Wl8yzqZcxTOGyY',
  signed: 'QMJ8b5ZS0J6yN1Jp-dW4MzgFZcxaFYSCi79IQ2JK282R-6J7pEVTMWxH7c4koVr84LLmpi_IaVnctn3DKFXtsWHRptwbSPxnwrcxhLPioAZ2CSP7MBMtCtDkP2Z1RUtrSYi9sc4m1A10JIsTwrYWGo'
  + 'VzgdZwWhnuNgBytncsGs4',
  md5: 'AhDofAKzhFaxrrjWM5XNKGbzlH0YISxjAk1InNTFfAftYPINZRp9VaEBPJJdwsHODsh8irueoqOhHzUp4_RZ7-3Nrmrm_F3_Bojusv58PMGu277w5WtZ-2LFAdBOAfgZ3cHQFM8zmnxj6lRgWg7sA-'
  + 'NZeXlyILhLY_VmeM5X5lk',
  pss: 'CaKBHFf0n5YpmknsAkdzQPowf8hiZFZj5rBXFdcTfW3oDALqxBPjDVVA_oOkFSsI9yaXDv5IipKRdA9uEKJ5bjUnJFuFH0uYg_B6Nj_tWHx0jcaQtAwVfc9O1Ky_BpJpNOuoIoCONsH5MZL_cN3Nn1'
  + 'nSch2mzyOp9CA68bGl9HQ',
  sealed: 'Keewb8lfAZoqKNyZ2zweBC2mGgjCG-GljLLJXI6GiB2FF7x0bFWYih3xLmxNPrvv2F5FTSO1W6GEZYnZOzv3KwfN33yFQzbeRC0RTIs1wzBccuA2u3qXSGDtowot-3Bnlc8qXrfzXENPQwCyHS84S2'
  + 'mNn6NQJRlm5lYSmU8lC5g',
  spkac: 'MIIBQTCBqzCBnzANBgkqhkiG9w0BAQEFAAOBjQAwgYkCgYEA2B1F4++M1ZlcR1AykytVaZ0ErXCYVQGwJTXgQ+yjBopBPHe71pr6rgtnIbNkl14+zkHrlS8Wek842cdVkQS7gxoMSgbvVCFf1Jdgft'
  + 'WW/W48pG7SUGjcNvP1Q3RrtL5mxnBDeEcRh78SdZcBy1qL/JQ0Ano7D60aZlVAvLQfLekCAwEAARYHbWFkZS11cDANBgkqhkiG9w0BAQQFAAOBgQAdzi1DSM+MKcyLAklSvULo1NXZAREYPctTatHz'
  + 'jRJFot033lZw/PptnkTdt2YnuAr9jSNGmAOmJafQsW2X7/96uO83lM2U5gkkWS23UAjSPYTTFMas27JKzps4zgsx13eE6F2AkYAph0lkNcnPQ+RmnQW+eiyTXEiiJk+tfyQCVg==',
};
const bundle = Buffer.from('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', 'base64');
const curves = {
  ec: [{'kty': 'EC', 'x': 'iNf4f5GbL7RdM0zwRAubVl_xcaOaj58sX_YkagENdsg', 'y': 'LbHmO8pJGvYQGqCiK46ZC6mO_3w-UPs8L09p7fnITuI', 'crv': 'P-256', 'd': '8oaM0cTqrk94k40-7l7hIbLvo4XALTshboUYoP-hnPw'}, 'BBOL8csLSEVTlSHU8EDOiUq8HUo-vo822IxenOFmVsitVBru5GVnVKOFv191wNeGs9MbWJHbcR15mROkJjW6wYM', '687a050f9ebbead4302e955483bbdd5f96465600dd39c501ec766ed093b8f4ac'],
  x25519: [{'kty': 'OKP', 'crv': 'X25519', 'x': 'l_QnArfjBziSO7six9twsSJT420Jx_dY9NNcl5pZenE', 'd': 'yPDSVrqxQ8iM09oMlR3gnUXQlw6gAN-xsCuHGocRkEA'}, 'gjZlevu2f0DIyX3i6zaa92cxetkuxQmjboncLEXpsgY', 'd51832255e12a033ca845ef379ad6774a0897100a27ca03f6d33b1d724d4cf5e'],
};
const sha256 = (data) => crypto.createHash('sha256').update(data).digest('hex');
const fails = (code, reason) => (error) => error.code === code && error.message.endsWith(reason);

test('RSA encrypts and decrypts', () => {
  const oaep = { key: rsaKey, oaepHash: 'sha256', mgf1Hash: 'sha1', oaepLabel: Buffer.from([200, 1]) };
  assert.deepStrictEqual(crypto.privateDecrypt(oaep, bytes(made.oaep)), message);
  assert.deepStrictEqual(crypto.privateDecrypt(oaep, crypto.publicEncrypt(oaep, message)), message);
  assert.throws(() => crypto.privateDecrypt({ ...oaep, oaepLabel: 'other' }, bytes(made.oaep)), fails('ERR_OSSL_RSA_OAEP_DECODING_ERROR', 'oaep decoding error'));
  const v15 = { key: rsaKey, padding: crypto.constants.RSA_PKCS1_PADDING };
  assert.deepStrictEqual(crypto.privateDecrypt(v15, bytes(made.v15)), message);
  assert.strictEqual(crypto.privateDecrypt(rsaKey, crypto.publicEncrypt({ key: rsaKey, encoding: 'hex' }, '6162')).toString(), 'ab');
  // a wrong padding gives bytes that follow from the key and the message
  assert.strictEqual(crypto.privateDecrypt(v15, Buffer.alloc(128, 7)).toString('hex'), 'fee8e8fcbad95d08d3aeb6924b961d2ef14c1114428913ce3d45cdfe231c814ef7a3b48e4ea14dc2ffe0213a3fbf85a5b3e09242f572577ddf685ca8892ee7095c2b7f8695f0563e90c8b4'
  + '2da65d15dadb8577975d5d7ae1535046c4faf7768b940de4b893491fe35decb188d96a6c6f28');
  assert.throws(() => crypto.publicEncrypt(rsaKey, Buffer.alloc(100)), fails('ERR_OSSL_RSA_DATA_TOO_LARGE_FOR_KEY_SIZE', 'data too large for key size'));
});
test('RSA signs with every digest and padding', () => {
  assert.strictEqual(crypto.privateEncrypt(rsaKey, message).toString('base64url'), made.signed);
  assert.deepStrictEqual(crypto.publicDecrypt(rsaKey, bytes(made.signed)), message);
  assert.strictEqual(crypto.sign('md5', message, rsaKey).toString('base64url'), made.md5);
  const pss = (saltLength) => ({ key: rsaKey, padding: crypto.constants.RSA_PKCS1_PSS_PADDING, saltLength });
  assert.strictEqual(crypto.verify('sha256', message, pss(undefined), bytes(made.pss)), true);
  assert.strictEqual(crypto.verify('sha256', message, pss(5), bytes(made.pss)), true);
  assert.strictEqual(crypto.verify('sha256', message, pss(6), bytes(made.pss)), false);
  const signature = crypto.createSign('sha384').update(message).sign(pss(crypto.constants.RSA_PSS_SALTLEN_DIGEST), 'hex');
  assert.strictEqual(crypto.createVerify('sha384').update(message).verify(pss(-1), signature, 'hex'), true);
});
test('encapsulate and decapsulate', () => {
  assert.strictEqual(sha256(crypto.decapsulate(rsaKey, bytes(made.sealed))), 'c5e5163bea26fa535d268f0a6009ddb7d113af2c3d59c75ea337a1261b69b221');
  for (const [key, sealed, secret] of Object.values(curves)) {
    const privateKey = crypto.createPrivateKey({ format: 'jwk', key });
    assert.strictEqual(crypto.decapsulate(privateKey, bytes(sealed)).toString('hex'), secret);
    const { sharedKey, ciphertext } = crypto.encapsulate(crypto.createPublicKey(privateKey));
    assert.deepStrictEqual(crypto.decapsulate(privateKey, ciphertext), sharedKey);
    assert.throws(() => crypto.decapsulate(privateKey, Buffer.alloc(3)), { code: 'ERR_CRYPTO_OPERATION_FAILED' });
  }
});
test('Diffie-Hellman groups', () => {
  const groups = {'modp1': 'b52ba6a3026520a6', 'modp2': '3f35a3f5f6c4376a', 'modp5': '64fcc83ec403930b', 'modp14': 'd66436f79bbd6b2e', 'modp15': '48cf8b092fbce435', 'modp16': '4ee95187682bcb23', 'modp17': 'd1bfe6d0925ce7e4', 'modp18': '39ab4feab950a312'};
  for (const [name, hash] of Object.entries(groups)) assert.strictEqual(sha256(crypto.getDiffieHellman(name).getPrime()).slice(0, 16), hash);
  const known = crypto.createDiffieHellman(crypto.getDiffieHellman('modp14').getPrime('hex'), 'hex');
  known.setPrivateKey('0123456789abcdef', 'hex');
  assert.strictEqual(sha256(known.generateKeys()), '09d81facdec14600538f10685f2ed81b57ad8a74e5934ac18ef32d770fde8414');
  assert.strictEqual(sha256(known.computeSecret(Buffer.from([3]))), '55d76c30b7efafe6a882e68709b33a24416602e43827342cab8ae8adf2730c59');
  const [mine, theirs] = [crypto.createDiffieHellmanGroup('modp5'), crypto.getDiffieHellman('modp5')];
  mine.generateKeys();
  assert.strictEqual(mine.computeSecret(theirs.generateKeys(), null, 'hex'), theirs.computeSecret(mine.getPublicKey('hex'), 'hex', 'hex'));
  assert.deepStrictEqual([mine.verifyError, crypto.createDiffieHellman(Buffer.from([15])).verifyError, Object.keys(mine)], [0, 129, ['verifyError']]);
  assert.throws(() => crypto.getDiffieHellman('modp3'), { code: 'ERR_CRYPTO_UNKNOWN_DH_GROUP' });
  assert.throws(() => mine.computeSecret(Buffer.from([1])), { code: 'ERR_CRYPTO_INVALID_KEYLEN' });
});
test('primes', async () => {
  assert.deepStrictEqual([1n, 2n, 561n, 7919n, 7919n * 7927n, 2n ** 127n - 1n, 64357924304917804285568380697n].map((number) => crypto.checkPrimeSync(number)), [false, true, false, true, false, true, true]);
  const prime = crypto.generatePrimeSync(128, { bigint: true, add: 30n, rem: 7n });
  assert.deepStrictEqual([prime % 30n, crypto.checkPrimeSync(prime)], [7n, true]);
  const safe = crypto.generatePrimeSync(64, { safe: true, bigint: true });
  assert.ok(crypto.checkPrimeSync(safe >> 1n) && safe.toString(2).length === 64);
  const later = await new Promise((resolve) => { crypto.generatePrime(40, (error, made) => resolve(made)); });
  assert.ok(later instanceof ArrayBuffer && later.byteLength === 5);
  assert.throws(() => crypto.generatePrimeSync(6, { add: 12n, rem: 13n }), { code: 'ERR_OUT_OF_RANGE', message: 'invalid options.rem' });
});
test('hashes, ciphers and signers are streams and classes', async () => {
  const hash = crypto.createHash('sha256');
  await pipeline(Readable.from([Buffer.from('made '), Buffer.from('up')]), hash);
  assert.strictEqual(hash.digest('hex'), sha256('made up'));
  const text = [];
  await pipeline(Readable.from([message]), crypto.createHmac('md5', 'key').setEncoding('hex'), async (parts) => { for await (const part of parts) text.push(part); });
  assert.strictEqual(text.join(''), crypto.createHmac('md5', 'key').update(message).digest('hex'));
  const [key, iv] = [Buffer.alloc(32, 1), Buffer.alloc(12, 2)], cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const sealed = await Readable.from([Buffer.from('made up, '), Buffer.from('and longer than a block')]).pipe(cipher).toArray();
  assert.deepStrictEqual([Buffer.concat(sealed).toString('hex'), cipher.getAuthTag().toString('hex')], ['6ab7ad2c6a22b1d1f3add2ac7ccbaddcc5d0a3cf9fd9ec1ffde6c09914941714', '57ac4d92ef7568c596e784a757e476e3']);
  assert.ok(hash instanceof crypto.Hash && cipher instanceof crypto.Cipheriv && crypto.createSign('sha1') instanceof crypto.Sign);
  assert.deepStrictEqual(Object.keys(crypto.createHash('md5')), ['_options']);
});
test('parsePKCS12', () => {
  const { privateKey, certificate, additionalCertificates } = crypto.parsePKCS12(bundle, { passphrase: 'sesame' });
  assert.deepStrictEqual([certificate.subject, certificate.checkPrivateKey(privateKey), additionalCertificates.map(({ subject }) => subject)], ['CN=made-up', true, ['CN=other']]);
  assert.throws(() => crypto.parsePKCS12(bundle, { passphrase: 'other' }), { code: 'ERR_OSSL_PKCS12_MAC_VERIFY_FAILURE' });
  assert.throws(() => crypto.parsePKCS12(Buffer.from('no bundle')), { code: 'ERR_CRYPTO_OPERATION_FAILED' });
});
test('getCipherInfo, secret keys and certificates', async () => {
  assert.deepStrictEqual({ ...crypto.getCipherInfo('aes-256-gcm', { ivLength: 16 }) }, { mode: 'gcm', name: 'id-aes256-gcm', nid: 901, blockSize: 1, ivLength: 16, keyLength: 32 });
  assert.deepStrictEqual([crypto.getCipherInfo('aes-128-cbc', { keyLength: 5 }), crypto.getCipherInfo(418).name], [undefined, 'aes-128-ecb']);
  assert.strictEqual(crypto.generateKeySync('aes', { length: 192 }).symmetricKeySize, 24);
  const key = await new Promise((resolve) => { crypto.generateKey('hmac', { length: 77 }, (error, made) => resolve(made)); });
  assert.strictEqual(key.export().length, 9);
  assert.strictEqual(crypto.Certificate.verifySpkac(made.spkac), true);
  assert.strictEqual(crypto.Certificate.exportChallenge(made.spkac).toString(), 'made-up');
  assert.match(crypto.Certificate().exportPublicKey(made.spkac).toString(), /^-----BEGIN PUBLIC KEY-----\nMIGfMA0G/);
  assert.match(crypto.randomUUIDv7(), /^[\da-f]{8}-[\da-f]{4}-7[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/);
});

// a bundle as OpenSSL 1 made them, with triple DES and RC2, and a key for PSS alone
const olderBundle = Buffer.from('MIIDegIBAzCCA0AGCSqGSIb3DQEHAaCCAzEEggMtMIIDKTCCAh8GCSqGSIb3DQEHBqCCAhAwggIMAgEAMIICBQYJKoZIhvcNAQcBMBwGCiqGSIb3DQEMAQYwDgQIhQdkmOUEO3MCAggAgIIB2M/HnKwtRO1JIHxtXD2MEarUcwAIeITvCt6t'
  + 'uMfWc8lQgSypyKQm2oHL7Wwjah7XrdvXULBZij2OG6nibUoGuqNr4H1rEnEB5v29bemG515QiD0ZYLE7BRP7ztHxuwqsVHmerHx24G0QSSzeoelPaWTFSONgBcI1IG7AHPy7JkW/jdFkgCt2Vvj41/Foh6HET82TXSjHYK7gvJp7EdYjsMmS'
  + 'gBzg+lccmyghaYDxmcGZPxK/dOrAUbYL1Z+w4GX33mu1JKYAvTpamjc8veNJxbQFczn/fU9g5CfA8oEECazwgco+DAxu1KuOLw2CIC9DzZzuiSEgaoIhtRHXLVRwuACm6J1p5jNi8tzljPPqq+EZf0HnGUQG+2wPZhGWqQk3hIdhJ6yINwBb'
  + 'OeiJy2iB7zk3qGYwvaS+trSoVhgTI25sJx9pKosv6b1330RZFX2AsRTqxDxQHqvJUq5qQToKt/kQBj6541D6nFX6Y3tPdElVPoKx8kRC/pcislocSZOBVeuOAelUfj3TyROFHjcneA91F07QZkHi39ylUHTPg3VdzJzOh0LpJR/FFIUGgNxh'
  + 'WQTrWJFI/oHrWGjJvW1fT4acdYXy1rllDde9zaVuZKxdGGA8NU9ARbQwggECBgkqhkiG9w0BBwGggfQEgfEwge4wgesGCyqGSIb3DQEMCgECoIG0MIGxMBwGCiqGSIb3DQEMAQMwDgQILo2740wB+sQCAggABIGQYbLf1ynCf1DFcTqlFtkX'
  + '6kqCi40zqS+rExKBajytGeXuW3zIwOVvsX0zVVhKKvxdFBXku1pDrqCnVjMgmfavmEQTuL6KnviDKKr6lnSmQBmaAGisH5OJg6APSgE8lmciMZzDU3NBfkr6RWqq4Lprz+zu2pJxostpW3hr9T9va++C1KvYyUtBMTIFWH1LfojUMSUwIwYJ'
  + 'KoZIhvcNAQkVMRYEFP9zj2Sb047Q2b3otYl2/K8vhY9VMDEwITAJBgUrDgMCGgUABBRNvX6svcDqPVNNX8YoYLPDzLyNkAQITS6ZPw4z6m8CAggA', 'base64');
const pssKey = Buffer.from('MFowCwYJKoZIhvcNAQEKA0sAMEgCQQCmhdic4PZHEd9C+H8WrxW4akS29efuznHGsGa3OhKHOqeQOjcsggQ1fNtKtA2JxwRornyiNzVVhruBZqboJTHBAgMBAAE=', 'base64');
test('what cannot be opened says why', () => {
  assert.throws(() => crypto.parsePKCS12(olderBundle, { passphrase: 'sesame' }), { code: 'ERR_CRYPTO_UNSUPPORTED_OPERATION', message: /unsupported algorithm/ });
  const type = () => crypto.createPublicKey({ key: pssKey, format: 'der', type: 'spki' }).asymmetricKeyType;
  try { assert.strictEqual(type(), 'rsa-pss'); } catch (error) { assert.match(error.message, /rsa-pss keys are not supported/); } // (Node reads it)
});
test('timingSafeEqual', () => {
  assert.deepStrictEqual([crypto.timingSafeEqual(Buffer.from('ab'), Buffer.from('ab')), crypto.timingSafeEqual(Buffer.from('ab'), Buffer.from('ac')), crypto.timingSafeEqual(new Uint16Array([1]), new Uint8Array(new Uint16Array([1]).buffer))], [true, false, true]);
  assert.throws(() => crypto.timingSafeEqual(Buffer.from('a'), Buffer.from('ab')), { name: 'RangeError', code: 'ERR_CRYPTO_TIMING_SAFE_EQUAL_LENGTH' });
  assert.throws(() => crypto.timingSafeEqual('a', Buffer.from('a')), { code: 'ERR_INVALID_ARG_TYPE' });
});
test('the limits of RSA and Diffie-Hellman', () => {
  for (const padding of [crypto.constants.RSA_PKCS1_PADDING, crypto.constants.RSA_NO_PADDING, crypto.constants.RSA_PKCS1_OAEP_PADDING]) {
    assert.throws(() => crypto.privateDecrypt({ key: rsaKey, padding }, Buffer.alloc(0)), { code: 'ERR_OSSL_RSA_DATA_TOO_SMALL' });
  }
  const pss = (saltLength) => ({ key: rsaKey, padding: crypto.constants.RSA_PKCS1_PSS_PADDING, saltLength }), signed = crypto.sign('sha256', message, pss(-4));
  assert.deepStrictEqual([32, 94, -4].map((length) => crypto.verify('sha256', message, pss(length), signed)), [true, false, true]);
  assert.throws(() => crypto.sign('sha256', message, pss(-5)), { code: 'ERR_OSSL_INVALID_SALT_LENGTH' });
  assert.throws(() => crypto.verify('sha256', message, pss(-5), signed), { code: 'ERR_OSSL_INVALID_SALT_LENGTH' });
  const tiny = crypto.createDiffieHellman(Buffer.of(23), 5);
  tiny.setPrivateKey(Buffer.of(6));
  assert.strictEqual(tiny.generateKeys('hex'), '08');
  assert.throws(() => tiny.computeSecret(Buffer.of(4)), { code: 'ERR_CRYPTO_OPERATION_FAILED' });
  assert.throws(() => crypto.createDiffieHellman(Buffer.of(23), 5).generateKeys(), { code: 'ERR_CRYPTO_OPERATION_FAILED' });
  assert.throws(() => crypto.createDiffieHellman(Buffer.alloc(0)).getPrime(), { code: 'ERR_CRYPTO_INVALID_STATE' });
});
test('a power of a large modulus', () => {
  const group = crypto.createDiffieHellman(crypto.getDiffieHellman('modp2').getPrime(), 2);
  group.setPrivateKey(Buffer.from('0123456789abcdef', 'hex'));
  assert.strictEqual(sha256(group.generateKeys()), 'fae96d584ef1d60474c4ff61a55bcc78ecb35b954b23b7c585d3bda666e454ca');
});
