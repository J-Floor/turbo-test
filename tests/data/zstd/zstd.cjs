const assert = require('node:assert/strict');
const zlib = require('node:zlib');
const { promisify } = require('node:util');

const text = 'x'.repeat(100);
// the frame Node writes for it
const frame = Buffer.from('28b52ffd206445000010787801003f012c', 'hex');
const newer = (globalThis.__ttNodeFeatures ?? Number(process.versions.node.split('.')[0])) >= 24;

test('one-shot helpers write and read Node frames', async () => {
  assert.deepEqual(zlib.zstdCompressSync(text), frame);
  assert.equal(zlib.zstdDecompressSync(frame).toString(), text);
  for (const input of [Buffer.from(text), new Uint8Array(Buffer.from(text)), new DataView(new Uint8Array(Buffer.from(text)).buffer)]) {
    assert.equal(zlib.zstdDecompressSync(zlib.zstdCompressSync(input)).toString(), text);
  }
  const packed = await promisify(zlib.zstdCompress)(text, { params: { [zlib.constants.ZSTD_c_compressionLevel]: 19 } });
  assert.equal((await promisify(zlib.zstdDecompress)(packed)).toString(), text);
});

test('streams and classes carry the frame across chunks', async () => {
  const compressor = zlib.createZstdCompress();
  assert.ok(compressor instanceof zlib.ZstdCompress);
  assert.ok(new zlib.ZstdDecompress() instanceof zlib.ZstdDecompress);
  const collect = (stream) => new Promise((resolve, reject) => {
    const chunks = [];
    stream.on('data', (chunk) => chunks.push(chunk)).on('error', reject).on('end', () => resolve(Buffer.concat(chunks)));
  });
  const packed = collect(compressor);
  compressor.write('x'.repeat(40));
  compressor.flush();
  compressor.end('x'.repeat(60));
  const decompressor = zlib.createZstdDecompress();
  const plain = collect(decompressor);
  for (const byte of await packed) decompressor.write(Buffer.from([byte]));
  decompressor.end();
  assert.equal((await plain).toString(), text);
});

test('params, dictionary and pledged size', () => {
  const { ZSTD_c_checksumFlag, ZSTD_c_compressionLevel, ZSTD_c_strategy, ZSTD_d_windowLogMax } = zlib.constants;
  assert.equal(zlib.zstdCompressSync(text, { params: { [ZSTD_c_checksumFlag]: true } }).length, frame.length + 4);
  for (const params of [{ [ZSTD_c_compressionLevel]: -5 }, { [ZSTD_c_compressionLevel]: -1 }, { [ZSTD_c_strategy]: zlib.constants.ZSTD_btultra2 }]) {
    assert.equal(zlib.zstdDecompressSync(zlib.zstdCompressSync(text, { params })).toString(), text);
  }
  assert.equal(zlib.zstdDecompressSync(frame, { params: { [ZSTD_d_windowLogMax]: 20 } }).toString(), text);
  const dictionary = Buffer.from('hello world hello');
  const packed = zlib.zstdCompressSync('hello world', { dictionary });
  assert.equal(packed.length, 15);
  assert.equal(zlib.zstdDecompressSync(packed, { dictionary }).toString(), 'hello world');
  assert.equal(zlib.zstdCompressSync('abc', { pledgedSrcSize: 3 }).toString('hex'), '28b52ffd2003190000616263');
  const short = () => zlib.zstdCompressSync('abc', { pledgedSrcSize: 4 });
  if (newer) assert.throws(short, { code: 'ZSTD_error_srcSize_wrong', errno: 72 });
  else assert.doesNotThrow(short);
});

test('maxOutputLength, chunkSize, worker params and dictionary types', async () => {
  const bomb = zlib.zstdCompressSync(Buffer.alloc(10000000));
  const tooLarge = { name: 'RangeError', code: 'ERR_BUFFER_TOO_LARGE' };
  assert.throws(() => zlib.zstdDecompressSync(bomb, { maxOutputLength: 1000 }), tooLarge);
  await assert.rejects(promisify(zlib.zstdDecompress)(bomb, { maxOutputLength: 1000 }), tooLarge);
  assert.equal(zlib.zstdDecompressSync(bomb, { maxOutputLength: 10000000 }).length, 10000000);
  assert.throws(() => zlib.zstdCompressSync('a', { chunkSize: 1 }), { code: 'ERR_OUT_OF_RANGE' });
  for (const key of [400, 401, 402]) {
    assert.equal(zlib.zstdDecompressSync(zlib.zstdCompressSync(text, { params: { [key]: 4 } })).toString(), text, String(key));
  }
  const words = Buffer.from('hello world hello');
  const plain = zlib.zstdCompressSync('hello world').length;
  const buffer = new Uint8Array(words).buffer;
  assert.equal(zlib.zstdCompressSync('hello world', { dictionary: buffer }).length, newer ? 15 : plain);
  const string = () => zlib.zstdCompressSync('hello world', { dictionary: 'hello world hello' });
  if (newer) assert.throws(string, { code: 'ERR_INVALID_ARG_TYPE' });
  else assert.equal(string().length, plain);
});

test('errors carry Node codes', () => {
  assert.throws(() => zlib.zstdDecompressSync(Buffer.from('hello world')), { code: 'ZSTD_error_prefix_unknown', errno: 10, message: 'Unknown frame descriptor' });
  assert.throws(() => zlib.zstdCompressSync('a', { params: { 5000: 1 } }), { code: 'ERR_ZSTD_INVALID_PARAM' });
  assert.throws(() => zlib.zstdCompressSync('a', { params: { abc: 1 } }), { code: 'ERR_ZSTD_INVALID_PARAM' });
  assert.throws(() => zlib.zstdCompressSync('a', { params: { 100: 'x' } }), { code: 'ERR_INVALID_ARG_TYPE' });
  assert.throws(() => zlib.createZstdCompress({ params: { 101: 99 } }), { code: 'ERR_ZLIB_INITIALIZATION_FAILED' });
});

test('later frames and cut input follow the Node feature set', () => {
  const two = Buffer.concat([frame, frame]);
  assert.equal(zlib.zstdDecompressSync(two).length, newer ? 200 : 100);
  const cut = () => zlib.zstdDecompressSync(frame.subarray(0, 14));
  if (newer) assert.throws(cut, { code: 'Z_BUF_ERROR', errno: -5 });
  else assert.doesNotThrow(cut);
});

test('constants are Node values', () => {
  for (const [name, value] of Object.entries({ ZSTD_COMPRESS: 10, ZSTD_DECOMPRESS: 11, ZSTD_e_continue: 0, ZSTD_e_flush: 1, ZSTD_e_end: 2, ZSTD_c_compressionLevel: 100, ZSTD_d_windowLogMax: 100, ZSTD_CLEVEL_DEFAULT: 3, ZSTD_error_srcSize_wrong: 72 })) {
    assert.equal(zlib.constants[name], value, name);
    assert.equal(zlib[name], value, name);
  }
});
