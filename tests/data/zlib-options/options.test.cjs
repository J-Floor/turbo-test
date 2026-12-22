// The tuning options of node:zlib's zlib formats, with Node as the control on the same file.
const test = globalThis.it ?? require('node:test').test;
const assert = require('node:assert/strict');
const fs = require('node:fs');
const zlib = require('node:zlib');
const { constants } = zlib;

// 4900 bytes of 700 that do not repeat, seven times over: only a window of 10 bits or more finds
// the repeats.
function sample() {
  let seed = 7;
  const block = Array.from({ length: 700 }, () => (seed = (seed * 1103515245 + 12345) % 2147483648) >> 16 & 63);
  return Buffer.concat(Array(7).fill(Buffer.from(block)));
}
const DATA = sample();
const WINDOWS = [8, 9, 10, 11, 12, 13, 14, 15];
const PAIRS = [['deflate', 'inflate'], ['deflateRaw', 'inflateRaw'], ['gzip', 'gunzip']];
// zlib's compressors have no window of 8 bits (they take 9), and gzip refuses it.
const windowsOf = (name) => (name === 'gzip' ? WINDOWS.slice(1) : WINDOWS);
const readerBits = (windowBits) => Math.max(9, windowBits);
const upper = (name) => name[0].toUpperCase() + name.slice(1);
const call = (name, input, options) => new Promise((resolve, reject) => {
  zlib[name](input, options, (error, output) => (error ? reject(error) : resolve(output)));
});
// Writes of `size` bytes, so that the reader must look back into its window, not its output.
function stream(name, input, options, size = 50) {
  const codec = zlib['create' + upper(name)](options);
  return new Promise((resolve, reject) => {
    const chunks = [];
    codec.on('data', (chunk) => chunks.push(chunk)).on('error', reject).on('end', () => resolve(Buffer.concat(chunks)));
    for (let at = 0; at < input.length; at += size) codec.write(input.subarray(at, at + size));
    codec.end();
  });
}

test('every windowBits round-trips in the sync, callback and stream forms', async () => {
  const written = [];
  for (const [pack, unpack] of PAIRS) {
    for (const windowBits of windowsOf(pack)) {
      const options = { windowBits, memLevel: 1 + windowBits % 9, level: windowBits - 6, chunkSize: 1024 };
      const reader = { windowBits: readerBits(windowBits), chunkSize: 64 };
      for (const packed of [zlib[pack + 'Sync'](DATA, options), await call(pack, DATA, options), await stream(pack, DATA, options)]) {
        assert.ok(zlib[unpack + 'Sync'](packed, reader).equals(DATA));
        assert.ok((await call(unpack, packed, reader)).equals(DATA));
        assert.ok((await stream(unpack, packed, reader)).equals(DATA));
        written.push({ unpack, reader, packed: packed.toString('hex') });
      }
    }
  }
  // the Rust test gives these to Node's decoders
  if (process.env.ZLIB_OPTIONS_OUT) fs.writeFileSync(process.env.ZLIB_OPTIONS_OUT, JSON.stringify({ data: DATA.toString('hex'), written }));
});

test('bytes that Node made with each windowBits are read with it', async () => {
  const made = JSON.parse(fs.readFileSync(process.env.ZLIB_OPTIONS_NODE ?? __dirname + '/node-bytes.json', 'utf8'));
  assert.equal(made.length, 23);
  for (const { unpack, windowBits, packed } of made) {
    const input = Buffer.from(packed, 'base64');
    assert.ok(zlib[unpack + 'Sync'](input, { windowBits }).equals(DATA), unpack + windowBits);
    assert.ok((await stream(unpack, input, { windowBits })).equals(DATA), unpack + windowBits);
  }
});

test('the window is as small as asked', () => {
  const size = (windowBits) => zlib.deflateRawSync(DATA, { windowBits }).length;
  assert.ok(size(9) > 3000, 'no repeat is in reach');
  assert.ok(size(10) < 1500, 'the repeats are in reach');
  assert.equal(zlib.deflateSync(DATA, { windowBits: 9 })[0], 0x18);
  assert.equal(zlib.deflateSync(DATA, { windowBits: 15 })[0], 0x78);
  assert.throws(() => zlib.inflateSync(zlib.deflateSync(DATA, { windowBits: 8 }), { windowBits: 8 }), { code: 'Z_DATA_ERROR', message: 'invalid window size' });
  assert.throws(() => zlib.inflateSync(zlib.deflateSync(DATA), { windowBits: 9 }), { code: 'Z_DATA_ERROR', message: 'invalid window size' });
  for (const windowBits of [0, null, undefined]) assert.ok(zlib.inflateSync(zlib.deflateSync(DATA), { windowBits }).equals(DATA));
});

test('strategies and memory levels give readable streams', () => {
  const { Z_FILTERED, Z_HUFFMAN_ONLY, Z_RLE, Z_FIXED, Z_DEFAULT_STRATEGY } = constants;
  for (const strategy of [Z_FILTERED, Z_HUFFMAN_ONLY, Z_RLE, Z_FIXED, Z_DEFAULT_STRATEGY]) {
    for (const memLevel of [1, 8, 9]) assert.ok(zlib.gunzipSync(zlib.gzipSync(DATA, { strategy, memLevel })).equals(DATA));
  }
  assert.ok(zlib.deflateSync(DATA, { strategy: Z_HUFFMAN_ONLY }).length > 3000);
});

// WebSocket's permessage-deflate (RFC 7692), as WebSocket packages do it: one raw stream a
// direction, a sync flush a message, its last four bytes left out.
test('permessage-deflate keeps its context from message to message', async () => {
  const deflate = zlib.createDeflateRaw({ level: 3, memLevel: 7, chunkSize: 1024, windowBits: 10 });
  const inflate = zlib.createInflateRaw({ chunkSize: 1024, windowBits: 10 });
  const turn = (codec, parts, kind) => new Promise((resolve, reject) => {
    const chunks = [];
    const take = (chunk) => chunks.push(chunk);
    codec.on('data', take).once('error', reject);
    for (const part of parts) codec.write(part);
    codec.flush(kind, () => { codec.off('data', take).off('error', reject); resolve(Buffer.concat(chunks)); });
  });
  const sizes = [];
  for (let message = 0; message < 4; message++) {
    const frame = (await turn(deflate, [DATA.subarray(0, 700)], constants.Z_SYNC_FLUSH));
    assert.equal(frame.subarray(-4).toString('hex'), '0000ffff');
    sizes.push(frame.length);
    const text = await turn(inflate, [frame.subarray(0, -4), Buffer.from([0, 0, 0xff, 0xff])], undefined);
    assert.ok(text.equals(DATA.subarray(0, 700)));
  }
  assert.ok(sizes[1] < 60 && sizes[0] > 400, String(sizes));
  deflate.reset();
  assert.equal((await turn(deflate, [DATA.subarray(0, 700)], constants.Z_SYNC_FLUSH)).length, sizes[0]);
  deflate.close();
  inflate.close();
});

test('a preset dictionary is used, and asked for', async () => {
  const dictionary = DATA.subarray(0, 700);
  for (const [pack, unpack] of [PAIRS[0], PAIRS[1], ['deflate', 'unzip']]) {
    const packed = zlib[pack + 'Sync'](dictionary, { dictionary });
    assert.ok(packed.length < 40);
    assert.ok(zlib[unpack + 'Sync'](packed, { dictionary: new Uint8Array(dictionary).buffer }).equals(dictionary));
    assert.ok((await stream(unpack, packed, { dictionary }, 3)).equals(dictionary));
  }
  // made by Node: deflateSync('hello hello world', { dictionary: Buffer.from('hello world') })
  const made = Buffer.from('eLsaCwRdywAzMxACADqoBpE=', 'base64');
  assert.equal(String(zlib.inflateSync(made, { dictionary: Buffer.from('hello world') })), 'hello hello world');
  const packed = zlib.deflateSync(DATA, { dictionary });
  assert.throws(() => zlib.inflateSync(packed), { code: 'Z_NEED_DICT', errno: 2, message: 'Missing dictionary' });
  assert.throws(() => zlib.inflateSync(packed, { dictionary: Buffer.from('other') }), { code: 'Z_NEED_DICT', errno: 2, message: 'Bad dictionary' });
  await assert.rejects(call('inflate', packed, {}), { code: 'Z_NEED_DICT' });
});

test('finishFlush reads what a cut stream gives, and flush writes at once', async () => {
  const cut = zlib.gzipSync(DATA).subarray(0, -20);
  const finishFlush = constants.Z_SYNC_FLUSH;
  assert.throws(() => zlib.gunzipSync(cut), { code: 'Z_BUF_ERROR' });
  const read = zlib.gunzipSync(cut, { finishFlush });
  assert.ok(read.length > 700 && DATA.subarray(0, read.length).equals(read));
  assert.ok((await call('gunzip', cut, { finishFlush })).equals(read));
  assert.ok((await stream('gunzip', cut, { finishFlush })).equals(read));
  assert.equal(zlib.deflateRawSync('abc', { finishFlush }).subarray(-4).toString('hex'), '0000ffff');
  const eager = zlib.createDeflateRaw({ flush: constants.Z_SYNC_FLUSH });
  const first = await new Promise((resolve) => { eager.once('data', resolve); eager.write('abc'); });
  assert.equal(String(zlib.inflateRawSync(first, { finishFlush })), 'abc');
  eager.close();
  for (const kind of [constants.Z_PARTIAL_FLUSH, constants.Z_BLOCK, constants.Z_FULL_FLUSH]) {
    const codec = zlib.createDeflate();
    const chunks = [];
    codec.on('data', (chunk) => chunks.push(chunk));
    codec.write('one ');
    await new Promise((resolve) => codec.flush(kind, resolve));
    await new Promise((resolve) => codec.once('end', resolve).end('two'));
    assert.equal(String(zlib.inflateSync(Buffer.concat(chunks))), 'one two');
  }
});

test('options are checked as Node checks them', () => {
  const ranges = { windowBits: [8, 15], level: [-1, 9], memLevel: [1, 9], strategy: [0, 4], flush: [0, 5], finishFlush: [0, 5] };
  for (const [name, [min, max]] of Object.entries(ranges)) {
    const message = (value) => `The value of "options.${name}" is out of range. It must be >= ${min} and <= ${max}. Received ${value}`;
    for (const value of [min - 1, max + 1]) {
      const error = { name: 'RangeError', code: 'ERR_OUT_OF_RANGE', message: message(value) };
      assert.throws(() => zlib.deflateSync('a', { [name]: value }), error);
      assert.throws(() => zlib.createInflateRaw({ [name]: value }), error);
      assert.throws(() => zlib.deflateRaw('a', { [name]: value }, () => {}), error);
    }
    assert.throws(() => zlib.createDeflate({ [name]: Infinity }), { code: 'ERR_OUT_OF_RANGE', message: `The value of "options.${name}" is out of range. It must be a finite number. Received Infinity` });
    assert.throws(() => zlib.createDeflate({ [name]: '1' }), { name: 'TypeError', code: 'ERR_INVALID_ARG_TYPE', message: `The "options.${name}" property must be of type number. Received type string ('1')` });
    assert.equal(String(zlib.inflateSync(zlib.deflateSync('a', { [name]: NaN }))), 'a');
  }
  assert.throws(() => zlib.createGzip({ windowBits: 8 }), { code: 'ERR_OUT_OF_RANGE', message: /It must be >= 9 and <= 15/ });
  assert.throws(() => zlib.createDeflate({ windowBits: 0 }), { code: 'ERR_OUT_OF_RANGE' });
  assert.throws(() => zlib.createDeflate({ dictionary: 'text' }), { code: 'ERR_INVALID_ARG_TYPE', message: /^The "options\.dictionary" property must be an instance of Buffer, TypedArray, DataView, or ArrayBuffer\./ });
  assert.throws(() => zlib.createDeflate().flush(6), { code: 'ERR_OUT_OF_RANGE' });
});
