// The tuning options of node:zlib's zlib formats, with Node as the control on the same file.
const test = globalThis.it ?? require('node:test').test;
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { Readable, Writable, pipeline } = require('node:stream');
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
// Bytes that do not compress.
function noise(size) {
  let seed = 12345;
  return Buffer.from(Array.from({ length: size }, () => (seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff) >> 16 & 255));
}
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
  const rest = [];
  eager.on('data', (chunk) => rest.push(chunk));
  await new Promise((resolve, reject) => eager.once('end', resolve).once('error', reject).end('def'));
  assert.equal(String(zlib.inflateRawSync(Buffer.concat([first, ...rest]))), 'abcdef');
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

// the options that HTTP clients decode a body with
test('a stream with a flush option ends, in every form', async () => {
  const flush = constants.Z_SYNC_FLUSH;
  for (const options of [{ flush, finishFlush: flush }, { flush }]) {
    for (const [pack, unpack] of PAIRS) {
      for (const packed of [await call(pack, DATA, options), await stream(pack, DATA, options)]) {
        const whole = options.finishFlush ? options : {};
        assert.ok((await call(unpack, packed, whole)).equals(DATA));
        assert.ok((await stream(unpack, packed, whole)).equals(DATA));
        const chunks = [];
        await new Promise((resolve, reject) => {
          pipeline(Readable.from([packed]), zlib['create' + upper(unpack)](whole), (error) => (error ? reject(error) : resolve()))
            .on('data', (chunk) => chunks.push(chunk));
        });
        assert.ok(Buffer.concat(chunks).equals(DATA));
      }
    }
  }
});

test('output comes in pieces of chunkSize, and only as the reader takes them', async () => {
  const size = 20_000_000;
  const packed = zlib.gzipSync(Buffer.alloc(size));
  for (const chunkSize of [64, 1000, undefined]) {
    for (const name of ['deflateRaw', 'inflate']) {
      const codec = zlib['create' + upper(name)]({ chunkSize });
      const sizes = [];
      codec.on('data', (chunk) => sizes.push(chunk.length));
      await new Promise((resolve, reject) => codec.on('end', resolve).on('error', reject).end(name === 'inflate' ? zlib.deflateSync(DATA) : DATA));
      assert.ok(Math.max(...sizes) <= (chunkSize ?? 16384));
      assert.ok(chunkSize !== 64 || name === 'deflateRaw' || sizes.length > 40);
    }
  }
  // nobody reads
  const idle = zlib.createGunzip();
  idle.end(packed);
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.ok(idle.readableLength > 0 && idle.readableLength < 200_000, String(idle.readableLength));
  // then somebody does
  let read = 0;
  for await (const chunk of idle) read += chunk.length;
  assert.equal(read, size);
  // the reader stops
  const stopped = zlib.createGunzip();
  let seen = 0;
  await new Promise((resolve) => {
    stopped.on('data', (chunk) => { seen += chunk.length; if (seen > 100_000) stopped.destroy(); }).on('close', resolve).end(packed);
  });
  assert.ok(seen < 200_000, String(seen));
});

test('a stream that is never written costs next to nothing', () => {
  const before = process.memoryUsage().rss;
  const streams = Array.from({ length: 3000 }, () => zlib.createDeflate());
  const grown = (process.memoryUsage().rss - before) / 2 ** 20;
  assert.equal(streams.length, 3000);
  assert.ok(grown < 150, grown + ' MiB');
});

test('options are checked in the order of Node', () => {
  const wrong = [['windowBits', 99], ['level', 10], ['memLevel', 0], ['strategy', 9], ['dictionary', 1], ['chunkSize', 1], ['flush', 9], ['finishFlush', 9], ['maxOutputLength', 0], ['rejectGarbageAfterEnd', 1]];
  while (wrong.length) {
    assert.throws(() => zlib.createDeflate(Object.fromEntries(wrong)), ({ message }) => message.includes(`"options.${wrong[0][0]}"`), wrong[0][0]);
    wrong.shift();
  }
});

test('params changes the level of what follows', async () => {
  for (const name of ['deflate', 'gzip']) {
    const codec = zlib['create' + upper(name)]({ level: 0 });
    const chunks = [];
    codec.on('data', (chunk) => chunks.push(chunk));
    codec.write(DATA);
    await new Promise((resolve) => codec.params(9, constants.Z_DEFAULT_STRATEGY, resolve));
    assert.equal(codec._level, 9);
    const stored = Buffer.concat(chunks).length;
    assert.ok(stored > DATA.length);
    await new Promise((resolve) => codec.once('end', resolve).end(DATA));
    const packed = Buffer.concat(chunks);
    // Node leaves the level of a gzip stream as it is
    if (name === 'deflate') assert.ok(packed.length - stored < 1500, String(packed.length - stored));
    assert.ok(zlib.unzipSync(packed).equals(Buffer.concat([DATA, DATA])));
    await new Promise((resolve) => { const same = zlib.createDeflate({ level: 3 }); same.params(3, 0, () => { same.close(); resolve(); }); });
  }
  const codec = zlib.createDeflate();
  assert.throws(() => codec.params(10, 0), { code: 'ERR_OUT_OF_RANGE', message: 'The value of "level" is out of range. It must be >= -1 and <= 9. Received 10' });
  assert.throws(() => codec.params(1, 5), { code: 'ERR_OUT_OF_RANGE', message: 'The value of "strategy" is out of range. It must be >= 0 and <= 4. Received 5' });
});

test('rejectGarbageAfterEnd takes one stream and no byte more', async () => {
  const error = { name: 'TypeError', code: 'ERR_TRAILING_JUNK_AFTER_STREAM_END' };
  for (const [pack, unpack] of [...PAIRS, ['gzip', 'unzip'], ['deflate', 'unzip']]) {
    const packed = zlib[pack + 'Sync']('one');
    const options = { rejectGarbageAfterEnd: true };
    assert.equal(String(zlib[unpack + 'Sync'](packed, options)), 'one');
    for (const after of [packed, Buffer.from('x'), Buffer.from([0])]) {
      const joined = Buffer.concat([packed, after]);
      assert.throws(() => zlib[unpack + 'Sync'](joined, options), error, unpack);
      await assert.rejects(stream(unpack, joined, options, packed.length), error);
    }
  }
  assert.equal(String(zlib.gunzipSync(Buffer.concat([zlib.gzipSync('one'), zlib.gzipSync('two')]))), 'onetwo');
});

// ways to read a codec to its end
const upTo = (codec, event) => new Promise((resolve, reject) => { codec.on('error', reject).on(event, resolve); });
const READERS = {
  async iterate(codec) { const chunks = []; for await (const chunk of codec) chunks.push(chunk); return chunks; },
  async data(codec) { const chunks = []; codec.on('data', (chunk) => chunks.push(chunk)); await upTo(codec, 'end'); return chunks; },
  async readable(codec) {
    const chunks = [];
    codec.on('readable', () => { for (let chunk = codec.read(); chunk !== null; chunk = codec.read()) chunks.push(chunk); });
    await upTo(codec, 'end');
    return chunks;
  },
  slow: (codec) => READERS.sink(codec, (callback) => setImmediate(callback)),
  sink: (codec, wait = (callback) => callback()) => new Promise((resolve, reject) => {
    const chunks = [];
    const sink = new Writable({ write(chunk, encoding, callback) { chunks.push(chunk); wait(callback); } });
    pipeline(codec, sink, (error) => (error ? reject(error) : resolve(chunks)));
  }),
};
const SIZES = [{}, { chunkSize: 1 << 20 }, { chunkSize: 1 << 20, highWaterMark: 1 << 21 }, { chunkSize: 20000 }, { chunkSize: 4096, highWaterMark: 100 }, { highWaterMark: 1 }, { readableHighWaterMark: 1000 }];
const CODECS = [...PAIRS, ['gzip', 'unzip'], ['brotliCompress', 'brotliDecompress'], ['zstdCompress', 'zstdDecompress']];
test('a codec ends for every chunkSize, highWaterMark and way to read', async () => {
  const input = Buffer.concat([noise(30000), Buffer.alloc(40000, 7), noise(3000)]);
  for (const [pack, unpack] of CODECS) {
    const packed = zlib[pack + 'Sync'](input);
    for (const options of SIZES) {
      for (const [way, read] of Object.entries(READERS)) {
        const label = [unpack, JSON.stringify(options), way].join(' ');
        for (const step of [packed.length, 9000]) {
          const reader = zlib['create' + upper(unpack)](options);
          for (let at = 0; at < packed.length; at += step) reader.write(packed.subarray(at, at + step));
          reader.end();
          assert.ok(Buffer.concat(await read(reader)).equals(input), label);
        }
        const writer = zlib['create' + upper(pack)](options);
        writer.write(input.subarray(0, 25000));
        writer.end(input.subarray(25000));
        assert.ok(zlib[unpack + 'Sync'](Buffer.concat(await read(writer))).equals(input), pack + label);
      }
    }
  }
});

test('output that fits in one piece does not wait for a reader', async () => {
  for (const [name, input] of [['Gzip', noise(200000)], ['Gunzip', zlib.gzipSync(noise(200000))]]) {
    const codec = zlib['create' + name]({ chunkSize: 1 << 20 });
    await new Promise((resolve) => codec.on('finish', resolve).end(input));
    assert.ok(codec.readableLength > 100000);
  }
});

test('params keeps what is written before and after it, waited for or not', async () => {
  for (const [name, unpack] of [['Deflate', 'inflateSync'], ['DeflateRaw', 'inflateRawSync'], ['Gzip', 'gunzipSync']]) {
    for (const wait of [false, true]) {
      const codec = zlib['create' + name]();
      const chunks = READERS.iterate(codec);
      codec.write('first ');
      const changed = new Promise((resolve) => codec.params(1, 0, resolve));
      if (wait) await changed;
      codec.write('second ');
      codec.end('third');
      await changed;
      assert.equal(String(zlib[unpack](Buffer.concat(await chunks))), 'first second third');
    }
  }
});

test('a stream may be finished before its end', async () => {
  const text = (chunks) => String(Buffer.concat(chunks));
  const finish = { flush: constants.Z_FINISH };
  for (const [pack, unpack] of PAIRS) {
    const packed = await READERS.iterate(zlib['create' + upper(pack)](finish).end('d'));
    assert.equal(String(zlib[unpack + 'Sync'](Buffer.concat(packed))), 'd');
    assert.equal(text(await READERS.iterate(zlib['create' + upper(unpack)](finish).end(Buffer.concat(packed)))), 'd');
    const early = zlib['create' + upper(pack)]();
    const chunks = READERS.iterate(early);
    early.write('e');
    await new Promise((resolve) => early.flush(constants.Z_FINISH, resolve));
    early.end();
    assert.equal(String(zlib[unpack + 'Sync'](Buffer.concat(await chunks))), 'e');
    const more = zlib['create' + upper(pack)](finish);
    more.write('f');
    more.end('g');
    await assert.rejects(READERS.iterate(more), { code: 'Z_BUF_ERROR', errno: -5, message: 'unexpected end of file' });
  }
  const members = zlib.createGunzip(finish);
  members.write(zlib.gzipSync('one '));
  members.end(zlib.gzipSync('two'));
  assert.equal(text(await READERS.iterate(members)), 'one two');
});
