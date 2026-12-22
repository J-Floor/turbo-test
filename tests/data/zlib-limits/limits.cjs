const assert = require('node:assert/strict');
const zlib = require('node:zlib');
const { promisify } = require('node:util');

const big = Buffer.alloc(100000, 'a');
const PAIRS = [
  ['gzipSync', 'gunzip'], ['deflateSync', 'inflate'], ['deflateRawSync', 'inflateRaw'], ['gzipSync', 'unzip'],
  ['brotliCompressSync', 'brotliDecompress'],
];
const tooLarge = { name: 'RangeError', code: 'ERR_BUFFER_TOO_LARGE', message: 'Cannot create a Buffer larger than 1000 bytes' };

test('maxOutputLength bounds the sync, callback and promise helpers', async () => {
  for (const [pack, unpack] of PAIRS) {
    const packed = zlib[pack](big);
    assert.equal(zlib[unpack + 'Sync'](packed, { maxOutputLength: big.length }).length, big.length, unpack);
    assert.throws(() => zlib[unpack + 'Sync'](packed, { maxOutputLength: 1000 }), tooLarge, unpack);
    const error = await new Promise((resolve) => zlib[unpack](packed, { maxOutputLength: 1000 }, resolve));
    assert.equal(error.code, 'ERR_BUFFER_TOO_LARGE', unpack);
    await assert.rejects(promisify(zlib[unpack])(packed, { maxOutputLength: 1000 }), tooLarge, unpack);
    assert.throws(() => zlib[pack](big, { maxOutputLength: 10 }), { code: 'ERR_BUFFER_TOO_LARGE' }, pack);
  }
});

test('a stream has no output limit, as in Node', async () => {
  const chunks = [];
  const stream = zlib.createInflate({ maxOutputLength: 1000 });
  await new Promise((resolve, reject) => {
    stream.on('data', (chunk) => chunks.push(chunk)).on('error', reject).on('end', resolve);
    stream.end(zlib.deflateSync(big));
  });
  assert.equal(Buffer.concat(chunks).length, big.length);
});

test('sizes are validated as Node validates them', () => {
  const packed = zlib.deflateSync('abc');
  for (const value of [undefined, NaN]) assert.equal(zlib.inflateSync(packed, { maxOutputLength: value, chunkSize: value }).length, 3);
  for (const name of ['maxOutputLength', 'chunkSize']) {
    for (const value of [0, -1, Infinity]) assert.throws(() => zlib.inflateSync(packed, { [name]: value }), { code: 'ERR_OUT_OF_RANGE' }, name + value);
    assert.throws(() => zlib.inflateSync(packed, { [name]: '64' }), { code: 'ERR_INVALID_ARG_TYPE' }, name);
  }
  for (const call of ['gzipSync', 'deflateSync', 'brotliCompressSync']) assert.throws(() => zlib[call]('abc', { chunkSize: 1 }), { code: 'ERR_OUT_OF_RANGE' }, call);
  assert.throws(() => zlib.createGzip({ chunkSize: 63 }), { code: 'ERR_OUT_OF_RANGE' });
  assert.equal(zlib.inflateSync(packed, { chunkSize: 64 }).toString(), 'abc');
});
